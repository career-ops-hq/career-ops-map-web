import {test} from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {mkdtempSync,readFileSync,readdirSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {registerHooks} from 'node:module'
import {openProviderJournal} from '../intake/provider-journal.mjs'
import {planProposalTurn} from '../intake/proposal-turn.mjs'

const empty={attempted:[],stoppedProviders:[],stoppedOrigins:[]}
const digest='aB'.repeat(32)
const board=(provider,tenant,host=provider.toLowerCase()+'.example',region='')=>({
  key:['board',provider,region,tenant].join('\n'),url:'https://'+host+'/'+encodeURIComponent(tenant)
})
const one=board('alpha','Ágora','boards.example','eu'),two=board('beta','Iris')
const three=board('gamma','Rose'),other=board('ALPHA','Another','second.example','us')
const shared=board('delta','Tulip','api.example')
const options=(id,...sources)=>({id,digest,sources})
const info=({key})=>({key,provider:key.split('\n')[1],index:0,started:1})
const refusal={provider:'AlPhA',origin:'HTTPS://API.EXAMPLE.:443/',status:429,at:1,notBefore:60001}
const reconcile={code:'RECONCILIATION_REQUIRED'}
const rows=sources=>sources.map(({key,url},n)=>({id:'synthetic-'+n,key,url,decision:'eligible',
  channel:'web',receivedAt:'2026-03-19T13:00:00.'+String(n).padStart(3,'0')+'Z'}))

function fixture(t){
  const dir=mkdtempSync(join(tmpdir(),'map-journal-'))
  const file=join(dir,'private.sqlite')
  const connections=[]
  t.after(()=>{
    for(const journal of connections)journal.close()
    rmSync(dir,{recursive:true,force:true})
  })
  const open=()=>{
    const journal=openProviderJournal(file)
    connections.push(journal)
    return journal
  }
  return {dir,file,open}
}

test('attempts and holds commit before returning, across connections, reopen and replanning',t=>{
  const {open}=fixture(t),journal=open(),observer=open()
  assert.deepEqual(journal.history(),empty)
  const plan=planProposalTurn(rows([one,two]))
  const turn=journal.begin({id:'turn-1',digest,sources:plan.sources})
  assert.deepEqual(observer.history(),empty)
  turn.onBegin(info(one))
  assert.deepEqual(observer.history(),{...empty,attempted:[one.key]})
  assert.equal(turn.allowed('alpha','https://api.example'),true)
  turn.onStop(refusal)
  const expected={attempted:[one.key],stoppedProviders:['alpha'],stoppedOrigins:['https://api.example']}
  assert.deepEqual(observer.history(),expected)
  assert.equal(turn.allowed('ALPHA','https://another.example'),false)
  assert.equal(turn.allowed('beta','https://API.EXAMPLE./'),false)
  assert.equal(turn.allowed('beta','https://beta.example'),true)
  turn.onBegin(info(two))
  turn.finish()
  journal.close()
  observer.close()

  const reopened=open()
  const history=reopened.history()
  assert.deepEqual(history,{...expected,attempted:[one.key,two.key]})
  const next=planProposalTurn(rows([one,two,other,shared,three]),history)
  assert.deepEqual(next.sources.map(s=>s.key),[three.key])
  assert.equal(next.excluded.length,4)
  for(const src of [one,two,other,shared])assert.throws(()=>reopened.begin(options('next',src)))
  assert.throws(()=>reopened.begin(options('turn-1',three)))
  const follow=reopened.begin({id:'next',digest,sources:next.sources})
  follow.onBegin(info(three))
  follow.finish()
})

test('only started keys survive interruption and an id cannot be used twice',t=>{
  const {open}=fixture(t),journal=open()
  const first=journal.begin(options('partial',one,two))
  assert.throws(()=>first.finish())
  first.onBegin(info(two))
  assert.throws(()=>first.finish())
  assert.throws(()=>first.onBegin(info(two)))
  assert.throws(()=>first.onBegin(info(three)))
  assert.throws(()=>first.onBegin({...info(one),provider:'beta'}))
  assert.throws(()=>journal.begin(options('next',three)),reconcile)
  first.interrupt()
  journal.close()
  const second=open()
  assert.deepEqual(second.history(),{...empty,attempted:[two.key]})
  assert.throws(()=>second.begin(options('partial',one)))
  assert.throws(()=>second.begin(options('next',one,two)))
  const turn=second.begin(options('next',one))
  turn.onBegin(info(one))
  turn.finish()
  assert.deepEqual(second.history().attempted.sort(),[one.key,two.key].sort())
})

test('two connections cannot overlap even for disjoint work, and stale callbacks cannot affect a successor',t=>{
  const {open}=fixture(t),left=open(),right=open()
  const first=left.begin(options('first',one))
  assert.throws(()=>right.begin(options('second',two)),reconcile)
  first.onBegin(info(one))
  assert.throws(()=>right.begin(options('second',two)),reconcile)
  first.finish()
  const next=right.begin(options('second',two))
  assert.equal(first.allowed('alpha','https://api.example'),false)
  for(const f of [first.interrupt,first.finish,()=>first.onBegin(info(one)),()=>first.onStop(refusal)])
    assert.throws(f)
  assert.throws(()=>left.begin(options('third',three)),reconcile)
  next.onBegin(info(two))
  next.finish()
  assert.deepEqual(left.history(),{...empty,attempted:[one.key,two.key]})
})

test('abandoning a committed turn blocks resumption across reopens and new ids',t=>{
  const {open}=fixture(t),journal=open()
  const turn=journal.begin(options('uncertain',one,two))
  turn.onBegin(info(one))
  turn.onStop(refusal)
  journal.close()
  assert.equal(turn.allowed('beta','https://beta.example'),false)
  assert.throws(turn.interrupt)
  assert.throws(journal.history)
  for(let i=0;i<2;i++){
    const next=open()
    assert.deepEqual(next.history(),{attempted:[one.key],stoppedProviders:['alpha'],stoppedOrigins:['https://api.example']})
    assert.throws(()=>next.begin(options('uncertain',two)),reconcile)
    assert.throws(()=>next.begin(options('other',three)),reconcile)
    next.close()
  }
})

test('late and repeated stops remain independent of the latest key and never weaken existing holds',t=>{
  const {open}=fixture(t),journal=open()
  const turn=journal.begin(options('late',one,two,other))
  turn.onBegin(info(one))
  turn.onBegin(info(two))
  turn.onStop(refusal)
  turn.onStop({...refusal,origin:'https://api.example'})
  // collectRound starts even a board it subsequently skips as suspended.
  turn.onBegin(info(other))
  assert.equal(turn.allowed('alpha','https://second.example'),false)
  turn.onStop({...refusal,origin:'https://other.example'})
  turn.onStop({...refusal,provider:'beta'})
  turn.interrupt()
  const expected={attempted:[one.key,two.key,other.key].sort(),stoppedProviders:['alpha','beta'],
    stoppedOrigins:['https://api.example','https://other.example']}
  const prior=journal.history()
  prior.attempted.length=prior.stoppedOrigins.length=prior.stoppedProviders.length=0
  assert.deepEqual(open().history(),expected)
})

test('admission rechecks a stale plan after a rival commits during the input snapshot',t=>{
  for(const conflict of ['id','key','provider','origin']){
    const {open}=fixture(t),left=open(),right=open()
    const first={id:'race',digest,sources:[conflict==='origin'?shared:one,three]}
    let interleaved=false
    first.sources[1]=new Proxy(three,{getOwnPropertyDescriptor(target,name){
      if(name==='url'&&!interleaved){
        const winner=conflict==='provider'?other:conflict==='id'?two:one
        const turn=right.begin(options(conflict==='id'?'race':'winner',winner))
        turn.onBegin(info(winner))
        if(conflict==='provider'||conflict==='origin')turn.onStop(refusal)
        turn.finish()
        interleaved=true
      }
      return Reflect.getOwnPropertyDescriptor(target,name)
    }})
    assert.throws(()=>left.begin(first),/already|suspended/)
    assert.equal(interleaved,true)
    assert.equal(left.history().attempted.length,1)
    // The failed reservation must leave the entire losing plan untouched.
    left.begin(options(conflict==='id'?'fresh':'race',three)).interrupt()
  }
})

test('a concurrent history reader cannot prevent the attempt or refusal from being committed',t=>{
  const {open,file}=fixture(t),journal=open()
  const turn=journal.begin(options('writer',one))
  const observer=new DatabaseSync(file,{readOnly:true})
  try{
    observer.exec('BEGIN')
    const count=observer.prepare('SELECT count(*) AS n FROM attempts')
    assert.equal(count.get().n,0)
    turn.onBegin(info(one))
    turn.onStop(refusal)
    assert.equal(count.get().n,0)
    observer.exec('COMMIT')
    assert.equal(count.get().n,1)
    assert.equal(observer.prepare('SELECT count(*) AS n FROM stops').get().n,2)
    turn.finish()
  }finally{observer.close()}
})

test('an unavailable writer cannot admit a transport or silently release an unrecorded refusal',t=>{
  const {open,file}=fixture(t),journal=open(),observer=open(),lock=new DatabaseSync(file)
  try{
    const turn=journal.begin(options('blocked-writer',one,two))
    lock.exec('BEGIN IMMEDIATE')
    assert.throws(()=>turn.onBegin(info(one)))
    assert.deepEqual(observer.history(),empty)
    lock.exec('ROLLBACK')
    turn.onBegin(info(one))
    turn.onBegin(info(two))

    lock.exec('BEGIN IMMEDIATE')
    assert.throws(()=>turn.onStop(refusal))
    assert.equal(turn.allowed('beta','https://beta.example'),false)
    assert.throws(turn.interrupt)
    lock.exec('ROLLBACK')
    assert.throws(turn.finish)
    assert.throws(()=>observer.begin(options('never',three)),reconcile)
    // Draining may surface a second refusal after the failed checkpoint.
    turn.onStop({provider:'beta',origin:'https://beta.example'})
    turn.interrupt()
    assert.deepEqual(observer.history(),{attempted:[one.key,two.key],stoppedProviders:['alpha','beta'],
      stoppedOrigins:['https://api.example','https://beta.example']})
    observer.begin(options('never',three)).interrupt()
  }finally{lock.close()}
})

test('a failed attempt to persist either half of a stop cannot commit the other half',t=>{
  const {open,file}=fixture(t),journal=open(),observer=open(),lock=new DatabaseSync(file)
  try{
    const turn=journal.begin(options('atomic',one))
    turn.onBegin(info(one))
    lock.exec(`CREATE TRIGGER reject_origin BEFORE INSERT ON stops WHEN NEW.kind='origin'
      BEGIN SELECT RAISE(FAIL,'refusal storage unavailable'); END`)
    assert.throws(()=>turn.onStop(refusal))
    assert.deepEqual(observer.history(),{...empty,attempted:[one.key]})
    assert.throws(turn.interrupt)
    assert.throws(()=>observer.begin(options('other',three)),reconcile)
    lock.exec('DROP TRIGGER reject_origin')
    turn.interrupt()
    assert.deepEqual(observer.history(),{attempted:[one.key],stoppedProviders:['alpha'],
      stoppedOrigins:['https://api.example']})
  }finally{lock.close()}
})

test('invalid reservations never consume ids or keys and the exact 30-board boundary can finish',t=>{
  const {open}=fixture(t),journal=open()
  const base=options('valid',one)
  const invalid=opts=>assert.throws(()=>journal.begin(opts),{name:'TypeError',message:'Invalid provider journal input'})
  for(const record of [undefined,null,5,{},Object.create(base)])invalid(record)
  for(const id of [null,5,'','.','../turn','turn\n','a b','a@b','ñ','a'.repeat(65)])invalid({...base,id})
  for(const value of [null,'','f'.repeat(63),'A'.repeat(65),'z'.repeat(64),digest+'\n',Buffer.alloc(64)])
    invalid({...base,digest:value})
  const thirty=Array.from({length:30},(_,i)=>board('alpha','Tenant'+i))
  for(const sources of [null,{},[],Array(1),[null],[[]],[Object.create(one)],[one,one],[one,{...two,url:one.url}],
    [one,{...one,url:two.url}],[...thirty,two]])invalid({...base,sources})
  for(const key of [null,5,'','board\\nalpha\\n\\nOne','portal\nalpha\n\nOne','board\n\n\nOne',
    'board\nalpha\n\ntenant\n','board\nalpha\n\n','board\nalpha\nA B\nOne','board\nalpha\n\nA\0B',
    'board\nalpha\n\n\ud800','board\nalpha\n\nhttps://private.example/jobs/one','board\nalpha\n\nuser@host',
    'board\nalpha\n\n'+'t'.repeat(1024)])invalid(options('valid',one,{...two,key}))
  for(const url of [null,{},'','http://beta.example/Iris','https://user:pass@beta.example/Iris',
    two.url+'?token=hidden',two.url+'#fragment',two.url+'?',two.url+'#','https://beta.example:443/Iris',
    'https://beta.example/../Iris','https://tenant.home.arpa/Iris','https://localhost/Iris',
    'https://jobs.lever.co/iris/posting','https://beta.example/login/private','https://beta.example/%40secret'])
    invalid(options('valid',one,{...two,url}))
  assert.deepEqual(journal.history(),empty)
  journal.begin(base).interrupt()
  const {sources}=planProposalTurn(rows(thirty))
  const full=journal.begin({id:'A'.repeat(64),digest,sources})
  for(const source of sources.toReversed())full.onBegin(info(source))
  full.finish()
  assert.deepEqual(journal.history().attempted,thirty.map(s=>s.key).sort())
})

test('inherited data, getters, and later mutations cannot replace the admitted source',t=>{
  const {open}=fixture(t),journal=open()
  let calls=0
  const accessor={get(){calls++;throw Error('private-marker')}}
  const invalid={message:'Invalid provider journal input'}
  for(const name of ['id','digest','sources']){
    const bad=Object.defineProperty(options('test',one),name,accessor)
    assert.throws(()=>journal.begin(bad),invalid)
  }
  for(const name of ['key','url']){
    const bad=Object.defineProperty({...one},name,accessor)
    assert.throws(()=>journal.begin(options('test',bad)),invalid)
  }
  const proxy=new Proxy(one,{getOwnPropertyDescriptor(){throw Error('private-marker')}})
  assert.throws(()=>journal.begin(options('test',proxy)),invalid)
  const sources=[Object.defineProperty({...one},'channels',accessor)]
  const turn=journal.begin({id:'test',digest,sources})
  Object.assign(sources[0],two)
  sources.length=0
  assert.throws(()=>turn.onBegin(info(two)),invalid)
  assert.throws(()=>turn.onBegin(Object.defineProperty(info(one),'key',accessor)),invalid)
  turn.onBegin(info(one))
  assert.throws(()=>turn.onStop(Object.defineProperty({...refusal},'origin',accessor)),invalid)
  assert.equal(calls,0)
  turn.finish()
  assert.deepEqual(journal.history(),{...empty,attempted:[one.key]})
})

test('malformed provider and origin inputs cannot be authorized or retained',t=>{
  const {open}=fixture(t),journal=open()
  const turn=journal.begin(options('valid',one))
  turn.onBegin(info(one))
  for(const provider of [null,42,'','alpha\n','a@b','a/b','alpha ',{},'beta']){
    assert.equal(turn.allowed(provider,refusal.origin),false)
    assert.throws(()=>turn.onStop({...refusal,provider}),TypeError)
  }
  for(const origin of [null,1,'',{},'http://api.example','https://','https://.','https://api.example..',
    'https://@api.example','https://user:pass@api.example','https://api.example?','https://api.example#',
    'https://api.example/jobs/one','https://api.example//','https://api.example\n','https://api.example\\']){
    assert.equal(turn.allowed('alpha',origin),false)
    assert.throws(()=>turn.onStop({...refusal,origin}),TypeError)
  }
  assert.deepEqual(journal.history(),{...empty,attempted:[one.key]})
  turn.onStop({...refusal,origin:'HTTPS://API.example.:8443/'})
  turn.finish()
  assert.deepEqual(journal.history().stoppedOrigins,['https://api.example:8443'])
})

test('the journal contains no full paths, channels, response material or receipt metadata',t=>{
  const {dir,open}=fixture(t),journal=open()
  const marker='private-marker'
  const source={...one,url:one.url+'/'+marker,channels:[marker],ids:[marker]}
  const turn=journal.begin({...options('private-turn',source),metadata:marker})
  turn.onBegin({...info(one),url:source.url,receipt:marker})
  turn.onStop({...refusal,body:marker,headers:{authorization:marker},query:marker})
  turn.finish()
  const inspect=()=>{
    for(const name of readdirSync(dir)){
      const bytes=readFileSync(join(dir,name))
      for(const field of [marker,'https://boards.example','authorization'])assert.equal(bytes.includes(field),false)
    }
  }
  inspect()
  journal.close()
  inspect()
})

test('the operator must choose a dedicated durable file in an existing directory',t=>{
  const {dir,file}=fixture(t)
  for(const path of [null,{},'',' ',':memory:','file::memory:?cache=shared','https://api.example/journal',
    'invalid\0file',join(dir,'missing','journal.sqlite')])assert.throws(()=>openProviderJournal(path))
  assert.deepEqual(readdirSync(dir),[])
  const unrelated=new DatabaseSync(file)
  unrelated.exec('CREATE TABLE unrelated(n INTEGER); INSERT INTO unrelated VALUES(1)')
  assert.throws(()=>openProviderJournal(file),/Cannot open provider journal/)
  assert.equal(unrelated.prepare('SELECT n FROM unrelated').get().n,1)
  assert.equal(unrelated.prepare('SELECT count(*) AS n FROM sqlite_schema').get().n,1)
  unrelated.close()
})

// Keep the planner, collector, budget and endpoint policy real. Only this
// import resolves the registry boundaries to synthetic in-memory modules.
const accounts=[
  ['greenhouse','orchid','us','job-boards.greenhouse.io','boards-api.greenhouse.io'],
  ['lever','iris','us','jobs.lever.co','api.lever.co'],
  ['greenhouse','rose','us','job-boards.greenhouse.io','boards-api.greenhouse.io'],
  ['ashby','daisy','','jobs.ashbyhq.com','api.ashbyhq.com']
].map(([ats,tenant,region,host,api])=>({
  ...board(ats,tenant,host,region),ats,board:tenant,region:region||null,endpoint:'https://'+api+'/'+tenant
}))

async function withCollector(run){
  const fixture=new URL('../intake/provider-round.mjs?provider-journal-test',import.meta.url).href
  const modules=new Map([
    ['./registry.mjs',`const rows=`+JSON.stringify(accounts)+`
      export const registry=async()=>({candidate:url=>rows.find(r=>r.url===url)})`],
    ['./reader.mjs',`export const registryReader=async(root,{request})=>async(url,row,{signal})=>{
      await request(row.endpoint,{signal})
      return {key:row.key,url,cards:[{}]}
    }`],
    ['read-list.mjs','export const registryBoardKey=row=>row.key'],
    ['fetch.mjs',`export const networkTransport=()=>{throw Error('Unexpected raw transport')}
      export const parseRetryAfter=(seconds,at)=>at+Number(seconds)*1000`]
  ])
  const hooks=registerHooks({resolve(name,context,next){
    if(context.parentURL!==fixture)return next(name,context)
    const source=modules.get(name.startsWith('file:')?name.split('/').at(-1):name)
    if(!source)return next(name,context)
    return {shortCircuit:true,url:'data:text/javascript,'+encodeURIComponent(source)}
  }})
  try{
    const {collectRound}=await import(fixture)
    return await run(options=>collectRound({registryRoot:'synthetic-journal',maxRequests:30,
      policy:{requireCandidates(){},assertCurrent(){}},...options}))
  }finally{hooks.deregister()}
}

test('collectRound observes committed attempts before dispatch and commits a 200 refusal before continuing',async t=>{
  const {open}=fixture(t),journal=open(),observer=open()
  const plan=planProposalTurn(rows(accounts),journal.history())
  const turn=journal.begin({id:'complete',digest,sources:plan.sources})
  const calls=[],staged=[],recorded=[]
  const {summary,results}=await withCollector(collect=>collect({
    ...plan,...turn,
    request(endpoint){
      const {key}=accounts.find(row=>row.endpoint===endpoint)
      calls.push({key,started:observer.history().attempted.includes(key)})
      return new Response('synthetic',key===accounts[0].key?{headers:{'Retry-After':'90'}}:{})
    },
    onRequest(event){
      if(event.provider==='greenhouse')recorded.push(observer.history().stoppedOrigins)
    },
    onResult(info,data){if(data)staged.push(info.key)}
  }))
  turn.finish()
  assert.equal(summary.sent,3)
  assert.equal(summary.denied,1)
  assert.equal(calls.length,3)
  assert.ok(calls.every(call=>call.started))
  assert.ok(!calls.some(call=>call.key===accounts[2].key))
  assert.deepEqual(recorded,[['https://boards-api.greenhouse.io']])
  assert.deepEqual(staged.sort(),[accounts[1].key,accounts[3].key].sort())
  assert.equal(results.filter(r=>r.reason==='suspended').length,2)
  journal.close()
  const history=open().history()
  assert.deepEqual(history,{attempted:accounts.map(r=>r.key).sort(),stoppedProviders:['greenhouse'],
    stoppedOrigins:['https://boards-api.greenhouse.io']})
  assert.deepEqual(planProposalTurn(rows(accounts),history).sources,[])
})

test('collector aborts before transport on a failed begin and before staging on a failed stop',async t=>{
  const {file,open}=fixture(t),journal=open(),lock=new DatabaseSync(file)
  const plan=planProposalTurn(rows(accounts.slice(0,1)))
  let sent=0,staged=0
  try{
    await withCollector(async collect=>{
      for(const phase of ['attempt','stop']){
        const turn=journal.begin({id:phase,digest,sources:plan.sources})
        if(phase==='attempt')lock.exec('BEGIN IMMEDIATE')
        const reading=collect({...plan,...turn,onResult(){staged++},request(){
          sent++
          lock.exec('BEGIN IMMEDIATE')
          return new Response('',{status:403})
        }})
        await assert.rejects(reading,phase==='stop'?/Cannot persist provider stop/:{errcode:5})
        assert.equal(staged,0)
        assert.equal(sent,phase==='attempt'?0:1)
        lock.exec('ROLLBACK')
        turn.interrupt()
      }
    })
    assert.deepEqual(open().history(),{attempted:[accounts[0].key],stoppedProviders:['greenhouse'],
      stoppedOrigins:['https://boards-api.greenhouse.io']})
  }finally{lock.close()}
})

test('offline reconciliation preserves attempts, stops and used ids while releasing only the reviewed turn',t=>{
  const {file,open}=fixture(t),journal=open()
  const turn=journal.begin(options('orphan',one,two))
  turn.onBegin(info(one))
  turn.onStop(refusal)
  const before=journal.history()
  journal.close()

  const review=new DatabaseSync(file)
  try{
    review.exec('BEGIN IMMEDIATE')
    const update=review.prepare("UPDATE turns SET state='interrupted' WHERE state='active' AND id=? AND digest=?")
    assert.equal(update.run('orphan','f'.repeat(64)).changes,0)
    assert.equal(update.run('orphan',digest.toLowerCase()).changes,1)
    review.exec('COMMIT')
  }finally{review.close()}
  const next=open()
  assert.deepEqual(next.history(),before)
  assert.throws(()=>next.begin(options('orphan',two)))
  for(const source of [one,other,shared])assert.throws(()=>next.begin(options('fresh',source)))
  next.begin(options('fresh',two)).interrupt()
})

test('a silently skipped insert is not mistaken for a duplicate durable hold',t=>{
  const {open,file}=fixture(t),journal=open(),observer=open(),db=new DatabaseSync(file)
  try{
    const turn=journal.begin(options('ignored',one))
    turn.onBegin(info(one))
    db.exec(`CREATE TRIGGER skip_origin BEFORE INSERT ON stops WHEN NEW.kind='origin'
      BEGIN SELECT RAISE(IGNORE); END`)
    assert.throws(()=>turn.onStop(refusal))
    assert.deepEqual(observer.history(),{...empty,attempted:[one.key]})
    assert.throws(turn.finish)
    assert.throws(turn.interrupt)
    db.exec('DROP TRIGGER skip_origin')
    turn.interrupt()
    assert.deepEqual(observer.history(),{attempted:[one.key],stoppedProviders:['alpha'],
      stoppedOrigins:['https://api.example']})
  }finally{db.close()}
})

test('opening a damaged or incompatible journal must not recreate missing history',t=>{
  const {open,file}=fixture(t),journal=open()
  const turn=journal.begin(options('previous',one))
  turn.onBegin(info(one))
  turn.finish()
  journal.close()
  const db=new DatabaseSync(file)
  try{
    db.exec('PRAGMA user_version=2')
    assert.throws(open,/Cannot open provider journal/)
    assert.equal(db.prepare('PRAGMA user_version').get().user_version,2)
    db.exec('PRAGMA user_version=1; DROP TABLE stops')
    assert.throws(open,/Cannot open provider journal/)
    assert.equal(db.prepare('SELECT count(*) AS n FROM attempts').get().n,1)
    assert.equal(db.prepare("SELECT count(*) AS n FROM sqlite_schema WHERE name='stops'").get().n,0)
  }finally{db.close()}
})

test('reservation and settlement only succeed when the durable state changes',t=>{
  const {open,file}=fixture(t),journal=open(),observer=open(),db=new DatabaseSync(file)
  try{
    db.exec("CREATE TRIGGER skip_begin BEFORE INSERT ON turns BEGIN SELECT RAISE(IGNORE); END")
    assert.throws(()=>journal.begin(options('only',one)))
    db.exec('DROP TRIGGER skip_begin')
    const turn=journal.begin(options('only',one))
    turn.onBegin({key:one.key})
    db.exec("CREATE TRIGGER skip_end BEFORE UPDATE ON turns BEGIN SELECT RAISE(IGNORE); END")
    assert.throws(turn.finish)
    assert.throws(turn.interrupt)
    assert.throws(()=>observer.begin(options('next',two)),reconcile)
    db.exec('DROP TRIGGER skip_end')
    turn.finish()
    observer.begin(options('next',two)).interrupt()
  }finally{db.close()}
})
