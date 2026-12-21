import {after,before,test} from 'node:test'
import assert from 'node:assert/strict'
import {registerHooks} from 'node:module'
import {setImmediate as flush} from 'node:timers/promises'
import {fileURLToPath} from 'node:url'
import {providerBudget} from '../intake/provider-budget.mjs'
import {meteredReader} from '../intake/provider-round.mjs'
import {boardEndpoints,greenhouseProfile} from '../intake/boards.mjs'
import {boardTransport,boundedClock} from '../intake/board-work.mjs'

const origin='https://portal.example',url=origin+'/private?key=hidden'
const provider='orchid',at=1_800_000_000_000
const stopped={code:'PROVIDER_STOPPED'},exhausted={code:'BUDGET_EXHAUSTED'}
const aborted={name:'AbortError'}
const parseRetryAfter=(value,time)=>value==null?null:time+Number(value)*1000
const raw=(status=200,headers={})=>({status,headers,body:Buffer.from('synthetic')})
const ok=()=>new Response('synthetic')

function fixture(overrides={}){
  const sends=[],stops=[],events=[]
  const budget=overrides.budget??providerBudget({maxRequests:30,minDelayMs:0})
  const options={provider,clock:()=>at,parseRetryAfter,budget,
    onStop:event=>stops.push(event),onRequest:event=>events.push(event),...overrides}
  const meter=meteredReader({...options,
    request:(url,init)=>{sends.push({url,init});return (options.request??ok)(url,init)},
    transport:(url,init)=>{sends.push({url,init});return options.transport?options.transport(url,init):raw()}})
  return {meter,sends,stops,events,budget}
}

for(const method of ['request','transport']){
  test(method+' refuses HTTP holds once, including successful challenge responses',async()=>{
    for(const [status,headers={}] of [[401],[403],[429,{'Retry-After':'120'}],[503],
      [200,{'rETry-aFter':'90'}],[200,{'Retry-After':''}],[200,{'CF-Mitigated':'challenge'}],
      [200,{'X-Robots-Tag':'noindex'}],[200,{'Content-Signal':'search=no'}],[200,{'RateLimit-Remaining':'0'}]]){
      const response=method==='request'?new Response('not a listing',{status,headers}):raw(status,headers)
      const {meter,sends,stops,events,budget}=fixture({[method]:()=>response})
      await assert.rejects(meter[method](url),stopped)
      assert.equal(meter.stopped(),true)
      await assert.rejects(meter.request('https://different.example/robots.txt'),stopped)
      await assert.rejects(meter.transport(url),stopped)
      assert.equal(sends.length,1)
      assert.deepEqual(events,[{provider,start:at,end:at,status,policy:false}])
      const seconds=new Headers(headers).get('retry-after')
      assert.deepEqual(stops,[{provider,origin,at,status,notBefore:parseRetryAfter(seconds,at)}])
      if(method==='request')assert.equal(response.bodyUsed,true)
      assert.equal(budget.summary().denied,1)
      assert.equal(budget.summary().sent,1)
    }
  })

  test(method+' forwards cancellation, discards late answers and closes this portal',async()=>{
    const lease=new AbortController(),caller=new AbortController()
    const gate=Promise.withResolvers()
    const response=method==='request'?ok():raw()
    const {meter,sends,events}=fixture({signal:lease.signal,[method]:()=>gate.promise})
    const init=Object.freeze({signal:caller.signal,timeoutMs:8000,redirect:'error'})
    const reading=meter[method](url,init)
    await flush()
    lease.abort()
    gate.resolve(response)
    await assert.rejects(reading,aborted)
    assert.equal(sends[0].init.signal.aborted,true)
    assert.equal(caller.signal.aborted,false)
    assert.equal(sends[0].init.timeoutMs,8000)
    assert.equal(meter.stopped(),true)
    if(method==='request')assert.equal(response.bodyUsed,true)
    assert.equal(events.length,1)
  })
}

