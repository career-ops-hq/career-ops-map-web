import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import test from 'node:test'
import {checkJoinedCut} from '../intake/join-gate.mjs'

const sha=text=>createHash('sha256').update(text).digest('hex')
const sealOf=({order,plan})=>sha(JSON.stringify({order,plan}))

// Synthetic join-summary.json, with the two generations reported first.
function fixture(){
  const order='avature clearcompany taleez homerun successfactors adp pageup oracle phenom paylocity'.split(' ')
  const plan={
    round:sha('round'),previous:sha('previous'),registry:'a'.repeat(40),
    stop:sha('stops'),reader:'b'.repeat(40),age:168,maxSources:21,maxNew:7
  }
  const header={digest:sha('index'),sources:21,cards:44,listed:29,built:'2026-12-20T08:30:00Z'}
  const systems={}
  for(const name of ['adp','oracle']){
    systems[name]={
      outcome:'joined',sources:1,cards:3,no_complete_reading:0,excluded:{},
      left_out_not_listed:0,left_out_closed_before_entry:1
    }
  }
  for(const name of order){
    if(Object.hasOwn(systems,name))continue
    systems[name]={
      outcome:'joined',sources:2,cards:4,no_complete_reading:1,excluded:{too_old:1,stopped:1},
      journal_bytes:4096,journal_sources:4,cards_on_disk:8,
      old_line:0,bad_line:0,bad_file_name:0,no_journal_line:0,
      captured_bytes:3200,largest_card_file:2000,left_out_not_listed:1,left_out_closed_before_entry:1
    }
  }
  const summary={
    max_reading_age_hours:168,stop_list_sha256:plan.stop,
    round:{sources:3,cards:6,stopped_after_round:24},systems,
    joined:{sources:21,cards:44,new_cards:7,left_out_not_listed:8,left_out_closed_before_entry:10},
    largest_reading_gap_seconds:3600
  }
  return {order,summary,plan,header,seal:sealOf({order,plan})}
}

function ready(input){
  const result=checkJoinedCut(input)
  const {order,plan,header,summary}=input
  const material={order,plan,header,summary}
  // A sorted JSON replacer list orders all object members but never arrays.
  const keys=new Set()
  JSON.stringify(material,(key,value)=>{keys.add(key);return value})
  const fingerprint=sha(JSON.stringify(material,[...keys].sort()))
  assert.deepEqual(result,{ready:true,reason:'ok',fingerprint})
  return fingerprint
}

function held(input,reason){
  const result=checkJoinedCut(input)
  assert.deepEqual(result,{ready:false,reason:reason??result.reason,fingerprint:null})
  assert.match(result.reason,/^[a-z_]{1,16}$/)
  assert.notEqual(result.reason,'ok')
}

function rejectChanges(...edits){
  for(const edit of edits){
    const input=fixture()
    edit(input)
    held(input)
  }
}

function reverseObjects(value){
  if(Array.isArray(value)||!value||typeof value!=='object')return value
  return Object.fromEntries(Object.entries(value).reverse().map(([k,v])=>[k,reverseObjects(v)]))
}

function freeze(value){
  if(value&&typeof value==='object'){
    Object.values(value).forEach(freeze)
    Object.freeze(value)
  }
  return value
}

test('two passes agree across JSON member order, including plan, systems and exclusions',()=>{
  const input=freeze(fixture())
  assert.notDeepEqual(input.order,Object.keys(input.summary.systems))
  const first=ready(input)
  const copy=reverseObjects(JSON.parse(JSON.stringify(input)))
  assert.equal(ready(copy),first)
  assert.equal(ready(input),first)
  copy.seal=sealOf(copy) // the caller sealed the plan in reversed member order
  held(copy,'seal')
})

test('each invocation swap needs its own seal and produces a distinct identity',()=>{
  const first=ready(fixture())
  const fingerprints=new Set([first])
  for(let i=0;i<10;i++){
    for(let j=i+1;j<10;j++){
      const cut=fixture()
      const {order}=cut
      ;[order[i],order[j]]=[order[j],order[i]]
      held(cut,'seal')
      cut.seal=sealOf(cut)
      fingerprints.add(ready(cut))
    }
  }
  assert.equal(fingerprints.size,46)
})

test('a seal cannot authorize missing, duplicate, foreign or extra systems',()=>{
  for(const change of [
    x=>x.order.pop(),x=>x.order.push('extra'),x=>x.order[1]=x.order[0],
    x=>{x.order[0]='other';x.summary.systems.other=x.summary.systems.avature;delete x.summary.systems.avature},
    x=>delete x.summary.systems.oracle,x=>x.summary.systems.extra=x.summary.systems.adp
  ]){
    const cut=fixture()
    change(cut)
    cut.seal=sealOf(cut)
    held(cut)
  }
})

