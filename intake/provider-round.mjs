// Finite collections run on the private operator. No web request, timer or
// catalog row may start another collection. The caller must pass the complete
// result of review, persist any hold, and perform a separate publication check.
import {join} from 'node:path'
import {pathToFileURL} from 'node:url'
import {providerBudget,denied} from './provider-budget.mjs'
import {registry} from './registry.mjs'
import {registryReader} from './reader.mjs'
import {boardPolicy} from './board-work.mjs'

const reason=code=>Object.assign(Error('Board read stopped'),{code})
const guard=(ok)=>{if(!ok)throw Error('Invalid collection plan')}
const noop=()=>{}

// A hold must be durable before the next dispatch. A promise is not a
// synchronous checkpoint, but its eventual rejection still needs a handler.
function persist(write,event){
  try{
    const result=write(event)
    if(result?.then)Promise.resolve(result).catch(noop)
    else if(result!==false)return
  }catch{ /* Do not forward private storage errors. */ }
  throw Error('Cannot persist provider stop')
}

function retryTime(response,at,parse){
  let until=null
  try{
    const value=response?.headers.get('retry-after')
    if(value!=null){
      const time=parse(value,at)
      if(Number.isSafeInteger(time)&&time>=0)until=time
    }
  }catch{ /* A malformed wait must not erase the refusal itself. */ }
  // The meter intercepts the response before the direct reader can apply
  // its one-minute minimum to a rate limit without a longer instruction.
  return response?.status===429?Math.max(at+60000,until||0):until
}

// Only one send at a time for an ATS or origin. Normalize a registry transport
// result for pacing, then return it unchanged to the registry. In particular
// never reinterpret a challenge with a 200 status as a valid empty job list.
export function meteredReader({budget,provider,signal,request,transport,onStop,onRequest=noop,
                               parseRetryAfter,clock=Date.now,allowed=()=>true}){
  let requests=0,stopped=false,limited=false
  async function send(url,init={},raw=false){
    const target=new URL(url)
    const origin=target.origin
    const cancel=signal&&init.signal?AbortSignal.any([signal,init.signal]):signal||init.signal
    let answer,failure
    try{
      cancel?.throwIfAborted()
      if(stopped||allowed(provider,origin)!==true)throw reason('PROVIDER_STOPPED')
      // Reserve before yielding. Concurrent calls through either adapter
      // share the same portal limit, even when the batch has slots left.
      if(requests>=10||limited)throw reason('BUDGET_EXHAUSTED')
      requests++
      await budget.request({provider,origin,signal:cancel},async active=>{
        // A persistent hold can change while this request waits for a slot.
        if(stopped||allowed(provider,origin)!==true){
          failure=reason('PROVIDER_STOPPED')
          throw failure
        }
        active?.throwIfAborted()
        const start=clock()
        let result,held=true
        try{
          const options=active&&active!==init.signal?{...init,signal:active}:init
          answer=await (raw?transport:request)(url,options)
          const reply={status:answer.status,headers:raw?new Headers(answer.headers):answer.headers,
            redirected:answer.redirected}
          held=denied(reply)
          result=reply
        }finally{
          // Observe the actual attempt exactly once. Never catch a failed
          // checkpoint as a second transport failure or lose its HTTP status.
          const end=clock(),status=result?.status??null
          if(held){
            stopped=true
            // An operator cancellation is not a provider failure. A real
            // refusal or a transport timeout still needs its own hold.
            if(result||!active?.aborted||active.reason?.name==='TimeoutError'){
              try{persist(onStop,{provider,origin,at:end,status,notBefore:retryTime(result,end,parseRetryAfter)})}
              catch(error){failure=error}
            }
          }
          try{await onRequest({provider,start,end,status,policy:target.pathname==='/robots.txt'})}
          catch{
            stopped=true
            failure??=Error('Cannot record provider request')
          }
        }
        // A transport can finish after cancellation. Preserve explicit
        // denials, but never let a late success release a queued retry.
        if(!held){
          if(failure)throw failure
          active?.throwIfAborted()
        }
        return result
      })
      if(stopped)throw reason('PROVIDER_STOPPED')
      cancel?.throwIfAborted()
      return answer
    }catch(error){
      if(error?.code==='BUDGET_EXHAUSTED')limited=true
      else stopped=true
      if(!raw)try{await answer?.body?.cancel()}catch{ /* Preserve the original failure. */ }
      // The shared budget intentionally hides transport exceptions. A local
      // checkpoint failure must remain distinguishable to the operator.
      throw failure??error
    }
  }
  return {request:(url,init)=>send(url,init),transport:(url,init)=>send(url,init,true),
    stopped:()=>stopped||limited||!!signal?.aborted}
}

