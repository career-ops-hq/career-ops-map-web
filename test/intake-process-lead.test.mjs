// One Studio claim drives one existing inbox row. Use separate SQLite
// connections, a controllable clock and only synthetic reader responses.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {setImmediate as flush} from 'node:timers/promises'
import {companyProcess} from '../intake/process.mjs'
import {openInbox} from '../intake/store.mjs'
import {asSource} from '../intake/snapshot.mjs'

const digest='f'.repeat(64),website='https://example.com/',board='https://jobs.ashbyhq.com/Example'
const other='https://elsewhere.test/'
const profile={name:'Example',domain:'example.com'}
const cards=[{id:'jc_'+'b'.repeat(24),title:'Designer'}]
const reading={key:'employer:Example',url:board,profile,cards}
const core={
  aggregatorDomains:new Set(['portal.example']),
  recognize:url=>url===board||url===board+'/alias'?board:null,
  candidate:url=>url===board?{ats:'ashby',board:'Example'}:null
}
const directory={digest,lookup:()=>null}
const map={digest,version:'v1',hasName:()=>false,identify:s=>({domain:s.brandKey||s.domain}),
  verify:async()=>({matches:1,countries:1,version:'v1'})}
const trial={
  async read(url,candidate,{accept,onProfile}){
    assert.equal(url,board)
    assert.equal(candidate.ats,'ashby')
    assert.equal(accept(profile),true)
    onProfile(profile.name)
    return reading
  },
  async stage(){return 'next'},
  async activate(){}
}
const phases=['checking','branding','mapping','indexing']

function fixture(t){
  const dir=mkdtempSync(join(tmpdir(),'map-one-lead-'))
  let time=Date.parse('2026-03-01T10:00:00Z')
  const workers=[],stores=new Set()
  function connect(){
    const inbox=openInbox(dir,{now:()=>time})
    stores.add(inbox)
    return inbox
  }
  const store=connect()
  const db=new DatabaseSync(join(dir,'inbox.sqlite'),{readOnly:true})
  const row=db.prepare('select * from lead where url=?')
  function worker(overrides={}){
    const w=companyProcess({core,directory,map,store,trial,artwork:async()=>null,...overrides})
    workers.push(w)
    return w
  }
  t.after(async()=>{
    for(const w of workers)await w.close()
    db.close()
    for(const inbox of stores)inbox.close()
    rmSync(dir,{recursive:true,force:true})
  })
  return {dir,store,worker,connect,tick:ms=>time+=ms,get:url=>row.get(url),
    disconnect(inbox){inbox.close();stores.delete(inbox)}}
}

test('the exact URL and worker edition are required, even when an older FIFO item or an alias exists',async t=>{
  const {store,worker,get}=fixture(t)
  const w=worker({trial:{...trial,read:async()=>null,profile:assert.fail,refresh:assert.fail},
    added:[{...asSource(reading),url:other,domain:null}],activeEdition:'base',repairMissing:true,
    kit:{allowPaid:true}})
  store.submit(other,w.edition)
  store.submit(board,w.edition)
  store.submit(website,'old')
  const first=get(other),wrong=get(website)
  const guards=['submit','take','reconcile','nextArtwork','nextKit','due'].map(key=>t.mock.method(store,key,assert.fail))
  const advance=async()=>{}
  for(const url of [undefined,'',website,board+'/alias','https://missing.test/'])
    assert.equal(await w.processLead(url,{advance}),null)
  assert.equal(get('https://missing.test/'),undefined)
  assert.equal(get(board).attempts,0)
  assert.deepEqual(await w.processLead(board,{advance}),{state:'review'})
  assert.equal(await w.processLead(board,{advance}),null)
  await w.idle()
  await flush()
  assert.deepEqual(get(other),first)
  assert.deepEqual(get(website),wrong)
  assert.equal(get(board).attempts,1)
  for(const guard of guards)assert.equal(guard.mock.callCount(),0)
})

