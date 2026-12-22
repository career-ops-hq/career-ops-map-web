import {isProxy,isStringObject} from 'node:util/types'

const check=ok=>{if(!ok)throw Error()}

function record(row,size){
  check(row&&typeof row==='object'&&!isProxy(row)&&!Array.isArray(row))
  const proto=Object.getPrototypeOf(row)
  check((proto===null||proto===Object.prototype)&&Reflect.ownKeys(row).length===size)
}

function field(row,key){
  const entry=Object.getOwnPropertyDescriptor(row,key)
  check(entry?.enumerable&&Object.hasOwn(entry,'value'))
  return entry.value
}

function uninterrupted(reading){
  if(reading===null)return false
  record(reading,2)
  const complete=field(reading,'complete'),stopped=field(reading,'stopped')
  check(typeof complete==='boolean'&&typeof stopped==='boolean')
  return complete&&!stopped
}

// Iterators can inherit their methods. Inspect data descriptors so that
// accessing a cursor or a step never evaluates a getter on private input.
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

function* values(rows){
  check(!isStringObject(rows))
  const start=member(rows,Symbol.iterator)
  if(Array.isArray(rows)){
    if(start===Array.prototype.values){
      for(let i=0;i<rows.length;i++)yield field(rows,i)
      return
    }
    // A custom iterator can read slots in any order, bypassing field().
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

function claim(ids,id){
  check(typeof id==='string'&&/^jc_[0-9a-f]{24}$/.test(id)&&!ids.has(id))
  ids.add(id)
}

/** The caller verifies that both cuts and the reading belong to one board.
 * Counts describe coverage only. Even a complete reading cannot turn a
 * missing card into an explicit not_listed record. */
export function classifyCoverage(input){
  try{
    record(input,3)
    const previous=field(input,'previous'),current=field(input,'current')
    const covered=uninterrupted(field(input,'reading'))
    const remaining=new Set(),seen=new Set()
    for(const id of values(previous))claim(remaining,id)
    const before=remaining.size
    let retained=0,added=0,notListed=0
    for(const row of values(current)){
      record(row,2)
      const id=field(row,'id'),state=field(row,'state')
      check(state==='listed'||state==='not_listed')
      // Even historical cards outside the old active set must be unique.
      claim(seen,id)
      if(remaining.delete(id)){
        if(state==='listed')retained++
        else notListed++
      }else if(state==='listed')added++
    }
    // Every counter is bounded by the size of one of these two collections.
    check(Number.isSafeInteger(before)&&Number.isSafeInteger(seen.size))
    const absent=remaining.size
    return {before,retained,added,notListed,absent,unconfirmed:covered?0:absent}
  }catch{
    // Iterator and cleanup failures may expose private references.
    const error=TypeError('Invalid coverage input')
    error.stack=error.toString()
    throw error
  }
}
