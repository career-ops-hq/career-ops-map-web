// Recheck a former board after its independent promotion into a closed Map
// catalog. No repurchase, no ATS request and no claim on the MCP. A restart
// can repeat the entire check from the sealed batch and consolidation record.
import {join} from 'node:path'
import {readFile} from 'node:fs/promises'
import {isDeepStrictEqual} from 'node:util'
import {pathToFileURL} from 'node:url'
import {activeDelivery} from '../consolidate.mjs'
import {observationsFor} from '../observe-delivery.mjs'
import {registeredBoard} from './registered.mjs'
import {proveAbsorption} from './absorption.mjs'
import {confirmMap} from './studio.mjs'

const validId=s=>typeof s==='string'&&/^[a-f0-9]{24}$/.test(s)
const fail=()=>{throw Error('Unconfirmed catalog cutover')}

/**
 * previous is the last supplement ID on primary. target is the new closed
 * edition. Pass the operator's current D1 inspect result as claim. Admission
 * into the official registry must be visible in the pinned policy. The
 * original 'candidate' status is insufficient to confirm a promotion.
 */
export async function checkAbsorbed({directory,registryRoot,primary,previous,target,board,eligibility,
  decision,claim,cloud,readers,signal}){
  signal?.throwIfAborted()
  if(decision!=='approved'||claim?.state!=='ready'||!validId(previous)||!validId(primary?.id)||
    !validId(target?.id)||!eligibility?.status||!eligibility.assertCurrent||typeof board!=='string')fail()
  const reservation={target:claim.target,revision:claim.revision,state:claim.state}
  const read=async file=>JSON.parse(await readFile(join(directory,file),{signal}))
  const history=join('consolidations',previous+'-'+target.id+'.json')
  const cut=await read(history)
  if(cut.status!=='ready'||cut.base!==target.id||cut.from?.base!==primary.id||cut.from.id!==previous||
     cut.next?.base!==target.id||!cut.absorbed?.sources||cut.conflicts?.length!==0)fail()
  const options={directory,registryRoot,signal}
  const after=await activeDelivery({...options,primary:target})
  if(!isDeepStrictEqual(after.current,cut.next))fail()
  const {before,row,source,batch,tasks}=await registeredBoard({...options,primary,previous,board,
    eligibility,decision,claim:reservation})
  const {sourceKey}=await import(pathToFileURL(join(registryRoot,'contracts/03-index/rules.mjs')))
  const result=await proveAbsorption({before,after:after.joined??target,reading:row,
    sourceKey,readers,signal})
  signal?.throwIfAborted()
  if(!result)return {state:'unconfirmed'}
  const {proof,places}=result
  const observations=observationsFor({source,batch,tasks,version:proof.version,decision,served:proof})
  if(!isDeepStrictEqual(await read(history),cut)||!isDeepStrictEqual(await read('trial.json'),after.current))fail()
  eligibility.assertCurrent()
  const confirmation=await confirmMap({cloud,claim:reservation,proof,observations,signal})
  return {state:'ready',proof,confirmation,places}
}
