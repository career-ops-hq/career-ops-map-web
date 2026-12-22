import assert from 'node:assert/strict'
import test from 'node:test'
import {adpCoverage} from '../intake/adp-coverage.mjs'

const before={sources:1,listed:1757,not_listed:250}
const absent={sources:0,listed:0,not_listed:0}
const earlier={pages:9,raw_rows:1758,kept:1757,repeated_across_pages:1,quarantined:0,
  walk_end:'end_of_list',total_changed:true,capped:true,proven_complete:false}
const latest={pages:5,raw_rows:1000,kept:1000,repeated_across_pages:0,quarantined:0,
  walk_end:'invalid_page',total_changed:false,capped:true,proven_complete:false}
const pair={ordered:true,sameSource:true,sameOrg:true,sameParser:true,sameAttempt:false}
const ledger={outcome:'live',unrecovered:false,orgMatches:true,attemptMatches:true}
const context={...ledger,registry:'active',stopped:false,optedOut:false,refused:false,claims:1,claimMatches:true}
const history={entries:1,orgMatches:true,sameBoard:true,stopped:false}
const cut={before,after:absent,matched:null,earlier,latest,pair,context,history}

test('the reported figures alone do not supply a distinct count or an effective ledger line',()=>{
  const result=adpCoverage({before,after:absent,
    earlier:{pages:9,raw_rows:1758,kept:1757,total_changed:true},
    latest:{pages:5,raw_rows:1000,walk_end:'invalid_page',capped:true,proven_complete:false}})
  assert.deepEqual(result,{
    projection:'absent',atRisk:1757,provenWithdrawals:0,
    reading:{status:'interrupted',end:'invalid_page',pages:5,raw:1000,kept:null,capped:true,totalChanged:null,provenComplete:false},
    comparison:'unknown',keptDelta:null,
    eligibility:'unknown',carry:'unknown',reason:'protection-unknown'
  })
})

test('a failed walk and an absent board prove exposure, not its cause or any withdrawals',()=>{
  const result=adpCoverage({...cut,context:ledger,history:null})
  assert.deepEqual(result,{
    projection:'absent',atRisk:1757,provenWithdrawals:0,
    reading:{status:'interrupted',end:'invalid_page',pages:5,raw:1000,kept:1000,capped:true,totalChanged:false,provenComplete:false},
    comparison:'fewer',keptDelta:-757,
    eligibility:'unknown',carry:'unknown',reason:'protection-unknown'
  })
  assert.notEqual(result.atRisk,before.listed+before.not_listed)
  assert.notEqual(result.atRisk,-result.keptDelta)
})

test('the same interruption can coexist with matched checks, a refusal or a visible board',()=>{
  const gap=adpCoverage(cut)
  assert.deepEqual([gap.eligibility,gap.carry,gap.reason],['matched','matched','checks-match'])
  const refused=adpCoverage({...cut,context:{...context,refused:true}})
  assert.deepEqual([refused.eligibility,refused.carry,refused.reason],['excluded','excluded','refused'])
  const visible=adpCoverage({...cut,after:before,matched:{listed:1757,not_listed:0}})
  assert.deepEqual([visible.projection,visible.atRisk,visible.provenWithdrawals],['present',0,0])
  for(const result of [refused,visible])assert.deepEqual(result.reading,gap.reading)
})

test('a later appearance is an observation, even if the jobs or the tenant changed',()=>{
  const back=adpCoverage({...cut,before:absent,after:before,history:'absent'})
  assert.deepEqual([back.projection,back.atRisk,back.provenWithdrawals,back.carry],['appeared',0,0,'excluded'])
  const replacement=adpCoverage({...cut,after:before,matched:{listed:0,not_listed:0},
    history:{...history,orgMatches:false},pair:{...pair,sameOrg:false}})
  assert.deepEqual([replacement.projection,replacement.atRisk,replacement.keptDelta],['present',1757,null])
  assert.equal(replacement.carry,'excluded')
})

