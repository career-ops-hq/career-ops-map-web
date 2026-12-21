// Plan a registry referral without launching Map's fast reader. The trusted
// publisher supplies deduplicated company boards, *not* raw form submissions.
// A new decision from any authority invalidates a prepared handoff.
import {createHash} from 'node:crypto'
import {planRegistryDelivery} from './registry-delivery.mjs'
import {prepareRegistryBatch} from './registry-batch.mjs'
import {registryDeliveryDigest} from './registry-ledger.mjs'

const fingerprint=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex')
const check=ok=>{if(!ok)throw Error('Invalid referral')}
const isHash=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value)

// Only the operator's reviewed manifest is accepted here. Its source revision
// covers the active supplement, open community requests, core and study holds.
// Keep the policy snapshot separate from any provider's dispatch permission.
function capture(input){
  const {base,revision,day,entries,manual=[]}=input
  check(isHash(base)&&isHash(revision)&&Array.isArray(entries)&&entries.length<=5000)
  check(typeof day==='string'&&/^\d{4}-\d\d-\d\d$/.test(day)&&
    new Date(day+'T00:00:00Z').toISOString().slice(0,10)===day)
  const urls=new Set(),keys=new Set()
  for(const {url,key,origin,rank} of entries){
    check(typeof url==='string'&&typeof key==='string'&&url.length<=4096&&key.length<=1024&&
      (origin==='inbox'||origin==='public')&&Number.isSafeInteger(rank)&&rank>=0)
    check(!keys.has(key)&&!urls.has(url))
    keys.add(key)
    urls.add(url)
  }
  // Keep unresolved employers in the review. Dropping them before the
  // joint audit could hide a conflict or undercount an active provider hold.
  check(Array.isArray(manual)&&manual.length<=entries.length&&
    new Set(manual).size===manual.length&&manual.every(key=>keys.has(key)))
  return fingerprint(input)
}

function restrictions(input,{existing,policy,journal,ledger}){
  policy.assertCurrent()
  const {base,entries,revision}=input
  const {attempted,stoppedProviders,stoppedOrigins}=journal.history()
  const {present,version}=existing(base,entries)
  check(version===revision&&Array.isArray(present))
  return {
    registry:policy.snapshot,attempted:attempted.toSorted(),present:present.toSorted(),
    stoppedProviders:stoppedProviders.toSorted(),stoppedOrigins:stoppedOrigins.toSorted(),
    referred:entries.filter(e=>ledger.known(e)).map(e=>e.key).sort()
  }
}

function choose(entries,boards,rules,manual){
  const allowed=new Set(rules.registry.systems),byURL=new Map()
  for(const {url,status} of boards){
    check(!byURL.has(url))
    byURL.set(url,status)
  }
  const done=new Set([...rules.attempted,...rules.present,...rules.referred])
  const held=new Set(rules.stoppedProviders),origins=new Set(rules.stoppedOrigins)
  const pending=new Set(manual)
  const ready=[],counts={known:0,paused:0,review:0}
  for(const {key,url,origin,rank} of entries){
    const provider=key.split('\n')[1]
    if(done.has(key))counts.known++
    else if(held.has(provider)||origins.has(new URL(url).origin))counts.paused++
    else if(pending.has(key)||!allowed.has(provider)||byURL.get(url)!=='candidate')counts.review++
    else ready.push({key,origin,rank})
  }
  return {ready,counts}
}

// No I/O to an ATS, IPC service or public host. A plan returns the rows for
// private review. Only a fresh, identical reservation releases the TSV bytes.
// A reserved handoff with unknown delivery must be reconciled, never retried.
export async function operatorReferral(options){
  try{
    const {input,registryRoot,policy,ledger,signal,approval}=options
    signal?.throwIfAborted()
    const signature=capture(input)
    const {entries,day,limit,maxPerProvider}=input
    check(!ledger.status(day))
    const rules=restrictions(input,options)
    const version=fingerprint([signature,rules])
    const audit=await policy.audit(entries.map(e=>e.url),signal)
    check(audit.boards.length+audit.duplicates+audit.review===entries.length)
    const {ready,counts}=choose(entries,audit.boards,rules,input.manual)
    const plan=planRegistryDelivery({entries:ready,limit,maxPerProvider})
    const byKey=new Map(entries.map(row=>[row.key,row]))
    const selected=plan.selected.map(key=>{
      const {rank,...entry}=byKey.get(key)
      return entry
    })
    const summary={day,...counts,selected:selected.length,deferred:plan.deferred.length}
    const batch=selected.length?await prepareRegistryBatch({registryRoot,day,entries:selected,signal}):null
    // Re-check after every async adapter has finished, before exposing a file.
    signal?.throwIfAborted()
    check(!ledger.status(day)&&fingerprint([capture(input),restrictions(input,options)])===version)
    if(!batch){
      check(approval===undefined)
      return {state:'empty',summary}
    }
    const delivery={batch,entries:selected,policy:version}
    const digest=registryDeliveryDigest(delivery)
    if(approval===undefined)return {state:'planned',summary,digest,entries:selected}
    check(approval===digest)
    ledger.reserve(delivery,digest)
    return {state:'reserved',summary,digest,batch}
  }catch{
    if(options?.signal?.aborted)throw new DOMException('Referral cancelled','AbortError')
    throw Error('Registry referral unavailable. Recheck policy, prior deliveries and input')
  }
}