test('bind every plan field before the join, even when both values are valid',()=>{
  const first=ready(fixture())
  for(const [key,value] of Object.entries({
    round:sha('r2'),previous:sha('p2'),registry:'c'.repeat(40),stop:sha('s2'),
    reader:'d'.repeat(40),age:336,maxSources:22,maxNew:8
  })){
    const cut=fixture()
    cut.plan[key]=value
    cut.summary.max_reading_age_hours=cut.plan.age
    cut.summary.stop_list_sha256=cut.plan.stop
    held(cut,'seal')
    cut.seal=sealOf(cut)
    assert.notEqual(ready(cut),first)
  }
})

test('a changed stop file or an invalid pin cannot be repaired by resealing',()=>{
  for(const key of ['round','previous','registry','stop','reader','digest','seal']){
    const size=['registry','reader'].includes(key)?40:64
    for(const bad of ['','f'.repeat(size-1),'0'.repeat(size+1),'F'.repeat(size),'g'.repeat(size),null,1]){
      const cut=fixture()
      if(key==='seal')cut.seal=bad
      else if(key==='digest')cut.header.digest=bad
      else{
        cut.plan[key]=bad
        cut.summary.stop_list_sha256=cut.plan.stop
        cut.seal=sealOf(cut)
      }
      held(cut)
    }
  }
  const cut=fixture()
  cut.summary.stop_list_sha256=sha('different')
  held(cut,'stop')
})

test('the review identity includes the entire verified header and raw summary',()=>{
  const first=ready(fixture())
  for(const change of [
    x=>x.header.digest=sha('index2'),x=>x.header.built='2026-12-20T08:30:01Z',x=>x.header.listed++,
    x=>x.summary.round.stopped_after_round++,x=>x.summary.largest_reading_gap_seconds++,
    x=>x.summary.joined.new_cards--,x=>x.summary.systems.adp.no_complete_reading++,
    x=>x.summary.systems.pageup.excluded={in_round:1,too_old:1},
    x=>x.summary.systems.taleez.journal_bytes++,x=>x.summary.systems.homerun.captured_bytes++
  ]){
    const cut=fixture()
    change(cut)
    assert.notEqual(ready(cut),first)
  }
})

test('exit 0 with a recovery, partial join or incident stays under review',()=>{
  for(const name of fixture().order){
    for(const outcome of ['recovered','busy','invalid','unreadable','off','','joined ']){
      const cut=fixture()
      cut.summary.systems[name].outcome=outcome
      held(cut,'report')
    }
  }
  const cut=fixture()
  cut.summary.incident='previous_unusable'
  held(cut,'incident')
  delete cut.summary.incident
  cut.summary.previous='unusable'
  held(cut,'incident')
  rejectChanges(
    x=>x.summary.systems.oracle={outcome:'recovered',reason:{kind:'busy'},recovered:1,
      not_recovered:{},left_out_not_listed:0,left_out_closed_before_entry:1},
    x=>x.summary.incident=false,x=>x.summary.mode='round_only',x=>x.summary.outcome='joined',
    x=>x.summary.systems.phenom.excluded={hash_mismatch:1,stopped:1},
    x=>x.summary.systems.adp.excluded={bad_card:1},x=>x.summary.systems.oracle.excluded={unknown:1}
  )
})

test('a different summary schema needs review before checking the stop digest',()=>{
  const cut=fixture()
  cut.summary.stop=cut.plan.stop
  delete cut.summary.stop_list_sha256
  held(cut,'summary')
})

test('the default age is 72 hours and the reported gap uses the later build time',()=>{
  const cut=fixture()
  cut.plan.age=72
  cut.seal=sealOf(cut)
  held(cut,'age')
  cut.summary.max_reading_age_hours=72
  cut.summary.largest_reading_gap_seconds=72*3600+2
  const explicit=ready(cut)
  delete cut.summary.max_reading_age_hours
  assert.notEqual(ready(cut),explicit)
  cut.plan.age=73
  cut.seal=sealOf(cut)
  held(cut,'age')
  for(const age of [71,337,72.5,'72',null]){
    cut.plan.age=cut.summary.max_reading_age_hours=age
    cut.seal=sealOf(cut)
    held(cut,'plan')
  }
})

test('built must be an actual UTC calendar second with a possible reading gap',()=>{
  const cut=fixture()
  cut.header.built='2024-02-29T23:59:59Z'
  ready(cut)
  for(const built of ['2025-02-29T00:00:00Z','2026-02-30T00:00:00Z','0000-01-01T00:00:00Z',
    '2026-01-01T24:00:00Z','2026-12-20T08:30:60Z','2026-12-20T08:30:00+00:00',
    '2026-12-20T08:30:00.000Z','2026-12-20','',0,null]){
    cut.header.built=built
    held(cut,'header')
  }
  cut.header.built='0001-01-01T00:00:00Z'
  held(cut,'gap')
  cut.summary.largest_reading_gap_seconds=0
  ready(cut)
})