// "waves" may only narrow the reviewer's decision. Validate the entire plan
// before opening a single connection, including the canonical key and origin.
// Unknown accounts, stale pins or multiple jobs for one tenant fail closed.
export async function collectRound({registryRoot,policy,waves,sources,maxRequests,signal,
                                    allowed,onStop,onResult,onRequest=noop,onBegin=noop,
                                    systems,request=fetch}){
  signal?.throwIfAborted()
  guard(Array.isArray(waves)&&waves.length>0&&waves.length<=30&&
    Array.isArray(sources)&&sources.length>0&&sources.length<=30)
  guard([allowed,onStop,onResult,onRequest,onBegin].every(fn=>typeof fn==='function'))
  const core=await registry(registryRoot)
  const load=name=>import(pathToFileURL(join(registryRoot,'catalog',name+'.mjs')))
  const [{registryBoardKey},{networkTransport,parseRetryAfter}]=await Promise.all([load('read-list'),load('fetch')])
  const route=boardPolicy(systems)
  const byKey=new Map()
  for(const {key,url} of sources){
    const candidate=core.candidate(url)
    const endpoints=route(url,candidate)
    guard(endpoints&&key&&registryBoardKey({...candidate,careers_url:url})===key&&!byKey.has(key))
    byKey.set(key,{candidate,endpoints,url,key,provider:candidate.ats})
  }
  const seen=new Set()
  const plan=waves.map(wave=>{
    guard(Array.isArray(wave)&&wave.length>=1&&wave.length<=2)
    const ats=new Set()
    return wave.map(({key})=>{
      const job=byKey.get(key)
      guard(job&&!seen.has(key)&&!ats.has(job.provider))
      seen.add(key)
      ats.add(job.provider)
      return job
    })
  })
  guard(seen.size===sources.length)
  const budget=providerBudget({maxRequests,maxParallel:2,minDelayMs:3000})
  const blocked=new Set(),fatal=new AbortController()
  const running=signal?AbortSignal.any([signal,fatal.signal]):fatal.signal
  const available=(provider,origin)=>!running.aborted&&!blocked.has(provider)&&!blocked.has(origin)&&allowed(provider,origin)===true
  let persistenceFailure
  // A transport adapter may catch and replace an exception. Keep operator
  // failures outside that boundary and cancel the other job in the wave.
  function stop(event){
    if(blocked.has(event.provider)||blocked.has(event.origin))return
    blocked.add(event.provider)
    blocked.add(event.origin)
    try{persist(onStop,event)}
    catch(error){
      persistenceFailure=error
      fatal.abort(error)
    }
  }
  async function record(event){
    try{await onRequest(event)}
    catch{fatal.abort(Error('Cannot record provider request'))}
  }
  await policy.requireCandidates([...byKey.values()],signal)
  async function read({candidate,endpoints,url,key,provider},index){
    running.throwIfAborted()
    policy.assertCurrent()
    const started=Date.now()
    const info={key,provider,index,started}
    await onBegin(info)
    running.throwIfAborted()
    let reading=null,held
    if(!available(provider,endpoints.api)||!available(provider,new URL(endpoints.profile).origin))held='suspended'
    else{
      const lease=AbortSignal.any([running,AbortSignal.timeout(60000)])
      const meter=meteredReader({budget,provider,signal:lease,request,transport:networkTransport,
        allowed:(p,o)=>!held&&available(p,o),onStop:stop,onRequest:record,parseRetryAfter})
      const cooldowns={get:()=>0,hold:(host,notBefore)=>stop({
        provider,origin:'https://'+host,at:Date.now(),status:null,notBefore})}
      const reader=await registryReader(registryRoot,{request:meter.request,transport:meter.transport,
        systems,cooldowns,eligibility:policy})
      try{
        lease.throwIfAborted()
        reading=await reader(url,candidate,{signal:lease,onHold:why=>{held??=why}})
      }catch(error){
        running.throwIfAborted()
        held??=error?.code==='BUDGET_EXHAUSTED'?'limit':'unavailable'
      }finally{
        // A reader may report a refusal and then throw. Keep any more
        // specific cooldown already recorded for the same provider.
        if(held==='blocked')stop({provider,origin:endpoints.api,at:Date.now(),status:null,notBefore:null})
      }
      if(lease.aborted)held='timeout'
      else if(meter.stopped()&&held!=='limit'&&held!=='blocked')held='suspended'
      if(blocked.has(provider))held??='suspended'
    }
    running.throwIfAborted()
    policy.assertCurrent()
    if(!held){
      if(reading)guard(reading.key===key&&reading.url===url)
      if(!reading?.cards?.length)held=reading?'empty':'review'
    }
    const result={...info,finished:Date.now(),reason:held??'complete'}
    return {result,data:held?null:reading}
  }
  async function drain(tasks){
    const done=await Promise.allSettled(tasks)
    // A late refusal can outlive an earlier cancellation or observer error.
    if(persistenceFailure)throw persistenceFailure
    running.throwIfAborted()
    const error=done.find(row=>row.status==='rejected')
    if(error)throw error.reason
    return done.map(row=>row.value)
  }
  const results=[]
  for(const [index,wave] of plan.entries()){
    // Neither result can be checkpointed before both stop decisions are
    // durable. Earlier waves remain provisional until this function returns.
    const done=await drain(wave.map(job=>read(job,index)))
    await drain(done.map(async({result,data})=>{
      running.throwIfAborted()
      policy.assertCurrent()
      await onResult(result,data)
    }))
    results.push(...done.map(row=>row.result))
  }
  await policy.requireCandidates([...byKey.values()],signal)
  running.throwIfAborted()
  return {results,summary:budget.summary()}
}
