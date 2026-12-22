import {isProxy,isStringObject} from 'node:util/types'

const statuses=new Set(['none','generic','unreviewed','ambiguous','matched'])
const idPattern=/^[A-Za-z0-9._:-]{1,128}$/
const posting=/^jc_[0-9a-f]{24}$/
const check=ok=>{if(!ok)throw Error()}

function field(object,key){
  const entry=Object.getOwnPropertyDescriptor(object,key)
  check(entry?.enumerable&&Object.hasOwn(entry,'value'))
  return entry.value
}

function record(object,size){
  check(object&&typeof object==='object'&&!isProxy(object)&&!Array.isArray(object)&&
    [Object.prototype,null].includes(Object.getPrototypeOf(object))&&Reflect.ownKeys(object).length===size)
}

function* entries(rows){
  check(!isProxy(rows)&&typeof rows!=='string'&&!isStringObject(rows))
  if(Array.isArray(rows)&&Object.getPrototypeOf(rows)===Array.prototype&&!Object.hasOwn(rows,Symbol.iterator)){
    for(let i=0;i<rows.length;i++)yield field(rows,i)
  }else yield* rows
}

// Match role-checkpoint's reduced rows, including id order and the exclusion
// of posting references. Even a single row must fit the JSON table budget.
const idBudget=8*1024*1024-'[null,{"status":"matched","ids":[]}]'.length
function reading(status,ids,pool){
  check(statuses.has(status)&&!isProxy(ids)&&Array.isArray(ids)&&
    Object.getPrototypeOf(ids)===Array.prototype&&(status==='matched')===(ids.length>0)&&
    ids.length<=(idBudget+1)/4&&Reflect.ownKeys(ids).length===ids.length+1)
  let left=idBudget
  const seen=ids.length>1?new Set():null
  for(let i=0;i<ids.length;i++){
    const id=field(ids,i)
    check(typeof id==='string'&&idPattern.test(id)&&!posting.test(id)&&!seen?.has(id))
    left-=id.length+(i?3:2)
    check(left>=0)
    seen?.add(id)
  }

  // An array's JSON spelling preserves order and boundaries even for ids
  // containing punctuation. It cannot collide with a bare status name.
  const key=status==='matched'?JSON.stringify(ids):status
  let result=pool.get(key)
  if(!result){
    result={status}
    if(status==='matched')result.roles=Object.freeze(ids.map(id=>Object.freeze({id})))
    pool.set(key,Object.freeze(result))
  }
  return result
}

// Keep just the exact title keys and shared, immutable results. Neither the
// input cursor (which can reuse its row) nor the interning pool is needed later.
function build(rows){
  const titles=new Map(),pool=new Map()
  let indexed=0
  for(const row of entries(rows)){
    record(row,3)
    const title=field(row,'title')
    check(typeof title==='string')
    const result=reading(field(row,'status'),field(row,'ids'),pool)
    const previous=titles.get(title)
    if(previous)check(previous===result)
    else titles.set(title,result)
    indexed++
  }
  return {titles,indexed}
}

function failure(message){
  const error=Error(message)
  error.stack=error.toString()
  return error
}

// The caller certifies the edition and classifier version. This view only
// substitutes readText on exact hits. The original owns all fallback caching.
export function makeRoleReader(options){
  try{
    record(options,2)
    const assigner=field(options,'assigner')
    const {ROLES_VERSION,readText}=assigner
    check(ROLES_VERSION!=null&&typeof readText==='function')
    const {titles,indexed}=build(field(options,'rows'))
    let hits=0,misses=0
    return {
      ROLES_VERSION,
      readText(title){
        const result=typeof title==='string'&&titles.get(title)
        if(result){
          hits++
          return result
        }
        misses++
        try{return Reflect.apply(readText,assigner,[title])}
        catch{throw failure('Role classification failed')}
      },
      stats(){return {indexed,distinct:titles.size,hits,misses}}
    }
  }catch{
    // Reject the whole view without exposing title-bearing iterator errors.
    throw failure('Invalid role reader input')
  }
}
