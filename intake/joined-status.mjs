import {isProxy} from 'node:util/types'
import {confirmedCatalog} from './mcp-status.mjs'

const fields=['roundAt','joinedAt','digest','listed','kv','search','before','after','probe']
const receiptFields=['outcome','actual','candidate']
const hash=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value)
const count=value=>Number.isSafeInteger(value)&&value>=0
const result=(state,reason)=>({state,reason,retryWrite:false})

function instant(value){
  if(typeof value!=='string'||!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(value))return false
  const time=Date.parse(value)
  return Number.isFinite(time)&&new Date(time).toISOString()===value.slice(0,-1)+'.000Z'
}

// Only inspect plain data. Status reports can have additional fields and
// confirmedCatalog must still see every counter, including hidden ones.
function record(value,allowed){
  if(!value||typeof value!=='object'||isProxy(value)||Array.isArray(value))return false
  const proto=Object.getPrototypeOf(value)
  if(proto!==null&&proto!==Object.prototype)return false
  return Reflect.ownKeys(value).every(key=>(!allowed||allowed.includes(key))&&
    Object.hasOwn(Object.getOwnPropertyDescriptor(value,key),'value'))
}

function observation(status){
  if(!record(status)||!record(status.catalog)||!record(status.store)||
     !record(status.store.failed)||!record(status.store.skipped))return null
  let catalog
  try{catalog=confirmedCatalog(status)}catch{return null}
  const {digest,built_at,listed}=catalog
  const {generation}=status.store
  if(!instant(built_at)||!count(listed)||(generation!==undefined&&!count(generation)))return null
  return {digest,built_at,listed,generation}
}

/**
 * The caller has verified the attempt, joined index and join summary.
 * Compare the two serving observations around the search probe. The
 * intermediate round clock is diagnostic only and never a write signal.
 */
export function assessJoinedStatus(input){
  try{
    if(!record(input,fields)||!instant(input.roundAt)||!instant(input.joinedAt)||
       !hash(input.digest)||!count(input.listed)||
       (input.probe!=null&&typeof input.probe!=='boolean'))return result('hold','invalid')
    const {roundAt,joinedAt,digest,listed,kv,search,before,after,probe}=input
    if([kv,search,before,after,probe].some(value=>value==null))return result('hold','incomplete')

    for(const receipt of [kv,search]){
      if(!record(receipt,receiptFields))return result('hold','invalid')
      const {outcome,actual,candidate}=receipt
      if(outcome==null||actual==null||candidate==null)return result('hold','incomplete')
      if(typeof outcome!=='string'||!hash(actual)||!hash(candidate))return result('hold','invalid')
      if(outcome!=='published'||actual!==digest||candidate!==digest)return result('divergent','receipt')
    }

    const a=observation(before),b=observation(after)
    if(!a||!b)return result('hold','incomplete')
    // A moving target differs from a stable but incorrect edition.
    if(a.digest!==b.digest||a.built_at!==b.built_at||a.listed!==b.listed||
       a.generation!==b.generation)return result('divergent','unstable')
    if(a.digest!==digest||a.built_at!==joinedAt||a.listed!==listed)return result('divergent','serving')
    if(!probe)return result('divergent','query')
    return result('confirmed',roundAt===joinedAt?'joined':'intermediate-clock')
  }catch{
    return result('hold','invalid')
  }
}
