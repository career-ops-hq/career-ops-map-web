// Join approved, archived turns into an isolated catalog for both readers.
// This CLI never fetches a board, stages a registry PR or activates anything.
// The operator supplies paths on the command line and reviews the fingerprint
// separately. Files received through intake are never decisions.
import {constants,lstatSync,readFileSync,realpathSync} from 'node:fs'
import {basename,dirname,join,relative,sep} from 'node:path'
import {isDeepStrictEqual} from 'node:util'
import {sha} from '../catalog-source.mjs'
import {edition} from '../map-edition.mjs'
import {activeDelivery} from './consolidate.mjs'
import {readTurnSelection} from './turn-readings.mjs'
import {prepareCandidateReadings} from './candidate-readings.mjs'
import {prepareRegistryReview} from './registry-review.mjs'
import {buildCandidate} from './candidate-catalog.mjs'
import {openBoardPolicy} from './registry-snapshot.mjs'

const invalidDecision=()=>Error('Invalid or stale local candidate decision')
const requireValue=ok=>{if(!ok)throw invalidDecision()}
const exact=(obj,keys)=>obj&&typeof obj==='object'&&!Array.isArray(obj)&&
  Object.keys(obj).length===keys.length&&keys.every(k=>Object.hasOwn(obj,k))
const pin=(s,size)=>typeof s==='string'&&s.length===size&&/^[0-9a-f]+$/.test(s)

function decode(bytes){
  // Callers check the shape. Parser errors can quote private data.
  try{return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes))}
  catch{return null}
}

function instant(value){
  const match=typeof value==='string'&&/^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(?:\.(\d+))?(?:Z|\+00:00)$/.exec(value)
  requireValue(match)
  const ms=Date.parse(value)
  requireValue(Number.isFinite(ms)&&new Date(ms).toISOString().slice(0,19)===match[1])
  return {ms,fraction:match[2]??''}
}

function compareTime(a,b){
  if(a.ms!==b.ms)return a.ms-b.ms
  // Like prepareCandidateReadings, compare all supplied fractional digits.
  const width=Math.max(a.fraction.length,b.fraction.length)
  const left=a.fraction.padEnd(width,'0'),right=b.fraction.padEnd(width,'0')
  return left<right?-1:left>right?1:0
}

function readDecision(path){
  const info=lstatSync(path)
  requireValue(info.isFile()&&info.nlink===1&&!(info.mode&0o077)&&info.size<=512*1024)
  const bytes=readFileSync(path)
  requireValue(bytes.length===info.size)
  const doc=decode(bytes),v2=doc?.kind==='map-local-decision-v2'
  const fields=['kind','base','map','active','day','turns']
  if(v2)fields.push('carry')
  requireValue(exact(doc,fields)&&(v2||doc.kind==='map-local-decision-v1')&&pin(doc.active,24)&&
    typeof doc.day==='string'&&/^\d{4}-\d\d-\d\d$/.test(doc.day)&&
    new Date(doc.day+'T00:00:00Z').toISOString().slice(0,10)===doc.day)
  if(v2)requireValue(exact(doc.carry,['base','map','turns'])&&doc.carry.base!==doc.base&&
    doc.carry.map!==doc.map&&doc.active!==doc.map)
  const turns=new Set(),keys=new Set()
  for(const group of v2?[doc,doc.carry]:[doc]){
    requireValue(pin(group.base,64)&&pin(group.map,24)&&
      Array.isArray(group.turns)&&group.turns.length>0&&group.turns.length<=30)
    for(const turn of group.turns){
      requireValue(exact(turn,['id','signature','reviewDigest','selected'])&&
        !turns.has(turn.id)&&Array.isArray(turn.selected)&&turn.selected.length>0)
      turns.add(turn.id)
      for(const row of turn.selected){
        requireValue(exact(row,['key','sha256'])&&!keys.has(row.key)&&keys.size<30)
        keys.add(row.key)
      }
    }
  }
  return {doc,decision:sha(bytes)}
}

