// Produce an offline, provider-independent set of immutable map objects.
// No network, job catalog, account credentials or platform SDK are needed.
// Only a *completed* "objects" directory is eligible for a static host.
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {lstatSync,mkdirSync,readFileSync as read,renameSync,writeFileSync as write} from 'node:fs'
import {delimiter,join} from 'node:path'
import {pathToFileURL} from 'node:url'
import {gunzipSync} from 'node:zlib'
import {gridKeys} from './bundle-cells.mjs'
import {revision,scanSheets,scanWorld,sheet,worldIndex} from '../world-grid.mjs'
import {drivingIndex} from '../driving-table.mjs'
import {decodeRoads,readRoadFile} from '../routes.mjs'
import terrainRenderer from '../paint.js'

const sha=bytes=>createHash('sha256').update(bytes).digest('hex')
const headers={
  'Content-Encoding':'gzip',
  'Cache-Control':'public, max-age=31536000, immutable',
  'X-Content-Type-Options':'nosniff'
}
const types={cells:'application/octet-stream',blocks:'application/octet-stream',roads:'application/octet-stream'}

// The previous inventory must describe objects already retained by the
// host. A job-only refresh should need zero uploads. Never delete old keys
// here as an old tab or a rolled-back page can still request them.
function inventory(previous){
  if(!previous)return new Map()
  const records=read(join(previous,'inventory.ndjson'),'utf8').trim().split('\n').map(line=>JSON.parse(line))
  const indexed=new Map(records.map(row=>[row.path,row]))
  assert(records.length===indexed.size,'Ambiguous inventory')
  return indexed
}

