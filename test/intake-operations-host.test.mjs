import {test} from 'node:test'
import assert from 'node:assert/strict'
import {once} from 'node:events'
import {Server,request} from 'node:http'
import {duplexPair} from 'node:stream'
import {flowSnapshot,operationsHost,operationsSnapshot} from '../intake/dashboard/operations-host.mjs'
import {growthHost,growthSnapshot} from '../intake/dashboard/growth-host.mjs'
import {recoveryHost} from '../intake/dashboard/recovery-host.mjs'

const sample=()=>({
  generatedAt:'2026-03-05T05:10:27.001Z',editionAt:'2026-03-04T22:37:01Z',mode:'shadow',
  map:9200,mcp:9000,sameEdition:false,groups:1000,automatic:978,externalCalls:0,costMicros:0,
  blocks:[{id:'read',state:'review',checks:24,held:2}],
  incidents:[{id:'abcde1234567',block:'read',ats:'successfactors',reason:'partial',state:'open',observations:122}],
  runs:[{day:'2026-03-04',seconds:6405,listed:9000,exit:4,confirmed:true}]
})

test('only the fixed vocabulary and scalar observations reach the operations report',()=>{
  const raw=sample()
  for(const record of [raw,raw.blocks,raw.blocks[0],raw.incidents,raw.incidents[0],raw.runs,raw.runs[0]]){
    record.toJSON=()=>assert.fail('never serialize source objects')
    record.private='private diagnostic'
    record.link=raw
    Object.defineProperty(record,'extra',{enumerable:true,get:()=>assert.fail('read an unrelated value')})
  }
  Object.assign(raw.blocks[0],{owner:'private owner',name:'private label',summary:'private summary'})
  Object.assign(raw.incidents[0],{owner:'private owner',title:'private employer',next:'private address'})
  const report=operationsSnapshot(raw)
  raw.blocks[0].checks=0
  raw.incidents[0].ats='private'
  raw.runs[0].confirmed=false
  const expected=sample()
  expected.blocks=[{id:'read',name:'Lectura',owner:'map-altas',state:'review',
    summary:'2 observaciones pendientes en la última medición.',checks:24}]
  expected.incidents=[{id:'abcde1234567',block:'read',ats:'successfactors',owner:'map-altas',
    title:'Lectura parcial',state:'open',observations:122,
    next:'Localizar las páginas que faltan en la lectura guardada antes de inferir bajas.'}]
  assert.deepEqual(report,expected)
  assert.deepEqual(JSON.parse(JSON.stringify(report)),expected)
})

function studio(){
  const time='2026-03-08T11:03:01Z'
  const done={state:'checked',opened:time,closed:time,calls:0,issues:0}
  const step={step:'web',state:'checked',ms:0}
  return {observedAt:time,lanes:[
    {kind:'intake',...done,steps:[step,{...step,step:'community',ms:1580}]},
    {kind:'fast',...done,state:'unconfirmed',closed:null,steps:[{step:'increment',state:'unconfirmed',ms:null}]},
    {kind:'batch',state:'empty'},
    {kind:'catalog',...done,state:'running',closed:null,steps:[{step:'writer',state:'running',ms:null}]},
    {kind:'package',state:'unavailable'}
  ]}
}

test('Studio observations have their own clock and never forward identifiers, URLs or evidence',()=>{
  const data=studio()
  for(const record of [data,data.lanes,data.lanes[0],data.lanes[0].steps,data.lanes[0].steps[0]]){
    record.private='sensitive link'
    record.toJSON=()=>assert.fail('never serialize source')
    Object.defineProperty(record,'id',{get:()=>assert.fail('unselected value')})
  }
  const clean=operationsSnapshot({...sample(),studio:data})
  data.lanes[0].steps[0].ms=70
  assert.deepEqual(JSON.parse(JSON.stringify(clean.studio)),studio())
  delete clean.studio
  assert.deepEqual(clean,operationsSnapshot(sample()))
})

test('inconsistent or opaque Studio observations fail locally without hiding other journals',()=>{
  for(const mutate of [
    lane=>lane.kind='catalog',lane=>lane.state='published',lane=>lane.issues=-1,
    lane=>lane.calls=Number.MAX_SAFE_INTEGER+1,lane=>lane.closed=null,
    lane=>lane.opened='2026-02-31T12:15:45Z',lane=>lane.closed='2026-03-08T11:03:02Z',
    lane=>lane.steps[0].step='writer',lane=>lane.steps[0].ms=0.1,
    lane=>lane.steps[0].state='held',lane=>lane.steps[0].state='running',
    lane=>lane.steps=new Array(251).fill(lane.steps[0]),
    lane=>Object.defineProperty(lane,'opened',{get:()=>assert.fail('must not evaluate')})
  ]){
    const data=studio()
    mutate(data.lanes[0])
    const expected=studio()
    expected.lanes[0]={kind:'intake',state:'unavailable'}
    assert.deepEqual(operationsSnapshot({...sample(),studio:data}).studio,expected)
  }
  for(const invalid of [{},null,{...studio(),observedAt:'bad'},{...studio(),lanes:[]}]){
    assert.deepEqual(operationsSnapshot({...sample(),studio:invalid}),operationsSnapshot(sample()))
  }
})

const invalid=data=>assert.throws(()=>operationsSnapshot(data),{message:'Operations observation unavailable'})
const freshness=()=>({
  asOf:'2026-03-04T22:30:01Z',sample:8500,sevenDays:6550,fourteenDays:3280,
  sources:350,eligible:301,failed:40,planned:18,plannedJobs:300,systems:3,renewalRisk:55,riskJobs:149
})

function trial(state='running',statuses=['checked','reused','running','running','waiting']){
  return {
    at:'2026-03-05T05:30:00Z',state,mode:'routine',seconds:31,listed:9100,sources:64,
    added:12,returned:5,missing:3,
    steps:['build','replay','map','store','comparison'].map((id,i)=>({
      id,status:statuses[i],ms:statuses[i]==='checked'?i*200:null
    }))
  }
}

test('the trial clock and counts are independent of production and the reading cutoff',()=>{
  assert.equal(Object.hasOwn(operationsSnapshot(sample()),'trial'),false)
  const max=Number.MAX_SAFE_INTEGER
  for(const entry of [
    trial(),trial('checking',Array(5).fill('waiting')),
    trial('held',['reused','checked','held','held','waiting']),
    trial('verified-locally',['checked','reused','reused','checked','checked']),
    trial('verified-locally',Array(5).fill('reused')),
    {...trial('verified-locally',Array(5).fill('checked')),mode:'final',at:'2024-02-29T23:59:59Z'},
    {...trial(),seconds:0,listed:0,sources:0,added:0,returned:0,missing:100},
    {...trial(),seconds:max,listed:max,sources:max,added:max,returned:max,missing:max}
  ]){
    const raw={...sample(),freshness:freshness(),trial:entry}
    const copy=operationsSnapshot(raw)
    assert.deepEqual(copy,{...operationsSnapshot(sample()),freshness:freshness(),trial:entry})
    entry.state='private'
    entry.steps[0].id='private'
    assert.doesNotMatch(JSON.stringify(copy),/private/)
  }
})

test('trial records require exact fields, UTC seconds, safe counts and an ordered chain of evidence',()=>{
  const reject=value=>invalid({...sample(),trial:value})
  for(const value of [undefined,null,[],1,false,'private',{},Object.create(trial())])reject(value)
  for(const key of Object.keys(trial())){
    const entry=trial()
    delete entry[key]
    reject(entry)
  }
  for(const key of ['seconds','listed','sources','added','returned','missing']){
    for(const value of [null,false,'0',-1,0.5,NaN,2**53])reject({...trial(),[key]:value})
  }
  for(const patch of [
    {at:'2026-02-29T05:30:00Z'},{at:'2026-03-05T05:30:00.000Z'},{at:'2026-03-05T05:30:00+00:00'},
    {at:'2026-03-05T05:30:00'},{at:0},{state:'verified'},{state:'held'},{state:'verified-locally'},
    {mode:'publish'},{added:9101},{returned:13},{args:['private']},{steps:null},{steps:{}},
    {steps:trial().steps.reverse()},{steps:trial().steps.slice(1)},{steps:trial().steps.concat(null)},
    {steps:new Array(5)}
  ])reject({...trial(),...patch})
  for(const status of ['running','waiting','held']){
    reject(trial('verified-locally',['checked','checked','reused','checked',status]))
  }
  for(const step of [null,{},[],{id:'map',status:'checked',ms:1},{id:'build',status:'checked'},
    {id:'build',status:'verified',ms:null},{...trial().steps[0],trace:'private'}]){
    const entry=trial()
    entry.steps[0]=step
    reject(entry)
  }
  for(const status of ['waiting','running','checked','held','reused']){
    for(const ms of status==='checked'?[null,-1,1.5,2**53,false,'0']:[0,'1',undefined]){
      const entry=trial()
      entry.steps[0]={id:'build',status,ms}
      reject(entry)
    }
  }
})

