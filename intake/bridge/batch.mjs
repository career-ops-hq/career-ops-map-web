// Recovery and staging for one private release. The reader is injected by
// the operator. It can replay a signed-off capture or use the existing
// registry reader. No HTTP path can select, run or pay a provider here.
import {existsSync} from 'node:fs'
import {join} from 'node:path'
import {isDeepStrictEqual} from 'node:util'
import {publicationFull,maxBoardPostings} from '../publication-capacity.mjs'
import {atomic} from '../../artifacts.mjs'
import {edition,joinEdition} from '../../map-edition.mjs'
import {activeDelivery} from '../consolidate.mjs'
import {recheckPolicy,verifiedDelivery} from '../consumer.mjs'
import {deliverPart} from '../handoff.mjs'
import {localMcp} from '../mcp.mjs'
import {lockPublisher} from '../publisher-lock.mjs'
import {asSource,makeSnapshot} from '../snapshot.mjs'
import {planReconciliation} from '../reconcile.mjs'
import {pathToFileURL} from 'node:url'

const stopped=()=>{throw Error('The active delivery needs review')}

/**
 * Open while processing a reserved board, close in finally. The publisher
 * lock covers the active cumulative prefix, not the public Blob inbox. A
 * restart following a local cut must reuse the sealed handoff, even if the
 * previous process died before notifying D1 or activating its cloud copy.
 */
export async function openBatch({directory,registryRoot,primary,eligibility,board,key,read,geocode,signal}){
  if(typeof board!=='string'||typeof key!=='string'||typeof read!=='function'||
    !primary||primary.manifest?.intake||!eligibility?.assertCurrent||!eligibility?.requireCandidates)stopped()
  const release=lockPublisher(directory)
  let closed=false
  const close=()=>{if(!closed){closed=true;release()}}
  const check=cancel=>{
    if(closed)stopped()
    signal?.throwIfAborted()
    cancel?.throwIfAborted()
    eligibility.assertCurrent()
  }
  try{
    check()
    const pointer=join(directory,'trial.json'),root=join(directory,'editions')
    const opts={directory,registryRoot,primary,signal}
    const current=existsSync(pointer)?await activeDelivery(opts):{readings:[]}
    const base=current.joined??primary
    if(current.part)await recheckPolicy(registryRoot,current.readings,current.part,eligibility,signal)
    const sources=current.part?.manifest.intake.sources??[]
    const existing=sources.find(s=>s.url===board||s.key===key)
    if(existing&&(existing.key!==key||existing.url!==board))stopped()
    const {sourceKey}=await import(pathToFileURL(join(registryRoot,'contracts/03-index/rules.mjs')))
    const verify=await localMcp(registryRoot)
    let selected,staged,activated=false
    const trial={
      assertCurrent:()=>check(),
      atCapacity:()=>!!existing||publicationFull(sources),
      handles:(url,candidate)=>url===board&&(!read.handles||read.handles(url,candidate)),
      async read(url,candidate,options){
        check(options.signal)
        if(selected||trial.atCapacity()||!trial.handles(url,candidate))return null
        await eligibility.requireCandidates([{url}],options.signal)
        const result=await read(url,candidate,options)
        if(!result)return null
        check(options.signal)
        if(result.url!==board||result.key!==key||!Array.isArray(result.cards)||result.cards.length>maxBoardPostings)stopped()
        if(!result.cards.length)return result
        // Never stage an overlapping tenant or a stale public projection.
        // The MCP check validates the delivery format in a local instance.
        const plan=planReconciliation({primary,readings:[result],sourceKey})
        if(plan.conflicts.length||plan.carry.length!==1||plan.absorbed.length)stopped()
        if(await verify(result,options.signal)!==result.cards.length)stopped()
        check(options.signal)
        // The company process separately proves any reciprocal site link.
        selected=structuredClone(result)
        return result
      },
      async stage(reading,cancel){
        check(cancel)
        if(!selected||staged||!isDeepStrictEqual({...selected,linked:reading.linked},reading))stopped()
        await eligibility.requireCandidates([reading],cancel)
        staged=await makeSnapshot({root,base,reading,signal:cancel,geocode})
        const last=staged.manifest.intake.sources.at(-1)
        if(!isDeepStrictEqual(last,JSON.parse(JSON.stringify(asSource(reading)))))stopped()
        return staged.id
      },
      async activate(id,cancel){
        check(cancel)
        if(!staged||id!==staged.id||activated)stopped()
        // Reopen by ID, fail on bad bytes, recheck all prior sources and
        // require the durable outbox before moving the local pointer.
        const part=edition(id,root+'/')
        joinEdition(primary,part)
        const args={...opts,part,signal:cancel}
        await deliverPart(args)
        const delivery=await verifiedDelivery(args)
        await recheckPolicy(registryRoot,delivery.readings,part,eligibility,cancel)
        check(cancel)
        atomic(pointer,JSON.stringify({id,base:primary.id}))
        activated=true
      }
    }
    return {base,sources,existing,trial,close,get activated(){return activated}}
  }catch(error){close();throw error}
}
