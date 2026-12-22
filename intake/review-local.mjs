import {isProxy,isStringObject} from 'node:util/types'
import {planSourceReview} from './source-review.mjs'
import {registryKeyCoordinates} from './registry-delivery.mjs'

const evidenceTypes=new Set(['verified','lead','conflict','missing'])
const direct=new Set(['web','cli','community'])

function field(row,name){
  const entry=Object.getOwnPropertyDescriptor(row,name)
  if(!entry?.enumerable||!Object.hasOwn(entry,'value'))throw Error()
  return entry.value
}

// The projection runs before planSourceReview can guard the original stream.
// Iterator methods may be inherited, but their values must be data properties.
function member(object,name){
  for(let owner=object;owner!==null;owner=Object.getPrototypeOf(owner)){
    if(isProxy(owner)||(typeof owner!=='object'&&typeof owner!=='function'))throw Error()
    const entry=Object.getOwnPropertyDescriptor(owner,name)
    if(!entry)continue
    if(!Object.hasOwn(entry,'value')||isProxy(entry.value))throw Error()
    return entry.value
  }
}

function* values(rows){
  if(typeof rows==='string'||isStringObject(rows))throw Error()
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

// Preserve evidence per observation while delegating exact identity, channel
// order and the full history veto to the shared source planner.
function* project(rows,input){
  for(const row of values(rows)){
    if(!row||typeof row!=='object'||isProxy(row)||Array.isArray(row))throw Error()
    const proto=Object.getPrototypeOf(row)
    if((proto!==null&&proto!==Object.prototype)||Reflect.ownKeys(row).length!==4)throw Error()
    const key=field(row,'key'),channel=field(row,'channel')
    const decision=field(row,'decision'),evidence=field(row,'evidence')
    if(!evidenceTypes.has(evidence))throw Error()
    input.push({key,channel,decision,evidence})
    yield {key,channel,decision}
  }
}

function collect(rows,stats){
  const input=[]
  const {groups}=planSourceReview(project(rows,input))
  stats.rows=input.length
  stats.keys=groups.length
  stats.repeats=input.length-groups.length
  const byKey=new Map(groups.map(group=>[input[group.index].key,group]))
  for(const [index,{key,channel,decision,evidence}] of input.entries()){
    const group=byKey.get(key)
    if(evidence==='conflict')group.conflict=true
    if(evidence==='missing')group.missing=true
    // A verified observation elsewhere cannot explain an unverified hold.
    if(decision==='hold'&&evidence!=='verified')group.held=true
    if(evidence!=='verified'||decision!==group.decision)continue
    const rank=group.channels.indexOf(channel)
    if(group.proof===undefined||rank<group.rank){
      group.proof=index
      group.rank=rank
    }
  }

  const candidates=[]
  for(const group of groups){
    const {index,channels,decision,proof}=group
    if(decision!=='review'&&decision!=='hold')stats.excluded[decision]++
    else if(group.conflict)stats.excluded.conflict++
    else if(group.missing)stats.excluded.missing++
    else if(group.held||(decision==='hold'&&proof===undefined))stats.excluded.hold++
    else candidates.push({
      index:proof??index,lead:proof===undefined,partial:decision==='hold',
      direct:direct.has(channels[0]),support:channels.length,ats:registryKeyCoordinates(input[index].key).ats
    })
  }
  return candidates
}

function quality(a,b){
  return a.lead-b.lead||b.direct-a.direct||b.support-a.support
}

/**
 * Local comparison only. The caller must attest that each verified hold
 * is solely a history gap. No selection lifts a hold or permits contact.
 * indices point to verified links, leads to remaining review-only clues.
 * Both lists share one cap of at most 200, with verified links first.
 * Each excluded key counts once. partial and systems refer to the selection.
 * @param {Iterable<{key:string,channel:string,decision:string,evidence:string}>} rows
 * @param {number} [limit=30]
 * @returns {{indices:number[],leads:number[],stats:{rows:number,keys:number,repeats:number,
 *   excluded:Record<string,number>,deferred:number,partial:number,systems:number}}}
 */
export function reviewLocal(rows,limit=30){
  try{
    if(!Number.isSafeInteger(limit)||limit<0)throw Error()
    const cap=Math.min(limit,200)
    const stats={rows:0,keys:0,repeats:0,
      excluded:{blocked:0,covered:0,pending:0,prior:0,conflict:0,missing:0,hold:0},
      deferred:0,partial:0,systems:0}
    const candidates=collect(rows,stats).sort(quality)
    // Count earlier turns even in stronger tiers. Stable ties retain the
    // source planner's channel order and binary UTF-8 key order.
    const turns=new Map()
    for(const item of candidates){
      item.turn=turns.get(item.ats)??0
      turns.set(item.ats,item.turn+1)
    }
    candidates.sort((a,b)=>quality(a,b)||a.turn-b.turn)
    const indices=[],leads=[],systems=new Set()
    for(const item of candidates.slice(0,cap)){
      if(item.lead)leads.push(item.index)
      else indices.push(item.index)
      if(item.partial)stats.partial++
      systems.add(item.ats)
    }
    stats.deferred=candidates.length-indices.length-leads.length
    stats.systems=systems.size
    return {indices,leads,stats}
  }catch{
    const error=TypeError('Invalid local review input')
    error.stack=error.toString()
    throw error
  }
}
