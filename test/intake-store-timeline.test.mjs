import assert from 'node:assert/strict'
import {test} from 'node:test'
import {studyStoreTimeline} from '../intake/store-timeline.mjs'

const limit={requests:1000,windowMs:300000}
const max=Number.MAX_SAFE_INTEGER

function call(op='other',fields={}){
  return {sent:0,answered:0,phase:'adding',op,ok:true,sqlUs:0,...fields}
}

test('the 9,003-call example crosses two window boundaries without changing measured time',()=>{
  // Synthetic rounds share the same operation totals and timestamps. Only
  // the number of adjacent pairs varies. No observed wait is removed.
  const adjacent=['seek','count','other'],separate=['seek','other','count']
  for(const [eligiblePairs,projectedCalls,projectedPaceFloorMs] of [
    [0,9003,2700000],[2,9001,2700000],[3,9000,2400000],
    [1002,8001,2400000],[1003,8000,2100000],[1796,7207,2100000]
  ]){
    const events=Array.from({length:9003},(_,i)=>{
      const sent=Date.UTC(2026,11,20)+Math.floor(i/1000)*300000+i%1000
      const sequence=i<eligiblePairs*3?adjacent:separate
      const op=i<1796*3?sequence[i%3]:'other'
      return call(op,{sent,answered:sent+1,sqlUs:100})
    })
    assert.deepEqual(studyStoreTimeline(events,limit),{
      calls:9003,elapsedMs:2700003,busyMs:9003,gapsMs:2691000,
      sqlUs:900300,unmeasured:0,eligiblePairs,projectedCalls,
      paceFloorMs:2700000,projectedPaceFloorMs,
      phases:[{phase:'adding',calls:9003,busyMs:9003,gapsMs:2691000,eligiblePairs}]
    })
  }
})

test('elapsed time spans the first send to the last answer and gaps follow the next phase',()=>{
  const events=[
    {sent:1000,answered:1004,phase:'before',op:'seek',ok:true,sqlUs:3},
    {sent:1014,answered:1016,phase:'adding',op:'count',ok:true,sqlUs:5},
    {sent:1016,answered:1021,phase:'adding',op:'seek',ok:true,sqlUs:0},
    {sent:1022,answered:1025,phase:'adding',op:'count',ok:true,sqlUs:11},
    {sent:1045,answered:1045,phase:'settling',op:'other',ok:false,sqlUs:null},
    {sent:1050,answered:1051,phase:'ready',op:'seek',ok:true,sqlUs:13},
    {sent:1053,answered:1054,phase:'adding',op:'count',ok:true,sqlUs:17},
    {sent:1061,answered:1063,phase:'settling',op:'other',ok:false,sqlUs:19}
  ]
  assert.deepEqual(studyStoreTimeline(events,{requests:7,windowMs:6}),{
    calls:8,elapsedMs:63,busyMs:18,gapsMs:45,sqlUs:68,unmeasured:1,
    eligiblePairs:1,projectedCalls:7,paceFloorMs:6,projectedPaceFloorMs:0,
    phases:[
      {phase:'before',calls:1,busyMs:4,gapsMs:0,eligiblePairs:0},
      {phase:'adding',calls:4,busyMs:11,gapsMs:13,eligiblePairs:1},
      {phase:'settling',calls:2,busyMs:2,gapsMs:27,eligiblePairs:0},
      {phase:'ready',calls:1,busyMs:1,gapsMs:5,eligiblePairs:0}
    ]
  })
})

test('empty rounds and exact window boundaries incur no trailing window',()=>{
  const quota={requests:3,windowMs:11}
  assert.deepEqual(studyStoreTimeline([],quota),{
    calls:0,elapsedMs:0,busyMs:0,gapsMs:0,sqlUs:0,unmeasured:0,
    eligiblePairs:0,projectedCalls:0,paceFloorMs:0,projectedPaceFloorMs:0,phases:[]
  })
  for(const [size,expected] of [0,0,0,0,11,11,11,22].entries()){
    const events=Array.from({length:size},()=>call())
    const result=studyStoreTimeline(events,quota)
    assert.equal(result.paceFloorMs,expected)
    assert.equal(result.projectedPaceFloorMs,expected)
  }
  for(const size of [999,1000,1001,1999,2000,2001]){
    const events=Array.from({length:size},(_,i)=>call(i===0?'seek':i===1?'count':'other'))
    const result=studyStoreTimeline(events,limit)
    assert.equal(result.paceFloorMs,size<=1000?0:size<=2000?300000:600000)
    assert.equal(result.projectedPaceFloorMs,size<=1001?0:300000)
  }
})

