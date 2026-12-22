import {isProxy,isStringObject} from 'node:util/types'
import {registryKeyCoordinates} from './registry-delivery.mjs'

const count=value=>Number.isSafeInteger(value)&&value>=0

function record(value,size){
  if(!value||typeof value!=='object'||isProxy(value)||Array.isArray(value))throw Error()
  const proto=Object.getPrototypeOf(value)
  if((proto!==null&&proto!==Object.prototype)||Reflect.ownKeys(value).length!==size)throw Error()
}

function field(record,name){
  const entry=Object.getOwnPropertyDescriptor(record,name)
  if(!entry?.enumerable||!Object.hasOwn(entry,'value'))throw Error()
  return entry.value
}

// As in local review, accept one-shot iterators without invoking accessors.
function member(object,name){
  for(let owner=object;owner!==null;owner=Object.getPrototypeOf(owner)){
    if(isProxy(owner)||(typeof owner!=='object'&&typeof owner!=='function'))throw Error()
    const entry=Object.getOwnPropertyDescriptor(owner,name)
    if(!entry)continue
    if(!Object.hasOwn(entry,'value')||isProxy(entry.value))throw Error()
    return entry.value
  }
}

function* observations(rows){
  if(isStringObject(rows))throw Error()
  const start=member(rows,Symbol.iterator)
  if(Array.isArray(rows)&&start===Array.prototype.values){
    for(let i=0;i<rows.length;i++)yield field(rows,i)
    return
  }
  const iterator=Reflect.apply(start,rows,[])
  let done=false
  try{
    const next=member(iterator,'next')
    while(!done){
      const step=Reflect.apply(next,iterator,[])
      done=Boolean(member(step,'done'))
      if(!done)yield member(step,'value')
    }
  }finally{
    if(!done){
      const close=member(iterator,'return')
      if(close!=null)Reflect.apply(close,iterator,[])
    }
  }
}

function priority(a,b){
  return b.historical-a.historical||b.exact-a.exact||Buffer.compare(a.bytes,b.bytes)
}

function candidates(rows){
  const byKey=new Map()
  let index=0
  for(const row of observations(rows)){
    record(row,3)
    const key=field(row,'key'),historical=field(row,'historical'),exact=field(row,'exact')
    const ats=registryKeyCoordinates(key)?.ats
    if(!ats||ats==='workday'||ats==='oraclecloud'||!count(historical)||typeof exact!=='boolean')throw Error()

    // Keep one actual observation. Never add counts or borrow another row's link.
    const prior=byKey.get(key)
    const item={index,ats,historical,exact,bytes:prior?.bytes??Buffer.from(key)}
    if(!prior||priority(item,prior)<0)byKey.set(key,item)
    index++
  }
  return [...byKey.values()].sort(priority)
}

/**
 * Rank pre-screened keys from one directory snapshot for offline review only.
 * Keep the largest single count per key. Ties prefer literal links, then
 * the full UTF-8 key, then the earliest identical copy. Both caps are
 * required nonnegative safe integers. A zero cap still validates all rows.
 * Reserve one place per provider, best heads first. After that, only the
 * caps constrain the highest remaining historical counts.
 * @param {Iterable<{key:string,historical:number,exact:boolean}>} rows
 * @param {{limit:number,perProvider:number}} options
 * @returns {number[]} Zero-based input positions, never permission to read.
 */
export function rankDirectory(rows,options){
  try{
    record(options,2)
    const limit=field(options,'limit'),perProvider=field(options,'perProvider')
    if(!count(limit)||!count(perProvider))throw Error()
    // Partition a single sorted stream, counting each head against its cap.
    const heads=[],rest=[],used=new Map()
    for(const {ats,index} of candidates(rows)){
      const taken=used.get(ats)??0
      if(taken>=perProvider)continue
      if(taken===0)heads.push(index)
      else rest.push(index)
      used.set(ats,taken+1)
    }
    return heads.concat(rest).slice(0,limit)
  }catch{
    const error=TypeError('Invalid directory priority input')
    error.stack=error.toString()
    throw error
  }
}
