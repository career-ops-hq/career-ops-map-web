// The publisher can scan the closed bundle. A replica needs just one named
// JSON resource per delta. Literals keep the existing [path, base64] format.
import {hash} from 'node:crypto'

const limit=64*1024*1024
const width=24,stride=64,maxParts=4096
const asset=/^\/map-assets\/[a-f0-9]{24}-([A-Za-z0-9_-]+)\.([A-Za-z0-9]+)$/
const reject=()=>{throw Error('Invalid community asset delta')}

function kind(path){
  const match=typeof path==='string'&&asset.exec(path)
  if(match&&match[2]==='json'&&match[1]!=='company')return match[1]
}

function entries(files){
  if(!Array.isArray(files)||files.length>25000)reject()
  const seen=new Set()
  for(const entry of files){
    if(!Array.isArray(entry)||entry.length!==2)reject()
    const [path]=entry
    if(typeof path!=='string'||!asset.test(path)||seen.has(path))reject()
    seen.add(path)
  }
}

// Node accepts whitespace, URL-safe variants and partial padding. Check
// canonical base64 without materializing a second copy of a large literal.
function literalSize(text,remaining){
  if(typeof text!=='string'||text.length%4)reject()
  const size=Buffer.byteLength(text,'base64')
  if(size>remaining||!/^[A-Za-z0-9+/]*={0,2}$/.test(text))reject()
  // Only the final quartet can contain unused bits.
  const tail=text.slice(-4)
  if(tail.endsWith('=')&&Buffer.from(tail,'base64').toString('base64')!==tail)reject()
  return size
}

// Index sparse, exact byte windows. Latin-1 keeps offsets byte-aligned even
// across escaped JSON and multi-byte names. Shared headers get no vote.
function samples(paths,base){
  const index=new Map()
  let remaining=limit
  for(const path of paths.sort()){
    if(remaining<width)break
    const bytes=base.get(path)
    if(!Buffer.isBuffer(bytes))reject()
    if(bytes.length>remaining)continue
    remaining-=bytes.length
    const source={path,text:bytes.toString('latin1')}
    for(let i=0;i+width<=bytes.length;i+=stride){
      const key=source.text.slice(i,i+width)
      const old=index.get(key)
      if(old===undefined)index.set(key,{source,offset:i})
      else if(old&&old.source!==source)index.set(key,null)
    }
  }
  return index
}

function delta(raw,bytes,index){
  const text=bytes.toString('latin1')
  const votes=new Map()
  let best,score=0
  // Scan at every alignment so an insertion does not shift the rest of
  // the file out of reach. Each vote represents a non-overlapping window.
  for(let i=0;i+width<=text.length;i++){
    const source=index.get(text.slice(i,i+width))?.source
    if(!source)continue
    const n=(votes.get(source)||0)+1
    votes.set(source,n)
    if(n>score){best=source;score=n}
    i+=width-1
  }
  if(!best)return raw
  const parts=[]
  let start=0
  for(let i=0;i+width<=text.length;){
    const hit=index.get(text.slice(i,i+width))
    if(hit?.source!==best){i++;continue}
    // Expand both ways to send just the changed bytes between long runs.
    let from=i,offset=hit.offset
    while(from>start&&offset>0&&text[from-1]===best.text[offset-1]){from--;offset--}
    i+=width
    while(i<text.length&&text[i]===best.text[offset+i-from])i++
    if(from>start)parts.push(bytes.toString('base64',start,from))
    parts.push([offset,i-from])
    if(parts.length>=maxParts)return raw
    start=i
  }
  if(start<bytes.length)parts.push(bytes.toString('base64',start))
  const patch=[best.path,bytes.length,parts]
  return JSON.stringify(patch).length<raw.length?patch:raw
}

export function packFiles(files,base){
  entries(files)
  const groups=new Map()
  let remaining=limit
  const packed=files.map(([path,raw],i)=>{
    const size=literalSize(raw,remaining)
    remaining-=size
    const type=kind(path)
    if(type&&size>=128){
      if(!groups.has(type))groups.set(type,{paths:[],targets:[]})
      groups.get(type).targets.push(i)
    }
    return [path,raw]
  })
  if(groups.size)for(const path of base.keys())groups.get(kind(path))?.paths.push(path)
  // Keep only one type's index live at a time. Never load audio, artwork
  // or individual employer profiles while looking for reusable content.
  for(const {paths,targets} of groups.values()){
    if(!paths.length)continue
    const index=samples(paths,base)
    for(const i of targets){
      const raw=packed[i][1]
      packed[i][1]=delta(raw,Buffer.from(raw,'base64'),index)
    }
  }
  return packed
}

function apply(path,patch,base,remaining){
  if(!Array.isArray(patch)||patch.length!==3)reject()
  const [ref,size,parts]=patch
  const type=kind(path)
  if(!type||kind(ref)!==type||!Number.isSafeInteger(size)||size<width||size>remaining||
     !Array.isArray(parts)||!parts.length||parts.length>maxParts||!base.has(ref))reject()
  const original=base.get(ref)
  if(!Buffer.isBuffer(original))reject()
  const bytes=Buffer.alloc(size)
  let written=0,copied=false
  for(const part of parts){
    if(typeof part==='string'){
      const n=literalSize(part,size-written)
      if(!n||bytes.write(part,written,n,'base64')!==n)reject()
      written+=n
    }else{
      if(!Array.isArray(part)||part.length!==2)reject()
      const [offset,length]=part
      if(!Number.isSafeInteger(offset)||offset<0||!Number.isSafeInteger(length)||length<width||
         length>size-written||offset>original.length-length)reject()
      written+=original.copy(bytes,written,offset,offset+length)
      copied=true
    }
  }
  if(written!==size||!copied)reject()
  return bytes
}

export function restoreFiles(packed,base){
  entries(packed)
  let remaining=limit
  return packed.map(([path,value])=>{
    const literal=typeof value==='string'
    if(literal)literalSize(value,remaining)
    const bytes=literal?Buffer.from(value,'base64'):apply(path,value,base,remaining)
    remaining-=bytes.length
    // A valid in-range copy can still point at the wrong record.
    if(!path.startsWith('/map-assets/'+hash('sha256',bytes).slice(0,24)+'-'))reject()
    return [path,literal?value:bytes.toString('base64')]
  })
}
