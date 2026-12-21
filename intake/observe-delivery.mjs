// Private, read-only adapter for initial deliveries. Only the caller has
// both serving replicas' evidence. The outbox exercises an isolated MCP.
import {maxPublishedBoards} from './publication-capacity.mjs'
import {readFile} from 'node:fs/promises'
import {join} from 'node:path'
import {pathToFileURL} from 'node:url'
import {isDeepStrictEqual} from 'node:util'
import {sha} from '../catalog-source.mjs'
import {publishedParents} from '../map-edition.mjs'
import {validProof} from './bridge/worker.mjs'
import {activeDelivery} from './consolidate.mjs'
import {recheckPolicy} from './consumer.mjs'
import {mapProjection} from './map-projection.mjs'
import {resolveReceiptCompany} from './receipt-company.mjs'
import {admissionIdentity} from './store.mjs'

// An append can hide a previous replacement. Only a complete chain of
// single-board additions justifies empty withdrawal evidence.
export function requireAdditions(joined,directory,signal){
  const {sources,replaces}=joined.manifest.intake
  if(replaces!==undefined)throw Error()
  let count=sources.length
  for(const parent of publishedParents(joined,join(directory,'editions'))){
    signal?.throwIfAborted()
    const prior=parent.manifest.intake
    count--
    if(prior.replaces!==undefined||!isDeepStrictEqual(prior.sources,sources.slice(0,count)))throw Error()
  }
  if(count!==1)throw Error()
}

// activeDelivery already compared every task with the canonical cards.
// Bind one common read to the same immutable batch before taking subsets.
async function taskGroups(directory,registryRoot,batch,signal){
  const root=join(directory,'outbox',batch)
  const [{canonicalJson},manifest,bytes]=await Promise.all([
    import(pathToFileURL(join(registryRoot,'contracts/03-index/rules.mjs'))),
    readFile(join(root,'manifest.json'),{signal}),
    readFile(join(root,'text-tasks.json'),{signal})
  ])
  signal?.throwIfAborted()
  const {id,hashes}=JSON.parse(manifest)
  if(id!==batch||sha(canonicalJson(hashes))!==batch||sha(bytes)!==hashes['text-tasks.json'])throw Error()
  return Map.groupBy(JSON.parse(bytes),task=>task.source)
}

function tasksFor(groups,row){
  const tasks=groups.get(row.key)??[]
  if(tasks.length!==row.cards.length)throw Error()
  return tasks
}

export async function boardTasks(directory,registryRoot,batch,row,signal){
  return tasksFor(await taskGroups(directory,registryRoot,batch,signal),row)
}

// The board identity and canonical task revisions survive a Map edition
// change. The served version can advance without acknowledging the MCP.
export function observationsFor({source,batch,tasks,version,decision,served}){
  const {key,n}=source,identity=admissionIdentity(source)
  const scope=decision==='approved'&&served?'published':'local'
  return {
    owner:{key,identity,decision:decision==='approved'||decision==='rejected'?decision:'review'},
    reading:{key,identity,n,batch,complete:true,tasks,removed:[]},
    map:{version:served?.version??null,receipt:{destination:'map',key,identity,batch,version,scope,complete:true,
      verified:tasks.map(task=>({...task})),absent:[]}},
    mcp:{receipt:null}
  }
}

function pinEntries(entries){
  if(!Array.isArray(entries)||!entries.length||entries.length>maxPublishedBoards)throw Error()
  const boards=new Set()
  for(const {board,proof} of entries){
    if(typeof board!=='string'||!board||boards.has(board)||proof!=null&&!validProof(proof))throw Error()
    boards.add(board)
  }
  return structuredClone(entries)
}

function selectBoards(entries,readings,part){
  const rows=new Map(readings.map(row=>[row.url,row]))
  const sources=part.manifest.intake.sources
  const byKey=new Map(sources.map(source=>[source.key,source]))
  if(rows.size!==readings.length||byKey.size!==sources.length)throw Error()
  return entries.map(({board,decision,proof})=>{
    const row=rows.get(board),source=byKey.get(row?.key)
    if(!row||source?.url!==board||source.n!==row.cards.length||!source.n)throw Error()
    return {row,source,decision,served:proof}
  })
}

async function observe(options,single){
  const signal=options?.signal
  try{
    signal?.throwIfAborted()
    const {directory,registryRoot,primary,entries,eligibility}=options
    if(!eligibility)throw Error()
    const pinned=pinEntries(entries)
    const {current,part,joined,readings,receipt}=await activeDelivery({directory,registryRoot,primary,signal})
    signal?.throwIfAborted()
    if(!part)throw Error()
    requireAdditions(joined,directory,signal)
    const selected=selectBoards(pinned,readings,part)
    // The existing single-board API checks just its own policy. A renewal
    // must recheck the full sealed delivery, including unrequested boards.
    await recheckPolicy(registryRoot,single?[selected[0].row]:readings,part,eligibility,signal)
    signal?.throwIfAborted()
    const {batch}=receipt
    const groups=await taskGroups(directory,registryRoot,batch,signal)
    let version
    const results=selected.map(({row,source,decision,served})=>{
      signal?.throwIfAborted()
      const tasks=tasksFor(groups,row),cards=row.cards
      const {url:board,n,domain}=source
      if(mapProjection({catalog:part.catalog,cards,signal}).same!==n||
         mapProjection({catalog:primary.catalog,cards,signal}).missing!==n)throw Error()
      const company=resolveReceiptCompany({edition:joined,board,domain,refs:cards.map(c=>c.id)})
      if(!company||company.name!==source.name||company.matches!==n||!company.version)throw Error()
      version??=company.version
      if(company.version!==version||served&&!isDeepStrictEqual(served,
        {...company,profile:{...served.profile,...company.profile}}))throw Error()
      return observationsFor({source,batch,tasks,version,decision,served})
    })
    signal?.throwIfAborted()
    const pointer=await readFile(join(directory,'trial.json'),{signal})
    signal?.throwIfAborted()
    if(!isDeepStrictEqual(current,JSON.parse(pointer)))throw Error()
    eligibility.assertCurrent()
    signal?.throwIfAborted()
    // Keep the entire request pinned, including presentation-only changes.
    if(!isDeepStrictEqual(options.entries,pinned))throw Error()
    return results
  }catch{
    const error=signal?.aborted?new DOMException('Delivery observation cancelled','AbortError'):
      Error('Unable to verify delivery')
    error.stack=error.toString()
    throw error
  }
}

/**
 * Observe up to maxPublishedBoards distinct canonical board URLs in request order. Each entry
 * supplies {board,decision,proof}. The caller verifies the proof, including
 * the company index and optional artwork, on both replicas. Omit the proof
 * for a local check. A failure discards all observations.
 */
export async function observeDeliveries(options={}){
  return observe(options,false)
}

export async function observeDelivery({board,decision,proof,...options}={}){
  const [result]=await observe({...options,entries:[{board,decision,proof}]},true)
  return result
}
