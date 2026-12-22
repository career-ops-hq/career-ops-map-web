import {test} from 'node:test'
import assert from 'node:assert/strict'
import {getEventListeners} from 'node:events'
import {officialMcpReader} from '../intake/bridge/official-reader.mjs'
import {observeMcp} from '../intake/observe-mcp.mjs'
import {destinationReceipts} from '../intake/destination-receipts.mjs'

const origin='https://mcp.career-ops.org'
const search='search_postings',detail='get_postings'
const name='Fictional Łabs',query={employers:[name],limit:50}
const id=i=>'jc_'+i.toString(16).padStart(24,'0')
const digest='a'.repeat(64),marker='SYNTHETIC_PRIVATE_DETAIL'
const denied=error=>error instanceof Error&&error.message==='Official MCP read failed'&&
  error.cause===undefined&&!String(error.stack).includes(marker)
const toolCatalog=()=>({built_at:'2026-12-20T01:02:03.123Z',contracts:{index:'2.0',job_card:'1.0'}})
const status=()=>({available:true,catalog:{...toolCatalog(),digest,extra:{listed:205}},
  store:{phase:'ready',generation:7,failed:{unreachable:0,rows_missing:0,query_failed:0},
    skipped:{card_not_json:0,id_not_the_cards:0}}})
const packet=(id,data)=>({jsonrpc:'2.0',id,result:{isError:false,structuredContent:data}})

function fixture(n=1,change=()=>{}){
  const key='board\nlever\neu\nfictional',identity='b'.repeat(64),batch='c'.repeat(64)
  const cards=Array.from({length:n},(_,i)=>({id:id(i),title:'Synthetic '+i,employer:{name},
    locations:[],url:'https://fictional.example.invalid/'+i,
    listing:{state:'listed',first_seen_at:'2026-12-19T00:00:00Z'},
    source:{kind:'employer_board',ats:'lever',region:'eu',board:'fictional',posting_id:String(i)}}))
  const tasks=cards.map(c=>({source:key,posting_id:c.source.posting_id,card_id:c.id,revision:'d'.repeat(64)}))
  const observations={owner:{decision:'approved',key,identity},
    reading:{key,identity,n,batch,tasks,complete:true,removed:[]}}
  const calls=[]
  const reader=officialMcpReader({request:async(url,options)=>{
    const rpc=options.body&&JSON.parse(options.body)
    calls.push({url,options,rpc})
    let reply
    if(!rpc)reply=status()
    else{
      const {name,arguments:args}=rpc.params
      const data={catalog:toolCatalog()}
      if(name===search){
        const offset=args.cursor?50:0
        data.total=n
        data.results=cards.slice(offset,offset+50).map(({id,title,url,employer,locations})=>
          ({id,title,url,employer,locations}))
        data.next_cursor=offset+50<n?'opaque+/==':null
      }else data.results=cards.filter(c=>args.ids.includes(c.id)).reverse()
      reply=packet(rpc.id,data)
    }
    const copy=structuredClone(reply)
    change(copy,calls.length)
    return Response.json(copy)
  }})
  return {calls,observations,run:signal=>observeMcp({...reader,observations,cards,signal})}
}

test('importing and constructing the optional reader never contacts the service',async t=>{
  const fetch=t.mock.method(globalThis,'fetch',()=>{throw Error(marker)})
  const mod=await import('../intake/bridge/official-reader.mjs?inert')
  assert.deepEqual(Object.keys(mod.officialMcpReader()).sort(),['call','readVersion'])
  assert.throws(()=>mod.officialMcpReader({request:null}),denied)
  assert.equal(fetch.mock.callCount(),0)
})

