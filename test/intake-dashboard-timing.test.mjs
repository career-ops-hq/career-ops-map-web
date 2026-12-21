import {test} from 'node:test'
import assert from 'node:assert/strict'
import {duration,stageLabel,timeline} from '../intake/dashboard/timing.mjs'

const start=Date.UTC(2026,0,31,23,59,59)
const event=(state,offset)=>({state,at:start+offset})

test('unknown times differ from a measured zero and never use numeric coercion',()=>{
  for(const ms of [null,undefined,NaN,Infinity,-Infinity,-1,'',false,'1000',{}])
    assert.equal(duration(ms),'—')
  assert.equal(duration(0),'0 ms')
})

test('Spanish stopwatch text uses complete units across second and minute boundaries',()=>{
  for(const [ms,text] of [
    [1,'1 ms'],[999.9,'999 ms'],[1000,'1,0 s'],[1234,'1,2 s'],[59999,'59,9 s'],
    [60000,'1 m 0 s'],[65001,'1 m 5 s'],[119999,'1 m 59 s'],[3600000,'60 m 0 s']
  ])assert.equal(duration(ms),text)
})

test('only observed phases appear, retaining the first timestamp of each contiguous run',()=>{
  const events=Object.freeze([
    {...event('received',0),extra:'private-marker'},event('queued',300),event('queued',750),
    event('checking',1000),event('checking',1100),event('publishing',2050)
  ].map(Object.freeze))
  assert.deepEqual(timeline(events,start+2500),{
    elapsed:2500,finished:false,steps:[
      {state:'received',label:'Solicitud recibida',at:start,ms:300,active:false},
      {state:'queued',label:'En cola',at:start+300,ms:700,active:false},
      {state:'checking',label:'Comprobando ofertas',at:start+1000,ms:1050,active:false},
      {state:'publishing',label:'Publicando en el mapa',at:start+2050,ms:450,active:true}
    ]
  })
})

test('only the final state decides completion, including after a pause or failed attempt',()=>{
  const events=[event('checking',0),event('paused',100),event('paused',250),event('checking',400),
    event('failed',500),event('queued',600),event('checking',600)]
  const live=timeline(events,start+800)
  assert.equal(live.finished,false)
  assert.equal(live.elapsed,800)
  assert.deepEqual(live.steps.map(s=>[s.state,s.ms,s.active]),[
    ['checking',100,false],['paused',300,false],['checking',100,false],
    ['failed',100,false],['queued',0,false],['checking',200,true]
  ])
  const recovered=[...events,event('verifying',1000),event('ready',1500),event('ready',2000)]
  const done=timeline(recovered,start+9000)
  assert.deepEqual(done,timeline(recovered))
  assert.equal(done.finished,true)
  assert.equal(done.elapsed,1500)
  assert.equal(done.steps.some(s=>s.active),false)
  assert.deepEqual(done.steps.map(s=>s.ms),[100,300,100,100,0,400,500,null])
  assert.equal(done.steps.at(-1).at,start+1500)
  assert.equal(live.steps.at(-1).ms,200)
})

test('each supported state has a distinct short label and the correct finality',()=>{
  const ongoing=['received','queued','finding','checking','branding','mapping','indexing','publishing','verifying']
  const terminal=['ready','review','excluded','empty','paused','failed','known','pending']
  const labels=new Set()
  for(const state of [...ongoing,...terminal]){
    const finished=terminal.includes(state),label=stageLabel(state)
    assert.ok(label&&label!=='—'&&label!==state&&label.length<=30)
    labels.add(label)
    assert.deepEqual(timeline([{state,at:0}],250),{
      elapsed:finished?0:250,finished,steps:[{state,label,at:0,ms:finished?null:250,active:!finished}]
    })
  }
  assert.equal(labels.size,ongoing.length+terminal.length)
})

test('a clock behind the latest transition cannot erase completed time or create negative time',()=>{
  const events=[event('mapping',0),event('indexing',500)]
  for(const now of [start-1,start+100,start+500]){
    const view=timeline(events,now)
    assert.equal(view.elapsed,500)
    assert.deepEqual(view.steps.map(s=>s.ms),[500,0])
    assert.equal(view.steps[1].active,true)
  }
  const done=timeline([...events,event('ready',700)],start-1)
  assert.equal(done.elapsed,700)
  assert.deepEqual(done.steps.map(s=>s.ms),[500,200,null])
})

test('partial observations never substitute the wall clock or a zero for missing times',()=>{
  assert.deepEqual(timeline([],start),{elapsed:null,finished:false,steps:[]})
  const live=timeline([event('finding',0),event('checking',100)])
  assert.equal(live.elapsed,null)
  assert.equal(live.steps[0].ms,100)
  assert.equal(live.steps[1].active,true)
  assert.equal(live.steps[1].ms,null)
  const gap=timeline([event('received',0),{state:'branding'},event('verifying',300),event('ready',350)])
  assert.equal(gap.elapsed,350)
  assert.equal(gap.steps[1].at,null)
  assert.deepEqual(gap.steps.map(s=>duration(s.ms)),['—','—','50 ms','—'])
  assert.equal(timeline([{state:'queued',at:null}],start).elapsed,null)
  assert.equal(timeline([event('checking',0),{state:'failed',at:null}],start+500).elapsed,null)
})

test('unknown state names and unrelated event fields never become dashboard text',()=>{
  for(const state of [undefined,null,'__proto__','constructor','private-marker'])assert.equal(stageLabel(state),'—')
  const result=timeline([{state:'private-marker',at:0},null,{state:'known',at:1,detail:'private-marker'}],3)
  assert.deepEqual(result.steps.map(s=>s.state),['known'])
  assert.ok(!JSON.stringify(result).includes('private-marker'))
})
