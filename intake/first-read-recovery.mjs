import {isProxy} from 'node:util/types'

const inputFields=['now','items']
const itemFields=['id','route','eligible','stopped','visible','lastAttempt','lastComplete','due','holdUntil','retry']
const retryFields=['attemptAt','notBefore','kind']
const routes=new Set(['ordinary','separate','collection'])
const check=ok=>{if(!ok)throw Error()}

function field(object,key){
  const entry=Object.getOwnPropertyDescriptor(object,key)
  check(entry?.enumerable&&Object.hasOwn(entry,'value'))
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

function instant(value){
  check(typeof value==='string'&&/^(?!0000)\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(value))
  const ms=Date.parse(value)
  check(Number.isFinite(ms)&&new Date(ms).toISOString()===(value.length===20?value.slice(0,-1)+'.000Z':value))
  return ms
}

const optional=value=>value===null?null:instant(value)

function receipt(value,now){
  if(value===null)return null
  const row=record(value,retryFields)
  const attemptAt=instant(row.attemptAt),notBefore=instant(row.notBefore)
  check(row.kind==='rate-limit'&&attemptAt<=now&&notBefore>=attemptAt)
  return {attemptAt,notBefore}
}

function action(row,now){
  check(routes.has(row.route)&&typeof row.eligible==='boolean'&&typeof row.stopped==='boolean'&&
    Number.isSafeInteger(row.visible)&&row.visible>=0)
  const attempted=optional(row.lastAttempt),completed=optional(row.lastComplete)
  const due=optional(row.due),hold=optional(row.holdUntil),retry=receipt(row.retry,now)
  check(attempted===null||attempted<=now)
  check(completed===null||completed<=(attempted??now))

  // A later failure cannot put a completed source back into first reads.
  if(completed!==null)return 'completed'
  if(row.visible>0)return 'review'
  if(row.stopped||!row.eligible)return 'blocked'
  if(row.route!=='ordinary')return 'dedicated'
  if(attempted===null&&!retry)return 'unread'
  if(!retry||retry.attemptAt!==attempted||due===null)return 'review'
  return now<Math.max(due,hold??due,retry.notBefore)?'deferred':'propose'
}

/** The caller verifies the rate-limit receipt and the current vetoes.
 * A proposal never authorizes a request or clears a hold. */
export function firstReadRecovery(input){
  try{
    const {now,items}=record(input,inputFields)
    const cut=instant(now)
    check(!isProxy(items)&&Array.isArray(items)&&Object.getPrototypeOf(items)===Array.prototype&&
      Reflect.ownKeys(items).length===items.length+1)
    const decisions=[]
    for(let i=0;i<items.length;i++){
      const row=record(field(items,i),itemFields)
      check(typeof row.id==='string'&&/^[a-f0-9]{64}$/.test(row.id))
      decisions.push({id:row.id,action:action(row,cut)})
    }
    // Sorting the new output also puts any repeated identities together.
    decisions.sort((a,b)=>a.id<b.id?-1:a.id>b.id?1:0)
    for(let i=1;i<decisions.length;i++)check(decisions[i-1].id!==decisions[i].id)
    return {decisions}
  }catch{
    const error=TypeError('Invalid first read recovery input')
    error.stack=error.toString()
    throw error
  }
}
