// Confirmation is a read operation followed by a scoped receipt update.
// The registry alone admits sources and publishes its own search index.
import {join} from 'node:path'
import {readFile} from 'node:fs/promises'
import {isDeepStrictEqual} from 'node:util'
import {edition} from '../../map-edition.mjs'
import {restoreReadings} from '../consolidate.mjs'
import {verifiedDelivery,recheckPolicy} from '../consumer.mjs'
import {requireAdditions,boardTasks,observationsFor} from '../observe-delivery.mjs'
import {observeMcp} from '../observe-mcp.mjs'
import {destinationReceipts} from '../destination-receipts.mjs'
import {digest} from './client.mjs'

const validId=s=>typeof s==='string'&&/^[a-f0-9]{24}$/.test(s)
const fail=()=>{throw Error('Unconfirmed registry delivery')}

// Recover a sealed addition by ID, preserving the original posting IDs and
// revisions. This also works after a new catalog has replaced the old one.
export async function registeredBoard({directory,registryRoot,primary,previous,board,eligibility,decision,claim,signal}){
  signal?.throwIfAborted()
  if(decision!=='approved'||!validId(previous)||!validId(primary?.id)||
    !eligibility?.status||!eligibility.assertCurrent||typeof board!=='string'||
    !['ready','publishing'].includes(claim?.state)||!Number.isSafeInteger(claim.revision)||claim.revision<1)fail()
  const reservation={target:claim.target,revision:claim.revision,state:claim.state}
  const part=edition(previous,join(directory,'editions')+'/')
  const old=await verifiedDelivery({directory,registryRoot,primary,part,signal})
  requireAdditions(old.joined,directory,signal)
  const readings=restoreReadings(part,old.readings)
  const row=readings.find(r=>r.url===board)
  if(!row||digest(row.key)!==reservation.target)fail()
  // Keep the system, employer and tenant exclusions. A source already in the
  // registry must be registered instead of eligible as a new candidate.
  eligibility.assertCurrent()
  if(await eligibility.status(board,signal)!=='registered')fail()
  await recheckPolicy(registryRoot,[row],part,null,signal)
  const source=part.manifest.intake.sources.find(s=>s.key===row.key)
  const batch=old.receipt.batch,tasks=await boardTasks(directory,registryRoot,batch,row,signal)
  eligibility.assertCurrent()
  return {row,source,batch,tasks,reservation,before:old.joined}
}

/**
 * Supply authenticated, read-only adapters for the same official service.
 * A local MCP rehearsal cannot be used as evidence here. No callback gets
 * a submitted address or a user's receipt. The active pointer and revision
 * fence stale responses while a new batch or a withdrawal is applied.
 */
export async function checkRegisteredMcp({directory,registryRoot,primary,previous,board,eligibility,
  decision,claim,cloud,readVersion,call,signal}){
  const read=async file=>JSON.parse(await readFile(join(directory,file),{signal}))
  const current=await read('trial.json')
  if(!validId(current.id)||!validId(current.base)||!validId(previous)||!validId(primary?.id))fail()
  // Use only the active handoff or the immediate predecessor of a completed
  // consolidation. A sibling snapshot must never supply an older task set.
  if(current.id!==previous||current.base!==primary.id){
    const cut=await read(join('consolidations',previous+'-'+current.base+'.json'))
    if(cut.status!=='ready'||cut.from?.base!==primary.id||cut.from.id!==previous||
        cut.conflicts?.length!==0||!isDeepStrictEqual(cut.next,current))fail()
  }
  const {row,source,batch,tasks,reservation}=await registeredBoard({
    directory,registryRoot,primary,previous,board,eligibility,decision,claim,signal})
  const {owner,reading}=observationsFor({source,batch,tasks,decision})
  const mcp=await observeMcp({observations:{owner,reading},cards:row.cards,readVersion,call,signal})
  signal?.throwIfAborted()
  const confirmation=destinationReceipts({owner,reading,mcp}).mcp
  if(confirmation.status!=='confirmed'||confirmation.verified!==source.n)return {state:'unconfirmed'}
  if(!isDeepStrictEqual(await read('trial.json'),current))fail()
  eligibility.assertCurrent()
  signal?.throwIfAborted()
  const body={target:reservation.target,revision:reservation.revision,destination:'mcp',proof:confirmation.version}
  if((await cloud('evidence',body,signal))?.ok!==true)fail()
  return {state:'confirmed',confirmation}
}
