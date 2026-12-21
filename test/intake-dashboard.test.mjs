// Deterministic operator exercises. No external service, pilot data or paid
// provider is needed for these tests.
import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {setImmediate as flush} from 'node:timers/promises'
import {openJournal,distribution,projectProof} from '../intake/dashboard/journal.mjs'
import {oneTrial,manualRuns,publicLink,trialRequest} from '../intake/dashboard/run.mjs'
import {operatorView,readerView,studioView} from '../intake/dashboard/snapshot.mjs'
import {observePilot,liveFeed} from '../intake/dashboard/feed.mjs'
import {temporaryBridge,exerciseBoard} from '../intake/dashboard/exercise.mjs'
import {digest} from '../intake/bridge/client.mjs'

const k=i=>String(i).padStart(32,'a')
const url='https://jobs.ashbyhq.com/orchid'
const examples=[{id:'orchid',name:'Orchid',url,n:2,ats:'Ashby'}]
const sample={kind:'test',url,key:k(1)}
const start=trialRequest(sample,examples).record
const pilot={kind:'pilot',url,key:k(2)}
const proof={name:'Orchid',org:'e'.repeat(20),countries:1,matches:2,version:'map-1',
  profile:{index:'/map-assets/'+'c'.repeat(24)+'-companies.json',path:'/map/company/orchid'}}