test('a raw redirect cannot lose its denial when normalized for the budget',async()=>{
  const {meter,stops}=fixture({transport:()=>({...raw(),redirected:true})})
  await assert.rejects(meter.transport(url),stopped)
  assert.deepEqual(stops,[{provider,origin,at,status:200,notBefore:null}])
})

test('a failed writer remains explicit even when cancelling the refused body also fails',async()=>{
  const writes=[]
  const body=new ReadableStream({cancel(){throw Error('private cancellation failure')}})
  const {meter,events}=fixture({request:()=>new Response(body,{status:403}),onStop:event=>{
    writes.push(event)
    throw Error('private storage failure')
  }})
  await assert.rejects(meter.request(url),/Cannot persist provider stop/)
  assert.deepEqual(writes,[{provider,origin,at,status:403,notBefore:null}])
  assert.deepEqual(events,[{provider,start:at,end:at,status:403,policy:false}])
  assert.equal(meter.stopped(),true)
})

test('a failing request observer cannot duplicate a denial or invent a second request',async()=>{
  const recorded=[]
  const {meter,stops}=fixture({transport:()=>raw(503),onRequest:event=>{
    recorded.push(event)
    throw Error('private observer failure')
  }})
  await assert.rejects(meter.transport(url))
  assert.deepEqual(recorded,[{provider,start:at,end:at,status:503,policy:false}])
  assert.deepEqual(stops,[{provider,origin,at,status:503,notBefore:null}])
})

test('both adapters share ten sends per portal, including robots, under contention',async()=>{
  const {meter,sends,events,stops,budget}=fixture()
  const pending=Array.from({length:14},(_,i)=>i%2?meter.transport(url):meter.request(i?url:origin+'/robots.txt'))
  const settled=await Promise.allSettled(pending)
  assert.deepEqual(settled.map(row=>row.reason?.code??row.status),
    [...Array(10).fill('fulfilled'),...Array(4).fill(exhausted.code)])
  assert.equal(meter.stopped(),true)
  await assert.rejects(meter.transport(url),exhausted)
  assert.equal(sends.length,10)
  assert.equal(events.length,10)
  assert.equal(events.filter(r=>r.policy).length,1)
  assert.equal(stops.length,0)
  assert.equal(budget.summary().sent,10)
  assert.equal(budget.summary().peak,1)
  // Reaching a local cap is not a provider refusal.
  await fixture({budget}).meter.request(url)
  assert.equal(budget.summary().sent,11)
})

test('the batch may grant fewer than ten sends and successful answers stay untouched',async()=>{
  const a=ok(),b=raw()
  const budget=providerBudget({maxRequests:2,minDelayMs:0})
  const {meter,events,stops}=fixture({budget,request:()=>a,transport:()=>b})
  assert.equal(await meter.request(url),a)
  assert.equal(a.bodyUsed,false)
  assert.equal(await meter.transport(url),b)
  await assert.rejects(meter.request(url),exhausted)
  assert.equal(meter.stopped(),true)
  assert.equal(events.length,2)
  assert.equal(stops.length,0)
  assert.equal(budget.summary().remaining,0)
})

test('a provider or origin closure prevents queued sends but unrelated work continues',async()=>{
  const {meter,budget,stops}=fixture({request:()=>new Response('',{status:401})})
  const byOrigin=fixture({budget,provider:'other'}),byProvider=fixture({budget})
  const independent=fixture({budget,provider:'different'})
  await Promise.all([assert.rejects(meter.request(url),stopped),
    assert.rejects(byOrigin.meter.transport(url),stopped),
    assert.rejects(byProvider.meter.request('https://another.example/'),stopped),
    independent.meter.transport('https://independent.example/')])
  assert.equal(byOrigin.sends.length+byProvider.sends.length,0)
  assert.equal(byOrigin.stops.length+byProvider.stops.length,0)
  assert.equal(stops.length,1)
  assert.equal(independent.events.length,1)
  assert.equal(budget.summary().sent,2)
})

