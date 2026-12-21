import {test} from 'node:test'
import assert from 'node:assert/strict'
import {pickStudioWork} from '../intake/priority-lane.mjs'

const a='board\nfixture\neu\nAlpha',b='board\nfixture\nus\nAlpha',c='board\nfixture\neu\nalpha'
const row=(id,key,channel='catalog',ns=0,decision='eligible')=>({
  id,key,channel,receivedAt:'2026-12-21T00:00:00.'+String(ns).padStart(9,'0')+'Z',decision
})
const pick=(incoming,local,ready=true)=>pickStudioWork({incoming,local,ready})
const idle={state:'idle',work:null,review:[],excluded:[]}
const unknown={...idle,state:'unknown'}

test('finish the current read, serve a new request once, then resume the catalog',()=>{
  let local=[row('last',c,'catalog',3),row('first',a),row('next',b,'catalog',2)]
  let incoming=[]
  const reads=[]
  function confirm({key,ids}){
    reads.push(key)
    incoming=incoming.filter(r=>!ids.includes(r.id))
    local=local.filter(r=>!ids.includes(r.id))
  }
  const current=pick(incoming,local)
  // Both requests arrive while the first board is being read.
  incoming.push(row('web',c,'web',8),row('cli',c,'cli',7))
  assert.deepEqual(current,{...idle,state:'local',work:{key:a,ids:['first']}})
  confirm(current.work)
  assert.deepEqual(pick(incoming,local,false),unknown)
  const next=pick(incoming,local)
  assert.deepEqual(next,{...idle,state:'external',work:{key:c,ids:['cli','web','last']}})
  confirm(next.work)
  const resumed=pick(incoming,local)
  assert.deepEqual(resumed,{...idle,state:'local',work:{key:b,ids:['next']}})
  confirm(resumed.work)
  assert.deepEqual(pick(incoming,local),idle)
  assert.deepEqual(reads,[a,c,b])
})

test('web and CLI share nanosecond FIFO, then id order, even with an older catalog alias',()=>{
  const incoming=[row('A',a,'web',2),row('z',b,'cli',1),row('Z',c,'web',1)]
  const local=[row('early',a),row('alias',c,'catalog',9)]
  for(const rows of [incoming,incoming.toReversed()]){
    assert.deepEqual(pick(rows,local),{...idle,state:'external',work:{key:c,ids:['Z','alias']}})
    assert.deepEqual(pick(rows.filter(r=>r.key!==c),local),
      {...idle,state:'external',work:{key:b,ids:['z']}})
  }
  assert.deepEqual(pick([],[row('z',b),row('a',a)]).work,{key:a,ids:['a']})
})

test('late vetoes on either side cover the whole key before choosing a single board',()=>{
  const incoming=[row('first',a,'cli'),row('held',a,'web',1,'review'),
    row('third',c,'web',2),row('veto-b',b,'web',99,'excluded')]
  const local=[row('second',b),row('veto-a',a,'catalog',100,'excluded')]
  const excluded=['first','held','veto-b','second','veto-a']
  assert.deepEqual(pick(incoming,local),{
    ...idle,state:'external',work:{key:c,ids:['third']},excluded
  })
  assert.deepEqual(pick(incoming.filter(r=>r.key!==c),local),{...idle,excluded})
})

test('reviews and unknown keys do not promote, veto or consume eligible local work',()=>{
  const incoming=[row('held',b,'web',1,'review'),row('missing',null,'cli'),
    row('refused',null,'web',2,'excluded')]
  const local=[row('pending',null),row('eligible',b)]
  const decisions={review:['missing','held','pending'],excluded:['refused']}
  assert.deepEqual(pick(incoming,local),{
    state:'local',work:{key:b,ids:['eligible']},...decisions
  })
  assert.deepEqual(pick(incoming,local.slice(0,1)),{...idle,...decisions})
})

test('coalescing survives equivalent replays, frozen inputs and changes to prior results',()=>{
  const receipt=row('receipt',a,'cli')
  const incoming=Object.freeze([receipt,{...receipt,receivedAt:'2026-12-21T00:00:00Z'}].map(Object.freeze))
  const local=Object.freeze([row('copy',a),row('other',b)].map(Object.freeze))
  const expected={...idle,state:'external',work:{key:a,ids:['receipt','copy']}}
  const result=pick(incoming,local)
  assert.deepEqual(result,expected)
  result.work.ids.length=0
  result.review.push('changed')
  assert.deepEqual(pick(incoming,local),expected)
})

test('a failed inbox check never consumes a partial snapshot or emits stale decisions',()=>{
  assert.deepEqual(pick([],[row('first',a)],false),unknown)
  assert.deepEqual(pick([row('user',a,'web')],[row('veto',a,'catalog',1,'excluded')],false),unknown)
  let calls=0
  const input={ready:false,get incoming(){calls++},get local(){calls++}}
  assert.deepEqual(pickStudioWork(input),unknown)
  assert.equal(calls,0)
})

test('reject mixed channels, malformed snapshots and conflicting receipts before returning work',()=>{
  const incoming=[row('external',a,'web')],local=[row('local',b)]
  const valid={ready:true,incoming,local}
  for(const change of [
    {ready:1},{ready:'true'},{ready:undefined},{incoming:null},{local:{}},{local:Array(1)},
    {incoming:local},{local:incoming},{local:[row('wrong',b,'scanner')]},
    {local:[...local,row('external',a)]},{incoming:[...incoming,row('external',b,'web')]},
    {local:[...local,{...row('bad',c),receivedAt:'invalid'}]}
  ])assert.throws(()=>pickStudioWork({...valid,...change}),TypeError)
})

test('do not run input accessors, proxy traps or custom iterators',()=>{
  let calls=0
  const trap=()=>{calls++;throw Error('private-marker')}
  const accessor={get:trap}
  const batch=[row('catalog',a)]
  Object.defineProperty(batch,Symbol.iterator,accessor)
  assert.deepEqual(pick([],batch).work,{key:a,ids:['catalog']})
  const traps={get:trap,getOwnPropertyDescriptor:trap}
  for(const local of [Object.defineProperty([],0,accessor),new Proxy(batch,traps),
    [new Proxy(batch[0],traps)],[Object.defineProperty({...batch[0]},'channel',accessor)],
    [Object.defineProperty({...batch[0]},'key',accessor)]]){
    assert.throws(()=>pick([],local),TypeError)
  }
  assert.throws(()=>pickStudioWork(Object.defineProperty({},'ready',accessor)),TypeError)
  assert.equal(calls,0)
})
