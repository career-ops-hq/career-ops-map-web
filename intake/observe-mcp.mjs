// Read-only evidence for a single board in a shared catalog. A local
// candidate app and the Map receipt cannot establish the serving digest.
import {addAbortListener} from 'node:events'
import {isDeepStrictEqual} from 'node:util'
import {destinationReceipts} from './destination-receipts.mjs'

const limit=50,maxPages=20
const text=value=>typeof value==='string'&&value.trim().length>0
const digest=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value)
const record=value=>value!==null&&typeof value==='object'&&!Array.isArray(value)

function utc(value){
  if(typeof value!=='string'||!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|\+00:00)$/.test(value))return false
  const time=Date.parse(value)
  // Date.parse can roll an invalid calendar day into the following month.
  return Number.isFinite(time)&&new Date(time).toISOString().slice(0,19)===value.slice(0,19)
}

function pin(initial){
  if(digest(initial))return {version:initial}
  if(!record(initial))throw Error()
  // A status adapter can reuse its object, including the contracts map.
  const catalog=structuredClone(initial)
  const {built_at,contracts,digest:version}=catalog
  if(!digest(version)||!utc(built_at)||!record(contracts)||!text(contracts.index)||!text(contracts.job_card))
    throw Error()
  return {initial,catalog,version}
}

function expected({owner,reading},cards){
  const state=destinationReceipts({owner,reading})
  if(state.permission!=='approved'||state.reading!=='complete'||reading.removed.length||
     !Array.isArray(cards)||cards.length!==reading.n)throw Error()
  const sealed=structuredClone(cards),name=sealed[0]?.employer?.name
  // Never fall back to an unfiltered scan for an unsupported employer.
  if(!text(name)||name.length>100||!/[\p{L}\p{N}]/u.test(name))throw Error()
  const [,ats,region,board]=reading.key.split('\n')
  const tasks=new Map(reading.tasks.map(t=>[t.card_id,t]))
  const byId=new Map()
  for(const card of sealed){
    const task=tasks.get(card.id),source=card.source
    if(!task||byId.has(card.id)||source?.kind!=='employer_board'||source.ats!==ats||
       (source.region??'')!==region||!text(source.board)||source.board.replace(/[A-Z]/g,c=>c.toLowerCase())!==board||
       source.posting_id!==task.posting_id||card.employer?.name!==name||
       card.listing?.state!=='listed'||!text(card.listing.first_seen_at)||
       !text(card.title)||!text(card.url)||!Array.isArray(card.locations)||!Array.from(card.locations).every(text))throw Error()
    byId.set(card.id,card)
  }
  return {name,byId,sealed}
}

// Search exposes a projection. Require the same fields as confirmCards
// and reject contradictory source or listing evidence when supplied.
function matches(row,card){
  if(row.title!==card.title||row.url!==card.url||row.employer?.name!==card.employer.name||
     Object.hasOwn(row,'posted_on')&&row.posted_on!==(card.posted_on??null)||
     Object.hasOwn(row,'first_seen_at')&&row.first_seen_at!==card.listing.first_seen_at||
     !isDeepStrictEqual(row.locations,card.locations))return false
  for(const field of ['source','listing']){
    if(!Object.hasOwn(row,field))continue
    if(!row[field]||typeof row[field]!=='object'||Array.isArray(row[field]))return false
    for(const key of Object.keys(row[field])){
      if(!isDeepStrictEqual(row[field][key],card[field][key]))return false
    }
  }
  return true
}

async function search({name,byId},request){
  const seen=new Set(),cursors=new Set()
  let total,cursor
  for(let page=0;page<maxPages;page++){
    const data=await request('search_postings',{employers:[name],limit,...(cursor?{cursor}:{})})
    if(page===0)total=data.total
    if(!Number.isSafeInteger(total)||total<byId.size||total>limit*maxPages||total!==data.total)throw Error()
    for(const row of data.results){
      if(!text(row?.id)||seen.has(row.id))throw Error()
      seen.add(row.id)
      const card=byId.get(row.id)
      if(card&&!matches(row,card))throw Error()
    }
    // A namesake can legitimately occupy whole pages. Exhaust the search
    // even if all expected IDs happened to appear on the first one.
    cursor=data.next_cursor
    if(cursor==null){
      if(seen.size!==total)throw Error()
      for(const id of byId.keys())if(!seen.has(id))throw Error()
      return
    }
    if(seen.size>=total||!text(cursor)||cursors.has(cursor))throw Error()
    cursors.add(cursor)
  }
  throw Error()
}

async function details(byId,request){
  const keys=[...byId.keys()]
  for(let i=0;i<keys.length;i+=limit){
    const ids=keys.slice(i,i+limit),pending=new Set(ids)
    const data=await request('get_postings',{ids})
    if(data.next_cursor!=null||data.results.length!==pending.size||
       data.total!==undefined&&data.total!==pending.size)throw Error()
    for(const row of data.results){
      if(!pending.delete(row.id)||!isDeepStrictEqual(row,byId.get(row.id)))throw Error()
    }
  }
}