test('a hold arriving during pacing vetoes the transport without a second event',async()=>{
  let time=0,available=true
  const budget=providerBudget({maxRequests:3,now:()=>time,sleep:ms=>{time+=ms;available=false}})
  const {meter,sends,stops,events}=fixture({budget,allowed:()=>available})
  await meter.transport(url)
  await assert.rejects(meter.request(url),stopped)
  available=true
  await assert.rejects(meter.request(url),stopped)
  assert.equal(time,3000)
  assert.equal(sends.length,1)
  assert.equal(events.length,1)
  assert.equal(stops.length,0)
  // The shared scheduler counts dispatches, including this last-moment veto.
  assert.equal(budget.summary().sent,2)
})

test('preflight and queued cancellation release the reservation without events',async()=>{
  const budget=providerBudget({maxRequests:2,maxParallel:1,minDelayMs:0})
  const gate=Promise.withResolvers(),caller=new AbortController()
  const running=fixture({budget,provider:'other',request:()=>gate.promise}).meter.request(url)
  const early=fixture({budget,signal:AbortSignal.abort()}),waiting=fixture({budget})
  assert.equal(early.meter.stopped(),true)
  await assert.rejects(early.meter.request(url),aborted)
  const pending=waiting.meter.transport(url,{signal:caller.signal})
  await flush()
  assert.equal(budget.summary().queued,1)
  caller.abort()
  await assert.rejects(pending,aborted)
  gate.resolve(ok())
  await running
  for(const f of [early,waiting]){
    assert.equal(f.meter.stopped(),true)
    assert.equal(f.sends.length+f.events.length+f.stops.length,0)
  }
  assert.equal(budget.summary().remaining,1)
})

test('transport errors report one failed policy attempt, close both keys and hide the URL',async()=>{
  for(const method of ['request','transport']){
    const reject=()=>{throw Error('private: '+url)}
    for(const send of [reject,async()=>reject()]){
      const {meter,events,stops,sends,budget}=fixture({[method]:send})
      await assert.rejects(meter[method](origin+'/robots.txt'),{code:'REQUEST_FAILED',message:'Provider read failed'})
      await assert.rejects(meter.request(url),stopped)
      await assert.rejects(meter.transport(url),stopped)
      assert.equal(sends.length,1)
      assert.equal(budget.summary().failed,1)
      assert.deepEqual(stops,[{provider,origin,at,status:null,notBefore:null}])
      assert.deepEqual(events,[{provider,start:at,end:at,status:null,policy:true}])
    }
  }
})

test('a malformed reply cannot put unvalidated data into stop and request events',async()=>{
  const {meter,events,stops}=fixture({transport:()=>raw('private')})
  await assert.rejects(meter.transport(url),{code:'REQUEST_FAILED'})
  assert.deepEqual(stops,[{provider,origin,at,status:null,notBefore:null}])
  assert.deepEqual(events,[{provider,start:at,end:at,status:null,policy:false}])
})

test('rate limits retain the reader minimum and longer waits, even with a broken parser',async()=>{
  for(const [status,value,parser,notBefore] of [
    [429,null,parseRetryAfter,at+60000],[429,'5',parseRetryAfter,at+60000],
    [429,'99',parseRetryAfter,at+99000],[429,'bad',()=>{throw Error()},at+60000],
    [503,'bad',()=>{throw Error()},null],[200,'bad',parseRetryAfter,null]]){
    const headers=new Headers()
    if(value!=null)headers.set('Retry-After',value)
    const {meter,events,stops}=fixture({parseRetryAfter:parser,transport:()=>raw(status,headers)})
    await assert.rejects(meter.transport(url),stopped)
    assert.deepEqual(stops,[{provider,origin,at,status,notBefore}])
    assert.equal(events.length,1)
  }
})

test('an observer failure closes the meter before another queued transport can send',async()=>{
  const {meter,sends,stops}=fixture({onRequest:async()=>{throw Error('private')}})
  await Promise.all([assert.rejects(meter.request(url),/Cannot record provider request/),
    assert.rejects(meter.transport(url),stopped)])
  assert.equal(sends.length,1)
  assert.equal(stops.length,0)
})

