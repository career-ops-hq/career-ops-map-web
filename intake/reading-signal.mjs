import {isProxy} from 'node:util/types'

const counts=['previous','current','expected','badIds']
const fields=[...counts,'stop','finish','complete']
const pauses=new Set(['rate-limit','blocked','suspended'])
const stops=new Set([null,...pauses,'failure','redirect'])
const finishes=new Set([null,'ended','uncertain','cap','fault','short','refused'])
const count=value=>value===null||Number.isSafeInteger(value)&&value>=0

function facts(row){
  if(!row||typeof row!=='object'||isProxy(row)||Array.isArray(row))throw Error()
  const proto=Object.getPrototypeOf(row)
  if((proto!==null&&proto!==Object.prototype)||Reflect.ownKeys(row).length!==fields.length)throw Error()

  // Validate the entire projection before any stop can short-circuit it.
  const data=Object.create(null)
  for(const name of fields){
    const entry=Object.getOwnPropertyDescriptor(row,name)
    if(!entry||!Object.hasOwn(entry,'value'))throw Error()
    data[name]=entry.value
  }
  if(!counts.every(name=>count(data[name]))||!stops.has(data.stop)||
     !finishes.has(data.finish)||typeof data.complete!=='boolean')throw Error()
  return data
}

function classify({previous,current,expected,badIds,stop,finish}){
  if(pauses.has(stop))return stop
  if(finish==='refused')return 'blocked'
  if(stop==='redirect')return 'redirect'
  if(stop==='failure'||finish==='fault')return 'fault'
  if(current===null)return 'missing'

  // Even a small loss can accompany unreadable references on a partial page.
  if(badIds>0&&previous!==null&&current<previous)return 'invalid-loss'
  if(finish==='cap'||finish==='short')return 'partial'
  if(expected!==null&&current!==expected)return 'total-mismatch'
  if(previous>0&&current===0)return 'empty-after-active'
  if(previous>=20&&current<=previous/2)return 'sharp-drop'
  if(badIds>0||finish==='uncertain')return 'watch'
  return 'ok'
}

/** Classify one closed reading. Use null for unknown counts, including
 * expected unless the reader verified a total of distinct references.
 * Coverage only limits inference about absent postings. Neither output
 * authorizes a withdrawal or a provider request. */
export function readingSignal(row){
  try{
    const data=facts(row)
    const signal=classify(data)
    const mayRetire=data.complete&&signal==='ok'&&data.stop===null&&
      data.finish==='ended'&&data.badIds===0
    return {signal,mayRetire}
  }catch{
    const error=TypeError('Invalid reading signal input')
    error.stack=error.toString()
    throw error
  }
}
