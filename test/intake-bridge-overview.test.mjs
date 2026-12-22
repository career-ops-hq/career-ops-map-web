import {test} from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {readFileSync} from 'node:fs'
import {readOverview} from '../intake/bridge/overview.mjs'
import {execute} from '../intake/bridge/worker.mjs'

const schema=readFileSync(new URL('../intake/bridge/schema.sql',import.meta.url),'utf8')
const day=86400,lifetime=30*day,midnight=Date.UTC(2024,2,1)/1000,now=midnight+45296
const id=n=>n.toString(16).padStart(64,'0')
const proof={version:'synthetic-1',org:'c'.repeat(20),name:'Example',matches:2,countries:1,
  profile:{path:'/map/company/example',index:'/map-assets/'+'d'.repeat(24)+'-companies.json'}}
const empty={web:0,cli:0,links:0,catalog:0,pending:0,review:0,excluded:0,
  boards:0,ready:0,mcp:0,attempts:0,active:0}

// Use the worker to create real transitions in an in-memory copy of the
// schema. Only the overview runs under SQLite's read-only guard.
function harness(t){
  const db=new DatabaseSync(':memory:')
  t.after(()=>db.close())
  db.exec(schema)
  const d1={
    prepare(text){
      const stmt=db.prepare(text)
      let args=[]
      return {
        bind(...values){args=values;return this},
        first(){return stmt.get(...args)},
        run(){return {success:true,meta:stmt.run(...args)}},
        all(){return {success:true,results:stmt.all(...args),meta:{internal:true}}},
        exec(){return stmt.columns().length?this.all():this.run()}
      }
    },
    batch(statements){
      db.exec('BEGIN')
      try{
        const results=statements.map(stmt=>stmt.exec())
        db.exec('COMMIT')
        return results
      }catch(error){
        db.exec('ROLLBACK')
        throw error
      }
    }
  }
  async function call(op,body,at){
    const response=await execute(d1,op,body,at)
    assert.equal(response.status,200,op)
    return response.json()
  }
  async function read(at=now){
    const prepared=[],batches=[]
    db.exec('PRAGMA query_only=ON')
    try{
      const result=await readOverview({
        prepare(text){
          assert.match(text,/^SELECT\b/i)
          assert.doesNotMatch(text,/\b(lease|digest)\b/i)
          const stmt=d1.prepare(text)
          prepared.push(stmt)
          return stmt
        },
        async batch(statements){
          batches.push(statements)
          return d1.batch(statements)
        }
      },at)
      assert.deepEqual(batches,[prepared])
      return result
    }finally{
      db.exec('PRAGMA query_only=OFF')
    }
  }
  return {db,call,read}
}

test('empty data produces zero totals and empty lists in one read-only batch',async t=>{
  const {read}=harness(t)
  assert.deepEqual(await read(0),{at:0,totals:empty,days:[],leads:[],jobs:[]})
})

test('repeated receipts, mixed origins and aliases retain just one board and two independent acknowledgements',async t=>{
  const {call,read}=harness(t)
  const ref=id(1),alias=id(2),target=id(3),edition=id(4)
  await call('recover',{ref,channel:'catalog'},now-80)
  await call('receive',{ref,digest:id(11),channel:'web'},now-70)
  await call('receive',{ref,digest:id(12),channel:'cli'},now-60)
  await call('receive',{ref:alias,digest:id(13),channel:'web'},now-50)
  for(const link of [alias,ref])await call('route',{ref:link,target,decision:'eligible'},now-40)
  const {job}=await call('claim',{},now-35)
  await call('advance',{target,lease:job.lease,revision:1,state:'publishing'},now-30)
  await call('evidence',{target,revision:1,destination:'mcp',proof:edition},now-25)
  const publishing=await read(now-25)
  assert.equal(publishing.totals.ready,0)
  assert.equal(publishing.totals.mcp,1)
  assert.equal(publishing.jobs[0].map_proof,null)
  await call('evidence',{target,revision:1,destination:'map',proof},now-20)
  await call('receive',{ref,digest:id(14),channel:'web'},now-10)
  assert.deepEqual(await read(),{
    at:now,
    totals:{...empty,web:3,cli:1,links:2,catalog:1,boards:1,ready:1,mcp:1,attempts:1},
    days:[{day:'2024-03-01',web:3,cli:1}],
    leads:[
      {ref,received:now-80,human:1,catalog:1,decision:'eligible',target,web:2,cli:1,last:now-10},
      {ref:alias,received:now-50,human:1,catalog:0,decision:'eligible',target,web:1,cli:0,last:now-50}
    ],
    jobs:[{target,state:'ready',created:now-80,updated:now-20,attempts:1,revision:1,
      expires:null,map_proof:JSON.stringify(proof),mcp:1}]
  })
})

