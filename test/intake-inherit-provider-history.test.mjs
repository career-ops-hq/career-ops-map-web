import {test} from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {registerHooks} from 'node:module'
import {copyFileSync,linkSync,lstatSync,mkdirSync,mkdtempSync,readdirSync,readFileSync,readlinkSync,realpathSync,
  renameSync,rmSync,symlinkSync,writeFileSync} from 'node:fs'
import {join,sep} from 'node:path'
import {tmpdir} from 'node:os'
import {pathToFileURL} from 'node:url'
import {openProviderJournal} from '../intake/provider-journal.mjs'
import {performTurn} from '../intake/operator-turn.mjs'
import {inheritProviderHistory} from '../intake/inherit-provider-history.mjs'

const digest='ab'.repeat(32)
const board=(provider,tenant,host=provider.toLowerCase()+'.example',region='')=>({
  key:['board',provider,region,tenant].join('\n'),url:'https://'+host+'/'+encodeURIComponent(tenant)
})
const alpha=board('AlPhA','Ágora','boards.example','eu'),beta=board('beta','Iris')
const gamma=board('gamma','Rose'),fresh=board('new','Camellia')
const paused=board('alpha','Elsewhere','other.example','us')
const shared=board('other','Daisy','api.example')
const hold={provider:'ALPHA',origin:'HTTPS://API.example.:443/'}
const empty={turns:0,attempts:0,stoppedProviders:0,stoppedOrigins:0}

function fixture(t){
  // SQLite reports the resolved location even when TMPDIR is an alias.
  const dir=realpathSync.native(mkdtempSync(join(tmpdir(),'inherit-private-')))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const file=name=>join(dir,name)
  return {dir,file,a:file('first #?%.sqlite'),b:file('second.sqlite'),target:file('next.sqlite')}
}

function journal(file,run){
  const log=openProviderJournal(file)
  try{return run(log)}finally{log.close()}
}

function record(file,id,sources,stops=[],seal=digest){
  journal(file,log=>{
    const turn=log.begin({id,digest:seal,sources})
    for(const {key} of sources)turn.onBegin({key})
    for(const stop of stops)turn.onStop(stop)
    turn.finish()
  })
}

function edit(file,sql){
  const db=new DatabaseSync(file)
  try{db.exec(sql)}finally{db.close()}
}

// Inspect a closed fixture without creating SQLite sidecars in its directory.
function rows(file){
  const db=new DatabaseSync(pathToFileURL(file).href+'?immutable=1',{readOnly:true})
  try{
    assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check,'ok')
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[])
    return {
      turns:db.prepare('SELECT * FROM turns ORDER BY id').all(),
      attempts:db.prepare('SELECT * FROM attempts ORDER BY key').all(),
      stops:db.prepare('SELECT * FROM stops ORDER BY kind,value').all()
    }
  }finally{db.close()}
}

function inventory(dir){
  return readdirSync(dir).sort().map(name=>{
    const file=join(dir,name),s=lstatSync(file,{bigint:true})
    const data=s.isFile()?readFileSync(file):s.isSymbolicLink()?readlinkSync(file):inventory(file)
    return [name,s.ino,s.mode,s.ctimeNs,data]
  })
}

function rejected(dir,options){
  const before=inventory(dir)
  assert.throws(()=>inheritProviderHistory(options),error=>{
    assert(!error.message.includes(dir))
    assert(!error.message.includes('private-marker'))
    return true
  })
  assert.deepEqual(inventory(dir),before)
}

