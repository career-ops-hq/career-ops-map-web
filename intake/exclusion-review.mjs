import {isProxy} from 'node:util/types'

const fields=['kind','excludedAt','active','held','reading']
const readingFields=['at','code','count','coverage']
const kinds=new Set(['reader','access','policy','other'])
const coverages=new Set(['complete','observed','partial','ambiguous','failed'])
const check=ok=>{if(!ok)throw Error()}

function record(value,names){
  check(value&&typeof value==='object'&&!isProxy(value)&&!Array.isArray(value))
  const proto=Object.getPrototypeOf(value)
  check((proto===null||proto===Object.prototype)&&Reflect.ownKeys(value).length===names.length)
  const data=Object.create(null)
  for(const name of names){
    const entry=Object.getOwnPropertyDescriptor(value,name)
    check(entry?.enumerable&&Object.hasOwn(entry,'value'))
    data[name]=entry.value
  }
  return data
}

function instant(value){
  return typeof value==='string'&&/^(?!0000)\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(value)&&
    new Date(value).toISOString()===value.slice(0,-1)+'.000Z'
}

function attempt(value){
  if(value===null)return null
  const row=record(value,readingFields)
  check(instant(row.at)&&typeof row.code==='string'&&/^[a-f0-9]{64}$/.test(row.code)&&
    Number.isSafeInteger(row.count)&&row.count>=0&&coverages.has(row.coverage))
  return row
}

/** Supply only the latest attempt, including any failure or interruption.
 * A review never permits a request, reactivation or withdrawal. */
export function reviewExclusion(input){
  try{
    const {kind,excludedAt,active,held,reading}=record(input,fields)
    check(kinds.has(kind)&&instant(excludedAt)&&typeof active==='boolean'&&typeof held==='boolean')
    // Even held and inactive sources must carry a valid projection.
    const last=attempt(reading)
    if(held||kind==='access'||kind==='policy')return 'hold'
    if(!active)return 'inactive'
    if(kind!=='reader')return 'other'
    if(!last||last.at<=excludedAt)return 'no-new-evidence'
    if(last.coverage==='failed')return 'failed'
    if(last.coverage==='partial'||last.coverage==='ambiguous')return 'incomplete-review'
    if(last.count===0)return 'empty-review'
    return last.coverage==='complete'?'complete-review':'observed-review'
  }catch{
    const error=TypeError('Invalid exclusion review input')
    error.stack=error.toString()
    throw error
  }
}