const missed=()=>assert.fail('Unexpected path')
function space(t){
  const dir=mkdtempSync(join(tmpdir(),'map-inbox-ui-test-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  return dir
}
function journal(t,clock=()=>1000){
  const db=openJournal(space(t),{clock})
  t.after(()=>db.close())
  return db
}

test('operator request canonicalizes the known public board and refuses switches and opaque fields',()=>{
  assert.equal(publicLink('jobs.ashbyhq.com/orchid?x=sample#apply'),url)
  assert.equal(publicLink('jobs.ashbyhq.com/orchid/1234'),url)
  assert.equal(trialRequest(sample,examples).example,examples[0])
  assert.equal(trialRequest({...pilot,url:'orchid.example'},examples).record.host,'orchid.example')
  for(const x of [undefined,77,'one','https://user:pass@not.example','http://127.0.0.1:8080/',
    'https://redirect.local','https://example.test/abc@domain','https://'+'x'.repeat(32)+'.example',
    'https://not.example/'+'3'.repeat(26),'http://[::1]/'])assert.equal(publicLink(x),null)
  for(const body of [{...sample,url:'unlisted.org'},{...sample,kind:'publish'},{...sample,approve:true},
    {...pilot,key:'oops'},{...pilot,spend:1},null,[],{...sample,url:'jobs.ashbyhq.com/another'}])
    assert.equal(trialRequest(body,examples),null)
})

test('one writer, same-key retry, valid journal projection and monotonic stages',t=>{
  const db=journal(t),first=db.start(start)
  assert.equal(first.status,'new')
  assert.deepEqual(db.start(start),{id:first.id,status:'repeat'})
  assert.deepEqual(db.start({...start,key:k(7)}),{id:first.id,status:'busy'})
  assert.equal(db.associate(first.id,digest(url)),false)
  assert.equal(db.record(first.id,'checking',{at:1100}),true)
  assert.equal(db.record(first.id,'checking',{at:1150}),false)
  assert.equal(db.record(first.id,'mapping',{at:1001}),true)
  assert.equal(db.active(),first.id)
  assert.throws(()=>db.record(first.id,'ready',{reason:'published'}))
  assert.throws(()=>db.record(first.id,'received',{reason:'untrusted'}))
  db.record(first.id,'ready',{at:1500,reason:'replayed',proof,
    items:[{title:'Engineer',location:'Berlin',id:101,original:'https://redacted.example'},
      {title:'<script>'},{title:'Designer',location:'person@redacted.example'},{title:'redacted'}]})
  assert.equal(db.active(),null)
  assert.equal(db.record(first.id,'publishing'),false)
  assert.equal(db.run(first.id).result.matches,2)
  assert.deepEqual(db.run(first.id).events.map(s=>s.at),[1000,1100,1100,1500])
  assert.equal(db.page().total,1)
  assert.doesNotMatch(JSON.stringify(db.page()),/redacted|script|request_key|@|https:|index|aaaaaaa/)
  assert.equal(projectProof({...proof,debug:'hidden'}),null)
  assert.equal(db.summary().speed.test.median,500)
  assert.equal(db.start(start).status,'repeat')
  assert.throws(()=>db.page(-1))
  assert.throws(()=>db.page(101))
})

test('recovery after restart only charges the time actually observed and never starts another run',t=>{
  const dir=space(t)
  const before=openJournal(dir,{clock:()=>1000})
  const {id}=before.start(start)
  before.record(id,'publishing',{at:2000})
  before.close()
  const after=openJournal(dir,{clock:()=>500000})
  try{
    assert.equal(after.active(),id)
    assert.equal(after.recover(),true)
    assert.equal(after.recover(),false)
    const row=after.run(id)
    assert.equal(row.reason,'interrupted')
    assert.equal(row.completed,2000)
    assert.equal(row.state,'paused')
    assert.equal(after.start(start).status,'repeat')
    assert.equal(after.summary().speed.test.n,0)
    assert.equal(after.start({...start,key:k(3)}).status,'new')
  }finally{after.close()}
})

test('repeated UTC buckets survive receipt expiry without adding another browser poll',t=>{
  const db=journal(t)
  const a={day:'2026-03-15',web:9,cli:1},b={day:'2026-03-16',web:2,cli:0}
  db.observe([a,b])
  const original=db.summary()
  db.observe([a,b])
  assert.equal(db.summary(),original)
  db.observe([{...a,web:0,cli:2}])
  assert.deepEqual(db.summary().days.map(d=>({...d})),[{...a,cli:2},b])
  assert.throws(()=>db.observe([{...b,cli:57},{day:'not-a-date',web:2,cli:0}]))
  assert.equal(db.summary().days[1].cli,0)
  assert.throws(()=>db.observe(Array(40).fill(a)))
})

test('separate new, repeated, failed and resumed timings, with repeated stages summed once per run',t=>{
  const db=journal(t)
  for(let i=1;i<=5;i++){
    const kind=i===1?'test':'pilot'
    const {id}=db.start({...start,key:k(i),kind})
    db.record(id,'checking',{at:1020})
    db.record(id,'indexing',{at:1100})
    db.record(id,'checking',{at:1300})
    if(i===5)db.record(id,'failed',{reason:'error',at:3200})
    else db.record(id,'ready',{reason:['replayed','published','published','existing'][i-1],proof,at:1300+i*100})
  }
  assert.deepEqual(db.summary().speed.test,{mean:400,median:400,p95:400,n:1})
  assert.deepEqual(db.summary().speed.pilot,{mean:550,median:550,p95:600,n:2})
  assert.equal(db.summary().stages.find(s=>s.kind==='pilot'&&s.state==='checking').ms,660)
  assert.equal(db.summary().stages.find(s=>s.kind==='pilot'&&s.state==='checking').n,2)
  assert.deepEqual(distribution([]),{mean:null,median:null,p95:null,n:0})
  assert.equal(distribution(Array.from({length:20},(_,i)=>20-i)).p95,19)
  assert.equal(db.page(1,2).items[0].reason,'published')
})

test('a rehearsal cannot use the form or purchase interface, and reloading does not duplicate work',async t=>{
  const db=journal(t),steps=[]
  const latch=Promise.withResolvers()
  let calls=0
  const runs=manualRuns({examples,journal:db,submit:missed,readers:missed,notify:()=>steps.push(db.page().items[0].state),
    execute:async({id,kind,stage})=>{
      calls++;assert.equal(id,'orchid');assert.equal(kind,'test')
      stage('checking');stage('checking');stage('publishing')
      await latch.promise
      stage('verifying')
      return {state:'ready',proof,uploaded:true}
    }})
  const first=runs.begin(sample)
  assert.equal(runs.begin(sample).status,'repeat')
  assert.equal(runs.begin(pilot).status,'busy')
  await flush()
  assert.equal(db.active(),first.id)
  latch.resolve()
  await flush()
  await runs.stop()
  assert.deepEqual(steps,['received','queued','checking','publishing','verifying','ready'])
  assert.equal(db.run(first.id).reason,'replayed')
  assert.equal(calls,1)
})

test('unapproved websites are recorded once, never published by a form or similar hostname',async t=>{
  const db=journal(t)
  const site='https://orchid.example/'
  const runs=manualRuns({examples,journal:db,execute:missed,readers:missed,notify:()=>{},
    submit:async board=>({status:'unreadable',board,progress:{state:'review',ticket:'not-for-ui'}})})
  const {id}=runs.begin({...pilot,url:site+'?source=not-for-ui'})
  await flush()
  const row=db.run(id)
  assert.equal(row.state,'review')
  assert.equal(row.host,'orchid.example')
  const refs=db.links([digest(site)])
  assert.deepEqual(refs.get(digest(site)).ids,[id])
  assert.equal(db.associate(id,digest('wrong')),false)
  assert.doesNotMatch(JSON.stringify(row),/not-for-ui|https|ref|ticket/)
  await runs.stop()
})

test('a recognized URL skips ingestion and a current proof is checked on both readers',async()=>{
  const invoke=(row,readers=missed,execute=missed)=>oneTrial({request:trialRequest(pilot,examples),stage:()=>{},
    submit:async()=>row,signal:new AbortController().signal,readers,execute})
  assert.equal((await invoke({status:'known',name:'A'})).label,'A')
  assert.equal((await invoke({status:'not_accepted'})).state,'excluded')
  assert.equal((await invoke({status:'saved'})).reason,'unconfirmed')
  assert.equal((await invoke({status:'saved',board:'https://other.example',progress:{state:'queued'}})).state,'pending')
  const saved={status:'saved',board:url,progress:{state:'ready',...proof,ticket:'private',host:'employer.example'}}
  assert.equal((await invoke(saved,async()=>({verified:false}))).state,'pending')
  const ok=await invoke(saved,async supplied=>({verified:supplied.org===proof.org}))
  assert.equal(ok.reason,'existing')
  assert.deepEqual(ok.proof,proof)
  assert.equal((await invoke({...saved,progress:{state:'ready',version:'broken'}})).state,'pending')
  const fresh={...saved,progress:{state:'queued'}}
  assert.equal((await invoke(fresh,missed,async()=>({state:'ready',uploaded:true,proof}))).reason,'published')
  assert.equal((await invoke(fresh,missed,async()=>({state:'ready',proof:{...proof,matches:8}}))).reason,'changed')
  assert.equal((await invoke({...fresh,progress:{state:'checking'}})).state,'pending')
})

test('cancelled or failed calls cannot expose internal error detail and release the operator slot',async t=>{
  const db=journal(t)
  const runs=manualRuns({journal:db,examples,notify:()=>{},execute:missed,readers:missed,
    submit:async()=>{throw Error('internal diagnostic')}})
  const first=runs.begin(pilot)
  await flush()
  assert.equal(db.run(first.id).state,'failed')
  assert(!JSON.stringify(db.run(first.id)).includes('diagnostic'))
  const later=manualRuns({journal:db,examples,notify:()=>{},submit:missed,readers:missed,
    execute:({signal})=>new Promise((resolve,reject)=>signal.addEventListener('abort',()=>reject(signal.reason)))})
  const next=later.begin(sample)
  await flush()
  await later.stop()
  assert.equal(db.run(next.id).state,'paused')
  assert.equal(db.active(),null)
})


const ref=digest(url),other=digest('other'),target=digest('approved-target')
const queue=()=>({at:100,days:[],totals:{web:3,cli:1,links:2,boards:1,ready:1,attempts:2},
  leads:[{ref,received:15,web:2,cli:1,catalog:true,last:90,target},{ref:other,received:13,web:1,cli:0,last:23,target}],
  jobs:[{target,created:38,updated:85,revision:12,attempts:2,state:'ready',map_proof:JSON.stringify(proof),mcp:false}]})
const samples=new Map([[ref,{...examples[0],host:'jobs.ashbyhq.com'}]])
const checks=new Map([[proof.org,{verified:true,version:proof.version,matches:2}]])
const validation={org:proof.org,count:2,version:proof.version,at:4000,found:0}
const view=(extra={})=>operatorView({snapshot:queue(),samples,checks,...extra})

test('a pinned registry decision and a dated MCP observation do not imply official publication',()=>{
  const audit=(decision,registryAt,more={})=>{
    const observed={...validation,decision,registryAt,...more}
    return view({mcpChecks:new Map([[target,observed]])}).rows[0]
  }
  const reading=audit('candidate',3000)
  assert.deepEqual(reading.checks,{count:2,decision:'candidate',registryAt:3000,at:4000,found:0})
  assert.equal(reading.mcp,false)
  assert.deepEqual(audit('registered',5000,{found:null}).checks,{count:2,decision:'registered',registryAt:5000})
  assert.deepEqual(audit('unknown',42).checks,{count:2,at:4000,found:0})
  assert.deepEqual(audit('registered',-1).checks,{count:2,at:4000,found:0})
  assert.equal(audit('registered',6000,{found:2}).mcp,false)
  assert.equal(audit('retired',5000,{version:'different'}).checks,null)
})

test('links and catalog signals for one target produce one verified company and no internal ids',()=>{
  const data=view({submissions:new Map([[other,{ids:['pilot-trial'],host:'corp.example'}]]),
    mcpChecks:new Map([[target,validation]])})
  assert.equal(data.companies,1)
  assert.equal(data.rows.length,1)
  const [row]=data.rows
  assert.deepEqual(row.trials,['pilot-trial'])
  assert.deepEqual([row.started,row.updated,row.web,row.cli,row.aliases,row.catalog],[13000,90000,3,1,2,true])
  assert.deepEqual(row.checks,{count:2,at:4000,found:0})
  assert.equal(row.mcp,false)
  const projection=JSON.stringify(data)
  for(const item of [ref,other,target,proof.org,proof.profile.index,url])assert(!projection.includes(item))
})

test('official readback alone never confers approval, nor can a different local edition attest a delivery',()=>{
  const mcpChecks=new Map([[target,{...validation,found:2}]])
  const [row]=view({mcpChecks}).rows
  assert.equal(row.checks.found,2)
  assert.equal(row.mcp,false)
  for(const invalid of [{count:3},{org:'a'.repeat(20)},{version:'old'}]){
    mcpChecks.set(target,{...validation,...invalid})
    assert.equal(view({mcpChecks}).rows[0].checks,null)
  }
  mcpChecks.set(target,{...validation,found:3})
  assert.deepEqual(view({mcpChecks}).rows[0].checks,{count:2})
  const snapshot=queue()
  snapshot.jobs[0].mcp=1
  assert.equal(view({snapshot}).rows[0].mcp,true)
})

test('a stale replica or a malformed proof hides the link and cannot count a verified company',()=>{
  for(const failed of [new Map(),new Map([[proof.org,{verified:true,version:'old',matches:2}]])]){
    const data=view({checks:failed})
    assert.equal(data.companies,0)
    assert.equal(data.rows[0].result,null)
    assert.equal(data.rows[0].state,'publishing')
  }
  const snapshot=queue()
  snapshot.jobs[0].map_proof='bad'
  assert.equal(view({snapshot}).rows[0].result,null)
  const bad={online:true,version:'old',ms:3}
  assert.equal(readerView({agree:true,readers:[bad,bad]},{version:'new',total:152},150).delta,null)
  assert.deepEqual(studioView({brands:{icons:2,token:1},states:{ready:1,url:4}}).states,{ready:1})
})

test('two unassigned leads with the same second remain distinct and an elapsed lease stays paused',()=>{
  const snapshot=queue()
  snapshot.jobs[0].expires=98
  snapshot.jobs[0].state='indexing'
  snapshot.leads.push({ref:'x',received:98,decision:'review'},{ref:'y',received:98,decision:'pending'})
  let i=0
  const projected=view({snapshot,identity:()=>String(i++)})
  assert.equal(new Set(projected.rows.map(item=>item.id)).size,3)
  assert.deepEqual(projected.rows.map(item=>item.state).sort(),['paused','pending','review'])
})

test('the observer shares reads and visibly keeps the previous snapshot when D1 is unavailable',async t=>{
  const db=journal(t),snapshot=queue()
  let calls=0
  const asset=kind=>'/map-assets/'+'c'.repeat(24)+'-'+kind+'.json'
  const hint={version:proof.version,companies:asset('companies'),community:asset('community'),entities:asset('entity-index')}
  const search={meta:{version:proof.version,total:102},matches:2,countries:[{code:'FR',n:2}],
    cards:[{id:2,org:proof.org,company:'Orchid'},{id:3,org:proof.org,company:'Orchid'}]}
  const reader=async path=>Response.json(path==='/map-version.json'?hint:search)
  const refresh=observePilot({cloud:async op=>{
    assert.equal(op,'overview')
    if(++calls>1)throw Error('private data')
    return snapshot
  },readers:[reader,async path=>reader(path)],samples,studio:()=>({states:{},brands:{}}),journal:db,
    evidence:async()=>new Map([[target,validation]]),base:100})
  const [a,b]=await Promise.all([refresh(),refresh()])
  assert(a===b)
  assert.equal(a.queue.companies,1)
  assert.equal(a.queue.rows[0].checks.count,2)
  assert.equal(a.live.delta,2)
  assert.equal(calls,1)
  const stale=await refresh()
  assert.equal(stale.online,false)
  assert.equal(stale.queue.rows[0].id,a.queue.rows[0].id)
  assert(!JSON.stringify(stale).includes('private'))
})

test('one live feed per group of viewers, no background work after the last closes',async t=>{
  const db=journal(t),a=[],b=[]
  let count=0
  const feed=liveFeed({journal:db,observe:async()=>({checked:Date.now(),online:++count===1})})
  const offA=feed.watch(frame=>a.push(frame))
  const offB=feed.watch(frame=>b.push(frame))
  await flush()
  assert.equal(count,1)
  const {id}=db.start(start)
  feed.changed()
  assert.equal(b.at(-1).active,id)
  assert.equal(a.at(-1).revision,b.at(-1).revision)
  offA();offB()
  db.record(id,'known',{reason:'known'})
  feed.changed()
  await flush()
  assert.equal(count,1)
  assert.equal(a.at(-1).active,id)
  await feed.stop()
})

test('local rehearsal D1 adapter exercises the normal receipt gate and refuses unapproved boards',async t=>{
  const storage=temporaryBridge()
  t.after(storage.close)
  const {cloud}=storage
  const input={ref,digest:digest('one'),channel:'web'}
  assert.equal((await cloud('receive',input)).progress.state,'queued')
  assert.equal((await cloud('progress',{digest:input.digest})).state,'queued')
  const snapshot=await cloud('overview',{})
  assert.equal(snapshot.totals.web,1)
  assert.equal(snapshot.totals.links,1)
  const aborted=AbortSignal.abort()
  await assert.rejects(cloud('overview',{},aborted))
  await assert.rejects(exerciseBoard({service:missed,stage:missed,row:{cards:[{}]},approvedRows:[]}))
})


test('operator observation of an accepted map form creates one run and never resubmits the link',async t=>{
  const db=journal(t,()=>7200)
  const runs=manualRuns({examples,journal:db,submit:missed,readers:missed,notify:()=>{},
    execute:async({id,kind})=>{
      assert.equal(id,'orchid');assert.equal(kind,'pilot')
      return {state:'ready',proof,uploaded:true}
    }})
  const entry={key:k(3),url,received:2000,row:{status:'saved',board:url,progress:{state:'queued'}}}
  assert.equal(runs.begin(entry).status,'invalid')
  const result=runs.accepted(entry)
  assert.equal(result.status,'new')
  assert.equal(runs.accepted(entry).status,'repeat')
  await flush()
  assert.equal(db.run(result.id).reason,'published')
  assert.equal(db.run(result.id).started,2000)
  assert.equal(db.summary().speed.pilot.mean,5200)
  assert.equal(db.links([digest(url)]).size,1)
  await runs.stop()
})
