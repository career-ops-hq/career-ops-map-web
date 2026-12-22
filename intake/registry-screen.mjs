// Private Studio preflight. Only the pinned policy may propose an address.
// No reader, delivery decision, employer name or persistent state is needed.
import {join} from 'node:path'
import {setImmediate} from 'node:timers/promises'
import {pathToFileURL} from 'node:url'
import {isProxy} from 'node:util/types'
import {registryKeyCoordinates} from './registry-delivery.mjs'

const groupSize=30
const statuses=new Set(['candidate','registered','retired','stopped','review'])
const check=ok=>{if(!ok)throw Error()}

function field(object,key){
  const property=Object.getOwnPropertyDescriptor(object,key)
  check(property&&Object.hasOwn(property,'value'))
  return property.value
}

// A hole or a custom iterator must not hide a decision from the totals.
function list(input,limit){
  check(Array.isArray(input)&&!isProxy(input)&&input.length<=limit&&Reflect.ownKeys(input).length===input.length+1)
  const values=[]
  for(let i=0;i<input.length;i++)values.push(field(input,i))
  return values
}

// Snapshot the whole arrival order before yielding to the policy. No caller
// or adapter can replace a URL between the decision and the two imports.
function capture(options){
  check(options&&typeof options==='object'&&!isProxy(options)&&!Array.isArray(options))
  check(Reflect.ownKeys(options).every(k=>['urls','registryRoot','policy','day','signal'].includes(k)))
  const urls=list(field(options,'urls'),5000),registryRoot=field(options,'registryRoot')
  const policy=field(options,'policy'),day=field(options,'day')
  let signal=Object.hasOwn(options,'signal')?field(options,'signal'):undefined
  check(typeof registryRoot==='string'&&registryRoot.trim()&&
    typeof day==='string'&&/^\d{4}-\d\d-\d\d$/.test(day)&&new Date(day+'T00:00:00Z').toISOString().slice(0,10)===day)
  if(signal!=null){
    check(!isProxy(signal)&&signal instanceof AbortSignal&&!Object.hasOwn(signal,'aborted')&&
      !Object.hasOwn(signal,'throwIfAborted'))
    signal=AbortSignal.any([signal])
  }
  check(urls.every(url=>typeof url==='string')&&new Set(urls).size===urls.length)
  check(policy&&!isProxy(policy))
  const audit=field(policy,'audit'),current=field(policy,'assertCurrent'),snapshot=field(policy,'snapshot')
  check(typeof audit==='function'&&typeof current==='function')
  const names=list(field(snapshot,'systems'),64),systems=new Set(names)
  check(systems.size>0&&systems.size===names.length&&names.every(name=>typeof name==='string'&&name.trim()))
  const version=JSON.stringify(snapshot)
  async function verify(){
    signal?.throwIfAborted()
    check(await current.call(policy)!==false)
    check(field(options,'policy')===policy&&policy.audit===audit&&policy.assertCurrent===current&&
      JSON.stringify(policy.snapshot)===version)
    signal?.throwIfAborted()
  }
  return {urls:Object.freeze(urls),registryRoot,policy,systems,signal,verify}
}

// A policy review can be explicit or implicit (no board survived). Never
// retry a missing row alone: a different spelling may have vetoed it.
function decisions(urls,{boards,duplicates,review}){
  check(duplicates===0&&Number.isSafeInteger(review)&&review>=0)
  const summary={received:urls.length,accepted:0,registered:0,retired:0,stopped:0,review}
  const unseen=new Set(urls),proposed=new Set(),identities=new Set()
  for(const {url,identity,status} of list(boards,urls.length)){
    check(unseen.delete(url)&&statuses.has(status))
    check(typeof identity==='string'&&identity.trim()&&!identities.has(identity))
    identities.add(identity)
    if(status==='candidate')proposed.add(url)
    else summary[status]++
  }
  check(unseen.size===review)
  return {summary,candidates:urls.filter(url=>proposed.has(url))}
}

