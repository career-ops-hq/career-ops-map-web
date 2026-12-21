import {isProxy,isStringObject} from 'node:util/types'
import {registryKeyCoordinates} from './registry-delivery.mjs'

const origins=['web','cli','community','scanner','directory']
const decisions=['blocked','covered','pending','prior','hold','review']

function field(record,name){
  const entry=Object.getOwnPropertyDescriptor(record,name)
  if(!entry?.enumerable||!Object.hasOwn(entry,'value'))throw Error()
  return entry.value
}

// Iterator methods can be inherited. Inspect descriptors before any getter
// or proxy could supply a different sequence or expose a private observation.
function member(object,name){
  for(let owner=object;owner!==null;owner=Object.getPrototypeOf(owner)){
    if(isProxy(owner)||(typeof owner!=='object'&&typeof owner!=='function'))throw Error()
    const entry=Object.getOwnPropertyDescriptor(owner,name)
    if(!entry)continue
    if(!Object.hasOwn(entry,'value')||isProxy(entry.value))throw Error()
    return entry.value
  }
}

function* observations(rows){
  if(typeof rows==='string'||isStringObject(rows))throw Error()
  const start=member(rows,Symbol.iterator)
  if(Array.isArray(rows)&&start===Array.prototype.values){
    for(let i=0;i<rows.length;i++)yield field(rows,i)
    return
  }
  const iterator=Reflect.apply(start,rows,[])
  const next=member(iterator,'next')
  let done=false
  try{
    while(!done){
      const step=Reflect.apply(next,iterator,[])
      done=Boolean(member(step,'done'))
      if(!done)yield member(step,'value')
    }
  }finally{
    // Close a one-shot producer if a malformed row aborts the batch.
    if(!done){
      const close=member(iterator,'return')
      if(close!=null)Reflect.apply(close,iterator,[])
    }
  }
}

function collect(rows){
  const boards=new Map()
  let index=0
  for(const row of observations(rows)){
    if(!row||typeof row!=='object'||isProxy(row)||Array.isArray(row))throw Error()
    const proto=Object.getPrototypeOf(row)
    if((proto!==null&&proto!==Object.prototype)||Reflect.ownKeys(row).length!==3)throw Error()
    const key=field(row,'key')
    const rank=origins.indexOf(field(row,'channel'))
    const decision=decisions.indexOf(field(row,'decision'))
    if(rank<0||decision<0)throw Error()

    let board=boards.get(key)
    if(!board){
      if(!registryKeyCoordinates(key))throw Error()
      board={bytes:Buffer.from(key),rank,index,mask:0,decision,repeats:0}
      boards.set(key,board)
    }else{
      // Only a strictly better origin replaces the first representative.
      // Even a lower-priority channel may veto the entire board.
      if(rank<board.rank){
        board.rank=rank
        board.index=index
      }
      board.decision=Math.min(board.decision,decision)
      board.repeats++
    }
    board.mask|=1<<rank
    index++
  }
  return [...boards.values()]
}

/**
 * Consolidate one complete projection by exact registry key. The index
 * refers to the original input. Grouping grants no read or admission rights.
 * @param {Iterable<{key:string,channel:string,decision:string}>} rows
 * @returns {{groups:Array<{index:number,channels:string[],decision:string,repeats:number}>,
 *   counts:Record<string,number>}}
 */
export function planSourceReview(rows){
  try{
    const boards=collect(rows)
    boards.sort((a,b)=>a.rank-b.rank||Buffer.compare(a.bytes,b.bytes))
    const counts=Object.fromEntries(decisions.map(name=>[name,0]))
    const groups=boards.map(board=>{
      const channels=origins.filter((_,rank)=>board.mask&(1<<rank))
      const decision=decisions[board.decision]
      counts[decision]++
      return {index:board.index,channels,decision,repeats:board.repeats}
    })
    return {groups,counts}
  }catch{
    // Discard the whole batch, including any diagnostics from the iterator.
    const error=TypeError('Invalid source review input')
    error.stack=error.toString()
    throw error
  }
}
