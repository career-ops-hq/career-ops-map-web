// Compare the two registry decisions locally. Neither a contribution nor
// permission to read or publish a board can be inferred from this result.
import {join} from 'node:path'
import {setImmediate} from 'node:timers/promises'
import {pathToFileURL} from 'node:url'
import {isAsyncFunction,isPromise} from 'node:util/types'
import address from '../public/intake.js'

const text=value=>typeof value==='string'&&value.trim().length>0
const record=value=>value!==null&&typeof value==='object'&&!Array.isArray(value)

async function registry(root,signal){
  async function load(file,name){
    const fn=(await import(pathToFileURL(join(root,file))))[name]
    if(typeof fn!=='function'||isAsyncFunction(fn))throw Error('Incompatible registry')
    return (...args)=>{
      signal?.throwIfAborted()
      const result=fn(...args)
      // Even a synchronous wrapper can return a rejected promise. Keep
      // its diagnostics out of the process's unhandled rejection report.
      if(isPromise(result)){
        result.catch(()=>{})
        throw Error('Incompatible registry')
      }
      return result
    }
  }
  const [loadAggregatorDomains,readAddress,importCandidates,identityOf]=await Promise.all([
    load('catalog/registry-seed/vendor/career-ops/seeds/employers-validate.mjs','loadAggregatorDomains'),
    load('intake/address.mjs','readAddress'),
    load('catalog/registry-seed/candidates.mjs','importCandidates'),
    load('catalog/registry-seed/identity.mjs','identityOf')
  ])
  const domains=loadAggregatorDomains()
  if(!(domains instanceof Set)||![...domains].every(text))throw Error('Invalid aggregator domains')

  return (url,claims)=>{
    // Never submit a cleaned substitute for a job link or a private URL.
    if(!url||address.boardAddress(url)!==url)return
    const page=readAddress(url,[...domains])
    if(page?.ok===false&&text(page.reason))return
    if(page?.ok!==true||!record(page.coords)||!text(page.url)||!text(page.identity))
      throw Error('Invalid registry address')
    if(page.url!==url)return
    const {candidates,rejected}=importCandidates('url\n"'+url.replaceAll('"','""')+'"\n')
    if(!Array.isArray(candidates)||!Array.isArray(rejected))throw Error('Invalid registry import')

    // A second canonical spelling disqualifies the whole group, even if
    // the catalog rejects one spelling. Never reinstate a conflicted key.
    const conflict=claims.has(page.identity)
    claims.set(page.identity,null)
    if(rejected.length||candidates.length!==1)return
    if(!record(candidates[0]))throw Error('Invalid registry candidate')
    const identity=identityOf(candidates[0])
    if(!text(identity))throw Error('Invalid registry identity')
    if(identity!==page.identity)claims.set(identity,null)
    else if(!conflict)claims.set(identity,url)
  }
}

function batch(options){
  try{
    const {registryRoot,urls,signal}=options
    if(!text(registryRoot)||!Array.isArray(urls)||urls.length>5000||signal!=null&&!(signal instanceof AbortSignal))
      throw Error()
    const total=urls.length,counts=new Map()
    for(let i=0;i<total;i++){
      const url=urls[i]
      if(typeof url!=='string'||!Object.hasOwn(urls,i))throw Error()
      counts.set(url,(counts.get(url)??0)+1)
    }
    return {registryRoot,signal,total,counts}
  }catch{throw TypeError('Invalid board proposal input')}
}

export async function boardProposals(options){
  const {registryRoot,signal,total,counts}=batch(options)
  try{
    signal?.throwIfAborted()
    const identify=await registry(registryRoot,signal)
    const claims=new Map()
    let checked=0
    for(const url of counts.keys()){
      // The registry calls are synchronous. Give a pending abort a turn
      // during large batches.
      if(signal&&++checked%64===0)await setImmediate()
      signal?.throwIfAborted()
      identify(url,claims)
    }
    signal?.throwIfAborted()
    const boards=[]
    let duplicates=0
    for(const identity of [...claims.keys()].sort()){
      const url=claims.get(identity)
      if(url===null)continue
      boards.push({identity,url})
      duplicates+=counts.get(url)-1
    }
    return {boards,duplicates,review:total-boards.length-duplicates}
  }catch{
    // Registry diagnostics and abort reasons can contain private inputs.
    if(signal?.aborted)throw new DOMException('Board proposal check cancelled','AbortError')
    throw Error('Unable to verify board proposals')
  }
}
