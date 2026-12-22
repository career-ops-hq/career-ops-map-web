import {validProof} from '../bridge/worker.mjs'

const versionPath='/map-version.json'
const asset=(path,kind)=>typeof path==='string'&&
  new RegExp('^/map-assets/[a-f0-9]{24}-'+kind+'\\.json$').test(path)
const unknown=()=>({online:false,version:null,matches:null,verified:false,ms:null})

// A malformed receipt still permits a health check, never a search. Pin
// the public fields before either asynchronous reader can change them.
function target(proof){
  try{
    const copy=structuredClone(proof)
    if(validProof(copy))return copy
  }catch{}
  return null
}

// The injected transports own their origins. Bound the decoded body too,
// since a compressed transfer can be smaller than the JSON it carries.
async function request(read,path,limit,signal){
  signal?.throwIfAborted()
  let body
  const cancel=()=>{body?.cancel().catch(()=>{})}
  async function load(){
    const response=await read(path,{method:'GET',cache:'no-store',credentials:'omit',
      referrerPolicy:'no-referrer',redirect:'error',signal})
    body=response.body?.getReader()
    try{
      signal?.throwIfAborted()
      const type=response.headers.get('content-type')?.split(';')[0].trim().toLowerCase()
      const size=response.headers.get('content-length')
      if(response.redirected||response.status!==200||!body||type!=='application/json'||
         size!==null&&(!/^\d+$/.test(size)||Number(size)>limit))throw Error()
      const chunks=[]
      let length=0
      while(true){
        const {done,value}=await body.read()
        signal?.throwIfAborted()
        if(done)break
        length+=value.byteLength
        if(length>limit)throw Error()
        if(value.byteLength)chunks.push(value)
      }
      if(size!==null&&!response.headers.has('content-encoding')&&length!==Number(size))return null
      return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks,length)))
    }catch{cancel();return null}
    finally{body?.releaseLock()}
  }
  // An injected reader may ignore its signal while opening the response.
  if(!signal)return load()
  const stopped=Promise.withResolvers()
  const abort=()=>{stopped.resolve(null);cancel()}
  signal.addEventListener('abort',abort,{once:true})
  try{return await Promise.race([load(),stopped.promise])}
  finally{signal.removeEventListener('abort',abort)}
}

// A worldwide org search counts postings once, including multi-market
// jobs. A reviewed employer can have aliases, so use its stable org on
// every card. Only compare numeric posting IDs within the same edition.
function visible(data,proof){
  if(data.matches!==proof.matches||data.total!==undefined&&data.total!==data.matches||
     data.countryCount!==undefined&&data.countryCount!==data.matches||
     data.offset!==undefined&&data.offset!==0||
     !Array.isArray(data.countries)||data.countries.length!==proof.countries||
     !Array.isArray(data.cards)||!data.cards.length||data.cards.length>data.matches)return null
  const cards=new Map(),markets=new Map()
  for(const card of data.cards){
    if(!Number.isSafeInteger(card?.id)||card.id<=0||cards.has(card.id)||card.org!==proof.org||
       typeof card.company!=='string'||!card.company.trim())return null
    cards.set(card.id,card.company)
  }
  for(const country of data.countries){
    const {code,n}=country??{}
    if(typeof code!=='string'||!/^[A-Z]{2}$/.test(code)||markets.has(code)||
       n!==undefined&&(!Number.isSafeInteger(n)||n<1||n>data.matches))return null
    markets.set(code,n)
  }
  return JSON.stringify([[...cards].sort((a,b)=>a[0]-b[0]),[...markets].sort()])
}

async function observe(read,proof,signal){
  const reader=unknown(),observation={reader,pin:null,page:null}
  const start=performance.now()
  try{
    const v=await request(read,versionPath,4096,signal)
    if(typeof v?.version!=='string'||!/^[a-z0-9-]{1,96}$/.test(v.version))return observation
    reader.online=true
    reader.version=v.version
    if(!asset(v.companies,'companies')||v.entities!==undefined&&!asset(v.entities,'entity-index')||
       v.community!=null&&!asset(v.community,'community'))return observation
    observation.pin=JSON.stringify([v.version,v.companies,v.entities,v.community])
    if(!proof||proof.version!==v.version||proof.profile.index!==v.companies)return observation

    const data=await request(read,'/api/map?org='+proof.org,256*1024,signal)
    if(signal?.aborted||data?.meta?.version!==v.version||
       !Number.isSafeInteger(data.matches)||data.matches<0)return observation
    reader.matches=data.matches
    observation.page=visible(data,proof)
    reader.verified=observation.page!==null
  }catch{
    // Keep an observed version if the search fails. Never return reader
    // diagnostics, URLs or the caller's cancellation reason.
  }finally{reader.ms=Math.round(performance.now()-start)}
  return observation
}

// A live observation only. The publication flow still needs replicaProof
// to check the actual directories, profile HTML and final version.
export async function checkReaders(options){
  const {readers,proof,signal}=options??{}
  const pair=Array.isArray(readers)&&readers.length===2?[readers[0],readers[1]]:null
  if(signal?.aborted||!pair||pair[0]===pair[1]||pair.some(read=>typeof read!=='function'))
    return {agree:false,verified:false,readers:[unknown(),unknown()]}
  const expected=target(proof)
  const [a,b]=await Promise.all(pair.map(read=>observe(read,expected,signal)))
  const agree=a.pin!==null&&a.pin===b.pin
  const verified=agree&&!signal?.aborted&&a.reader.verified&&b.reader.verified&&a.page===b.page
  return {agree,verified,readers:[a.reader,b.reader]}
}
