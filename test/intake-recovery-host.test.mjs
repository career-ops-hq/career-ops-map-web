// No live services, credentials or registry data in these fixtures.
import assert from 'node:assert/strict'
import {test} from 'node:test'
import {once} from 'node:events'
import {createServer} from 'node:net'
import {recoveryHost,recoverySnapshot} from '../intake/dashboard/recovery-host.mjs'

const sample=()=>({
  observed:'2026-02-28T07:14:08.001Z',
  reading:{boards:12,rechecked:9,withResults:7,back:13,newInBothCuts:8,retained:62},
  intake:{examined:350,accepted:346,rejected:4},
  batch:{total:9,pendingPR:4,inbox:4,public:1},
  queue:{day:'2026-03-01',screened:330,known:50,paused:23,review:30,eligible:227,
    proposed:200,deferred:27,providers:7},
  official:{day:'2026-02-28',active:20000},released:false
})
const compared=()=>({...sample(),comparison:{
  checked:'2026-02-28T07:14:08.000Z',tested:5,
  map:{day:'2026-02-26',active:20,pilot:0,back:2},mcp:{pilot:4,back:3}
}})

test('comparison projects only fresh scalar fields and disappears on a later legacy sample',()=>{
  const raw=compared()
  for(const record of [raw.comparison,raw.comparison.map,raw.comparison.mcp]){
    record.ids=['private reference']
    record.filter={provider:'private provider',url:'https://private.example/'}
    record.observer=raw
    record.toJSON=()=>assert.fail('never serialize an observer record')
    Object.defineProperty(record,'private',{enumerable:true,get:()=>assert.fail('unexpected field read')})
  }
  Object.assign(raw.comparison.mcp,{active:1,day:'private'})
  const result=recoverySnapshot(raw)
  raw.comparison.map.pilot=5
  raw.comparison.mcp.back=0
  raw.comparison.tested=10
  assert.deepEqual(result,compared())
  assert.deepEqual(JSON.parse(JSON.stringify(result)),compared())
  delete raw.comparison
  assert.deepEqual(recoverySnapshot(raw),sample())
  const noQueue=compared()
  delete noQueue.queue
  assert.deepEqual(recoverySnapshot(noQueue),noQueue)
})

test('comparison allows independent editions, overlapping sets and zero denominators',()=>{
  const max=Number.MAX_SAFE_INTEGER
  for(const [tested,back] of [[0,0],[0,3],[7,0],[4,4],[max,max]]){
    const raw=compared()
    const active=Math.max(tested,back)
    Object.assign(raw.reading,{back,newInBothCuts:0,retained:0,withResults:Number(back>0)})
    raw.official={day:'2024-02-29',active}
    raw.comparison={checked:raw.observed,tested,
      map:{day:'2026-02-28',active,pilot:tested,back},mcp:{pilot:tested,back}}
    assert.deepEqual(recoverySnapshot(raw),raw)
  }
})