test('trial projection never evaluates observer code or forwards private extensions',()=>{
  let touched=0
  const touch=()=>{touched++;throw Error('private diagnostic')}
  for(const [select,key] of [[d=>d,'trial'],[d=>d.trial,'state'],[d=>d.trial.steps,2],
    [d=>d.trial.steps[3],'ms'],[d=>d.trial.steps,'toJSON'],[d=>d.trial,Symbol.iterator]]){
    const data={...sample(),trial:trial()}
    Object.defineProperty(select(data),key,{get:touch})
    invalid(data)
  }
  for(const [select,key] of [[d=>d,'trial'],[d=>d.trial,'steps'],[d=>d.trial.steps,0]]){
    const data={...sample(),trial:trial()}
    const record=select(data)
    record[key]=new Proxy(record[key],{get:touch,ownKeys:touch,getOwnPropertyDescriptor:touch,getPrototypeOf:touch})
    invalid(data)
  }
  assert.equal(touched,0)
})

const turn={
  checkedAt:'2026-12-20T20:20:00Z',plannedAt:'2026-12-21T00:30:00Z',phase:'planned',
  admitted:4,selected:4,due:4,read:null,complete:null,listed:null
}

test('the first real reading is independent of the rehearsal and contains only cohort totals',()=>{
  assert.equal(Object.hasOwn(operationsSnapshot(sample()),'turn'),false)
  const max=Number.MAX_SAFE_INTEGER
  for(const patch of [
    {},{phase:'running'},{phase:'held',selected:0,due:0},{phase:'held',due:2,read:2,complete:1},
    {phase:'closed',read:0,complete:0},{phase:'closed',read:4,complete:4},
    {phase:'verified',read:4,complete:4,listed:0},
    {phase:'verified',admitted:max,selected:max,due:max,read:max,complete:max,listed:max}
  ]){
    const raw=Object.assign(Object.create(null),turn,patch)
    const copy=operationsSnapshot({...sample(),turn:raw})
    raw.phase='private'
    assert.deepEqual(copy,{...operationsSnapshot(sample()),turn:{...turn,...patch}})
  }
})

test('invalid first reading dates, count hierarchies or phase evidence reject the whole report',()=>{
  const reject=value=>invalid({...sample(),turn:value})
  for(const value of [null,undefined,[],0,'private',Object.create(turn)])reject(value)
  for(const key of Object.keys(turn)){
    const entry={...turn}
    delete entry[key]
    reject(entry)
  }
  const done={...turn,phase:'verified',read:4,complete:4,listed:1}
  for(const key of ['admitted','selected','due','read','complete','listed']){
    for(const value of [null,false,'4',-1,1.5,NaN,2**53])reject({...done,[key]:value})
  }
  for(const key of ['checkedAt','plannedAt'])for(const value of [
    '2026-02-29T04:05:06Z','2026-01-03T24:00:00Z','2026-01-03T00:00:00.000Z','2026-01-03T00:00:00+00:00',0
  ])reject({...turn,[key]:value})
  for(const patch of [
    {phase:'published'},{admitted:0,selected:0,due:0},{selected:5},{selected:3},{due:3},
    {phase:'running',read:0,complete:0},{read:4,complete:4},{listed:0},{phase:'closed'},
    {phase:'closed',read:4,complete:4,listed:0},{phase:'verified',read:3,complete:3,listed:1},
    {phase:'held',read:1},{phase:'held',complete:0},{phase:'held',due:2,read:3,complete:2},
    {phase:'held',read:2,complete:3},{phase:'held',read:4,complete:4,listed:0}
  ])reject({...turn,...patch})
})

test('the first reading rejects extensions and hooks without evaluating them',()=>{
  const touch=()=>assert.fail('read private data')
  invalid({...sample(),get turn(){touch()}})
  for(const entry of [
    {...turn,companies:[]},{...turn,[Symbol()]:0},{...turn,get phase(){touch()}},
    Object.defineProperty({...turn},'read',{enumerable:false}),
    Object.assign(Object.create({toJSON:touch}),turn),
    new Proxy(turn,{get:touch,ownKeys:touch,getOwnPropertyDescriptor:touch,getPrototypeOf:touch})
  ])invalid({...sample(),turn:entry})
})

const inboxPlan={
  day:'2026-07-08',checkedAt:'2026-07-08T22:17:23Z',acknowledged:false,
  total:20,registered:3,retired:0,conflict:0,stopped:0,
  awaiting:{ordinary:12,separate:4,collection:1,unassigned:0,ambiguous:0}
}

test('the inbox is optional and its receipt, registration and possible readers are independent',()=>{
  const raw={...sample(),turn,trial:trial()}
  const original=operationsSnapshot(raw)
  assert.equal(Object.hasOwn(original,'inboxPlan'),false)
  const empty={ordinary:0,separate:0,collection:0,unassigned:0,ambiguous:0}
  for(const plan of [
    inboxPlan,{...inboxPlan,registered:0,retired:1,conflict:2,stopped:17},
    {...inboxPlan,acknowledged:true,registered:0,awaiting:{...empty,unassigned:9,ambiguous:11}},
    {...inboxPlan,day:'2024-02-29',checkedAt:'2024-02-29T00:00:00Z',total:1,registered:1,awaiting:empty},
    {...inboxPlan,total:200,registered:0,awaiting:{...empty,collection:200},stopped:200}
  ]){
    const source=structuredClone(plan)
    const report=operationsSnapshot({...raw,inboxPlan:source})
    source.total=0
    source.awaiting.ordinary=0
    assert.deepEqual(report,{...original,inboxPlan:plan})
    assert.notEqual(report.inboxPlan.awaiting,source.awaiting)
  }
})

test('inbox rejects inconsistent UTC days, counts, overlapping holds and incomplete groups',()=>{
  const reject=value=>invalid({...sample(),inboxPlan:value})
  const patch=changes=>reject({...inboxPlan,...changes})
  for(const value of [null,undefined,[],false,'private',{},Object.create(inboxPlan)])reject(value)
  for(const key of Object.keys(inboxPlan)){
    const entry=structuredClone(inboxPlan)
    delete entry[key]
    reject(entry)
  }
  for(const key of Object.keys(inboxPlan.awaiting)){
    const awaiting={...inboxPlan.awaiting}
    delete awaiting[key]
    patch({awaiting})
    for(const value of [-1,0.5,false,'0',null,2**53])patch({awaiting:{...inboxPlan.awaiting,[key]:value}})
  }
  for(const key of ['total','registered','retired','conflict','stopped']){
    for(const value of [-1,0.5,false,'0',null,2**53])patch({[key]:value})
  }
  const empty={ordinary:0,separate:0,collection:0,unassigned:0,ambiguous:0}
  for(const change of [
    {day:'2026-07-09'},{day:'2026-02-29'},{day:'2026-7-8'},{checkedAt:'2026-07-08T22:17:23.000Z'},
    {checkedAt:'2026-07-08T22:17:23+00:00'},{acknowledged:1},{acknowledged:'false'},
    {total:0,registered:0,awaiting:empty},{total:201,registered:201,awaiting:empty},
    {total:19},{total:21,stopped:1},{stopped:18},{awaiting:null},
    {awaiting:{...empty,ordinary:15,ambiguous:1,unassigned:1},stopped:16}
  ])patch(change)
})

test('inbox projection never reads observer hooks or exposes extensions at either level',()=>{
  const touch=()=>assert.fail('read a private value')
  invalid({...sample(),get inboxPlan(){touch()}})
  for(const entry of [
    {...inboxPlan,url:'private'},{...inboxPlan,get awaiting(){touch()}},
    {...inboxPlan,awaiting:{...inboxPlan.awaiting,get collection(){touch()}}},
    {...inboxPlan,awaiting:{...inboxPlan.awaiting,provider:'private'}},
    {...inboxPlan,awaiting:new Proxy(inboxPlan.awaiting,{get:touch,ownKeys:touch,getOwnPropertyDescriptor:touch})},
    Object.defineProperty({...inboxPlan},'toJSON',{value:touch})
  ])invalid({...sample(),inboxPlan:entry})
})