test('only an adjacent, successful and measured seek then count can qualify',()=>{
  const seek=call('seek'),count=call('count')
  for(const rows of [
    [count,seek],[seek,seek],[count,count],
    [seek,call(),count],[seek,call('other',{ok:false}),count],
    [seek,call('count',{phase:'ready'})],
    [seek,call('seek',{phase:'before'}),count]
  ]){
    const result=studyStoreTimeline(rows,limit)
    assert.equal(result.eligiblePairs,0)
    assert.equal(result.projectedCalls,rows.length)
  }
  for(const change of [{ok:false},{sqlUs:null},{ok:false,sqlUs:null}]){
    const failedSeek={...seek,...change},failedCount={...count,...change}
    for(const rows of [[failedSeek,count],[seek,failedCount],[seek,failedSeek,count],[seek,failedCount,count]]){
      const result=studyStoreTimeline(rows,limit)
      assert.equal(result.eligiblePairs,0)
      assert.equal(result.unmeasured,change.sqlUs===null?1:0)
      assert.equal(result.calls,rows.length)
    }
  }
  const retried=[seek,call('count',{ok:false,sqlUs:5}),seek,seek,count,count,seek,count]
  const result=studyStoreTimeline(retried,limit)
  assert.equal(result.calls,8)
  assert.equal(result.eligiblePairs,2)
  assert.equal(result.projectedCalls,6)
  assert.equal(result.sqlUs,5)
  assert.equal(result.unmeasured,0)
})

test('revisited phases retain first appearance and do not retain pending seeks',()=>{
  const order=['settling','ready','before','adding']
  const rows=order.flatMap(phase=>[call('seek',{phase}),call('count',{phase})])
  rows.push(call('seek',{phase:'ready'}),call('other',{phase:'before'}),call('count',{phase:'ready'}))
  const result=studyStoreTimeline(rows,limit)
  assert.equal(result.eligiblePairs,4)
  assert.deepEqual(result.phases,order.map((phase,i)=>({
    phase,calls:[2,4,3,2][i],busyMs:0,gapsMs:0,eligiblePairs:1
  })))
})

test('a long wait stays in the round even when a pair crosses a window',()=>{
  const rows=[
    call('seek',{sent:-4,answered:0,sqlUs:11}),
    call('count',{sent:300000,answered:300002,sqlUs:22})
  ]
  assert.deepEqual(studyStoreTimeline(rows,{requests:1,windowMs:300000}),{
    calls:2,elapsedMs:300006,busyMs:6,gapsMs:300000,sqlUs:33,unmeasured:0,
    eligiblePairs:1,projectedCalls:1,paceFloorMs:300000,projectedPaceFloorMs:0,
    phases:[{phase:'adding',calls:2,busyMs:6,gapsMs:300000,eligiblePairs:1}]
  })
})

test('restarting a round resets the clock, window, pair and phase totals',()=>{
  const quota=Object.freeze({requests:1,windowMs:50})
  const seek=Object.freeze(call('seek',{sent:1000,answered:1001}))
  const count=Object.freeze(call('count',{sent:1050,answered:1053}))
  const whole=Object.freeze([seek,count])
  const first=studyStoreTimeline(whole,quota)
  const expected=structuredClone(first)
  first.phases[0].calls=900
  first.phases.length=0
  assert.equal(studyStoreTimeline([seek],quota).eligiblePairs,0)
  const next=studyStoreTimeline([call('count',{sent:1,answered:4})],quota)
  assert.deepEqual(next,{
    calls:1,elapsedMs:3,busyMs:3,gapsMs:0,sqlUs:0,unmeasured:0,
    eligiblePairs:0,projectedCalls:1,paceFloorMs:0,projectedPaceFloorMs:0,
    phases:[{phase:'adding',calls:1,busyMs:3,gapsMs:0,eligiblePairs:0}]
  })
  assert.deepEqual(studyStoreTimeline(whole,quota),expected)
})

test('missing SQL durations stay unknown even when every request failed',()=>{
  const rows=[
    call('seek',{answered:10,ok:false,sqlUs:null}),
    call('count',{sent:11,answered:13,ok:false,sqlUs:null})
  ]
  assert.deepEqual(studyStoreTimeline(rows,limit),{
    calls:2,elapsedMs:13,busyMs:12,gapsMs:1,sqlUs:0,unmeasured:2,
    eligiblePairs:0,projectedCalls:2,paceFloorMs:0,projectedPaceFloorMs:0,
    phases:[{phase:'adding',calls:2,busyMs:12,gapsMs:1,eligiblePairs:0}]
  })
})