export function stageStatic(urban,driving,out,previous,world){
  assert(urban&&driving.length&&out,'Provide urban data, driving tables and a fresh output directory')
  assert(!driving.some(path=>path.endsWith('.sqlite')),'Stage static assets from the original .drive files')
  const index=JSON.parse(read(join(urban,'index.json')))
  assert.match(index.path,/^\/map-urban\/[a-f0-9]{8,64}\/$/)
  assert(index.blocks===undefined||index.blocks===1)
  const surfaces=new Map()
  const cells=gridKeys(index,surfaces),prior=inventory(previous)
  const root=join(out,'incomplete')
  mkdirSync(out)
  for(const prefix of new Set([index.path,...Object.values(index.versions||{})])){
    assert.match(prefix,/^\/map-urban\/[a-f0-9]{8,64}\/$/)
    mkdirSync(join(root,prefix),{recursive:true})
  }
  mkdirSync(join(root,'map-roads'))
  const objects=[],owners=new Set()
  const summary={cells:0,blocks:0,roads:0,bytes:0,writeCount:0,writeBytes:0}
  function include(type,path,source,max,validate,local=false){
    // Validate the same bytes we will write. Do not follow a loose
    // symlink, include an adjacent file or trust a file extension.
    const stat=lstatSync(source)
    assert(stat.isFile()&&stat.size<=max+4096,'Invalid static source '+path)
    const body=read(source)
    const decoded=gunzipSync(body,{maxOutputLength:max})
    validate(decoded)
    if(local)return
    const record={path,type,bytes:body.length,sha256:sha(body),decoded:sha(decoded)}
    const old=prior.get(path)
    if(old){
      assert(old.decoded===record.decoded&&old.type===type,'Immutable content changed at '+path)
      // A different compressor version may produce different bytes
      // for identical content. Keep the actual stored object's metadata.
      assert(/^[a-f0-9]{64}$/.test(old.sha256)&&Number.isSafeInteger(old.bytes)&&old.bytes>0)
      record.sha256=old.sha256
      record.bytes=old.bytes
    }else{
      write(join(root,path),body,{flag:'wx'})
      summary.writeCount++
      summary.writeBytes+=body.length
    }
    objects.push(record)
    summary[type]++
    summary.bytes+=record.bytes
  }
  const renderer=terrainRenderer(),digests=new Map()
  const prefix=key=>renderer.tileRoot(index.path,index.versions,key)
  for(const key of cells){
    const kind=surfaces.get(key)
    include('cells',prefix(key)+key,join(urban,key),131072,raw=>{
      if(kind)assert(raw.equals(renderer.surface(kind)),'Terrain mask would hide detail')
      renderer.decode(key,raw)
      digests.set(key,sha(raw))
    },!!kind)
  }
  // Check all aligned pairs and quads against the canonical single cells.
  // Mixing two map editions would otherwise create seams at some zooms.
  if(index.blocks)for(const key of cells)for(const kind of ['q','h','v']){
    const group=renderer.block(kind,key)
    if(!group||!group.keys.every(k=>cells.has(k))||renderer.delivery(group,surfaces)!==group)continue
    include('blocks',prefix(key)+group.name,join(urban,group.name),group.keys.length*131076,raw=>{
      let pos=0
      for(const cell of group.keys){
        const size=raw.readUInt32LE(pos)
        pos+=4
        assert.equal(sha(raw.subarray(pos,pos+size)),digests.get(cell),'Mismatched map block '+group.name)
        pos+=size
      }
      assert.equal(pos,raw.length)
    })
  }
  if(world){
    // A separate world layer extends the existing URL space. Never
    // upload the private full plane. Verify each public window against
    // it and prove that every detailed cell has exactly one source.
    const base=read(join(urban,'index.json'))
    const {path,grid}=worldIndex(world,base),id=revision(base)
    assert(path!==index.path&&!Object.values(index.versions||{}).includes(path))
    mkdirSync(join(root,path),{recursive:true})
    summary.sheets=0
    scanWorld((i,z,x,y)=>{
      const key=z+'-'+x+'-'+y,kind=surfaces.get(key)
      if(cells.has(key)){
        assert.equal(grid[i],kind===6?3:kind===7?5:1,'Inconsistent area '+key)
      }else if(!grid[i]){
        include('cells',path+key,join(world,key),131072,raw=>{
          renderer.decode(key,raw)
          id.add(key,raw)
        })
      }else assert(grid[i]===2||grid[i]===4,'Invalid background '+key)
    })
    scanSheets((name,x,y)=>{
      include('sheets',path+name,join(world,name),512*1024,raw=>{
        assert(raw.equals(sheet(x,y,grid,index.versions)),'Invalid coverage sheet '+name)
        id.add(name,raw)
      })
    })
    assert.equal(id.finish(),path,'Mixed world editions')
  }
  for(const file of driving){
    const table=drivingIndex(file.endsWith('.drive')?read(file):JSON.parse(read(file)),file)
    for(const id of table.origins){
      assert(!owners.has(id),'Duplicate driving origin '+id)
      owners.add(id)
      const route=table.paths.get(id)
      if(!route)continue // a table can have times without lines
      let decoded
      for(const part of route.more?[route,route.more]:[route]){
        include('roads','/map-roads/'+part.key,part.file,8*1024*1024,raw=>{
          assert.equal(sha(raw).slice(0,24),part.key,'Road key mismatch')
          const network=readRoadFile(raw)
          const fields=['arcs','origin','schema','trips']
          if(decoded)fields.push('offset')
          else if(route.more)fields.push('more')
          assert.deepEqual(Object.keys(network).sort(),fields.sort())
          if(!decoded)assert.equal(network.more,route.more?.key,'Road supplement mismatch')
          decoded=decodeRoads(network,id,decoded)
        })
      }
    }
  }
  // Nothing in the assets folder can disclose source filenames, the
  // server-side search table or any part of the private upload inventory.
  objects.sort((a,b)=>a.path<b.path?-1:a.path>b.path?1:0)
  write(join(out,'headers.json'),JSON.stringify({headers,types:world?{...types,sheets:'application/json'}:types},null,2)+'\n')
  write(join(out,'inventory.ndjson'),objects.map(o=>JSON.stringify(o)).join('\n')+'\n')
  renameSync(root,join(out,'objects'))
  return summary
}

if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
  assert([3,4].includes(process.argv.length),'Usage: node stage-static.mjs new-dir [previous-dir]')
  console.log(JSON.stringify(stageStatic(process.env.MAP_CONTEXT_DIR,
    process.env.MAP_DRIVE_TIMES?.split(delimiter).filter(Boolean)||[],process.argv[2],process.argv[3],process.env.MAP_WORLD_DIR)))
}