function validate(data,{version,catalog}){
  if(!Array.isArray(data?.results)||!data.results.length||data.results.length>limit||
     data.error||data.isError||data.partial||data.truncated||
     data.complete!==undefined&&data.complete!==true||
     data.has_more!==undefined&&data.has_more!==(data.next_cursor!=null))throw Error()
  for(const missing of [data.missing,data.not_found,data.missing_ids,data.not_found_ids]){
    if(missing!=null&&missing!==0&&(!Array.isArray(missing)||missing.length))throw Error()
  }
  if(catalog){
    // Both tools must identify this build, even when they also supply a digest.
    const observed=data.catalog
    if(!record(observed)||observed.built_at!==catalog.built_at||
       !isDeepStrictEqual(observed.contracts,catalog.contracts)||
       Object.hasOwn(observed,'digest')&&observed.digest!==version)throw Error()
  }else if(Object.hasOwn(data,'catalog')&&data.catalog?.digest!==version)throw Error()
  if(['digest','catalog_digest','version'].some(key=>Object.hasOwn(data,key)&&data[key]!==version))throw Error()
}

// A rehearsal checks data parity against a mixed catalog. Keep it separate
// from observeMcp, which also verifies permission, provenance and the official
// publication. A successful rehearsal returns a count, never a receipt.
export async function checkRehearsalBoard({catalog,cards,call,signal}){
  const status=pin(catalog)
  if(!Array.isArray(cards)||!cards.length||cards.length>500)throw Error('Missing reviewed board')
  const sealed=structuredClone(cards),name=sealed[0]?.employer?.name
  const byId=new Map()
  if(!text(name)||name.length>100||!/[\p{L}\p{N}]/u.test(name))throw Error('Invalid employer')
  for(const card of sealed){
    if(!/^jc_[a-f0-9]{24}$/.test(card?.id)||byId.has(card.id)||card.employer?.name!==name||
       card.listing?.state!=='listed'||!text(card.title)||!text(card.url)||!Array.isArray(card.locations))
      throw Error('Invalid reviewed card')
    byId.set(card.id,card)
  }
  async function request(tool,args){
    signal?.throwIfAborted()
    const data=await call(tool,args,signal)
    signal?.throwIfAborted()
    validate(data,status)
    return data
  }
  await search({name,byId},request)
  await details(byId,request)
  if(!isDeepStrictEqual(cards,sealed)||status.catalog&&!isDeepStrictEqual(status.catalog,catalog))
    throw Error('Rehearsal inputs changed')
  return byId.size
}

/**
 * The caller authenticates both adapters against the same official MCP
 * and supplies this board's cards from the verified observeDelivery batch.
 * readVersion returns either a digest or the full /status catalog object
 * on both calls. Only the latter can bind digestless tool catalogs.
 * The handoff owns canonical public-card revisions. This never retrieves
 * private text. Merge the returned field as { ...observations, mcp }.
 */
export async function observeMcp(options){
  let listener
  try{
    const {observations,cards,readVersion,call,signal}=options
    signal?.throwIfAborted()
    if(typeof readVersion!=='function'||typeof call!=='function')throw Error()
    const board=expected(observations,cards)
    const {owner,reading}=structuredClone({owner:observations.owner,reading:observations.reading})
    let status
    function check(){
      signal?.throwIfAborted()
      if(status?.catalog&&!isDeepStrictEqual(status.initial,status.catalog)||
         !isDeepStrictEqual(owner,observations.owner)||!isDeepStrictEqual(reading,observations.reading)||
         !isDeepStrictEqual(board.sealed,cards))throw Error()
    }
    // Stop waiting even if the transport ignores cancellation. The adapter
    // still receives the signal so it can release its own resources.
    const cancelled=signal&&new Promise(resolve=>{
      listener=addAbortListener(signal,()=>resolve(null))
    })
    async function read(adapter,...args){
      check()
      const result=adapter(...args,signal)
      const value=await (cancelled?Promise.race([cancelled,result]):result)
      check()
      return value
    }
    status=pin(await read(readVersion))
    async function request(tool,args){
      const data=await read(call,tool,args)
      validate(data,status)
      return data
    }
    await search(board,request)
    await details(board.byId,request)
    const {catalog,version}=status
    if(!isDeepStrictEqual(await read(readVersion),catalog??version))throw Error()
    check()
    const {key,identity,batch,tasks}=reading
    return {version,receipt:{destination:'mcp',key,identity,batch,version,scope:'published',
      complete:true,verified:tasks,absent:[]}}
  }catch{
    return {receipt:null}
  }finally{listener?.[Symbol.dispose]()}
}
