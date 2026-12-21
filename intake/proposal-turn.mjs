import address from '../public/intake.js'
import {planDiscoveryTurn} from './discovery-turn.mjs'

const boardKey=/^board\n([^\s\p{Cc}]+)\n[^\s\p{Cc}]*\n[^\s\p{Cc}]+$/u
const decisions=new Set(['eligible','review','excluded'])

function field(record,name,optional=false){
  const entry=Object.getOwnPropertyDescriptor(record,name)
  if(!entry&&optional)return undefined
  if(!entry||!Object.hasOwn(entry,'value'))throw Error()
  return entry.value
}

function providerOf(key){
  if(typeof key!=='string'||key.length>1024||!key.isWellFormed())throw Error()
  const parts=boardKey.exec(key)
  if(!parts)throw Error()
  return parts[1].toLowerCase()
}

// Compare stop keys like the provider budget. Never rewrite a board URL.
function originOf(url){
  return url.origin.replace(/\.$/,'')
}

function stopOrigin(value){
  if(typeof value!=='string'||!/^https:\/\/[^/?#@\\\s\p{Cc}]+\/?$/iu.test(value))throw Error()
  const url=new URL(value)
  if(!url.hostname||url.hostname==='.'||url.hostname.endsWith('..'))throw Error()
  return originOf(url)
}

function canonicalBoard(value,target){
  // Compare the entire input, including empty query/fragment delimiters,
  // empty userinfo and an explicit :443 that URL.port would discard.
  return target&&target.protocol==='https:'&&
    (value===target.origin||value===target.origin+target.pathname)&&
    !/(^|\.)home\.arpa$/.test(target.hostname)&&address.boardAddress(value)===value
}

function readStops(options){
  if(!options||typeof options!=='object'||Array.isArray(options))throw Error()
  const keys=new Set(),providers=new Set(),origins=new Set()
  function read(name,add){
    const values=field(options,name,true)
    if(values===undefined)return
    if(!Array.isArray(values))throw Error()
    const count=field(values,'length')
    for(let i=0;i<count;i++)add(field(values,i))
  }
  function blockKey(key){
    providerOf(key)
    keys.add(key)
  }
  read('attempted',blockKey)
  read('present',blockKey)
  read('stoppedProviders',name=>{
    if(typeof name!=='string'||!name||!name.isWellFormed()||/[\s\p{Cc}]/u.test(name))throw Error()
    providers.add(name.toLowerCase())
  })
  read('stoppedOrigins',value=>origins.add(stopOrigin(value)))
  return {keys,providers,origins,limit:field(options,'limit',true),
    maxPerProvider:field(options,'maxPerProvider',true)}
}

function snapshot(rows,stops){
  if(!Array.isArray(rows))throw Error()
  const count=field(rows,'length')
  if(count>5000)throw Error()
  const input=[],byId=new Map(),byKey=new Map(),byUrl=new Map(),ambiguous=new Set()
  for(let i=0;i<count;i++){
    const row=field(rows,i)
    if(!row||typeof row!=='object'||Array.isArray(row))throw Error()
    const id=field(row,'id'),key=field(row,'key'),decision=field(row,'decision')
    const url=field(row,'url',true)
    if(!decisions.has(decision)||(url!=null&&typeof url!=='string'))throw Error()

    // These are the only two fields the next stage may change or omit.
    // Pass every replay on for key, original channel and UTC instant checks.
    const previous=byId.get(id)
    if(previous&&(previous.decision!==decision||previous.url!==url))throw Error()
    const receipt={key,id,decision,channel:field(row,'channel'),receivedAt:field(row,'receivedAt')}
    byId.set(id,{decision,url,channel:receipt.channel})
    input.push(receipt)
    if(key===null)continue

    const provider=providerOf(key)
    const target=url?URL.parse(url):null
    if(stops.providers.has(provider)||(target&&stops.origins.has(originOf(target))))stops.keys.add(key)
    if(decision!=='eligible')continue

    // This local check cannot verify DNS, registry identity, permission
    // or the collector's eventual endpoints.
    if(!canonicalBoard(url,target))throw Error()

    // Inspect even stopped and over-budget claims. A conflicting key must
    // not become usable just because its other spelling was filtered out.
    if(byKey.has(key)&&byKey.get(key)!==url)ambiguous.add(key)
    if(byUrl.has(url)&&byUrl.get(url)!==key){
      ambiguous.add(key)
      ambiguous.add(byUrl.get(url))
    }
    byKey.set(key,url)
    byUrl.set(url,key)
  }
  for(const row of input){
    if(stops.keys.has(row.key))row.decision='excluded'
    else if(row.decision==='eligible'&&ambiguous.has(row.key))row.decision='review'
  }
  return {input,byId}
}

/**
 * Plan one private collection from at most 5,000 original receipts.
 * Supply prior attempts and the existing catalog on every turn. Stops
 * exclude whole keys. Conflicting eligible key/URL pairs stay in review
 * unless vetoed. Invalid addresses or conflicting replays fail the plan.
 * Only scheduled keys receive source metadata, in wave order. An empty
 * plan has no collection to dispatch. The reader still checks each hop.
 * The optional maxPerProvider (1-30) counts boards across all regions
 * of an ATS for this turn. Excess boards and all their ids remain deferred.
 *
 * @param {ReadonlyArray<{id:string,key:string|null,receivedAt:string,
 *   channel:'web'|'cli'|'community'|'scanner'|'discovery'|'control',
 *   decision:'eligible'|'review'|'excluded',url?:string|null}>} rows
 * @param {{limit?:number,maxPerProvider?:number,attempted?:readonly string[],present?:readonly string[],
 *   stoppedProviders?:readonly string[],stoppedOrigins?:readonly string[]}} [options]
 * @returns {{waves:Array<Array<{key:string,ids:string[]}>>,
 *   sources:Array<{key:string,url:string,channels:string[]}>,
 *   deferred:Array<{key:string,ids:string[]}>,review:string[],excluded:string[]}}
 */
export function planProposalTurn(rows,options={}){
  try{
    const stops=readStops(options)
    const {input,byId}=snapshot(rows,stops)
    const {limit,maxPerProvider}=stops
    const {waves,deferred,review,excluded}=planDiscoveryTurn(input,{limit,maxParallel:2,maxPerProvider})
    const sources=waves.flat().map(({key,ids})=>{
      const channels=new Set(ids.map(id=>byId.get(id).channel))
      return {key,url:byId.get(ids[0]).url,channels:[...channels].sort()}
    })
    return {waves,sources,deferred,review,excluded}
  }catch{
    throw TypeError('Invalid proposal turn')
  }
}
