import assert from 'node:assert/strict'
import test from 'node:test'
import {adpDiagnostic,readFault} from '../intake/adp-diagnostics.mjs'

const response={status:200}
const more=Array(201).fill(null)
const triple={read:[7,'parse'],walk:'invalid_page',trim:[6,'capture_full'],rejected:[5,'duplicate_member']}

test('the same five-page prefix can hide a missing dispatch, an unusable answer or a writer rejection',()=>{
  const prefix={pages:5,raw_rows:1000,walk_end:'invalid_page',capped:true,proven_complete:false,total_changed:false}
  const index=prefix.pages
  const fixtures=[
    [{read:[index,readFault(false,null)],sentMoved:null},'read','preflight'],
    [{read:[index,readFault(true,null)],sentMoved:0},'read','no_response'],
    [{read:[index,readFault(true,null)],sentMoved:1},'read','no_response'],
    [{read:[index,readFault(true,{status:500})]},'read','non_200'],
    [{read:[index,readFault(true,response,'{',null,null)]},'read','parse'],
    [{walk:'end_of_list',rejected:[index,'duplicate_member']},'write','duplicate_member'],
    [{walk:'end_of_list',rejected:[index,'shape']},'write','shape']
  ]
  const results=fixtures.map(([slot,stage,reason])=>{
    const report=adpDiagnostic({walk:'invalid_page',...slot})
    assert.deepEqual([report.stage,report.reason,report.page,report.malformed],[stage,reason,6,false])
    assert.equal(report.sentMoved,slot.sentMoved??null)
    return JSON.stringify(report)
  })
  assert.equal(new Set(results).size,fixtures.length)
})

test('the eighth page failed, capture dropped the seventh and the writer rejected the sixth',()=>{
  const evidence={read:{page:8,reason:'parse'},walk:'invalid_page',sentMoved:null,
    trim:{page:7,reason:'capture_full'},rejected:{page:6,reason:'duplicate_member'},malformed:false}
  assert.deepEqual(adpDiagnostic(triple),{...evidence,stage:'write',reason:'duplicate_member',page:6,stopped:null})
  assert.deepEqual(adpDiagnostic({...triple,stopped:true}),{
    ...evidence,stage:'protection',reason:'stopped',page:null,stopped:true
  })
})

test('readFault preserves the order of the reader checks and never reparses the payload',()=>{
  const flags={status:200,cut:true,bodyError:true}
  const parsed={jobRequisitions:more}
  const inputs=[
    ['preflight',false,{...flags,status:500}],
    ['no_response',true,null],
    ['non_200',true,{...flags,status:500}],
    ['cut',true,flags],
    ['body_error',true,{status:200,bodyError:true}],
    ['no_text',true,response,null],
    ['parse',true,response,'{',null,null],
    ['parse',true,response,'\u00a0null',null,null],
    ['shape',true,response,' \r\nnull\t',null,null],
    ['shape',true,response,'[]',[],null],
    ['shape',true,response,'{}',{jobRequisitions:{}},null],
    ['count',true,response,'{}',{...parsed,count:-1},null],
    ['count',true,response,'{}',{...parsed,count:Symbol('inexact')},null],
    ['over_200',true,{status:200,cut:1,bodyError:'true'},'{}',{...parsed,count:2**53},more]
  ]
  for(const [code,...args] of inputs){
    assert.equal(readFault(...args),code)
    const result=adpDiagnostic({read:[9,code]})
    assert.deepEqual(result.read,{page:10,reason:code})
    assert.equal(result.malformed,false)
  }
})

test('the writer can reject an unsafe integer after the reader accepted a page',()=>{
  const count=2**53
  assert.ok(Number.isInteger(count)&&!Number.isSafeInteger(count))
  const report=adpDiagnostic({walk:'end_of_list',rejected:[0,'shape']})
  assert.deepEqual([report.stage,report.reason,report.page,report.walk],['write','shape',1,'end_of_list'])
  for(const code of ['malformed_encoding','malformed_json','duplicate_member','shape']){
    const result=adpDiagnostic({rejected:[9,code]})
    assert.deepEqual(result.rejected,{page:10,reason:code})
    assert.equal(result.malformed,false)
  }
})

