// Manual integration boundary between a private Studio and the map publisher.
// Consumer confirmation is intentionally a second step. Replicas may take
// different amounts of time to refresh. Never reread an ATS while waiting.
import {maxPublishedBoards} from '../publication-capacity.mjs'
import {join} from 'node:path'
import {readFile} from 'node:fs/promises'
import {isDeepStrictEqual} from 'node:util'
import {openBatch} from './batch.mjs'
import {operatorArtwork} from './artwork.mjs'
import {runClaim,confirmMap} from './studio.mjs'
import {digest} from './client.mjs'
import {openDirectory,registry} from '../registry.mjs'
import {companyProcess,mapProbe} from '../process.mjs'
import {openInbox} from '../store.mjs'
import {activeDelivery} from '../consolidate.mjs'
import {resolveReceiptCompany} from '../receipt-company.mjs'
import {replicaProofBatch} from '../replica-proof.mjs'
import {observeDeliveries} from '../observe-delivery.mjs'
import {recheckPolicy} from '../consumer.mjs'
import {recheckProjection} from '../retained.mjs'

const fail=()=>{throw Error('Check the approved delivery and serving edition')}

// Explicitly approved targets only. A digest or approved logo is never
// sufficient to assert that a website corresponds to a particular board.
// The input is the durable, reviewed lead, which may be an employer URL.
export async function publishNext({cloud,plan,approved,directory,registryRoot,primary,eligibility,
  search,read,geocode,reviewed,artwork,release,signal,resolveWebsite}){
  if(!(approved instanceof Map)||typeof release!=='function'||typeof search!=='function'||
     resolveWebsite!==undefined&&typeof resolveWebsite!=='function')fail()
  const permission=operatorArtwork(artwork)
  const pinned=new Map()
  for(const item of plan.work){
    const row=approved.get(item.key)
    if(!row||!item.ids.includes(digest(row.url))||typeof row.board!=='string')fail()
    if(resolveWebsite)pinned.set(item,{key:item.key,url:row.url,board:row.board})
  }
  return runClaim({cloud,work:plan.work,signal,async processBoard({item,advance,attempts,signal:current}){
    const pair=pinned.get(item)
    const {url,board}=pair??approved.get(item.key)
    const purchase=attempts===1&&url===board&&permission?.board===board?permission:null
    const core=await registry(registryRoot)
    if(core.recognize(board)!==board)fail()
    const direct=pair&&core.recognize(url)
    if(direct&&direct!==board)fail()
    // Pin the reviewed assignment across the claim, observation and final
    // renewal. The company worker can only confirm this exact inbox URL.
    const website=pair&&url!==board&&!direct?{board,resolve:signal=>resolveWebsite(url,{signal})}:null
    const policy=pair?{
      [recheckProjection]:eligibility[recheckProjection],
      assertCurrent(){
        if(eligibility.assertCurrent()===false)fail()
        const row=approved.get(item.key)
        if(item.key!==pair.key||row?.url!==url||row.board!==board||!item.ids.includes(digest(url)))fail()
      },
      async requireCandidates(entries,signal){
        if(await eligibility.requireCandidates(entries,signal)===false)fail()
      }
    }:eligibility
    const batch=await openBatch({directory,registryRoot,primary,eligibility:policy,board,key:item.key,read,geocode,signal:current})
    try{
      if(!batch.existing){
        const {base}=batch
        // This method is for a process pinned to one local edition. A new
        // supplement requires a fresh process, not a mutable search worker.
        const version=Date.parse(primary.built).toString(36)+'-'+base.version
        if(search.version!==version)fail()
        // A veto must stop even the site check. The batch independently
        // checks the candidate again before reading the actual board.
        if(website)await policy.requireCandidates([{url:board}],current)
        let store,sources,map,worker
        try{
          store=openInbox(directory)
          sources=openDirectory(join(directory,'sources.sqlite'))
          map=mapProbe(base,version,search)
          if(sources.digest!==primary.manifest.hash||map.digest!==sources.digest)fail()
          worker=companyProcess({store:purchase?.observe(store)??store,directory:sources,core,map,network:false,
            reviewed,trial:batch.trial,added:batch.sources,activeEdition:base.id})
          store.reconcile(worker.edition,batch.sources,base.id)
          const result=await worker.processLead(url,{signal:current,advance,website})
          if(['empty','excluded','review','paused'].includes(result?.state))return result.state
          if(result?.state!=='indexing'||!batch.activated)fail()
        }finally{
          await worker?.close()
          map?.close()
          sources?.close()
          store?.close()
        }
      }
      // A retry can arrive after activation on disk but before the cloud
      // receipt. Reopen and verify the whole current release in either case.
      const opts={directory,registryRoot,primary,signal:current}
      const {part,readings}=await activeDelivery(opts)
      const reading=readings.find(r=>r.key===item.key&&r.url===board)
      if(!part||!reading)fail()
      await recheckPolicy(registryRoot,readings,part,policy,current)
      // The signer calls this again immediately before moving the pointer.
      // A withdrawal can arrive while a cold replica is being verified or
      // while the network is renewing the lease. Fence both intervals.
      const renew=async()=>{
        current.throwIfAborted()
        policy.assertCurrent()
        await advance('indexing')
        current.throwIfAborted()
        policy.assertCurrent()
      }
      if(purchase&&batch.activated)await purchase.resolve({
        directory,reading,renew,signal:current,assertCurrent:batch.trial.assertCurrent,
        reviewed(source){
          // Neither a changed assignment nor an alias can grant a purchase
          // while waiting for the cloud claim or its last renewal.
          const active=approved.get(item.key)
          if(active?.url===board&&active.board===board&&item.ids.includes(digest(board)))return reviewed?.(source)
        }
      })
      await renew()
      const result=await release({id:part.id,signal:current,renew})
      if(!['current','published'].includes(result?.status)||result.id!==part.id)fail()
      policy.assertCurrent()
      return 'publishing'
    }finally{batch.close()}
  }})
}