const closing={
  observedAt:'2026-07-04T22:22:23Z',webAt:'2026-07-03T22:10:00Z',mcpAt:'2026-07-04T21:15:16Z',
  web:70231,mcp:70123,sameEdition:false,deadline:'2026-07-05T22:25:00Z',
  risk:[{cause:'reader',sources:8,jobs:1582},{cause:'interrupted',sources:2,jobs:11},{cause:'separate',sources:1,jobs:0}]
}

const migration={
  editionAt:closing.mcpAt,active:closing.mcp,cycles:2,compared:146720,referenceMs:14520,
  mapsMs:23841,firstBoards:6,kept:71104,blockedJobs:83
}

const inventoryClosing={...closing,web:987,mcp:1000,risk:[]}
const availability={
  editionAt:inventoryClosing.mcpAt,active:1000,total:1150,hidden:150,watching:20,
  reviewedAt:'2026-07-04T22:32:10Z',added:4,verified:1004,writerMs:65432
}

test('availability ties stored and searchable records to MCP and keeps Studio additions local',()=>{
  const base={...sample(),closing:inventoryClosing}
  const original=operationsSnapshot(base),max=Number.MAX_SAFE_INTEGER
  assert.equal(Object.hasOwn(original,'availability'),false)
  const raw={...availability}
  const copy=operationsSnapshot({...base,availability:raw})
  raw.total=1
  assert.deepEqual(copy,{...original,availability})
  for(const entry of [
    {active:0,total:0,hidden:0,watching:0,added:1,verified:1,writerMs:1},
    {active:0,total:max,hidden:max,watching:0,added:max,verified:max,writerMs:max},
    {active:max-1,total:max,hidden:1,watching:max-1,added:1,verified:max,writerMs:60000}
  ]){
    const evidence={...availability,...entry,reviewedAt:'2026-07-04T21:15:17Z'}
    const result=operationsSnapshot({...base,closing:{...inventoryClosing,mcp:entry.active},availability:evidence})
    assert.deepEqual(result.availability,evidence)
  }
})

test('availability rejects unverified counts, crossed editions, unsafe numbers and private fields',()=>{
  const base={...sample(),closing:inventoryClosing}
  const reject=value=>invalid({...base,availability:value})
  const patch=changes=>reject({...availability,...changes})
  invalid({...sample(),availability})
  invalid({...base,closing:{...inventoryClosing,mcpAt:closing.webAt},availability})
  invalid({...base,closing:{...inventoryClosing,mcp:inventoryClosing.web},availability})
  for(const key of Object.keys(availability)){
    const raw={...availability}
    delete raw[key]
    reject(raw)
    if(key.endsWith('At')){
      for(const value of [null,1,'2026-02-29T22:32:10Z',availability[key].replace('Z','.000Z'),
        availability[key].replace('Z','+00:00')])patch({[key]:value})
    }else{
      for(const value of [-1,1.5,NaN,Infinity,Number.MAX_SAFE_INTEGER+1,null,true,'4'])patch({[key]:value})
    }
  }
  for(const changes of [
    {reviewedAt:closing.webAt},{reviewedAt:availability.editionAt},{total:1149},{hidden:151},
    {watching:1001},{added:0,verified:1000},{added:3},{verified:1000},{writerMs:0},
    {total:2**53,hidden:2**53-1000},{added:2**53-1000,verified:2**53}
  ])patch(changes)
  const touch=()=>assert.fail('read a private value')
  invalid({...base,get availability(){touch()}})
  for(const value of [
    null,undefined,[],false,'private',{},Object.create(availability),
    {...availability,company:'private'},{...availability,[Symbol()]:1},{...availability,get hidden(){touch()}},
    Object.defineProperty({...availability},'writerMs',{enumerable:false}),
    Object.defineProperty({...availability},'toJSON',{value:touch}),
    Object.assign(Object.create({toJSON:touch}),availability),
    new Proxy(availability,{get:touch,ownKeys:touch,getOwnPropertyDescriptor:touch,getPrototypeOf:touch})
  ])reject(value)
})

test('migration copies only evidence for the current MCP closing, regardless of which run was faster',()=>{
  const base={...sample(),closing}
  const original=operationsSnapshot(base),max=Number.MAX_SAFE_INTEGER
  assert.equal(Object.hasOwn(original,'migration'),false)
  for(const patch of [{},{referenceMs:max,mapsMs:1},{referenceMs:1,mapsMs:1}]){
    const raw={...migration,...patch}
    const copy=operationsSnapshot({...base,migration:raw})
    raw.active=0
    assert.deepEqual(copy,{...original,migration:{...migration,...patch}})
  }
  for(const active of [1,max]){
    const entry={...migration,active,kept:active,compared:active,firstBoards:active,blockedJobs:active}
    const result=operationsSnapshot({...base,closing:{...closing,mcp:active,risk:[]},migration:entry})
    assert.deepEqual(result.migration,entry)
  }
})

test('migration rejects crossed editions, invalid totals and non-records without inspecting private hooks',()=>{
  const reject=value=>invalid({...sample(),closing,migration:value})
  const patch=changes=>reject({...migration,...changes})
  invalid({...sample(),migration})
  for(const key of Object.keys(migration)){
    const raw={...migration}
    delete raw[key]
    reject(raw)
    if(key!=='editionAt'){
      for(const value of [0,-1,1.5,NaN,Infinity,Number.MAX_SAFE_INTEGER+1,null,true,'2'])patch({[key]:value})
    }
  }
  for(const changes of [
    {editionAt:closing.webAt},{editionAt:closing.mcpAt.replace('Z','.000Z')},{active:closing.web},
    {cycles:1},{cycles:3},{compared:migration.kept-1},{kept:migration.active-1},
    {blockedJobs:migration.active+1},{firstBoards:migration.active+1}
  ])patch(changes)
  invalid({...sample(),closing:{...closing,mcp:0,risk:[]},migration:{...migration,active:0}})
  const touch=()=>assert.fail('read private data')
  invalid({...sample(),closing,get migration(){touch()}})
  for(const value of [
    null,undefined,[],false,'private',{},Object.create(migration),
    {...migration,companies:[]},{...migration,[Symbol()]:0},{...migration,get mapsMs(){touch()}},
    Object.defineProperty({...migration},'toJSON',{value:touch}),
    Object.assign(Object.create({toJSON:touch}),migration),
    new Proxy(migration,{get:touch,ownKeys:touch,getOwnPropertyDescriptor:touch,getPrototypeOf:touch})
  ])reject(value)
})

test('public closing is an independent, optional copy with explicit edition identity and bounded risk',()=>{
  const base={...sample(),trial:trial(),turn,freshness:freshness()}
  const original=operationsSnapshot(base),max=Number.MAX_SAFE_INTEGER
  assert.equal(Object.hasOwn(original,'closing'),false)
  for(const patch of [
    {},{webAt:closing.mcpAt,web:closing.mcp},{webAt:closing.mcpAt,web:closing.mcp,sameEdition:true},
    {mcpAt:closing.observedAt,web:0,mcp:0,risk:[]},{webAt:closing.observedAt,mcp:0,risk:[closing.risk[2]]},
    {mcp:max,risk:[{cause:'interrupted',sources:max-1,jobs:max-1},{cause:'reader',sources:1,jobs:1}]}
  ]){
    const raw=structuredClone({...closing,...patch})
    const copy=operationsSnapshot({...base,closing:raw})
    raw.mcp=17
    if(raw.risk.length)raw.risk[0].cause='private'
    raw.risk.length=0
    assert.deepEqual(copy,{...original,closing:{...closing,...patch}})
  }
})

test('public closing rejects invalid UTC clocks, inconsistent editions and unsafe group totals',()=>{
  const reject=value=>invalid({...sample(),closing:value})
  const patch=changes=>reject({...closing,...changes})
  const row=closing.risk[0],max=Number.MAX_SAFE_INTEGER
  for(const value of [null,undefined,[],false,'private',{},Object.create(closing)])reject(value)
  for(const key of Object.keys(closing)){
    const raw={...closing}
    delete raw[key]
    reject(raw)
  }
  for(const key of ['observedAt','webAt','mcpAt','deadline'])for(const value of [
    null,'2026-02-29T04:05:06Z','2026-07-01T04:05:06.000Z','2026-07-01T04:05:06+00:00','2026-07-01'
  ])patch({[key]:value})
  for(const value of [null,false,'1',-1,0.5,NaN,Infinity,2**53]){
    patch({web:value})
    patch({mcp:value})
    for(const key of ['jobs','sources'])patch({risk:[{...row,[key]:value}]})
  }
  for(const change of [
    {webAt:closing.deadline},{mcpAt:closing.deadline},{deadline:closing.observedAt},{deadline:closing.webAt},
    {sameEdition:null},{sameEdition:1},{sameEdition:true,webAt:closing.mcpAt},{sameEdition:true,web:closing.mcp},
    {mcp:1592},{extra:1},{risk:[{...row,sources:max},closing.risk[1]]},
    {mcp:max,risk:[{...row,jobs:max},closing.risk[1]]}
  ])patch(change)
  for(const risk of [null,{},'private',new Array(1),[null],[{}],[row,{...row}],[...closing.risk,row],
    [{...row,cause:'private'}],[{...row,sources:0}],[{...row,company:'private'}],[{cause:'reader',sources:1}]
  ])patch({risk})
})