const invalid=row=>assert.throws(()=>recoverySnapshot(row),{message:'Recovery observation unavailable'})
const reservations=()=>({
  days:1,inbox:4,public:1,pendingDays:1,pending:200,
  latest:{day:'2026-02-28',state:'reserved',inbox:200,public:0}
})
test('delivery totals keep unconfirmed links separate and never leak receipt data',()=>{
  const raw={...sample(),deliveries:reservations()}
  for(const record of [raw.deliveries,raw.deliveries.latest]){
    record.acknowledgement='private receipt'
    record.outbox=raw
    record.toJSON=()=>assert.fail('never serialize the source')
    Object.defineProperty(record,'ids',{enumerable:true,get:()=>assert.fail('unexpected field read')})
  }
  const observed=recoverySnapshot(raw)
  raw.deliveries.latest.inbox=0
  assert.deepEqual(JSON.parse(JSON.stringify(observed)),{...sample(),deliveries:reservations()})
  const receipt={days:2,inbox:204,public:1,pendingDays:0,pending:0,
    latest:{day:'2026-02-28',state:'acknowledged',inbox:200,public:0}}
  raw.deliveries=receipt
  assert.deepEqual(recoverySnapshot(raw).deliveries,receipt)
  assert(!('deliveries' in recoverySnapshot(sample())))
})
test('a reservation supersedes a draft for the same or a prior UTC day, even before acknowledgement',()=>{
  for(const day of ['2026-02-27','2026-02-28','2026-03-01']){
    const raw={...sample(),deliveries:reservations()}
    raw.queue.day=day
    assert.equal('queue' in recoverySnapshot(raw),day==='2026-03-01')
    assert.equal(raw.queue.day,day)
  }
})
test('delivery aggregate includes the last row exactly once and stays inside the daily bounds',()=>{
  const raw=sample()
  for(const value of [undefined,null,[],false,'1',{},{...reservations(),latest:null}]){
    invalid({...raw,deliveries:value})
  }
  for(const change of [{days:0},{public:197},{pending:201},{pending:199},{pendingDays:2},
    {days:6},{inbox:-1},{public:true},{pending:Number.MAX_SAFE_INTEGER},{days:0.5}]){
    invalid({...raw,deliveries:{...reservations(),...change}})
  }
  for(const change of [{day:'2026-03-01'},{day:'2026-02-29'},{day:[]},{state:'ready'},
    {state:'acknowledged'},{state:['reserved']},{inbox:0},{inbox:1},{public:1},{inbox:Infinity}]){
    const deliveries=reservations()
    Object.assign(deliveries.latest,change)
    invalid({...raw,deliveries})
  }
  const received={days:2,inbox:1,public:2,pendingDays:1,pending:1,
    latest:{day:'2026-02-28',state:'acknowledged',inbox:2,public:0}}
  invalid({...raw,deliveries:received})
  received.latest.inbox=1
  assert.deepEqual(recoverySnapshot({...raw,deliveries:received}).deliveries,received)
  received.latest.day='0001-01-02'
  invalid({...raw,deliveries:received})
})
test('registry admissions stay a subset of inbox referrals, separate from publication',()=>{
  for(const n of [0,2,4]){
    const raw=sample()
    Object.assign(raw.batch,{admittedInbox:n,employers:['private name']})
    const result=recoverySnapshot(raw)
    assert.deepEqual(result.batch,{...sample().batch,admittedInbox:n})
    assert.equal(result.released,false)
    assert.equal(result.comparison,undefined)
    delete raw.batch.admittedInbox
    assert.deepEqual(recoverySnapshot(raw),sample())
  }
  for(const n of [undefined,null,NaN,'4',true,1.2,-1,5,{},[]]){
    const raw=sample()
    raw.batch.admittedInbox=n
    invalid(raw)
  }
})
test('comparison requires canonical UTC milliseconds and both edition days at or before the check',()=>{
  for(const checked of [undefined,null,'2026-02-28','2026-02-28T07:14:08Z','2026-02-28T07:14:08.00Z',
    '2026-02-28T07:14:08.000+00:00','2026-02-28T07:14:08.002Z','2026-02-27T24:00:00.000Z']){
    const raw=compared()
    raw.comparison.checked=checked
    invalid(raw)
  }
  for(const reader of ['map','mcp']){
    for(const day of ['2026-02-29','2026-03-01','2026-2-26','2026-02-26T00:00:00Z',undefined]){
      const raw=compared()
      raw.observed='2026-03-02T00:00:00.000Z'
      const edition=reader==='map'?raw.comparison.map:raw.official
      edition.day=day
      invalid(raw)
    }
  }
})

test('comparison rejects malformed objects and every unsafe or missing counter',()=>{
  for(const name of ['comparison','map','mcp']){
    for(const value of [null,undefined,[],false,'private']){
      const raw=compared()
      const parent=name==='comparison'?raw:raw.comparison
      parent[name]=value
      invalid(raw)
    }
  }
  for(const [section,fields] of [['',['tested']],['map',['active','pilot','back']],['mcp',['pilot','back']]]){
    for(const key of fields)for(const value of [undefined,null,-1,0.5,2**53,'1',true,{valueOf:()=>0}]){
      const raw=compared()
      const target=section?raw.comparison[section]:raw.comparison
      target[key]=value
      invalid(raw)
    }
  }
})

test('comparison bounds each match by its own population and its own active catalog',()=>{
  for(const reader of ['map','mcp']){
    for(const field of ['pilot','back']){
      const raw=compared()
      raw.comparison[reader][field]=(field==='pilot'?raw.comparison.tested:raw.reading.back)+1
      invalid(raw)
      const smaller=compared()
      const edition=reader==='map'?smaller.comparison.map:smaller.official
      edition.active=2
      smaller.comparison.mcp.active=20000
      Object.assign(smaller.comparison[reader],{pilot:0,back:0,[field]:3})
      invalid(smaller)
    }
  }
})