test('claims, misses and retries use the URL index even with thousands of older entries',async t=>{
  const {prepare}=DatabaseSync.prototype,updates=[]
  t.mock.method(DatabaseSync.prototype,'prepare',function(sql){
    const statement=prepare.call(this,sql)
    if(/^UPDATE lead /i.test(sql))updates.push(statement)
    return statement
  })
  const {dir,store,worker}=fixture(t),w=worker({trial:{...trial,read:async()=>null}})
  const writer=new DatabaseSync(join(dir,'inbox.sqlite'))
  try{
    writer.prepare(`WITH RECURSIVE seq(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM seq WHERE i<8192)
      INSERT INTO lead (url,ticket,created,updated,state,edition,data)
      SELECT 'https://item-'||i||'.test/',printf('%032d',i),0,0,'queued',?,'{}' FROM seq`).run(w.edition)
    store.submit(board,w.edition)
    const advance=async()=>{}
    assert.equal(await w.processLead(website,{advance}),null)
    assert.deepEqual(await w.processLead(board,{advance}),{state:'review'})
    assert.equal(await w.processLead(board,{advance}),null)
    assert.equal(writer.prepare('SELECT count(*) n FROM lead WHERE attempts>0').get().n,1)
    const claims=updates.filter(s=>s.sourceSQL.includes("state='finding'")&&s.stat('run')>0)
    assert.equal(claims.length,1)
    const plan=writer.prepare('EXPLAIN QUERY PLAN '+claims[0].sourceSQL).all()
    assert(plan.some(row=>row.detail.includes('SEARCH lead')&&row.detail.includes('url=?')))
    for(const stmt of updates)assert.equal(stmt.stat('fullscanStep'),0)
  }finally{writer.close()}
})

test('missing Studio acknowledgement cannot consume an attempt or start a reader',async t=>{
  const {worker,store,get}=fixture(t)
  const w=worker()
  store.submit(board,w.edition)
  const untouched=get(board)
  await assert.rejects(w.processLead(board),/advance/i)
  assert.deepEqual(get(board),untouched)
})

test('each phase is acknowledged before work, and only the serving successor can return ready',async t=>{
  const {store,worker,connect,disconnect,get}=fixture(t)
  const events=[]
  const advance=async(...args)=>{
    assert.equal(args.length,1)
    await flush()
    events.push(args[0])
  }
  let admitted
  const w=worker({network:true,
    discover:async()=>{events.push('discover');return {board}},
    brand:{allowPaid:true,limit:1,token:'fixture-only',request:async()=>{
      events.push('logo')
      return new Response(null,{status:503})
    }},
    trial:{
      async read(url,candidate,opts){
        events.push('read')
        opts.onProfile(profile.name)
        return trial.read(url,candidate,opts)
      },
      async stage(row){events.push('stage');admitted=asSource(row);return 'next'},
      async activate(id){assert.equal(id,'next');events.push('activate')}
    }})
  const receipt=store.submit(website,w.edition)
  store.submit(other,w.edition)
  const untouched=get(other)
  assert.deepEqual(await w.processLead(website,{advance}),{state:'indexing'})
  assert.deepEqual(events,['checking','discover','read','branding','logo','mapping','stage','indexing','activate'])
  assert.equal(store.status(receipt.ticket).state,'indexing')
  assert.equal(store.status(receipt.ticket).matches,undefined)
  assert.equal(await w.processLead(other,{advance}),null)
  assert.deepEqual(get(other),untouched)
  await w.close()
  disconnect(store)
  events.length=0
  const restored=connect(),added=[admitted]
  const next=worker({store:restored,added,activeEdition:'next',trial:{...trial,read:assert.fail},
    map:{...map,version:'v2',verify:async()=>{events.push('search');return {matches:1,countries:1,version:'v2'}}}})
  assert.equal(await next.processLead(website,{advance}),null)
  restored.reconcile(next.edition,added,'next')
  const queued=get(other)
  assert.deepEqual(await next.processLead(website,{advance}),{state:'ready'})
  assert.deepEqual(events,['checking','branding','mapping','search'])
  assert.deepEqual(get(other),queued)
  assert.equal(restored.status(receipt.ticket).imported,true)
  assert.equal(restored.status(receipt.ticket).version,'v2')
  assert.equal(await next.processLead(website,{advance}),null)
})

