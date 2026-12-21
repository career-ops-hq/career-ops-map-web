import assert from 'node:assert/strict'
import {test} from 'node:test'
import {verifyFirstReadState as verify} from '../intake/first-read-state.mjs'

const readingAt='2024-02-29T23:59:59Z'
const digest='0123456789abcdef'.repeat(4)
// The reader includes the tenth identity even though it exceeds the
// public card's posting ID limit. Only the first nine reach the index.
const ids=Array.from({length:10},(_,i)=>'R10'+i+(i===9?'x'.repeat(201):'')+':Example-District')
const times=at=>({last_reading_at:at,last_complete_reading_at:at,full_read_at:at})
function input(changes={}){
  return {
    previous:{},registryRowDigest:digest,readingAt,visibleIds:ids.slice(0,9).reverse(),
    next:{complete_ids:[...ids],due_at:'2024-03-01T02:50:00Z',failures:0,
      ...times(readingAt),interval:10800,registry_row_digest:digest,...changes}
  }
}

function invalid(value){
  assert.throws(()=>verify(value),error=>{
    assert.equal(error.constructor,Error)
    assert.equal(error.message,'First read state verification failed')
    assert.equal(error.stack,error.toString())
    assert.equal(error.cause,undefined)
    assert.deepEqual(Object.keys(error),[])
    return true
  })
}

test('CN-62 retains all ten IDs when only nine postings produce cards',()=>{
  const data=input(),before=structuredClone(data)
  for(const item of [data.previous,data.visibleIds,data.next.complete_ids,data.next,data])Object.freeze(item)
  assert.deepEqual(verify(data),{visible:9,included:10})
  assert.deepEqual(verify(data),{visible:9,included:10})
  assert.deepEqual(data,before)
})

test('one visible ID can be the entire included history',()=>{
  const complete_ids=['__proto__']
  assert.deepEqual(verify({...input({complete_ids}),visibleIds:complete_ids}),{visible:1,included:1})
})

test('an unrelated addition cannot balance any missing visible ID at the same total',()=>{
  for(const lost of input().visibleIds){
    const complete_ids=ids.filter(id=>id!==lost)
    complete_ids.push('R999:Private')
    assert.equal(complete_ids.length,ids.length)
    invalid(input({complete_ids}))
  }
  const visibleIds=[...ids,'R999:Private']
  invalid({...input(),visibleIds})
  invalid({...input(),visibleIds:[ids[0],ids[0]]})
  invalid({...input(),visibleIds:['constructor']})
})

test('match exact IDs in registry string order, including prototype names and non-BMP characters',()=>{
  // The reader compares with < and >. A supplementary character sorts
  // before U+E000 by its leading UTF-16 code unit.
  const ordered=['10','2','A','__proto__','a','constructor','e\u0301','hasOwnProperty','toString','é','\u{10000}','\ue000']
  const data={...input({complete_ids:ordered}),visibleIds:ordered.toReversed()}
  assert.deepEqual(verify(data),{visible:ordered.length,included:ordered.length})
  for(let i=1;i<ordered.length;i++){
    const swapped=[...ordered]
    swapped.splice(i-1,2,ordered[i],ordered[i-1])
    invalid({...data,next:{...data.next,complete_ids:swapped}})
  }
  for(const near of ['E\u0301','A ','Constructor','__Proto__'])
    invalid({...data,visibleIds:[near]})
})

test('a first reading starts empty and has exactly the eight native state fields',()=>{
  for(const bad of [null,undefined,0,false,'',[],{previous:{}}])invalid(bad)
  for(const previous of [null,undefined,[],false,'',0,{failures:0},{complete_ids:[]},
    {last_reading_at:readingAt},JSON.parse('{"__proto__":{}}')])invalid({...input(),previous})
  for(const next of [null,undefined,[],false,'',0,{}])invalid({...input(),next})
  for(const field of Object.keys(input().next)){
    const data=input()
    delete data.next[field]
    invalid(data)
    data.next.unexpected='private'
    invalid(data)
  }
  for(const field of ['validator','split_parked','split_cycle_count','first_trip_at','__proto__'])
    invalid(input({[field]:null}))
  const data=input()
  data.previous=Object.create(null)
  data.next=Object.assign(Object.create(null),data.next)
  assert.deepEqual(verify(data),{visible:9,included:10})
})

test('both registry digests must match at every position and use lowercase SHA-256 hex',()=>{
  for(let i=0;i<digest.length;i++){
    const different=digest.slice(0,i)+(digest[i]==='0'?'1':'0')+digest.slice(i+1)
    invalid(input({registry_row_digest:different}))
    invalid({...input(),registryRowDigest:different})
  }
  for(const bad of [null,undefined,1,[digest],digest.toUpperCase(),digest.slice(1),digest+'0',digest+'\n','g'+digest.slice(1)])
    invalid({...input({registry_row_digest:bad}),registryRowDigest:bad})
})

test('all reading times must agree and the due time must be strictly later, independently of interval',()=>{
  const later='2024-03-01T00:00:00Z'
  for(const field of Object.keys(times(readingAt)))invalid(input({[field]:later}))
  invalid({...input(),readingAt:later})
  for(const due_at of ['2024-02-29T23:59:58Z',readingAt])invalid(input({due_at}))
  // The native schedule uses the round's anchor, which may precede the reading.
  assert.deepEqual(verify(input({due_at:later})),{visible:9,included:10})
  assert.deepEqual(verify(input({interval:1})),{visible:9,included:10})
  for(const failures of [null,false,'0',-1,1,0.5])invalid(input({failures}))
  for(const interval of [null,true,'1',0,-1,0.5,NaN,Infinity,Number.MAX_SAFE_INTEGER+1])invalid(input({interval}))
})

test('even matching clocks must be real calendar seconds in canonical UTC',()=>{
  for(const bad of [null,0,true,[],{},'0000-01-01T00:00:00Z','2025-02-29T01:00:00Z','2026-04-31T12:00:00Z',
    '2026-13-01T00:00:00Z','2026-03-01T24:00:00Z','2026-03-01T23:59:60Z','2026-03-01T12:00:00.000Z',
    '2026-03-01T12:00:00+00:00','2026-03-01 12:00:00Z','2026-03-01T12:00:00z','2026-03-01T12:00:00Z\n']){
    invalid({...input({...times(bad),due_at:'2030-01-01T00:00:00Z'}),readingAt:bad})
    invalid(input({due_at:bad}))
  }
})

test('reject malformed or duplicate evidence even if it would not produce a card',()=>{
  for(const bad of [null,undefined,{},false,ids[0],[]]){
    invalid(input({complete_ids:bad}))
    invalid({...input(),visibleIds:bad})
  }
  for(const bad of [null,42,{},[],true,'\ud800',ids.at(-1),ids[0]])
    invalid(input({complete_ids:[...ids,bad]}))
  for(const bad of ['',' '])invalid(input({complete_ids:[bad,...ids]}))
  for(let code=0;code<=159;code++){
    if(code>=32&&code<127)continue
    invalid(input({complete_ids:[...ids,'Z'+String.fromCharCode(code)+'private']}))
  }
  invalid({...input(),visibleIds:[null]})
  invalid({...input(),visibleIds:[ids[0],{}]})
})

test('a large reverse-order visible subset leaves extra included IDs intact',()=>{
  const complete_ids=Array.from({length:40000},(_,i)=>'R'+String(i).padStart(6,'0'))
  const visibleIds=complete_ids.filter((_,i)=>i%4!==0).reverse()
  assert.deepEqual(verify({...input({complete_ids}),visibleIds}),{visible:30000,included:40000})
})
