import test from 'node:test'
import assert from 'node:assert/strict'
import {gzipSync} from 'node:zlib'
import {mkdtempSync,writeFileSync as write,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {compressPack} from './build/atlas.mjs'
import atlasReader from './archive.js'
import {readAtlas} from './release.mjs'
import terrainRenderer from './paint.js'
import {sha} from './world-grid.mjs'

const base='https://files.example.org/'+'a'.repeat(24)+'/'
const tile=Buffer.from([0,3,1,1,2,1,65])
const url='/map-urban/1234567890abcdef/'

function archive(files){
  const calls=[]
  const reader=atlasReader(base,async (href,options)=>{
    const {credentials,referrerPolicy,redirect}=options
    assert.deepEqual([credentials,referrerPolicy,redirect],['omit','no-referrer','error'])
    assert(href.startsWith(base))
    const key=href.slice(base.length)
    calls.push(key)
    const value=files[key]
    return value?new Response(value):new Response('Not found',{status:404})
  })
  return {reader,calls}
}

test('geographic packs share a fetch across adjacent cells and draw water without a file',async()=>{
  const keys=['10-70-80','10-71-80','10-72-80','10-73-80']
  const rows={}
  for(let z=7;z<10;z++)rows[z]=[0,0,1,1,'4','AAA=']
  rows[10]=[70,80,4,1,'0021',Buffer.from([44,1,44,1,0,0,44,1]).toString('base64')]
  const {reader,calls}=archive({'g-1-1.bin':gzipSync(JSON.stringify(rows)),
    't-300.bin':compressPack([0,1,3].map(i=>[keys[i],tile]))})
  const renderer=terrainRenderer()
  renderer.resident=view=>({view,keys:view.keys})
  const queue=terrainRenderer.queue(renderer,()=>assert.fail('Private tile URL'),reader)
  const run=keys=>queue.load({view:{keys},grids:{world:url},path:url,blocks:1})
  assert.deepEqual((await run([])).tiles,[])
  assert.deepEqual(calls,[])
  const result=await run(keys.slice(0,3))
  assert.equal(result.tiles.length,3)
  assert.deepEqual(result.tiles[2],renderer.decode(keys[2],renderer.surface(6)))
  assert.equal((await run(keys)).tiles.length,4)
  assert.deepEqual(calls,['g-1-1.bin','t-300.bin'])
})

test('the route key authenticates exactly one network in the selected file',async()=>{
  const bytes=Buffer.from('test network')
  const key=sha(bytes).slice(0,24),name='r-'+(parseInt(key.slice(0,4),16)>>>3)+'.bin'
  const {reader,calls}=archive({[name]:compressPack([['other',tile],[key,bytes]])})
  assert.deepEqual(Buffer.from(await reader.road(key)),bytes)
  await assert.rejects(reader.road('../'+key))
  assert.deepEqual(calls,[name])
  for(const entry of [[key,tile],['other',bytes]]){
    const broken=archive({[name]:compressPack([entry])})
    await assert.rejects(broken.reader.road(key),/Invalid map archive/)
  }
})

test('a malformed or missing pack fails without retries, path traversal or unlimited inflation',async()=>{
  const {reader,calls}=archive({})
  await assert.rejects(reader.sheet('../g-0-0-coverage.json'))
  await assert.rejects(reader.sheet('g-16-0-coverage.json'))
  for(const id of [0,1.1,'1',65536])await assert.rejects(reader.tiles(id,[]))
  assert.deepEqual(calls,[])
  await assert.rejects(reader.tiles(1,['x']))
  assert.deepEqual(calls,['t-1.bin'])
  for(const bad of [
    Buffer.from('not gzip'),gzipSync(Buffer.alloc(4*1024*1024+1)),
    compressPack([['x',tile],['x',tile]]),compressPack([['x',Buffer.alloc(131073)]]),
    compressPack([['other',tile]]),gzipSync(Buffer.alloc(9,255))
  ]){
    const {reader,calls}=archive({'t-1.bin':bad})
    await assert.rejects(reader.tiles(1,['x']))
    assert.deepEqual(calls,['t-1.bin'])
  }
})

test('the public build binds an exact origin and rejects mixed or modified runtime files',t=>{
  const dir=mkdtempSync(join(tmpdir(),'map-release-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const hashes={}
  for(const [name,body] of [['index.json','{}'],['times.sqlite','fixture'],
    ['world.json',JSON.stringify({format:1,base:sha('{}'),path:url})]]){
    write(join(dir,name),body)
    hashes[name]=sha(body)
  }
  write(join(dir,'atlas.json'),JSON.stringify({format:1,release:'a'.repeat(24),world:url,hashes,
    counts:{cells:1,sheets:256,networks:1,estimates:1},countries:['ES'],dates:['2026-12-16']}))
  const origin=new URL(base).origin
  assert.equal(readAtlas(dir,origin).url,base)
  for(const host of ['',base,'http://other.example.org','https://*.example.org',
    'https://other.example.org;','https://user@example.org',origin+' extra']){
    assert.throws(()=>readAtlas(dir,host))
  }
  write(join(dir,'times.sqlite'),'other edition')
  assert.throws(()=>readAtlas(dir,origin),/digest mismatch/)
})
