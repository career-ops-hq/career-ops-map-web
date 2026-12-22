import assert from 'node:assert/strict'
import {test} from 'node:test'
import {firstReadRecovery} from '../intake/first-read-recovery.mjs'

const start='2026-03-01T10:00:00Z'
const due='2026-03-01T10:02:00Z'
const retryAt='2026-03-01T10:05:00Z'
const release='2026-03-01T10:10:00Z'
const before='2026-03-01T10:09:59.999Z'
const after='2026-03-01T10:10:00.001Z'
const id=n=>n.toString(16).padStart(64,'0')
const receipt=changes=>({kind:'rate-limit',attemptAt:start,notBefore:retryAt,...changes})
const item=(n,changes)=>({
  id:id(n),route:'ordinary',eligible:true,stopped:false,visible:0,
  lastAttempt:start,lastComplete:null,due,holdUntil:release,retry:receipt(),...changes
})
const unread={lastAttempt:null,retry:null}
const input=(row,now=release)=>({now,items:[row]})

function expect(changes,action,now=release){
  const row=item(1,changes)
  assert.deepEqual(firstReadRecovery(input(row,now)),{decisions:[{id:row.id,action}]})
}

function invalid(value){
  assert.throws(()=>firstReadRecovery(value),error=>{
    assert.equal(error.constructor,TypeError)
    assert.equal(error.message,'Invalid first read recovery input')
    assert.equal(error.stack,error.toString())
    assert.equal(error.cause,undefined)
    assert.deepEqual(Object.keys(error),[])
    return true
  })
}

test('141 admissions leave 26 unread and only the interrupted first read up for recovery',()=>{
  const completed=Array.from({length:114},(_,i)=>item(i,{lastComplete:start,retry:null,visible:i%5}))
  const pending=Array.from({length:26},(_,i)=>item(i+114,unread))
  const interrupted=item(140)
  const items=[interrupted,...pending,...completed]
  const snapshot=structuredClone(items)
  const expected=[
    ...completed.map(({id})=>({id,action:'completed'})),
    ...pending.map(({id})=>({id,action:'unread'}))
  ]
  function verify(now,rows,action){
    const result=firstReadRecovery({now,items:rows})
    assert.deepEqual(result,{decisions:[...expected,{id:interrupted.id,action}]})
    assert.equal(result.decisions.filter(d=>d.action==='propose').length,Number(action==='propose'))
  }
  assert.equal(items.filter(row=>row.lastAttempt===null).length,26)
  verify(before,items,'deferred')
  verify(release,items,'propose')
  verify(after,items.toReversed(),'propose')
  const recovered={...interrupted,lastAttempt:release,lastComplete:release}
  verify(after,[...pending,recovered,...completed],'completed')
  assert.deepEqual(items,snapshot)
})

test('the last of the three deadlines controls the exact millisecond of release',()=>{
  for(const [source,provider,notBefore] of [
    [release,due,retryAt],[due,release,retryAt],[due,retryAt,release],
    [release,null,retryAt],[due,null,release],[release,release,release]
  ]){
    const changes={due:source,holdUntil:provider,retry:receipt({notBefore})}
    for(const now of [start,due,retryAt,before])expect(changes,'deferred',now)
    expect(changes,'propose',release)
    expect(changes,'propose',after)
  }
  expect({holdUntil:after},'deferred',release)
  expect({holdUntil:after},'propose',after)
})

test('a completed first read stays out after failure and partial visibility outranks a veto',()=>{
  for(const route of ['ordinary','separate','collection']){
    for(const veto of [{stopped:true},{eligible:false},{stopped:true,eligible:false}]){
      const disabled={route,...veto}
      expect({...disabled,visible:7,lastComplete:'2026-02-28T23:59:59Z'},'completed')
      expect({...disabled,visible:1},'review')
      expect({...disabled,...unread},'blocked')
      expect(disabled,'blocked')
    }
    expect({route,lastComplete:start},'completed')
    expect({route,visible:Number.MAX_SAFE_INTEGER},'review')
    if(route!=='ordinary'){
      expect({route},'dedicated')
      expect({route,...unread},'dedicated')
      expect({route,retry:null},'dedicated')
    }
  }
  expect({...unread,lastComplete:start},'completed')
  expect({...unread,visible:1},'review')
})

