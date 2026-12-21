// Manual bounded bridge. Only the Studio knows which private inbox address
// or catalog source a digest represents. A browser cannot grant eligibility.
import {planPilotBatch} from '../pilot-batch.mjs'
import {destinationReceipts} from '../destination-receipts.mjs'
import {digest} from './client.mjs'
import {validProof} from './worker.mjs'

const keyPattern=/^board\n\S+\n\S*\n\S+$/
const hash=/^[a-f0-9]{64}$/
const active=['finding','checking','branding','mapping','indexing']
const endings=['review','empty','paused','excluded','publishing']

/**
 * Decisions must come from the complete local policy check for this batch.
 * Each id is the SHA-256 of a sanitized URL already in the durable inbox
 * or a verified catalog row. A recovery and a delayed form notification
 * are commutative. Web and CLI tickets retain separate provenance in D1.
 */
export async function routeBatch({cloud,rows,signal,limit=30}){
  if(!Array.isArray(rows)||rows.length>30||!Number.isSafeInteger(limit)||limit<1||limit>30)
    throw Error('Expected a bounded set of current decisions')
  const plan=planPilotBatch(rows,{limit})
  const byId=new Map()
  for(const row of rows){
    if(!hash.test(row.id)||row.key!==null&&!keyPattern.test(row.key))throw Error('Invalid source decision')
    byId.set(row.id,row)
  }
  const act=async(op,body)=>{
    signal?.throwIfAborted()
    if((await cloud(op,body,signal))?.ok!==true)throw Error('Unconfirmed routing change')
  }
  const vetoed=new Set(plan.excluded.map(id=>byId.get(id).key).filter(Boolean))
  for(const key of vetoed)await act('withdraw',{target:digest(key)})
  async function assign(ref,decision,target=null){
    const channel=byId.get(ref).channel==='catalog'?'catalog':'inbox'
    await act('recover',{ref,channel})
    await act('route',{ref,decision,target})
  }
  for(const id of plan.excluded)await assign(id,'excluded')
  for(const id of plan.review)await assign(id,'review')
  for(const {key,ids} of plan.work){
    for(const id of ids)await assign(id,'eligible',digest(key))
  }
  return plan
}

/**
 * Claim one locally verified key. The caller must recheck the active
 * registry before each read and publication and use immutable releases.
 * An aborted lease does not roll back external I/O. Cumulative staging and
 * the publisher's compare-and-swap make a replay safe after interruption.
 */
export async function runClaim({cloud,work,processBoard,signal}){
  if(!Array.isArray(work)||work.length>30||work.some(row=>!keyPattern.test(row.key))||
    new Set(work.map(row=>row.key)).size!==work.length)throw Error('Expected distinct board keys')
  if(!work.length)return null
  signal?.throwIfAborted()
  const byTarget=new Map(work.map(row=>[digest(row.key),row]))
  const {job}=await cloud('claim',{targets:[...byTarget.keys()]},signal)
  if(job===null)return null
  const {target,revision,lease,attempts}=job
  if(!byTarget.has(target)||!Number.isSafeInteger(revision)||revision<1||!hash.test(lease))
    throw Error('Unexpected lease')
  const failed=new AbortController()
  const current=signal?AbortSignal.any([signal,failed.signal]):failed.signal
  let stage='finding',tail=Promise.resolve(),closed=false
  // Serialize renewals with real transitions. An earlier heartbeat cannot
  // race with an indexing update and revert a later state.
  function enqueue(state){
    if(closed)return Promise.reject(Error('Lease closed'))
    const update=tail.then(async()=>{
      current.throwIfAborted()
      const next=state??stage
      if(!endings.includes(next)&&active.indexOf(next)<active.indexOf(stage))throw Error('Invalid transition')
      const result=await cloud('advance',{target,revision,lease,state:next},current)
      if(!result?.ok)throw Error('Lost reservation')
      stage=next
    })
    tail=update.catch(error=>failed.abort(error))
    return update
  }
  const timer=setInterval(()=>{void enqueue().catch(()=>{})},35000)
  timer.unref?.()
  try{
    const finish=await processBoard({item:byTarget.get(target),signal:current,revision,attempts,
      advance:state=>{
        if(!active.includes(state))throw Error('Invalid working state')
        return enqueue(state)
      }})
    clearInterval(timer)
    if(!endings.includes(finish))throw Error('Unconfirmed completion')
    await enqueue(finish)
    return {target,revision,state:finish,attempts}
  }finally{
    closed=true
    clearInterval(timer)
    await tail
  }
}

/**
 * Keep the two destinations independent. Private MCP reads, queued
 * proposals, missing rows and stale Map editions never unblock a receipt.
 * Verification belongs to the calling operator, not the incoming link.
 */
export async function confirmMap({cloud,claim,proof,observations,signal}){
  const confirmation=destinationReceipts(observations)
  if(!hash.test(claim?.target)||!Number.isSafeInteger(claim?.revision)||claim.revision<1||
    !validProof(proof)||confirmation?.permission!=='approved'||confirmation.reading!=='complete'||
    confirmation.map?.status!=='confirmed'||confirmation.map.version!==proof.version||
    confirmation.map.verified>proof.matches||digest(observations.reading.key)!==claim.target)
    throw Error('Unverified Map delivery')
  signal?.throwIfAborted()
  const body={target:claim.target,revision:claim.revision,proof}
  const result=claim.state==='ready'?await cloud('revalidate',body,signal):
    await cloud('evidence',{...body,destination:'map'},signal)
  if(result?.ok!==true)throw Error('Unconfirmed Map proof')
  return confirmation
}
