import {test} from 'node:test'
import assert from 'node:assert/strict'
import {getEventListeners} from 'node:events'
import {setImmediate as flush} from 'node:timers/promises'
import {providerBudget} from '../intake/provider-budget.mjs'

// Only synthetic origins, controlled clocks and in-memory Fetch responses.
const first={provider:'orchid',origin:'https://one.example'}
const byProvider={...first,origin:'https://two.example'}
const byOrigin={...first,provider:'iris'}
const other={provider:'iris',origin:byProvider.origin}
const ok=()=>new Response('listing')
const exhausted={code:'BUDGET_EXHAUSTED'}
const stopped={code:'PROVIDER_STOPPED'}
const aborted={name:'AbortError'}

function clock(){
  let time=0
  const waits=[]
  return {now:()=>time,advance:ms=>{time+=ms},waits,sleep:async ms=>{waits.push(ms);time+=ms}}
}

test('one slot covers one send, passing the signal and original unread response through',async()=>{
  const {request,summary}=providerBudget({maxRequests:1})
  const {signal}=new AbortController(),reply=ok()
  const gate=Promise.withResolvers()
  let calls=0
  const pending=request({...first,signal},async value=>{
    calls++
    assert.equal(value,signal)
    await gate.promise
    return reply
  })
  await assert.rejects(request(other,()=>{calls++}),exhausted)
  await flush()
  assert.equal(summary().active,1)
  assert.equal(summary().remaining,0)
  gate.resolve()
  assert.equal(await pending,reply)
  assert.equal(reply.bodyUsed,false)
  assert.equal(await reply.text(),'listing')
  await assert.rejects(request(other,()=>{calls++}),exhausted)
  assert.equal(calls,1)
  assert.equal(summary().sent,1)
  assert.equal(summary().active,0)
})

test('space reads from response completion, honoring the longer delay on either key',async()=>{
  const time=clock(),starts=[]
  const {request}=providerBudget({maxRequests:5,now:time.now,sleep:time.sleep})
  async function send(){
    starts.push(time.now())
    time.advance(200)
    return ok()
  }
  await request(first,send)
  await request({...byProvider,delayMs:5000},send)
  await request(byOrigin,send)
  await request({...other,delayMs:7000},send)
  await request(first,send)
  assert.deepEqual(starts,[0,5200,5400,12600,12800])
  assert.deepEqual(time.waits,[5000,7000])
})

test('a denial stops both identities including queued requests, with no retry or body read',async()=>{
  const {request,summary}=providerBudget({maxRequests:4})
  const gate=Promise.withResolvers()
  let calls=0
  const send=()=>{calls++;return ok()}
  const denied=request(first,()=>gate.promise)
  const pending=[byProvider,byOrigin].map(key=>assert.rejects(request(key,send),stopped))
  await flush()
  assert.equal(calls,0)
  const response=new Response('not public',{status:429})
  gate.resolve(response)
  assert.equal(await denied,response)
  assert.equal(response.bodyUsed,false)
  await Promise.all(pending)
  await request(other,send)
  assert.equal(calls,1)
  assert.equal(summary().sent,2)
  assert.equal(summary().remaining,2)
  assert.equal(summary().denied,1)
})

test('validate the finite pass and each read before allocating capacity',async()=>{
  for(const maxRequests of [undefined,null,0,-1,1.5,NaN,Infinity,'1',301])
    assert.throws(()=>providerBudget({maxRequests}),TypeError)
  for(const maxParallel of [0,5,'2',-1,1.5,Infinity])
    assert.throws(()=>providerBudget({maxRequests:2,maxParallel}),TypeError)
  for(const option of [{now:0},{sleep:null},{minDelayMs:-1},{minDelayMs:NaN},{minDelayMs:2**31}])
    assert.throws(()=>providerBudget({maxRequests:2,...option}),TypeError)
  const {request,summary}=providerBudget({maxRequests:300,maxParallel:4,minDelayMs:0})
  const before=summary()
  let calls=0
  const send=()=>{calls++;return ok()}
  for(const provider of ['',null,1,'bad key','a/b','board\nats','https://private.example','x'.repeat(65)])
    await assert.rejects(request({...first,provider},send),TypeError)
  for(const origin of ['',null,{},'one.example','http://one.example','file:///private','https://','https://.',
    'https://user:pass@one.example','https://@one.example','https://one.example/path','https://one.example?',
    'https://one.example#','https://one.example\\path','https://one.example\n','https://one.example:65536'])
    await assert.rejects(request({...first,origin},send),TypeError)
  for(const delayMs of [null,'3000',1.5,-1,NaN,Infinity,2**31])
    await assert.rejects(request({...first,delayMs},send),TypeError)
  await assert.rejects(request({...first,signal:{}},send),TypeError)
  await assert.rejects(request(first,null),TypeError)
  assert.equal(calls,0)
  assert.deepEqual(summary(),before)
})