test('observations include named scalar fields only, including historical samples without a queue',()=>{
  const raw=sample()
  for(const item of [raw,raw.reading,raw.intake,raw.official,raw.batch,raw.queue]){
    item.secret='not for the browser'
    item.toJSON=()=>assert.fail('never serialize source records')
  }
  assert.deepEqual(JSON.parse(JSON.stringify(recoverySnapshot(raw))),sample())
  const {queue,...previous}=sample()
  delete raw.queue
  assert.deepEqual(recoverySnapshot(raw),previous)
})
test('bad dates, impossible balances and unsafe fields invalidate the entire observation',()=>{
  for(const [section,key,value] of [
    ['','observed','2026-02-29T00:00:00.000Z'],['','released',1],
    ['batch','public',2],['intake','examined',-1],['official','day','2026-03-01'],
    ['official','day','2026-02-29'],['official','active',2**53],['official','active',{valueOf:()=>0}],
    ['reading','withResults',12],['reading','withResults',0],['reading','boards',8],
    ['reading','back',Number.MAX_SAFE_INTEGER],['queue','screened',329],
    ['queue','day','2026-01-00'],['queue','providers',201],['queue','providers',0],
    ['queue','paused','23'],['queue','deferred',null]
  ]){
    const row=sample()
    const target=section?row[section]:row
    target[key]=value
    assert.throws(()=>recoverySnapshot(row))
  }
  const over=sample()
  Object.assign(over.queue,{proposed:201,deferred:26})
  assert.throws(()=>recoverySnapshot(over))
  const empty=sample()
  Object.assign(empty.queue,{proposed:0,providers:0,deferred:227})
  assert.deepEqual(recoverySnapshot(empty),empty)
})

async function listen(t,observe){
  const ip='127.0.0.1',probe=createServer()
  probe.listen(0,ip)
  await once(probe,'listening')
  const {port}=probe.address()
  const closed=once(probe,'close')
  probe.close()
  await closed
  const network={dns:ip,ip,allows:async peer=>peer===ip}
  const host=recoveryHost({network,port,observe})
  await host.listen()
  t.after(()=>host.close())
  return {network,read:(path,options)=>fetch(host.origin+path,options)}
}

test('only the owner can fetch the bounded screen and no method triggers a write',async t=>{
  let count=0
  const {network,read}=await listen(t,async()=>{count++;return sample()})
  for(const [path,type] of [
    ['/','text/html; charset=utf-8'],['/recovery.css','text/css; charset=utf-8'],
    ['/recovery.mjs','text/javascript; charset=utf-8'],['/favicon.png','image/png']
  ]){
    const res=await read(path)
    assert.equal(res.status,200)
    assert.equal(res.headers.get('content-type'),type)
    assert.match(res.headers.get('cache-control'),/no-store/)
    assert.match(res.headers.get('content-security-policy'),/connect-src 'self'/)
    assert.match(res.headers.get('x-robots-tag'),/noindex/)
    assert((await res.arrayBuffer()).byteLength>0)
  }
  const api='/api/recovery'
  assert.equal((await read(api,{method:'POST'})).status,405)
  assert.equal((await read(api,{headers:{origin:'https://example.test'}})).status,403)
  for(const path of ['/api/live','/api/run','/recovery-host.mjs',api+'?link=hidden'])
    assert.equal((await read(path)).status,404)
  assert.equal(count,0)
  assert.deepEqual(await (await read(api)).json(),sample())
  network.allows=async()=>false
  assert.equal((await read(api)).status,403)
  assert.equal((await read('/')).status,403)
  network.allows=async()=>{throw Error('expired device')}
  const error=await read(api)
  assert.equal(error.status,503)
  assert.equal(await error.text(),'')
  assert.equal(count,1)
})

test('observer failures leak no evidence and allow a fresh attempt',async t=>{
  let count=0
  const {read}=await listen(t,()=>{
    if(++count===1)throw Error('hidden details')
    if(count===2)return {...sample(),intake:{accepted:'hidden details'}}
    if(count===3)return {...sample(),comparison:{...compared().comparison,tested:1,ids:['private']}}
    if(count===4)return compared()
    return sample()
  })
  for(let i=0;i<3;i++){
    const res=await read('/api/recovery')
    assert.equal(res.status,503)
    assert.equal(await res.text(),'')
  }
  assert.deepEqual(await (await read('/api/recovery')).json(),compared())
  assert.deepEqual(await (await read('/api/recovery')).json(),sample())
})

test('simultaneous views share a read, not an identity decision or a stale result',async t=>{
  const first=Promise.withResolvers(),both=Promise.withResolvers()
  let probes=0,reads=0
  const {network,read}=await listen(t,async()=>{
    reads++
    await first.promise
    return sample()
  })
  network.allows=async()=>{
    if(++probes===2)both.resolve()
    return true
  }
  const loading=Promise.all([read('/api/recovery'),read('/api/recovery')])
  await both.promise
  setImmediate(first.resolve)
  for(const res of await loading)assert.deepEqual(await res.json(),sample())
  assert.equal(reads,1)
  assert.deepEqual(await (await read('/api/recovery')).json(),sample())
  assert.equal(probes,3)
  assert.equal(reads,2)
})
