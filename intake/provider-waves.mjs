// Bound the whole input, including deferred work. The proposal checker
// checks up to 5,000 links. Studio applies its own smaller routing limit.
const maxRefs=5000
const maxFieldLength=1024
const boardKey=/^board\n([^\s\p{Cc}]+)\n[^\s\p{Cc}]*\n[^\s\p{Cc}]+$/u

function field(object,name){
  const entry=Object.getOwnPropertyDescriptor(object,name)
  if(!entry||!Object.hasOwn(entry,'value'))throw Error()
  return entry.value
}

function bound(options,name,fallback,min,max){
  const value=Object.hasOwn(options,name)?field(options,name):undefined
  if(value===undefined)return fallback
  if(!Number.isSafeInteger(value)||value<min||value>max)throw Error()
  return value
}

function prepare(work,options){
  if(!Array.isArray(work)||!options||typeof options!=='object'||Array.isArray(options))throw Error()
  const maxParallel=bound(options,'maxParallel',2,1,4)
  const limit=bound(options,'limit',30,0,30)
  const count=field(work,'length')
  if(count>maxRefs)throw Error()
  const remaining=new Map(),providers=new Map(),seen=new Set()
  for(let i=0;i<count;i++){
    const item=field(work,i)
    if(!item||typeof item!=='object'||Array.isArray(item)||Reflect.ownKeys(item).length!==2)throw Error()
    const key=field(item,'key'),ids=field(item,'ids')
    if(typeof key!=='string'||key.length>maxFieldLength||!key.isWellFormed()||
       remaining.has(key)||!Array.isArray(ids))throw Error()
    const match=boardKey.exec(key)
    if(!match)throw Error()
    const size=field(ids,'length')
    if(!size||size>maxRefs-seen.size)throw Error()
    for(let j=0;j<size;j++){
      const id=field(ids,j)
      if(typeof id!=='string'||!id||id.length>maxFieldLength||!id.isWellFormed()||
         id.trim()!==id||/\p{Cc}/u.test(id)||seen.has(id))throw Error()
      seen.add(id)
    }

    // Compare ATS names case-insensitively without rewriting the board key.
    const ats=match[1].toLowerCase()
    if(!providers.has(ats))providers.set(ats,{keys:[],next:0})
    providers.get(ats).keys.push(key)
    remaining.set(key,item)
  }
  return {maxParallel,limit,remaining,turns:[...providers.values()]}
}

/** @typedef {{key:string,ids:readonly string[]}} BoardWork */

/**
 * Partition planPilotBatch(...).work without reading, claiming or approving
 * a board. Each turn takes one account per ATS, across all regions, in FIFO
 * order. Work items and their ids are shared read-only with the caller.
 *
 * @param {ReadonlyArray<BoardWork>} work At most 5,000 boards and 5,000 total
 *   receipt ids. Each key or id may contain up to 1,024 UTF-16 code units.
 * @param {{maxParallel?:number,limit?:number}} [options] Width 1-4 (default 2),
 *   selection 0-30 (default 30). Deferred items retain their input order.
 * @returns {{waves:BoardWork[][],deferred:BoardWork[]}}
 */
export function planProviderWaves(work,options={}){
  let plan
  try{plan=prepare(work,options)}catch{
    throw TypeError('Invalid provider wave input')
  }
  const {maxParallel,limit,remaining,turns}=plan
  const waves=[]
  let head=0,left=limit
  while(left&&head<turns.length){
    // Fix the width before requeuing providers. A lone ATS cannot take a
    // second slot in this wave, even if the global limit allows more.
    const width=Math.min(maxParallel,left,turns.length-head)
    const wave=[]
    for(let i=0;i<width;i++){
      const provider=turns[head++]
      const key=provider.keys[provider.next++]
      wave.push(remaining.get(key))
      remaining.delete(key)
      if(provider.next<provider.keys.length)turns.push(provider)
    }
    waves.push(wave)
    left-=width
  }
  return {waves,deferred:[...remaining.values()]}
}