test('apply the default floor and retain bigger gaps across tenants without adding waits',async()=>{
  const time=clock(),starts=[]
  const {request}=providerBudget({maxRequests:6,now:time.now,sleep:time.sleep})
  const send=()=>{starts.push(time.now());return ok()}
  await request(first,send)
  time.advance(700)
  await request(byOrigin,send)
  await request({...other,delayMs:8000},send)
  await request(byProvider,send)
  await request(first,send)
  await request({...byOrigin,delayMs:100},send)
  assert.deepEqual(starts,[0,3000,11000,19000,22000,25000])
  assert.deepEqual(time.waits,[2300,8000,8000,3000,3000])
})

test('global concurrency, provider exclusion and origin exclusion are independent',async()=>{
  const {request,summary}=providerBudget({maxRequests:5,minDelayMs:0})
  const third={provider:'aster',origin:'https://three.example'}
  const keys=[first,byProvider,byOrigin,other,third]
  const gates=keys.map(()=>Promise.withResolvers()),starts=[]
  const runs=keys.map((key,i)=>request(key,async()=>{
    starts.push(i)
    await gates[i].promise
    return ok()
  }))
  await flush()
  assert.deepEqual(starts,[0,3])
  assert.equal(summary().queued,3)
  assert.equal(summary().remaining,0)
  gates[0].resolve()
  await flush()
  assert.deepEqual(starts,[0,3,4])
  gates[3].resolve()
  gates[4].resolve()
  await flush()
  assert.deepEqual(starts,[0,3,4,1,2])
  gates[1].resolve()
  gates[2].resolve()
  await Promise.all(runs)
  assert.equal(summary().active,0)
  assert.equal(summary().peak,2)
  assert.equal(summary().sent,5)
})

test('a pacing wait leaves the single global slot free without yielding either key',async()=>{
  const time=clock(),gate=Promise.withResolvers(),starts=[]
  const {request,summary}=providerBudget({maxRequests:5,maxParallel:1,now:time.now,sleep:async ms=>{
    await gate.promise
    time.advance(ms)
  }})
  const read=(key,label)=>request(key,()=>{starts.push(label);return ok()})
  await read(first,'initial')
  const runs=[read(first,'delayed'),read(byProvider,'same provider'),read(byOrigin,'same origin'),
    read(other,'independent')]
  await flush()
  assert.deepEqual(starts,['initial','independent'])
  assert.equal(summary().active,0)
  assert.equal(summary().queued,3)
  gate.resolve()
  await Promise.all(runs)
  assert.deepEqual(starts,['initial','independent','delayed','same provider','same origin'])
  assert.equal(summary().peak,1)
})

test('preflight and queued aborts release capacity, including a falsy abort reason',async()=>{
  const {request,summary}=providerBudget({maxRequests:2,maxParallel:1})
  const gate=Promise.withResolvers()
  let calls=0
  const send=()=>{calls++;return ok()}
  await assert.rejects(request({...first,signal:AbortSignal.abort()},send),aborted)
  const running=request(first,()=>gate.promise)
  const controller=new AbortController()
  const pending=request({...other,signal:controller.signal},send)
  await flush()
  assert.equal(summary().queued,1)
  assert.equal(summary().remaining,0)
  controller.abort(null)
  const reason=await Promise.race([pending.catch(error=>error),flush().then(()=>'still queued')])
  assert.equal(reason,null)
  assert.equal(getEventListeners(controller.signal,'abort').length,0)
  assert.equal(summary().remaining,1)
  assert.equal(calls,0)
  gate.resolve(ok())
  await running
  await request(other,send)
  assert.equal(calls,1)
})

