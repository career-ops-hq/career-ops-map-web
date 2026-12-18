// Release gate for public static storage. Reopen every pack with the actual
// browser reader and compare every decoded record with the checked inventory.
// Never upload a directory merely because it has the right aggregate size.
import assert from 'node:assert/strict'
import {readFileSync as read,lstatSync,readdirSync} from 'node:fs'
import {join,resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import {gunzipSync} from 'node:zlib'
import {sha,slots,address,scanWorld,scanSheets,xyz} from '../world-grid.mjs'
import atlasReader from '../archive.js'
import {openTimes} from './open-times.mjs'

export async function checkAtlas(folder,stage){
  const runtime=join(folder,'runtime'),root=join(folder,'public')
  const {release,inventory,hashes,counts}=JSON.parse(read(join(runtime,'atlas.json')))
  assert.match(release,/^[a-f0-9]{24}$/)
  const src=join(root,release)
  const regular=file=>assert(lstatSync(file).isFile(),file)
  assert(lstatSync(root).isDirectory()&&lstatSync(src).isDirectory())
  assert.deepEqual(readdirSync(root),[release])
  const index=join(src,'manifest.json')
  regular(index)
  const raw=read(index)
  assert.equal(sha(raw).slice(0,24),release)
  const {files,license,counts:publicCounts}=JSON.parse(raw)
  assert.deepEqual(publicCounts,counts)
  assert.equal(license,'https://opendatacommons.org/licenses/odbl/1-0/')
  assert.deepEqual(readdirSync(src).sort(),[...files.map(([name])=>name),'manifest.json'].sort())
  const paths=new Map()
  let bytes=raw.length
  for(const [name,n,hash] of files){
    assert(/^(?:[tr]-\d+\.bin|g-\d+-\d+\.bin|times\.jsonl\.gz)$/.test(name)&&!paths.has(name))
    const path=join(src,name)
    regular(path)
    const body=read(path)
    assert.equal(body.length,n)
    assert(n<=24*1024*1024)
    assert.equal(sha(body),hash,name)
    paths.set(name,path);bytes+=n
  }
  const input=read(join(stage,'inventory.ndjson'))
  assert.equal(sha(input),inventory)
  const expected=new Map(),roads=new Map(),sheets=new Map()
  for(const line of input.toString('utf8').trimEnd().split('\n')){
    const {path,type,decoded}=JSON.parse(line),key=path.split('/').pop()
    if(type==='cells')expected.set(key,decoded)
    if(type==='roads')roads.set(key,decoded)
    if(type==='sheets')sheets.set(key,decoded)
  }
  function load(name){
    assert(paths.has(name),name)
    return read(paths.get(name))
  }
  const reader=atlasReader('',async(name,options)=>{
    assert.equal(options.credentials,'omit')
    assert.equal(options.referrerPolicy,'no-referrer')
    assert.equal(options.redirect,'error')
    return new Response(load(name))
  })
  const directory=new Map(),seen=new Uint8Array(slots),groups=new Uint16Array(slots)
  scanSheets(name=>directory.set(name,reader.sheet(name)))
  for(const [name,response] of directory){
    const sheet=await response
    for(let z=7;z<=10;z++){
      const [l,t,w,h,mask,ids]=sheet[z]
      for(let j=0;j<h;j++)for(let i=0;i<w;i++){
        const slot=address(z,l+i,t+j),offset=j*w+i
        assert.equal(Number(mask[offset])<2,ids[offset]>0)
        if(seen[slot])assert.equal(groups[slot],ids[offset])
        seen[slot]=1
        groups[slot]=ids[offset]
      }
      sheet[z].pop()
    }
    const original=JSON.parse(gunzipSync(read(join(stage,'objects',
      JSON.parse(read(join(runtime,'world.json'))).path,name))))
    delete original.versions
    assert.deepEqual(sheet,original)
    sheets.delete(name)
  }
  assert(!sheets.size)
  const packs=new Map()
  scanWorld(slot=>{
    assert(seen[slot])
    const id=groups[slot]
    if(!id)return
    if(!packs.has(id))packs.set(id,[])
    packs.get(id).push(xyz(slot))
  })
  function keysIn(name){
    const bytes=gunzipSync(load(name),{maxOutputLength:4*1024*1024})
    return JSON.parse(bytes.toString('utf8',4,4+bytes.readUInt32LE())).map(([key])=>key)
  }
  for(const [id,keys] of packs){
    assert.deepEqual(keysIn('t-'+id+'.bin').sort(),[...keys].sort())
    for(const [i,data] of (await reader.tiles(id,keys)).entries()){
      assert.equal(sha(data),expected.get(keys[i]))
      expected.delete(keys[i])
    }
  }
  assert.equal(expected.size,0)
  assert.equal(packs.size,counts.tiles)
  const open=openTimes(join(runtime,'times.sqlite'),hashes['extra.drive']?join(runtime,'extra.drive'):undefined)
  assert(gunzipSync(open.bytes).equals(gunzipSync(load('times.jsonl.gz'),{maxOutputLength:256*1024*1024})))
  let roadFiles=0
  for(const file of paths.keys()){
    if(!file.startsWith('r-'))continue
    roadFiles++
    const keys=keysIn(file)
    for(const key of keys){
      assert(open.keys.delete(key))
      assert.equal('r-'+(parseInt(key.slice(0,4),16)>>>3)+'.bin',file)
      assert.equal(sha(new Uint8Array(await reader.road(key))),roads.get(key))
      roads.delete(key)
    }
  }
  assert.equal(roadFiles,counts.roadFiles)
  assert(!roads.size&&!open.keys.size&&paths.size===roadFiles+packs.size+directory.size+1)
  return {release,assets:paths.size+1,bytes,...counts,slots}
}

if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
  assert(process.argv.length===4,'Usage: node check-atlas.mjs atlas-folder checked-stage')
  console.log(JSON.stringify(await checkAtlas(...process.argv.slice(2).map(p=>resolve(p)))))
}