test('the real observer confirms a paginated board only through scoped, stateless JSON requests',async()=>{
  const {run,calls,observations}=fixture(51)
  const controller=new AbortController()
  const mcp=await run(controller.signal)
  assert.equal(mcp.version,digest)
  assert.deepEqual(mcp.receipt.verified,observations.reading.tasks)
  const receipt=destinationReceipts({...observations,mcp}).mcp
  assert.equal(receipt.status,'confirmed')
  assert.equal(receipt.verified,51)
  assert.equal(calls.length,6)
  const argumentsByTurn=[query,{...query,cursor:'opaque+/=='},
    {ids:Array.from({length:50},(_,i)=>id(i))},{ids:[id(50)]}]
  for(const [i,{url,options,rpc}] of calls.entries()){
    const post=i>0&&i<5
    assert.equal(url,origin+(post?'/mcp':'/status'))
    assert.equal(options.method,post?'POST':'GET')
    assert.equal(options.credentials,'omit')
    assert.equal(options.redirect,'error')
    assert.equal(options.cache,'no-store')
    assert.equal(options.referrerPolicy,'no-referrer')
    assert.ok(options.signal instanceof AbortSignal)
    const headers=new Headers(options.headers)
    assert.equal(headers.get('accept'),'application/json')
    assert.deepEqual([...headers.keys()],post?
      ['accept','content-type','mcp-protocol-version','user-agent']:['accept','user-agent'])
    if(!post){assert.equal(options.body,undefined);continue}
    assert.equal(headers.get('content-type'),'application/json')
    assert.equal(headers.get('mcp-protocol-version'),'2025-06-18')
    assert.deepEqual(rpc,{jsonrpc:'2.0',id:i,method:'tools/call',
      params:{name:i<=2?search:detail,arguments:argumentsByTurn[i-1]}})
  }
  assert.equal(getEventListeners(controller.signal,'abort').length,0)
})

test('reject unsupported tools, overrides, proxies, accessors and noncanonical batches before I/O',async()=>{
  let reads=0,touched=0
  const {call}=officialMcpReader({request:()=>{reads++;throw Error(marker)}})
  const trap=()=>{touched++;throw Error(marker)}
  const extra=Object.defineProperty({...query},'ticket',{value:marker})
  for(const args of [null,{},[],{...query,limit:49},{...query,limit:'50'},{...query,query:marker},
    {...query,cursor:undefined},{...query,cursor:null},{...query,cursor:0},{...query,cursor:' '},
    {...query,cursor:'x\nx'},{...query,cursor:'é'.repeat(1025)},extra,{...query,[Symbol()]:marker},
    Object.create(query),new Proxy(query,{ownKeys:trap}),{...query,get limit(){return trap()}},
    {...query,employers:Object.assign([name],{toJSON:trap})},
    ...[[],[name,name],['***'],[' '],['a'.repeat(101)],['bad\0name'],[{}],[null],name]
      .map(employers=>({...query,employers}))])await assert.rejects(call(search,args),denied)
  for(const ids of [[],[id(1),id(1)],Array.from({length:51},(_,i)=>id(i)),[marker],new Array(1),
    [id(1).toUpperCase()],[{toString:trap}],Object.defineProperty([],'0',{get:trap,enumerable:true})])
    await assert.rejects(call(detail,{ids}),denied)
  await assert.rejects(call(detail,{ids:[id(0)],cursor:'1'}),denied)
  for(const tool of ['status','initialize','tools/list',origin,undefined,{toString:trap}])
    await assert.rejects(call(tool,query),denied)
  assert.deepEqual([reads,touched],[0,0])
})

test('status retains the full catalog, checks every counter and pins the serving generation',async()=>{
  const reader=officialMcpReader({request:()=>Response.json(status())})
  assert.deepEqual(await reader.readVersion(),status().catalog)
  for(const change of [
    s=>{s.available=false},s=>{s.store.phase='adding'},s=>{s.store.failed.new_reason=1},
    s=>{delete s.store.skipped.card_not_json},s=>{s.store.generation=-1},
    s=>{s.catalog.digest=marker},s=>{delete s.catalog.built_at},s=>{delete s.catalog.contracts.job_card}
  ]){
    const value=status()
    change(value)
    await assert.rejects(officialMcpReader({request:()=>Response.json(value)}).readVersion(),denied)
  }
  for(const change of [s=>{s.store.generation++},s=>{delete s.store.generation},
    s=>{s.catalog.extra.listed++},s=>{s.catalog.digest='e'.repeat(64)},s=>{s.store.failed.rows_missing++}]){
    const f=fixture(1,(reply,i)=>{if(i===4)change(reply)})
    assert.deepEqual(await f.run(),{receipt:null})
    assert.equal(f.calls.length,4)
  }
  const missing=fixture(1,(reply,i)=>{if(i===1)delete reply.store.generation})
  assert.deepEqual(await missing.run(),{receipt:null})
  assert.equal(missing.calls.length,4)
})