test('public closing never evaluates observer accessors or array hooks',()=>{
  const touch=()=>assert.fail('read private data')
  invalid({...sample(),get closing(){touch()}})
  for(const [select,key] of [[c=>c,'web'],[c=>c,'risk'],[c=>c.risk,0],[c=>c.risk,Symbol.iterator],
    [c=>c.risk,'toJSON'],[c=>c.risk[0],'jobs'],[c=>c.risk[1],'extra']]){
    const entry=structuredClone(closing)
    Object.defineProperty(select(entry),key,{get:touch})
    invalid({...sample(),closing:entry})
  }
  for(const [select,key] of [[d=>d,'closing'],[d=>d.closing,'risk'],[d=>d.closing.risk,0]]){
    const data={...sample(),closing:structuredClone(closing)}
    const record=select(data)
    record[key]=new Proxy(record[key],{get:touch,ownKeys:touch,getOwnPropertyDescriptor:touch,getPrototypeOf:touch})
    invalid(data)
  }
})

test('freshness is optional and exposes only the measurement cutoff and approved counters',()=>{
  assert.equal(Object.hasOwn(operationsSnapshot(sample()),'freshness'),false)
  let touched=0
  const touch=()=>{touched++;throw Error('private diagnostic')}
  const raw={...sample(),freshness:{...freshness(),owner:'private owner',toJSON:touch}}
  raw.freshness.raw=raw
  Object.defineProperty(raw.freshness,'details',{enumerable:true,get:touch})
  const projected=operationsSnapshot(raw)
  raw.freshness.sample=0
  assert.deepEqual(projected.freshness,freshness())
  assert.deepEqual(JSON.parse(JSON.stringify(projected)),{...operationsSnapshot(sample()),freshness:freshness()})
  for(const key of Object.keys(freshness())){
    const data={...sample(),freshness:freshness()}
    Object.defineProperty(data.freshness,key,{get:touch})
    invalid(data)
  }
  invalid(Object.defineProperty(sample(),'freshness',{get:touch}))
  invalid({...sample(),freshness:new Proxy(freshness(),{getOwnPropertyDescriptor:touch})})
  invalid({...sample(),freshness:Object.create(freshness())})
  assert.equal(touched,0)
})

test('nested ages, empty boards and other collections have independent bounds',()=>{
  const max=Number.MAX_SAFE_INTEGER
  const zero={asOf:sample().generatedAt,sample:0,sevenDays:0,fourteenDays:0,sources:0,
    eligible:0,failed:0,planned:0,plannedJobs:0,systems:0,renewalRisk:0,riskJobs:0}
  for(const data of [
    zero,{...zero,renewalRisk:750,riskJobs:12000},
    {...zero,sources:3,eligible:2,failed:1,planned:2,systems:1},
    {...freshness(),sevenDays:0,fourteenDays:0,renewalRisk:1,riskJobs:0},
    {...freshness(),sample:max,sevenDays:max,fourteenDays:max,plannedJobs:max,systems:14,
      sources:max,eligible:max-40,renewalRisk:max,riskJobs:max}
  ])assert.deepEqual(operationsSnapshot({...sample(),freshness:data}).freshness,data)
})

test('invalid optional measurements fail closed without clamping ages, holdings or simulated coverage',()=>{
  for(const value of [undefined,null,[],false,'private'])invalid({...sample(),freshness:value})
  for(const key of Object.keys(freshness())){
    const row=freshness()
    delete row[key]
    invalid({...sample(),freshness:row})
    for(const value of [-1,0.5,2**53,NaN,null,true,'1']){
      invalid({...sample(),freshness:{...row,[key]:value}})
    }
  }
  for(const patch of [
    {asOf:'2026-02-29T00:00:00Z'},{asOf:'2026-03-04T10:00:00'},{asOf:'2026-03-05T05:10:27.002Z'},
    {sevenDays:8501},{fourteenDays:6551},{eligible:351},{failed:50},{planned:302},
    {plannedJobs:8501},{planned:0,systems:0},{systems:0},{systems:15},{planned:2},
    {renewalRisk:0},{sources:Number.MAX_SAFE_INTEGER,eligible:Number.MAX_SAFE_INTEGER,failed:1}
  ])invalid({...sample(),freshness:{...freshness(),...patch}})
})

const issue=(change={},block={})=>{
  const data=sample()
  Object.assign(data.blocks[0],block)
  Object.assign(data.incidents[0],change)
  return operationsSnapshot(data).incidents[0]
}

test('all eleven phases and their incidents receive the same fixed owner, independent of input order',()=>{
  const teams={
    discover:'descubrimiento',admit:'altas',read:'altas',join:'canonico',roles:'busqueda',
    enrich:'busqueda',places:'rutas',search:'busqueda',publish:'canonico',map:'experiencia',audit:'canonico'
  }
  const data=sample(),ids=Object.keys(teams).reverse()
  data.blocks=ids.map(id=>({id,state:'review',checks:1,held:1}))
  data.incidents=ids.map((block,i)=>({...data.incidents[0],block,id:i.toString(16).padStart(12,'0'),ats:null})).reverse()
  const {blocks,incidents}=operationsSnapshot(data)
  assert.deepEqual(blocks.map(row=>row.id),ids)
  assert.equal(new Set(blocks.map(row=>row.name)).size,ids.length)
  for(const row of blocks){
    assert.equal(row.owner,'map-'+teams[row.id])
    assert.match(row.summary,/^1 observación pendiente /)
    assert.ok(row.name.length>0&&row.name.length<=64)
  }
  for(const row of incidents){
    assert.equal(row.owner,'map-'+teams[row.block])
    assert.equal(row.ats,null)
  }
})

test('a current hold count is independent of carry-over incidents, past recoveries and total groups',()=>{
  const data=sample()
  Object.assign(data,{groups:0,automatic:0})
  const block=data.blocks[0],incident=data.incidents[0]
  block.held=0
  for(const state of ['review','paused']){
    block.state=state
    for(const checks of [0,5]){
      block.checks=checks
      const report=operationsSnapshot(data)
      assert.equal(report.blocks[0].state,state)
      assert.match(report.blocks[0].summary,checks?/Sin observaciones pendientes/:/Sin observaciones en/)
      assert.match(report.blocks[0].summary,state==='review'?/revisión sigue abierta/:/mantiene la pausa/)
      assert.equal(report.incidents[0].observations,122)
      assert.ok(report.incidents[0].next)
    }
  }
  incident.state='confirmed'
  block.state='ok'
  const history=operationsSnapshot(data)
  assert.equal(history.blocks[0].state,'ok')
  assert.equal(history.incidents[0].next,null)
  data.incidents=[]
  assert.deepEqual(operationsSnapshot(data).blocks,history.blocks)
  Object.assign(block,{checks:0,state:'unknown'})
  assert.equal(operationsSnapshot(data).blocks[0].state,'unknown')
  data.blocks=[]
  data.runs=[]
  Object.assign(data,{map:null,mcp:null,editionAt:null,sameEdition:null})
  assert.deepEqual(operationsSnapshot(data),data)
})

const reasons=[
  'no-proof','identity','blocked','rate-limit','suspended','partial','missing','parse-error','invalid-loss',
  'redirect','fault','total-mismatch','empty-after-active','sharp-drop','expiry','signature','role-order',
  'loss','intermediate-clock','receipt','serving','unstable','query','map-lag','contract'
]

