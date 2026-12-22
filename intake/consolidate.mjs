// Reconcile the community layer against the next *closed* catalog on
// the private publisher. A dry run is read-only. Applying a successful
// plan writes only small immutable additions and a receipt, then changes
// one pointer. No job-board fetching, PRs or writes to the MCP here.
import {openBoardPolicy} from './registry-snapshot.mjs'
import {DatabaseSync} from 'node:sqlite'
import {readFileSync,mkdirSync} from 'node:fs'
import {join} from 'node:path'
import {pathToFileURL} from 'node:url'
import {isDeepStrictEqual} from 'node:util'
import {atomic} from '../artifacts.mjs'
import {edition,joinEdition,publishedParents} from '../map-edition.mjs'
import {verifiedDelivery,recheckPolicy} from './consumer.mjs'
import {admittedReadings,deliverPart} from './handoff.mjs'
import {makeSnapshot,asSource,locate,verifySupplement} from './snapshot.mjs'
import {batchGeocode} from './batch-geocode.mjs'
import {planReconciliation} from './reconcile.mjs'
import {lockPublisher} from './publisher-lock.mjs'

const valid=id=>typeof id==='string'&&/^[a-f0-9]{24}$/.test(id)
const totals=rows=>({sources:rows.length,postings:rows.reduce((n,r)=>n+r.cards.length,0)})

// The handoff orders cards by stable reference. Snapshot hashing instead
// includes the original insertion order and the verified employer binding.
// Recover both from the sealed files, never from mutable browser inputs.
export function restoreReadings(part,readings){
  const db=new DatabaseSync(part.catalog,{readOnly:true})
  const rank=new Map()
  try{
    for(const row of db.prepare('select rowid,hex(ref) ref from posting order by rowid').iterate())
      rank.set('jc_'+row.ref.toLowerCase(),row.rowid)
  }finally{db.close()}
  const sources=part.manifest.intake.sources
  if(sources.length!==readings.length||rank.size!==totals(readings).postings)throw Error('Incomplete source evidence')
  return readings.map((r,i)=>{
    const source=sources[i]
    const cards=[...r.cards].sort((a,b)=>rank.get(a.id)-rank.get(b.id))
    const row={...r,profile:{...r.profile,domain:source.domain},linked:source.linked,cards}
    if(cards.some(c=>!rank.has(c.id))||!isDeepStrictEqual(JSON.parse(JSON.stringify(asSource(row))),source))
      throw Error('Inconsistent source evidence')
    return row
  })
}

export async function activeDelivery({directory,registryRoot,primary,signal}){
  const current=JSON.parse(readFileSync(join(directory,'trial.json')))
  if(!valid(current.id)||primary.id!==current.base||primary.manifest?.intake)throw Error('Expected the current closed edition')
  if(current.id===current.base)return {current,readings:[]}
  const part=edition(current.id,join(directory,'editions')+'/')
  const delivery=await verifiedDelivery({directory,registryRoot,primary,part,signal})
  return {...delivery,current,part,readings:restoreReadings(part,delivery.readings)}
}

export async function stageReadings({directory,registryRoot,primary,readings,signal,geocode,replaces}){
  // Only consolidation can legitimately consume the entire layer. A bare
  // base pointer cannot record the predecessor of an empty replacement.
  if(!readings.length&&replaces!==undefined)throw Error('An empty replacement requires review')
  if(!readings.length)return {id:primary.id,base:primary.id}
  const root=join(directory,'editions')
  // GeoNames is the expensive part of building small independent sources.
  // Share one bounded, lazy lookup across this staging run only. Existing
  // sealed prefixes and injected test geocoders keep their previous behavior.
  const project=geocode??batchGeocode(readings,locate)
  let base=primary
  for(const [index,reading] of readings.entries()){
    const part=await makeSnapshot({root,base,reading,signal,geocode:project,
      replaces:index===readings.length-1?replaces:undefined})
    base=joinEdition(primary,part)
  }
  const opts={directory,registryRoot,primary,part:base.supplement,signal}
  await deliverPart(opts)
  const check=await verifiedDelivery(opts)
  if(!isDeepStrictEqual(restoreReadings(opts.part,check.readings),readings))throw Error('Incomplete migration')
  return {id:base.id,base:primary.id}
}

