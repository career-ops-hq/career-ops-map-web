import {isProxy} from 'node:util/types'
import {planPilotBatch} from './pilot-batch.mjs'

// Keep the pilot's data-only boundary when joining the two snapshots.
function field(record,name){
  if(!record||typeof record!=='object'||isProxy(record))throw TypeError('Invalid Studio input')
  const entry=Object.getOwnPropertyDescriptor(record,name)
  if(!entry||!Object.hasOwn(entry,'value'))throw TypeError('Invalid Studio input')
  return entry.value
}

/**
 * Pick one board between reads. The caller confirms the selected receipts
 * and refreshes both snapshots before asking again. An incomplete inbox
 * cannot authorize a read or a decision on any outstanding receipt.
 */
export function pickStudioWork(input){
  const ready=field(input,'ready')
  if(Array.isArray(input)||typeof ready!=='boolean')throw TypeError('Invalid Studio input')
  if(!ready)return {state:'unknown',work:null,review:[],excluded:[]}

  const rows=[],incomingIds=new Set()
  function append(batch,external){
    if(isProxy(batch)||!Array.isArray(batch))throw TypeError('Invalid Studio input')
    for(let i=0;i<batch.length;i++){
      const row=field(batch,i),channel=field(row,'channel')
      if(external?channel!=='web'&&channel!=='cli':channel!=='catalog')
        throw TypeError('Invalid Studio channel')
      if(external)incomingIds.add(field(row,'id'))
      rows.push(row)
    }
  }
  append(field(input,'incoming'),true)
  append(field(input,'local'),false)

  // A late veto or alias from either side can change the very first unit.
  const {work:[work=null],review,excluded}=planPilotBatch(rows,{limit:1})
  // Only eligible ids make it into work. A web review on the same key
  // must not promote a catalog receipt to the external lane.
  const state=!work?'idle':incomingIds.has(work.ids[0])?'external':'local'
  return {state,work,review,excluded}
}