test('every cause has short local guidance, preserves pauses and requires new evidence after a test',()=>{
  const titles=new Set()
  for(const reason of reasons){
    for(const state of ['open','assigned','diagnosed','tested','confirmed']){
      const row=issue({reason,state},{state:'paused'})
      assert.equal(row.state,state)
      assert.ok(row.title.length>0&&row.title.length<=96)
      assert.equal(Object.hasOwn(row,'reason'),false)
      titles.add(row.title)
      if(state==='confirmed'){
        assert.equal(row.next,null)
      }else{
        assert.match(row.next,/^Mantener la pausa\./)
        assert.ok(row.next.length<=200,reason)
        if(state==='tested')assert.match(row.next,/Comparar una nueva prueba del mismo alcance antes de confirmar/)
      }
    }
  }
  assert.equal(titles.size,reasons.length)
  for(const reason of ['blocked','rate-limit','suspended'])assert.match(issue({reason}).next,/Mantener la pausa/)
  assert.match(issue({reason:'rate-limit'}).title,/429/)
  assert.match(issue({reason:'receipt'}).next,/recepción no confirma el cierre.*ambos destinos/)
  assert.match(issue({reason:'intermediate-clock'}).next,/fecha de la unión final.*intermedia/)
  assert.match(issue({reason:'map-lag'}).title,/Map público.*edición anterior/)
  assert.match(issue({reason:'invalid-loss'}).title,/ofertas.*referencias ilegibles/)
  assert.match(issue({reason:'loss'}).title,/cobertura.*fichas comunes/)
})

test('calendar cutoffs, unknown totals, nullable measurements and dual receipts survive projection',()=>{
  const data=sample()
  data.generatedAt='2024-02-29T23:59:59Z'
  data.editionAt='2024-02-29T23:59:59.000Z'
  data.map=data.mcp=0
  data.runs=[
    {day:'2024-02-29',seconds:0,listed:0,exit:4,confirmed:true},
    {day:'2024-02-28',seconds:65,listed:23,exit:0,confirmed:false},
    {day:'2024-02-27',seconds:null,listed:null,exit:null,confirmed:false}
  ]
  const report=operationsSnapshot(data)
  assert.deepEqual(report.runs,data.runs)
  assert.equal(report.sameEdition,false)
  data.sameEdition=true
  assert.equal(operationsSnapshot(data).sameEdition,true)
  const max=Number.MAX_SAFE_INTEGER
  Object.assign(data,{map:null,mcp:max,sameEdition:null,groups:max,automatic:max,externalCalls:max,costMicros:max})
  Object.assign(data.blocks[0],{checks:max,held:max})
  const unknown=operationsSnapshot(data)
  assert.equal(unknown.sameEdition,null)
  assert.equal(unknown.map,null)
  assert.equal(unknown.mcp,max)
  assert.equal(unknown.automatic,max)
  assert.equal(unknown.costMicros,max)
  assert.match(unknown.blocks[0].summary,/9\.007\.199\.254\.740\.991 observaciones/)
})

const growth=ats=>({
  observed:'2026-03-05T05:10:27.001Z',target:3500000,sameEdition:false,
  map:{built:'2026-03-01T22:37:05Z',listed:9200,uniqueUrls:9199},
  mcp:{built:'2026-03-04T22:37:01Z',listed:9000,uniqueUrls:8791},
  previous:{built:'2026-03-03T22:37:01Z',listed:9100},gains:250,losses:350,top200:8900,
  providers:[{ats,listed:9000,sources:400,p50:2,p90:10,large:1}]
})

test('only systems from the closed growth vocabulary or a common incident can be named',()=>{
  for(const ats of [
    'workday','smartrecruiters','phenom','greenhouse','successfactors','oraclecloud',
    'paylocity','adpmyjobs','lever','ashby','workable','jazzhr','teamtailor','personio',
    'recruitee','breezy','join','pinpoint','applicantpro','avature','clearcompany',
    'taleez','pageup','homerun'
  ])assert.equal(issue({ats}).ats,growthSnapshot(growth(ats)).providers[0].ats)
  assert.equal(issue({ats:null}).ats,null)
  for(const ats of ['internal','oracle','Workday','workday ','constructor','',42]){
    assert.throws(()=>growthSnapshot(growth(ats)))
    assert.throws(()=>issue({ats}),/unavailable/)
  }
})

test('missing fields, repeated identifiers and unrecognised codes cannot create a partial report',()=>{
  for(const entry of [d=>d,d=>d.blocks[0],d=>d.incidents[0],d=>d.runs[0]]){
    for(const key of Object.keys(entry(sample()))){
      const data=sample()
      delete entry(data)[key]
      invalid(data)
      entry(data)[key]='unapproved observer text'
      invalid(data)
    }
  }
  for(const corrupt of [
    d=>d.mode='live',d=>d.mode=['shadow'],d=>d.sameEdition='false',d=>d.sameEdition=true,
    d=>d.blocks=null,d=>d.incidents={},d=>d.runs=[null],d=>d.blocks=[undefined],
    d=>d.blocks.push({...d.blocks[0]}),d=>d.incidents.push({...d.incidents[0]}),
    d=>d.blocks[0].id='unassigned',d=>d.blocks[0].state='confirmed',d=>d.incidents[0].block='audit',
    d=>d.incidents[0].reason='unknown',d=>d.incidents[0].state='ok',d=>d.incidents[0].block='__proto__',
    d=>d.incidents[0].reason='toString',d=>d.incidents[0].id='abcdefABCDEF',
    d=>d.incidents[0].id='0'.repeat(13),d=>d.incidents[0].id='0123456789ag',
    d=>d.incidents[0].id=['abcdefabcdef'],d=>d.runs[0].confirmed=1
  ]){
    const data=sample()
    corrupt(data)
    invalid(data)
  }
  for(const value of [undefined,null,0,[],false,'internal'])invalid(value)
})

test('impossible totals and invalid or future cutoffs fail closed without coercion',()=>{
  for(const [section,changes] of [
    [null,[{map:-1},{mcp:2**53},{groups:1.2},{automatic:1001},{externalCalls:-1},{costMicros:'10'},
      {generatedAt:null},{generatedAt:'2026-02-29T00:00:00Z'},{generatedAt:'2026-03-05T05:10:27.12Z'},
      {editionAt:'2026-03-05T05:10:27.002Z'},{editionAt:'2026-03-04T23:00:00+00:00'},
      {editionAt:'0000-01-01T00:00:00Z'},{editionAt:'2026-02-30T00:00:00Z'}]],
    ['blocks',[{held:-1},{held:25},{checks:NaN},{held:true},{checks:2**53},{state:'ok',held:1}]],
    ['incidents',[{observations:0},{observations:-1},{observations:2**53},{observations:null}]],
    ['runs',[{day:'2026-03-06'},{day:'2026-02-29'},{day:'2026-03-01T00:00:00Z'},
      {listed:Infinity},{seconds:-1},{seconds:1.5},{exit:'4'},{exit:NaN}]]
  ]){
    for(const patch of changes){
      const data=sample()
      Object.assign(section?data[section][0]:data,patch)
      invalid(data)
    }
  }
})

test('selected values must be own data fields and copying arrays never invokes observer hooks',()=>{
  let touched=0
  const touch=()=>{touched++;throw Error('private diagnostic')}
  for(const [entry,key] of [[d=>d,'map'],[d=>d.blocks[0],'state'],[d=>d.incidents[0],'ats'],
    [d=>d.runs[0],'day'],[d=>d.runs,0]]){
    const data=sample()
    Object.defineProperty(entry(data),key,{get:touch})
    invalid(data)
  }
  const data=sample()
  Object.defineProperty(data.incidents[0],'title',{get:touch})
  for(const list of [data.blocks,data.incidents,data.runs]){
    for(const key of ['constructor','map',Symbol.iterator])Object.defineProperty(list,key,{get:touch})
  }
  assert.deepEqual(operationsSnapshot(data),operationsSnapshot(sample()))
  invalid(new Proxy(sample(),{getOwnPropertyDescriptor:touch}))
  invalid({...sample(),map:{valueOf:touch}})
  invalid({...sample(),incidents:new Array(1)})
  invalid({...sample(),runs:[Object.create(sample().runs[0])]})
  assert.equal(touched,0)
})

// Keep the real HTTP parser, request listener, headers and response writer.
// Replace only the port binding. Each request owns an in-memory stream pair.
async function report(t,factory,observe){
  const ip='127.0.0.1',port=8722
  const network={dns:ip,ip,allows:async peer=>peer===ip}
  const host=factory({network,port,observe})
  let server
  const binding=t.mock.method(Server.prototype,'listen',function (target,address,ready){
    assert.equal(target,port)
    assert.equal(address,ip)
    server=this
    ready()
    return this
  })
  try{await host.listen()}finally{binding.mock.restore()}
  t.after(()=>host.close())
  assert.equal(host.origin,'http://'+ip+':'+port)
  async function read(path,{method='GET',headers={},peer=ip}={}){
    const [client,socket]=duplexPair()
    try{
      const req=request(host.origin+path,{method,headers:{connection:'close',...headers},createConnection(){
        socket.remoteAddress=peer
        server.emit('connection',socket)
        return client
      }})
      const response=once(req,'response')
      req.end()
      const [res]=await response,parts=[]
      for await(const part of res)parts.push(part)
      return {status:res.statusCode,headers:res.headers,body:Buffer.concat(parts)}
    }finally{
      client.destroy()
      socket.destroy()
    }
  }
  return {network,read}
}

