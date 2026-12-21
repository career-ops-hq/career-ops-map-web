import {isProxy} from 'node:util/types'
import {discoveryAccounts} from './discovery-accounts.mjs'
import {registryKeyCoordinates} from './registry-delivery.mjs'

const field=(row,name)=>Object.getOwnPropertyDescriptor(row,name)?.value
const count=n=>Number.isSafeInteger(n)&&n>=0

function priority(a,b){
  if(a.independent!==b.independent)return a.independent?-1:1
  return b.last8-a.last8||b.last30-a.last30||Buffer.compare(a.bytes,b.bytes)
}

/** Rank prefiltered evidence for manual review. Return only input positions.
 * Each site's counts stand alone, even for sites sharing an account. */
export function discoveryPriority(rows){
  try{
    if(typeof rows==='string'||isProxy(rows))throw Error()
    const active=[],silent=[]
    for(const row of rows){
      // Snapshot data properties before an iterator can reuse its row.
      if(!row||typeof row!=='object'||isProxy(row)||Array.isArray(row))throw Error()
      const key=field(row,'key'),coords=registryKeyCoordinates(key)
      const last30=field(row,'last30'),last8=field(row,'last8'),independent=field(row,'independent')
      if(!coords||!count(last30)||!count(last8)||last8>last30||typeof independent!=='boolean')throw Error()
      const grouped=coords.ats==='workday'||coords.ats==='oraclecloud'
      const index=active.length+silent.length
      // Encode once for binary UTF-8 ties, independent of locale and input order.
      if(last30===0)silent.push({key,index,grouped})
      else active.push({key,index,grouped,last30,last8,independent,bytes:Buffer.from(key)})
    }

    // The account classifier sees the best site first. Silent sites still
    // participate in validation but cannot displace an active one.
    const ranked=active.sort(priority).concat(silent)
    const labels=discoveryAccounts([],ranked.map(row=>row.key))
    const ordered=[],secondary=[],inactive=[]
    for(const [i,{index,grouped}] of ranked.entries()){
      const label=labels[i]
      // With no prior inventory, a repeat is a duplicate even across lists.
      // Only Workday and Oracle require an unambiguous account.
      const valid=grouped?label==='first'||label==='additional':label==='unknown'
      if(!valid)throw Error()
      if(i>=active.length)inactive.push(index)
      else if(label==='additional')secondary.push(index)
      else ordered.push(index)
    }
    return {ordered,secondary,inactive}
  }catch{
    const error=Error('Unable to prioritize discovery leads')
    error.stack=error.toString()
    throw error
  }
}