// A v2 approval also pins the two closed Map manifests and the exact age
// policy. The index hash alone cannot detect a changed join summary between
// check and stage. Reopen both editions at the final synchronous barrier.
function readApproval(file,editions,primary){
  const {doc,decision}=readDecision(file)
  if(!doc.carry)return {doc,decision}
  const root=realpathSync.native(editions)+sep
  const base=edition(doc.map,root),prior=edition(doc.carry.map,root)
  requireValue(!base.manifest.intake&&!prior.manifest.intake&&base.manifest.parent===prior.id&&
    base.manifest.hash===doc.base&&prior.manifest.hash===doc.carry.base)
  const from=instant(prior.built),through=instant(base.built)
  requireValue(compareTime(from,through)<0)
  // The age policy belongs to this closed catalog. Do not follow a link to
  // a different publication, even if it happens to contain the same limit.
  const summary=join(primary,'join-summary.json')
  const info=lstatSync(summary,{throwIfNoEntry:false})
  requireValue(info?.isFile())
  const bytes=readFileSync(summary,{flag:constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK})
  const hours=decode(bytes)?.max_reading_age_hours
  requireValue(bytes.length===info.size&&Number.isInteger(hours)&&hours>0&&hours<=168)
  // Subtracting whole hours preserves even fractions finer than milliseconds.
  const oldest={...through,ms:through.ms-hours*3600000}
  const fingerprint=sha(JSON.stringify([doc.kind,decision,base.manifest,prior.manifest,sha(bytes)]))
  return {doc,decision:fingerprint,base,window:{from,through,oldest}}
}

async function readGroup(group,options,parent,window){
  const selected=[]
  for(const turn of group.turns){
    const rows=await readTurnSelection({...turn,base:group.base,...options})
    // The reader starts with an empty catalog. Check the original acquisition
    // before preparation can replace it with a verified earlier sighting.
    for(const {cards} of rows)for(const card of cards){
      const observed=instant(card.listing?.first_seen_at)
      if(window)requireValue(compareTime(observed,window.from)>0&&compareTime(observed,parent)<=0&&
        compareTime(observed,window.oldest)>=0)
      else requireValue(compareTime(observed,parent)>0)
    }
    selected.push(...rows)
  }
  return selected
}

function prepareSelection(fresh,carried,previous,parent){
  const selected=[...fresh,...carried].sort((a,b)=>a.key<b.key?-1:a.key>b.key?1:0)
  const readings=prepareCandidateReadings({readings:selected,previous})
  const freshKeys=new Set(fresh.map(row=>row.key))
  const active=new Map(carried.length?previous.map(row=>[row.key,row]):[])
  let latest=-Infinity,carriedJobs=0
  for(const {key,cards,linked} of readings){
    if(freshKeys.has(key)){
      // Only the fresh group may advance batchWriter's millisecond clock.
      for(const {listing} of cards)latest=Math.max(latest,Date.parse(listing.first_seen_at))
      continue
    }
    // A carry must preserve the verified employer binding and every card.
    // Match by ID after restoring dates, including listing fields that the
    // normal refresh comparator deliberately ignores.
    const prior=active.get(key)
    requireValue(prior&&(prior.linked??false)===linked&&prior.cards.length===cards.length)
    const byId=new Map(prior.cards.map(card=>[card.id,card]))
    requireValue(cards.every(card=>isDeepStrictEqual(card,byId.get(card.id))))
    carriedJobs+=cards.length
  }
  requireValue(latest>parent.ms)
  return {readings,carriedJobs}
}