test('only explicit listed to not_listed matches count, once per previously visible card',()=>{
  const after={sources:1,listed:1200,not_listed:257}
  const partial=adpCoverage({...cut,after,matched:{listed:1000,not_listed:7}})
  assert.deepEqual([partial.atRisk,partial.provenWithdrawals],[750,7])
  const empty={sources:1,listed:0,not_listed:2007}
  const closed=adpCoverage({...cut,after:empty,matched:{listed:0,not_listed:1757},
    context:{...context,registry:'retired'}})
  assert.deepEqual([closed.projection,closed.atRisk,closed.provenWithdrawals,closed.carry],['empty',0,1757,'excluded'])
  const silent=adpCoverage({...cut,after:{...absent,sources:1}})
  assert.deepEqual([silent.projection,silent.atRisk,silent.provenWithdrawals],['empty',1757,0])
  for(const row of [{after:empty},{after:before},{before:null},{after:null}]){
    const unknown=adpCoverage({...cut,...row})
    assert.equal(unknown.atRisk,null)
    assert.equal(unknown.provenWithdrawals,null)
  }
  assert.equal(adpCoverage({...cut,after:null}).projection,'unknown')
})

test('distinct counts are compared separately from changes in coverage, repeats and quarantine',()=>{
  const changed=adpCoverage({...cut,earlier:latest,latest:earlier})
  assert.deepEqual([changed.comparison,changed.keptDelta,changed.reading.totalChanged],['more',757,true])
  const single={raw_rows:10,kept:8,quarantined:2,capped:false}
  const same=adpCoverage({...cut,earlier:{...single,raw_rows:8,quarantined:0},latest:single})
  assert.deepEqual([same.comparison,same.keptDelta,same.atRisk],['same-count',0,1757])
  assert.deepEqual(same.reading,{status:'unproven',end:'first_page_only',pages:1,raw:10,kept:8,capped:false,
    totalChanged:null,provenComplete:null})
  const duplicates=adpCoverage({...cut,latest:{...latest,kept:995,repeated_across_pages:3,quarantined:2}})
  assert.equal(duplicates.keptDelta,-762)
  assert.equal(duplicates.provenWithdrawals,0)
  const rawOnly=adpCoverage({...cut,latest:{...latest,kept:null,repeated_across_pages:null,quarantined:null}})
  assert.deepEqual([rawOnly.reading.raw,rawOnly.reading.kept,rawOnly.keptDelta,rawOnly.atRisk],[1000,null,null,1757])
})

test('an earlier attempt never fills a missing, repeated or incomparable attempt',()=>{
  for(const [changes,expected] of [
    [{sameSource:false},'different-source'],[{sameOrg:false},'different-organization'],
    [{sameParser:false},'different-parser'],[{sameAttempt:true},'same-attempt'],
    [{ordered:false},'not-later'],[{ordered:null},'unknown']
  ]){
    const result=adpCoverage({...cut,pair:{...pair,...changes}})
    assert.deepEqual([result.comparison,result.keptDelta,result.reading.end],[expected,null,'invalid_page'])
  }
  for(const changes of [{earlier:null},{earlier:'absent'},{latest:null},{latest:'absent'},{pair:null}]){
    const result=adpCoverage({...cut,...changes})
    assert.deepEqual([result.comparison,result.keptDelta,result.atRisk],['unknown',null,1757])
  }
  assert.equal(adpCoverage({...cut,latest:'absent'}).reason,'missing-capture')
  assert.equal(adpCoverage({...cut,latest:null}).reason,'context-unknown')
})

test('the effective ledger and the selected journal entry join by attempt and tenant, not by time',()=>{
  const entry={checked_at:'2026-01-01T10:00:00Z',adp_attempt:'first',org_digest:'a'.repeat(64)}
  const line={checked_at:'2026-01-01T10:01:00Z',outcome:'live',adp_attempt:'first',adp_org:entry.org_digest}
  const project=current=>adpCoverage({...cut,context:{...context,
    outcome:current.outcome,unrecovered:Boolean(current.adp_unrecovered),
    orgMatches:current.adp_org===entry.org_digest,
    attemptMatches:typeof entry.adp_attempt==='string'&&entry.adp_attempt.length>0&&
      entry.adp_attempt===current.adp_attempt}})
  assert.equal(project(line).eligibility,'matched')
  const uncaptured=project({...line,checked_at:entry.checked_at,adp_attempt:'second'})
  assert.deepEqual([uncaptured.reason,uncaptured.carry],['attempt-mismatch','excluded'])
  assert.equal(project({...line,adp_org:'b'.repeat(64)}).reason,'organization-mismatch')
  assert.equal(project({...line,adp_attempt:undefined}).reason,'attempt-mismatch')
  assert.equal(project({...line,adp_unrecovered:true}).reason,'unrecovered')
  assert.doesNotMatch(JSON.stringify(uncaptured),/first|second|2026|a{64}/)
})