// A tenant URL cannot identify every former posting (e.g. global Workable
// shortcodes). Follow logical parents, not sibling snapshots or the staging
// prefixes rebuilt by a refresh. Only replacements can remove postings.
async function withdrawals({directory,registryRoot,signal},joined,readings){
  if(!joined)return []
  const active=new Map(readings.map(r=>[r.key,new Map(r.cards.map(c=>[c.id,c.url]))]))
  const removed=new Map(),seen=new Set()
  let child=joined
  for(const parent of publishedParents(joined,join(directory,'editions'))){
    signal?.throwIfAborted()
    const replaced=child.manifest.intake.replaces!==undefined
    child=parent
    if(!replaced)continue
    await verifySupplement(parent.supplement,signal)
    for(const row of await admittedReadings(parent.supplement,registryRoot)){
      const current=active.get(row.key)
      for(const {id,url,source} of row.cards){
        if(current?.get(id)===url)continue
        const key=JSON.stringify([row.key,id,url])
        if(seen.has(key))continue
        seen.add(key)
        if(!removed.has(row.key))removed.set(row.key,{...row,cards:[]})
        removed.get(row.key).cards.push({id,url,source})
      }
    }
  }
  return [...removed.values()]
}

export async function consolidate({directory,registryRoot,primary,target,apply=false,expected,geocode,signal,eligibility}){
  if(!directory||!registryRoot||!valid(primary?.id)||!valid(target?.id)||target.manifest?.intake||
     !target.manifest?.hash||target.supplement||primary.supplement)throw Error('Two closed editions required')
  if(primary.id!==target.id&&!(Date.parse(target.built)>Date.parse(primary.built)))
    throw Error('Expected a newer closed edition')
  const release=apply?lockPublisher(directory):null
  try{
    const opts={directory,registryRoot,signal}
    const {part,current,readings,joined}=await activeDelivery({...opts,primary})
    const same=target.id===primary.id
    if(apply&&!same&&expected!==current.id)throw Error('Preview the current edition before applying this plan')
    const {sourceKey}=await import(pathToFileURL(join(registryRoot,'contracts/03-index/rules.mjs')))
    const withdrawn=await withdrawals(opts,joined,readings)
    const {carry,absorbed,conflicts}=planReconciliation({primary:target,readings,sourceKey,withdrawn})
    if(carry.length)await recheckPolicy(registryRoot,carry,part,eligibility,signal)
    const result={from:current,base:target.id,carry:totals(carry),absorbed:totals(absorbed),
      conflicts:conflicts.map(c=>c.reason),status:conflicts.length?'blocked':same?'current':'ready'}
    if(!apply||conflicts.length||same)return result
    const next=await stageReadings({...opts,primary:target,readings:carry,geocode})
    if(carry.length)await recheckPolicy(registryRoot,carry,part,eligibility,signal)
    const pointer=join(directory,'trial.json')
    const history=join(directory,'consolidations')
    signal?.throwIfAborted()
    if(!isDeepStrictEqual(JSON.parse(readFileSync(pointer)),current))throw Error('Active edition changed')
    mkdirSync(history,{recursive:true,mode:0o700})
    // Even an empty layer records its base, so an accidental restart on
    // yesterday's catalog cannot resurrect the postings it already absorbed.
    const receipt={...result,next}
    atomic(join(history,current.id+'-'+target.id+'.json'),JSON.stringify(receipt))
    atomic(pointer,JSON.stringify(next))
    return {...receipt,status:'applied'}
  }finally{release?.()}
}

if(import.meta.main){
  process.umask(0o077)
  const env=process.env
  const [next,mode,expected,...rest]=process.argv.slice(2)
  if(env.MAP_SITE_ORIGIN||env.MAP_API_ORIGIN||env.VERCEL||env.AWS_LAMBDA_FUNCTION_NAME||
     !valid(env.MAP_EDITION)||!valid(next)||rest.length||mode!==undefined&&(mode!=='--apply'||!valid(expected)))
    throw Error('Run privately with TARGET [--apply CURRENT_SUPPLEMENT]')
  const result=await consolidate({directory:env.MAP_INTAKE_DIR,registryRoot:env.MAP_REGISTRY_ROOT,
    primary:edition(env.MAP_EDITION),target:edition(next),eligibility:await openBoardPolicy(env),apply:mode==='--apply',expected})
  console.log(JSON.stringify(result))
  if(result.status==='blocked')process.exitCode=2
}
