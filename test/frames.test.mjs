// Use an isolated page-like context to exercise the exact function serialized
// by Playwright. A missing observer in WebKit must leave the rAF sample usable.
import {runInNewContext} from 'node:vm'
import assert from 'node:assert/strict'
import test from 'node:test'
import {beginTrace,frameSummary} from '../experiments/performance/frames.mjs'

function measure(observer){
  const handlers=new Map()
  let next
  const page={
    scrollY:0,performance:{now:()=>30},PerformanceObserver:observer,
    addEventListener:(key,handler)=>handlers.set(key,handler),
    removeEventListener:key=>handlers.delete(key),
    requestAnimationFrame:callback=>next=callback
  }
  page.window=page
  runInNewContext('('+beginTrace.toString()+')()',page)
  next(10)
  handlers.get('click')()
  next(32)
  page.scrollY=5
  for(const ms of [45,61,77,117,133])next(ms)
  const trace=page.endTrace()
  next(149)
  assert.equal(handlers.size,0)
  return frameSummary(trace)
}

test('trace skips idle frames and distinguishes unavailable long frame data',()=>{
  assert.deepEqual(measure(),{frames:4,meanRAF:45,motionMs:88,inputToMovementMs:15,
    p50ms:16,p95ms:40,p99ms:40,worstMs:40,over34ms:1,longFrames:null})
  assert.throws(()=>frameSummary({ticks:[12,20]}),/Not enough/)
  assert.throws(()=>frameSummary({ticks:[12,11,30]}),/Invalid/)
})

test('long frame observer drains timing fields without collecting source or URL details',()=>{
  let closed=false
  class Observer{
    static supportedEntryTypes=['long-animation-frame']
    constructor(cb){this.cb=cb}
    observe(options){assert.equal(options.type,'long-animation-frame')}
    takeRecords(){
      return [{startTime:0,duration:20,blockingDuration:999},
        {startTime:40,duration:54,blockingDuration:5,scripts:[{forcedStyleAndLayoutDuration:2.5,sourceURL:'private'}]}]
    }
    disconnect(){closed=true}
  }
  const report=measure(Observer)
  assert.deepEqual(report.longFrames,{count:1,blockingMs:5,styleMs:2.5})
  assert.equal(closed,true)
  assert(!JSON.stringify(report).includes('private'))
})