test('missing evidence and a receipt for any other attempt never open a retry',()=>{
  expect(unread,'unread',start)
  expect({...unread,due:null,holdUntil:null},'unread')
  for(const changes of [
    {retry:null},{lastAttempt:null},{due:null},{lastAttempt:due},
    {retry:receipt({attemptAt:'2026-03-01T09:59:59.999Z'})},
    {retry:receipt({attemptAt:'2026-03-01T10:00:00.001Z'})}
  ]){
    expect(changes,'review',before)
    expect(changes,'review',after)
  }
})

test('UTC instants match across spelling, epoch zero and a leap day',()=>{
  for(const at of ['1969-12-31T23:59:59Z','1970-01-01T00:00:00Z','2000-02-29T00:00:00Z']){
    const millis=at.replace('Z','.000Z')
    const row={lastAttempt:at,due:millis,holdUntil:null,retry:receipt({attemptAt:millis,notBefore:at})}
    expect(row,'propose',at)
    expect({...row,lastAttempt:millis,retry:receipt({attemptAt:at,notBefore:millis})},'propose',millis)
    expect({...row,lastComplete:millis},'completed',at)
  }
})

test('reject contradictory history even when an earlier rule would block or complete it',()=>{
  for(const changes of [
    {lastComplete:'2026-03-01T10:00:00.001Z'},
    {lastAttempt:after,lastComplete:start},
    {lastAttempt:null,lastComplete:after},
    {retry:receipt({attemptAt:after,notBefore:after})},
    {retry:receipt({notBefore:'2026-03-01T09:59:59.999Z'})},
    {retry:receipt({attemptAt:release,notBefore:before})}
  ]){
    invalid(input(item(1,{stopped:true,...changes})))
  }
})

test('all seven clock fields require real UTC seconds or exactly three fractional digits',()=>{
  for(const clock of [undefined,0,false,[start],Object(start),'','0000-01-01T00:00:00Z',
    '1900-02-29T00:00:00Z','2026-02-29T00:00:00.123Z','2026-04-31T00:00:00Z',
    '2026-13-01T00:00:00Z','2026-03-01T24:00:00Z','2026-03-01T10:60:00.000Z',
    '2026-03-01T10:00:60Z','2026-03-01T10:00:00','2026-03-01T10:00:00+00:00',
    '2026-03-01T10:00:00.1Z','2026-03-01T10:00:00.12Z','2026-03-01T10:00:00.0000Z',
    '2026-03-01 10:00:00Z',start.toLowerCase(),start+'\n']){
    invalid({items:[],now:clock})
    for(const key of ['lastAttempt','lastComplete','due','holdUntil'])
      invalid(input(item(1,{[key]:clock})))
    for(const key of ['attemptAt','notBefore'])
      invalid(input(item(1,{retry:receipt({[key]:clock})})))
  }
  invalid({now:null,items:[]})
  for(const key of ['attemptAt','notBefore'])invalid(input(item(1,{retry:receipt({[key]:null})})))
})

test('reject invalid identifiers, controls, counts and receipt kinds without partial decisions',()=>{
  function reject(changes){
    invalid({now:release,items:[item(0),item(1,{lastComplete:start,...changes})]})
  }
  const digest='a'.repeat(64)
  for(const value of [null,1,[digest],Object(digest),digest.slice(1),digest+'a',digest.toUpperCase(),
    'g'.repeat(64),digest+'\n'])reject({id:value})
  for(const route of [null,false,'primary','collections','ORDINARY','ordinary ',Object('ordinary')])reject({route})
  for(const key of ['eligible','stopped']){
    for(const value of [null,0,1,'true','false',Object(false)])reject({[key]:value})
  }
  for(const visible of [null,-1,0.5,NaN,Infinity,-Infinity,Number.MAX_SAFE_INTEGER+1,'1',true,1n,Object(0)])
    reject({visible})
  for(const kind of [null,429,'429','timeout','rate-limit ',Object('rate-limit')])reject({retry:receipt({kind})})
})