test('require a correlated JSON-RPC success and structured results, with no text fallback',async()=>{
  for(const change of [
    p=>{p.id++},p=>{p.id='1'},p=>{delete p.jsonrpc},p=>{p.jsonrpc='1.0'},
    p=>{p.error={message:marker}},p=>{p.result.error=marker},p=>{p.result.isError=true},p=>{p.result=null},
    p=>{p.result={content:[{type:'text',text:JSON.stringify(p.result.structuredContent)}]}},
    p=>{p.result.structuredContent.error=marker},p=>{p.result.structuredContent.results=null},
    p=>{p.result.structuredContent.results=Array(51).fill({})}
  ]){
    const value=packet(1,{catalog:toolCatalog(),results:[{id:id(0)}],total:1})
    change(value)
    let calls=0
    const {call}=officialMcpReader({request:()=>{calls++;return Response.json(value)}})
    await assert.rejects(call(search,query),denied)
    assert.equal(calls,1)
  }
  for(const [turn,change] of [
    [2,data=>{delete data.catalog}],[2,data=>{data.partial=true}],
    [3,data=>{data.catalog.contracts.index='another'}],[3,data=>{data.results[0].title=marker}],
    [3,data=>{data.missing_ids=[id(0)]}]
  ]){
    const f=fixture(1,(reply,i)=>{if(i===turn)change(reply.result.structuredContent)})
    assert.deepEqual(await f.run(),{receipt:null})
    assert.equal(f.calls.length,turn)
  }
})

test('refuse redirects, wrong origins, non-200 replies, malformed JSON and private transport errors',async()=>{
  const headers={'content-type':'application/json'}
  const invalid=Buffer.from(JSON.stringify({...status(),note:'!'}))
  invalid[invalid.indexOf('!')]=0xff
  for(const make of [
    ()=>{throw Error(marker)},()=>Promise.reject(Error(marker)),()=>null,()=>new Response(null),
    ...[201,202,206,301,401,403,429,500,503].map(code=>()=>Response.json(status(),{status:code})),
    ()=>Object.defineProperty(Response.json(status()),'redirected',{value:true}),
    ()=>Object.defineProperty(Response.json(status()),'url',{value:'https://other.invalid/status'}),
    ()=>new Response(JSON.stringify(status())),()=>new Response(marker,{headers}),
    ()=>new Response(invalid,{headers}),
    ()=>Response.json(status(),{headers:{'content-range':'bytes 0-5/10'}}),
    ()=>Response.json(status(),{headers:{'content-encoding':'identity','content-length':'1'}}),
    ...['1','-1','1e3','1, 1','65537'].map(size=>()=>Response.json(status(),{headers:{'content-length':size}}))
  ]){
    let attempts=0
    const {readVersion}=officialMcpReader({request:()=>{attempts++;return make()}})
    await assert.rejects(readVersion(),denied)
    assert.equal(attempts,1)
  }
})

test('a refused POST cancels the stream without consuming the error body or retrying',async()=>{
  let pulls=0,cancels=0,attempts=0
  const body=new ReadableStream({
    pull(){pulls++;throw Error(marker)},
    cancel(){cancels++;return Promise.reject(Error(marker))}
  },{highWaterMark:0})
  const {call}=officialMcpReader({request:()=>{
    attempts++
    return new Response(body,{status:429,headers:{'content-type':'application/json','retry-after':'0'}})
  }})
  await assert.rejects(call(detail,{ids:[id(0)]}),denied)
  assert.deepEqual([attempts,pulls,cancels,body.locked],[1,0,1,false])
})

