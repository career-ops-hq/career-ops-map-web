// Exercise cache ownership without booting workers or requiring an edition.
import assert from 'node:assert/strict'
import test from 'node:test'
import {mkdtempSync,readdirSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {lru} from '../lru.mjs'
import {responseCache,posters,quota,workBudget} from '../cache.mjs'

test('both weight and entry limits apply and reads promote the current value',()=>{
  const cache=lru(2,5)
  cache.put('a',1,2)
  cache.put('b',2,3)
  assert.equal(cache.get('a'),1)
  cache.put('c',3,2)
  assert.equal(cache.get('b'),undefined)
  cache.put('c',4,4)
  assert.equal(cache.get('a'),undefined)
  assert.equal(cache.get('c'),4)
  assert.equal(cache.put('big',6,6),6)
  assert.equal(cache.get('big'),undefined)
  cache.remove('c')
  assert.equal(cache.get('c'),undefined)
  assert.equal(lru(0).put('uncached',1),1)
})

// Start both readers in the same turn. The first client vanishes before work starts,
// but cancelling that client must not cancel the second one.
test('coalesce concurrent API responses, tolerate one disconnect and retry errors',async()=>{
  const read=responseCache(4,64)
  const left={destroyed:true},right={destroyed:false}
  let calls=0
  const create=cancelled=>{
    calls++
    assert.equal(cancelled(),false)
    return {jobs:1}
  }
  const [a,b]=await Promise.all([read('key',left,create),read('key',right,create)])
  assert.equal(a,b)
  assert.equal(a.toString(),'{"jobs":1}')
  assert.equal(await read('key',right,create),a)
  assert.equal(calls,1)
  await assert.rejects(read('failed',left,cancelled=>{
    assert(cancelled())
    throw Error('Request closed')
  }),/Request closed/)
  assert.equal((await read('failed',right,create)).toString(),a.toString())
  assert.equal(calls,2)
  const large=()=>{calls++;return 'X'.repeat(65)}
  await read('large',right,large)
  await read('large',right,large)
  assert.equal(calls,4)
})

// Model the stored file with a tiny byte buffer so the cache contract can run
// without loading native drawing dependencies.
test('public posters deduplicate renders and an edition change invalidates their filenames',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'map-cache-test-'))
  t.after(()=>rmSync(dir,{force:true,recursive:true}))
  const cache=posters(dir,'first',10)
  const draw=()=>Buffer.from('poster')
  const [first,joiner]=await Promise.all([cache('city',draw),cache('city',assert.fail)])
  assert.equal(first.status,'MISS')
  assert.equal(joiner.status,'JOIN')
  assert.equal((await cache('city',assert.fail)).status,'HIT')
  const next=posters(dir,'second',10)
  assert.equal((await next('city',draw)).status,'MISS')
  assert.equal(readdirSync(dir).length,1)
})

test('quota is weighted, per-client and independent of cache hits',()=>{
  const charge=quota(2,0)
  charge('one',1.5)
  assert.throws(()=>charge('one'),{status:429})
  charge('one',.5)
  charge('two',2)
})

// Traffic limits count requests. Compute limits count the owner of the actual work
// once, even when other visitors join it.
test('one shared search consumes one unit of work while every visit counts',async()=>{
  const {visit,work}=workBudget({MAP_GLOBAL_BURST:'5',MAP_GLOBAL_PER_MINUTE:'1'})
  const read=responseCache(4,64)
  function get(key){
    visit('client',1)
    return read(key,{},()=>{work(1);return {jobs:1}})
  }
  await Promise.all(Array.from({length:35},()=>get('first')))
  await get('first')
  for(let i=0;i<4;i++)await get(i)
  assert.throws(()=>get('first'),{status:429})
  assert.throws(()=>work(1),{status:429})
  for(const env of [{MAP_GLOBAL_PER_MINUTE:''},{MAP_GLOBAL_BURST:'4'},{MAP_GLOBAL_BURST:'NaN'}]){
    assert.throws(()=>workBudget(env),/MAP_GLOBAL_BURST/)
  }
})

test('a limited request reports how many seconds its missing work costs',()=>{
  const charge=quota(5,30)
  charge('first',5)
  assert.throws(()=>charge('first',1),{status:429,retryAfter:2})
  assert.throws(()=>charge('first',5),{status:429,retryAfter:10})
})
