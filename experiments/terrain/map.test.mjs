// The private layer can be checked without a local archive or any network
// requests. The fixtures below describe a synthetic grid and a single river.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,rm,writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createCanvas} from '@napi-rs/canvas'
import terrainRenderer from './paint.js'
import {drivingIndex,drivingLibrary} from './files.mjs'

const {cells,decode}=terrainRenderer()

test('only visible tiles in the selected market are requested, once',()=>{
  const view={lon:0,lat:0,r:48000,cx:200,cy:125,W:400,H:250,top:25,bottom:25,code:'A'}
  const grids={10:[[510,510,512,512,'A'],[512,512,513,513,'A'],[511,511,514,514,'B']]}
  assert.deepEqual(cells(view,grids).sort(),['10-511-511','10-511-512','10-512-511','10-512-512'])
  assert.deepEqual(cells({...view,code:'C'},grids),[])
  assert.deepEqual(cells({...view,lat:40},grids),[])
})

test('a small zoom step can reuse a complete detailed neighbourhood, never a partial one',()=>{
  const {resident,bitmapBox}=terrainRenderer()
  const view={lon:0,lat:0,r:31000,cx:200,cy:125,W:400,H:250,top:25,bottom:25,code:'A'}
  const grids={10:[[501,501,522,522,'A']],9:[[250,250,261,261,'A']],8:[[124,124,131,131,'A']]}
  const regular=cells(view,grids),parents=cells({...view,ceiling:9},grids)
  assert(regular.length>parents.length&&parents.every(key=>key.startsWith('9-')))
  assert.deepEqual(resident(view,grids,new Set()).keys,regular)
  assert.deepEqual(resident(view,grids,new Set(parents.slice(1))).keys,regular)
  const cached=resident(view,grids,new Set(parents))
  assert.deepEqual(cached.keys,parents)
  const {x,y,w,h}=bitmapBox(cached.view,grids,cached.keys)
  assert.deepEqual(cells({...cached.view,W:w,cx:view.cx-x,top:y,bottom:view.H-h-y},grids),parents)
  assert.deepEqual(resident(view,grids,new Set([...parents,...regular])).keys,regular)
  const close={...view,r:48000}
  assert.deepEqual(resident(close,grids,new Set(parents)).keys,cells(close,grids))
  // Level 8 drops landmarks. Never substitute it for town detail.
  const medium={...view,r:15500}
  const coarse=cells({...medium,ceiling:8},grids)
  assert.deepEqual(resident(medium,grids,new Set(coarse)).keys,cells(medium,grids))
})

test('panning buffer never asks for another tile or a lower resolution',()=>{
  const {bitmapBox}=terrainRenderer()
  const grids={10:[[501,501,522,522,'A']],9:[[250,250,261,261,'A']]}
  for(const lon of [-.25,0,.2])for(const r of [19500,32600,40000,48000]){
    const view={lon,lat:0,r,cx:200,cy:125,W:400,H:250,top:25,bottom:25,code:'A'}
    const keys=cells(view,grids)
    const {x,y,w,h}=bitmapBox(view,grids,keys)
    assert(x<=0&&y<=view.top&&x+w>=view.W&&y+h>=view.H-view.bottom)
    assert.deepEqual(cells({...view,W:w,cx:view.cx-x,top:y,bottom:view.H-h-y},grids),keys)
    if(lon===0&&r===48000)assert(w>view.W&&h>view.H-view.top-view.bottom)
  }
})

test('reprojected street layer feathers all edges without changing the centre',()=>{
  const g=createCanvas(400,200).getContext('2d')
  g.fillStyle='white'
  g.fillRect(0,0,400,200)
  terrainRenderer().soften(g,{w:400,h:200})
  const alpha=(x,y)=>g.getImageData(x,y,1,1).data[3]
  assert.equal(alpha(200,100),255)
  for(const [x,y] of [[0,100],[399,100],[200,0],[200,199]])assert(alpha(x,y)<16)
  assert(alpha(12,100)>90&&alpha(12,100)<160)
  assert.equal(g.globalCompositeOperation,'source-over')
})

