import {addAbortListener} from 'node:events'
import timers from 'node:timers/promises'

// The pilot selects at most 30 boards. Its direct reader allows ten sends
// per board. This ceiling never grants a board those requests by itself.
const ceiling=30*10
const timerLimit=2**31-1
const delay=value=>Number.isSafeInteger(value)&&value>=0&&value<=timerLimit
const pause=(ms,signal)=>timers.setTimeout(ms,undefined,{signal})
const failure=(code,message)=>Object.assign(Error(message),{code})
const stopped=()=>failure('PROVIDER_STOPPED','Provider or origin stopped for this batch')

// These are pacing keys, not URL authorization. Fold equivalent spellings
// without changing the address, headers or identity used by the reader.
function originKey(value){
  if(typeof value!=='string'||value.length>512||!/^https:\/\/[^/?#@\\\x00-\x20\x7f]+\/?$/i.test(value))return
  const url=URL.parse(value)
  if(!url?.hostname||url.hostname==='.'||url.hostname.endsWith('..'))return
  if(url.hostname.endsWith('.'))url.hostname=url.hostname.slice(0,-1)
  return url.origin
}

export function denied({status,headers,redirected}){
  if(!Number.isInteger(status)||status!==0&&(status<200||status>599))throw Error()
  if(redirected||[0,401,403,407,429,451,503].includes(status))return true
  // Even an empty or malformed Retry-After is a reason to end this pass.
  // Never read a challenge body or try a different identity.
  return headers.has('retry-after')||headers.has('cf-mitigated')||
    /\bsearch\s*=\s*no\b/i.test(headers.get('content-signal'))||
    /\b(?:noindex|none)\b/i.test(headers.get('x-robots-tag'))||
    ['ratelimit-remaining','x-ratelimit-remaining'].some(name=>headers.get(name)==='0')
}

/**
 * Create one budget per finite pass. Share it across all permitted reads,
 * including robots. Use a stable ATS id across tenants and regions.
 *
 *   const {request,summary}=providerBudget({maxRequests:30})
 *   const read=(url,init)=>request(
 *     {provider:ats,origin:new URL(url).origin,delayMs,signal:init.signal},
 *     signal=>sendOnce(url,{...init,signal}))
 *
 * send(signal) must enforce its deadline and issue exactly one Fetch read
 * with redirects disabled. The slot lasts until send settles. The caller
 * owns the original unread Response even on a refusal, and still enforces
 * URL authorization, robots, owner policy and cooldowns across passes.
 *
 * maxRequests is 1..300, maxParallel 1..4 (default 2). Provide an ASCII
 * provider id and a preapproved HTTPS origin. Delays are nonnegative integer
 * milliseconds within the timer range. Keep the longest delay requested
 * for each key since the pass began (default floor 3000), measured from
 * the preceding completion. Inject now() and sleep(ms,signal) together.
 *
 * Defer BUDGET_EXHAUSTED, PROVIDER_STOPPED and BUDGET_TIMING without a
 * send. Cancellation releases an unsent reservation with signal.reason.
 * Every dispatch counts. Both a refusal and a rejected send (REQUEST_FAILED
 * or the abort reason) stop both keys for the pass. There are no retries.
 * summary() returns counts only. remaining excludes queued reservations,
 * denied counts stop responses and failed counts uncertain sends.
 */
export function providerBudget({maxRequests,maxParallel=2,minDelayMs=3000,now=Date.now,sleep=pause}={}){
  if(!Number.isSafeInteger(maxRequests)||maxRequests<1||maxRequests>ceiling||
     !Number.isSafeInteger(maxParallel)||maxParallel<1||maxParallel>4||
     !delay(minDelayMs)||typeof now!=='function'||typeof sleep!=='function')
    throw TypeError('Invalid provider budget')

  const queue=new Set(),busy=new Set(),history=new Map()
  const stoppedProviders=new Set(),stoppedOrigins=new Set()
  let sent=0,active=0,peak=0,denials=0,failed=0,scheduled=false
  const blocked=job=>stoppedProviders.has(job.provider)||stoppedOrigins.has(job.origin)
  const summary=()=>({maxRequests,sent,remaining:maxRequests-sent-queue.size,queued:queue.size,
    active,peak,denied:denials,failed,stoppedProviders:stoppedProviders.size,stoppedOrigins:stoppedOrigins.size})

  function stop(job){
    stoppedProviders.add(job.provider)
    stoppedOrigins.add(job.origin)
  }
  function time(){
    const at=now()
    if(!Number.isFinite(at)||at<0||at>Number.MAX_SAFE_INTEGER-timerLimit)throw Error()
    return at
  }
  function schedule(){
    if(!scheduled){
      scheduled=true
      queueMicrotask(drain)
    }
  }
  function release(job){
    if(!job.held)return
    job.held=false
    busy.delete(job.provider)
    busy.delete(job.origin)
    schedule()
  }
  function dequeue(job){
    if(!queue.delete(job))return false
    job.listener?.[Symbol.dispose]()
    return true
  }
  function skip(job,error){
    if(!dequeue(job))return
    release(job)
    job.reject(error)
  }
  function drain(){
    scheduled=false
    for(const job of queue){
      if(blocked(job)){skip(job,stopped());continue}
      if(active>=maxParallel||job.sleeping)continue
      // Claim both keys together, even across wakeups and other sends.
      // A delay leaves global send slots free for unrelated work.
      const {provider,origin}=job
      if(!job.held){
        if(busy.has(provider)||busy.has(origin))continue
        busy.add(provider)
        busy.add(origin)
        job.held=true
      }
      run(job)
    }
  }
  async function run(job){
    const {provider,origin,gap,signal,send}=job
    const keys=[provider,origin]
    let start
    try{
      start=time()
      let due=start
      for(const key of keys){
        const prior=history.get(key)
        if(prior)due=Math.max(due,prior.at+Math.max(gap,prior.gap))
      }
      if(due>start){
        const ms=Math.ceil(due-start)
        if(ms>timerLimit)throw Error()
        job.sleeping=true
        await sleep(ms,signal)
        if(!queue.has(job))return
        // Recheck the deadline after early wakeups. A broken clock must
        // neither spin forever nor turn a requested delay into permission.
        if(time()<=start)throw Error()
        job.sleeping=false
        schedule()
        return
      }
    }catch{
      skip(job,failure('BUDGET_TIMING','Provider wait unavailable'))
      return
    }

    // No await between the last cancellation check and consuming the slot.
    if(!dequeue(job))return
    sent++
    active++
    peak=Math.max(peak,active)
    try{
      const response=await send(signal)
      if(denied(response)){
        denials++
        stop(job)
      }else{
        const at=Math.max(start,time())
        for(const key of keys)history.set(key,{at,gap:Math.max(gap,history.get(key)?.gap||0)})
      }
      job.resolve(response)
    }catch{
      // Once dispatched the outcome is uncertain, even on cancellation.
      failed++
      stop(job)
      job.reject(signal?.aborted?signal.reason:failure('REQUEST_FAILED','Provider read failed'))
    }finally{
      active--
      release(job)
    }
  }

  async function request({provider,origin,delayMs=0,signal}={},send){
    origin=originKey(origin)
    if(!origin||typeof provider!=='string'||!/^[a-z0-9][a-z0-9._-]{0,63}$/i.test(provider)||
       !delay(delayMs)||typeof send!=='function'||signal!==undefined&&!(signal instanceof AbortSignal))
      throw TypeError('Invalid provider request')
    signal?.throwIfAborted()
    const job={provider:provider.toLowerCase(),origin,gap:Math.max(minDelayMs,delayMs),signal,send}
    if(blocked(job))throw stopped()
    // Reserve before yielding to concurrent callers. This bounds the queue
    // and avoids starting a timer for a request that cannot be sent.
    if(sent+queue.size>=maxRequests)throw failure('BUDGET_EXHAUSTED','Request budget exhausted')
    const {promise,resolve,reject}=Promise.withResolvers()
    Object.assign(job,{resolve,reject})
    if(signal)job.listener=addAbortListener(signal,()=>skip(job,signal.reason))
    queue.add(job)
    schedule()
    return promise
  }

  return {request,summary}
}
