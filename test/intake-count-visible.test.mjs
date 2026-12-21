import {test} from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {rangeProof} from '../intake/range-proof.mjs'
import {countVisible} from '../intake/count-visible.mjs'

const version='a1'.repeat(32),other='b2'.repeat(32)
const ok=(results,duration=null)=>({kind:'ok',primary:true,results,duration})
const proof=(seq,n,duration)=>ok([{seq,n}],duration)
const empty=()=>ok([])
const pressure={kind:'overloaded'}

function trial(replies,changes={}){
  const requests=[],pauses=[],waits=[],failures=[]
  let time=0,guards=0
  const options={
    version,ceiling:100_000,firsts:[1],deadline:1_000_000,now:()=>time,
    beforeRequest:async()=>{guards++;return true},
    send:async query=>{
      const i=requests.push(query)-1
      return typeof replies==='function'?replies(query,i):replies[i]
    },
    pauseMs:duration=>{pauses.push(duration);return duration===null?3:duration+1},
    sleep:async ms=>{waits.push(ms);time+=ms},
    onFailure:async(kind,delay)=>{failures.push([kind,delay])},
    ...changes
  }
  return {options,requests,pauses,waits,failures,get guards(){return guards},run:()=>countVisible(options)}
}

function fixture(t,rows){
  const db=new DatabaseSync(':memory:')
  t.after(()=>db.close())
  db.exec(`
    PRAGMA temp_store=MEMORY;
    CREATE TABLE postings(seq INTEGER PRIMARY KEY, source_key TEXT, listed INTEGER);
    CREATE TABLE sources(version TEXT, source_key TEXT);
    CREATE INDEX sources_key ON sources(version,source_key);
  `)
  const source=db.prepare('INSERT INTO sources VALUES (?,?)')
  source.run(version,'active')
  source.run(version,'active')
  source.run(other,'previous')
  const insert=db.prepare('INSERT INTO postings VALUES (?,?,?)')
  for(const [seq,key='active',listed=1] of rows)insert.run(seq,key,listed)
  db.exec('PRAGMA query_only=ON')
  return db
}

test('one combined read per window plus an empty tail agrees with SQLite across gaps and versions',async t=>{
  const db=fixture(t,[[0],[2,'previous'],[8],[50_001],[70_000,'missing'],[70_004,'active',0],
    [119_999],[120_000,'active',0],[120_002],[120_003]])
  const firsts=[2,70_000,120_000],ceiling=120_002
  for(const [digest,listed] of [[version,4],[other,1]])for(const strings of [false,true]){
    const mock=trial(({sql,params},i)=>{
      const results=db.prepare(sql).all(...(strings?params.map(String):params))
      return ok(results,[2.5,null,0,9.25][i])
    },{version:digest,firsts,ceiling})
    assert.deepEqual(await mock.run(),{listed,retries:0,longestMs:9.25})
    assert.equal(mock.guards,4)
    assert.equal(mock.requests.length,4)
    for(const [i,[after,first,end]] of [[0,2,50_001],[50_001,70_000,119_999],
      [119_999,120_000,120_002]].entries()){
      assert.deepEqual(mock.requests[i],rangeProof({version:digest,after,first,end,ceiling}))
    }
    const tail=mock.requests.at(-1)
    assert.match(tail.sql,/SELECT seq FROM postings/i)
    assert.match(tail.sql,/ORDER BY seq LIMIT 1/i)
    assert.deepEqual(tail.params,[ceiling,ceiling])
    assert.deepEqual(mock.pauses,[2.5,null,0])
    assert.deepEqual(mock.waits,[3.5,3,1])
    assert.deepEqual(mock.failures,[])
  }
})

