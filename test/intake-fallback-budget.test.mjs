import assert from 'node:assert/strict'
import {mkdtempSync,readFileSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {test} from 'node:test'
import {openFallbackBudget} from '../intake/fallback-budget.mjs'
import {planSourceFallback} from '../intake/source-fallback.mjs'

const key=n=>n.toString(16).padStart(64,'0')
const row=(n,state='no-link',approved=true)=>({fingerprint:key(n),state,approved})
const policy=changes=>({budgetMicros:10,maxRequests:3,prices:{treg:3,firecrawl:7},...changes})
const totals=(pending=0,billedMicros=0,reservedMicros=0,requests=0)=>
  ({pending,billedMicros,reservedMicros,requests})
const expected=(rows,limits=policy(),used=[])=>planSourceFallback(rows,{...limits,used})

function fixture(t){
  const dir=mkdtempSync(join(tmpdir(),'fallback-budget-'))
  const file=join(dir,'private.sqlite')
  const handles=[]
  t.after(()=>{
    try{for(const handle of handles)handle.close()}
    finally{rmSync(dir,{recursive:true,force:true})}
  })
  function open(limits=policy()){
    const handle=openFallbackBudget(file,limits)
    handles.push(handle)
    return handle
  }
  function inspect(run){
    const db=new DatabaseSync(file)
    try{return run(db)}finally{db.close()}
  }
  return {file,open,inspect}
}

function rejects(run){
  assert.throws(run,error=>{
    assert(error instanceof Error)
    assert.equal(error.message,'Fallback budget operation failed')
    assert.equal(error.stack,error.toString())
    assert.equal(error.cause,undefined)
    assert.deepEqual(Object.keys(error),[])
    return true
  })
}

test('two handles share one ceiling and one attempt per fingerprint across providers and restarts',t=>{
  const {open}=fixture(t)
  const first=open(),second=open()
  assert.deepEqual(first.totals(),totals())
  const rows=[row(1,'dynamic'),row(1,'dynamic'),row(2)]
  assert.deepEqual(first.reserve(rows),expected(rows))
  assert.deepEqual(second.totals(),totals(2,0,10,2))
  const replay=[row(1),row(2,'dynamic'),row(3)]
  assert.deepEqual(second.reserve(replay),expected(replay,
    policy({budgetMicros:0,maxRequests:1}),[key(1),key(2)]))
  first.close()
  second.close()
  const restarted=open()
  assert.deepEqual(restarted.totals(),totals(2,0,10,2))
  assert.equal(restarted.reserve(rows).requests,0)
})

test('interruption after reservation keeps the full pending amount even on a later date',t=>{
  t.mock.timers.enable({apis:['Date'],now:Date.parse('2026-03-08T23:59:59Z')})
  const {open}=fixture(t)
  const first=open()
  first.reserve([row(1,'dynamic')])
  first.close()
  t.mock.timers.setTime(Date.parse('2027-04-02T00:00:00Z'))
  const next=open()
  const rows=[row(1),row(2,'dynamic'),row(3)]
  assert.deepEqual(next.reserve(rows),expected(rows,policy({budgetMicros:3,maxRequests:2}),[key(1)]))
  assert.deepEqual(next.totals(),totals(2,0,10,2))
})

test('settling releases only the unused amount, never an attempt, including zero and exact replays',t=>{
  const {open}=fixture(t)
  const first=open(),second=open()
  first.reserve([row(1,'dynamic'),row(2)])
  rejects(()=>second.settle(key(1),8))
  rejects(()=>first.settle(key(3),0))
  assert.deepEqual(first.totals(),totals(2,0,10,2))
  second.settle(key(1),4)
  assert.deepEqual(first.totals(),totals(1,4,3,2))
  first.settle(key(1),4)
  rejects(()=>second.settle(key(1),3))
  const rows=[row(1),row(3,'dynamic'),row(4)]
  assert.deepEqual(second.reserve(rows),expected(rows,policy({budgetMicros:3,maxRequests:1}),[key(1)]))
  first.settle(key(2),0)
  first.settle(key(4),3)
  assert.deepEqual(second.totals(),totals(0,7,0,3))
  const reopened=open()
  reopened.settle(key(2),0)
  rejects(()=>reopened.settle(key(2),1))
  assert.deepEqual(reopened.reserve([row(5)]),expected([row(5)],policy({budgetMicros:3,maxRequests:0})))
  assert.deepEqual(reopened.totals(),totals(0,7,0,3))
})

test('a later or earlier veto prevents a paid plan and local readers do not consume external history',t=>{
  const {open}=fixture(t)
  const handle=open()
  const rows=[row(1,'known-ats',false),row(1,'known-ats'),row(2,'covered'),row(3,'pending'),
    row(4,'blocked'),row(5,'rate-limit'),row(6,'partial'),row(7,'unresolved'),row(8,'dynamic',false),
    row(9),row(9,'blocked'),row(10,'rate-limit'),row(10,'dynamic'),row(11),row(11,'no-link',false)]
  for(const order of [rows,rows.toReversed()])assert.deepEqual(handle.reserve(order),expected(order))
  assert.deepEqual(handle.totals(),totals())
  for(let i=1;i<=11;i++)rejects(()=>handle.settle(key(i),0))
  handle.close()
  assert.deepEqual(open().reserve([row(1)]),expected([row(1)]))
})

test('a zero bill releases money but both history lookup paths still reject the fingerprint',t=>{
  const {open}=fixture(t)
  const first=open()
  first.reserve([row(10),row(11)])
  first.settle(key(10),0)
  first.close()
  const next=open()
  const limits=policy({budgetMicros:7,maxRequests:1})
  const used=[key(10),key(11)]
  for(const rows of [[row(10,'dynamic')],[row(11)],[row(10),row(11),row(10,'no-link')]]){
    assert.deepEqual(next.reserve(rows),expected(rows,limits,used))
    assert.deepEqual(next.totals(),totals(1,0,3,2))
  }
  assert.deepEqual(next.reserve([row(12,'dynamic')]),expected([row(12,'dynamic')],limits,used))
  assert.deepEqual(next.totals(),totals(2,0,10,3))
})

test('zero balances and missing prices never imply permission to spend',t=>{
  const rows=[row(1),row(2,'dynamic'),row(3,'known-ats',false)]
  for(const limits of [policy({budgetMicros:0}),policy({maxRequests:0}),
    policy({prices:{treg:null,firecrawl:null}})]){
    const {open}=fixture(t)
    assert.deepEqual(open(limits).reserve(rows),expected(rows,limits))
    assert.deepEqual(open(limits).totals(),totals())
  }
  const limits=policy({prices:{treg:null,firecrawl:7}})
  const {open}=fixture(t)
  assert.deepEqual(open(limits).reserve(rows),expected(rows,limits))
  assert.deepEqual(open(limits).totals(),totals(1,0,7,1))
})

test('the first policy is snapshotted and every opener must match all four fields',t=>{
  const {open}=fixture(t)
  const original=policy()
  const first=open(original)
  original.prices.treg=1
  original.budgetMicros=100
  original.maxRequests=50
  assert.deepEqual(first.reserve([row(1)]),expected([row(1)]))
  for(const change of [{budgetMicros:11},{budgetMicros:0},{maxRequests:4},{maxRequests:0},
    {prices:{treg:null,firecrawl:7}},{prices:{treg:3,firecrawl:8}},{prices:{treg:7,firecrawl:3}}]){
    rejects(()=>open(policy(change)))
  }
  assert.deepEqual(first.totals(),totals(1,0,3,1))
  first.close()
  rejects(()=>open(original))
  assert.deepEqual(open().totals(),totals(1,0,3,1))
})

test('a final invalid projection or failed generator aborts the whole batch without leaking the input',t=>{
  const {open}=fixture(t)
  const handle=open()
  let reads=0
  function* broken(){
    yield row(1)
    throw Error('private iterator diagnostic')
  }
  const bad={...row(2),get state(){reads++;return 'dynamic'}}
  const traps={get(){reads++;throw Error()},ownKeys(){reads++;throw Error()}}
  for(const rows of [[row(1),bad],[row(1),new Proxy(row(2),traps)],[row(1),{...row(2),approved:1}],
    [row(1),{...row(2),fingerprint:'invalid'}],[row(1),{...row(2),extra:'private'}],
    broken(),Array(1),null,{},''])rejects(()=>handle.reserve(rows))
  assert.equal(reads,0)
  assert.deepEqual(open().totals(),totals())
  assert.deepEqual(handle.reserve([row(1),row(2)]),expected([row(1),row(2)]))
})

test('materialize a mutable, one-shot input before taking the write lock and recompute remaining limits',t=>{
  const {open}=fixture(t)
  const first=open(),second=open()
  let traversals=0
  const rows={*[Symbol.iterator](){
    traversals++
    const current=Object.assign(Object.create(null),row(1))
    yield current
    second.reserve([row(1,'dynamic')])
    yield Object.assign(current,row(2))
    yield Object.assign(current,row(3))
    current.fingerprint=key(4)
  }}
  assert.deepEqual(first.reserve(rows),expected([row(1),row(2),row(3)],
    policy({budgetMicros:3,maxRequests:2}),[key(1)]))
  assert.equal(traversals,1)
  assert.deepEqual(second.totals(),totals(2,0,10,2))
  second.settle(key(2),1)
  rejects(()=>first.settle(key(4),1))
})

test('a failed last insert rolls back every earlier reservation, including ignored writes',t=>{
  for(const failure of ["ABORT,'private diagnostic'",'IGNORE']){
    const {open,inspect}=fixture(t)
    const handle=open()
    inspect(db=>db.exec('CREATE TRIGGER stop_second BEFORE INSERT ON attempt '+
      'WHEN (SELECT count(*) FROM attempt)=1 BEGIN SELECT raise('+failure+'); END'))
    rejects(()=>handle.reserve([row(1),row(2)]))
    assert.deepEqual(handle.totals(),totals())
    assert.deepEqual(open().totals(),totals())
    inspect(db=>db.exec('DROP TRIGGER stop_second'))
    assert.deepEqual(handle.reserve([row(1),row(2)]),expected([row(1),row(2)]))
  }
})

test('a deferred failure at commit issues no plan and leaves the same connection usable',t=>{
  const {open,inspect}=fixture(t)
  const handle=open()
  inspect(db=>db.exec(`
    CREATE TABLE deferred_test(n INTEGER REFERENCES policy(id) DEFERRABLE INITIALLY DEFERRED) STRICT;
    CREATE TRIGGER reject_commit AFTER INSERT ON attempt BEGIN
      INSERT INTO deferred_test VALUES(2);
    END;`))
  const rows=[row(1),row(2,'dynamic')]
  rejects(()=>handle.reserve(rows))
  assert.deepEqual(handle.totals(),totals())
  inspect(db=>{
    assert.equal(db.prepare('SELECT count(*) AS n FROM deferred_test').get().n,0)
    db.exec('DROP TRIGGER reject_commit; DROP TABLE deferred_test')
  })
  assert.deepEqual(handle.reserve(rows),expected(rows))
  assert.deepEqual(open().totals(),totals(2,0,10,2))
})

test('a failed receipt keeps the reservation intact until a confirmed settlement',t=>{
  const {open,inspect}=fixture(t)
  const handle=open()
  handle.reserve([row(1,'dynamic')])
  inspect(db=>db.exec('CREATE TRIGGER stop_receipt BEFORE UPDATE ON attempt BEGIN SELECT raise(IGNORE); END'))
  rejects(()=>handle.settle(key(1),1))
  assert.deepEqual(open().totals(),totals(1,0,7,1))
  inspect(db=>db.exec('DROP TRIGGER stop_receipt'))
  handle.settle(key(1),1)
  assert.deepEqual(handle.totals(),totals(0,1,0,1))
  assert.deepEqual(handle.reserve([row(1,'dynamic')]),
    expected([row(1,'dynamic')],policy({budgetMicros:9,maxRequests:2}),[key(1)]))
})

test('maximal prices stay exact and released reservations are excluded from the running sum',t=>{
  const max=Number.MAX_SAFE_INTEGER
  const limits=policy({budgetMicros:max,maxRequests:max,prices:{treg:max,firecrawl:1}})
  const {open}=fixture(t)
  const handle=open(limits)
  for(const i of [1,2,3]){
    assert.equal(handle.reserve([row(i)]).reservedMicros,max)
    handle.settle(key(i),0)
  }
  handle.reserve([row(4)])
  handle.settle(key(4),max-1)
  const more=[row(4),row(5),row(6,'dynamic'),row(7,'dynamic')]
  assert.deepEqual(handle.reserve(more),
    expected(more,{...limits,budgetMicros:1,maxRequests:max-4},[key(4)]))
  assert.deepEqual(open(limits).totals(),totals(1,max-1,1,5))
  handle.settle(key(6),1)
  assert.deepEqual(open(limits).totals(),totals(0,max,0,5))
})

test('reject unsafe or ambiguous policies and receipts before changing any balances',t=>{
  const {file,open}=fixture(t)
  const invalid=[-1,0.5,NaN,Infinity,-Infinity,Number.MAX_SAFE_INTEGER+1,'1',true,1n,undefined]
  for(const value of invalid){
    rejects(()=>open(policy({budgetMicros:value})))
    rejects(()=>open(policy({maxRequests:value})))
    for(const name of ['treg','firecrawl'])
      rejects(()=>open(policy({prices:{...policy().prices,[name]:value}})))
  }
  for(const value of [null,{},[],policy({used:[]}),policy({prices:{treg:0,firecrawl:null}}),
    policy({prices:{treg:null}}),policy({prices:null}),policy({prices:{...policy().prices,extra:1}})])
    rejects(()=>open(value))
  rejects(()=>openFallbackBudget(file))
  let reads=0
  const trap=()=>{reads++;return 1}
  rejects(()=>open(Object.defineProperty(policy(),'budgetMicros',{get:trap})))
  rejects(()=>open(policy({prices:Object.defineProperty(policy().prices,'treg',{get:trap})})))
  rejects(()=>open(new Proxy(policy(),{get:trap})))
  assert.equal(reads,0)
  const handle=open()
  const fingerprint='af'.repeat(32)
  handle.reserve([{...row(1),fingerprint}])
  for(const value of [...invalid,null,4])rejects(()=>handle.settle(fingerprint,value))
  for(const value of [null,'',fingerprint.toUpperCase(),fingerprint+'00',fingerprint+'\n',
    new String(fingerprint),Buffer.from(fingerprint,'hex')])rejects(()=>handle.settle(value,0))
  assert.deepEqual(handle.totals(),totals(1,0,3,1))
  handle.settle(fingerprint,0)
  assert.deepEqual(open().totals(),totals(0,0,0,1))
})

test('only paid fingerprints and numeric charges are retained, never denied or local rows',t=>{
  const {file,open,inspect}=fixture(t)
  const handle=open()
  const rows=[row(1,'known-ats'),row(2,'dynamic',false),row(3,'blocked'),row(4,'no-link'),row(5,'partial')]
  assert.deepEqual(handle.reserve(rows),expected(rows))
  rejects(()=>handle.reserve([{...row(9),state:'private-marker'}]))
  handle.close()
  inspect(db=>{
    const records=db.prepare('SELECT * FROM attempt').all()
    assert.equal(records.length,1)
    assert.deepEqual(Object.keys(records[0]).sort(),['billed','fingerprint','reserved'])
    assert.equal(Buffer.from(records[0].fingerprint).toString('hex'),key(4))
    assert.equal(records[0].reserved,3)
    assert.equal(records[0].billed,null)
  })
  const bytes=readFileSync(file)
  for(const marker of ['private-marker','known-ats','no-link','dynamic','blocked','partial'])
    assert.equal(bytes.includes(marker),false)
})

test('closed handles and unrelated or transient databases fail without exposing paths',t=>{
  for(const file of [null,'','  ',':memory:','file::memory:','x\0private'])
    rejects(()=>openFallbackBudget(file,policy()))
  const foreign=fixture(t)
  foreign.inspect(db=>db.exec('CREATE TABLE unrelated(n INTEGER)'))
  rejects(()=>foreign.open())
  foreign.inspect(db=>assert.equal(db.prepare('SELECT count(*) AS n FROM sqlite_schema').get().n,1))
  const {open}=fixture(t)
  const handle=open()
  handle.close()
  handle.close()
  rejects(()=>handle.reserve([row(1)]))
  rejects(()=>handle.settle(key(1),0))
  rejects(()=>handle.totals())
})