test('inherit the exact finished rows, deduplicate identical turns and union independent stops',t=>{
  const {dir,a,b,target,file}=fixture(t)
  record(a,'T.1',[alpha,beta],[hold,{...hold,origin:'https://second.example:8443'}],digest.toUpperCase())
  record(b,'T.1',[beta,alpha],[hold,{...hold,provider:'beta'}])
  record(b,'t.2',[gamma])
  const before=inventory(dir),first=rows(a),second=rows(b)
  const expected={turns:2,attempts:3,stoppedProviders:2,stoppedOrigins:2}
  assert.deepEqual(inheritProviderHistory({target,parents:[a,b]}),expected)
  assert.deepEqual(inventory(dir).filter(([name])=>name!=='next.sqlite'),before)
  assert.equal(lstatSync(target).mode&0o777,0o600)
  assert.equal(lstatSync(target).nlink,1)
  const merged=rows(target)
  assert.deepEqual(merged.turns,second.turns)
  assert.deepEqual(merged.attempts,second.attempts)
  assert.deepEqual(merged.stops,[first.stops[0],first.stops[1],first.stops[2],second.stops.at(-1)])
  const history={attempted:[alpha.key,beta.key,gamma.key],stoppedProviders:['alpha','beta'],
    stoppedOrigins:['https://api.example','https://second.example:8443']}
  for(let i=0;i<2;i++)journal(target,log=>{
    assert.deepEqual(log.history(),history)
    assert.throws(()=>log.begin({id:'T.1',digest,sources:[fresh]}),/already used/)
    for(const source of [gamma,paused,shared])
      assert.throws(()=>log.begin({id:'next',digest,sources:[source]}),/attempted|suspended/)
  })
  const next=file('again.sqlite')
  assert.deepEqual(inheritProviderHistory({target:next,parents:[b,a,target,a]}),expected)
  assert.deepEqual(rows(next),merged)
})

test('one empty MAPJ and eight closed parents, including a full turn, need no invented reservations',t=>{
  const {file,a,target}=fixture(t)
  journal(a,log=>assert.deepEqual(log.history().attempted,[]))
  assert.deepEqual(inheritProviderHistory({target,parents:[a]}),empty)
  assert.deepEqual(rows(target),rows(a))
  const parents=Array.from({length:8},(_,i)=>{
    const parent=file('parent-'+i)
    record(parent,'A'.repeat(63)+i,Array.from({length:i?1:30},(_,j)=>board('sample','T'+i+'-'+j)))
    return parent
  })
  const out=file('complete.sqlite')
  assert.deepEqual(inheritProviderHistory({target:out,parents}),{...empty,turns:8,attempts:37})
  assert.equal(journal(out,log=>log.history().attempted.length),37)
})

test('preserve distinct Unicode spellings and the exact normalized origins saved by the journal',t=>{
  const {a,b,target}=fixture(t)
  const other=board('AlPhA','A\u0301gora','boards.example','eu')
  const origin='https://'+'ø.'.repeat(64)+'example'
  record(a,'case',[alpha],[{...hold,origin}])
  record(b,'CASE',[other],[{...hold,origin:'https://[::1]:8443/'}])
  const before=journal(a,log=>log.history())
  assert(before.stoppedOrigins[0].length>512)
  assert.equal(alpha.key.normalize(),other.key.normalize())
  assert.deepEqual(inheritProviderHistory({target,parents:[a,b]}),
    {turns:2,attempts:2,stoppedProviders:1,stoppedOrigins:2})
  assert.deepEqual(journal(target,log=>log.history()),{
    attempted:[other.key,alpha.key],stoppedProviders:['alpha'],
    stoppedOrigins:['https://[::1]:8443',...before.stoppedOrigins]
  })
})

test('a same-name turn must have the same digest, planned count and exact key set',t=>{
  const {dir,a,target,file}=fixture(t)
  record(a,'same',[alpha,beta])
  for(const [name,id,sources,seal] of [
    ['digest','same',[alpha,beta],'0'.repeat(64)],['planned','same',[alpha]],
    ['keys','same',[alpha,gamma]],['disjoint','same',[gamma,fresh]],['owner','other',[beta]]
  ]){
    const b=file(name+'.sqlite')
    record(b,id,sources,[],seal)
    for(const parents of [[a,b],[b,a]])rejected(dir,{target,parents})
  }
})

