// Join by exact digests inside the operator process. Do not send digests,
// policy keys, caller-provided fields, raw paths or original payloads to the UI.
import {validProof} from '../bridge/worker.mjs'
import {projectProof} from './journal.mjs'

const count=n=>Number.isSafeInteger(n)&&n>=0?n:0
const fields=(o,keys)=>Object.fromEntries(keys.map(k=>[k,count(o?.[k])]))
const phases=new Set(['queued','finding','checking','mapping','branding','indexing','publishing','review',
  'empty','paused','excluded','ready','pending'])
const state=value=>phases.has(value)?value:'pending'
const proofFor=job=>{
  if(job.state!=='ready')return null
  try{
    const proof=JSON.parse(job.map_proof)
    return validProof(proof)?proof:null
  }catch{return null}
}
const version=v=>typeof v==='string'&&/^[a-z0-9-]{1,96}$/.test(v)?v:null
const domain=v=>typeof v==='string'&&v.length<=253&&/^([a-z0-9-]+\.)+[a-z]{2,}$/.test(v)?v:null

export function studioView(source){
  const brands=fields(source.brands,['kits','icons','kitReservations','iconReservations','pendingKits'])
  const states=Object.fromEntries(Object.keys(source.states).filter(k=>phases.has(k)).map(k=>[k,count(source.states[k])]))
  return {brands,states}
}

export function inspectableJobs(snapshot){
  return snapshot?.jobs?.map(proofFor).filter(Boolean)??[]
}

// A local contract check, an official ID read at a point in time and a
// confirmed official delivery are three separate facts. A point-in-time
// check alone can never acknowledge publication on the queue.
function checkedCards(proof,check){
  if(!proof||!check||check.org!==proof.org||check.version!==proof.version||
    check.count!==proof.matches)return null
  const {count,at,found,registryAt,decision}=check
  const local={count}
  // The pinned registry and a public MCP read evolve independently. Attach
  // each observation with its own time and expose only a bounded status.
  if(Number.isSafeInteger(registryAt)&&registryAt>0&&registryAt<=8640000000000000&&
    ['candidate','registered','stopped','retired','review'].includes(decision)){
    local.decision=decision
    local.registryAt=registryAt
  }
  if(!Number.isSafeInteger(found)||found<0||found>count||
    !Number.isSafeInteger(at)||at<1||at>8640000000000000)return local
  return {...local,at,found}
}

// An active pointer by itself does not imply the updated index is queryable.
// If an observation expires or a reader is unavailable, hide its deep link.
export function operatorView({snapshot,studio,samples,checks=new Map(),notes=new Map(),
  submissions=new Map(),identity=()=>undefined,mcpChecks=new Map()}){
  const totals=fields(snapshot.totals,['web','cli','links','catalog','pending','review','excluded','boards','ready','mcp','attempts','active'])
  const local=new Map((studio?.links??[]).map(r=>[r.ref,r]))
  const byTarget=new Map()
  const unassigned=[]
  for(const entry of snapshot.leads){
    if(entry.target){
      if(!byTarget.has(entry.target))byTarget.set(entry.target,[])
      byTarget.get(entry.target).push(entry)
    }else unassigned.push(entry)
  }
  function detail(job,entries){
    const sample=entries.map(e=>samples.get(e.ref)).find(Boolean)
    const related=entries.map(e=>submissions.get(e.ref)).filter(Boolean)
    const host=domain(sample?.host)??entries.map(e=>domain(local.get(e.ref)?.host)).find(Boolean)??
      related.map(s=>domain(s.host)).find(Boolean)??null
    const proof=job?proofFor(job):null
    const ref=proof?checks.get(proof.org):null
    const verified=!!(ref?.verified&&proof&&ref.version===proof.version&&ref.matches===proof.matches)
    const expired=!!job?.expires&&job.expires<=snapshot.at
    const phase=job?state(job.state):state(entries[0].decision)
    const label=sample?.name||proof?.name||host||'Enlace recibido'
    const note=proof&&notes.get(proof.org)
    const result=verified?projectProof(proof):null
    const first=Math.min(...[job?.created,...entries.map(e=>e.received)].filter(Number.isSafeInteger))
    const last=Math.max(count(job?.updated),...entries.map(e=>count(e.last)),first)
    // Historical timing files describe a bounded retry, never the entire
    // duration between first submission and the last proof revalidation.
    const timings=note&&Array.isArray(note.stages)?note.stages.filter(s=>phases.has(s.state)&&
      Number.isSafeInteger(s.ms)&&s.ms>=0).map(s=>({state:s.state,ms:s.ms})):null
    return {id:identity(job?.target??entries[0]?.target??entries[0]?.ref),
      trials:related.flatMap(s=>s.ids),name:label,host,web:entries.reduce((n,r)=>n+count(r.web),0),
      cli:entries.reduce((n,r)=>n+count(r.cli),0),catalog:entries.some(e=>!!e.catalog),
      aliases:entries.length,started:first*1000,updated:last*1000,attempts:count(job?.attempts),
      state:expired?'paused':phase==='ready'&&!verified?'publishing':phase,
      historical:timings,recorded:phase==='ready',verified,mcp:!!job?.mcp,
      checks:checkedCards(proof,mcpChecks.get(job?.target)),
      result,revision:count(job?.revision),sample:sample?.id??null}
  }
  const visible=new Set()
  const rows=snapshot.jobs.map(job=>{
    const refs=byTarget.get(job.target)??[]
    byTarget.delete(job.target)
    const data=detail(job,refs)
    const proof=proofFor(job)
    if(data.verified)visible.add(proof.org)
    return data
  })
  for(const lead of unassigned)rows.push(detail(null,[lead]))
  for(const entries of byTarget.values())rows.push(detail(null,entries))
  rows.sort((a,b)=>b.updated-a.updated)
  return {at:count(snapshot.at)*1000,totals,companies:visible.size,
    limited:totals.boards>snapshot.jobs.length||totals.links>snapshot.leads.length,rows}
}

export function readerView(check,meta,base){
  const readers=(check?.readers??[]).map(r=>({online:r.online===true,verified:r.verified===true,
    matches:Number.isSafeInteger(r.matches)?count(r.matches):null,version:version(r.version),
    ms:Number.isFinite(r.ms)&&r.ms>=0?Math.round(r.ms):null}))
  const agree=readers.length===2&&readers.every(r=>r.online&&r.version&&r.version===readers[0].version)&&check.agree===true
  const readable=agree&&meta&&version(meta.version)===readers[0].version&&Number.isSafeInteger(meta.total)&&meta.total>=0
  return {readers,agree,base:count(base),total:readable?meta.total:null,
    delta:readable?meta.total-count(base):null,version:agree?readers[0].version:null}
}