test('cancelling during pacing frees both keys even when sleep ignores its signal',async()=>{
  const time=clock(),gate=Promise.withResolvers(),controller=new AbortController()
  let calls=0
  const send=()=>{calls++;return ok()}
  const {request,summary}=providerBudget({maxRequests:2,now:time.now,sleep:()=>gate.promise})
  await request(first,send)
  const waiting=request({...first,delayMs:7000,signal:controller.signal},send)
  await flush()
  assert.equal(summary().queued,1)
  await assert.rejects(request(other,send),exhausted)
  controller.abort()
  await assert.rejects(waiting,aborted)
  assert.equal(summary().remaining,1)
  assert.equal(getEventListeners(controller.signal,'abort').length,0)
  time.advance(3000)
  await request(first,send)
  gate.resolve()
  await flush()
  assert.equal(calls,2)
  assert.equal(summary().sent,2)
  assert.equal(summary().queued,0)
})

test('an earlier call waiting on a different key cannot overtake an acquired delay',async()=>{
  const time=clock(),active=Promise.withResolvers(),wake=Promise.withResolvers(),starts=[]
  const {request,summary}=providerBudget({maxRequests:4,minDelayMs:0,now:time.now,sleep:async ms=>{
    await wake.promise
    time.advance(ms)
  }})
  await request({...other,origin:'https://three.example'},ok)
  const running=request(first,()=>active.promise)
  // The second call initially lacks its provider. The third can take
  // both of its keys, one of which also belongs to the second call.
  const second=request(byProvider,()=>{starts.push('second');return ok()})
  const third=request({...other,delayMs:6000},()=>{
    starts.push('third')
    return new Response(null,{status:403})
  })
  const results=Promise.allSettled([second,third])
  await flush()
  active.resolve(ok())
  await running
  await flush()
  assert.deepEqual(starts,[])
  wake.resolve()
  const [skipped,denial]=await results
  assert.equal(skipped.reason.code,stopped.code)
  assert.equal(denial.value.status,403)
  assert.equal(time.now(),6000)
  assert.deepEqual(starts,['third'])
  assert.equal(summary().remaining,1)
})

test('a cancelled in-flight read keeps its slot until send settles and is never retried',async()=>{
  const control=new AbortController(),gate=Promise.withResolvers(),starts=[]
  const {request,summary}=providerBudget({maxRequests:4,maxParallel:1})
  const running=request({...first,signal:control.signal},async signal=>{
    starts.push('first')
    await gate.promise
    signal.throwIfAborted()
  })
  const waiting=assert.rejects(request(byOrigin,()=>{starts.push('blocked');return ok()}),stopped)
  const independent=request(other,()=>{starts.push('independent');return ok()})
  await flush()
  control.abort()
  await flush()
  assert.deepEqual(starts,['first'])
  assert.equal(summary().active,1)
  gate.resolve()
  await assert.rejects(running,aborted)
  await Promise.all([waiting,independent])
  assert.deepEqual(starts,['first','independent'])
  assert.equal(summary().sent,2)
  assert.equal(summary().failed,1)
  assert.equal(summary().remaining,2)
})

test('default clock and cancellable timer wait three seconds without an extra dispatch',async t=>{
  t.mock.timers.enable({apis:['Date','setTimeout'],now:100})
  const {request,summary}=providerBudget({maxRequests:3})
  const starts=[],control=new AbortController()
  const send=()=>{starts.push(Date.now());return ok()}
  await request(first,send)
  const next=request({...byProvider,signal:control.signal},send)
  await flush()
  t.mock.timers.tick(2999)
  await flush()
  assert.deepEqual(starts,[100])
  t.mock.timers.tick(1)
  await next
  assert.deepEqual(starts,[100,3100])
  assert.equal(getEventListeners(control.signal,'abort').length,0)
  const cancelled=request({...first,signal:control.signal},send)
  await flush()
  control.abort()
  await assert.rejects(cancelled,aborted)
  t.mock.timers.tick(60000)
  await flush()
  assert.equal(getEventListeners(control.signal,'abort').length,0)
  assert.deepEqual(starts,[100,3100])
  assert.equal(summary().remaining,1)
})

