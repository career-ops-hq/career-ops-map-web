import {isProxy,isStringObject} from 'node:util/types'

const states=new Set(['local','cached','missing','denied','uncertain'])
const fingerprint=value=>typeof value==='string'&&/^[0-9a-f]{64}$/.test(value)
const limit=value=>Number.isSafeInteger(value)&&value>=0

function field(record,name){
  const entry=Object.getOwnPropertyDescriptor(record,name)
  if(!entry?.enumerable||!Object.hasOwn(entry,'value'))throw Error()
  return entry.value
}

function fields(record,names){
  if(!record||typeof record!=='object'||isProxy(record)||Array.isArray(record))throw Error()
  const proto=Object.getPrototypeOf(record)
  if((proto!==null&&proto!==Object.prototype)||Reflect.ownKeys(record).length!==names.length)throw Error()
  return names.map(name=>field(record,name))
}

function* entries(rows){
  if(isProxy(rows)||typeof rows==='string'||isStringObject(rows))throw Error()
  // Read ordinary slots without running getters. A custom iterable can
  // supply a final veto, so consume its actual sequence exactly once.
  if(Array.isArray(rows)&&Object.getPrototypeOf(rows)===Array.prototype&&
     !Object.hasOwn(rows,Symbol.iterator)){
    for(let i=0;i<rows.length;i++)yield field(rows,i)
  }else yield* rows
}

// Snapshot each projection before advancing a possibly reusable cursor.
// Missing positions share a decision until the complete pass is known.
function collect(rows){
  const groups=new Map(),plans=[]
  for(const row of entries(rows)){
    const [input,model,method,permitted,questions]=fields(row,
      ['input','model','method','permitted','questions'])
    if(!fingerprint(input)||!fingerprint(model)||!fingerprint(method)||typeof permitted!=='boolean'||
       isProxy(questions)||!Array.isArray(questions)||!questions.length||
       Reflect.ownKeys(questions).length!==questions.length+1)throw Error()

    // Fixed-width validated fingerprints make the ordered triple unambiguous.
    const id=input+model+method,index=plans.length
    let group=groups.get(id)
    if(!group){
      group={index,permitted,items:new Map()}
      groups.set(id,group)
    }
    if(!permitted)group.permitted=false
    const plan=new Array(questions.length)
    for(let i=0;i<questions.length;i++){
      const [key,state]=fields(field(questions,i),['key','state'])
      if(!fingerprint(key)||!states.has(state))throw Error()
      let item=group.items.get(key)
      if(!item){
        item={last:-1,blocked:false,answered:false,next:'hold'}
        group.items.set(key,item)
      }
      if(item.last===index)throw Error()
      item.last=index
      if(state==='missing')plan[i]=item
      else if(state==='denied'||state==='uncertain'){
        item.blocked=true
        plan[i]='hold'
      }else{
        item.answered=true
        plan[i]=state
      }
    }
    plans.push(plan)
  }
  return {groups,plans}
}

function schedule(groups,maxCalls,remaining){
  const calls=[]
  for(const {index,permitted,items} of groups.values()){
    if(!permitted)continue
    const keys=[]
    for(const [key,item] of items){
      if(item.blocked)continue
      if(item.answered)item.next='reuse'
      else keys.push(key)
    }
    // A group that cannot fit consumes neither allowance. A smaller later
    // group can still fit, and the same payload never needs a second call.
    if(!keys.length||keys.length>remaining||calls.length>=maxCalls)continue
    for(const key of keys)items.get(key).next='request'
    remaining-=keys.length
    calls.push({index,keys:keys.sort()})
  }
  return calls
}

/**
 * Plan a closed pass without sending data or reserving funds. A global
 * refusal or any missing permission holds pending work for the whole
 * (input, model, method) group. Denial or uncertainty vetoes just its key,
 * even over a peer answer. Existing local and cached results stay intact.
 * The first input index identifies the payload for all its sorted keys.
 * Each key's first missing occurrence owns the request. Later occurrences
 * share that request without claiming an answer. The caller must supply
 * fresh evidence and remaining limits for each pass.
 *
 * @param {Iterable<{input:string,model:string,method:string,permitted:boolean,
 *   questions:Array<{key:string,state:string}>}>} rows
 * @param {{maxCalls:number,maxQuestions:number,approved:boolean}} policy
 * @returns {{calls:Array<{index:number,keys:string[]}>,plans:string[][]}}
 */
export function planEnrichment(rows,policy){
  try{
    const [maxCalls,maxQuestions,approved]=fields(policy,['maxCalls','maxQuestions','approved'])
    if(!limit(maxCalls)||!limit(maxQuestions)||typeof approved!=='boolean')throw Error()
    const {groups,plans}=collect(rows)
    const calls=approved?schedule(groups,maxCalls,maxQuestions):[]
    for(const plan of plans)for(let i=0;i<plan.length;i++){
      const item=plan[i]
      if(typeof item==='string')continue
      plan[i]=item.next
      if(item.next==='request')item.next='reuse'
    }
    return {calls,plans}
  }catch{
    // Do not expose partial plans or the upstream iterator's diagnostics.
    const error=TypeError('Invalid enrichment input')
    error.stack=error.toString()
    throw error
  }
}
