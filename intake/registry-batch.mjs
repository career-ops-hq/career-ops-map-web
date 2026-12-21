// Private, in-memory preparation for a human review. Only the coordinator
// can attest to the source, ownership and content of a company reference.
import {setImmediate} from 'node:timers/promises'
import {isProxy} from 'node:util/types'
import address from '../public/intake.js'
import {boardProposals} from './board-proposals.mjs'
import {prepareRegistryReview} from './registry-review.mjs'

const groupSize=30
const inboxSource='buzón web o CLI de career-ops'
const excludedSystem=/^board\n(?:icims|rippling)\n/i
const check=ok=>{if(!ok)throw Error()}
const controls=/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u
const privateHost=/(^|\.)(home\.arpa|private|internal|intranet|localhost)(\.|$)/
const privatePart=/^(?:private|internal|intranet|admin|account|users?|profiles?|login|sign-?in|password|token|reset|invite|auth|oauth2?|unsubscribe|tmp|var|etc|home)(?:\.|$)/i

function companyName(value){
  // Only an explicit empty cell defers the name to the registry.
  if(value==='')return
  check(typeof value==='string'&&value.isWellFormed()&&value.trim()&&!controls.test(value))
  // Check compatibility forms and invisible prefixes without rewriting TSV.
  const visible=value.normalize('NFKC').replaceAll(/\p{Default_Ignorable_Code_Point}/gu,'').trim()
  check(visible&&!/^[=+@−"/\\-]|^[a-z]:[\\/]|\S@\S/i.test(visible))
}

function publicPage(value,{board=false}={}){
  check(typeof value==='string'&&value.length<=4096)
  const site=URL.parse(value)
  // URL.search and URL.hash lose empty delimiters. Never output a repaired
  // link or use an ATS rewrite to stand in for the company's own page.
  check(site?.protocol==='https:'&&(value===site.origin||value===site.origin+site.pathname))
  check(!site.hostname.endsWith('.')&&!privateHost.test(site.hostname)&&!site.pathname.includes('//'))
  if(board)check(address.boardAddress(value)===value)
  else check(address.boardAddress(site.origin+'/'))
  for(const part of site.pathname.split('/')){
    if(!part)continue
    const text=decodeURIComponent(part).normalize('NFKC')
    check(!controls.test(text)&&!/[\\/@?#%;=]/.test(text)&&!privatePart.test(text))
    if(!board)check(/^[\p{L}\p{N}_-][\p{L}\p{M}\p{N}._~-]*$/u.test(text))
  }
}

// Keep both the caller's references and their own data properties. A new
// list, a replaced row or a getter installed during review invalidates it.
function capture(options){
  const guards=[]
  function read(source,allowed){
    check(source&&typeof source==='object'&&!isProxy(source))
    const proto=Object.getPrototypeOf(source)
    if(allowed)check(!Array.isArray(source)&&(proto===Object.prototype||proto===null))
    else check(Array.isArray(source)&&proto===Array.prototype&&source.length>=1&&source.length<=200)
    const keys=Reflect.ownKeys(source),copy=Object.create(null)
    if(!allowed)check(keys.length===source.length+1)
    for(const key of keys){
      check(!allowed||allowed.includes(key))
      const property=Object.getOwnPropertyDescriptor(source,key)
      check(Object.hasOwn(property,'value'))
      copy[key]=property.value
    }
    guards.push(()=>{
      check(Object.getPrototypeOf(source)===proto&&Reflect.ownKeys(source).length===keys.length)
      for(const key of keys){
        const property=Object.getOwnPropertyDescriptor(source,key)
        check(property&&Object.hasOwn(property,'value')&&property.value===copy[key])
      }
    })
    return copy
  }

  const input=read(options,['registryRoot','day','entries','signal'])
  const {registryRoot,day}=input
  let signal=input.signal
  if(signal!=null){
    check(!isProxy(signal)&&Object.getPrototypeOf(signal)===AbortSignal.prototype&&
      Reflect.ownKeys(signal).every(k=>Object.hasOwn(Object.getOwnPropertyDescriptor(signal,k),'value'))&&
      !Object.hasOwn(signal,'aborted')&&!Object.hasOwn(signal,'reason'))
    signal=AbortSignal.any([signal])
  }
  const entries=read(input.entries),rows=[],keys=new Set(),urls=new Set()
  for(let i=0;i<entries.length;i++){
    const row=read(entries[i],['key','url','name','origin','evidence'])
    const {key,url,name,origin,evidence}=row
    check(typeof key==='string'&&!excludedSystem.test(key)&&!keys.has(key)&&!urls.has(url))
    publicPage(url,{board:true})
    keys.add(key)
    urls.add(url)
    companyName(name)
    if(origin==='public')publicPage(evidence)
    else check(origin==='inbox'&&!Object.hasOwn(row,'evidence'))
    rows.push(row)
  }
  rows.sort((a,b)=>a.key<b.key?-1:a.key>b.key?1:0)
  function verify(){
    signal?.throwIfAborted()
    for(const guard of guards)guard()
  }
  return {registryRoot,day,signal,rows,verify}
}

/** Return both private TSVs together or neither. No admission or delivery. */
export async function prepareRegistryBatch(options){
  let batch
  try{
    batch=capture(options)
    const {registryRoot,day,signal,rows,verify}=batch
    verify()
    for(let i=0;i<rows.length;i+=groupSize){
      const boards=rows.slice(i,i+groupSize).map(({key,url})=>({key,url}))
      const {accepted,review,files}=await prepareRegistryReview({registryRoot,day,boards,signal})
      check(review.length===0&&files.length===0&&accepted.length===boards.length)
      for(const [index,{key,url}] of accepted.entries()){
        check(key===boards[index].key&&url===boards[index].url)
      }
      if(signal)await setImmediate()
      verify()
    }
    // Review returns only key/URL pairs. Two such pairs in separate groups
    // can still claim the same opaque registry identity.
    if(rows.length>groupSize){
      const result=await boardProposals({registryRoot,urls:rows.map(row=>row.url),signal})
      check(result.duplicates===0&&result.review===0&&result.boards.length===rows.length)
      if(signal)await setImmediate()
      verify()
    }
    const result={day,count:rows.length,inbox:'',public:''}
    for(const {origin,url,name,evidence} of rows){
      result[origin]+=url+'\t'+name+'\t'+(origin==='inbox'?inboxSource:evidence)+'\n'
    }
    return result
  }catch{
    const error=batch?.signal?.aborted?new DOMException('Registry batch cancelled','AbortError'):
      batch?Error('Unable to prepare registry batch'):TypeError('Invalid registry batch input')
    error.stack=error.toString()
    throw error
  }
}
