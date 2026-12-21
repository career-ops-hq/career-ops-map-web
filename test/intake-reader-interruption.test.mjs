import assert from 'node:assert/strict'
import test from 'node:test'
import {readerInterruption} from '../intake/reader-interruption.mjs'

const phases=['tiles','search','list']
const noText=[false,false,false,false,false]
const withText=[false,false,false,false,true]
const allFaults=[true,true,true,true,false]

test('the same fault exit distinguishes each phase and returns only a fresh reason and phase',()=>{
  for(const phase of phases){
    const first=readerInterruption(phase,503,...noText)
    assert.deepEqual(first,{phase,reason:'non_2xx'})
    assert.deepEqual(Reflect.ownKeys(first).sort(),['phase','reason'])
    assert.notEqual(first,readerInterruption(phase,503,...noText))
  }
})

test('a single signal explains a fault even when no HTTP status was recorded',()=>{
  const reasons=['transport','body_error','cut','refused']
  for(const [index,reason] of reasons.entries()){
    const flags=noText.with(index,true)
    assert.deepEqual(readerInterruption('search',null,...flags),{phase:'search',reason})
  }
})

test('earlier evidence wins even with a missing status, a failed HTTP response or partial text',()=>{
  const cases=[
    ['transport',true,true,true,true],
    ['body_error',false,true,true,true],
    ['cut',false,false,true,true],
    ['refused',false,false,false,true]
  ]
  for(const phase of phases)for(const hasText of [false,true]){
    for(const [reason,...flags] of cases){
      for(const status of [null,200,503])
        assert.deepEqual(readerInterruption(phase,status,...flags,hasText),{phase,reason})
      assert.deepEqual(readerInterruption(phase,304,...flags,hasText),{phase,reason:'not_modified'})
    }
  }
})

test('protected statuses and all 3xx statuses other than 304 stay outside generic faults',()=>{
  const excluded=[401,403,429]
  for(let status=300;status<400;status++)if(status!==304)excluded.push(status)
  for(const status of excluded)for(let mask=0;mask<32;mask++){
    const flags=noText.map((_,i)=>Boolean(mask&(1<<i)))
    assert.equal(readerInterruption('search',status,...flags),null)
  }
})

test('status precedes missing text and a successful response with text needs no diagnosis',()=>{
  for(const flags of [noText,withText]){
    assert.deepEqual(readerInterruption('list',304,...flags),{phase:'list',reason:'not_modified'})
    assert.deepEqual(readerInterruption('list',null,...flags),{phase:'list',reason:'missing_status'})
    for(const status of [100,199,400,402,404,428,430,500,599])
      assert.deepEqual(readerInterruption('list',status,...flags),{phase:'list',reason:'non_2xx'})
  }
  for(const status of [200,204,206,299]){
    assert.deepEqual(readerInterruption('tiles',status,...noText),{phase:'tiles',reason:'no_text'})
    assert.equal(readerInterruption('tiles',status,...withText),null)
  }
})

test('reject incomplete or ambiguous inputs before choosing even the highest priority reason',()=>{
  const args=['list',304,...allFaults]
  for(let n=0;n<args.length;n++)assert.equal(readerInterruption(...args.slice(0,n)),null)
  assert.equal(readerInterruption(...args,'extra'),null)
  for(const phase of ['',' tile','Tiles','search ','other','https://example.test',null,Object('list')])
    assert.equal(readerInterruption(phase,304,...allFaults),null)
  for(const status of [-1,0,99,199.5,304.1,599.5,600,NaN,Infinity,-Infinity,'304',304n,false,Object(304)])
    assert.equal(readerInterruption('list',status,...allFaults),null)
  for(let i=2;i<args.length;i++)for(const value of [null,0,1,'','false','true',Object(false)])
    assert.equal(readerInterruption(...args.with(i,value)),null)
})

test('hostile inputs in any position are neither inspected nor coerced',()=>{
  let visits=0
  function trap(){visits++;throw Error('unexpected access')}
  const hostile=new Proxy({},{
    get:trap,has:trap,ownKeys:trap,getPrototypeOf:trap,getOwnPropertyDescriptor:trap
  })
  const revoked=Proxy.revocable({},{})
  revoked.revoke()
  const args=['tiles',304,...allFaults]
  for(const value of [undefined,Symbol(),[],{},hostile,revoked.proxy,trap]){
    for(let i=0;i<args.length;i++)assert.equal(readerInterruption(...args.with(i,value)),null)
  }
  assert.equal(visits,0)
})