test('a concurrent claimant cannot take this row, and an expired callback cannot overtake the new owner',async t=>{
  const {store,worker,connect,tick,get}=fixture(t)
  const waiting=Promise.withResolvers(),resume=Promise.withResolvers()
  let reads=0
  const first=worker({trial:{...trial,read:async()=>{reads++;return null}}})
  const second=worker({store:connect(),trial:{...trial,read:async()=>null}})
  store.submit(board,first.edition)
  const attempt=first.processLead(board,{advance:async()=>{waiting.resolve();await resume.promise}})
  await waiting.promise
  const claimed=get(board)
  try{
    assert.equal(await second.processLead(board,{advance:assert.fail}),null)
    assert.deepEqual(get(board),claimed)
    tick(60_001)
    assert.deepEqual(await second.processLead(board,{advance:async()=>{}}),{state:'review'})
  }finally{resume.resolve()}
  await assert.rejects(attempt,/lease/i)
  assert.equal(reads,0)
  assert.equal(get(board).state,'review')
  assert.equal(get(board).attempts,2)
})

test('a change of edition during the read fences late profile updates and preserves the new claim',async t=>{
  const {store,worker,connect,get}=fixture(t)
  const successor=connect(),next=worker({store:successor,map:{...map,version:'v2'}})
  let replacement
  const first=worker({trial:{...trial,async read(url,candidate,{onProfile}){
    successor.reconcile(next.edition)
    replacement=successor.take()
    onProfile(profile.name)
    return reading
  }}})
  store.submit(board,first.edition)
  const seen=[]
  await assert.rejects(first.processLead(board,{advance:state=>seen.push(state)}),/lease/i)
  assert.deepEqual(seen,['checking'])
  assert.equal(get(board).lease,replacement.lease)
  assert.equal(get(board).edition,next.edition)
  assert.equal(get(board).state,'finding')
  assert.equal(JSON.parse(get(board).data).name,undefined)
  successor.step(replacement,'review')
})

test('shutdown cancels a pending acknowledgement and leaves a retry without draining the inbox',async t=>{
  const {store,worker,get}=fixture(t)
  const waiting=Promise.withResolvers(),w=worker()
  store.submit(board,w.edition)
  store.submit(other,w.edition)
  const first=get(other)
  const attempt=w.processLead(board,{advance:async()=>{
    waiting.resolve()
    await new Promise(()=>{})
  }})
  await waiting.promise
  assert.equal(await w.processLead(other,{advance:assert.fail}),null)
  await Promise.all([assert.rejects(attempt,{name:'AbortError'}),w.idle(),w.close()])
  assert.equal(get(board).state,'queued')
  assert.equal(get(board).lease,null)
  assert.equal(await w.processLead(other,{advance:assert.fail}),null)
  assert.deepEqual(get(other),first)
})

test('only local states leave the processor, including holds, empty boards and unverified search',async t=>{
  const known={...asSource(reading),brandKey:null}
  const published={...directory,lookup:()=>known}
  for(const [url,opts,state,expected] of [
    ['https://portal.example/',{},'excluded',[]],
    ['https://apply.workable.com/j/ABC',{network:true,discover:assert.fail},'review',[]],
    [board,{trial:{...trial,read:async()=>({...reading,cards:[]})}},'empty',['checking']],
    [board,{trial:{...trial,atCapacity:()=>true,read:assert.fail}},'review',['checking']],
    [board,{directory:published,map:{...map,digest:'older'}},'publishing',['checking']],
    [board,{directory:published,map:{...map,identify:()=>null}},'review',['checking']],
    [board,{directory:published,map:{...map,verify:async()=>null}},'publishing',phases.slice(0,3)],
    [board,{directory:published,map:{...map,verify:async()=>({matches:0,version:'v1'})}},'publishing',phases.slice(0,3)],
    [board,{directory:published,map:{...map,verify:async()=>({matches:1,version:'old'})}},'publishing',phases.slice(0,3)],
    [board,{added:[{...asSource(reading),n:2}]},'publishing',phases.slice(0,3)],
    [board,{directory:published},'ready',phases.slice(0,3)]
  ]){
    const {store,worker}=fixture(t),w=worker(opts)
    const {ticket}=store.submit(url,w.edition)
    const seen=[]
    assert.deepEqual(await w.processLead(url,{advance:async state=>seen.push(state)}),{state})
    assert.equal(store.status(ticket).state,state)
    assert.deepEqual(seen,expected)
    assert.equal(await w.processLead(url,{advance:assert.fail}),null)
  }
})