test('the last read alone proves an empty candidate and rejects an unlisted tail under the ceiling',async t=>{
  const db=fixture(t,[[0],[7,'missing',0],[50_010,'active',0]])
  const send=({sql,params})=>ok(db.prepare(sql).all(...params))
  const none=trial(send,{firsts:[],ceiling:6})
  assert.deepEqual(await none.run(),{listed:0,retries:0,longestMs:null})
  assert.equal(none.requests.length,1)
  assert.deepEqual(none.requests[0].params,[0,6])
  assert.deepEqual(none.waits,[])
  assert.equal(await trial(send,{firsts:[],ceiling:7}).run(),null)
  const incomplete=trial(send,{firsts:[7],ceiling:50_010})
  assert.equal(await incomplete.run(),null)
  assert.deepEqual(incomplete.requests[1].params,[50_006,50_010])
  assert.deepEqual(incomplete.waits,[3])
  assert.deepEqual(await trial(send,{firsts:[7],ceiling:50_009}).run(),{listed:0,retries:0,longestMs:null})
})

test('clip at the safe integer ceiling without rounding the final sequence',async t=>{
  const ceiling=Number.MAX_SAFE_INTEGER
  const firsts=[ceiling-50_000,ceiling]
  const db=fixture(t,[[firsts[0]],[ceiling-1],[ceiling]])
  const mock=trial(({sql,params})=>ok(db.prepare(sql).all(...params.map(String)),0),{firsts,ceiling})
  assert.deepEqual(await mock.run(),{listed:3,retries:0,longestMs:0})
  assert.deepEqual(mock.requests.map(q=>q.params[0]),[0,ceiling-1,ceiling])
})

test('a different first occupied position stops the pass before any further pause or read',async t=>{
  const db=fixture(t,[[4],[60_000]])
  for(const [firsts,reads] of [[[3],1],[[5],1],[[4,59_999],2],[[4,60_001],2],[[4,60_000,110_000],3]]){
    const mock=trial(({sql,params})=>ok(db.prepare(sql).all(...params)),{firsts,ceiling:120_000})
    assert.equal(await mock.run(),null)
    assert.equal(mock.requests.length,reads)
    assert.equal(mock.pauses.length,reads-1)
    assert.deepEqual(mock.failures,[])
  }
})

test('invalid plans and callbacks stop before the first guard, even for an empty or late bad window',async()=>{
  const changes=[]
  for(const name of ['now','beforeRequest','send','sleep','pauseMs','onFailure'])changes.push({[name]:null})
  for(const value of [undefined,null,'1',true,1n,NaN,Infinity,-Infinity,-1,0,1.5,2**53]){
    changes.push({firsts:[],ceiling:value},{firsts:[1,value]},{firsts:[value]})
  }
  for(const value of [undefined,null,false,new String(version),version.toUpperCase(),version.slice(1),
    version+'0',version+'\n','z'.repeat(64)])changes.push({version:value,firsts:[]})
  for(const deadline of [undefined,null,'2',-1,0,NaN,Infinity])changes.push({deadline})
  for(const firsts of [null,{},'1',new Set([1]),new Uint32Array([1]),[1,1],[9,1],[2,50_001],
    [1,50_001,100_001],[100_001],[1,,75_001]])changes.push({firsts})
  for(const change of changes){
    const mock=trial([],change)
    assert.equal(await mock.run(),null)
    assert.equal(mock.guards,0)
    assert.deepEqual(mock.requests,[])
    assert.deepEqual(mock.failures,[])
  }
  for(const input of [null,undefined,{},false])assert.equal(await countVisible(input),null)
})

test('all windows, callbacks and bindings are pinned before the first await without freezing caller data',async()=>{
  const firsts=[1,50_001]
  const gate=Promise.withResolvers()
  const frozen=[]
  const mock=trial((query,i)=>{
    frozen.push(Object.isFrozen(query)&&Object.isFrozen(query.params))
    Reflect.set(query.params,0,9)
    return [pressure,proof(1,1),proof(50_001,2),empty()][i]
  },{firsts,beforeRequest:()=>gate.promise})
  const pending=mock.run()
  firsts.splice(0,2,7)
  Object.assign(mock.options,{version:other,ceiling:7,deadline:0,send:()=>null,beforeRequest:()=>false})
  gate.resolve(true)
  assert.deepEqual(await pending,{listed:3,retries:1,longestMs:null})
  assert.deepEqual(frozen,[true,true,true,true])
  assert.deepEqual(mock.requests.map(q=>q.params),[
    [0,100_000,1,0,50_000,version],[0,100_000,1,0,50_000,version],
    [50_000,100_000,50_001,50_000,100_000,version],[100_000,100_000]
  ])
})