test('catalog, review, pending and excluded count links irrespective of board decisions',async t=>{
  const {call,read}=harness(t)
  await call('recover',{ref:id(1),channel:'inbox'},now-30)
  await call('recover',{ref:id(2),channel:'catalog'},now-20)
  await call('recover',{ref:id(2),channel:'catalog'},now-19)
  await call('receive',{ref:id(3),digest:id(30),channel:'cli',review:true},now-10)
  await call('recover',{ref:id(4),channel:'catalog'},now-5)
  await call('route',{ref:id(4),decision:'excluded',target:null},now-4)
  for(const target of [id(50),id(51)])await call('withdraw',{target},now-2)
  const {totals,leads,jobs}=await read()
  assert.deepEqual(totals,{...empty,cli:1,links:4,catalog:2,pending:2,review:1,excluded:1,boards:2})
  assert.deepEqual(leads.map(l=>[l.last,l.web,l.cli]),[[now-5,0,0],[now-10,0,1],[now-20,0,0],[now-30,0,0]])
  assert.deepEqual(jobs.map(j=>j.state),['excluded','excluded'])
})

test('expiry is strict, including before pruning, and last falls back to received without receipts',async t=>{
  const {call,read}=harness(t)
  const ref=id(1),received=now-lifetime-100
  await call('recover',{ref,channel:'inbox'},received)
  await call('receive',{ref,digest:id(2),channel:'web'},now-lifetime-1)
  await call('receive',{ref,digest:id(3),channel:'cli'},now-lifetime)
  const before=await read(now-1)
  assert.deepEqual(before.totals,{...empty,links:1,pending:1,cli:1})
  const expired=await read()
  assert.deepEqual(expired.totals,{...empty,links:1,pending:1})
  assert.deepEqual(expired.days,[])
  assert.deepEqual(expired.leads,[{ref,received,human:1,catalog:0,decision:'pending',target:null,
    web:0,cli:0,last:now-lifetime}])
  assert.deepEqual(await call('expire',{},now),{removed:2})
  const pruned=await read()
  assert.deepEqual(pruned.totals,expired.totals)
  assert.equal(pruned.leads[0].last,received)
})

test('rolling live totals can span 31 UTC dates while the chart includes only today and the previous 29',async t=>{
  const {call,read}=harness(t)
  const ref=id(1)
  await call('receive',{ref,digest:id(2),channel:'web'},now-lifetime+1)
  const days=[]
  for(let i=29;i>=0;i--){
    const time=midnight-i*day
    await call('receive',{ref,digest:id(100+i),channel:'cli'},time)
    days.push({day:new Date(time*1000).toISOString().slice(0,10),web:0,cli:1})
  }
  await call('receive',{ref,digest:id(3),channel:'web'},midnight-1)
  await call('receive',{ref,digest:id(4),channel:'web'},now)
  days[28].web=days[29].web=1
  const live=await read()
  assert.deepEqual(live.days,days)
  assert.equal(live.days[0].day,'2024-02-01')
  assert.equal(live.days[28].day,'2024-02-29')
  assert.deepEqual(live.totals,{...empty,web:3,cli:30,links:1,pending:1})
  assert.deepEqual([live.leads[0].web,live.leads[0].cli,live.leads[0].last],[3,30,now])
  const next=await read(now+1)
  assert.deepEqual(next.days,days)
  assert.equal(next.totals.web,2)
})

test('a live reservation, a waiting retry and a paused job remain distinguishable without exposing a lease',async t=>{
  const {call,read}=harness(t)
  const ref=id(1),target=id(2)
  await call('recover',{ref,channel:'catalog'},now-300)
  await call('route',{ref,target,decision:'eligible'},now-200)
  const {job}=await call('claim',{},now-120)
  const live=await read(now-1)
  assert.deepEqual(live.totals,{...empty,links:1,catalog:1,boards:1,attempts:1,active:1})
  assert.deepEqual(live.jobs,[{target,state:'finding',created:now-300,updated:now-120,
    attempts:1,revision:1,expires:now,map_proof:null,mcp:0}])
  assert.ok(!JSON.stringify(live).includes(job.lease))
  const waiting=await read()
  assert.equal(waiting.totals.active,0)
  assert.deepEqual(waiting.jobs,live.jobs)
  await call('claim',{},now)
  const retry=await read()
  assert.equal(retry.totals.attempts,2)
  assert.equal(retry.totals.active,1)
  await call('claim',{},now+120)
  assert.equal((await call('claim',{},now+240)).job,null)
  const paused=await read(now+240)
  assert.equal(paused.totals.active,0)
  assert.equal(paused.totals.attempts,3)
  assert.equal(paused.jobs[0].state,'paused')
  assert.equal(paused.jobs[0].expires,null)
})

