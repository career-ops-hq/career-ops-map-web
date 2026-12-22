import {isProxy,isStringObject} from 'node:util/types'

const check=ok=>{if(!ok)throw Error()}
const fields=['ats','key','version','previous','current','expected','state']
const pauses=new Set(['rate-limit','blocked','suspended'])
const states=new Set(['complete','partial','missing','parse-error',...pauses])
const digest=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value)
const count=value=>value===null||Number.isSafeInteger(value)&&value>=0
const order=(a,b)=>a<b?-1:a>b?1:0

function field(object,key){
  const entry=Object.getOwnPropertyDescriptor(object,key)
  check(entry&&Object.hasOwn(entry,'value'))
  return entry.value
}

// Iterator methods may be inherited. Inspect their descriptors so even an
// accessor returning a valid method cannot run while opening the batch.
function member(object,key){
  check(object&&(typeof object==='object'||typeof object==='function'))
  for(let owner=object;owner;owner=Object.getPrototypeOf(owner)){
    check(!isProxy(owner))
    if(Object.hasOwn(owner,key)){
      const value=field(owner,key)
      check(!isProxy(value))
      return value
    }
  }
}

function* readings(rows){
  check(!isStringObject(rows))
  const iterate=member(rows,Symbol.iterator)
  if(Array.isArray(rows)){
    const direct=iterate===Array.prototype.values
    const keys=Reflect.ownKeys(rows)
    // Dense indices precede length and any extra properties. Check extras
    // up front, or all slots when a custom iterator controls access.
    for(let i=direct?rows.length+1:0;i<keys.length;i++)field(rows,keys[i])
    if(direct){
      // Native array iteration would evaluate indexed getters.
      for(let i=0;i<rows.length;i++)yield field(rows,i)
      return
    }
  }
  const cursor=Reflect.apply(iterate,rows,[])
  const next=member(cursor,'next')
  let finished=false
  try{
    while(true){
      const step=Reflect.apply(next,cursor,[])
      if(member(step,'done')){
        finished=true
        return
      }
      yield member(step,'value')
    }
  }finally{
    if(!finished){
      const close=member(cursor,'return')
      if(close!=null)Reflect.apply(close,cursor,[])
    }
  }
}

function diagnose(state,previous,current,expected){
  // Provider stops and explicit failures take precedence over count signals.
  if(state!=='complete')return state
  if(current===null)return 'missing'
  if(expected!==null&&current!==expected)return 'total-mismatch'
  if(previous>0&&current===0)return 'empty-after-active'
  if(previous>=20&&current<=previous/2)return 'sharp-drop'
  return null
}

const total=()=>({known:true,sum:0})
function add(part,value){
  // Validate the known subtotal even after a gap, independent of input order.
  if(value===null)part.known=false
  else{
    part.sum+=value
    check(Number.isSafeInteger(part.sum))
  }
}

function incident({ats,version,reason,affected,previous,current}){
  return {ats,version,reason,action:pauses.has(reason)?'pause':'diagnose',affected,
    previous:previous.known?previous.sum:null,current:current.known?current.sum:null}
}

/** Diagnose each site's distinct counts before grouping. Use null for an
 * unknown count, including an expected total the adapter could not verify.
 * A hold never retires a source or authorizes another request. */
export function diagnoseReadings(rows){
  try{
    const seen=new Set(),groups=new Map()
    let accepted=0
    for(const row of readings(rows)){
      check(row&&typeof row==='object'&&!isProxy(row)&&!Array.isArray(row))
      const proto=Object.getPrototypeOf(row)
      check((proto===null||proto===Object.prototype)&&Reflect.ownKeys(row).length===fields.length)
      const [ats,key,version,previous,current,expected,state]=fields.map(name=>field(row,name))
      check(typeof ats==='string'&&/^[a-z][a-z0-9-]{0,47}$/.test(ats)&&digest(key)&&digest(version))
      check(count(previous)&&count(current)&&count(expected)&&states.has(state)&&!seen.has(key))
      seen.add(key)

      const reason=diagnose(state,previous,current,expected)
      if(!reason){
        accepted++
        continue
      }
      const id=[ats,version,reason].join('\n')
      let group=groups.get(id)
      if(!group){
        group={ats,version,reason,affected:0,previous:total(),current:total()}
        groups.set(id,group)
      }
      group.affected++
      add(group.previous,previous)
      add(group.current,current)
    }
    const incidents=Array.from(groups.values(),incident)
    incidents.sort((a,b)=>order(a.ats,b.ats)||order(a.version,b.version)||order(a.reason,b.reason))
    return {checked:seen.size,accepted,held:seen.size-accepted,incidents}
  }catch{
    // An iterator failure may contain private receipt details.
    const error=Error('Unable to diagnose readings')
    error.stack=error.toString()
    throw error
  }
}