test('each statement has three independent overload retries and pays its own pacing delay',async()=>{
  const mock=trial([pressure,pressure,pressure,proof(1,3,4),pressure,pressure,proof(50_001,0),
    pressure,pressure,pressure,empty()],{firsts:[1,50_001]})
  assert.deepEqual(await mock.run(),{listed:3,retries:8,longestMs:4})
  assert.equal(mock.guards,11)
  assert.deepEqual(mock.requests.map(q=>q.params[0]),[0,0,0,0,50_000,50_000,50_000,100_000,100_000,100_000,100_000])
  assert.deepEqual(mock.waits,[10_000,10_000,10_000,5,10_000,10_000,3,10_000,10_000,10_000])
  assert.deepEqual(mock.pauses,[4,null])
  assert.deepEqual(mock.failures,[])
})

test('a fourth overload on either read reports terminal pressure once without a fifth attempt',async()=>{
  for(const prefix of [[],[proof(1,12)]]){
    const mock=trial([...prefix,pressure,pressure,pressure,{kind:'overloaded',retryAfterMs:25_000},empty()])
    assert.equal(await mock.run(),null)
    assert.equal(mock.requests.length,prefix.length+4)
    assert.equal(mock.guards,mock.requests.length)
    assert.deepEqual(mock.waits.filter(n=>n===10_000),[10_000,10_000,10_000])
    assert.deepEqual(mock.failures,[['overloaded',25_000]])
  }
})

test('a retry waits for the full cooldown and reports only the new terminal failure',async()=>{
  const started=Promise.withResolvers(),resume=Promise.withResolvers()
  const mock=trial([pressure,{kind:'tooMany',retryAfterMs:45_000},empty()],{
    sleep:ms=>{started.resolve(ms);return resume.promise}
  })
  const result=mock.run()
  assert.equal(await started.promise,10_000)
  assert.equal(mock.guards,1)
  assert.equal(mock.requests.length,1)
  assert.deepEqual(mock.failures,[])
  resume.resolve()
  assert.equal(await result,null)
  assert.equal(mock.guards,2)
  assert.equal(mock.requests.length,2)
  assert.deepEqual(mock.failures,[['tooMany',45_000]])
})

test('only overloads retry, and the owner receives transport failures without private diagnostics',async()=>{
  for(const [reply,kind,delay] of [
    [{kind:'tooMany',retryAfterMs:144_000},'tooMany',144_000],
    [{kind:'unknown',retryAfterMs:0},'unknown',0],
    [{kind:'unknown'},'unknown'],[{kind:'other'},'unknown'],[null,'unknown'],[undefined,'unknown'],
    [{kind:'overloaded',retryAfterMs:-1},'unknown'],[{kind:'overloaded',extra:true},'unknown']
  ]){
    const mock=trial([proof(1,1),reply,empty()])
    assert.equal(await mock.run(),null)
    assert.deepEqual(mock.failures,[[kind,delay]])
    assert.equal(mock.requests.length,2)
    assert.deepEqual(mock.waits,[3])
  }
  for(const fail of [()=>{throw Error('private')},async()=>{throw Error('private')}]){
    let checks=0
    const mock=trial(fail,{now:()=>++checks})
    assert.equal(await mock.run(),null)
    assert.equal(checks,3)
    assert.equal(mock.requests.length,1)
    assert.deepEqual(mock.failures,[['unknown',undefined]])
    assert.deepEqual(mock.waits,[])
  }
})

test('the failure hook is awaited and its rejection cannot trigger another report or read',async()=>{
  const events=[]
  const mock=trial([{kind:'tooMany',retryAfterMs:15}],{onFailure:async(kind,delay)=>{
    events.push([kind,delay])
    await new Promise(resolve=>setImmediate(resolve))
    events.push('settled')
    throw Error('private')
  }})
  assert.equal(await mock.run(),null)
  assert.deepEqual(events,[['tooMany',15],'settled'])
  assert.equal(mock.requests.length,1)
})