test('a late successful answer after caller cancellation cannot release another queued send',async()=>{
  const caller=new AbortController(),lease=new AbortController(),gate=Promise.withResolvers()
  const {meter,sends,events,budget}=fixture({request:()=>gate.promise,signal:lease.signal})
  const pending=Promise.all([assert.rejects(meter.request(url,{signal:caller.signal}),aborted),
    assert.rejects(meter.transport(url),stopped)])
  await flush()
  caller.abort()
  gate.resolve(ok())
  await pending
  assert.equal(lease.signal.aborted,false)
  assert.equal(sends[0].init.signal.aborted,true)
  assert.equal(sends.length,1)
  assert.equal(events.length,1)
  assert.equal(budget.summary().failed,1)
})

test('a late refusal still persists its deadline after cancellation',async()=>{
  const caller=new AbortController(),gate=Promise.withResolvers()
  const {meter,stops,events,budget}=fixture({transport:()=>gate.promise,signal:caller.signal})
  const pending=assert.rejects(meter.transport(url))
  await flush()
  caller.abort()
  gate.resolve(raw(429,{'Retry-After':'120'}))
  await pending
  assert.deepEqual(stops,[{provider,origin,at,status:429,notBefore:at+120000}])
  assert.equal(events.length,1)
  assert.equal(budget.summary().denied,1)
})

test('the real profile reader never parses a refused 200, even when it contains a valid profile',async()=>{
  let pulled=0,cancelled=0
  const stream=new ReadableStream({
    pull(controller){
      pulled++
      controller.enqueue(Buffer.from('{"name":"Orchid Company"}'))
      controller.close()
    },
    cancel(){cancelled++}
  },{highWaterMark:0})
  const blocked=new Response(stream,{headers:{'Content-Type':'application/json','Retry-After':'80'}})
  const f=fixture({request:url=>url.endsWith('/robots.txt')?new Response('User-agent: *\nAllow: /'):blocked})
  await assert.rejects(greenhouseProfile('orchid',{request:f.meter.request}),stopped)
  assert.equal(pulled,0)
  assert.equal(cancelled,1)
  assert.deepEqual(f.events.map(r=>r.policy),[true,false])
  assert.equal(f.stops[0].notBefore,at+80000)
  assert.ok(f.sends.every(({init})=>init.redirect==='error'&&init.credentials==='omit'))

  const allowed=fixture({request:url=>url.endsWith('/robots.txt')?
    new Response(null,{status:404}):Response.json({name:'Orchid Company'})})
  const profile=await greenhouseProfile('orchid',{request:allowed.meter.request})
  assert.equal(profile.name,'Orchid Company')
  assert.equal(allowed.events.length,2)

  const refused=fixture({request:()=>new Response('User-agent: *\nDisallow: /')})
  assert.equal(await greenhouseProfile('orchid',{request:refused.meter.request}),null)
  assert.equal(refused.sends.length,1)
})

test('the direct board reader sees neither a challenge body nor a partial listing',async()=>{
  const profile=origin+'/jobs'
  for(const kind of ['hold','cut','bodyError','ok']){
    let inspected=0,reads=0
    const holds=[]
    const listing=kind==='hold'?{status:200,headers:{'cF-MitigaTed':'challenge'},
      get body(){reads++;return Buffer.from('synthetic')}}:{...raw(),[kind]:true}
    const f=fixture({transport:url=>url===profile?listing:raw(404)})
    const reader=boardTransport({candidate:{ats:'breezy'},endpoints:{api:origin,profile,paths:['/jobs']},
      clock:boundedClock({now:()=>at}),transport:f.meter.transport,agent:'map',paused:()=>false,
      onHold:why=>holds.push(why),inspect(){inspected++;return true}})
    await reader.request(origin+'/robots.txt',{})
    if(kind==='ok'){
      assert.equal(await reader.request(profile,{}),listing)
      assert.equal(inspected,1)
      assert.deepEqual(holds,[])
    }else{
      await assert.rejects(reader.request(profile,{}),/requires review/)
      await assert.rejects(reader.request(profile,{}),/already stopped/)
      assert.equal(inspected,0)
      assert.deepEqual(holds,[kind==='hold'?'unavailable':'incomplete'])
    }
    assert.equal(reads,0)
    assert.equal(f.stops.length,kind==='hold'?1:0)
    assert.deepEqual(f.events.map(r=>r.policy),[true,false])
    assert.equal(f.sends[1].init.timeoutMs,10000)
    assert.equal(f.sends[1].init.maxBytes,10*1024*1024)
  }
})