test('the same local grid coordinate stays exact across tile, zoom and date line changes',()=>{
  const {decode}=terrainRenderer()
  // One line from (0,0) to (4096,4096). Force hits on one axis while
  // changing only the other, then reuse the tile index at another zoom.
  const line=Uint8Array.of(3,2,128,32,1,2,0,0,128,64,128,64)
  for(const [z,x,y] of [[10,512,512],[10,513,512],[10,513,513],
      [9,250,255],[8,250,255],[7,127,0],[7,0,0],[10,512,512]]){
    const scale=2*Math.PI/(2**z)
    const expected=[0,1].flatMap(d=>{
      const lon=(x+d)*scale-Math.PI,lat=Math.atan(Math.sinh(Math.PI-(y+d)*scale))
      return [Math.cos(lat)*Math.sin(lon),Math.sin(lat),Math.cos(lat)*Math.cos(lon)]
    })
    assert.deepEqual([...decode([z,x,y].join('-'),line)[3][0]],expected)
  }
  // An encoded 2^32 must not truncate to zero when reading a varint.
  const overflow=Uint8Array.of(3,2,128,32,1,2,128,128,128,128,16,0,0,0)
  assert.throws(()=>decode('10-512-512',overflow),/outside tile/)
})

test('coordinates on both sides of a tile boundary project to the same point',()=>{
  // River layer, line type, extent 4096, one line with two vertices.
  const line=[3,2,128,32,1,2]
  const west=decode('10-511-512',Uint8Array.of(...line,254,63,0,2,0))[3][0]
  const east=decode('10-512-512',Uint8Array.of(...line,0,0,2,0))[3][0]
  assert.deepEqual(west.slice(3),east.slice(0,3))
  assert(west[0]<0&&east[3]>0)
  assert.equal(east[0],0)
  assert.equal(east[2],1)
  assert.throws(()=>decode('10-512-512',Uint8Array.of(...line,0,0,2)),/Truncated/)
  assert.throws(()=>decode('10-512-512',Uint8Array.of(...line,1,0,2,0)),/outside tile/)
  assert.throws(()=>decode('10-512-512',new Uint8Array(131073)),/Oversize/)
})

test('the preview file lookup accepts only numeric tile keys within the manifest',async t=>{
  const previous=process.env.MAP_CONTEXT_DIR
  const folder=await mkdtemp(join(tmpdir(),'map-grid-'))
  t.after(async()=>{
    if(previous===undefined)delete process.env.MAP_CONTEXT_DIR
    else process.env.MAP_CONTEXT_DIR=previous
    await rm(folder,{recursive:true,force:true})
  })
  const index={path:'/map-urban/1234abcd/',countries:['A'],grids:{9:[[257,160,262,167,'A']]}}
  await writeFile(join(folder,'index.json'),JSON.stringify(index))
  process.env.MAP_CONTEXT_DIR=folder
  const {tileFile}=await import('./files.mjs?test-grid')
  assert.equal(tileFile('9-257-160'),join(folder,'9-257-160'))
  assert.equal(tileFile('9-262-167'),join(folder,'9-262-167'))
  for(const key of ['9-257-168','7-257-160','9-256-161','9-0257-160','h-9-258-160','index.json','../9-257-160','9-257-160/other']){
    assert.equal(tileFile(key),undefined)
  }
  await writeFile(join(folder,'index.json'),JSON.stringify({...index,blocks:1}))
  const {tileFile:packed}=await import('./files.mjs?test-grid-blocks')
  assert.equal(packed('q-9-258-160'),join(folder,'q-9-258-160'))
  assert.equal(packed('v-9-257-166'),join(folder,'v-9-257-166'))
  for(const key of ['q-9-262-160','h-9-257-160','v-9-259-167','h-q-9-258-160','x-9-258-160']){
    assert.equal(packed(key),undefined)
  }
})