async function adapter(root){
  const load=path=>import(pathToFileURL(join(root,path)))
  const [{importCandidates},{inboxCareersUrl},{registryBoardKey}]=await Promise.all([
    load('catalog/registry-seed/candidates.mjs'),
    load('catalog/registry-seed/vendor/career-ops/seeds/employers-inbox.mjs'),
    load('catalog/read-list.mjs')
  ])
  check([importCandidates,inboxCareersUrl,registryBoardKey].every(fn=>typeof fn==='function'))
  return {importCandidates,inboxCareersUrl,registryBoardKey}
}

function claim(map,id,value){
  map.set(id,map.has(id)?null:value)
}

// Keep the full registry key, including any default region it supplies.
// Only compare coordinates explicitly provided by the importer.
function matches(key,candidate,systems){
  const coords=registryKeyCoordinates(key)
  if(!coords||!systems.has(coords.ats))return false
  const {ats,region}=candidate
  return (ats==null||ats===coords.ats)&&(region==null||region===coords.region)
}

// A grouped import can reorder or reject rows. Join on the exact reconstructed
// address, never position. Keep claims across group boundaries, even when a
// respelled address would otherwise be discarded before its rival arrives.
async function roundTrip(urls,size,registry,{systems,signal}){
  const byKey=new Map(),byUrl=new Map()
  for(let i=0;i<urls.length;i+=size){
    signal?.throwIfAborted()
    const group=urls.slice(i,i+size)
    const csv='url\n'+group.map(url=>'"'+url.replaceAll('"','""')+'"\n').join('')
    const {candidates,rejected}=await registry.importCandidates(csv)
    const rows=list(candidates,group.length)
    check(rows.length+list(rejected,group.length).length===group.length)
    for(const candidate of rows){
      signal?.throwIfAborted()
      check(candidate&&typeof candidate==='object'&&!Array.isArray(candidate))
      const url=await registry.inboxCareersUrl(candidate)
      check(url==null||typeof url==='string')
      if(!url)continue
      signal?.throwIfAborted()
      const key=await registry.registryBoardKey({...candidate,careers_url:url})
      check(key==null||typeof key==='string')
      if(key)claim(byKey,key,url)
      claim(byUrl,url,group.includes(url)&&matches(key,candidate,systems)?key:null)
    }
    if(signal&&((i+size)%groupSize===0||i+size>=urls.length))await setImmediate()
  }
  signal?.throwIfAborted()
  for(const [url,key] of byUrl)if(!key||byKey.get(key)!==url)byUrl.delete(url)
  return byUrl
}

/**
 * Screen up to 5,000 unique inbox URLs under an openRegistryReviewPolicy.
 * The day is a UTC calendar day. Accepted rows retain their original rank
 * for selection and still require the operator's final joint batch check.
 */
export async function screenRegistryInbox(options){
  let input
  try{
    input=capture(options)
    const {urls,policy,signal,registryRoot,verify}=input
    await verify()
    const {summary,candidates}=decisions(urls,await policy.audit(urls,signal))
    signal?.throwIfAborted()
    const entries=[]
    if(candidates.length){
      const registry=await adapter(registryRoot)
      // Establish a one-to-one mapping first. A joint rejection never
      // licenses retrying a subset to bring a disputed account back.
      const single=await roundTrip(candidates,1,registry,input)
      const joint=await roundTrip([...single.keys()],groupSize,registry,input)
      for(const [rank,url] of urls.entries()){
        const key=single.get(url)
        if(key&&joint.get(url)===key)entries.push({key,url,rank,origin:'inbox',name:''})
      }
    }
    summary.accepted=entries.length
    summary.review+=candidates.length-entries.length
    await verify()
    return {entries,summary}
  }catch{
    // Do not forward adapter diagnostics, checkout paths or abort reasons.
    let cancelled=false
    try{cancelled=input?.signal?.aborted===true}catch{ /* The adapter also received this signal. */ }
    const error=cancelled?new DOMException('Registry screening cancelled','AbortError'):
      input?Error('Unable to screen registry inbox'):TypeError('Invalid registry screen input')
    error.stack=error.toString()
    throw error
  }
}