// A new employer or logo can change the directory for every earlier
// receipt. Check the cumulative release as one snapshot before writing
// any proof. The caller supplies an explicit approval per existing key.
export async function checkRelease({approved,...options}){
  if(!(approved instanceof Map)||!approved.size||approved.size>maxPublishedBoards)fail()
  const boards=new Map([...approved].map(([key,row])=>[key,row?.board]))
  return verify(options,{boards})
}

// Keep a single-board check for a delayed acknowledgement or an alias.
export async function checkDelivery({claim,board,decision,...options}){
  if(decision!=='approved'||!claim||typeof board!=='string')fail()
  const reservation={target:claim.target,revision:claim.revision,state:claim.state}
  const result=await verify(options,{board,reservation})
  if(result.state!=='ready')return result
  const [{proof,confirmation}]=result.deliveries
  return {state:'ready',proof,confirmation}
}

async function verify({cloud,readers,directory,registryRoot,primary,eligibility,signal},{boards,board,reservation}){
  if(!eligibility?.assertCurrent||!eligibility.requireCandidates||typeof cloud!=='function')fail()
  const opts={directory,registryRoot,primary,signal}
  const {joined,readings,part,current}=await activeDelivery(opts)
  const selected=boards?readings:readings.filter(r=>r.url===board)
  if(!part||!selected.length||selected.length!==(boards?.size??1)||
     boards&&selected.some(r=>boards.get(r.key)!==r.url))fail()
  await recheckPolicy(registryRoot,readings,part,eligibility,signal)
  const claims=[],companies=[]
  for(const row of selected){
    signal?.throwIfAborted()
    const target=digest(row.key)
    const job=reservation??(await cloud('inspect',{target},signal))?.job
    if(job?.target!==target||!Number.isSafeInteger(job.revision)||job.revision<1||
       !['ready','publishing'].includes(job.state))fail()
    claims.push({target,revision:job.revision,state:job.state})
    const company=resolveReceiptCompany({edition:joined,board:row.url,
      refs:row.cards.map(c=>c.id),domain:row.profile.domain})
    if(!company)fail()
    companies.push(company)
  }
  const proofs=await replicaProofBatch({companies,readers,signal})
  signal?.throwIfAborted()
  if(!proofs)return {state:'publishing'}
  if(proofs.length!==selected.length)fail()
  const entries=selected.map((r,i)=>({board:r.url,decision:'approved',proof:proofs[i]}))
  const observed=await observeDeliveries({...opts,entries,eligibility})
  if(observed.length!==selected.length)fail()
  const deliveries=[]
  for(const [i,claim] of claims.entries()){
    // A competing withdrawal can stop the group partway through. Each
    // completed update is idempotent. Inspect again before resuming.
    const active=JSON.parse(await readFile(join(directory,'trial.json'),{signal}))
    if(!isDeepStrictEqual(active,current))fail()
    eligibility.assertCurrent()
    const proof=proofs[i]
    const confirmation=await confirmMap({cloud,claim,proof,observations:observed[i],signal})
    deliveries.push({proof,confirmation})
  }
  return {state:'ready',deliveries}
}
