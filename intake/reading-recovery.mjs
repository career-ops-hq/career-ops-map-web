import {isProxy} from 'node:util/types'
import {readingSignal} from './reading-signal.mjs'

const inputFields=['targets','readings','version']
const targetFields=['key','before','damaged']
const readingFields=['key','version','current','stop','finish','badIds','complete']
const pauses=new Set(['rate-limit','blocked','suspended','redirect'])
const digest=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value)
const check=ok=>{if(!ok)throw Error()}

function field(object,key){
  const entry=Object.getOwnPropertyDescriptor(object,key)
  check(entry&&Object.hasOwn(entry,'value'))
  return entry.value
}

function record(row,fields){
  check(row&&typeof row==='object'&&!isProxy(row)&&!Array.isArray(row))
  const proto=Object.getPrototypeOf(row)
  check((proto===null||proto===Object.prototype)&&Reflect.ownKeys(row).length===fields.length)
  const data=Object.create(null)
  for(const name of fields)data[name]=field(row,name)
  return data
}

function list(rows){
  return !isProxy(rows)&&Array.isArray(rows)&&Object.getPrototypeOf(rows)===Array.prototype&&
    Reflect.ownKeys(rows).length===rows.length+1
}

function recovery({version,current,stop,finish,badIds,complete},before,required){
  // Validate even stale evidence. Only a verified provider total belongs in expected.
  const {signal}=readingSignal({previous:before,current,expected:null,stop,finish,badIds,complete})
  if(version!==required)return 'stale'
  if(pauses.has(signal))return 'paused'
  if(signal==='fault'||current===null||current===0)return 'failed'
  if(badIds!==0||finish!=='ended')return 'uncertain'
  return current<before?'lower':'restored'
}

/** Assess one provider and cause against the caller's original target list.
 * Restored volume implies neither certified coverage nor permission to retire
 * postings or make another request. */
export function assessRecovery(input){
  try{
    const {targets,readings,version}=record(input,inputFields)
    check(digest(version)&&list(targets)&&targets.length>0&&list(readings)&&readings.length<=targets.length)
    const boards=new Map()
    for(let i=0;i<targets.length;i++){
      const {key,before,damaged}=record(field(targets,i),targetFields)
      check(digest(key)&&!boards.has(key)&&Number.isSafeInteger(before)&&
        Number.isSafeInteger(damaged)&&before>damaged&&damaged>=0)
      boards.set(key,{before,plan:null})
    }

    // Only the matching board can fill its slot, exactly once across all versions.
    for(let i=0;i<readings.length;i++){
      const row=record(field(readings,i),readingFields)
      const board=boards.get(row.key)
      check(board&&board.plan===null&&digest(row.version))
      board.plan=recovery(row,board.before,version)
    }

    const totals={checked:targets.length,missing:0,stale:0,paused:0,failed:0,uncertain:0,lower:0,restored:0}
    const plans=[]
    for(const board of boards.values()){
      const plan=board.plan??'missing'
      plans.push(plan)
      totals[plan]++
    }
    return {totals,plans}
  }catch{
    const error=TypeError()
    error.stack=error.toString()
    throw error
  }
}