test('a saved stop or pause remains primary even when the writer changes the final walk end',()=>{
  for(const walk of ['paused','refused']){
    const result=adpDiagnostic({walk,trim:[6,'capture_full'],rejected:[5,'malformed_encoding']})
    assert.deepEqual([result.stage,result.reason,result.page],['protection',walk,null])
    assert.deepEqual(result.trim,{page:7,reason:'capture_full'})
    assert.deepEqual(result.rejected,{page:6,reason:'malformed_encoding'})
    assert.equal(result.walk,walk)
    assert.equal(result.stopped,null)
  }
  const stopped=adpDiagnostic({stopped:true,walk:'paused',read:[4,'no_response'],sentMoved:0})
  assert.deepEqual([stopped.stage,stopped.reason,stopped.walk,stopped.sentMoved],['protection','stopped','paused',0])
  assert.deepEqual(stopped.read,{page:5,reason:'no_response'})
})

test('a capture cut precedes the reader failure and plain walk ends carry no inferred page',()=>{
  const result=adpDiagnostic({read:[9,'no_response'],trim:[8,'capture_full'],sentMoved:1,stopped:false})
  assert.deepEqual(result,{stage:'capture',reason:'capture_full',page:9,stopped:false,walk:null,
    read:{page:10,reason:'no_response'},trim:{page:9,reason:'capture_full'},rejected:null,sentMoved:1,malformed:false})
  for(const walk of ['invalid_page','end_of_list','no_progress','at_page_cap']){
    const plain=adpDiagnostic({walk})
    assert.deepEqual([plain.stage,plain.reason,plain.page,plain.read],['walk',walk,null,null])
  }
})

test('no observations yield null and an isolated counter never asserts delivery',()=>{
  for(const slot of [undefined,null,{},Object.create(null),{stopped:false},{sentMoved:null}]){
    assert.equal(adpDiagnostic(slot),null)
  }
  for(const sentMoved of [0,1]){
    const result=adpDiagnostic({sentMoved})
    assert.deepEqual(result,{stage:null,reason:null,page:null,read:null,trim:null,rejected:null,
      sentMoved,walk:null,stopped:null,malformed:false})
  }
  assert.equal(adpDiagnostic({stopped:true}).reason,'stopped')
})

test('only exact stage codes and dense pairs with bounded zero-based indexes are accepted',()=>{
  const invalid=[
    false,1,[],Object.create({walk:'paused'}),{read:null},{read:'cut'},{read:[0]},
    {read:[0,'cut',1]},{read:[,'cut']},{read:Object.assign([1,'cut'],{extra:0})},
    {read:{0:1,1:'cut',length:2}},{read:[0,'duplicate_member']},{read:[1,'invalid_page']},
    {trim:[2,'no_response']},{rejected:[1,'duplicate_id']},{rejected:[1,'over_200']},
    {walk:'capture_full'},{walk:'first_page_only'},{walk:null},{stopped:1},{stopped:undefined},
    {sentMoved:false},{sentMoved:'0'},{sentMoved:2},{sentMoved:undefined}
  ]
  for(const index of [-1,10,1.5,NaN,Infinity,'5',null,2n,{},Number.MAX_SAFE_INTEGER]){
    invalid.push({read:[index,'count']},{rejected:[index,'shape']},{trim:[index,'capture_full']})
  }
  for(const slot of invalid){
    const result=adpDiagnostic(slot)
    assert.deepEqual(result,{malformed:true,stage:null,reason:'malformed',page:null,read:null,
      walk:null,sentMoved:null,trim:null,rejected:null,stopped:null})
  }
})