test('an in-flight transport timeout retains a single failure hold without retrying',async()=>{
  for(const method of ['request','transport']){
    const timer=new AbortController()
    const {meter,stops,events,sends}=fixture({[method]:(url,{signal})=>{
      timer.abort(new DOMException('private','TimeoutError'))
      signal.throwIfAborted()
    }})
    await assert.rejects(meter[method](url,{signal:timer.signal}),{name:'TimeoutError'})
    await assert.rejects(meter.transport(url),stopped)
    assert.equal(sends.length,1)
    assert.deepEqual(stops,[{provider,origin,at,status:null,notBefore:null}])
    assert.deepEqual(events,[{provider,start:at,end:at,status:null,policy:false}])
  }
})

test('a stop at any of the ten positions closes a mixed queue without spending later slots',async()=>{
  for(const kind of [401,403,429,503,'wait','signal','error','timeout','cancel']){
    for(const first of ['request','transport']){
      for(let position=1;position<=10;position++){
        const control=new AbortController()
        let count=0
        const send=rawMode=>(url,{signal})=>{
          const stop=++count===position
          if(stop&&kind==='error')throw Error('private')
          if(stop&&kind==='timeout')control.abort(new DOMException('timeout','TimeoutError'))
          if(stop&&kind==='cancel')control.abort()
          signal.throwIfAborted()
          const status=stop&&typeof kind==='number'?kind:200
          const headers=stop&&kind==='wait'?{'Retry-After':'120'}:
            stop&&kind==='signal'?{'Content-Signal':'search=no'}:{}
          return rawMode?raw(status,headers):new Response('synthetic',{status,headers})
        }
        const {meter,events,stops,budget}=fixture({signal:control.signal,request:send(false),transport:send(true)})
        const methods=first==='request'?['request','transport']:['transport','request']
        const pending=Array.from({length:14},(_,i)=>meter[methods[i%2]](i%2?url:'https://second.example/'))
        const outcomes=await Promise.allSettled(pending)
        assert.ok(outcomes.slice(position-1).every(row=>row.status==='rejected'))
        assert.equal(count,position)
        assert.equal(events.length,position)
        assert.equal(stops.length,kind==='cancel'?0:1)
        assert.equal(budget.summary().sent,position)
        assert.equal(meter.stopped(),true)
        await fixture({budget,provider:'iris'}).meter.request('https://iris.example/')
        assert.equal(budget.summary().sent,position+1)
      }
    }
  }
})

// Exercise collectRound's real plan, budget and wave handling. Only this
// import resolves the registry boundaries to synthetic in-memory answers.
const root=new URL('../.qa/synthetic-round/',import.meta.url)
const moduleURL=new URL('../intake/provider-round.mjs?round-test',import.meta.url).href
let hooks,collectRound
before(async()=>{
  const adapters=new Set(['./registry.mjs','./reader.mjs',
    new URL('catalog/read-list.mjs',root).href,new URL('catalog/fetch.mjs',root).href])
  hooks=registerHooks({resolve(name,context,next){
    if(context.parentURL===moduleURL&&adapters.has(name))return {url:import.meta.url,shortCircuit:true}
    return next(name,context)
  }})
  collectRound=(await import(moduleURL)).collectRound
})
after(()=>hooks.deregister())

const hosts={greenhouse:'job-boards.greenhouse.io',lever:'jobs.lever.co',
  ashby:'jobs.ashbyhq.com',workable:'apply.workable.com'}