test('map references keep Unicode and reject malformed lengths and unknown kinds',()=>{
  const name=Buffer.from('Río Guadalquivir')
  const record=Uint8Array.of(0,3,0,0,5,name.length,...name)
  assert.deepEqual(decode('10-512-512',record).labels,[
    {kind:'river',lon:0,lat:0,rank:5,name:'Río Guadalquivir'}
  ])
  assert.throws(()=>decode('10-512-512',record.slice(0,-1)),/Invalid map reference/)
  assert.throws(()=>decode('10-512-512',Uint8Array.of(0,14,0,0,5,1,65)),/Invalid map reference/)
  assert.throws(()=>decode('10-512-512',Uint8Array.of(0,1,0,0,5,1,255)))
  assert.throws(()=>decode('10-512-512',Buffer.concat(Array(513).fill(record))),/Invalid map reference/)
})

// An estimate describes exactly one ordered pair of known town centres.
// Never infer a return journey, disclose unmatched towns or mutate a
// response that the ordinary search cache may reuse.
const pair={
  schema:1,country:'ES',asOf:'2026-04-30',
  rows:[[10,40,-3,[[11,20],[12,45]]],[11,40.13,-3.1,[]],[12,40.04,-3.2,[[10,40]]]]
}
const towns=new Map(pair.rows.map(([id,lat,lon])=>[id,{id,lat,lon,country:'ES'}]))
const lookup=id=>towns.get(id)
test('driving times are directed and the source table is immutable to callers',()=>{
  const {from}=drivingIndex(pair)
  const outbound=from(lookup(10),lookup)
  assert.deepEqual([...outbound],[[11,20],[12,45]])
  assert.equal(from(lookup(11),lookup),undefined)
  assert.deepEqual([...from(lookup(12),lookup)],[[10,40]])
  outbound.delete(11)
  assert.equal(from(lookup(10),lookup).get(11),20)
})
test('missing, foreign and moved centres cannot reuse an old estimate',()=>{
  const {from}=drivingIndex(pair)
  for(const p of [undefined,{...lookup(10),country:'GB'},{...lookup(10),lat:40.138}])
    assert.equal(from(p,lookup),undefined)
  for(const p of [undefined,{...lookup(11),country:'GB'},{...lookup(11),lat:40.138}]){
    const row=from(lookup(10),id=>id===11?p:lookup(id))
    assert.deepEqual([...row],[[12,45]])
  }
})
test('an invalid road archive is rejected before use',()=>{
  for(const bad of [{schema:2},{country:'es'},{asOf:'2026-02-29'},{rows:[]},{rows:pair.rows.concat(pair.rows)},
                    {rows:[[10,150,-30,[]]]},{rows:[[10,40,210,[]]]}])
    assert.throws(()=>drivingIndex({...pair,...bad}))
  for(const links of [[[10,10]],[[12,25]],[[11,30],[11,45]],[[11,0]],[[11,27]],[[11,65]],[[11,null]]])
    assert.throws(()=>drivingIndex({...pair,rows:[[10,40,-3,links],[11,40.1,-3,[]]]}))
})

test('one travel library covers several regions without leaking across partial extracts',()=>{
  const north=drivingIndex(pair)
  const west=drivingIndex({...pair,country:'US',asOf:'2026-05-01'})
  const other=id=>({...lookup(id),country:'US'})
  const library=drivingLibrary([north,null,west])
  assert.deepEqual(library.countries,['ES','US'])
  assert.deepEqual([...library.from(other(10),other)],[[11,20],[12,45]])
  assert.equal(library.from(other(10),lookup),undefined)
  assert.equal(library.from({...other(10),id:13},other),undefined)
  assert.equal(library.from(other(11),other),undefined)
  assert.equal(drivingLibrary([north,north]),null)
  // Two builders claimed origin 10. Only that row is ambiguous.
  const overlapping=drivingIndex({...pair,rows:[pair.rows[0],pair.rows[1],[12,40.04,-3.2,[]]]})
  const partial=drivingLibrary([north,overlapping,west])
  assert.equal(partial.from(lookup(10),lookup),undefined)
  assert.deepEqual([...partial.from(lookup(12),lookup)],[[10,40]])
  assert.deepEqual([...partial.from(other(10),other)],[[11,20],[12,45]])
})