// Even a valid receipt for a different cut must not be used. The base, its
// Map projection and the exact active supplement are independent pins.
async function prepareTurn({file,directory,operator,editions,primary,
  registryRoot,policy,approval},{signal,needsApproval}){
  signal?.throwIfAborted()
  const reviewInputs=readApproval(file,editions,primary)
  const {doc,decision,window}=reviewInputs
  requireValue(needsApproval?approval===decision:approval===undefined)
  const base=reviewInputs.base??edition(doc.map,realpathSync.native(editions)+sep)
  requireValue(base.manifest.hash===doc.base)
  const trial=join(operator,'trial.json'),prior=sha(readFileSync(trial))
  const {current,readings:previous}=await activeDelivery({directory:operator,registryRoot,primary:base,signal})
  requireValue(current.id===doc.active&&(!window||current.base===doc.map))
  // Both the local writer and a caller reopening the approved readings
  // must be able to recheck the original inputs synchronously.
  function currentIndex(){
    signal?.throwIfAborted()
    requireValue(policy.assertCurrent()!==false&&readApproval(file,editions,primary).decision===decision&&
      sha(readFileSync(trial))===prior)
    const bytes=readFileSync(join(primary,'index.json'))
    requireValue(sha(bytes)===doc.base)
    return bytes
  }
  const parent=instant(decode(currentIndex())?.built_at)
  if(window)requireValue(compareTime(window.through,parent)===0)
  const options={directory,policy,signal}
  const fresh=await readGroup(doc,options,parent)
  const carried=window?await readGroup(doc.carry,options,parent,window):[]
  const {readings,carriedJobs}=prepareSelection(fresh,carried,previous,parent)
  const boards=readings.map(({key,url})=>({key,url}))
  const review=await prepareRegistryReview({registryRoot,day:doc.day,boards,signal})
  requireValue(!review.review.length&&review.accepted.length===boards.length)
  currentIndex()
  const summary={decision,base:doc.base,map:doc.map,active:doc.active,
    turns:doc.turns.length+(doc.carry?.turns.length??0),boards:boards.length,
    jobs:readings.reduce((n,r)=>n+r.cards.length,0)}
  if(window)Object.assign(summary,{carriedBoards:carried.length,carriedJobs})
  return {summary:{...summary,state:'checked'},readings,assertCurrent(){currentIndex()}}
}

export async function reopenTurn(options){
  let signal
  // Neither filesystem diagnostics nor cancellation reasons may disclose
  // private inputs, including when the caller uses the barrier later.
  function failure(){
    let cancelled=false
    try{cancelled=signal instanceof AbortSignal&&signal.aborted}catch{ /* Invalid signal. */ }
    return cancelled?new DOMException('Turn reopening cancelled','AbortError'):invalidDecision()
  }
  try{
    requireValue(options.out===undefined)
    signal=options.signal
    const {summary,readings,assertCurrent:check}=await prepareTurn(options,{signal,needsApproval:true})
    return {summary,readings,assertCurrent(){
      try{check()}catch{throw failure()}
    }}
  }catch{throw failure()}
}

export async function rehearseTurn({file,directory,operator,editions,primary,
  registryRoot,signal,policy,out,approval}){
  const {summary,readings,assertCurrent}=await prepareTurn({file,directory,operator,editions,primary,
    registryRoot,policy,approval},{signal,needsApproval:out!==undefined})
  if(out===undefined)return summary
  const target=join(realpathSync.native(dirname(out)),basename(out))
  for(const path of [primary,operator,editions,directory,registryRoot]){
    requireValue(relative(realpathSync.native(path),target).startsWith('..'+sep))
  }
  const candidate=await buildCandidate({registryRoot,primary,digest:summary.base,readings,signal,out:target,
    policy:{assertCurrent,requireCandidates:(items,lease)=>policy.requireCandidates(items,lease)}})
  return {...summary,state:'staged-locally',candidate}
}

async function main(){
  const [action,file,directory,operator,editions,primary,out,approval,...extra]=process.argv.slice(2)
  requireValue(!extra.length&&primary&&(action==='check'&&out===undefined&&approval===undefined||
    action==='stage'&&out&&pin(approval,64)))
  const signal=AbortSignal.timeout(15*60*1000)
  const policy=await openBoardPolicy(process.env,{signal})
  const report=await rehearseTurn({file,directory,operator,editions,primary,out,approval,
    registryRoot:process.env.MAP_REGISTRY_ROOT,policy,signal})
  console.log(JSON.stringify(report))
}

if(import.meta.main){
  process.umask(0o077)
  main().catch(()=>{
    console.error('Rehearsal stopped. Check decision, source reviews, registry policy, parent and private output.')
    process.exitCode=1
  })
}