test('stop at the deadline before and after each guard, after transport and at final acceptance',async()=>{
  // Each tick can be the first to hit the exclusive deadline. The final
  // check matters even when the last response was still on time.
  const cuts=[
    [0,0,0],[1,0,0],[1,1,0],
    [1,1,1],[2,1,1],[2,2,1],[2,2,1]
  ]
  for(const [cut,expected] of cuts.entries()){
    let tick=0
    const mock=trial([proof(1,8),empty()],{deadline:10,now:()=>tick++<cut?9:10})
    assert.equal(await mock.run(),null)
    assert.deepEqual([mock.guards,mock.requests.length,mock.waits.length],expected)
    assert.deepEqual(mock.failures,[])
  }
  for(const time of [null,'1',NaN,Infinity,-Infinity,-1]){
    const mock=trial([proof(1,8),empty()],{now:()=>time})
    assert.equal(await mock.run(),null)
    assert.equal(mock.guards,0)
    assert.equal(mock.requests.length,0)
  }
  const clock=[10,9]
  const rollback=trial([proof(1,8),empty()],{now:()=>clock.shift()})
  assert.equal(await rollback.run(),null)
  assert.equal(rollback.requests.length,0)
})

test('no tail or retry may start after a pause uses the remaining time or the owner loses its turn',async()=>{
  const paced=trial([proof(1,3),empty()],{deadline:3})
  assert.equal(await paced.run(),null)
  assert.equal(paced.requests.length,1)
  assert.deepEqual(paced.waits,[3])
  const delayed=trial([pressure,proof(1,3),empty()],{deadline:10_000})
  assert.equal(await delayed.run(),null)
  assert.equal(delayed.guards,1)
  assert.equal(delayed.requests.length,1)
  assert.deepEqual(delayed.failures,[['overloaded',undefined]])
  for(const first of [pressure,proof(1,1)])for(const verdict of [false,null,undefined,1,'true',{}]){
    let guards=0
    const mock=trial([first,empty()],{beforeRequest:async()=>++guards===1?true:verdict})
    assert.equal(await mock.run(),null)
    assert.equal(mock.requests.length,1)
    assert.equal(guards,2)
    assert.deepEqual(mock.failures,first===pressure?[['overloaded',undefined]]:[])
  }
})

test('late transport pressure is still reported and never retried',async()=>{
  for(const kind of ['overloaded','tooMany','unknown']){
    let time=0
    const mock=trial(()=>{time=10;return {kind,retryAfterMs:30_000}},{deadline:10,now:()=>time})
    assert.equal(await mock.run(),null)
    assert.deepEqual(mock.failures,[[kind,30_000]])
    assert.equal(mock.requests.length,1)
    assert.equal(mock.waits.length,0)
  }
})

test('a clock, guard or pacing exception stops before any subsequent statement',async()=>{
  const fail=()=>{throw Error('private')}
  for(const now of [async()=>0,async()=>fail()]){
    const mock=trial([proof(1,1),empty()],{now})
    assert.equal(await mock.run(),null)
    assert.equal(mock.guards,0)
    assert.equal(mock.requests.length,0)
  }
  for(const callback of ['now','beforeRequest','pauseMs','sleep']){
    let checks=0
    const fn=callback==='now'?()=>++checks===4?fail():0:
      callback==='beforeRequest'?async()=>++checks===2?fail():true:fail
    const mock=trial([proof(1,1),proof(50_001,1),empty()],{firsts:[1,50_001],[callback]:fn})
    assert.equal(await mock.run(),null)
    assert.equal(mock.requests.length,1)
    assert.deepEqual(mock.failures,[])
  }
  for(const callback of ['pauseMs','sleep']){
    const mock=trial([proof(1,1),empty()],{[callback]:async()=>fail()})
    assert.equal(await mock.run(),null)
    assert.equal(mock.requests.length,1)
  }
  const overload=trial([pressure,proof(1,1),empty()],{sleep:fail})
  assert.equal(await overload.run(),null)
  assert.equal(overload.requests.length,1)
  assert.deepEqual(overload.failures,[['overloaded',undefined]])
})