test('an apparent end, a cap and walk stops never certify coverage or a durable refusal',()=>{
  const expected={end_of_list:'unproven',at_page_cap:'limited',no_progress:'limited',
    capture_full:'limited',refused:'stopped',paused:'stopped'}
  for(const changes of [
    {walk_end:'end_of_list',capped:false},{walk_end:'end_of_list',capped:true},
    {walk_end:'end_of_list',pages:1,raw_rows:200,kept:200},
    {walk_end:'end_of_list',pages:10,raw_rows:1999,kept:1999,capped:false},
    {walk_end:'at_page_cap',pages:10,raw_rows:2000,kept:2000},
    {walk_end:'no_progress',pages:10,raw_rows:2000,kept:1800,repeated_across_pages:200},
    {walk_end:'no_progress',raw_rows:803,kept:800,repeated_across_pages:3},
    {walk_end:'capture_full'},{walk_end:'refused'},{walk_end:'paused'}
  ]){
    const result=adpCoverage({...cut,latest:{...latest,...changes},context:null})
    assert.equal(result.reading.end,changes.walk_end)
    assert.equal(result.reading.status,expected[changes.walk_end])
    assert.equal(result.reading.provenComplete,false)
    assert.deepEqual([result.eligibility,result.carry,result.provenWithdrawals],['unknown','unknown',0])
  }
  assert.equal(adpCoverage({...cut,latest:{...latest,walk_end:null}}).reading.status,'unknown')
})

test('current exclusions apply to both new and carried cards, independent of the old live result',()=>{
  for(const [changes,reason] of [
    [{refused:true,claims:null},'refused'],[{stopped:true},'stop-list'],
    [{registry:'missing'},'registry-missing'],[{registry:'retired'},'registry-retired'],
    [{registry:'duplicate'},'registry-duplicate'],[{unrecovered:true},'unrecovered'],
    [{orgMatches:false},'organization-mismatch'],[{attemptMatches:false},'attempt-mismatch'],
    [{claims:0,claimMatches:null},'missing-claim'],[{claims:2,claimMatches:true},'multiple-claims'],
    [{claimMatches:false},'claim-mismatch'],
    ...['empty','absent','unknown','refused_board','missing'].map(outcome=>[{outcome},'ledger-'+outcome])
  ]){
    const result=adpCoverage({...cut,context:{...context,...changes}})
    assert.deepEqual([result.eligibility,result.carry,result.reason],['excluded','excluded',reason])
    assert.deepEqual([result.atRisk,result.provenWithdrawals],[1757,0])
  }
  const paused=adpCoverage({...cut,context:{optedOut:true}})
  assert.deepEqual([paused.eligibility,paused.carry,paused.reason],['paused','paused','opted-out'])
})

test('missing evidence differs from a verified negative, including absent ledger and protection files',()=>{
  for(const name of Object.keys(context)){
    const incomplete={...context}
    delete incomplete[name]
    const result=adpCoverage({...cut,context:incomplete})
    assert.deepEqual([result.eligibility,result.carry],['unknown','unknown'],name)
    assert.equal(result.reason,['optedOut','refused','claims','claimMatches'].includes(name)?
      'protection-unknown':'context-unknown')
  }
  const bare=adpCoverage({before,after:absent})
  assert.deepEqual([bare.atRisk,bare.reading,bare.eligibility,bare.carry],[1757,null,'unknown','unknown'])
  assert.deepEqual(adpCoverage(null),adpCoverage({}))
})

test('the previous manifest instant needs exactly one historical capture of the same tenant',()=>{
  for(const [previous,carry,reason] of [
    ['absent','excluded','no-previous-record'],[null,'unknown','history-unknown'],
    [{entries:0},'excluded','missing-history'],[{entries:2,orgMatches:true},'excluded','ambiguous-history'],
    [{...history,stopped:true},'excluded','previous-stop'],[{...history,sameBoard:false},'excluded','board-spelling'],
    [{...history,orgMatches:false},'excluded','previous-organization'],
    [{...history,orgMatches:null},'unknown','history-unknown']
  ]){
    const result=adpCoverage({...cut,history:previous})
    assert.deepEqual([result.eligibility,result.carry,result.reason],['matched',carry,reason])
  }
  const failed=adpCoverage({...cut,context:null,history:{entries:2}})
  assert.deepEqual([failed.eligibility,failed.carry],['unknown','excluded'])
})