test('recheck early wakeups and do not send on a stalled or failing clock',async()=>{
  const time=clock(),starts=[],waits=[]
  const {request}=providerBudget({maxRequests:2,now:time.now,sleep:ms=>{
    waits.push(ms)
    time.advance(Math.min(ms,1000))
  }})
  const send=()=>{starts.push(time.now());return ok()}
  await request(first,send)
  await request(byProvider,send)
  assert.deepEqual(waits,[3000,2000,1000])
  assert.deepEqual(starts,[0,3000])

  for(const sleep of [async()=>{},async()=>{throw Error('private wait failure')}]){
    const batch=providerBudget({maxRequests:2,now:time.now,sleep})
    await batch.request(first,ok)
    await assert.rejects(batch.request(first,send),{code:'BUDGET_TIMING'})
    assert.equal(batch.summary().remaining,1)
    time.advance(3000)
    await batch.request(first,ok)
  }
  for(const now of [()=>NaN,()=>Infinity,()=>-1,()=>{throw Error('private clock failure')}]){
    const batch=providerBudget({maxRequests:1,now})
    await assert.rejects(batch.request(first,send),{code:'BUDGET_TIMING'})
    assert.equal(batch.summary().remaining,1)
  }
  assert.deepEqual(starts,[0,3000])
})

test('a clock correction must never overflow the timer into a near-immediate send',async()=>{
  const max=2**31-1,waits=[]
  let time=100
  const {request,summary}=providerBudget({maxRequests:2,minDelayMs:max,now:()=>time,sleep:ms=>waits.push(ms)})
  await request(first,ok)
  time--
  await assert.rejects(request(byProvider,ok),{code:'BUDGET_TIMING'})
  assert.deepEqual(waits,[])
  assert.equal(summary().remaining,1)
  time=100+max
  await request(byProvider,ok)
  assert.equal(summary().sent,2)
})

test('cancellation at the final clock check consumes neither a key nor a send',async()=>{
  const control=new AbortController()
  const {request,summary}=providerBudget({maxRequests:1,now:()=>{control.abort();return 0}})
  let calls=0
  const send=()=>{calls++;return ok()}
  await assert.rejects(request({...first,signal:control.signal},send),aborted)
  assert.equal(summary().remaining,1)
  assert.equal(calls,0)
  await request(first,send)
  assert.equal(calls,1)
})

test('HTTP refusals, rate signals and challenges stop the pass even on successful status',async()=>{
  const answers=[
    ...[401,403,407,429,451,503].map(status=>new Response('private refusal',{status})),
    ...['0','60','Thu, 01 Jan 1970 00:00:00 GMT','','not a delay'].map(value=>
      new Response('private refusal',{headers:{'rEtRy-AfTeR':value}})),
    ...[{'CF-Mitigated':'challenge'},{'Content-Signal':'other=yes, Search = No'},
      {'X-Robots-Tag':'noarchive, noindex'},{'X-Robots-Tag':'none'},
      {'RateLimit-Remaining':'0'},{'X-RateLimit-Remaining':'0'}].map(headers=>new Response('private refusal',{headers})),
    Response.error()
  ]
  for(const response of answers){
    const {request,summary}=providerBudget({maxRequests:2,minDelayMs:0})
    let calls=0
    const send=()=>{calls++;return response}
    const stream=response.body
    assert.equal(await request(first,send),response)
    assert.equal(response.body,stream)
    assert.equal(response.bodyUsed,false)
    if(stream)assert.equal(stream.locked,false)
    for(const key of [first,byOrigin,byProvider])await assert.rejects(request(key,send),stopped)
    assert.equal(calls,1)
    assert.equal(summary().denied,1)
    assert.equal(summary().failed,0)
    // Refused calls did not dispatch. Neither can veto an unrelated key.
    await request(other,ok)
    assert.equal(summary().sent,2)
  }
})

test('ordinary missing policies and absent listings are returned for the caller to interpret',async()=>{
  const {request,summary}=providerBudget({maxRequests:3,minDelayMs:0})
  for(const status of [404,410,200]){
    const response=new Response(null,{status,headers:{'Content-Signal':'search=yes','RateLimit-Remaining':'1'}})
    assert.equal(await request(first,()=>response),response)
  }
  assert.equal(summary().denied,0)
  assert.equal(summary().sent,3)
})

test('provider case, default ports, trailing DNS dots and ASCII equivalents share a stop',async()=>{
  const {request,summary}=providerBudget({maxRequests:3,minDelayMs:0})
  const key={provider:'Orchid',origin:'HTTPS://BÜCHER.Example.:443/'}
  const run=request(key,()=>new Response(null,{status:401}))
  // Mutating a descriptor after admission must not reassign the reservation.
  Object.assign(key,other)
  await run
  await assert.rejects(request(byProvider,ok),stopped)
  await assert.rejects(request({...other,origin:'https://xn--bcher-kva.example'},ok),stopped)
  await request(other,ok)
  assert.equal(summary().stoppedProviders,1)
  assert.equal(summary().stoppedOrigins,1)
  assert.equal(summary().sent,2)
  // Holds belong to this pass only. The reader still owns durable policy.
  const next=providerBudget({maxRequests:1})
  await next.request(first,ok)
  assert.equal(next.summary().sent,1)
})

