import test from 'node:test'
import assert from 'node:assert/strict'
import terrainRenderer from './paint.js'
import {coverageManifest} from './coverage.mjs'
import {address,sheet,slots,xyz} from './world-grid.mjs'

test('the offline index and filenames agree at every level boundary',()=>{
  for(let z=7;z<=10;z++){
    const last=2**z-1
    for(const [x,y] of [[0,0],[1,last],[last,1],[last,last]]){
      assert.equal(xyz(address(z,x,y)),[z,x,y].join('-'))
    }
  }
  assert.equal(address(10,1023,1023),slots-1)
  for(const value of [-1,0.5,slots])assert.throws(()=>xyz(value),/Invalid map slot/)
})

const path='/map-urban/1234abcd/',world='/map-urban/1234567890abcdef/'
const bytes=new Uint8Array([0,3,1,1,2,1,65])
const page=(x,y,grid,versions)=>JSON.parse(sheet(x,y,grid,versions))
const response=body=>({ok:true,status:200,json:async()=>body})
const body=()=>({ok:true,status:200,arrayBuffer:async()=>bytes})
function scenario(load){
  const renderer=terrainRenderer()
  renderer.resident=view=>({view,keys:view.keys})
  const calls=[]
  const queue=terrainRenderer.queue(renderer,(url,options)=>{
    assert.equal(options.credentials,'omit')
    assert.equal(options.referrerPolicy,'no-referrer')
    assert.equal(options.redirect,'error')
    calls.push(url)
    return load(url)
  })
  return {calls,run:(keys,folder=world)=>queue.load({view:{keys},grids:{world:folder},blocks:1,path}),cancel:queue.cancel}
}

test('world mode removes the country directory from the page and honours the 40-cell ceiling',async()=>{
  const config=coverageManifest({world,blocks:1,path},()=>assert.fail('Country lookup'))
  assert.deepEqual(config,{world,blocks:1,path,maps:[]})
  const {cells}=terrainRenderer()
  const view={lon:179.999,lat:-10,W:760,H:450,cx:380,cy:225,r:86000,top:0,bottom:0}
  const keys=cells(view,{world})
  assert(keys.length<=40&&keys.some(k=>k.startsWith('10-0-'))&&keys.some(k=>k.startsWith('10-1023-')))
  assert.deepEqual(cells({...view,r:1234},{world}),[])
  const {calls,run}=scenario(()=>assert.fail('Empty overview must not make requests'))
  assert.deepEqual((await run([])).tiles,[])
  assert.deepEqual(calls,[])
})

test('crossing coverage boundaries reuses the appropriate frozen tile URLs and full-surface templates',async()=>{
  const grid=Buffer.alloc(slots)
  const rev='/map-urban/bbccaa00/'
  grid[address(10,70,80)]=1
  grid[address(10,70,81)]=3
  grid[address(10,71,81)]=4
  const {calls,run}=scenario(async url=>url.endsWith('coverage.json')?
    response(page(1,1,grid,{'10-70-80':rev})):body())
  const keys=['10-70-80','10-71-80','10-70-81','10-71-81']
  const result=await run(keys)
  assert.deepEqual(calls,[world+'g-1-1-coverage.json',rev+keys[0],world+keys[1]])
  assert.equal(result.tiles.length,keys.length)
  assert.deepEqual(result.tiles[2],terrainRenderer().decode(keys[2],terrainRenderer().surface(6)))
  assert.deepEqual(result.tiles[3],terrainRenderer().decode(keys[3],terrainRenderer().surface(7)))
  assert.deepEqual((await run(keys)).tiles,result.tiles)
  assert.equal(calls.length,3)
})

test('a late sheet after dragging may only populate the local cache',async()=>{
  const grid=Buffer.alloc(slots,2)
  let release
  const gate=new Promise(resolve=>{release=resolve})
  const {calls,run,cancel}=scenario(async url=>{
    if(url.endsWith('g-0-0-coverage.json'))await gate
    return response(page(url.endsWith('g-0-0-coverage.json')?0:15,0,grid))
  })
  const stale=run(['10-0-0'])
  cancel(true)
  const current=await run(['10-1023-0'])
  release()
  assert.equal(await stale,undefined)
  assert.equal(current.tiles.length,1)
  assert.equal((await run(['10-0-0','10-1023-0'])).tiles.length,2)
  assert.equal(calls.length,2)
})

test('invalid sheets and prefixes never turn into arbitrary network requests',async()=>{
  const {calls,run}=scenario(async()=>response({7:[1,1,1,1,'X']}))
  await assert.rejects(run(['10-0-0'],'https://third-party.invalid/'),/Invalid world directory/)
  await assert.rejects(run(['10-0-0']),/Bad world coverage/)
  assert.deepEqual(calls,[world+'g-0-0-coverage.json'])
})

test('the margin supplies a nearby pan and a different zoom without a second sheet',async()=>{
  const grid=Buffer.alloc(slots,4)
  const {calls,run}=scenario(async()=>response(page(0,0,grid)))
  await run(['10-63-31'])
  await run(['10-64-31','10-65-31'])
  await run(['8-16-9'])
  assert.deepEqual(calls,[world+'g-0-0-coverage.json'])
})
