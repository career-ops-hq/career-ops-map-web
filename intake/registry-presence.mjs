// Private counts for one verified, closed publication. No card access,
// registry changes or conclusions about the serving readers.
import {isAsyncFunction,isPromise,isProxy} from 'node:util/types'
import {sourceRows,sourceKey as mapTuple} from '../catalog-source.mjs'

const check=ok=>{if(!ok)throw Error()}
const count=value=>Number.isSafeInteger(value)&&value>=0
const fragments=256
const board=/^board\n[a-z0-9]+(?:-[a-z0-9]+)*\n[^\s\p{Cc}/]*\n[^\s\p{Cc}/]+(?:\/[^\s\p{Cc}/]+)*$/u
const portal=/^portal\n[^\s\p{Cc}]+(?:\n[^\s\p{Cc}]*)*$/u
const validKey=key=>typeof key==='string'&&key.length<=1024&&key.isWellFormed()&&
  !/[@:%?#\\]|[\n/]\.{1,2}(?=[\n/]|$)/.test(key)&&board.test(key)

function trackedKeys(keys){
  check(Array.isArray(keys)&&!isProxy(keys)&&keys.length<=5000)
  const tracked=new Set()
  for(let i=0;i<keys.length;i++){
    const key=Object.getOwnPropertyDescriptor(keys,i)?.value
    check(validKey(key)&&!tracked.has(key))
    tracked.add(key)
  }
  return tracked
}

function identity(row,sourceKey){
  const {kind,ats,region,board:account}=row
  const key=sourceKey(row)
  if(isPromise(key)){
    // A synchronous wrapper can still return a rejected promise containing
    // private diagnostics. Do not let it escape as an unhandled rejection.
    key.catch(()=>{})
    throw Error()
  }
  if(kind==='employer_board'){
    check(validKey(key)&&typeof account==='string')
    const [,system,area,tenant]=key.split('\n')
    // The registry can fold account case. A different provider, region
    // or site is a contradiction even if the resulting keys are unique.
    check(system===ats&&area===(region??'')&&(tenant===account||tenant===account.toLowerCase()))
  }else check(kind==='portal'&&typeof key==='string'&&key.isWellFormed()&&portal.test(key))
  return key
}

/** Pass {dir, ...publication(dir)} and the registry's synchronous sourceKey.
 * The caller pins the verified index and supplies the trusted identity rule.
 * Only the source fragments are reopened, including the empty ones. */
export function registryPresence(options){
  try{
    const {publication,keys,sourceKey}=options
    const tracked=trackedKeys(keys)
    check(typeof sourceKey==='function'&&!isAsyncFunction(sourceKey))
    const {dir,index,boards}=publication
    const {source_files:files,totals}=index
    check(typeof dir==='string'&&dir.trim()&&index.source_prefix_length===2&&
      Array.isArray(files)&&files.length===fragments)
    const {sources,listed,not_listed:withdrawn}=totals
    check(count(sources)&&sources>0&&count(listed)&&listed>0&&count(withdrawn)&&
      count(listed+withdrawn)&&totals.other_states===0&&
      (totals.cards===undefined||totals.cards===listed+withdrawn))
    if(boards!==undefined)check(boards instanceof Map&&boards.size===sources)

    const seen=new Set()
    let active=0,empty=0,matched=0,allListed=0,allWithdrawn=0
    for(let i=0;i<fragments;i++){
      const part=files[i]
      // The verified index enumerates every two-digit prefix in order.
      // Empty fragments can legitimately share the same content digest.
      check(part.prefix===i.toString(16).padStart(2,'0'))
      for(const row of sourceRows(dir,part)){
        const {listed:n,not_listed:removed=0,other_states:other=0}=row
        check(count(n)&&count(removed)&&other===0)
        // Map's tuple only checks the original per-row counter. Never use
        // it to match a referral, normalize a tenant or infer a domain.
        if(boards!==undefined)check(boards.get(mapTuple(row))===n)
        const key=identity(row,sourceKey)
        check(!seen.has(key))
        seen.add(key)
        allListed+=n
        allWithdrawn+=removed
        if(!tracked.has(key))continue
        if(n===0)empty++
        else active++
        matched+=n
      }
    }
    check(seen.size===sources&&allListed===listed&&allWithdrawn===withdrawn)
    return {tracked:tracked.size,missing:tracked.size-empty-active,empty,active,listed:matched}
  }catch{
    const error=Error('Unable to verify registry presence')
    error.stack=error.toString()
    throw error
  }
}