test('uncertain sends are charged and stop both keys without storing private details',async()=>{
  const secret='https://private.example/path?credential=hidden'
  for(const send of [()=>{throw Error(secret)},async()=>{throw Error(secret)},()=>null,
    ()=>({status:200}),()=>({status:600,headers:new Headers()})]){
    const {request,summary}=providerBudget({maxRequests:3,minDelayMs:0})
    const before=summary()
    await assert.rejects(request(first,send),error=>{
      assert.equal(error.code,'REQUEST_FAILED')
      assert.equal(error.cause,undefined)
      assert.doesNotMatch(error.message,/private|credential|hidden|https?:|example/)
      return true
    })
    await assert.rejects(request(byProvider,ok),stopped)
    await assert.rejects(request(byOrigin,ok),stopped)
    await request(other,ok)
    const result=summary()
    assert.deepEqual(result,{maxRequests:3,sent:2,remaining:1,queued:0,active:0,peak:1,
      denied:0,failed:1,stoppedProviders:1,stoppedOrigins:1})
    assert.equal(before.sent,0)
    result.remaining=100
    assert.equal(summary().remaining,1)
    assert.doesNotMatch(JSON.stringify(summary()),/orchid|iris|example|https?:|credential|hidden/)
  }
})

test('the existing metadata reader still owns robots and parsing, with every send budgeted',async()=>{
  const {greenhouseProfile}=await import('../intake/boards.mjs')
  const time=clock(),calls=[]
  const budget=providerBudget({maxRequests:5,now:time.now,sleep:time.sleep})
  let policy=()=>new Response('User-agent: *\nDisallow: /')
  const request=(url,options)=>{
    const {origin,pathname}=new URL(url)
    return budget.request({provider:'greenhouse',origin,signal:options.signal},signal=>{
      calls.push({path:pathname,at:time.now(),sameSignal:signal===options.signal,
        redirect:options.redirect,credentials:options.credentials})
      return pathname==='/robots.txt'?policy():Response.json({name:'Synthetic Company'})
    })
  }
  assert.equal(await greenhouseProfile('orchid',{request}),null)
  assert.equal(calls.length,1)
  policy=()=>new Response('User-agent: *\nAllow: /')
  assert.equal((await greenhouseProfile('orchid',{request})).name,'Synthetic Company')
  policy=()=>new Response('User-agent: *\nAllow: /',{headers:{'Retry-After':'60'}})
  await assert.rejects(greenhouseProfile('orchid',{request}),stopped)
  assert.deepEqual(calls.map(c=>c.path),['/robots.txt','/robots.txt','/v1/boards/orchid','/robots.txt'])
  assert.deepEqual(calls.map(c=>c.at),[0,3000,6000,9000])
  assert.ok(calls.every(c=>c.sameSignal&&c.redirect==='error'&&c.credentials==='omit'))
  assert.equal(budget.summary().sent,4)
  assert.equal(budget.summary().denied,1)
})

test('a full pass enforces all three limits and releases the shared signal',async()=>{
  const {request,summary}=providerBudget({maxRequests:300,maxParallel:4,minDelayMs:0})
  const {signal}=new AbortController(),busy=new Set(),violations=[]
  const runs=Array.from({length:360},(_,i)=>{
    const provider='p'+i%7,origin='https://o'+i%11+'.example'
    return request({provider,origin,signal},async()=>{
      if(busy.has(provider)||busy.has(origin)||busy.size>=8)violations.push(i)
      busy.add(provider)
      busy.add(origin)
      await flush()
      busy.delete(provider)
      busy.delete(origin)
      return new Response(null)
    })
  })
  assert.equal(summary().queued,300)
  const results=await Promise.allSettled(runs)
  assert.ok(results.slice(0,300).every(r=>r.status==='fulfilled'))
  assert.ok(results.slice(300).every(r=>r.reason?.code===exhausted.code))
  assert.deepEqual(violations,[])
  assert.equal(summary().peak,4)
  assert.equal(summary().sent,300)
  assert.equal(summary().queued,0)
  assert.equal(getEventListeners(signal,'abort').length,0)
})