test('every record and array must be exact and inert even behind a completed read',()=>{
  let calls=0
  function trap(){calls++;throw Error('privateMarker')}
  const traps={get:trap,getPrototypeOf:trap,getOwnPropertyDescriptor:trap,ownKeys:trap}
  const row=item(3,{lastComplete:start}),batch=input(row)
  invalid(null)
  invalid(undefined)
  invalid(input(null))
  for(const [sample,wrap] of [[batch,x=>x],[row,x=>input(x)],[row.retry,x=>input({...row,retry:x})]]){
    const reject=value=>invalid(wrap(value))
    for(const value of [undefined,false,1,'',{},Object.assign([],sample),new Proxy(sample,traps),
      Object.create(sample),Object.assign(Object.create({extra:true}),sample),{...sample,privateMarker:1},
      {...sample,[Symbol('privateMarker')]:1},Object.defineProperty({...sample},'hidden',{get:trap})])
      reject(value)
    for(const key of Object.keys(sample)){
      const missing={...sample}
      delete missing[key]
      reject(missing)
      reject({...missing,extra:'privateMarker'})
      reject({...sample,[key]:{[Symbol.toPrimitive]:trap}})
      reject(Object.defineProperty({...sample},key,{get:trap}))
      reject(Object.defineProperty({...sample},key,{set:trap}))
      reject(Object.defineProperty({...sample},key,{enumerable:false}))
    }
  }
  for(const items of [null,undefined,{},new Set([row]),Array(1),new Proxy([row],traps),
    Object.assign([row],{extra:true}),Object.defineProperty([row],0,{get:trap}),
    Object.defineProperty([row],Symbol.iterator,{get:trap})])invalid({...batch,items})
  assert.equal(calls,0)
})

test('replays are sorted and independent, and a repeated identity invalidates the batch',()=>{
  const plain=value=>Object.freeze(Object.assign(Object.create(null),value))
  const a=plain(item(15,{retry:plain(receipt())})),b=plain(item(1,unread)),c=plain(item(10,{stopped:true}))
  const items=Object.freeze([a,b,c])
  const batch=plain({items,now:release})
  const expected={decisions:[{id:b.id,action:'unread'},{id:c.id,action:'blocked'},{id:a.id,action:'propose'}]}
  const first=firstReadRecovery(batch)
  assert.deepEqual(first,expected)
  first.decisions[0].action='propose'
  assert.deepEqual(firstReadRecovery(batch),expected)
  assert.deepEqual(firstReadRecovery({...batch,items:[b,c,a]}),expected)
  assert.deepEqual(firstReadRecovery({now:release,items:[]}),{decisions:[]})
  invalid({...batch,items:[a,b,c,a]})
  invalid({...batch,items:[a,b,c,{...a,stopped:true}]})
  invalid({...batch,items:[a,b,c],approved:true})
})

test('100,000 distinct shuffled identities produce one ordered decision each',()=>{
  const size=100_000
  const retry=Object.freeze(receipt())
  const items=Array.from({length:size},(_,i)=>{
    // The multiplier is coprime to size, so this permutes every ID once.
    const n=i*7919%size
    return item(n,{retry,holdUntil:n%2?after:null})
  })
  const {decisions}=firstReadRecovery({now:release,items})
  assert.equal(decisions.length,size)
  for(let n=0;n<size;n++){
    assert.equal(decisions[n].id,id(n))
    assert.equal(decisions[n].action,n%2?'deferred':'propose')
  }
})