for(const blocked of phases){
  test('a rejected '+blocked+' acknowledgement cannot start its operation or expose private evidence',async t=>{
    const {worker,store,get}=fixture(t)
    const work=[],seen=[]
    const w=worker({artwork:async()=>{work.push('branding');return null},
      trial:{
        async read(){work.push('checking');return reading},
        async stage(){work.push('mapping');return 'next'},
        async activate(){work.push('indexing')}
      }})
    const {ticket}=store.submit(board,w.edition)
    const advance=async state=>{
      seen.push(state)
      await flush()
      if(state===blocked){
        if(state==='mapping')return false
        throw Error('Upstream error '+ticket+' '+board)
      }
    }
    await assert.rejects(w.processLead(board,{advance}),error=>{
      assert.doesNotMatch(error.message,/Upstream|https:/)
      assert(!error.message.includes(ticket))
      assert.equal(error.cause,undefined)
      return true
    })
    assert.deepEqual(seen,phases.slice(0,phases.indexOf(blocked)+1))
    assert.deepEqual(work,phases.slice(0,phases.indexOf(blocked)))
    assert.equal(get(board).state,'queued')
    assert.equal(get(board).lease,null)
    assert.equal(await w.processLead(board,{advance:assert.fail}),null)
  })
}

test('a provider reservation survives a failed stage, backoff and a restart without another charge',async t=>{
  const {store,worker,connect,disconnect,tick,get}=fixture(t)
  let charges=0,stages=0,activations=0
  const opts={network:true,discover:async()=>({board}),
    brand:{allowPaid:true,limit:2,token:'fixture-only',request:async()=>{
      charges++
      return new Response(null,{status:503})
    }},
    trial:{...trial,async stage(){
      if(++stages===1)throw Error('Private staging failure')
      return 'next'
    },async activate(){activations++}}}
  const advance=async()=>{}
  const first=worker(opts)
  const receipt=store.submit(website,first.edition)
  await assert.rejects(first.processLead(website,{advance}),/Company processing failed/)
  assert.deepEqual([charges,stages,activations],[1,1,0])
  assert.equal(get(website).ticket,receipt.ticket)
  assert.equal(get(website).state,'queued')
  await first.close()
  disconnect(store)
  const next=worker({...opts,store:connect()})
  tick(4999)
  assert.equal(await next.processLead(website,{advance}),null)
  tick(1)
  assert.deepEqual(await next.processLead(website,{advance}),{state:'indexing'})
  assert.deepEqual([charges,stages,activations],[1,2,1])
  assert.equal(get(website).ticket,receipt.ticket)
  assert.equal(get(website).attempts,2)
})

test('a failed activation can be retried on the same worker, without running supervised repairs',async t=>{
  const {worker,store,get,tick}=fixture(t)
  let attempts=0,repairs=0
  const repair=()=>{repairs++}
  const w=worker({activeEdition:'base',repairMissing:true,
    added:[{...asSource(reading),url:other,domain:null}],
    trial:{...trial,profile:repair,refresh:repair,async activate(){
      if(++attempts===1)throw Error('Failed handover')
    }}})
  const {ticket}=store.submit(board,w.edition)
  const advance=async()=>{}
  await assert.rejects(w.processLead(board,{advance}),/Company processing failed/)
  assert.equal(get(board).state,'queued')
  tick(5000)
  assert.deepEqual(await w.processLead(board,{advance}),{state:'indexing'})
  assert.equal(store.status(ticket).state,'indexing')
  assert.equal(store.status(ticket).imported,undefined)
  assert.equal(attempts,2)
  assert.equal(repairs,0)
})