function candidate(url){
  const {hostname,pathname}=new URL(url)
  const ats=Object.keys(hosts).find(id=>hosts[id]===hostname)
  return {ats,board:pathname.slice(1),region:['greenhouse','lever'].includes(ats)?'us':null}
}
export const registry=async()=>({candidate})
export const registryBoardKey=row=>['board',row.ats,row.region,row.board].join('\n')
export {parseRetryAfter}
export const networkTransport=async url=>url.endsWith('/robots.txt')?raw(200,{'Retry-After':'75'}):raw()
export const registryReader=async(root,options)=>(url,row,context)=>
  options.eligibility.collect(options,url,row,context)
const source=(ats,slug)=>{
  const url='https://'+hosts[ats]+'/'+slug
  return {url,key:registryBoardKey(candidate(url))}
}
const one=source('greenhouse','orchid'),two=source('lever','iris')
const again=source('greenhouse','rose'),third=source('ashby','daisy')
const reading=url=>({url,key:registryBoardKey(candidate(url)),cards:[{}]})

function round(waves,overrides={}){
  const starts=[],writes=[],events=[],results=[],checks=[]
  const policy={assertCurrent(){},requireCandidates:async rows=>checks.push(rows.map(r=>r.key)),
    async collect({request},url){
      await request(url)
      return reading(url)
    }}
  const options={registryRoot:fileURLToPath(root),policy,waves,sources:waves.flat(),maxRequests:30,
    allowed:()=>true,onStop:event=>writes.push(event),onRequest:event=>events.push(event),
    onBegin:info=>starts.push(info),onResult:(info,data)=>results.push({info,data}),request:ok,...overrides}
  return {run:()=>collectRound(options),starts,writes,events,results,policy,checks}
}

test('a held provider is skipped in later waves while independent providers finish',async()=>{
  const f=round([[one,two],[again,third]],{request:url=>url===one.url?
    new Response('private',{headers:{'CF-Mitigated':'challenge'}}):ok()})
  f.policy.collect=async({request},url)=>{
    // Even a reader that swallows a refusal cannot make a publishable row.
    await request(url).catch(()=>{})
    return reading(url)
  }
  const {results,summary}=await f.run()
  assert.deepEqual(results.map(r=>r.reason),['suspended','complete','suspended','complete'])
  assert.deepEqual(f.results.filter(r=>r.data).map(r=>r.data.key).sort(),[two.key,third.key].sort())
  assert.equal(f.writes.length,1)
  assert.equal(f.events.length,3)
  assert.equal(summary.sent,3)
  assert.equal(summary.denied,1)
  assert.equal(f.checks.length,2)
})

test('an explicit cooldown and the reader hold are a single stop with the original deadline',async()=>{
  const f=round([[one]])
  f.policy.collect=async({cooldowns},url,row,{onHold})=>{
    cooldowns.hold('boards-api.greenhouse.io',at+90000)
    onHold('blocked')
    return reading(url)
  }
  await f.run()
  assert.equal(f.writes.length,1)
  assert.equal(f.writes[0].notBefore,at+90000)
  assert.equal(f.results[0].data,null)
})

test('a cooldown on its own vetoes the current result even when a reader returns data',async()=>{
  const f=round([[one]])
  f.policy.collect=async({cooldowns},url)=>{
    cooldowns.hold('boards-api.greenhouse.io',at+90000)
    return reading(url)
  }
  await f.run()
  assert.equal(f.writes.length,1)
  assert.equal(f.results[0].data,null)
})

test('a late persistence failure invalidates the entire wave before any result checkpoint',async()=>{
  const fast=Promise.withResolvers(),slow=Promise.withResolvers()
  let attempts=0
  const f=round([[one,two],[third]],{onStop:()=>{attempts++;throw Error('private storage')},
    request:url=>url===two.url?slow.promise:ok()})
  f.policy.collect=async({request},url)=>{
    await request(url)
    fast.resolve()
    return reading(url)
  }
  const done=assert.rejects(f.run(),/Cannot persist provider stop/)
  await fast.promise
  await flush()
  slow.resolve(new Response('private',{status:503}))
  await done
  assert.equal(attempts,1)
  assert.equal(f.events.length,2)
  assert.equal(f.results.length,0)
  assert.deepEqual(f.starts.map(r=>r.key),[one.key,two.key])
})

