import {isProxy} from 'node:util/types'

const fields=['key','ats','listed','at','due','owner','hold','failures']
const settings=['now','limit','providerLimit']
const check=ok=>{if(!ok)throw Error()}
const count=value=>Number.isSafeInteger(value)&&value>=0
const order=(a,b)=>a<b?-1:a>b?1:0

function instant(value){
  if(typeof value!=='string'||!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(value))return false
  const ms=Date.parse(value)
  return Number.isFinite(ms)&&new Date(ms).toISOString()===value.slice(0,-1)+'.000Z'
}

function field(object,key){
  const entry=Object.getOwnPropertyDescriptor(object,key)
  check(entry&&Object.hasOwn(entry,'value'))
  return entry.value
}

function record(value,names){
  check(value&&typeof value==='object'&&!isProxy(value)&&!Array.isArray(value))
  const proto=Object.getPrototypeOf(value)
  check((proto===null||proto===Object.prototype)&&Reflect.ownKeys(value).length===names.length)
  const data=Object.create(null)
  for(const name of names)data[name]=field(value,name)
  return data
}

function state({hold,owner,failures,at,due},now){
  if(hold)return 'blocked'
  if(owner==='separate')return 'separate'
  if(failures)return 'failed'
  if(at===null)return 'undated'
  if(due===null)return 'missing'
  return due>now?'future':'due'
}

function counters(){
  return {sources:0,listed:0,undated:0,separate:0,blocked:0,failed:0,missing:0,
    future:0,due:0,selected:0,selectedJobs:0,dueJobs:0}
}

// Canonical UTC seconds sort chronologically. Unique digests settle every tie.
function priority(a,b){
  return order(a.due,b.due)||b.listed-a.listed||order(a.key,b.key)
}

function select(candidates,limit,providerLimit){
  const depth=Math.min(limit,providerLimit)
  if(!depth)return []
  // One global sort gives both the order within each provider and the
  // order within each round. The nth item of each ATS joins round n.
  const rounds=[]
  for(const item of candidates.sort(priority)){
    const group=item.group
    if(group.queued===depth)continue
    const round=rounds[group.queued++]??=[]
    round.push(item)
  }
  const plans=[]
  for(const round of rounds)for(const {index,group,listed} of round){
    plans.push(index)
    group.stats.selected++
    group.stats.selectedJobs+=listed
    if(plans.length===limit)return plans
  }
  return plans
}

/** Simulate a reread turn over projected observations. Returned positions
 * imply neither permission to contact a provider nor a change in job status. */
export function readingTurn(rows,options){
  try{
    const {now,limit,providerLimit}=record(options,settings)
    check(instant(now)&&count(limit)&&count(providerLimit))
    check(!isProxy(rows)&&Array.isArray(rows)&&Object.getPrototypeOf(rows)===Array.prototype&&
      Reflect.ownKeys(rows).length===rows.length+1)
    const seen=new Set(),groups=new Map(),candidates=[]
    for(let index=0;index<rows.length;index++){
      const row=record(field(rows,index),fields)
      const {key,ats,listed,at,due,owner,hold,failures}=row
      check(typeof key==='string'&&/^[a-f0-9]{64}$/.test(key)&&!seen.has(key))
      check(typeof ats==='string'&&/^[a-z][a-z0-9-]{0,47}$/.test(ats))
      check(count(listed)&&count(failures)&&typeof hold==='boolean'&&(owner==='round'||owner==='separate'))
      check((at===null?listed===0:instant(at))&&(due===null||instant(due)))
      seen.add(key)

      let group=groups.get(ats)
      if(!group){
        group={stats:{ats,...counters()},queued:0}
        groups.set(ats,group)
      }
      const status=state(row,now)
      group.stats.sources++
      group.stats.listed+=listed
      group.stats[status]++
      if(status==='due'){
        group.stats.dueJobs+=listed
        candidates.push({index,group,key,due,listed})
      }
    }

    const plans=select(candidates,limit,providerLimit)
    const byAts=Array.from(groups.values(),group=>group.stats).sort((a,b)=>order(a.ats,b.ats))
    const totals=counters(),names=Object.keys(totals)
    for(const stats of byAts)for(const name of names)totals[name]+=stats[name]
    // All job subtotals are bounded by the sum of nonnegative listed counts.
    check(Number.isSafeInteger(totals.listed))
    return {plans,totals:{...totals,byAts}}
  }catch{
    const error=TypeError('Invalid reading turn input')
    error.stack=error.toString()
    throw error
  }
}
