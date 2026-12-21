import {isProxy,isStringObject} from 'node:util/types'
import {registryKeyCoordinates} from './registry-delivery.mjs'

const priority=['blocked','covered','pending','prior']

function field(row,name){
  const entry=Object.getOwnPropertyDescriptor(row,name)
  if(!entry?.enumerable||!Object.hasOwn(entry,'value'))throw Error()
  return entry.value
}

// Accept only the owner's two projected fields, without invoking accessors.
function pair(row,first,second){
  if(!row||typeof row!=='object'||isProxy(row)||Array.isArray(row))throw Error()
  const proto=Object.getPrototypeOf(row)
  if((proto!==null&&proto!==Object.prototype)||Reflect.ownKeys(row).length!==2)throw Error()
  return [field(row,first),field(row,second)]
}

function validProvider(ats){
  // A single board identifier is valid for every provider in the registry grammar.
  return typeof ats==='string'&&registryKeyCoordinates('board\n'+ats+'\n\nx')?.ats===ats
}

/**
 * Explain exact board matches in input order. Coverage only qualifies an
 * absence of evidence. A review label grants no permission to read a board.
 * The owner projects broader exclusions onto exact keys before this call.
 *
 * @param {Iterable<string>} keys
 * @param {Iterable<{key:string,reason:'blocked'|'covered'|'pending'|'prior'}>} facts
 * @param {Iterable<{ats:string,complete:boolean}>} coverage
 * @returns {Array<{state:string,reasons:string[]}>}
 */
export function discoveryHistory(keys,facts,coverage){
  try{
    if([keys,facts,coverage].some(input=>typeof input==='string'||isStringObject(input)))throw Error()
    const providers=new Map()
    for(const row of coverage){
      const [ats,complete]=pair(row,'ats','complete')
      if(!validProvider(ats)||typeof complete!=='boolean'||providers.has(ats))throw Error()
      providers.set(ats,complete)
    }

    const byReason=new Map(priority.map(reason=>[reason,new Set()]))
    for(const row of facts){
      const [key,reason]=pair(row,'key','reason')
      const boards=byReason.get(reason)
      if(!boards||!registryKeyCoordinates(key))throw Error()
      boards.add(key)
    }

    const results=[]
    for(const key of keys){
      const reasons=priority.filter(reason=>byReason.get(reason).has(key))
      const ats=registryKeyCoordinates(key)?.ats
      const state=reasons[0]??(providers.get(ats)===true?'review':'hold')
      results.push({state,reasons})
    }
    return results
  }catch{
    // Iterator diagnostics can contain private history. Discard the whole batch.
    const error=TypeError('Invalid discovery history input')
    error.stack=error.toString()
    throw error
  }
}