test('a cancellation between reading and checkpointing cannot admit a late success',async()=>{
  const control=new AbortController()
  const f=round([[one]],{signal:control.signal})
  f.policy.collect=async({request},url)=>{
    await request(url)
    control.abort()
    return reading(url)
  }
  await assert.rejects(f.run(),aborted)
  assert.equal(f.results.length,0)
})

test('unsuccessful and asynchronous stop writes abort explicitly even if the reader masks errors',async()=>{
  for(const write of [()=>false,async()=>{},async()=>{throw Error('private')}]){
    let attempts=0
    const f=round([[one],[two]],{request:()=>new Response('',{status:403}),onStop:()=>{attempts++;return write()}})
    f.policy.collect=async({request},url)=>{
      await request(url).catch(()=>{})
      return reading(url)
    }
    await assert.rejects(f.run(),/Cannot persist provider stop/)
    assert.equal(attempts,1)
    assert.equal(f.events.length,1)
    assert.equal(f.starts.length,1)
    assert.equal(f.results.length,0)
  }
  await flush()
})

test('a failed stop checkpoint cancels and drains its peer without a fictitious refusal',async()=>{
  const ready=Promise.withResolvers(),peer=Promise.withResolvers()
  let observed,attempts=0
  const f=round([[one,two],[third]],{onStop:()=>{attempts++;throw Error('private')},
    request:async(url,{signal})=>{
      if(url===one.url){
        await ready.promise
        return new Response('',{status:403})
      }
      observed=signal
      ready.resolve()
      await peer.promise
      signal.throwIfAborted()
      return ok()
    }})
  let settled=false
  const done=assert.rejects(f.run(),/Cannot persist provider stop/).then(()=>{settled=true})
  await ready.promise
  await flush()
  const cancelled=observed.aborted,early=settled
  peer.resolve()
  await done
  assert.equal(cancelled,true)
  assert.equal(early,false)
  assert.equal(attempts,1)
  assert.deepEqual(f.events.map(r=>r.status),[403,null])
  assert.equal(f.starts.length,2)
  assert.equal(f.results.length,0)
})

test('a reader refusal prevents further sends and survives a subsequent exception',async()=>{
  const f=round([[one],[again,two]])
  f.policy.collect=async(options,url,row,{onHold})=>{
    if(url===one.url){
      onHold('blocked')
      await options.request(url)
      throw Error('private')
    }
    if(url===again.url)throw Error('unexpected second read')
    return reading(url)
  }
  const {results}=await f.run()
  assert.deepEqual(results.map(r=>r.reason),['blocked','suspended','complete'])
  assert.equal(f.writes.length,1)
  assert.equal(f.events.length,0)
  assert.deepEqual(f.results.map(r=>Boolean(r.data)),[false,false,true])
})

test('an aborted batch or invalid plan cannot dispatch or checkpoint an earlier valid board',async()=>{
  for(const [waves,options] of [[[[one]],{signal:AbortSignal.abort()}],
    [[[one],[two,source('lever','other')]],{}],[[[one],[two]],{sources:[one,third]}],
    [[[one]],{sources:[one,two]}],[[[one]],{onRequest:null}]]){
    const f=round(waves,options)
    await assert.rejects(f.run(),options.signal?aborted:/Invalid collection plan/)
    assert.equal(f.starts.length+f.events.length+f.results.length,0)
  }
})

test('request and result checkpoint failures prevent any later wave',async()=>{
  const tracking=round([[one],[two]],{onRequest:async()=>{throw Error('private')}})
  await assert.rejects(tracking.run(),/Cannot record provider request/)
  assert.equal(tracking.results.length,0)
  assert.equal(tracking.starts.length,1)
  const staging=round([[one],[two]],{onResult:()=>{throw Error('checkpoint unavailable')}})
  await assert.rejects(staging.run(),/checkpoint unavailable/)
  assert.equal(staging.starts.length,1)
  assert.equal(staging.events.length,1)
})

