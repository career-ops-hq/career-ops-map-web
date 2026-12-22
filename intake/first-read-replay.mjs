// An exact retry of a completed first-read operation can return its existing
// result. This check is never used for ordinary refreshes, renewals or repairs.
// The caller owns the lease and verifies the immutable receipt and the current
// files independently. A failed check sends the request to the normal planner,
// which must re-evaluate all provider holds before doing *any* work.
import {createHash} from 'node:crypto'
import {isProxy} from 'node:util/types'

const request=['operation','now','exclusive','held','pending','receipt','current']
const scope=['manifest','policy','history','primary','joined','auxiliary']
const receipt=[...scope,'completedAt','expiresAt','boards','orderedIds']
const current=[...scope,'observations']
const fields=['id','attempt','completed','due']
const check=ok=>{if(!ok)throw Error()}
const hash=s=>typeof s==='string'&&/^[a-f0-9]{64}$/.test(s)
const defer=reason=>({satisfied:false,reason})
function value(object,name){
  const field=Object.getOwnPropertyDescriptor(object,name)
  check(field?.enumerable&&Object.hasOwn(field,'value'))
  return field.value
}
function row(item,names){
  check(item!==null&&typeof item==='object'&&!isProxy(item)&&!Array.isArray(item))
  const proto=Object.getPrototypeOf(item)
  check((proto===null||proto===Object.prototype)&&Reflect.ownKeys(item).length===names.length)
  return Object.fromEntries(names.map(name=>[name,value(item,name)]))
}
function time(t){
  check(typeof t==='string'&&/^(?!0000)\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(t))
  check(new Date(t).toISOString()===t.slice(0,-1)+'.000Z')
  return t
}

/**
 * Decide only whether a one-time read has already been satisfied. The clock
 * is sampled again under the lock after checking the data. Use the earliest
 * freshness, authorization or policy expiration as the receipt's cutoff.
 * The manifest binds the ordered source IDs. Observations must be extracted
 * from those exact keys in the state identified by the history digest.
 */
export function firstReadReplay(input){
  try{
    const x=row(input,request)
    if(x.operation!=='repeat-first-read')return defer('other-operation')
    if(x.exclusive!==true||x.held!==false||x.pending!==false)return defer('guard')
    const before=row(x.receipt,receipt)
    const after=row(x.current,current)
    for(const key of scope){
      if(!hash(before[key])||before[key]!==after[key])return defer('changed')
    }
    check(before.primary!==before.joined)
    const now=time(x.now)
    if(now<time(before.completedAt)||now>=time(before.expiresAt))return defer('expired')
    const reads=after.observations
    check(Number.isSafeInteger(before.boards)&&before.boards>0)
    check(!isProxy(reads)&&Array.isArray(reads)&&reads.length===before.boards&&
      Object.getPrototypeOf(reads)===Array.prototype&&Reflect.ownKeys(reads).length===reads.length+1)
    const seen=new Set()
    const ids=createHash('sha256')
    for(let i=0;i<reads.length;i++){
      const board=row(value(reads,i),fields)
      check(hash(board.id)&&!seen.has(board.id))
      seen.add(board.id)
      ids.update(board.id)
      if(time(board.attempt)!==time(board.completed)||board.completed>before.completedAt)return defer('history')
      if(now>=time(board.due))return defer('due')
    }
    // Each digest occupies exactly 64 ASCII bytes. Order is part of the proof.
    if(ids.digest('hex')!==before.orderedIds)return defer('membership')
    return {satisfied:true,reason:'already-read'}
  }catch{
    // Reject malformed data without leaking key names, contents or exceptions.
    return defer('invalid')
  }
}