test('abort before a claim, during an acknowledgement and after staging never activates a cancelled job',async t=>{
  const {worker,store,get,tick}=fixture(t)
  const stop=new AbortController()
  let activations=0
  const w=worker({trial:{...trial,
    async stage(row,signal){stop.abort();assert(signal.aborted);return 'next'},
    async activate(){activations++}}})
  const {ticket}=store.submit(board,w.edition)
  const before=get(board)
  const cancelled=error=>error.name==='AbortError'&&!error.message.includes(ticket)
  await assert.rejects(w.processLead(board,{signal:AbortSignal.abort(ticket),advance:assert.fail}),cancelled)
  assert.deepEqual(get(board),before)
  const hold=new AbortController()
  await assert.rejects(w.processLead(board,{signal:hold.signal,advance:async()=>{
    hold.abort(Error(ticket))
    await new Promise(()=>{})
  }}),cancelled)
  assert.equal(get(board).state,'queued')
  tick(5000)
  await assert.rejects(w.processLead(board,{signal:stop.signal,advance:async()=>{}}),cancelled)
  assert.equal(get(board).state,'queued')
  assert.equal(activations,0)
  tick(10_000)
  await assert.rejects(w.processLead(board,{advance:async()=>{throw Error(ticket)}}),/Company processing failed/)
  assert.equal(get(board).state,'paused')
  assert.equal(store.retry(ticket),1)
  assert.equal(get(board).state,'queued')
  assert.equal(get(board).attempts,0)
})

test('cancellation during search cannot commit ready, even if the search returns a positive proof',async t=>{
  const {store,worker,get}=fixture(t)
  const stop=new AbortController()
  const w=worker({added:[asSource(reading)],map:{...map,async verify(){
    stop.abort()
    return map.verify()
  }}})
  const {ticket}=store.submit(board,w.edition)
  await assert.rejects(w.processLead(board,{advance:async()=>{},signal:stop.signal}),{name:'AbortError'})
  assert.equal(get(board).state,'queued')
  assert.equal(get(board).lease,null)
  assert.equal(store.status(ticket).matches,undefined)
})

test('a late abort cannot erase a committed activation or cause a second import',async t=>{
  const {store,worker,get}=fixture(t)
  const stop=new AbortController()
  let admitted
  const first=worker({trial:{...trial,
    async stage(row){admitted=asSource(row);return 'next'},
    async activate(){stop.abort()}}})
  const {ticket}=store.submit(board,first.edition)
  const advance=async()=>{}
  await assert.rejects(first.processLead(board,{signal:stop.signal,advance}),{name:'AbortError'})
  assert.equal(get(board).state,'indexing')
  assert.equal(await first.processLead(board,{advance}),null)
  const added=[admitted],activeEdition='next'
  const next=worker({added,activeEdition,trial:{...trial,read:assert.fail},
    map:{...map,version:'v2',verify:async()=>({matches:1,version:'v2',countries:1})}})
  store.reconcile(next.edition,added,activeEdition)
  assert.deepEqual(await next.processLead(board,{advance}),{state:'ready'})
  assert.equal(store.status(ticket).imported,true)
})

test('expiry during a slow brand cache miss prevents even reserving a credit',async t=>{
  const {store,worker,tick,get}=fixture(t)
  let requests=0,searches=0
  const w=worker({directory:{...directory,lookup:()=>({...asSource(reading),brandKey:null})},
    map:{...map,verify:async()=>{searches++;return null}},
    brand:{allowPaid:true,token:'fixture-only',limit:1,
      lookup:async()=>{tick(60_000);return null},request:async()=>{requests++;return new Response(null,{status:503})}}})
  store.submit(board,w.edition)
  await assert.rejects(w.processLead(board,{advance:async()=>{}}),/lease/i)
  assert.equal(requests,0)
  assert.equal(searches,0)
  assert.equal(get(board).state,'branding')
  assert.equal(store.reserve(profile.domain,1),true)
  assert.equal(store.take().url,board)
})