test('flow uses the owner ACL and reports only a validated independent projection',async t=>{
  const at='2026-03-05T05:10:27Z'
  const item={at,channel:'inbox',phase:'mapped',seconds:18,jobs:6}
  const good={version:1,started:at,at,state:'listening',counts:{received:1,pending:0,review:0,map:1,mcp:0,postings:6},recent:[item]}
  let data=good,calls=0
  const {read}=await report(t,options=>operationsHost({...options,flow:()=>{calls++;return data}}),()=>{throw Error('offline')})
  assert.equal((await read('/flow',{method:'POST'})).status,405)
  assert.equal((await read('/flow?x')).status,404)
  assert.equal((await read('/flow',{peer:'10.0.0.4'})).status,403)
  assert.equal((await read('/flow',{headers:{origin:'https://example.net'}})).status,403)
  assert.equal(calls,0)
  assert.equal((await read('/status')).status,503)
  const result=await read('/flow')
  assert.deepEqual(JSON.parse(result.body),good)
  assert.match(result.headers['cache-control'],/no-store/)
  for(const broken of [{ticket:'secret'},{recent:[{...item,url:'secret'}]},{started:'...'},
    {counts:{...good.counts,map:1e10}},{state:'secret'},{recent:[{...item,phase:'secret'}]},
    {recent:[{...item,channel:'secret'}]},{recent:Array(17).fill(item)}]){
    data={...good,...broken}
    const failed=await read('/flow')
    assert.equal(failed.status,503)
    assert.equal(failed.body.length,0)
  }
  data=good
  assert.equal((await read('/flow')).status,200)
})

test('flow v2 keeps local numbers across steps, independent counts and only closed reasons',async t=>{
  const at='2026-03-05T05:10:27Z'
  const item={at,channel:'inbox',phase:'review',seconds:18,jobs:0}
  const reasons=['none','known','unsupported','hold','unavailable','unresolved','paused','receipt','operator','policy','other']
  const recent=reasons.map((reason,i)=>({...item,reason,number:i%2?32:1,phase:i%2?'review':'excluded'}))
  recent.push({...item,phase:'received',number:32,reason:'none',seconds:0},
    {...item,channel:'catalog',phase:'mapped',number:1e9,reason:'none',jobs:4})
  const good={version:2,started:at,at,state:'busy',counts:{received:3,pending:2,review:2,map:1,mcp:0,postings:4},recent}
  const copy=flowSnapshot(good)
  assert.deepEqual(copy,good)
  assert.notEqual(copy.recent[0],recent[0])
  assert.deepEqual(flowSnapshot({...good,recent:[]}).recent,[])
  let data=good
  const {read}=await report(t,options=>operationsHost({...options,flow:()=>data}),sample)
  const result=await read('/flow')
  assert.equal(result.status,200)
  assert.deepEqual(JSON.parse(result.body),good)
  assert.match(result.headers['cache-control'],/private, no-store/)
  const row=recent[0]
  let touched=0
  const touch=()=>{touched++;return 'private'}
  for(const patch of [
    {version:1},{version:3},{version:'2'},{ticket:'private'},{counts:{...good.counts,host:'private'}},
    {recent:Object.assign([...recent],{key:'private'})},{recent:[row,item]},{recent:[{...item,number:32}]},
    {recent:[{...item,reason:'none'}]},{recent:[row,{...row,employer:'private'}]},
    {recent:[Object.defineProperty({...row},'reason',{get:touch})]},
    {recent:[Object.defineProperty({...row},'number',{get:touch})]},
    {recent:[Object.defineProperty({...row},'ticket',{get:touch})]},
    ...[0,-1,1.5,1e9+1,'32',true,null,NaN,Infinity,{valueOf:touch}].map(number=>({recent:[{...row,number}]})),
    ...['','KNOWN','known ','__proto__','private',false,null,['hold'],{toString:touch}]
      .map(reason=>({recent:[{...row,reason}]}))
  ]){
    data={...good,...patch}
    const failed=await read('/flow')
    assert.equal(failed.status,503)
    assert.equal(failed.body.length,0)
  }
  assert.equal(touched,0)
  data={...good,version:1,recent:[item]}
  assert.deepEqual(JSON.parse((await read('/flow')).body),data)
})

test('flow v3 keeps public edition counts, live additions and registry delivery independent',async t=>{
  const at='2025-03-05T05:10:26Z',built='2025-03-05T00:31:20Z'
  const release={built,observed:at,postings:2345011,boards:14321,added:11,sources:3}
  const handoff={cut:'2025-03-04T23:00:00Z',status:'sent',forms:52,discoveries:3,waiting:8}
  const good={version:3,at,started:at,state:'listening',release,handoff,
    counts:{received:2,pending:1,review:0,map:1,mcp:0,postings:6},
    recent:[{at,channel:'inbox',phase:'mapped',jobs:6,seconds:10,number:8,reason:'none'}]}
  let data=good
  const {read}=await report(t,options=>operationsHost({...options,flow:()=>data}),sample)
  const [result,legacy,modern]=await Promise.all([read('/flow',{headers:{'x-studio-flow':'3'}}),read('/flow'),
    read('/flow',{headers:{'x-studio-flow':'4'}})])
  assert.deepEqual(JSON.parse(modern.body),good)
  assert.equal(result.status,200)
  assert.deepEqual(JSON.parse(result.body),good)
  const {release:omitRelease,handoff:omitCut,...older}=good
  assert.deepEqual(JSON.parse(legacy.body),{...older,version:2})
  assert.equal(legacy.headers.vary,'X-Studio-Flow')
  const next=flowSnapshot(good)
  for(const key of ['release','handoff'])assert.notEqual(next[key],good[key])
  for(const item of [{release:null},{handoff:null},{release:null,handoff:null},
    {release:{...release,added:0,sources:0}},
    {handoff:{...handoff,status:'check'}},{handoff:{...handoff,status:'empty',forms:0,discoveries:0}}]){
    assert.deepEqual(flowSnapshot({...good,...item}),{...good,...item})
  }
  let touched=0
  const touch=()=>{touched++;return 'hidden'}
  const future='2025-03-05T05:10:27Z'
  for(const patch of [
    {release:undefined},{version:2},{version:4},{handoff:[]},{handoff:null,token:'hidden'},
    {release:Object.defineProperty({...release},'observed',{get:touch})},
    {handoff:new Proxy(handoff,{ownKeys:touch,get:touch})},
    ...[{built:future},{observed:future},{observed:'2025-02-28T00:00:00Z'},{url:'hidden'},
      {postings:0},{postings:10},{added:-1},{added:1},{sources:0},{boards:0},{boards:2},
      {sources:1.5},{added:1e9+1},{built:'2025-02-29T13:00:00Z'}].map(x=>({release:{...release,...x}})),
    ...[{cut:future},{cut:null},{status:'merged'},{status:'empty'},{forms:-1},{discoveries:'1'},
      {waiting:1e9+1},{link:'hidden'}].map(x=>({handoff:{...handoff,...x}})),
  ]){
    data={...good,...patch}
    const failed=await read('/flow')
    assert.equal(failed.status,503)
    assert.equal(failed.body.length,0)
  }
  assert.equal(touched,0)
})

