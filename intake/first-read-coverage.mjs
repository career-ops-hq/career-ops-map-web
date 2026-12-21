import {isProxy,isStringObject} from 'node:util/types'

const fields=['pending','selected','due','deferred']
const check=ok=>{if(!ok)throw Error()}

function field(object,key){
  const entry=Object.getOwnPropertyDescriptor(object,key)
  check(entry?.enumerable&&Object.hasOwn(entry,'value'))
  return entry.value
}

// A cursor can inherit its methods. Read descriptors so a getter cannot
// silently supply a different batch or consume an extra observation.
function member(object,key){
  check(object&&(typeof object==='object'||typeof object==='function'))
  for(let owner=object;owner;owner=Object.getPrototypeOf(owner)){
    check(!isProxy(owner))
    const entry=Object.getOwnPropertyDescriptor(owner,key)
    if(!entry)continue
    check(Object.hasOwn(entry,'value')&&!isProxy(entry.value))
    return entry.value
  }
}

function* keys(rows){
  check(!isStringObject(rows))
  const start=member(rows,Symbol.iterator)
  if(Array.isArray(rows)){
    if(start===Array.prototype.values){
      for(let i=0;i<rows.length;i++)yield field(rows,i)
      return
    }
    // A custom iterator may access the array's own data in any order.
    for(const key of Reflect.ownKeys(rows))
      check(Object.hasOwn(Object.getOwnPropertyDescriptor(rows,key),'value'))
  }
  const cursor=Reflect.apply(start,rows,[])
  let done=false
  try{
    const next=member(cursor,'next')
    while(!done){
      const step=Reflect.apply(next,cursor,[])
      done=Boolean(member(step,'done'))
      if(!done)yield member(step,'value')
    }
  }finally{
    if(!done){
      const close=member(cursor,'return')
      if(close!=null)Reflect.apply(close,cursor,[])
    }
  }
}

// The operator verifies registry identity. Preserve the exact key, including
// the line breaks separating board coordinates.
function valid(key){
  return typeof key==='string'&&key.isWellFormed()&&key.trim()!==''&&
    !/\0|:\/\/|^(?:\/\/|https?:|mailto:|file:|data:)/i.test(key.trim())
}

/** Compare a frozen policy decision with the effective reader selection.
 * Coverage alone grants no permission to contact a board or publish. */
export function firstReadCoverage(input){
  try{
    check(input&&typeof input==='object'&&!isProxy(input)&&!Array.isArray(input))
    const proto=Object.getPrototypeOf(input)
    check((proto===null||proto===Object.prototype)&&Reflect.ownKeys(input).length===fields.length)
    const [registry,selected,due,later]=fields.map(name=>field(input,name))

    const unassigned=new Set(),batch=new Map()
    for(const key of keys(registry)){
      check(valid(key)&&!unassigned.has(key))
      unassigned.add(key)
    }
    const pending=unassigned.size
    for(const key of keys(selected)){
      check(valid(key)&&!batch.has(key))
      // Recurring pages can be selected and due, but never fill a first-read slot.
      batch.set(key,unassigned.delete(key))
    }
    const scheduled=pending-unassigned.size
    let ready=0
    // Consuming each claim checks both membership and uniqueness. Only
    // pending pages outside the selection remain eligible for deferral.
    for(const key of keys(due)){
      if(batch.get(key))ready++
      check(batch.delete(key))
    }
    for(const key of keys(later))check(unassigned.delete(key))
    const missing=unassigned.size,delayed=scheduled-ready
    const deferred=pending-scheduled-missing
    return {pending,deferred,ready,missing,delayed,covered:missing===0&&delayed===0}
  }catch{
    // Private keys may appear in errors from the producer or its cleanup.
    const error=TypeError('Invalid first read coverage input')
    error.stack=error.toString()
    throw error
  }
}
