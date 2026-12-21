// Compare the active, sealed community layer with the same employer snapshot
// as the next registry round. Only the aggregate report goes to stdout.
// The optional SRV-41 request is for an in-process rehearsal. No transport,
// queue acknowledgement, board admission or change to a reader's checkpoint.
import {readFileSync} from 'node:fs'
import {addAbortSignal} from 'node:stream'
import {join} from 'node:path'
import {isDeepStrictEqual} from 'node:util'
import {edition} from '../map-edition.mjs'
import {activeDelivery} from './consolidate.mjs'
import {recheckPolicy} from './consumer.mjs'
import {mapProjection} from './map-projection.mjs'
import {openBoardPolicy} from './registry-snapshot.mjs'

// Match the registry's board envelope, even when there are no job cards
// yet. Read a bounded stream instead of exposing addresses in argv or logs.
async function incomingBoards(stream){
  let bytes=0
  const chunks=[]
  for await(const part of stream){
    bytes+=part.length
    if(bytes>65536)throw Error()
    chunks.push(part)
  }
  const input=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks)))
  if(!input||Object.keys(input).length!==1||!Object.hasOwn(input,'boards')||
     !Array.isArray(input.boards)||!input.boards.length||input.boards.length>200||
     input.boards.some(url=>typeof url!=='string'||url.length>300))throw Error()
  return input.boards
}

// This stage has no authority over the catalog's ledger, a current batch
// or a network window. A candidate still needs the operator's own checks.
export async function screenBoards({urls,eligibility,signal}){
  const {boards,review,duplicates}=await eligibility.audit(urls,signal)
  const sources={candidate:0,registered:0,retired:0,stopped:0,review}
  for(const {status} of boards){
    if(!Object.hasOwn(sources,status))throw Error('Unexpected board status')
    sources[status]++
  }
  if(boards.length+review+duplicates!==urls.length)throw Error('Ambiguous board membership')
  signal?.throwIfAborted()
  eligibility.assertCurrent()
  return {stage:'proposals',registry:eligibility.snapshot,received:urls.length,sources,duplicates,
    requiresReview:sources.candidate+duplicates!==urls.length}
}

export async function inspectIntake({directory,registryRoot,primary,eligibility,signal}){
  const {current,readings,part}=await activeDelivery({directory,registryRoot,primary,signal})
  const cards=readings.flatMap(r=>r.cards)
  if(part){
    const comparison=mapProjection({catalog:part.catalog,cards,signal})
    if(comparison.same!==cards.length)throw Error('Map projection differs from its verified delivery')
    const original=mapProjection({catalog:primary.catalog,cards,signal})
    if(original.missing!==cards.length)throw Error('Reconcile postings already in the base catalog')
  }
  const {boards,review,duplicates}=await eligibility.audit(readings.map(r=>r.url),signal)
  const decisions=new Map(boards.map(b=>[b.url,b.status]))
  if(duplicates||decisions.size!==boards.length||boards.length+review!==readings.length)
    throw Error('Ambiguous board membership')
  const candidates=[]
  const sources={candidate:0,registered:0,retired:0,stopped:0,review:0}
  const postings={...sources}
  for(const entry of readings){
    const status=decisions.get(entry.url)??'review'
    if(!Object.hasOwn(sources,status))throw Error('Unexpected board status')
    sources[status]++
    postings[status]+=entry.cards.length
    if(status==='candidate')candidates.push(entry)
  }
  // An old batch may contain both retired sources and useful proposals.
  // Never send the former, or alter the original delivery to remove them.
  if(candidates.length)await recheckPolicy(registryRoot,candidates,part,eligibility,signal)
  const request=candidates.length?{boards:candidates.map(r=>r.url).sort()}:null
  signal?.throwIfAborted()
  eligibility.assertCurrent()
  if(!isDeepStrictEqual(JSON.parse(readFileSync(join(directory,'trial.json'))),current))
    throw Error('Active edition changed')
  return {request,report:{edition:current.id,base:primary.id,registry:eligibility.snapshot,
    sources,postings,requiresReview:sources.candidate!==readings.length}}
}

if(import.meta.main){
  const env=process.env
  try{
    const proposals=process.argv.length===3&&process.argv[2]==='--boards'
    if(!proposals&&process.argv.length!==2||env.VERCEL||env.AWS_LAMBDA_FUNCTION_NAME||env.MAP_PUBLIC_CONTAINER||
       env.MAP_SITE_ORIGIN||env.MAP_API_ORIGIN||env.MAP_BUNDLE_FILE||
       !proposals&&(!env.MAP_INTAKE_DIR||!env.MAP_EDITION))throw Error()
    const signal=AbortSignal.timeout(120000)
    const urls=proposals?await incomingBoards(addAbortSignal(signal,process.stdin)):null
    const eligibility=await openBoardPolicy(env,{signal})
    const report=proposals?await screenBoards({urls,eligibility,signal}):
      (await inspectIntake({directory:env.MAP_INTAKE_DIR,registryRoot:env.MAP_REGISTRY_ROOT,
        primary:edition(env.MAP_EDITION),eligibility,signal})).report
    console.log(JSON.stringify(report))
    if(report.requiresReview)process.exitCode=2
  }catch{
    console.error('Unable to verify private intake and pinned registry')
    process.exitCode=1
  }
}