test('flow v4 projects only the counted recovery subset and rejects inconsistent modes',async t=>{
  const at='2025-03-05T05:10:26Z'
  const recovery={total:10,waiting:4,running:1,mapped:3,held:2,mode:'active'}
  const good={version:4,at,started:at,state:'busy',release:null,handoff:null,recovery,
    counts:{received:12,pending:5,review:2,map:4,mcp:1,postings:60},
    recent:[{at,channel:'inbox',phase:'mapped',jobs:4,seconds:10,number:8,reason:'none'}]}
  const copy=flowSnapshot(good)
  assert.deepEqual(copy,good)
  assert.notEqual(copy.recovery,recovery)
  const done={total:1,waiting:0,running:0,mapped:0,held:1,mode:'done'}
  for(const item of [done,{...recovery,mode:'paused'},{...recovery,mode:'waiting',waiting:5,running:0},
    {...recovery,waiting:0,running:5},{...recovery,total:12,waiting:6}]){
    const data={...good,recovery:item}
    assert.deepEqual(flowSnapshot(data),data)
  }
  const max={...good,counts:{...good.counts,received:1e9},recovery:{...done,total:1e9,held:1e9}}
  assert.deepEqual(flowSnapshot(max),max)
  let touched=0
  const touch=()=>{touched++;return 'private'}
  const invalid=[null,[],undefined,{...recovery,id:'private'},{...recovery,mode:'done'},
    {...recovery,total:11},{...recovery,total:13,waiting:7},{...done,total:0,held:0},
    {...recovery,running:-1,waiting:6},{...recovery,running:0.5,waiting:4.5},
    {...recovery,mode:'constructor'},{...recovery,mode:['active']},{...recovery,mode:'private'},
    ...['active','waiting','paused'].map(mode=>({...done,mode})),
    Object.defineProperty({...recovery},'mode',{get:touch}),
    Object.defineProperty({...recovery},'ticket',{get:touch}),new Proxy(recovery,{ownKeys:touch,get:touch})]
  for(const key of Object.keys(recovery)){
    const partial={...recovery}
    delete partial[key]
    invalid.push(partial,{...recovery,[key]:null})
  }
  for(const item of invalid)assert.throws(()=>flowSnapshot({...good,recovery:item}),/Operations observation unavailable/)
  assert.equal(touched,0)
  const {recovery:ignored,...missing}=good
  assert.throws(()=>flowSnapshot(missing))
  assert.throws(()=>flowSnapshot({...good,version:3}))
  let data=good
  const {read}=await report(t,options=>operationsHost({...options,flow:()=>data}),sample)
  const request=()=>read('/flow',{headers:{'x-studio-flow':'4'}})
  const result=await request()
  assert.equal(result.status,200)
  assert.deepEqual(JSON.parse(result.body),good)
  assert.equal(result.headers.vary,'X-Studio-Flow')
  assert.match(result.headers['cache-control'],/private, no-store/)
  const [old,prior,current]=await Promise.all([read('/flow'),read('/flow',{headers:{'x-studio-flow':'3'}}),request()])
  const {recovery:omitRecovery,...withoutRecovery}=good
  const {release:omitRelease,handoff:omitCut,...withoutSummary}=withoutRecovery
  assert.deepEqual(JSON.parse(old.body),{...withoutSummary,version:2})
  assert.deepEqual(JSON.parse(prior.body),{...withoutRecovery,version:3})
  assert.deepEqual(JSON.parse(current.body),good)
  data={...good,recovery:{...recovery,ticket:'private'}}
  assert.equal((await read('/flow')).status,503)
  const failed=await request()
  assert.equal(failed.status,503)
  assert.equal(failed.body.length,0)
  data={...good,recovery:done}
  assert.deepEqual(JSON.parse((await request()).body),data)
})

test('only the operations assets and the private status projection are available',async t=>{
  let reads=0
  const {network,read}=await report(t,operationsHost,()=>{
    reads++
    const data=sample()
    data.employer='private employer'
    data.incidents[0].title='private title'
    data.blocks[0].owner='private owner'
    return data
  })
  for(const [path,type] of [
    ['/','text/html; charset=utf-8'],['/operations.css','text/css; charset=utf-8'],
    ['/operations.mjs','text/javascript; charset=utf-8'],['/favicon.png','image/png']
  ]){
    const {status,headers,body}=await read(path)
    assert.equal(status,200)
    assert.equal(headers['content-type'],type)
    assert.equal(headers['content-length'],String(body.length))
    assert.match(headers['cache-control'],/private, no-store/)
    assert.match(headers['content-security-policy'],/connect-src 'self'/)
    assert.match(headers['x-robots-tag'],/noindex/)
    assert.ok(body.length>0)
    if(path==='/')assert.match(body.toString(),/src="\/operations\.mjs"/)
  }
  for(const path of ['/growth.mjs','/recovery.css','/api/recovery','/report-host.mjs',
    '/operations-host.mjs','/status?extra=1','/api/run'])assert.equal((await read(path)).status,404)
  assert.equal((await read('/status',{method:'POST'})).status,405)
  assert.equal((await read('/status',{headers:{origin:'https://example.invalid'}})).status,403)
  assert.equal((await read('/status',{peer:'127.0.0.2'})).status,403)
  assert.equal((await read('/status',{headers:{host:'example.invalid'}})).status,403)
  assert.equal(reads,0)
  const res=await read('/status')
  assert.equal(res.status,200)
  assert.equal(res.headers['content-type'],'application/json; charset=utf-8')
  assert.match(res.headers['cache-control'],/private, no-store/)
  assert.deepEqual(JSON.parse(res.body),operationsSnapshot(sample()))
  assert.doesNotMatch(res.body.toString(),/private/)
  network.allows=async()=>false
  assert.equal((await read('/status')).status,403)
  assert.equal((await read('/')).status,403)
  assert.equal(reads,1)
})

test('invalid projections and observation failures return an empty 503 and never poison the next read',async t=>{
  let reads=0
  const {read}=await report(t,operationsHost,async()=>{
    const data=sample()
    if(++reads===1)throw Error('private observer message')
    if(reads===2)data.incidents[0].reason='private cause'
    if(reads===3)data.blocks[0].held=25
    if(reads===4)data.runs[0].day='private date'
    return data
  })
  for(let i=0;i<4;i++){
    const res=await read('/status')
    assert.equal(res.status,503)
    assert.equal(res.body.length,0)
    assert.match(res.headers['cache-control'],/no-store/)
  }
  const next=await read('/status')
  assert.equal(next.status,200)
  assert.deepEqual(JSON.parse(next.body),operationsSnapshot(sample()))
  assert.equal(reads,5)
})

test('optional readings use the same private route and cannot leak a partial or earlier measurement',async t=>{
  const data={...sample(),freshness:{...freshness(),note:'private diagnostic'}}
  const {read}=await report(t,operationsHost,()=>data)
  assert.equal((await read('/status',{peer:'127.0.0.2'})).status,403)
  const good=await read('/status')
  assert.equal(good.status,200)
  assert.match(good.headers['cache-control'],/private, no-store/)
  assert.deepEqual(JSON.parse(good.body),{...operationsSnapshot(sample()),freshness:freshness()})
  data.freshness.sevenDays='private diagnostic'
  const bad=await read('/status')
  assert.equal(bad.status,503)
  assert.equal(bad.body.length,0)
  assert.match(bad.headers['cache-control'],/no-store/)
  delete data.freshness
  assert.deepEqual(JSON.parse((await read('/status')).body),operationsSnapshot(sample()))
})

test('private status serves exact trial evidence or an empty error, with no public or execution route',async t=>{
  const data={...sample(),trial:trial()}
  const {read}=await report(t,operationsHost,()=>data)
  assert.equal((await read('/status',{peer:'127.0.0.2'})).status,403)
  assert.equal((await read('/status',{method:'POST'})).status,405)
  assert.equal((await read('/trial')).status,404)
  const result=await read('/status')
  assert.equal(result.status,200)
  assert.match(result.headers['cache-control'],/private, no-store/)
  assert.deepEqual(JSON.parse(result.body),{...operationsSnapshot(sample()),trial:trial()})
  const extra=trial()
  extra.steps[3].args=['private diagnostic']
  for(const entry of [extra,trial('verified-locally'),trial('held')]){
    data.trial=entry
    const invalid=await read('/status')
    assert.equal(invalid.status,503)
    assert.equal(invalid.body.length,0)
    assert.match(invalid.headers['cache-control'],/no-store/)
  }
  delete data.trial
  assert.deepEqual(JSON.parse((await read('/status')).body),operationsSnapshot(sample()))
})

test('only private status projects the current closing and never serves a stale or partial one',async t=>{
  const data={...sample(),closing:structuredClone(closing),turn,trial:trial()}
  const {read}=await report(t,operationsHost,()=>data)
  assert.equal((await read('/closing')).status,404)
  assert.equal((await read('/status',{peer:'127.0.0.2'})).status,403)
  const result=await read('/status')
  assert.equal(result.status,200)
  assert.match(result.headers['cache-control'],/private, no-store/)
  assert.deepEqual(JSON.parse(result.body).closing,closing)
  data.closing.risk[0].url='private'
  const bad=await read('/status')
  assert.equal(bad.status,503)
  assert.equal(bad.body.length,0)
  delete data.closing
  assert.deepEqual(JSON.parse((await read('/status')).body),operationsSnapshot(data))
})