test('a complete parent cannot conceal an active, interrupted or incomplete copy',t=>{
  const {dir,a,b,target,file}=fixture(t)
  record(a,'same',[alpha,beta])
  for(const state of ['active','interrupted']){
    const bad=file(state)
    journal(bad,log=>{
      const turn=log.begin({id:'same',digest,sources:[alpha,beta]})
      turn.onBegin(alpha)
      turn.onBegin(beta)
      if(state==='interrupted')turn.interrupt()
    })
    rejected(dir,{target,parents:[bad]})
    rejected(dir,{target,parents:[a,bad]})
  }
  for(const sql of ['DELETE FROM attempts WHERE rowid=1','DELETE FROM attempts',
    'UPDATE turns SET planned=1','PRAGMA foreign_keys=OFF; DELETE FROM turns']){
    copyFileSync(a,b)
    edit(b,sql)
    rejected(dir,{target,parents:[a,b]})
  }
})

test('reject invalid options and local paths without evaluating getters or following file aliases',t=>{
  const {dir,a,file,target}=fixture(t)
  record(a,'original',[alpha])
  const plan={target,parents:[a]},bad=[null,undefined,1,'',{},'relative.sqlite','file:///db',
    ':memory:','https://private-marker.example/x','//private-marker.example/db',
    a+'\0',a+'\ud800',dir,dir+'/',file('missing/f')]
  let calls=0
  const get=()=>{calls++;return a}
  const accessor=(obj,k)=>Object.defineProperty(obj,k,{get,enumerable:true})
  const inherited=Array(1)
  Object.setPrototypeOf(inherited,[a])
  for(const options of [null,undefined,0,{},[],Object.create(plan),{...plan,extra:true},
    accessor({...plan},'parents'),accessor({...plan},'target'),
    ...[null,1,new Set([a]),a,[],Array(9).fill(a),Array(1),inherited,accessor([a],0),
      new Proxy([a],{getOwnPropertyDescriptor(){throw Error('private-marker')}})].map(parents=>({target,parents})),
    ...bad.flatMap(path=>[{target,parents:[path]},{target:path,parents:[a]}])
  ])rejected(dir,options)
  assert.equal(calls,0)
  const alias=file('alias')
  symlinkSync(a,alias)
  rejected(dir,{target,parents:[alias]})
  rmSync(alias)
  linkSync(a,alias)
  for(const p of [alias,a])rejected(dir,{target,parents:[p]})
})

test('occupied targets, dangling links and auxiliary names are never reused, even for empty files',t=>{
  const {dir,a,target,file}=fixture(t)
  record(a,'original',[alpha])
  for(const suffix of ['','-wal','-shm','-journal']){
    rejected(dir,{target:a+suffix,parents:[a]})
    const path=target+suffix
    for(const create of [
      ()=>writeFileSync(path,''),()=>writeFileSync(path,'private-marker'),
      ()=>mkdirSync(path),()=>symlinkSync(file('absent'),path),()=>symlinkSync(a,path)
    ]){
      create()
      rejected(dir,{target,parents:[a]})
      rmSync(path,{recursive:true})
    }
  }
})

test('a live WAL can hide committed attempts and stops from an immutable reader',t=>{
  const {dir,a,target}=fixture(t)
  journal(a,()=>{})
  journal(a,log=>{
    const turn=log.begin({id:'recent',digest,sources:[alpha]})
    turn.onBegin(alpha)
    turn.onStop(hold)
    turn.finish()
    assert.equal(log.history().attempted.length,1)
    assert.equal(rows(a).attempts.length,0)
    assert(lstatSync(a+'-wal').size>0)
    rejected(dir,{target,parents:[a]})
  })
  // On a closed WAL database an ordinary read-only inspection can leave
  // zero frames and a shared memory file. Neither may be modified.
  const reader=new DatabaseSync(a,{readOnly:true})
  try{assert.equal(reader.prepare('SELECT count(*) AS n FROM attempts').get().n,1)}
  finally{reader.close()}
  const before=inventory(dir)
  assert.deepEqual(inheritProviderHistory({target,parents:[a]}),
    {turns:1,attempts:1,stoppedProviders:1,stoppedOrigins:1})
  assert.deepEqual(rows(target),rows(a))
  assert.deepEqual(inventory(dir).filter(([name])=>name!=='next.sqlite'),before)
})

