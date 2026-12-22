import {test} from 'node:test'
import assert from 'node:assert/strict'
import {generateKeyPairSync} from 'node:crypto'
import {EventEmitter} from 'node:events'
import {mkdtempSync,readdirSync,readFileSync,rmSync,statSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {setImmediate as drain} from 'node:timers/promises'
import {runInNewContext} from 'node:vm'
import {posters,responseCache} from '../cache.mjs'
import {checksum,inspectHead,namespace,transferSignal} from '../community-release.mjs'
import {boardTransport,boundedClock,listingWitness} from '../intake/board-work.mjs'
import {createDepot} from '../intake/depot.mjs'
import {publishBytes} from '../intake/publish.mjs'

const batch=(n,fn)=>Array.from({length:n},(_,i)=>fn(i))
const context={channel:'preview',base:'a'.repeat(24),build:'b'.repeat(64)}
const space=namespace(context)
const first={id:'1'.repeat(24),listed:102,sources:1,history:[],bytes:Buffer.alloc(64*1024,1)}
const second={id:'2'.repeat(24),listed:103,sources:2,history:[{id:first.id,listed:first.listed}],
  bytes:Buffer.alloc(96*1024,2)}

// Keep the real depot, signatures, conditional publication and read-back.
// Only the object service and the cold search check are synthetic.
function fixture(){
  const {privateKey,publicKey:key}=generateKeyPairSync('ed25519')
  const objects=new Map()
  let serial=0
  const client={
    async get(path){
      const item=objects.get(path)
      if(!item)return null
      return {statusCode:200,blob:{etag:item.etag,size:item.bytes.length},
        stream:new ReadableStream({start(c){c.enqueue(item.bytes);c.close()}})}
    },
    async put(path,bytes,options){
      const old=objects.get(path)
      if(options.ifMatch?options.ifMatch!==old?.etag:old&&!options.allowOverwrite)
        throw Object.assign(Error('Changed'),{code:'PRECONDITION_FAILED'})
      objects.set(path,{etag:String(++serial),bytes:Buffer.from(bytes)})
    }
  }
  const store=createDepot({token:'test',client})
  const check=(bytes,head)=>assert.equal(checksum(bytes),head.digest)
  const publish=(part,options)=>publishBytes({store,context,privateKey,apply:true,check,...part,...options})
  const read=()=>inspectHead({store,context,key})
  return {store,key,publish,read,objects}
}

test('parallel board reads isolate incomplete answers and reuse only their own verified listing',async()=>{
  const api='https://boards.test',calls={policy:0,listing:0,verified:0}
  await Promise.all(batch(24,async i=>{
    const path='/tenant'+i,profile=api+path,holds=[]
    const guard=boardTransport({candidate:{ats:'breezy'},endpoints:{api,profile,paths:[path]},
      clock:boundedClock({now:()=>0}),agent:'map',onHold:reason=>holds.push(reason),
      paused:()=>false,inspect(){calls.verified++;return true},async transport(url){
        if(url===api+'/robots.txt'){
          calls.policy++
          return {status:200,body:Buffer.alloc(0)}
        }
        calls.listing++
        return {status:200,body:Buffer.from(url),cut:i%3===0,bodyError:i%3===1}
      }})
    await guard.request(api+'/robots.txt',{})
    if(i%3===2){
      for(let j=0;j<2;j++)assert.equal((await guard.request(profile,{})).body.toString(),profile)
      assert.deepEqual(holds,[])
    }else{
      await assert.rejects(guard.request(profile,{}),/requires review/)
      await assert.rejects(guard.request(profile,{}),/already stopped/)
      assert.deepEqual(holds,['incomplete'])
    }
  }))
  assert.deepEqual(calls,{policy:24,listing:24,verified:8})
})

test('a duplicate collector row cannot hide a missing Workable posting at the 500-job limit',()=>{
  const jobs=batch(500,i=>({shortcode:'S'+i,title:'Engineer'}))
  const line={outcome:'live',board_name:'Studio',postings:jobs.length}
  const witness=listingWitness({ats:'workable'},{},()=>line)
  const body=Buffer.from(JSON.stringify({jobs}))
  assert.equal(witness.inspect('https://boards.test/studio',{status:200,body}),true)
  const received=jobs.map(job=>({posting_id:job.shortcode}))
  assert.equal(witness.covers(line,received),true)
  assert.equal(witness.covers(line,received.slice(0,-1)),false)
  received[received.length-1]={...received[0]}
  assert.equal(witness.covers(line,received),false)
})

test('oversized object metadata cancels every response before consuming any body',async t=>{
  const bodies=[]
  let pulls=0,cancels=0
  const store=createDepot({token:'test',client:{async get(path){
    const size=path.endsWith('/current')?8193:32*1024*1024+1
    const stream=new ReadableStream({
      pull(c){pulls++;c.close()},
      cancel(){cancels++}
    },{highWaterMark:0})
    bodies.push(stream)
    return {statusCode:200,blob:{etag:'test',size},stream}
  }}})
  t.after(()=>Promise.all(bodies.map(body=>body.cancel())))
  await Promise.all(batch(16,i=>assert.rejects(i%2?store.latest(space):store.load(space,'0'.repeat(64)),
    /Invalid object metadata/)))
  assert.equal(bodies.length,16)
  assert.equal(pulls,0)
  assert.equal(cancels,bodies.length)
})

test('eight writers race while readers pin the old release through activation',async()=>{
  const {store,publish,read,objects}=fixture()
  await publish(first)
  const gate=Promise.withResolvers()
  let checking=0
  const writers=Promise.allSettled(batch(8,()=>publish(second,{async check(bytes){
    assert.deepEqual(bytes,second.bytes)
    checking++
    await gate.promise
  }})))
  // All transport work is in memory. Drain microtasks, never wait on a wall clock.
  await drain()
  const readers=await Promise.all(batch(64,read))
  gate.resolve()
  const results=await writers
  assert.equal(checking,8)
  assert.equal(results.filter(r=>r.value?.status==='published').length,1)
  assert.equal(results.filter(r=>r.reason?.code==='PRECONDITION_FAILED').length,7)
  assert.equal(objects.size,3)
  const active=await read()
  assert.equal(active.head.digest,checksum(second.bytes))
  assert.equal(active.head.sequence,2)
  await Promise.all(readers.map(async({head})=>{
    assert.equal(head.sequence,1)
    assert.deepEqual(await store.load(head.namespace,head.digest),first.bytes)
  }))
  assert.equal((await publish(second)).status,'current')
  assert.deepEqual(await read(),active)
})

test('an identical retry cannot confirm a superseded release as current after verification',async()=>{
  const {publish,read}=fixture()
  await publish(first)
  const retry=publish(first,{async check(){await publish(second)}})
  const [result]=await Promise.allSettled([retry])
  const {head}=await read()
  assert.equal(head.sequence,2)
  if(result.status==='rejected'){
    assert.ok(result.reason.code==='PRECONDITION_FAILED'||/newer release/i.test(result.reason.message))
  }else{
    assert.equal(result.value.status,'current')
    assert.equal(result.value.sequence,head.sequence)
    assert.equal(result.value.digest,head.digest)
  }
})

// The origin is a CLI with no exported handlers. Run its actual functions
// without the entry point, replacing the dynamic HTTP import with a stub.
// Neither the real process nor a listening socket is available in this VM.
const origin=readFileSync(new URL('../community-origin.mjs',import.meta.url),'utf8')
function handlers(scope){
  const start=origin.indexOf('async function serve(')
  const end=origin.indexOf('\nif(!env.MAP_COMMUNITY_CHANNEL)')
  assert.ok(start>=0&&end>start,'Locate the origin handlers before CLI dispatch')
  const code=origin.slice(start,end).replace("import('./server.mjs')",'serverApi')
  return runInNewContext(code+'\n;({serve,supervise})',{
    env:{MAP_COMMUNITY_CHANNEL:context.channel},...scope
  },{filename:'community-origin.mjs',lineOffset:origin.slice(0,start).split('\n').length-1})
}

function replica(store,key){
  const workers=[],roots=new Set()
  const cluster={setupPrimary(){},fork(){
    const worker=Object.assign(new EventEmitter(),{
      send(packet){this.packet=packet},
      isDead(){return !!this.dead},
      isConnected(){return !this.dead&&!this.disconnected},
      disconnect(){this.disconnected=true}
    })
    worker.once('exit',()=>{worker.dead=true})
    workers.push(worker)
    return worker
  }}
  const {supervise}=handlers({cluster,process:new EventEmitter(),context:()=>context,
    releaseKey:()=>key,releaseStore:()=>store,inspectHead,transferSignal,
    join,tmpdir,console:{log(){},error(){}},
    mkdtempSync(prefix){
      const path=prefix+workers.length
      roots.add(path)
      return path
    },
    rmSync:path=>roots.delete(path),
    setTimeout:()=>({unref(){return this}}),clearTimeout(){}
  })
  return {start:supervise,workers,roots}
}

async function burst(worker){
  for(let i=0;i<128;i++)worker.emit('message',{check:true})
  await drain()
}

function markReady(worker){
  worker.emit('online')
  worker.emit('listening')
  return worker.packet
}

test('a cold outage, failed transfer and failed startup keep the baseline serving until listening',async()=>{
  const {publish,key,store}=fixture()
  await publish(first)
  let fault='pointer'
  const usage={heads:0,loads:0,bytes:0}
  const remote={
    async latest(...args){
      usage.heads++
      if(fault==='pointer')throw Error('Offline')
      return store.latest(...args)
    },
    async load(...args){
      usage.loads++
      if(fault==='object')throw Error('Object unavailable')
      const bytes=await store.load(...args)
      usage.bytes+=bytes.length
      return bytes
    }
  }
  const {start,workers,roots}=replica(remote,key)
  await start()
  const [base]=workers
  base.emit('online')
  assert.equal(base.packet.head,null)
  assert.equal(roots.size,0)
  base.emit('listening')
  fault='object'
  await burst(base)
  assert.equal(workers.length,1)
  assert.deepEqual(usage,{heads:2,loads:1,bytes:0})
  fault=null
  await burst(base)
  const failed=workers[1]
  failed.emit('online')
  await burst(base)
  assert.equal(usage.heads,3)
  failed.emit('exit',1)
  assert.equal(roots.size,0)
  assert.ok(base.isConnected())
  await burst(base)
  const next=workers[2]
  next.emit('online')
  assert.deepEqual(next.packet.bytes,first.bytes)
  assert.ok(base.isConnected())
  next.emit('listening')
  assert.ok(!base.isConnected())
  await burst(base)
  assert.equal(usage.heads,4)
  await burst(next)
  assert.equal(workers.length,3)
  assert.equal(roots.size,1)
  assert.deepEqual(usage,{heads:5,loads:3,bytes:2*first.bytes.length})
})

test('one stalled replica keeps the signed edition while another advances, then catches up',async t=>{
  const {publish,key,store}=fixture()
  await publish(first)
  const gate=Promise.withResolvers()
  let loads=0
  const fast=replica(store,key),slow=replica({...store,async load(...args){
    const bytes=await store.load(...args)
    if(++loads===2)await gate.promise
    return bytes
  }},key)
  await Promise.all([fast.start(),slow.start()])
  const [old]=slow.workers
  assert.equal(markReady(old).head.sequence,1)
  assert.equal(markReady(fast.workers[0]).head.sequence,1)
  await publish(second)
  // Model an SDK that delivers the bytes after the transfer was cancelled.
  const deadline=new AbortController()
  const clock=t.mock.method(AbortSignal,'timeout',()=>deadline.signal)
  await burst(old)
  await burst(old)
  assert.deepEqual(clock.mock.calls.map(call=>call.arguments[0]),[15000])
  clock.mock.restore()
  assert.equal(loads,2)
  await burst(fast.workers[0])
  const ready=markReady(fast.workers[1])
  assert.equal(ready.head.sequence,2)
  assert.deepEqual(ready.bytes,second.bytes)
  deadline.abort()
  gate.resolve()
  await drain()
  assert.ok(old.isConnected())
  assert.deepEqual(old.packet.bytes,first.bytes)
  assert.equal(slow.workers.length,1)
  await burst(old)
  const recovered=markReady(slow.workers[1])
  assert.equal(recovered.head.sequence,ready.head.sequence)
  assert.deepEqual(recovered.bytes,ready.bytes)
  assert.ok(!old.isConnected())
  assert.equal(slow.roots.size,2)
  old.emit('exit',0)
  assert.equal(slow.roots.size,1)
  assert.equal(loads,3)
})

test('seeing sequence 3 with unchanged bytes still prevents replay of sequence 2',async()=>{
  const {publish,key,store}=fixture()
  await publish(first)
  let replay,heads=0,loads=0
  const {start,workers}=replica({
    latest(...args){heads++;return replay??store.latest(...args)},
    load(...args){loads++;return store.load(...args)}
  },key)
  await start()
  const [active]=workers
  assert.equal(markReady(active).head.sequence,1)
  // Two legitimate artwork refreshes between checks restore the first digest.
  await publish({...first,bytes:Buffer.alloc(first.bytes.length,3)},{refresh:true})
  const stale=await store.latest(space)
  const restored=await publish(first,{refresh:true})
  assert.equal(restored.sequence,3)
  assert.equal(restored.digest,active.packet.head.digest)
  await burst(active)
  assert.equal(loads,1)
  replay=stale
  await burst(active)
  assert.equal(heads,3)
  assert.deepEqual({loads,workers:workers.length},{loads:1,workers:1})
})

async function traffic(onCheck=()=>{},env={MAP_COMMUNITY_CHANNEL:context.channel}){
  const server=Object.assign(new EventEmitter(),{listen(){}})
  let now=0,checks=0
  const process=Object.assign(new EventEmitter(),{
    argv:[],connected:true,send(message){if(message.check){checks++;onCheck(message)}}
  })
  const {serve}=handlers({env,process,Date:{now:()=>now},serverApi:{createMapServer:()=>server}})
  await serve({head:null})
  function request(method,url,event='finish'){
    const res=new EventEmitter()
    server.emit('request',{method,url},res)
    if(event)res.emit(event)
    return res
  }
  return {request,advance:ms=>{now+=ms},checks:()=>checks}
}

test('an active worker checks once per interval, never for assets or each search',async()=>{
  const {request,advance,checks}=await traffic()
  advance(119999)
  request('POST','/api/map')
  advance(1)
  request('GET','/map-assets/dictionary.json')
  assert.equal(checks(),0)
  for(let i=0;i<128;i++)request('POST','/api/places')
  assert.equal(checks(),1)
  advance(120000)
  request('GET','/map-version.json')
  assert.equal(checks(),2)
})

test('an expired replica checks once on 410, sharing the probe budget',async()=>{
  for(const enabled of [true,false]){
    const {request,advance,checks}=await traffic(undefined,{MAP_COMMUNITY_CHANNEL:'production',MAP_INTAKE_RECEIPTS:enabled?'1':'0'})
    const finish=(url,statusCode)=>{
      const res=request('POST',url,null)
      res.statusCode=statusCode
      res.emit('finish')
    }
    advance(7999)
    finish('/api/map',410)
    advance(1)
    finish('/api/map',200)
    finish('/api/places',410)
    assert.equal(checks(),0)
    for(let i=0;i<32;i++)finish('/api/map',410)
    request('GET','/map-version.json?sync=1')
    assert.equal(checks(),enabled?1:0)
    advance(8000)
    finish('/api/map',200)
    assert.equal(checks(),enabled?1:0)
    finish('/api/map',410)
    assert.equal(checks(),enabled?2:0)
  }
})

test('a publication probe shares one cooldown and never speeds up ordinary map traffic',async()=>{
  for(const enabled of [true,false]){
    const {request,advance,checks}=await traffic(undefined,{MAP_COMMUNITY_CHANNEL:'production',MAP_INTAKE_RECEIPTS:enabled?'1':'0'})
    advance(8000)
    request('GET','/map-version.json')
    request('GET','/map-version.json?sync=1&x')
    request('GET','/map-version.json?sync=1','close')
    assert.equal(checks(),0)
    const late=request('GET','/map-version.json?sync=1',null)
    for(let i=0;i<80;i++)request('GET','/map-version.json?sync=1')
    late.emit('finish')
    assert.equal(checks(),enabled?1:0)
    advance(7999)
    request('GET','/map-version.json?sync=1')
    assert.equal(checks(),enabled?1:0)
    advance(1)
    request('GET','/map-version.json?sync=1')
    advance(100000)
    request('GET','/api/map')
    assert.equal(checks(),enabled?2:0)
  }
})

test('a disconnected first request cannot starve completed searches of release checks',async()=>{
  const {request,advance,checks}=await traffic()
  for(let interval=0;interval<3;interval++){
    advance(120000)
    request('GET','/map-version.json','close')
    for(let i=0;i<128;i++)request('POST','/api/map')
  }
  assert.equal(checks(),3)
})

test('late completions cannot trigger two metadata reads within the same interval',async()=>{
  const {key,store}=fixture()
  let reads=0
  const {start,workers}=replica({...store,latest(...args){reads++;return store.latest(...args)}},key)
  await start()
  const [base]=workers
  assert.equal(markReady(base).head,null)
  assert.equal(reads,1)
  const {request,advance}=await traffic(message=>base.emit('message',message))
  advance(120000)
  const delayed=request('POST','/api/map',null)
  advance(120000)
  request('GET','/map-version.json')
  await drain()
  delayed.emit('finish')
  await drain()
  assert.equal(reads-1,1)
})

test('a late response from the retiring worker cannot replace a recovered search in its successor',async()=>{
  const usage={miss:0,join:0,hit:0,encoded:0}
  const cache=()=>responseCache(192,12*1024*1024,event=>usage[event]++,body=>usage.encoded+=body.length)
  const old=cache(),gate=Promise.withResolvers()
  const clients=batch(128,()=>({destroyed:false}))
  const draining=Promise.all(clients.map(client=>old('query',client,async cancelled=>{
    await gate.promise
    assert.equal(cancelled(),false)
    return first.bytes
  })))
  for(const client of clients.slice(0,64))client.destroyed=true
  const next=cache(),offline=Error('Search unavailable')
  const failed=await Promise.allSettled(batch(128,()=>next('query',{},()=>{throw offline})))
  assert.ok(failed.every(r=>r.reason===offline))
  const recovered=await Promise.all(batch(128,()=>next('query',{},()=>second.bytes)))
  gate.resolve()
  const previous=await draining
  assert.ok(previous.every(bytes=>bytes===previous[0]))
  assert.ok(recovered.every(bytes=>bytes===recovered[0]))
  assert.deepEqual(previous[0],first.bytes)
  assert.deepEqual(recovered[0],second.bytes)
  assert.equal(await next('query',{},assert.fail),recovered[0])
  assert.deepEqual(usage,{miss:3,join:381,hit:1,encoded:first.bytes.length+second.bytes.length})
})

test('the 12 MiB response budget evicts by bytes before reaching 192 entries',async()=>{
  let created=0
  const read=responseCache(192,12*1024*1024)
  const load=()=>{created++;return Buffer.alloc(96*1024)}
  for(let i=0;i<128;i++)await read(i,{},load)
  await read(0,{},assert.fail)
  await read(128,{},load)
  await read(0,{},assert.fail)
  await read(1,{},load)
  assert.equal(created,130)
})

test('overlapping poster workers respect one directory budget even when old renders finish last',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'map-cache-test-'))
  t.after(()=>rmSync(dir,{force:true,recursive:true}))
  const size=16*1024,limit=4*size
  const used=()=>readdirSync(dir).reduce((sum,name)=>sum+statSync(join(dir,name)).size,0)
  const gate=Promise.withResolvers()
  let renders=0
  async function wave(cache,revision,wait){
    const jobs=batch(64,i=>cache('poster'+i%4,async()=>{
      renders++
      await wait
      return Buffer.alloc(size,revision)
    }))
    await assert.rejects(cache('extra',assert.fail),{status:429})
    const results=await Promise.all(jobs)
    assert.equal(results.filter(r=>r.status==='MISS').length,4)
    assert.equal(results.filter(r=>r.status==='JOIN').length,60)
    assert.ok(results.every(r=>r.bytes[0]===revision))
  }
  // Both workers index the same empty directory before either writes.
  const draining=wave(posters(dir,'old',limit),1,gate.promise)
  await wave(posters(dir,'new',limit),2)
  assert.equal(used(),limit)
  gate.resolve()
  await draining
  assert.equal(renders,8)
  const total=used()
  assert.ok(total<=limit,'Stored '+total+' bytes for a '+limit+' byte directory budget')
})
