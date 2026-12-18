// Optional, offline static export. Exchange disk space for fewer browser
// requests, retaining single cells for the share renderer and clipped edges.
// No code in the request handler combines, fetches or recompresses tiles.
import assert from 'node:assert/strict'
import {constants,copyFileSync,mkdirSync,readFileSync as read,writeFileSync as write} from 'node:fs'
import {join,resolve} from 'node:path'
import {createHash} from 'node:crypto'
import {gzipSync,gunzipSync} from 'node:zlib'
import {pathToFileURL} from 'node:url'
import terrainRenderer from '../paint.js'
import {compactCell} from './compact-cells.mjs'

// This same allowlist controls the exporter. Never discover new files by
// recursively copying the local work directory, which also holds metadata.
export function gridKeys(index,surfaces=new Map()){
  const keys=new Set()
  for(const [z,rects] of Object.entries(index.grids)){
    assert(/^(?:[7-9]|10)$/.test(z))
    for(const [l,t,r,b,,mask=''] of rects){
      assert([l,t,r,b].every(v=>Number.isInteger(v)&&v>=0&&v<2**z)&&l<=r&&t<=b)
      assert(typeof mask==='string'&&/^[067]*$/.test(mask)&&mask.length<=(r-l+1)*(b-t+1),'Bad terrain mask')
      for(let x=l;x<=r;x++)for(let y=t;y<=b;y++){
        const key=z+'-'+x+'-'+y
        const kind=Number(mask[(y-t)*(r-l+1)+x-l])||0
        if(keys.has(key))assert.equal(kind,surfaces.get(key)||0,'Conflicting surfaces across markets')
        if(kind)surfaces.set(key,kind)
        keys.add(key)
      }
    }
  }
  assert(keys.size)
  return keys
}

// The last *published* inventory lets extensions preserve the immutable
// URLs of unmodified squares. A partial square, a new combo, a modified
// landmark or an encoding change gets a new directory. No indirection
// or lookups on a server are needed when somebody opens a map.
function priorFiles(folder){
  const files=new Map()
  if(!folder)return files
  for(const line of read(join(folder,'inventory.ndjson'),'utf8').trim().split('\n')){
    const {type,path,sha256}=JSON.parse(line)
    if(type==='roads')continue
    const match=/^(\/map-urban\/[a-f0-9]{8,64}\/)([^/]+)$/.exec(path)
    assert(match&&/^[a-f0-9]{64}$/.test(sha256)&&!files.has(match[2]),'Invalid previous map inventory')
    files.set(match[2],{path:match[1],sha256})
  }
  return files
}

export function bundleCells(src,out,previous,compact=false){
  const index=JSON.parse(read(join(src,'index.json')))
  assert(!index.blocks&&!index.versions&&/^\/map-urban\/[a-f0-9]+\/$/.test(index.path),'Use an original urban edition')
  const {block,square:baseKey,surface,delivery}=terrainRenderer()
  const surfaces=new Map()
  const sea=surface(6),land=surface(7)
  const prior=priorFiles(previous),reuse=new Map()
  const keys=gridKeys(index,surfaces)
  assert(!surfaces.size,'An original source must have complete tiles')
  assert(resolve(src)!==resolve(out))
  mkdirSync(out)
  const hash=createHash('sha256').update('blocks-v1').update(index.path)
  let groups=0,bytes=0
  // Iterate one aligned square at a time so memory is independent of
  // published area. Both horizontal and vertical pairs reuse the same data.
  const squares=new Map()
  for(const key of keys){
    const base=baseKey(key)
    if(!squares.has(base))squares.set(base,[])
    squares.get(base).push(key)
  }
  for(const [base,square] of squares){
    const data=new Map()
    // A template has no public file. Take the previous prefix from
    // the first file that is actually part of the static edition.
    let prefix
    function include(key,bytes){
      hash.update(key).update(bytes)
      if(prefix===null)return
      const old=prior.get(key)
      if(!old||prefix&&old.path!==prefix||createHash('sha256').update(bytes).digest('hex')!==old.sha256)prefix=null
      else prefix=old.path
    }
    for(const key of square){
      const file=join(src,key)
      const input=read(file)
      const original=gunzipSync(input,{maxOutputLength:131072})
      const raw=compact?compactCell(original):original
      const compressed=raw===original?input:gzipSync(raw)
      const head=Buffer.alloc(4)
      head.writeUInt32LE(raw.length)
      data.set(key,Buffer.concat([head,raw]))
      if(raw===original)copyFileSync(file,join(out,key),constants.COPYFILE_FICLONE|constants.COPYFILE_EXCL)
      else write(join(out,key),compressed,{flag:'wx'})
      if(compact&&(raw.equals(sea)||raw.equals(land)))surfaces.set(key,raw[0])
      else include(key,compressed)
    }
    for(const key of square)for(const kind of ['q','h','v']){
      const group=block(kind,key)
      if(!group||!group.keys.every(k=>data.has(k))||delivery(group,surfaces)!==group)continue
      const packed=gzipSync(Buffer.concat(group.keys.map(k=>data.get(k))),{level:6})
      include(group.name,packed)
      write(join(out,group.name),packed,{flag:'wx'})
      groups++
      bytes+=packed.byteLength
    }
    if(prefix)reuse.set(base,prefix)
    // An entirely uniform square needs neither a URL nor an override.
    if(prefix===undefined)squares.delete(base)
  }
  if(surfaces.size){
    // Within a rectangle each character is a cell, in row-major order.
    // 0 means a real file. Trailing zeroes and empty masks are omitted.
    for(const [z,rects] of Object.entries(index.grids))for(const rect of rects){
      const [l,t,r,b]=rect
      let mask=''
      for(let y=t;y<=b;y++)for(let x=l;x<=r;x++)mask+=surfaces.get(z+'-'+x+'-'+y)||'0'
      const end=Math.max(mask.lastIndexOf('6'),mask.lastIndexOf('7'))+1
      if(end)rect[5]=mask.slice(0,end)
    }
  }
  index.blocks=1
  index.path='/map-urban/'+hash.digest('hex').slice(0,16)+'/'
  if(reuse.size){
    // Default to the most common prefix. After a small release the only
    // extra browser data is a handful of exceptions for the active market.
    const counts=new Map([[index.path,squares.size-reuse.size]])
    for(const dir of reuse.values())counts.set(dir,(counts.get(dir)||0)+1)
    const [primary]=[...counts.keys()].sort((a,b)=>counts.get(b)-counts.get(a)||a.localeCompare(b))
    const overrides={}
    for(const base of squares.keys()){
      const dir=reuse.get(base)||index.path
      if(dir!==primary)overrides[base]=dir
    }
    index.path=primary
    if(Object.keys(overrides).length)index.versions=overrides
  }
  write(join(out,'index.json'),JSON.stringify(index),{flag:'wx'})
  return {cells:keys.size,groups,bytes,path:index.path,reusedSquares:reuse.size}
}

if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
  const compact=process.argv[2]==='--compact'
  const args=process.argv.slice(compact?3:2)
  assert([2,3].includes(args.length),'Usage: node bundle-cells.mjs [--compact] source-dir new-dir [previous-stage]')
  console.log(bundleCells(args[0],args[1],args[2],compact))
}