test('the direct transport keeps the robots deadline and a swallowed refusal cannot expose cards',async()=>{
  const direct=source('workable','orchid')
  const f=round([[direct,two]])
  let inspected=0,policyReads=0,cardReads=0
  f.policy.collect=async({transport,request,cooldowns},url,row,{onHold})=>{
    if(row.ats!=='workable'){
      await request(url)
      return reading(url)
    }
    const endpoints=boardEndpoints(url,row)
    const guard=boardTransport({candidate:row,endpoints,transport,agent:'map',onHold,
      clock:boundedClock({now:()=>at}),inspect(){inspected++;return true},
      paused(){policyReads++;return false}})
    if(!cooldowns.get(new URL(endpoints.api).host))
      await guard.request(endpoints.api+'/robots.txt',{}).catch(()=>{})
    return {get cards(){cardReads++;return [{}]},url,key:direct.key}
  }
  const {results,summary}=await f.run()
  assert.deepEqual(results.map(r=>r.reason),['suspended','complete'])
  assert.equal(cardReads+inspected+policyReads,0)
  assert.equal(f.writes.length,1)
  const [stop]=f.writes
  assert.equal(stop.notBefore,stop.at+75000)
  assert.equal(stop.status,200)
  assert.equal(f.events.filter(r=>r.policy).length,1)
  assert.equal(summary.sent,2)
  assert.equal(summary.denied,1)
})

test('failure to persist a late refusal takes precedence over an earlier observer failure',async()=>{
  const peer=Promise.withResolvers(),ready=Promise.withResolvers()
  let writes=0
  const f=round([[one,two]],{request:async url=>{
    if(url===one.url){
      await ready.promise
      return ok()
    }
    ready.resolve()
    return peer.promise
  },onRequest:()=>{throw Error('private observer')},onStop:()=>{writes++;throw Error('private stop')}})
  const done=assert.rejects(f.run(),/Cannot persist provider stop/)
  await ready.promise
  await flush()
  peer.resolve(new Response('',{status:429}))
  await done
  assert.equal(writes,1)
  assert.equal(f.results.length,0)
})

test('a budget refusal, empty read and missing read all withhold the payload',async()=>{
  const f=round([[one,two],[again,third]],{maxRequests:1})
  f.policy.collect=async({request},url)=>{
    if(url===again.url)return {...reading(url),cards:[]}
    if(url===third.url)return null
    await request(url)
    return reading(url)
  }
  const {results,summary}=await f.run()
  assert.deepEqual(results.map(r=>r.reason),['complete','limit','empty','review'])
  assert.deepEqual(f.results.map(r=>Boolean(r.data)),[true,false,false,false])
  assert.equal(summary.sent,1)
  assert.equal(f.events.length,1)
  assert.equal(f.writes.length,0)
})

test('a timed-out lease cannot submit a late success or cancel a different provider',async t=>{
  const leases=[]
  t.mock.method(AbortSignal,'timeout',ms=>{
    const timer=new AbortController()
    leases.push({ms,timer})
    return timer.signal
  })
  const f=round([[one,two]])
  f.policy.collect=async(options,url)=>{
    if(url===one.url)leases[0].timer.abort(new DOMException('timeout','TimeoutError'))
    return reading(url)
  }
  const {results}=await f.run()
  assert.deepEqual(leases.map(r=>r.ms),[60000,60000])
  assert.deepEqual(results.map(r=>r.reason),['timeout','complete'])
  assert.deepEqual(f.results.map(r=>Boolean(r.data)),[false,true])
})

test('a later stop failure invalidates the batch even after an earlier provisional checkpoint',async()=>{
  const f=round([[one],[two],[third]],{request:url=>url===two.url?new Response('',{status:429}):ok(),
    onStop:()=>false})
  await assert.rejects(f.run(),/Cannot persist provider stop/)
  assert.deepEqual(f.results.map(r=>r.info.key),[one.key])
  assert.deepEqual(f.starts.map(r=>r.key),[one.key,two.key])
  assert.equal(f.checks.length,1)
})