test('inconsistent page order is flagged without erasing independently valid signals or protection',()=>{
  for(const signals of [
    {rejected:[6,'shape'],trim:[6,'capture_full']},
    {read:[4,'parse'],trim:[5,'capture_full']},
    {rejected:[5,'duplicate_member'],read:[4,'parse']}
  ]){
    const report=adpDiagnostic(signals)
    assert.equal(report.reason,'malformed')
    const blocked=adpDiagnostic({...signals,stopped:true})
    assert.equal(blocked.malformed,true)
    assert.deepEqual([blocked.stage,blocked.reason,blocked.page],['protection','stopped',null])
    for(const [key,[index,reason]] of Object.entries(signals)){
      assert.deepEqual(blocked[key],{page:index+1,reason})
    }
  }
  const mixed=adpDiagnostic({walk:'refused',read:[4,'other'],sentMoved:1})
  assert.deepEqual([mixed.malformed,mixed.stage,mixed.reason,mixed.read,mixed.sentMoved],
    [true,'protection','refused',null,1])
})

test('readFault cannot call accessors, inspect the body or enumerate the response',()=>{
  let calls=0
  const trap=()=>{calls++;assert.fail('unexpected inspection')}
  const reply=Object.defineProperties({status:200},{
    cut:{get:trap},bodyError:{get:trap},body:{get:trap},headers:{get:trap},text:{get:trap}
  })
  const data=Object.defineProperties({jobRequisitions:more},{count:{get:trap}})
  assert.equal(readFault(true,reply,'{}',data,more),'over_200')
  assert.equal(readFault(true,reply,'{}',data,null),'count')
  assert.equal(readFault(true,reply,'{}',{get jobRequisitions(){return trap()}},null),'shape')
  assert.equal(readFault(true,{get status(){return trap()}}),'non_200')
  const proxy=new Proxy(reply,{get:trap,getOwnPropertyDescriptor:trap,ownKeys:trap})
  assert.equal(readFault(true,proxy),'non_200')
  assert.equal(readFault(true,reply,'{}',proxy,null),'shape')
  const revoked=Proxy.revocable([],{})
  revoked.revoke()
  assert.equal(readFault(true,reply,'{}',{jobRequisitions:revoked.proxy},null),'shape')
  assert.equal(calls,0)
})

test('slot accessors, proxy traps and untrusted values never execute or escape',()=>{
  let calls=0
  const marker='private-marker'
  const trap=()=>{calls++;assert.fail('untrusted code ran')}
  const traps={get:trap,getPrototypeOf:trap,getOwnPropertyDescriptor:trap,ownKeys:trap}
  const proxy=new Proxy([0,'count'],traps)
  const revoked=Proxy.revocable({},{})
  revoked.revoke()
  const nested={toString:trap,valueOf:trap,toJSON:trap}
  const bad=[
    new Proxy({},traps),proxy,revoked.proxy,{read:proxy},{trim:revoked.proxy},{rejected:[0,nested]},
    {read:Object.defineProperty([2,'parse'],'1',{get:trap})},
    {walk:marker},{[Symbol(marker)]:marker},{attempt:marker},{url:marker},{sentMoved:nested},
    {read:[marker,'shape']},{rejected:[5,marker]},Object.defineProperty({},'hidden',{get:trap})
  ]
  for(const key of ['read','trim','rejected','sentMoved','stopped','walk']){
    bad.push(Object.defineProperty({},key,{get:trap}))
  }
  for(const slot of bad){
    const result=adpDiagnostic(slot)
    assert.equal(result?.malformed,true)
    assert.ok(!JSON.stringify(result).includes(marker))
  }
  const mixed=adpDiagnostic({...triple,stopped:true,attempt:marker,body:nested})
  assert.deepEqual(mixed,{...adpDiagnostic({...triple,stopped:true}),malformed:true})
  assert.equal(calls,0)
})

test('one projection cannot mutate its slot or retain any nested input object',()=>{
  const frozen=Object.freeze(Object.assign(Object.create(null),{read:Object.freeze([0,'preflight']),sentMoved:null}))
  const result=adpDiagnostic(frozen)
  assert.deepEqual(result.read,{page:1,reason:'preflight'})
  result.read.page=9
  assert.equal(adpDiagnostic(frozen).read.page,1)
  const slot=structuredClone(triple)
  const before=adpDiagnostic(slot)
  slot.trim[0]=1
  slot.rejected[1]='untrusted'
  slot.read[1]='untrusted'
  assert.deepEqual(before,adpDiagnostic(triple))
})