test('latest 100 by last submission and update break ties by ID, without truncating totals',async t=>{
  const {db,read}=harness(t)
  const board=db.prepare(`INSERT INTO work(target,state,priority,created,updated,attempts,revision,
    map_proof,mcp_edition,lease,expires) VALUES(?,?,0,?,?,?,?,?,?,?,?)`)
  const lead=db.prepare(`INSERT INTO leads(ref,received,human,catalog,decision,target)
    VALUES(?,?,1,?,'eligible',?)`)
  const receipt=db.prepare('INSERT INTO receipts(digest,ref,channel,expires) VALUES(?,?,?,?)')
  // Reverse insertion order. The oldest link is resubmitted and a different
  // old board becomes the most recently updated. Rows 100-102 miss both lists.
  for(let i=105;i>=1;i--){
    const target=id(1000+i),received=i>=104?now-600:now-300
    const state=i===100?'ready':i===101?'publishing':i===102?'checking':'review'
    board.run(target,state,received,i===105?now-1:now-100,i===105?3:1,i===105?2:1,
      i===100?JSON.stringify(proof):null,i===101?id(2001):null,i===102?id(2002):null,i===102?now+1:null)
    lead.run(id(i),received,+(i===100),target)
  }
  receipt.run(id(3001),id(104),'web',now-1+lifetime)
  receipt.run(id(3002),id(100),'cli',now-300+lifetime)
  const snapshot=await read()
  assert.deepEqual(snapshot.totals,{...empty,web:1,cli:1,links:105,catalog:1,boards:105,
    ready:1,mcp:1,attempts:107,active:1})
  assert.deepEqual(snapshot.days,[{day:'2024-03-01',web:1,cli:1}])
  const ties=Array.from({length:99},(_,i)=>i+1)
  assert.deepEqual(snapshot.leads.map(l=>l.ref),[104,...ties].map(id))
  assert.deepEqual(snapshot.jobs.map(j=>j.target),[105,...ties].map(i=>id(1000+i)))
  assert.equal(snapshot.jobs[0].revision,2)
  assert.equal(snapshot.leads[0].last,now-1)
  assert.deepEqual(await read(),snapshot)
})

test('Map readiness alone never implies an MCP acknowledgement and only approved columns cross the boundary',async t=>{
  const {db,read}=harness(t)
  const target=id(10),published=JSON.stringify(proof,null,2)
  db.prepare(`INSERT INTO work(target,state,priority,created,updated,map_proof)
    VALUES(?,'ready',1,?,?,?)`).run(target,now-5,now,published)
  const snapshot=await read()
  assert.deepEqual(snapshot.totals,{...empty,boards:1,ready:1})
  assert.deepEqual(snapshot.jobs,[{target,state:'ready',created:now-5,updated:now,attempts:0,
    revision:1,expires:null,map_proof:published,mcp:0}])
  assert.doesNotMatch(JSON.stringify(snapshot),/lease|digest|priority|mcp_edition|internal|https?:/i)
})

test('invalid clocks and incomplete or failed batches never return a partial snapshot or a private diagnostic',async()=>{
  for(const time of [undefined,null,NaN,Infinity,0.5,String(now)])
    await assert.rejects(readOverview(null,time),TypeError)
  const privateMessage='private-adapter-diagnostic'
  const prepare=()=>({bind(){return this}})
  for(const batch of [
    async()=>{throw Error(privateMessage)},
    async()=>[{success:false,error:privateMessage}],
    async statements=>statements.map(()=>({results:[]}))
  ]){
    await assert.rejects(readOverview({prepare,batch},now),error=>{
      assert.equal(error.message,'Unable to read overview')
      assert.equal(error.cause,undefined)
      assert.ok(!error.stack.includes(privateMessage))
      return true
    })
  }
})