test('pending recovery, stray shared memory and linked auxiliaries leave no destination',t=>{
  const {dir,a,target}=fixture(t)
  record(a,'one',[alpha])
  for(const suffix of ['-wal','-journal','-shm']){
    const path=a+suffix
    writeFileSync(path,'private-marker')
    rejected(dir,{target,parents:[a]})
    rmSync(path)
    symlinkSync(target,path)
    rejected(dir,{target,parents:[a]})
    rmSync(path)
  }
})

test('a MAPJ tag alone cannot validate a foreign, corrupt or incompatible database',t=>{
  const {dir,a,b,target}=fixture(t)
  record(a,'original',[alpha],[hold])
  // Corrupt an unused index without making the finished rows unreadable.
  const db=new DatabaseSync(pathToFileURL(a).href+'?immutable=1',{readOnly:true})
  const damaged=readFileSync(a)
  try{
    const {rootpage}=db.prepare("SELECT rootpage FROM sqlite_schema WHERE name='single_active_turn'").get()
    const {page_size}=db.prepare('PRAGMA page_size').get()
    damaged[(rootpage-1)*page_size]=0
  }finally{db.close()}
  for(const bytes of [Buffer.alloc(0),Buffer.from('private-marker'),readFileSync(a).subarray(0,200),
    damaged,Buffer.concat([readFileSync(a),Buffer.of(0)])]){
    writeFileSync(b,bytes)
    rejected(dir,{target,parents:[a,b]})
  }
  rmSync(b)
  edit(b,'PRAGMA application_id=1296126026; PRAGMA user_version=1; CREATE TABLE unrelated(marker)')
  rejected(dir,{target,parents:[a,b]})
  for(const sql of ['PRAGMA application_id=0','PRAGMA user_version=2','DROP TABLE stops',
    'DROP INDEX single_active_turn','ALTER TABLE attempts ADD COLUMN extra TEXT',
    'CREATE TRIGGER skip_stop BEFORE INSERT ON stops BEGIN SELECT RAISE(IGNORE); END',
    'PRAGMA ignore_check_constraints=ON; UPDATE turns SET planned=31']){
    copyFileSync(a,b)
    edit(b,sql)
    rejected(dir,{target,parents:[a,b]})
  }
})

test('reject malformed durable tokens, noncanonical holds and invalid UTF-8 before union',t=>{
  const {dir,a,b,target}=fixture(t)
  record(a,'original',[alpha],[hold])
  for(const sql of [
    "PRAGMA foreign_keys=OFF; UPDATE turns SET id='bad id'; UPDATE attempts SET turn_id='bad id'",
    "UPDATE turns SET digest='private-marker'","UPDATE turns SET digest=upper(digest)",
    "UPDATE attempts SET key='board'||char(10)||'alpha'||char(10,10)||'user@host'",
    "UPDATE attempts SET key='board'||char(10)||'alpha'||char(10,10)||'x'||char(0)",
    "UPDATE attempts SET key='board'||char(10)||'alpha'||char(10,10)||cast(x'ff' as text)",
    "UPDATE attempts SET key='board'||char(10)||'bad+token'||char(10,10)||'x'",
    "UPDATE attempts SET key=key||hex(zeroblob(512))",
    "UPDATE stops SET value='AlPhA' WHERE kind='provider'",
    "UPDATE stops SET value='bad token' WHERE kind='provider'",
    ...['http://api.example','https://private-marker@api.example','https://api.example/',
      'https://api.example.','https://api.example:443','https://api.example?x'].map(
      value=>`UPDATE stops SET value='${value}' WHERE kind='origin'`)
  ]){
    copyFileSync(a,b)
    edit(b,sql)
    rejected(dir,{target,parents:[b]})
  }
})