test('availability is private to status and never returns a partial or cached Studio check',async t=>{
  const data={...sample(),closing:inventoryClosing,availability,private:'private diagnostic'}
  const {read}=await report(t,operationsHost,()=>data)
  assert.equal((await read('/availability')).status,404)
  assert.equal((await read('/status',{peer:'127.0.0.2'})).status,403)
  const good=await read('/status')
  assert.equal(good.status,200)
  assert.match(good.headers['cache-control'],/private, no-store/)
  assert.deepEqual(JSON.parse(good.body).availability,availability)
  assert.doesNotMatch(good.body.toString(),/private diagnostic/)
  for(const key of ['url','company','path','message','id','html']){
    data.availability={...availability,[key]:'<b>private</b>'}
    const bad=await read('/status')
    assert.equal(bad.status,503)
    assert.equal(bad.body.length,0)
  }
  delete data.availability
  assert.deepEqual(JSON.parse((await read('/status')).body),operationsSnapshot(data))
})

test('migration is private to status and a bad or missing sample cannot reuse old evidence',async t=>{
  const data={...sample(),closing,migration:{...migration}}
  const {read}=await report(t,operationsHost,()=>data)
  assert.equal((await read('/migration')).status,404)
  assert.equal((await read('/status',{peer:'127.0.0.2'})).status,403)
  const result=await read('/status')
  assert.equal(result.status,200)
  assert.match(result.headers['cache-control'],/private, no-store/)
  assert.deepEqual(JSON.parse(result.body).migration,migration)
  data.migration.url='private'
  const bad=await read('/status')
  assert.equal(bad.status,503)
  assert.equal(bad.body.length,0)
  delete data.migration
  assert.deepEqual(JSON.parse((await read('/status')).body),operationsSnapshot(data))
})

test('concurrent operations views share a read but never share the growth response at the same path',async t=>{
  const gate=Promise.withResolvers(),both=Promise.withResolvers()
  let probes=0,reads=0
  const operations=await report(t,operationsHost,async()=>{
    reads++
    await gate.promise
    return sample()
  })
  const catalog=await report(t,growthHost,()=>growth('workday'))
  operations.network.allows=async peer=>{
    if(++probes===2)both.resolve()
    return peer==='127.0.0.1'
  }
  const pair=Promise.all([operations.read('/status'),operations.read('/status')])
  try{
    await both.promise
    assert.deepEqual(JSON.parse((await catalog.read('/status')).body),growth('workday'))
  }finally{
    gate.resolve()
  }
  for(const res of await pair)assert.deepEqual(JSON.parse(res.body),operationsSnapshot(sample()))
  assert.equal(reads,1)
  assert.equal(probes,2)
  assert.equal((await operations.read('/status')).status,200)
  assert.equal(reads,2)
  assert.equal(probes,3)
})

test('the existing operations page consumes the projection and retains the old pass through a 503',async t=>{
  const {JSDOM}=await import('jsdom')
  const {watchOperations}=await import('../intake/dashboard/operations.mjs')
  const data=sample()
  const {read}=await report(t,operationsHost,()=>data)
  const {window:w}=new JSDOM((await read('/')).body.toString(),{pretendToBeVisual:true})
  t.after(()=>w.close())
  const $=selector=>w.document.querySelector(selector)
  let pending
  watchOperations(w.document,(path,options)=>{
    assert.equal(path,'/status')
    assert.equal(options.method,'GET')
    assert.equal(options.cache,'no-store')
    pending=read(path,options).then(({body,status})=>new Response(body,{status}))
    return pending
  })
  async function settled(){
    await pending
    await new Promise(resolve=>setImmediate(resolve))
  }
  await settled()
  assert.equal($('#status').dataset.state,'ready')
  assert.equal($('#pending').textContent,'1 pendiente')
  assert.equal($('#incident-list .owner').textContent,'map-altas')
  assert.equal($('#incident-list .phase').textContent,'Lectura')
  assert.equal($('#incident-list .system').textContent,'SAP SuccessFactors')
  assert.equal($('#incident-list h3').textContent,'Lectura parcial')
  assert.equal($('#runs td:last-child').lastChild.textContent,'Confirmada')
  const original=$('#snapshot').textContent
  data.generatedAt='2026-03-05T05:11:00Z'
  data.incidents[0].reason='private diagnostic'
  $('#refresh').click()
  await settled()
  assert.equal($('#status').dataset.state,'stale')
  assert.equal($('#snapshot').textContent,original)
  assert.doesNotMatch(w.document.body.textContent,/private diagnostic/)
  assert.equal($('#freshness').hidden,true)
  data.freshness=freshness()
  data.trial=trial()
  data.turn={...turn,phase:'held',selected:0,due:0}
  Object.assign(data.incidents[0],{reason:'partial',state:'confirmed'})
  Object.assign(data.blocks[0],{held:0,state:'ok'})
  $('#refresh').click()
  await settled()
  assert.equal($('#status').dataset.state,'ready')
  assert.equal($('#pending').textContent,'0 pendientes')
  assert.equal($('#incident-list .action').hidden,true)
  assert.equal($('#generated-at').dateTime,'2026-03-05T05:11:00.000Z')
  assert.equal($('#freshness').hidden,false)
  assert.equal($('#freshness-at').dateTime,'2026-03-04T22:30:01.000Z')
  assert.equal($('#reading-age dd').textContent,'8.500')
  assert.equal($('#trial-at').dateTime,'2026-03-05T05:30:00.000Z')
  assert.equal($('#trial-running').textContent,'En curso · Map y MCP')
  assert.equal($('#map').textContent,'9.200')
  assert.equal($('#mcp').textContent,'9.000')
  assert.equal($('#trial dd').textContent,'9.100')
  assert.match($('#turn').textContent,/4\s+empresas admitidas.*0 en el lote.*0\s+previstas/s)
  data.turn.phase='planned'
  $('#refresh').click()
  await settled()
  const failure=await pending
  assert.equal(failure.status,503)
  assert.equal(await failure.text(),'')
  assert.equal($('#status').dataset.state,'stale')
  assert.match($('#turn').textContent,/Por revisar/)
  delete data.turn
  data.freshness.fourteenDays=data.freshness.sevenDays+1
  $('#refresh').click()
  await settled()
  assert.equal((await pending).status,503)
  assert.equal($('#status').dataset.state,'stale')
  assert.equal($('#reading-age dd').textContent,'8.500')
})

test('growth and recovery retain their own routes, assets and separate projections',async t=>{
  const recovery={
    observed:'2026-02-28T07:14:08.001Z',
    reading:{boards:12,rechecked:9,withResults:7,back:13,newInBothCuts:8,retained:62},
    intake:{examined:350,accepted:346,rejected:4},batch:{total:9,pendingPR:4,inbox:4,public:1},
    official:{day:'2026-02-28',active:20000},released:false
  }
  for(const [factory,name,api,other,data] of [
    [growthHost,'growth','/status','/api/recovery',growth('workday')],
    [recoveryHost,'recovery','/api/recovery','/status',recovery]
  ]){
    const {read}=await report(t,factory,()=>data)
    assert.ok((await read('/')).body.toString().includes('src="/'+name+'.mjs"'))
    assert.equal((await read('/'+name+'.css')).status,200)
    assert.equal((await read('/'+name+'.mjs')).status,200)
    for(const path of [other,'/operations.mjs','/operations.css'])assert.equal((await read(path)).status,404)
    const res=await read(api)
    assert.equal(res.status,200)
    assert.deepEqual(JSON.parse(res.body),data)
  }
})

test('only verified private editions can include a bounded admission breakdown',()=>{
  const ready=trial('verified-locally',Array(5).fill('checked'))
  const facts={registered:{boards:4,jobs:27},candidate:{boards:8,jobs:68}}
  const sampleWith=(contributions,t=ready)=>({...sample(),trial:t,contributions})
  const copy=operationsSnapshot(sampleWith(facts)).contributions
  assert.deepEqual(copy,facts)
  assert.notEqual(copy.candidate,facts.candidate)
  invalid({...sample(),contributions:facts})
  invalid(sampleWith(facts,trial()))
  invalid(sampleWith(facts,{...ready,listed:94}))
  invalid(sampleWith(facts,{...ready,sources:11}))
  invalid(sampleWith({...facts,entries:[]}))
  let touched=false
  invalid(sampleWith({registered:facts.registered,get candidate(){touched=true}}))
  assert.equal(touched,false)
  for(const bad of [{boards:1,jobs:0},{boards:0,jobs:1},{boards:2,jobs:1},
    {boards:27,jobs:90},{boards:1,jobs:NaN},{boards:1,jobs:5,url:'private'},null]){
    invalid(sampleWith({...facts,candidate:bad}))
  }
  const empty={boards:0,jobs:0}
  invalid(sampleWith({candidate:empty,registered:empty}))
  assert.deepEqual(operationsSnapshot(sampleWith({...facts,registered:empty})).contributions.registered,empty)
})