test('the round is already net of stops, including when every round source was stopped',()=>{
  const cut=fixture()
  const {round,joined}=cut.summary
  round.sources=round.cards=0
  cut.header.sources=joined.sources=18
  cut.header.cards=joined.cards=38
  ready(cut)
  round.cards=1
  held(cut,'round')
  rejectChanges(
    x=>x.summary.round.stopped_after_round=Number.MAX_SAFE_INTEGER,
    x=>x.summary.round.sources++,x=>x.summary.round.cards++,
    x=>x.header.sources--,x=>x.header.cards--,
    x=>x.summary.joined.sources--,x=>x.summary.joined.cards--,
    x=>x.summary.systems.oracle.sources++,x=>x.summary.systems.adp.cards++,
    x=>x.summary.joined.left_out_not_listed++,x=>x.summary.systems.adp.left_out_closed_before_entry++
  )
})

test('a confirmed empty board is possible, but an empty distribution is not deliverable',()=>{
  const cut=fixture()
  cut.summary.systems.oracle.cards=0
  cut.header.cards=cut.summary.joined.cards=41
  ready(cut)
  cut.summary.systems.oracle.no_complete_reading=1
  held(cut)
  const unlisted=fixture()
  unlisted.summary.joined.new_cards=0
  unlisted.header.listed=0
  held(unlisted,'header')
  rejectChanges(
    x=>x.header.listed=x.header.cards+1,
    x=>x.summary.systems.oracle.sources=0,
    x=>x.summary.systems.adp.no_complete_reading=2
  )
})

test('a system may exclude every source, but needs evidence of at least one decision',()=>{
  const cut=fixture()
  const {joined,systems}=cut.summary
  Object.assign(systems.oracle,{sources:0,cards:0,left_out_closed_before_entry:0,excluded:{owner_request:1}})
  cut.header.sources=joined.sources=20
  cut.header.cards=joined.cards=41
  joined.left_out_closed_before_entry=9
  ready(cut)
  systems.oracle.excluded={}
  held(cut,'report')
  for(const report of Object.values(systems)){
    Object.assign(report,{sources:0,cards:0,no_complete_reading:0,excluded:{stopped:1},
      left_out_not_listed:0,left_out_closed_before_entry:0})
    if('journal_sources' in report)Object.assign(report,{journal_sources:1,captured_bytes:0,largest_card_file:0})
  }
  Object.assign(cut.header,{sources:3,cards:6,listed:4})
  Object.assign(joined,{sources:3,cards:6,new_cards:0,left_out_not_listed:0,left_out_closed_before_entry:0})
  cut.summary.largest_reading_gap_seconds=0
  held(cut,'empty')
})

test('apply source and new-card caps after admission, independent of skipped cards',()=>{
  const cut=fixture()
  const {joined,systems}=cut.summary
  systems.adp.excluded={over_sources:1}
  systems.adp.left_out_not_listed=100
  joined.left_out_not_listed+=100
  ready(cut)
  cut.plan.maxSources++
  cut.seal=sealOf(cut)
  held(cut,'report')
  systems.adp.excluded={over_new_cards:1}
  joined.new_cards=0
  ready(cut)
  for(const [key,value] of [['maxSources',20],['maxNew',6],['maxSources',0],['maxNew',0]]){
    const small=fixture()
    small.plan[key]=value
    small.seal=sealOf(small)
    held(small,value?'limits':'plan')
  }
})

test('new cards must fit both the listed count and the collection contribution',()=>{
  const cut=fixture()
  cut.header.listed=6
  held(cut,'new')
  cut.plan.maxNew=44
  cut.seal=sealOf(cut)
  cut.header.listed=44
  cut.summary.joined.new_cards=38
  ready(cut)
  cut.summary.joined.new_cards++
  held(cut,'new')
})

test('the journal accounts for every source and at least all admitted and left-out cards',()=>{
  for(const update of [
    {journal_sources:3},{excluded:{too_old:1,stopped:1,in_round:1}},
    {excluded:{too_old:2,stopped:0}},{excluded:{old_line:2},old_line:1},
    {cards_on_disk:5},{captured_bytes:1999},{largest_card_file:0},{bad_line:4096},
    {largest_card_file:2**26+1,captured_bytes:2**26+1},{journal_bytes:2**30+1},
    {journal_sources:2,excluded:{}}
  ]){
    const cut=fixture()
    Object.assign(cut.summary.systems.phenom,update)
    held(cut,'report')
  }
  const cut=fixture()
  Object.assign(cut.summary.systems.phenom,{journal_sources:2,excluded:{},cards_on_disk:6})
  ready(cut)
  // Seven sources and six cards imply at least one empty file.
  Object.assign(cut.summary.systems.phenom,{sources:7,journal_sources:7,captured_bytes:12_000})
  cut.plan.maxSources=cut.header.sources=cut.summary.joined.sources=26
  cut.seal=sealOf(cut)
  ready(cut)
  cut.summary.systems.phenom.captured_bytes++
  held(cut,'report')
})