test('a replaced parent, late WAL or newly occupied target stops publication after the read',t=>{
  const {dir,a,file,target}=fixture(t)
  record(a,'original',[alpha],[hold])
  const close=DatabaseSync.prototype.close
  let afterRead
  t.mock.method(DatabaseSync.prototype,'close',function(){
    const path=this.location()
    close.call(this)
    if(path===a&&afterRead)afterRead()
  })
  for(const path of [a,a+'-wal',target+'-wal',target]){
    let injected=false
    afterRead=()=>{
      if(path===a){
        const replacement=file('copy')
        copyFileSync(a,replacement)
        renameSync(replacement,a)
      }else writeFileSync(path,'private-marker',{flag:'wx'})
      injected=true
    }
    assert.throws(()=>inheritProviderHistory({target,parents:[a]}))
    assert(injected)
    if(path!==a){
      assert.equal(readFileSync(path,'utf8'),'private-marker')
      rmSync(path)
    }
    assert.deepEqual(readdirSync(dir),['first #?%.sqlite'])
  }
})

test('the closed output alone must still contain the committed union',t=>{
  const {dir,a,b,target}=fixture(t)
  record(a,'turn',[alpha],[hold])
  journal(b,()=>{})
  const close=DatabaseSync.prototype.close
  let replaced=false
  t.mock.method(DatabaseSync.prototype,'close',function(){
    const path=this.location()
    const swap=path?.startsWith(dir+sep)&&path!==a&&path!==b&&!replaced&&this.prepare('SELECT 1 FROM turns').get()
    close.call(this)
    if(swap){
      copyFileSync(b,path)
      replaced=true
    }
  })
  rejected(dir,{target,parents:[a]})
  assert(replaced)
})

test('only the exclusive link commits a handoff, even with a late contender or cleanup error',async t=>{
  const {dir,a,target,file}=fixture(t)
  record(a,'original',[alpha])
  const entry=new URL('../intake/inherit-provider-history.mjs?commit-test',import.meta.url).href
  const source=`export * from 'node:fs'
    import {linkSync as link,rmSync as remove,writeFileSync} from 'node:fs'
    export function linkSync(from,to){
      if(to.endsWith('race.sqlite'))writeFileSync(to,'other writer',{flag:'wx'})
      link(from,to)
    }
    export function rmSync(...args){
      remove(...args)
      throw Error('late cleanup error')
    }`
  const hooks=registerHooks({resolve(name,context,next){
    if(name!=='node:fs'||context.parentURL!==entry)return next(name,context)
    return {shortCircuit:true,url:'data:text/javascript,'+encodeURIComponent(source)}
  }})
  try{
    const {inheritProviderHistory:publish}=await import(entry)
    const race=file('race.sqlite')
    assert.throws(()=>publish({target:race,parents:[a]}))
    assert.equal(readFileSync(race,'utf8'),'other writer')
    assert.deepEqual(publish({target,parents:[a]}),{...empty,turns:1,attempts:1})
    assert.deepEqual(rows(target),rows(a))
    assert.equal(readdirSync(dir).length,3)
  }finally{hooks.deregister()}
})

// Use the operator, collector, budget and endpoint policy unchanged. Supply
// in-memory registry adapters only to this instance of the collector.
async function withCollector(accounts,run){
  const entry=new URL('../intake/provider-round.mjs?inherited-history',import.meta.url).href
  const substitutes=new Map([
    ['./registry.mjs',`const entries=`+JSON.stringify(accounts)+`
      export const registry=async()=>({candidate:url=>entries.find(row=>row.url===url)})`],
    ['./reader.mjs',`export const registryReader=async(root,{request})=>async(url,row,{signal})=>{
      await request(row.endpoint,{signal})
      return {key:row.key,url,cards:[{id:'sample'}]}
    }`],
    ['read-list.mjs','export const registryBoardKey=row=>row.key'],
    ['fetch.mjs',`export const networkTransport=()=>{throw Error('Unexpected raw transport')}
      export const parseRetryAfter=()=>null`]
  ])
  const hooks=registerHooks({resolve(name,context,next){
    if(context.parentURL!==entry)return next(name,context)
    const source=substitutes.get(name.startsWith('file:')?name.split('/').at(-1):name)
    return source?{shortCircuit:true,url:'data:text/javascript,'+encodeURIComponent(source)}:next(name,context)
  }})
  try{await run((await import(entry)).collectRound)}finally{hooks.deregister()}
}

