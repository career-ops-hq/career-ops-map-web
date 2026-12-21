import {isDeepStrictEqual} from 'node:util'
import {confirmedCatalog} from '../mcp-status.mjs'
import {observeMcp} from '../observe-mcp.mjs'

// Each observer checks its own source and publication tasks before reaching
// the first read, and all its pages and details before reaching the last.
function together(count,read){
  const gate=Promise.withResolvers()
  return ()=>{
    if(--count===0)gate.resolve(read())
    return gate.promise
  }
}

// Pack the short final requests together, keeping each board's reply inside
// one real MCP response. Every observer still checks its own full cards and
// the original envelope (including errors, pagination and catalog metadata).
function detailBatches(expected,request){
  // An observer asks for another detail page or the closing status only
  // after validating the last reply. Wait for every recipient of that reply
  // before spending quota on the next batch.
  let previous=Promise.resolve()
  async function fetchGroup(ids,remaining=1){
    const turn=previous,accepted=Promise.withResolvers()
    previous=accepted.promise
    await turn
    const data=await request('get_postings',{ids})
    return {data,accept(){if(--remaining===0)accepted.resolve()}}
  }
  const batches=[],lookup=new Map()
  for(const board of expected.toSorted((a,b)=>b.cards.length%50-a.cards.length%50)){
    const n=board.cards.length%50
    if(!n)continue
    let batch=batches.find(b=>b.size+n<=50)
    if(!batch){
      batch={size:0,boards:[],ids:[]}
      batches.push(batch)
    }
    batch.size+=n
    batch.boards.push(board)
  }
  for(const batch of batches){
    if(batch.boards.length===1)continue
    const read=together(batch.boards.length,async()=>{
      const reply=await fetchGroup(batch.ids,batch.boards.length)
      const {data}=reply
      if(!Array.isArray(data.results)||data.results.length!==batch.size||
         data.total!==undefined&&data.total!==batch.size)throw Error()
      return reply
    })
    for(const board of batch.boards)lookup.set(board,async ids=>{
      batch.ids.push(...ids)
      const {data,accept}=await read()
      return {accept,data:{...data,total:ids.length,results:data.results.filter(row=>ids.includes(row.id))}}
    })
  }
  return (board,ids)=>{
    const batch=lookup.get(board)
    return batch&&ids.length<50?batch(ids):fetchGroup(ids)
  }
}

/**
 * One caller-selected MCP per invocation. If supplied, base pins the catalog
 * digest. expected contains {owner,reading,cards} for each sealed
 * addition, using the observeMcp contract. call(name,args,signal) supplies
 * the raw /status JSON for 'status' and structuredContent for both tools.
 * Serve checks never authorize publication or export a destination receipt.
 */
export async function verifyServedJobs({base,expected,call,signal}={}){
  const stop=new AbortController()
  try{
    const active=signal?AbortSignal.any([signal,stop.signal]):stop.signal
    active.throwIfAborted()
    if(typeof call!=='function'||!Array.isArray(expected)||!expected.length||expected.length>25||
       base!=null&&(typeof base!=='string'||!/^[a-f0-9]{64}$/.test(base)))throw Error()
    const keys=new Set(),owners=new Map(),names=new Map()
    for(const [i,{reading,cards}] of expected.entries()){
      if(keys.has(reading.key)||!Array.isArray(cards)||!cards.length||cards.length>500)throw Error()
      keys.add(reading.key)
      const name=cards[0].employer.name
      names.set(name,(names.get(name)||0)+1)
      for(const card of cards){
        if(owners.has(card.id))throw Error()
        owners.set(card.id,i)
      }
    }

    // The single-board observer checks its inputs around each await. Also
    // fence replacements in the outer array and changes while queued here.
    const sealed=structuredClone(expected)
    function check(i){
      active.throwIfAborted()
      if(!isDeepStrictEqual(expected[i],sealed[i]))throw Error()
    }
    async function request(name,args){
      active.throwIfAborted()
      if(name==='get_postings')for(const i of new Set(args.ids.map(id=>owners.get(id))))check(i)
      const data=await call(name,args,active)
      active.throwIfAborted()
      return data
    }
    let pinned
    async function status(){
      if(!isDeepStrictEqual(expected,sealed))throw Error()
      const data=await request('status',{})
      const catalog=confirmedCatalog(data)
      const snapshot={catalog,generation:data.store.generation}
      if(base!=null&&catalog.digest!==base||pinned&&!isDeepStrictEqual(snapshot,pinned))throw Error()
      pinned??=structuredClone(snapshot)
      return catalog
    }
    const open=together(expected.length,status),close=together(expected.length,status)
    const details=detailBatches(expected,request),pages=new Map()
    // Search serially so a missing board stops the batch immediately. A
    // namesake replays the same pages under its own ID and source checks.
    // No detail quota is spent until every search has reached its end.
    const turns=Array.from({length:expected.length+1},()=>Promise.withResolvers())
    turns[0].resolve()
    await Promise.all(expected.map(async(board,i)=>{
      let accept
      const result=await observeMcp({observations:board,cards:board.cards,signal:active,
        readVersion(){
          if(!accept)return open()
          accept()
          return close()
        },
        async call(name,args){
          if(name==='search_postings'){
            await turns[i].promise
            check(i)
            if(names.get(args.employers[0])===1)return request(name,args)
            const key=JSON.stringify(args)
            if(!pages.has(key))pages.set(key,structuredClone(await request(name,args)))
            return pages.get(key)
          }
          if(name!=='get_postings')throw Error()
          accept?.()
          turns[i+1].resolve()
          await turns.at(-1).promise
          const reply=await details(board,args.ids)
          accept=reply.accept
          return reply.data
        }})
      if(!result.receipt)throw Error()
    }))
    active.throwIfAborted()
    if(!isDeepStrictEqual(expected,sealed))throw Error()
    return {state:'verified',version:pinned.catalog.digest,boards:keys.size,postings:owners.size}
  }catch{
    stop.abort()
    return {state:'pending'}
  }
}