test('journal exclusions on new cards require enough unseen cards on disk',()=>{
  const cut=fixture()
  const report=cut.summary.systems.pageup
  // Four admitted, two left out, at least eight above the whole cap and
  // at least two above the last remaining slot, on two different boards.
  cut.summary.joined.new_cards=6
  report.excluded={never_fits:1,over_new_cards:1}
  report.cards_on_disk=16
  ready(cut)
  report.cards_on_disk--
  held(cut,'report')
  report.cards_on_disk=32
  cut.summary.joined.new_cards=0
  held(cut,'report')
})

test('served and waiting captures have a joint upper bound across all journals',()=>{
  const cut=fixture()
  for(const report of Object.values(cut.summary.systems)){
    if(!('journal_sources' in report))continue
    Object.assign(report,{sources:10,journal_sources:12,cards:80_000,cards_on_disk:80_004,
      journal_bytes:2**25,largest_card_file:2**26,captured_bytes:2**29})
  }
  cut.header.sources=cut.summary.joined.sources=cut.plan.maxSources=85
  cut.header.cards=cut.summary.joined.cards=640_012
  cut.header.listed=cut.summary.joined.new_cards=cut.plan.maxNew=320_000
  cut.seal=sealOf(cut)
  ready(cut)
  cut.summary.systems.avature.captured_bytes++
  held(cut,'capture')
})

function* members(object){
  for(const [key,value] of Object.entries(object)){
    yield [object,key,value]
    if(typeof value==='object')yield* members(value)
  }
}

test('reject every missing field, hidden field and accessor without reading a getter',()=>{
  const cut=fixture()
  let reads=0
  for(const [object,key,value] of members(cut)){
    const field=Object.getOwnPropertyDescriptor(object,key)
    delete object[key]
    held(cut)
    Object.defineProperty(object,key,{...field,enumerable:false})
    held(cut)
    Object.defineProperty(object,key,{enumerable:true,configurable:true,get(){reads++;return value}})
    held(cut)
    Object.defineProperty(object,key,field)
  }
  assert.equal(reads,0)
  ready(cut)
})

test('all numeric fields reject unsafe counts and coercions, even in diagnostics',()=>{
  const cut=fixture()
  for(const [object,key,value] of members(cut)){
    if(typeof value!=='number')continue
    for(const bad of [NaN,Infinity,-1,-0,0.5,2**53,'1',null,1n]){
      object[key]=bad
      if(object===cut.plan&&typeof bad!=='bigint')cut.seal=sealOf(cut)
      held(cut)
    }
    object[key]=value
    cut.seal=sealOf(cut)
  }
  ready(cut)
})

test('inherited data, sparse arrays, extra metadata and active objects never participate',()=>{
  let reads=0
  function trap(){reads++;throw new Error('test-only marker')}
  const traps={get:trap,getPrototypeOf:trap,ownKeys:trap,getOwnPropertyDescriptor:trap}
  const revoked=Proxy.revocable({},traps)
  revoked.revoke()
  for(const bad of [undefined,null,{},[],true,42,revoked.proxy,new Proxy(fixture(),traps),Object.create(fixture())]){
    held(bad)
  }
  rejectChanges(
    x=>x.order=new Proxy(x.order,traps),x=>x.plan=new Proxy(x.plan,traps),
    x=>x.summary.systems=new Proxy(x.summary.systems,traps),
    x=>x.summary.systems.oracle.excluded=new Proxy({},traps),
    x=>x.summary.round=Object.create(x.summary.round),
    x=>Object.setPrototypeOf(x.summary,{get incident(){return trap()}}),
    x=>Object.setPrototypeOf(x.plan,{toJSON:trap}),
    x=>{delete x.order[0];Object.setPrototypeOf(x.order,{get 0(){return trap()}})},
    x=>x.order.extra=0,x=>x[Symbol('extra')]=true,x=>x.header.extra='test-only marker',
    x=>x.summary.systems.adp.excluded.toJSON=trap,
    x=>x.summary.systems.adp.excluded=x.summary,x=>x.plan.extra=0,
    x=>x.summary.systems.oracle.journal_bytes=1,x=>x.header.listed={valueOf:trap}
  )
  assert.equal(reads,0)
  const cut=fixture()
  Object.setPrototypeOf(cut.summary.systems,null)
  Object.setPrototypeOf(cut.plan,null)
  ready(cut)
})
