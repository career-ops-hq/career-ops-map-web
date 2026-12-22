import {isProxy,isStringObject} from 'node:util/types'

const routes=new Map([
  ['covered','skip'],['pending','skip'],['known-ats','reader'],
  ['blocked','hold'],['rate-limit','hold'],['partial','review'],['unresolved','review'],
  ['no-link','treg'],['dynamic','firecrawl']
])
const fingerprint=value=>typeof value==='string'&&/^[0-9a-f]{64}$/.test(value)
const limit=value=>Number.isSafeInteger(value)&&value>=0
const price=value=>value===null||Number.isSafeInteger(value)&&value>0
const hold=reason=>({action:'hold',reason,micros:0})

function field(record,name){
  const entry=Object.getOwnPropertyDescriptor(record,name)
  if(!entry?.enumerable||!Object.hasOwn(entry,'value'))throw Error()
  return entry.value
}

// Only accept projected records, without consulting getters or inherited fields.
function fields(record,names){
  if(!record||typeof record!=='object'||isProxy(record)||Array.isArray(record))throw Error()
  const proto=Object.getPrototypeOf(record)
  if((proto!==null&&proto!==Object.prototype)||Reflect.ownKeys(record).length!==names.length)throw Error()
  return names.map(name=>field(record,name))
}

function* values(input){
  if(!input||typeof input!=='object'||isProxy(input)||isStringObject(input))throw Error()
  // Inspect ordinary array slots without calling getters. A custom iterator
  // defines the actual sequence and can supply additional vetoes or history.
  if(Array.isArray(input)&&Object.getPrototypeOf(input)===Array.prototype&&
     !Object.hasOwn(input,Symbol.iterator)){
    for(let i=0;i<input.length;i++)yield field(input,i)
  }else yield* input
}

function observations(rows,used){
  const sources=new Map(),ordered=[]
  for(const row of values(rows)){
    const [key,state,approved]=fields(row,['fingerprint','state','approved'])
    const action=routes.get(state)
    if(!fingerprint(key)||!action||typeof approved!=='boolean')throw Error()
    let source=sources.get(key)
    if(!source){
      source={state,action,approved,used:used.has(key),conflict:false,attempted:false}
      sources.set(key,source)
    }else{
      // A late block or denial must also veto the first occurrence.
      if(source.state!==state)source.conflict=true
      if(!approved)source.approved=false
    }
    ordered.push(source)
  }
  return ordered
}

/**
 * Plan one complete batch against remaining limits. The operator supplies
 * prior attempts and carries balances between runs. No calls are made here.
 * Use plain data records with exactly the projected fields. Any invalid
 * record or failed iterable aborts the entire batch with a generic TypeError.
 * Only no-link (public index) and dynamic (public page) can reserve funds.
 *
 * Normal reasons are the input states, including blocked and rate-limit.
 * conflict holds every incompatible observation. used and duplicate prevent
 * previous and in-batch attempts, including local readers. External holds:
 * not-approved (any denial), no-price (null), request-limit, then budget.
 *
 * @param {Iterable<{fingerprint:string,state:string,approved:boolean}>} rows
 * @param {{budgetMicros:number,maxRequests:number,prices:{treg:number|null,firecrawl:number|null},
 *   used:Iterable<string>}} policy
 * @returns {{plans:Array<{action:string,reason:string,micros:number}>,reservedMicros:number,requests:number}}
 */
export function planSourceFallback(rows,policy){
  try{
    const [budgetMicros,maxRequests,prices,history]=fields(policy,
      ['budgetMicros','maxRequests','prices','used'])
    const [treg,firecrawl]=fields(prices,['treg','firecrawl'])
    if(!limit(budgetMicros)||!limit(maxRequests)||!price(treg)||!price(firecrawl))throw Error()
    const used=new Set()
    for(const key of values(history)){
      if(!fingerprint(key))throw Error()
      used.add(key)
    }

    let reservedMicros=0,requests=0
    const plans=observations(rows,used).map(source=>{
      const {state,action}=source
      if(source.conflict)return hold('conflict')
      if(action==='skip'||action==='hold'||action==='review')return {action,reason:state,micros:0}
      if(source.used)return hold('used')
      if(source.attempted)return hold('duplicate')
      if(action==='reader'){
        source.attempted=true
        return {action,reason:state,micros:0}
      }
      if(!source.approved)return hold('not-approved')
      const micros=action==='treg'?treg:firecrawl
      if(micros===null)return hold('no-price')
      if(requests>=maxRequests)return hold('request-limit')
      // Compare against the remainder before adding two safe integers.
      if(micros>budgetMicros-reservedMicros)return hold('budget')
      source.attempted=true
      reservedMicros+=micros
      requests++
      return {action,reason:state,micros}
    })
    return {plans,reservedMicros,requests}
  }catch{
    // Iterators may fail with diagnostics containing private source data.
    const error=TypeError('Invalid source fallback input')
    error.stack=error.toString()
    throw error
  }
}
