// Compare a verified receipt with two complete core snapshots, withdrawals
// included. An addition between revisions says nothing about its cause.
import {isAsyncFunction,isPromise} from 'node:util/types'

const check=ok=>{if(!ok)throw Error()}
const boardKey=/^board\n[^\s\p{Cc}]+\n[^\s\p{Cc}]*\n[^\s\p{Cc}]+$/u
const named=value=>typeof value==='string'&&value.isWellFormed()&&
  !/[\p{Cc}\p{Zl}\p{Zp}]/u.test(value)&&/[^\s\p{Default_Ignorable_Code_Point}]/u.test(value)
const counts=()=>({total:0,added:0,existing:0,retired:0,absent:0,review:0})

// Use the ledger's two independent collision checks across both channels.
// Only the receipt needs indexing, regardless of the size of the registry.
function indexReceipt(entries){
  check(Array.isArray(entries)&&entries.length>=1&&entries.length<=200)
  const byKey=new Map(),byUrl=new Map()
  for(let i=0;i<entries.length;i++){
    const entry=entries[i]
    const {key,url,origin,name}=entry
    check(origin==='inbox'||origin==='public')
    check(name===''||named(name))
    check(typeof key==='string'&&key.isWellFormed()&&boardKey.test(key))
    const parsed=typeof url==='string'&&URL.parse(url)
    check(parsed?.protocol==='https:'&&(url===parsed.origin||url===parsed.origin+parsed.pathname))
    const k=key.toLowerCase(),u=url.toLowerCase()
    check(!byKey.has(k)&&!byUrl.has(u))
    byKey.set(k,entry)
    byUrl.set(u,entry)
  }
  return {byKey,byUrl}
}

function scan(rows,{byKey,byUrl},registryBoardKey){
  const states=new Map()
  function record(entry,key,row){
    // Folding only finds candidates. Require exact spelling and a sole
    // claim, so a later match cannot clear an earlier conflict.
    if(states.has(entry)||key!==entry.key||row.careers_url!==entry.url||
      (entry.name!==''&&row.name!==entry.name))states.set(entry,'review')
    else if(row.retired===true)states.set(entry,'retired')
    else states.set(entry,named(row.name)?'active':'review')
  }
  for(const row of rows){
    const key=registryBoardKey(row)
    if(isPromise(key)){
      // Keep a rejected adapter promise out of unhandled diagnostics.
      key.catch(()=>{})
      throw Error()
    }
    check(key===null||typeof key==='string'&&key.trim())
    const keyed=key===null?undefined:byKey.get(key.toLowerCase())
    const addressed=byUrl.get(row.careers_url.toLowerCase())
    // A row can claim one referral's key and a different referral's URL.
    if(keyed)record(keyed,key,row)
    if(addressed&&addressed!==keyed)record(addressed,key,row)
  }
  return states
}

function outcome(previous,current){
  if(previous==='review'||current==='review')return 'review'
  if(current==='retired')return 'retired'
  if(!current)return previous?'review':'absent'
  if(!previous)return 'added'
  return previous==='active'?'existing':'review'
}

/** The caller pins the synchronous key adapter and supplies readCoreBoards
 * rows. Keep all identifiers local and count each receipt entry once. */
export function compareRegistryAdmission(options){
  try{
    const {entries,before,after,registryBoardKey}=options
    check(Array.isArray(before)&&Array.isArray(after))
    check(typeof registryBoardKey==='function'&&!isAsyncFunction(registryBoardKey))
    const receipt=indexReceipt(entries)
    const previous=scan(before,receipt,registryBoardKey)
    const current=scan(after,receipt,registryBoardKey)
    const result={inbox:counts(),public:counts()}
    for(const entry of receipt.byKey.values()){
      const channel=result[entry.origin]
      channel.total++
      channel[outcome(previous.get(entry),current.get(entry))]++
    }
    return result
  }catch{
    const error=Error('Unable to compare registry admission')
    error.stack=error.toString()
    throw error
  }
}
