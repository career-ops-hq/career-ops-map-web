// Run the registry's real index writer and MCP application against an
// isolated store. Only public cards belong here. No outbound MCP transport,
// remote publication credentials or second search implementation are used.
import {join} from 'node:path'
import {pathToFileURL} from 'node:url'
import {isDeepStrictEqual} from 'node:util'

const compare=(a,b)=>a<b?-1:a>b?1:0

// A small adapter shared by in-memory checks and a read-back from disk.
// No request-supplied path ever becomes a filesystem path.
export function candidateApp(createApp,files){
  return createApp({store:{
    get:async k=>files.get(k)??null,
    open:async k=>files.has(k)?new Response(files.get(k)).body:null
  }})
}

export async function confirmCards(app,cards,signal){
  let id=0
  async function call(tool,args){
    signal?.throwIfAborted()
    const response=await app.fetch(new Request('http://localhost/mcp',{method:'POST',
      headers:{'Content-Type':'application/json'},
      body:JSON.stringify({jsonrpc:'2.0',id:++id,method:'tools/call',params:{name:tool,arguments:args}})}))
    const packet=await response.json()
    const result=packet.result?.structuredContent
    if(!response.ok||packet.id!==id||packet.result?.isError||!Array.isArray(result?.results))
      throw Error('MCP did not accept the candidate index')
    return result
  }
  const byId=new Map(cards.map(card=>[card.id,card]))
  if(byId.size!==cards.length||!cards.length)throw Error('Missing or repeated postings')
  const seen=new Set()
  const name=cards[0].employer.name
  // A single-board rehearsal also exercises the employer filter. For joint
  // batches check every page, including homonyms and long employer names.
  const scoped=cards.every(c=>c.employer.name===name)&&name.length<=100&&/[\p{L}\p{N}]/u.test(name)
  const params=scoped?{employers:[name]}:{}
  let cursor
  do{
    const data=await call('search_postings',{...params,limit:50,cursor})
    if(data.total!==cards.length||!data.results.length)throw Error('Incomplete MCP search')
    for(const row of data.results){
      const expected=byId.get(row.id)
      if(!expected||seen.has(row.id)||row.url!==expected.url||row.title!==expected.title||
         row.employer?.name!==expected.employer.name||!isDeepStrictEqual(row.locations,expected.locations))
        throw Error('MCP search differs from the public card')
      seen.add(row.id)
    }
    cursor=data.next_cursor
  }while(cursor&&seen.size<cards.length)
  if(seen.size!==cards.length||cursor)throw Error('Unexpected MCP pagination')
  for(let i=0;i<cards.length;i+=50){
    const ids=cards.slice(i,i+50).map(c=>c.id)
    const details=await call('get_postings',{ids})
    if(details.results.length!==ids.length)throw Error('Missing MCP details')
    for(const card of details.results){
      if(!seen.delete(card.id)||!ids.includes(card.id)||!isDeepStrictEqual(card,byId.get(card.id)))
        throw Error('MCP details differ from the public card')
    }
  }
  return cards.length
}

export async function batchWriter(root){
  if(!root)throw Error('Missing local registry checkout')
  const load=path=>import(pathToFileURL(join(root,path)))
  const [{createApp},{prepareIndex},{sourceKey,canonicalJson},{checkCard}]=await Promise.all([
    load('server/app.mjs'),load('catalog/index-writer.mjs'),load('contracts/03-index/rules.mjs'),
    load('catalog/contract-check.mjs')
  ])
  return async function compile(readings,signal){
    if(!Array.isArray(readings)||!readings.length)throw Error('Missing public readings')
    const boards=new Map()
    for(const reading of readings){
      signal?.throwIfAborted()
      const {url,key,profile}=reading
      if(!key||!Array.isArray(reading.cards)||!reading.cards.length||reading.cards.length>500)
        throw Error('Expected a complete board')
      const cards=[...reading.cards].sort((a,b)=>compare(a.id,b.id))
      const {posting_id,...source}=cards[0].source
      const name=profile?.name??cards[0].employer.name
      if(sourceKey(source)!==key||cards.some(c=>checkCard(c).length||sourceKey(c.source)!==key||
         c.listing.state!=='listed'||c.employer.name!==name))throw Error('Inconsistent MCP board')
      const board={key,url,name,source,cards}
      if(boards.has(key)&&!isDeepStrictEqual(boards.get(key),board))throw Error('Divergent source')
      boards.set(key,board)
    }
    const entries=[...boards.values()].sort((a,b)=>compare(a.key,b.key))
    const cards=entries.flatMap(x=>x.cards).sort((a,b)=>compare(a.id,b.id))
    const sources={}
    let now=0
    for(const {key,cards} of entries){
      // A refreshed board contains jobs of different ages. Preserve each
      // first sighting. The latest one gives a reproducible lower bound for
      // this local handoff, even after a restart or a removal-only refresh.
      const times=cards.map(c=>Date.parse(c.listing.first_seen_at))
      const latest=Math.max(...times)
      if(!Number.isFinite(latest))throw Error('Invalid first sighting')
      const ts=cards[times.indexOf(latest)].listing.first_seen_at
      now=Math.max(now,latest)
      sources[key]={last_reading_at:ts,last_complete_reading_at:ts}
    }
    // A replay of this exact set of complete readings must produce the same
    // checksum regardless of when a worker restarts or in which order.
    const {headerBytes,sourceFiles,shardFiles}=prepareIndex({
      cards,readList:entries.map(({key,source})=>({key,source})),sources,clock:{now:()=>now},indexVersion:'2.0'
    })
    const files=new Map([['index.json',headerBytes]])
    for(const part of [...sourceFiles,...shardFiles])files.set(part.path||part.key,part.bytes)
    await confirmCards(candidateApp(createApp,files),cards,signal)
    return {entries,cards,files,canonicalJson,sourceKey}
  }
}

export async function localMcp(root){
  const compile=await batchWriter(root)
  return async (reading,signal)=>(await compile([reading],signal)).cards.length
}
