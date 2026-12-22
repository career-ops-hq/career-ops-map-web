// Private, offline handoff to registry maintainers. A successful round trip
// says nothing about eligibility, ownership, previous withdrawals or consent.
import {join} from 'node:path'
import {pathToFileURL} from 'node:url'
import {boardProposals} from './board-proposals.mjs'

const boardKey=/^board\n[^\s\p{Cc}]+\n[^\s\p{Cc}]*\n[^\s\p{Cc}]+$/u
function field(row,name){
  const entry=Object.getOwnPropertyDescriptor(row,name)
  if(entry&&!Object.hasOwn(entry,'value'))throw Error()
  return entry?.value
}

// Keep every distinct key, including both sides of conflicting claims.
// As in the private policy, repeated boards require review.
function unique(map,name,value){
  map.set(name,map.has(name)?null:value)
}

function snapshot(options){
  try{
    const registryRoot=field(options,'registryRoot'),boards=field(options,'boards')
    const day=field(options,'day'),signal=field(options,'signal')
    if(typeof registryRoot!=='string'||!registryRoot.trim()||!Array.isArray(boards)||
      typeof day!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(day)||
      new Date(day+'T00:00:00Z').toISOString().slice(0,10)!==day||
      signal!=null&&!(signal instanceof AbortSignal))throw Error()
    const count=field(boards,'length')
    if(count>30)throw Error()
    const byKey=new Map(),byUrl=new Map()
    for(let i=0;i<count;i++){
      const row=field(boards,i)
      if(!row||typeof row!=='object'||Array.isArray(row))throw Error()
      const key=field(row,'key'),url=field(row,'url')
      if(typeof key!=='string'||key.length>1024||!key.isWellFormed()||!boardKey.test(key)||
        typeof url!=='string')throw Error()
      unique(byKey,key,url)
      unique(byUrl,url,key)
    }
    return {registryRoot,signal,byKey,byUrl}
  }catch{throw TypeError('Invalid registry review input')}
}

// boardProposals checks individual URLs and conflicts by registry identity.
// Reimport the proposed group together. The key folds ASCII case, so also
// require the *exact* board URL reconstructed from the imported coordinates.
async function roundTrip(registryRoot,urls,signal){
  const load=path=>import(pathToFileURL(join(registryRoot,path)))
  const [{importCandidates},{inboxCareersUrl},{registryBoardKey}]=await Promise.all([
    load('catalog/registry-seed/candidates.mjs'),
    load('catalog/registry-seed/vendor/career-ops/seeds/employers-inbox.mjs'),
    load('catalog/read-list.mjs')
  ])
  signal?.throwIfAborted()
  const csv='url\n'+urls.map(url=>'"'+url.replaceAll('"','""')+'"\n').join('')
  const {candidates,rejected}=await importCandidates(csv)
  if(!Array.isArray(candidates)||!Array.isArray(rejected)||candidates.length+rejected.length!==urls.length)
    throw Error()
  const verified=new Map()
  for(const candidate of candidates){
    signal?.throwIfAborted()
    const url=await inboxCareersUrl(candidate)
    if(!url)continue
    const key=await registryBoardKey({...candidate,careers_url:url})
    if(key)unique(verified,key,url)
  }
  return verified
}

/** Accepted means ready for human review, never admitted to the registry.
 * The day is not an acquisition timestamp. These inputs cannot attest a
 * seed's origin, terms, attribution, contributor, signature or approval. */
export async function prepareRegistryReview(options){
  const {registryRoot,signal,byKey,byUrl}=snapshot(options)
  try{
    signal?.throwIfAborted()
    const keys=[...byKey.keys()].sort()
    if(!keys.length)return {files:[],accepted:[],review:[]}
    const result=await boardProposals({registryRoot,urls:[...byUrl.keys()].sort(),signal})
    signal?.throwIfAborted()
    const proposed=new Map()
    for(const {url} of result.boards){
      const key=byUrl.get(url)
      if(key&&byKey.get(key)===url)proposed.set(key,url)
    }
    const verified=proposed.size?await roundTrip(registryRoot,[...proposed.values()],signal):new Map()
    signal?.throwIfAborted()
    const accepted=[],review=[]
    for(const key of keys){
      const url=proposed.get(key)
      if(url&&verified.get(key)===url)accepted.push({key,url})
      else review.push(key)
    }
    return {files:[],accepted,review}
  }catch{
    // Neither registry diagnostics nor abort reasons may echo input.
    let cancelled=false
    try{cancelled=signal?.aborted===true}catch{ /* The signal itself may be unreadable. */ }
    if(cancelled)throw new DOMException('Registry review cancelled','AbortError')
    throw Error('Unable to prepare registry review')
  }
}