function invalid(events,quota){
  assert.throws(()=>studyStoreTimeline(events,quota),{
    name:'TypeError',message:'Invalid store timeline input'
  })
}

test('reversed clocks, overlap and late malformed rows invalidate the whole round',()=>{
  const first=call('seek',{sent:8,answered:12})
  invalid([call('other',{sent:2,answered:1})],limit)
  invalid([first,call('count',{sent:11,answered:15})],limit)
  invalid([first,call('count',{sent:0,answered:1,phase:'before'})],limit)
  invalid([first,call('count',{sent:12,answered:13}),call('other',{sent:14,answered:13})],limit)
  const touching=studyStoreTimeline([first,call('count',{sent:12,answered:12})],limit)
  assert.equal(touching.eligiblePairs,1)
  assert.equal(touching.gapsMs,0)
})

test('the full span, SQL sum and window product each have a safe integer ceiling',()=>{
  const quota={requests:1,windowMs:max}
  const first=call('seek',{sent:-max,answered:-1,sqlUs:max-1})
  const last=call('count',{sent:0,answered:0,sqlUs:1})
  assert.deepEqual(studyStoreTimeline([first,last],quota),{
    calls:2,elapsedMs:max,busyMs:max-1,gapsMs:1,sqlUs:max,unmeasured:0,
    eligiblePairs:1,projectedCalls:1,paceFloorMs:max,projectedPaceFloorMs:0,
    phases:[{phase:'adding',calls:2,busyMs:max-1,gapsMs:1,eligiblePairs:1}]
  })
  invalid([first,{...last,answered:1}],quota)
  invalid([call('other',{sent:-1,answered:max})],quota)
  invalid([call('other',{sent:-1,answered:-1}),call('other',{sent:max,answered:max})],quota)
  invalid([first,{...last,sqlUs:2}],quota)
  invalid([call('seek'),call('count'),call()],quota)
  const huge=studyStoreTimeline([first,last],{requests:max,windowMs:max})
  assert.equal(huge.paceFloorMs,0)
  assert.equal(huge.projectedPaceFloorMs,0)
})

test('input types and units are required without numeric coercion',()=>{
  const bad=[undefined,null,false,true,'1',1n,1.5,NaN,Infinity,-Infinity,max+1,-max-1]
  for(const name of ['requests','windowMs']){
    for(const value of [...bad,0,-1])invalid([],{...limit,[name]:value})
  }
  for(const missing of [undefined,null,0,{},[],true,'private'])invalid([],missing)
  for(const name of ['sent','answered','sqlUs']){
    for(const value of bad){
      if(name==='sqlUs'&&value===null)continue
      invalid([call('seek',{[name]:value})],limit)
    }
  }
  invalid([call('seek',{sqlUs:-1})],limit)
  for(const phase of ['Adding','settled','unknown',42,null,['adding']])invalid([call('seek',{phase})],limit)
  for(const op of ['Seek','Count','select',false,null,['seek']])invalid([call('seek',{op})],limit)
  for(const ok of [null,undefined,1,0,'true',{},[]])invalid([call('seek',{ok})],limit)
  for(const key of Object.keys(call())){
    const row=call()
    delete row[key]
    invalid([row],limit)
  }
  for(const data of [null,undefined,{},'text',new Set(),new Array(1)])invalid(data,limit)
  for(const row of [null,undefined,{},[],42,Symbol(),Object.create(call())])invalid([row],limit)
})

test('projected data is read without evaluating getters or leaking their errors',()=>{
  let reads=0
  function fail(){reads++;throw Error('private-detail')}
  const traps={get:fail,getOwnPropertyDescriptor:fail}
  invalid(new Proxy([call()],traps),limit)
  invalid([new Proxy(call(),traps)],limit)
  invalid([],new Proxy(limit,traps))
  invalid(Object.defineProperty([],0,{get:fail}),limit)
  invalid([{...call(),get sqlUs(){return fail()}}],limit)
  invalid([],{requests:1,get windowMs(){return fail()}})
  invalid([call('seek',{sent:{valueOf:fail}})],limit)
  assert.equal(reads,0)
})
