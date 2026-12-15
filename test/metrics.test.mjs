// Simulated response closures give exact interval boundaries and make it
// possible to test privacy and client disconnects without opening a socket.
import {EventEmitter} from 'node:events'
import assert from 'node:assert/strict'
import test from 'node:test'
import {responseCache} from '../cache.mjs'
import {originMetrics} from '../origin-metrics.mjs'

test('only fixed labels and aggregate timings leave the origin meter',()=>{
  let time=0
  const lines=[]
  const metrics=originMetrics({now:()=>time,emit:line=>lines.push(line)})
  metrics.start()
  function finish(route,statusCode,writableFinished=true){
    const res=Object.assign(new EventEmitter(),{statusCode,writableFinished})
    metrics.observe(res)(route)
    time+=8
    res.emit('close')
    res.emit('close')
  }
  finish('map',200)
  finish('/map/private-user?query=never-log-this',200)
  metrics.count('never-log-this')
  finish('asset',206)
  finish('page',410)
  finish('map',429)
  finish('map',503)
  finish('map',400)
  finish('map',200,false)
  metrics.close()
  metrics.close()
  assert.equal(lines.length,1)
  assert.doesNotMatch(lines[0],/private-user|never-log-this|\?query|\/map/)
  const result=JSON.parse(lines[0])
  assert.deepEqual(Object.keys(result.httpMs).sort(),['asset','map','other'])
  assert.equal(result.httpMs.map.count,1)
  assert(Math.abs(result.httpMs.map.p95-8)<.1)
  for(const k of ['aborted','expired','limited','rejected','failed'])assert.equal(result[k],1)
  assert.equal(result.active,0)
  assert.equal(result.peak,1)
})

test('meter distinguishes a joined read, a reused buffer and an actual worker job',async()=>{
  let time=0
  const metrics=originMetrics({now:()=>time})
  const cache=responseCache(2,128,metrics.count)
  function create(){
    const begin=metrics.enqueue(3)
    time+=4
    const done=begin()
    time+=21
    done()
    return {jobs:2}
  }
  const read=()=>cache('private-filter',{},create)
  await Promise.all([read(),read()])
  await read()
  const result=metrics.snapshot()
  assert.equal(result.hit,1)
  assert.equal(result.join,1)
  assert.equal(result.miss,1)
  assert.equal(result.peakWaiting,3)
  assert.equal(result.runMs.count,1)
  assert(Math.abs(result.queueMs.p95-4)<.1)
  assert(Math.abs(result.runMs.p95-21)<.2)
  const next=metrics.snapshot()
  assert.equal(next.miss+next.hit+next.join+next.queueMs.count+next.runMs.count,0)
})