test('require a finite positive pause even for a verified zero count with no measured duration',async()=>{
  for(const pause of [undefined,null,-1,0,NaN,Infinity,-Infinity,'1',true,1n]){
    const mock=trial([proof(1,0),empty()],{pauseMs:()=>pause})
    assert.equal(await mock.run(),null)
    assert.equal(mock.requests.length,1)
    assert.deepEqual(mock.waits,[])
  }
  const mock=trial([proof(1,0),empty()],{pauseMs:()=>0.5})
  assert.deepEqual(await mock.run(),{listed:0,retries:0,longestMs:null})
  assert.deepEqual(mock.waits,[0.5])
})

test('a successful envelope never substitutes for exact primary results, including the final seek',async()=>{
  const valid=proof(1,1)
  const bad=[
    {...valid,primary:false},{...valid,primary:1},{...valid,extra:1},
    ...[undefined,'1',true,1n,NaN,Infinity,-1].map(duration=>({...valid,duration})),
    ...[null,{},'',[null],[],Array(1),[[1,1]],[{seq:1,n:1},{seq:1,n:1}],
      [{seq:1,n:1,extra:1}],[{seq:1}],[{n:1}],[{seq:null,n:null}],[{seq:2,n:1}],[{seq:'1',n:1}],
      ...[null,-1,50_001,1.5,'1',1n,NaN,true].map(n=>[{seq:1,n}])].map(results=>ok(results))
  ]
  for(const key of ['primary','duration','results']){
    const value={...valid}
    delete value[key]
    bad.push(value)
  }
  for(const reply of bad){
    const mock=trial([reply,empty()])
    assert.equal(await mock.run(),null)
    assert.equal(mock.requests.length,1)
    assert.equal(mock.waits.length,0)
  }
  for(const reply of [ok([{seq:null}]),ok([{seq:50_001}]),ok([{n:0}]),{...empty(),primary:false},
    ok([],NaN),ok(null),ok(Object.assign([],{extra:1}))]){
    const mock=trial([valid,reply])
    assert.equal(await mock.run(),null)
    assert.equal(mock.requests.length,2)
    assert.deepEqual(mock.waits,[3])
  }
})

test('no partial count survives a malformed later proof or an impossible count in a clipped window',async()=>{
  for(const n of [null,2,'1']){
    const mock=trial([proof(1,50_000),proof(50_001,n),empty()],{firsts:[1,50_001],ceiling:50_001})
    assert.equal(await mock.run(),null)
    assert.deepEqual(mock.waits,[3])
    assert.equal(mock.requests.length,2)
  }
})

test('validation reads no accessor or proxy fields on windows or transport results',async()=>{
  let reads=0
  function trap(){reads++;throw Error('private')}
  const accessor=(object,key)=>Object.defineProperty(object,key,{get:trap})
  const proxy=value=>new Proxy(value,{
    // Promise resolution probes then before the validator receives a reply.
    get(target,key){return key==='then'?undefined:trap()},
    ownKeys:trap,getOwnPropertyDescriptor:trap
  })
  const prior=trial([])
  assert.equal(await countVisible(proxy(prior.options)),null)
  assert.equal(await countVisible(accessor(prior.options,'version')),null)
  for(const firsts of [accessor([1],0),proxy([1])]){
    const mock=trial([proof(1,1),empty()],{firsts})
    assert.equal(await mock.run(),null)
    assert.equal(mock.guards,0)
  }
  const row={seq:1,n:1}
  for(const reply of [proxy(proof(1,1)),accessor(proof(1,1),'kind'),accessor(proof(1,1),'duration'),
    ok(accessor([row],0)),ok(proxy([row])),ok([proxy(row)]),ok([accessor({...row},'n')]),
    accessor({kind:'overloaded'},'retryAfterMs')]){
    const mock=trial([reply,empty()])
    assert.equal(await mock.run(),null)
    assert.equal(mock.requests.length,1)
  }
  assert.equal(reads,0)
})
