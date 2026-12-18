import test from 'node:test'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {mkdtempSync,mkdirSync,readdirSync,readFileSync as read,writeFileSync as write,existsSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {gzipSync,gunzipSync} from 'node:zlib'
import {bundleCells} from './build/bundle-cells.mjs'
import {stageStatic} from './build/stage-static.mjs'
import {extendWorld,worldReader} from './build/world.mjs'
import terrainRenderer from './paint.js'
import {worldIndex,address,slots} from './world-grid.mjs'
import {packDriving,drivingIndex} from './driving-table.mjs'
import {decodeRoads} from './routes.mjs'
import {deferRoads,compactRoads} from './build/defer-roads.mjs'

function edition(t){
  const root=mkdtempSync(join(tmpdir(),'map-stage-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const urban=join(root,'vectors')
  write(join(root,'index.json'),JSON.stringify({
    path:'/map-urban/1234abcd/',countries:['GB'],grids:{9:[[250,200,251,200,'GB']]}
  }))
  const a=Buffer.from([0,3,1,1,2,1,65]),b=Buffer.from([0,3,1,1,2,1,66])
  write(join(root,'9-250-200'),gzipSync(a))
  write(join(root,'9-251-200'),gzipSync(b))
  const {path}=bundleCells(root,urban)
  const raw=Buffer.from(JSON.stringify({schema:1,origin:11,arcs:[[0,5200000,100,0]],trips:[[12,10,[0]]]}))
  const key=createHash('sha256').update(raw).digest('hex').slice(0,24)
  const file=join(root,'region.drive')
  write(file,packDriving({schema:1,country:'GB',asOf:'2026-01-01',rows:[[11,52,0,[[12,10]]],[12,52,.001,[]]],routes:[[11,key]]}))
  mkdirSync(join(root,'region.routes'))
  const route=join(root,'region.routes',key)
  write(route,gzipSync(raw))
  for(const folder of [urban,join(root,'region.routes')])write(join(folder,'private.txt'),'local only')
  return {urban,root,file,key,route,path,a,b}
}

test('the offline stage contains only requested encoded objects and skips a job-only refresh',t=>{
  const {urban,root,file,key,route,path}=edition(t)
  const release=join(root,'first'),next=join(root,'second')
  const s=stageStatic(urban,[file],release)
  assert.deepEqual([s.cells,s.blocks,s.roads,s.writeCount],[2,1,1,4])
  assert.equal(s.writeBytes,s.bytes)
  const inventory=read(join(release,'inventory.ndjson'),'utf8').trim().split('\n').map(l=>JSON.parse(l))
  assert.equal(inventory.length,4)
  assert.equal(inventory.reduce((n,r)=>n+r.bytes,0),s.bytes)
  assert.deepEqual(read(join(release,'objects','map-roads',key)),read(route))
  assert.deepEqual(readdirSync(join(release,'objects',path)).sort(),['9-250-200','9-251-200','h-9-250-200'])
  assert.deepEqual(readdirSync(join(release,'objects','map-roads')),[key])
  assert.equal(JSON.parse(read(join(release,'headers.json'))).headers['Content-Encoding'],'gzip')
  assert.throws(()=>stageStatic(urban,[file],release))
  const refresh=stageStatic(urban,[file],next,release)
  assert.equal(refresh.writeCount,0)
  assert.equal(refresh.writeBytes,0)
  assert.deepEqual(read(join(release,'inventory.ndjson')),read(join(next,'inventory.ndjson')))
})

test('incomplete or conflicting input never produces a publishable directory',t=>{
  const {urban,root,file,route}=edition(t)
  const out=join(root,'bad'),copy=join(root,'copy')
  assert.throws(()=>stageStatic(urban,[file,file],copy),/Duplicate driving origin/)
  write(route,gzipSync('{}'))
  assert.throws(()=>stageStatic(urban,[file],out),/Road key mismatch/)
  assert(!existsSync(join(out,'objects'))&&!existsSync(join(copy,'objects')))
})

test('the next edition cannot mix map blocks or overwrite an immutable key',t=>{
  const {urban,root,file}=edition(t)
  const release=join(root,'first')
  stageStatic(urban,[file],release)
  const block=join(urban,'h-9-250-200')
  const bytes=gunzipSync(read(block))
  bytes[bytes.length-1]++
  write(block,gzipSync(bytes))
  assert.throws(()=>stageStatic(urban,[file],join(root,'mixed')),/Mismatched map block/)
  write(join(urban,'9-251-200'),gzipSync(bytes.subarray(-7)))
  assert.throws(()=>stageStatic(urban,[file],join(root,'reuse'),release),/Immutable content changed/)
})

test('adding a city or changing a landmark retains every unaffected square over multiple editions',t=>{
  const {urban,root,file,path,a,b}=edition(t)
  const first=join(root,'initial')
  stageStatic(urban,[file],first)
  const table=JSON.parse(read(join(root,'index.json')))
  // Two additional pairs in a neighbouring market. The original pair
  // must still resolve even though the default prefix now changes.
  table.grids[9].push([252,200,255,200,'IE'])
  write(join(root,'index.json'),JSON.stringify(table))
  for(let x=252;x<=255;x++)write(join(root,'9-'+x+'-200'),gzipSync(x%2?a:b))
  function exportWith(name,previous){
    const map=join(root,name),out=map+'-release'
    const result=bundleCells(root,map,previous)
    const index=JSON.parse(read(join(map,'index.json')))
    const stage=stageStatic(map,[file],out,previous)
    return {map,out,index,result,stage}
  }
  const extended=exportWith('more',first)
  assert.equal(extended.stage.writeCount,6)
  assert.equal(extended.stage.blocks,3)
  assert.equal(extended.result.reusedSquares,1)
  assert.notEqual(extended.index.path,path)
  assert.deepEqual(extended.index.versions,{'9-250-200':path})
  assert(!existsSync(join(extended.out,'objects',extended.index.path,'9-250-200')))
  // Changing one single invalidates only its aligned pair. This avoids
  // mixing old and new artwork while preserving all other cache hits.
  write(join(root,'9-252-200'),gzipSync(a))
  const moved=exportWith('moved',extended.out)
  assert.equal(moved.stage.writeCount,3)
  assert.equal(moved.result.reusedSquares,2)
  const items=read(join(moved.out,'inventory.ndjson'),'utf8').trim().split('\n').map(l=>JSON.parse(l))
  assert(items.some(o=>o.path===path+'h-9-250-200'))
  assert(items.some(o=>o.path===extended.index.path+'h-9-254-200'))
  assert(!items.some(o=>o.path===extended.index.path+'h-9-252-200'))
  const again=exportWith('repeat',moved.out)
  assert.equal(again.result.reusedSquares,3)
  assert.equal(again.stage.writeCount,0)
  assert.deepEqual(read(join(again.out,'inventory.ndjson')),read(join(moved.out,'inventory.ndjson')))
  // Even an operator error in a private manifest cannot write elsewhere.
  moved.index.versions['9-250-200']='../private/'
  write(join(moved.map,'index.json'),JSON.stringify(moved.index))
  assert.throws(()=>stageStatic(moved.map,[file],join(root,'invalid')))
  assert(!existsSync(join(root,'invalid','objects')))
})

test('optional long drives reference the original stem once and stay tied to this city',t=>{
  const {root,urban,file}=edition(t)
  const folder=join(root,'region.routes')
  const stem=[0,5200000,100,0],branch=[100,5200000,9,38,10,14,32,-51,45,-67,34,120,70,-54]
  const row={schema:1,origin:11,arcs:[branch,stem],
    trips:[[12,10,[1]],[13,null,[1,0],[.003,52]]]}
  const raw=Buffer.from(JSON.stringify(row))
  const key=createHash('sha256').update(raw).digest('hex').slice(0,24)
  write(join(folder,key),gzipSync(raw))
  const keep=[11,key]
  assert.deepEqual(deferRoads(folder,keep),keep,'tiny files stay together')
  const route=deferRoads(folder,keep,0)
  assert.deepEqual(deferRoads(folder,keep,0),route)
  assert.equal(route.length,3)
  const open=name=>JSON.parse(gunzipSync(read(join(folder,name))))
  const first=open(route[1]),second=open(route[2])
  assert.deepEqual(first.arcs,[stem])
  assert.deepEqual(second.arcs,[branch])
  const base=decodeRoads(first,11)
  const both=decodeRoads(second,11,base)
  assert.deepEqual(both.trips.get(13),{minutes:null,ids:[0,1],centre:[.003,52]})
  for(const changed of [{offset:2},{origin:12},{trips:[[12,null,[0],[0,52]]]},{trips:[[13,20,[0]]]},
    {trips:[[13,null,[1,0],[.003,52]]]},{more:route[1]}]){
    assert.throws(()=>decodeRoads({...second,...changed},11,base))
  }
  assert.equal(base.arcs.length,1)
  assert.equal(base.trips.size,1)
  const table={country:'GB',asOf:'2026-01-01',schema:1,
    rows:[[11,52,0,[[12,10]]],[12,52,.001,[]],[13,52,.003,[]]],routes:[route]}
  const bytes=packDriving(table)
  const index=drivingIndex(bytes,file)
  assert.equal(index.paths.get(11).more.file,join(folder,route[2]))
  write(file,bytes)
  const release=join(root,'verified')
  assert.equal(stageStatic(urban,[file],release).roads,2)
  assert.deepEqual(readdirSync(join(release,'objects','map-roads')).sort(),route.slice(1).sort())
  const compact=compactRoads(folder,route)
  assert.deepEqual(compactRoads(folder,route),compact)
  assert.notEqual(compact[1],route[1])
  assert.notEqual(compact[2],route[2])
  const payload=k=>new Uint8Array(gunzipSync(read(join(folder,k)))).buffer
  const head=decodeRoads(payload(compact[1]),11)
  assert.equal(head.more,compact[2])
  assert.deepEqual(decodeRoads(payload(compact[2]),11,head),both)
  assert.deepEqual(decodeRoads(payload(route[1]),11),base,'original JSON still opens')
  write(file,packDriving({...table,routes:[compact]}))
  const packed=join(root,'new-geometry')
  assert.equal(stageStatic(urban,[file],packed,release).writeCount,2)
  assert.equal(stageStatic(urban,[file],join(root,'repeat-geometry'),packed).writeCount,0)
  assert.deepEqual(readdirSync(join(packed,'objects','map-roads')).sort(),compact.slice(1).sort())
  write(file,packDriving({...table,routes:[[11,route[1],key]]}))
  assert.throws(()=>stageStatic(urban,[file],join(root,'swapped')),/supplement mismatch/)
})

test('an exact surface template can omit files without invalidating the next release',t=>{
  const {root,file,a}=edition(t)
  const raw=join(root,'raw')
  mkdirSync(raw)
  write(join(raw,'index.json'),JSON.stringify({
    path:'/map-urban/1234abcd/',countries:['GB','IE'],
    grids:{9:[[250,200,253,201,'GB'],[252,200,253,200,'IE']]}
  }))
  const sea=Buffer.from('0603802001050000804000008040ff3f0000ff3f','hex')
  const land=Buffer.from(sea)
  land[0]=7
  // One uniform square, then two detailed cells above a uniform pair.
  for(let x=250;x<=253;x++)for(let y=200;y<=201;y++){
    const source=x<252?sea:y===200?a:land
    write(join(raw,'9-'+x+'-'+y),gzipSync(source))
  }
  const compact=join(root,'compact'),out=join(root,'release')
  const first=bundleCells(raw,compact,undefined,true)
  const s=stageStatic(compact,[file],out)
  assert.deepEqual([s.cells,s.blocks],[2,1])
  const index=JSON.parse(read(join(compact,'index.json')))
  assert.equal(index.grids[9][0][5],'66006677')
  assert.deepEqual(readdirSync(join(out,'objects',first.path)).sort(),[
    '9-252-200','9-253-200','h-9-252-200'
  ])
  const second=join(root,'second')
  assert.equal(bundleCells(raw,second,out,true).reusedSquares,1)
  assert.equal(stageStatic(second,[file],join(root,'again'),out).writeCount,0)
  // Tampering with the mask must never erase a real label. At a border,
  // conflicting metadata must fail before any data can be published.
  index.grids[9][0][5]='66606677'
  write(join(compact,'index.json'),JSON.stringify(index))
  assert.throws(()=>stageStatic(compact,[file],join(root,'conflict')),/Conflicting surfaces/)
  index.grids[9][1][5]='6'
  write(join(compact,'index.json'),JSON.stringify(index))
  assert.throws(()=>stageStatic(compact,[file],join(root,'forged')),/hide detail/)
})

test('a deduplicated source binds to its regional edition and rejects gaps or indirection',t=>{
  const {root,urban}=edition(t)
  const base=read(join(urban,'index.json')),name='7-0-0',data=Buffer.from('abc')
  write(join(root,name),data)
  assert.deepEqual(worldReader(root,base)(name,0),data)
  const idx=Buffer.alloc(32+4*slots)
  createHash('sha256').update(base).digest().copy(idx)
  idx.writeUInt32LE(1,32) // representative for the first two cells
  idx.writeUInt32LE(1,36)
  idx.writeUInt32LE(2,40) // points to the second cell, itself a reference
  idx.writeUInt32LE(slots+1,44)
  write(join(root,'world.idx'),idx)
  assert.throws(()=>worldReader(root,Buffer.from('{}')),/Different map editions/)
  const get=worldReader(root,base)
  assert.deepEqual(get('7-1-0',1),data)
  for(const i of [2,3,4])assert.throws(()=>get('7-'+i+'-0',i),/bad reference/)
  write(join(root,'world.idx'),idx.subarray(0,-1))
  assert.throws(()=>worldReader(root,base),/Different map editions/)
})

test('a complete world only adds uncovered detail and small geographic directories',t=>{
  const {root,urban,file,key,route}=edition(t)
  const folder=join(root,'region.routes')
  const sha=bytes=>createHash('sha256').update(bytes).digest('hex')
  function road(row){
    const raw=Buffer.from(JSON.stringify(row)),key=sha(raw).slice(0,24)
    write(join(folder,key),gzipSync(raw))
    return key
  }
  const more=road({schema:1,origin:12,arcs:[[0,5200000,200,0]],trips:[[13,null,[1],[.002,52]]],offset:1})
  const other=road({schema:1,origin:12,arcs:[[100,5200000,-100,0]],trips:[[11,10,[0]]],more})
  const table={schema:1,country:'GB',asOf:'2026-01-01',
    rows:[[11,52,0,[[12,10]]],[12,52,.001,[[11,10]]],[13,52,.002,[]]],routes:[[11,key],[12,other,more]]}
  write(file,packDriving(table))
  const world=join(root,'world'),sea=gzipSync(terrainRenderer().surface(6))
  const point=Buffer.from([0,3,1,1,2,1,67])
  const report=extendWorld(urban,key=>key==='10-511-400'?gzipSync(point):sea,world)
  assert.equal(report.cells,1)
  assert.equal(report.uniform,1392640-3)
  assert.equal(report.sheets,256)
  const base=read(join(urban,'index.json'))
  const {path,grid}=worldIndex(world,base)
  assert.equal(grid[address(10,511,400)],0)
  assert.equal(grid[address(9,250,200)],1)
  assert.equal(grid[address(10,1023,1023)],2)
  assert.throws(()=>worldIndex(world,Buffer.from('{}')),/Different map editions/)
  const before=join(root,'regional'),out=join(root,'planet')
  stageStatic(urban,[file],before)
  write(join(world,'internal.txt'),'must stay private')
  const result=stageStatic(urban,[file],out,before,world)
  assert.equal(result.cells,3)
  assert.equal(result.writeCount,257)
  assert.equal(result.writeBytes,report.bytes+report.indexBytes)
  assert.equal(JSON.parse(read(join(out,'headers.json'))).types.sheets,'application/json')
  const dir=join(out,'objects',path)
  assert.equal(readdirSync(dir).length,257)
  assert.deepEqual(gunzipSync(read(join(dir,'10-511-400'))),point)
  assert(!existsSync(join(dir,'coverage.bin'))&&!existsSync(join(dir,'internal.txt')))
  const next=stageStatic(urban,[file],join(root,'repeat'),out,world)
  assert.equal(next.writeCount,0)
  // Change only one origin's geometry, preserving times and the other
  // origin's main and supplementary objects alongside the entire map.
  const revised=road({schema:1,origin:11,arcs:[[0,5200000,50,10,50,-10]],trips:[[12,10,[0]]]})
  assert.notEqual(revised,key)
  write(file,packDriving({...table,routes:[[11,revised],[12,other,more]]}))
  const updated=join(root,'routes-only'),body=read(join(folder,revised))
  const refresh=stageStatic(urban,[file],updated,out,world)
  assert.deepEqual([refresh.writeCount,refresh.writeBytes],[1,body.length])
  const inventory=release=>read(join(release,'inventory.ndjson'),'utf8').trim().split('\n').map(l=>JSON.parse(l))
  const original=inventory(out),current=inventory(updated)
  const oldPath='/map-roads/'+key,newPath='/map-roads/'+revised
  assert.equal(current.length,original.length)
  for(const entry of original){
    const name=entry.path.split('/').at(-1)
    const type=entry.path.startsWith('/map-roads/')?'roads':name.endsWith('.json')?'sheets':
      name.startsWith('h-')?'blocks':'cells'
    assert.equal(entry.type,type,entry.path)
  }
  assert.deepEqual(current.filter(o=>o.path!==newPath),original.filter(o=>o.path!==oldPath))
  assert.deepEqual(current.find(o=>o.path===newPath),{
    path:newPath,type:'roads',bytes:body.length,sha256:sha(body),decoded:sha(gunzipSync(body))
  })
  for(const name of [other,more])assert(original.some(o=>o.path==='/map-roads/'+name&&o.type==='roads'))
  assert.deepEqual(readdirSync(join(updated,'objects'),{recursive:true,withFileTypes:true})
    .filter(entry=>entry.isFile()).map(entry=>entry.name),[revised])
  assert.deepEqual(read(join(updated,'objects',newPath)),body)
  assert.deepEqual(read(join(before,'objects',oldPath)),read(route))
  const metadata={headers:{'Content-Encoding':'gzip','Cache-Control':'public, max-age=31536000, immutable',
    'X-Content-Type-Options':'nosniff'},types:{cells:'application/octet-stream',blocks:'application/octet-stream',
    roads:'application/octet-stream',sheets:'application/json'}}
  for(const release of [out,updated])assert.deepEqual(JSON.parse(read(join(release,'headers.json'))),metadata)
  write(join(world,'g-0-0-coverage.json'),gzipSync('{}'))
  assert.throws(()=>stageStatic(urban,[file],join(root,'bad'),out,world),/Invalid coverage sheet/)
  assert(!existsSync(join(root,'bad','objects')))
})
