// The closed bundle already contains the full location lists used by
// popular searches. Typically only a few cities change after an admission.
// Copy runs from that exact bundle by position. New rows stay literal, so
// reordering cities and adding destinations need no special case.
import {createHash} from 'node:crypto'

const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex')
const maximum=200000
const id=row=>typeof row==='number'?row:row?.id
const fail=()=>{throw Error('Invalid community city list')}

function pack(rows,base){
  if(!Array.isArray(rows)||!Array.isArray(base)||rows.length>maximum)fail()
  const byId=new Map(base.map((p,i)=>[id(p),i]))
  const chunks=[]
  for(const row of rows){
    if(!Number.isSafeInteger(id(row))||Array.isArray(row))fail()
    const index=byId.get(id(row))
    if(index===undefined||JSON.stringify(base[index])!==JSON.stringify(row)){
      chunks.push(row)
      continue
    }
    const last=chunks.at(-1)
    if(Array.isArray(last)&&last[0]+last[1]===index)last[1]++
    else chunks.push([index,1])
  }
  return {chunks,length:rows.length,digest:digest(rows)}
}

function restore({chunks,length,digest:expected},base){
  if(!Array.isArray(base)||!Number.isSafeInteger(length)||length<0||length>maximum||
     !Array.isArray(chunks)||chunks.length>length)fail()
  const rows=[]
  for(const chunk of chunks){
    if(!Array.isArray(chunk)){
      if(!Number.isSafeInteger(id(chunk))||rows.length===length)fail()
      rows.push(chunk)
      continue
    }
    const [start,count]=chunk
    if(chunk.length!==2||!Number.isSafeInteger(start)||start<0||!Number.isSafeInteger(count)||
       count<=0||start+count>base.length||rows.length+count>length)fail()
    for(let i=0;i<count;i++)rows.push(base[start+i])
  }
  if(rows.length!==length||digest(rows)!==expected)fail()
  return rows
}

// Lookups are restricted to the prepared examples table. The wire format
// cannot supply SQL, filesystem paths or arbitrary rows in other tables.
export function exampleReader(db,info){
  const ids=new Map(info.examples)
  const lookup=db.prepare('select bytes from examples where id=?')
  return key=>{
    const ref=ids.get(key)
    if(!ref)return
    const row=lookup.get(ref.full)
    if(!row)fail()
    return JSON.parse(Buffer.from(row.bytes))
  }
}

export function packExamples(ui,cityOrder,read){
  const popular={},changes=[]
  for(const [key,data] of Object.entries(ui.popular)){
    const source=data.local||data
    if(source.places?.length>=100){
      const base=read(key)
      const places=(base?.local||base)?.places
      if(places){
        const compact={...source,places:pack(source.places,places)}
        popular[key]=data.local?{...data,local:compact}:compact
        changes.push(key)
        continue
      }
    }
    popular[key]=data
  }
  return {popular,changes,cityOrder:pack(ui.cityOrder,cityOrder)}
}

export function restoreExamples(ui,cityOrder,read){
  const popular={...ui.popular}
  if(!Array.isArray(ui.changes)||ui.changes.length>128||new Set(ui.changes).size!==ui.changes.length)fail()
  for(const key of ui.changes){
    if(typeof key!=='string'||!Object.hasOwn(popular,key))fail()
    const data=popular[key],base=read(key)
    const source=data.local||data
    const full={...source,places:restore(source.places,(base?.local||base)?.places)}
    popular[key]=data.local?{...data,local:full}:full
  }
  return {cityOrder:restore(ui.cityOrder,cityOrder),popular}
}