test('cap declared and decoded bytes for each endpoint, including compressed and chunked bodies',async()=>{
  for(const tools of [false,true]){
    const limit=tools?1024*1024:64*1024
    const invoke=request=>{
      const reader=officialMcpReader({request})
      return tools?reader.call(search,query):reader.readVersion()
    }
    const data={catalog:toolCatalog(),total:1,results:[{id:id(0)}]}
    const bytes=Buffer.from(JSON.stringify(tools?packet(1,data):status()).padEnd(limit))
    const headers={'content-type':'application/json; charset=utf-8'}
    assert.deepEqual(await invoke(()=>new Response(bytes,{headers:{...headers,'content-length':String(limit)}})),
      tools?data:status().catalog)
    for(const extra of [{'content-length':String(limit+1)},{},{'content-length':'32','content-encoding':'gzip'}]){
      let cancelled=false
      const stream=new ReadableStream({
        start(c){c.enqueue(bytes);c.enqueue(Uint8Array.of(32))},
        cancel(){cancelled=true}
      })
      await assert.rejects(invoke(()=>new Response(stream,{headers:{...headers,...extra}})),denied)
      assert.ok(cancelled)
      assert.equal(stream.locked,false)
    }
  }
})

test('a decompressed reply can split a UTF-8 character across chunks without changing the catalog',async()=>{
  const value=status()
  value.catalog.note='Δ'
  const bytes=Buffer.from(JSON.stringify(value)),split=bytes.indexOf('Δ')+1
  const body=new ReadableStream({start(controller){
    controller.enqueue(bytes.subarray(0,split))
    controller.enqueue(bytes.subarray(split))
    controller.close()
  }})
  const reader=officialMcpReader({request:()=>new Response(body,{headers:{
    'content-type':'application/json','content-encoding':'gzip','content-length':'157'}})})
  assert.deepEqual(await reader.readVersion(),value.catalog)
  assert.equal(body.locked,false)
})

test('abort before dispatch, while opening an uncooperative transport and during a stalled body',async()=>{
  const before=AbortSignal.abort(Error(marker))
  let calls=0
  const late=Promise.withResolvers(),controller=new AbortController()
  let passed,cancelled=false
  const {call}=officialMcpReader({request:(_,options)=>{calls++;passed=options.signal;return late.promise}})
  await assert.rejects(call(search,query,before),denied)
  assert.equal(calls,0)
  const pending=call(search,query,controller.signal)
  controller.abort(Error(marker))
  await assert.rejects(pending,denied)
  assert.ok(passed.aborted)
  assert.equal(calls,1)
  late.resolve(new Response(new ReadableStream({cancel(){cancelled=true}})))
  await Promise.resolve()
  assert.ok(cancelled)

  const started=Promise.withResolvers(),stop=new AbortController()
  const stream=new ReadableStream({pull(){started.resolve()},cancel(){cancelled=true}},{highWaterMark:0})
  cancelled=false
  const reader=officialMcpReader({request:()=>new Response(stream,{headers:{'content-type':'application/json'}})})
  const reading=reader.readVersion(stop.signal)
  await started.promise
  stop.abort(marker)
  await assert.rejects(reading,denied)
  assert.ok(cancelled)
  assert.equal(stream.locked,false)
  assert.equal(getEventListeners(stop.signal,'abort').length,0)
})

test('every invocation has a deadline even without an external signal',async t=>{
  const deadline=new AbortController()
  const clock=t.mock.method(AbortSignal,'timeout',()=>deadline.signal)
  const {readVersion}=officialMcpReader({request:()=>new Promise(()=>{})})
  const pending=readVersion()
  deadline.abort(Error(marker))
  await assert.rejects(pending,denied)
  assert.deepEqual(clock.mock.calls[0].arguments,[12000])
  assert.equal(getEventListeners(deadline.signal,'abort').length,0)
})