test('unrelated bad evidence cannot erase a verified stop or a card transition',()=>{
  const broken={...latest,kept:1001}
  for(const changes of [{earlier:broken},{latest:broken},{history:{entries:-1}},{pair:{ordered:1}},
    {context:{...context,unrecovered:1}}]){
    const result=adpCoverage({...cut,after:before,matched:{listed:1500,not_listed:250},...changes})
    assert.deepEqual([result.atRisk,result.provenWithdrawals,result.reason],[7,250,'invalid-evidence'])
  }
  for(const changes of [{after:{...absent,listed:1}},{earlier:broken},{latest:broken},{pair:{ordered:0}}]){
    const result=adpCoverage({...cut,...changes,context:{refused:true}})
    assert.deepEqual([result.eligibility,result.carry,result.reason],['excluded','excluded','refused'])
  }
})

test('inconsistent aggregate counts, conflicting state and fabricated completion are rejected',()=>{
  const invalid=[
    {before:{...before,sources:2}},{after:{...absent,not_listed:1}},
    {before:{...before,listed:-1}},{after:{...before,not_listed:0.1}},
    {before:{...before,listed:Number.MAX_SAFE_INTEGER}},
    {matched:{listed:1,not_listed:0}},{matched:{listed:0,not_listed:1}},
    {after:before,matched:{listed:1757,not_listed:1}},{before:null,matched:{listed:0,not_listed:0}},
    {context:{registry:'yes'}},{context:{outcome:'active'}},{context:{claims:-1}},{context:{refused:0}},
    {history:{entries:'1'}},{history:{stopped:0}},{pair:{ordered:'true'}},
    ...[{pages:6},{pages:0},{pages:11},{raw_rows:1001},{raw_rows:999,kept:999},
      {kept:999},{kept:0,repeated_across_pages:1000},{quarantined:1},{quarantined:-1},
      {walk_end:'at_page_cap'},{walk_end:'no_progress',pages:1,raw_rows:200,kept:200},
      {walk_end:'elsewhere'},{walk_end:'end_of_list',pages:1,raw_rows:30,kept:30},
      {pages:1,raw_rows:200,kept:200,total_changed:true},{pages:10,raw_rows:2000,kept:2000},
      {kept:0,repeated_across_pages:1,quarantined:999},
      {total_changed:0},{proven_complete:true},{capped:false},
      {capped:1}].map(changes=>({latest:{...latest,...changes}})),
    {latest:{raw_rows:201,kept:201,capped:true}},{latest:{raw_rows:200,kept:200,capped:false}}
  ]
  for(const changes of invalid){
    const result=adpCoverage({...cut,...changes})
    assert.deepEqual([result.eligibility,result.carry,result.reason],['unknown','unknown','invalid-evidence'])
  }
})

test('diagnosis uses only plain indicators and emits no input identifiers or executable values',()=>{
  let calls=0
  const secret='private-marker'
  const trap=()=>{calls++;throw Error(secret)}
  const proxy=new Proxy({},{get:trap,getPrototypeOf:trap,ownKeys:trap})
  for(const row of [proxy,[],false,Object.create(cut),{...cut,[Symbol(secret)]:1},
    {...cut,get latest(){return trap()}},{...cut,context:proxy},{...cut,history:[]},
    {...cut,before:{...before,get listed(){return trap()}}},
    {...cut,context:{...context,board:secret}},{...cut,context:{outcome:secret}},
    {...cut,latest:{...latest,walk_end:secret}},{...cut,after:{...before,listed:{valueOf:trap}}},
    {...cut,pair:{sameParser:undefined}}]){
    const result=adpCoverage(row)
    assert.equal(result.reason,'invalid-evidence')
    assert.ok(!JSON.stringify(result).includes(secret))
  }
  assert.equal(calls,0)
  const frozen=Object.freeze(Object.assign(Object.create(null),structuredClone(cut)))
  for(const value of Object.values(frozen))Object.freeze(value)
  const report=adpCoverage(frozen)
  assert.deepEqual(report,adpCoverage(cut))
  report.reading.kept=0
  assert.equal(adpCoverage(cut).reading.kept,1000)
})