test('the next operator batch skips old work, honors inherited API holds and commits its own stops',async t=>{
  const {dir,a,b,target,file}=fixture(t)
  record(a,'first',[alpha],[hold,{...hold,origin:'https://api.lever.co'}])
  record(b,'second',[gamma])
  inheritProviderHistory({target,parents:[a,b]})
  const accounts=[
    ['lever','iris','us','jobs.lever.co','api.lever.co'],
    ['greenhouse','rose','us','job-boards.greenhouse.io','boards-api.greenhouse.io'],
    ['ashby','daisy','','jobs.ashbyhq.com','api.ashbyhq.com']
  ].map(([ats,tenant,region,host,api])=>({
    ...board(ats,tenant,host,region),ats,board:tenant,region:region||null,endpoint:'https://'+api+'/'+tenant
  }))
  const issuedAt=new Date().toISOString()
  const queue=[alpha,gamma,paused,shared,...accounts].map(({key,url},n)=>({
    id:'sample-'+n,key,url,decision:'eligible',channel:'web',receivedAt:issuedAt
  }))
  const input={id:'third',base:'c'.repeat(64),issuedAt,rows:queue,present:[],limit:10,maxRequests:8}
  const policy={snapshot:{revision:1},assertCurrent(){},async requireCandidates(){}}
  const requests=[]
  const options={input,policy,existing:()=>[],registryRoot:dir,output:dir}
  await withCollector(accounts,async collectRound=>{
    const log=openProviderJournal(target)
    try{
      const opts={...options,journal:log,collect:plan=>collectRound({...plan,request(endpoint){
        const account=accounts.find(a=>a.endpoint===endpoint)
        requests.push({ats:account.ats,reserved:log.history().attempted.includes(account.key)})
        return new Response('synthetic',{status:account.ats==='ashby'?429:200})
      }})}
      const planned=await performTurn(opts)
      assert.equal(planned.selected,3)
      assert.equal(planned.excluded,4)
      assert.deepEqual(requests,[])
      const report=await performTurn({...opts,approval:planned.signature})
      assert.equal(report.state,'awaiting-review')
      assert.equal(report.sent,2)
      assert.equal(report.read,1)
      assert.deepEqual(requests.map(r=>r.ats).sort(),['ashby','greenhouse'])
      assert(requests.every(r=>r.reserved))
      const review=JSON.parse(readFileSync(file('third/review.json'))).review
      assert.equal(review.find(r=>r.key===accounts[0].key).reason,'suspended')
    }finally{log.close()}
  })
  const log=openProviderJournal(target)
  try{
    assert.deepEqual(log.history(),{
      attempted:[alpha.key,gamma.key,...accounts.map(row=>row.key)].sort(),
      stoppedProviders:['alpha','ashby'],
      stoppedOrigins:['https://api.ashbyhq.com','https://api.example','https://api.lever.co']
    })
    const next=await performTurn({...options,journal:log,input:{...input,id:'fourth',base:'d'.repeat(64)}})
    assert.equal(next.selected,0)
    assert.equal(next.excluded,queue.length)
  }finally{log.close()}
  const next=file('fourth.sqlite')
  assert.deepEqual(inheritProviderHistory({target:next,parents:[a,b,target]}),
    {turns:3,attempts:5,stoppedProviders:2,stoppedOrigins:3})
  assert.deepEqual(rows(next),rows(target))
})
