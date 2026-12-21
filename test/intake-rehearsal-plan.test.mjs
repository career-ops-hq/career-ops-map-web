import assert from 'node:assert/strict'
import test from 'node:test'
import {rehearsalPlan} from '../intake/rehearsal-plan.mjs'

const steps=['build','replay','map','store','comparison']
const hashes=['input','join','map','store','comparison']
const flags=names=>Object.fromEntries(steps.map(key=>[key,names.includes(key)]))
const all=flags(steps)

function fixture(mode='routine'){
  const current=Object.fromEntries(hashes.map((key,i)=>[key,i.toString(16).repeat(64)]))
  return {mode,current,previous:{basis:{...current},checks:{...all}}}
}

function expect(request,work){
  const plan=rehearsalPlan(request)
  assert.deepEqual(Reflect.ownKeys(plan),steps)
  assert.deepEqual(plan,flags(work))
}

test('first and final runs require all five checks, while complete routine evidence needs none',()=>{
  const request=fixture()
  expect(request,[])
  expect({...request,previous:null},steps)
  expect(fixture('final'),steps)
  expect({...fixture('final'),previous:null},steps)
})

test('verified replay follows the policy across cuts, but failed builds invalidate it',()=>{
  const request=fixture()
  request.current.input='a'.repeat(64)
  expect(request,['build','map','store','comparison'])
  request.previous.checks.build=false
  expect(request,steps)
  request.previous.checks.build=true
  request.previous.checks.replay=false
  expect(request,steps)
  request.previous.checks.replay=true
  request.current.join='b'.repeat(64)
  expect(request,steps)
})

test('branch evidence expires independently and comparison follows either branch',()=>{
  const request=fixture()
  request.previous.checks.comparison=false
  expect(request,['comparison'])
  request.previous.checks.map=false
  expect(request,['map','comparison'])
  request.previous.checks.comparison=true
  request.current.store='e'.repeat(64)
  expect(request,['map','store','comparison'])
  request.previous.checks.map=true
  expect(request,['store','comparison'])
})

// The oracle unions the required actions of each individual event.
const changed={
  input:['build','map','store','comparison'],join:steps,
  map:['map','comparison'],store:['store','comparison'],comparison:['comparison']
}
const missing={
  build:steps,replay:steps,map:['map','comparison'],store:['store','comparison'],comparison:['comparison']
}

function* subsets(keys){
  for(let mask=0;mask<2**keys.length;mask++)yield keys.filter((_,i)=>mask&(1<<i))
}

for(const mode of ['routine','final']){
  test(mode+' matches all 32 fingerprint changes crossed with all 32 evidence states',()=>{
    for(const edits of subsets(hashes)){
      for(const absent of subsets(steps)){
        const request=fixture(mode)
        for(const key of edits)request.current[key]='f'.repeat(64)
        for(const key of absent)request.previous.checks[key]=false
        const work=[...edits.flatMap(key=>changed[key]),...absent.flatMap(key=>missing[key])]
        expect(request,mode==='final'?steps:work)
      }
    }
  })
}

function reject(request){
  assert.throws(()=>rehearsalPlan(request),error=>{
    assert.ok(error instanceof TypeError)
    assert.equal(error.message,'Invalid rehearsal input')
    assert.equal(error.stack,error.toString())
    assert.equal(Object.hasOwn(error,'cause'),false)
    return true
  })
}

test('invalid envelopes and modes fail even when there is no evidence to reuse',()=>{
  for(const bad of [undefined,null,'routine',true,1,[],{},new Map()]){
    reject(bad)
    reject({...fixture(),current:bad,previous:null})
    if(bad!==null)reject({...fixture(),previous:bad})
  }
  for(const mode of ['','final ','Routine','publish',false,null,1,['routine'],new String('routine')]){
    reject({...fixture(),mode,previous:null})
  }
  const first=fixture()
  first.current.input=''
  reject({...first,previous:null})
})

test('all ten digest positions require canonical lowercase SHA-256 text',()=>{
  const text='a'.repeat(64)
  for(const key of hashes){
    for(const bad of [null,undefined,0,false,'',text.slice(1),text+'0',text.toUpperCase(),
      'g'+text.slice(1),text+'\n',' '+text,[text],new String(text),{digest:text}]){
      const request=fixture()
      request.current[key]=bad
      request.previous.basis[key]=bad
      reject(request)
      request.current[key]=text
      reject(request)
      request.current[key]=bad
      request.previous.basis[key]=text
      reject(request)
    }
  }
})

test('truthy claims and false-like values cannot replace verified booleans',()=>{
  for(const key of steps){
    for(const bad of [undefined,null,0,1,'true','false',1n,[],new Boolean(true),{verified:true}]){
      const request=fixture()
      request.previous.checks[key]=bad
      reject(request)
    }
  }
  const request=fixture('final')
  request.previous.checks.build=false
  request.previous.checks.comparison='private-marker'
  reject(request)
  request.previous.checks.comparison=true
  request.previous.basis.store='private-marker'
  reject(request)
})

const records=x=>[x,x.current,x.previous,x.previous.basis,x.previous.checks]

test('all fields must be own enumerable data, without extras or getter calls',()=>{
  let reads=0
  for(const [i,record] of records(fixture()).entries()){
    for(const key of Object.keys(record)){
      const request=fixture()
      const target=records(request)[i]
      const value=target[key]
      delete target[key]
      reject(request)
      Object.setPrototypeOf(target,{[key]:value})
      reject(request)
      Object.setPrototypeOf(target,Object.prototype)
      Object.defineProperty(target,key,{value,configurable:true})
      reject(request)
      Object.defineProperty(target,key,{enumerable:true,get(){reads++;return value}})
      reject(request)
    }
    for(const extra of ['publish',Symbol('signature')]){
      const request=fixture()
      const target=records(request)[i]
      Object.defineProperty(target,extra,{value:true,configurable:true})
      reject(request)
      Object.defineProperty(target,extra,{enumerable:true})
      reject(request)
    }
    const custom=fixture()
    Object.setPrototypeOf(records(custom)[i],{verified:true})
    reject(custom)
  }
  assert.equal(reads,0)
})

test('no proxy traps, coercions or caller diagnostics escape',()=>{
  let calls=0
  function trap(){calls++;throw Error('private-marker')}
  const traps={get:trap,getPrototypeOf:trap,ownKeys:trap,getOwnPropertyDescriptor:trap}
  const bad={toString:trap,valueOf:trap,[Symbol.toPrimitive]:trap}
  const revoked=Proxy.revocable({},traps)
  revoked.revoke()
  reject(revoked.proxy)
  reject(new Proxy(fixture(),traps))
  for(const key of ['current','previous','basis','checks']){
    const request=fixture()
    const owner=Object.hasOwn(request,key)?request:request.previous
    owner[key]=new Proxy(owner[key],traps)
    reject(request)
  }
  const request=fixture()
  reject({...request,mode:bad})
  request.current.join=bad
  reject(request)
  assert.equal(calls,0)
})

test('key order and frozen null-prototype records do not affect decisions or share results',()=>{
  const request=fixture()
  request.previous.checks.store=false
  for(const record of records(request)){
    const entries=Object.entries(record).reverse()
    for(const [key] of entries)delete record[key]
    Object.setPrototypeOf(record,null)
    for(const [key,value] of entries)record[key]=value
    Object.freeze(record)
  }
  const first=rehearsalPlan(request)
  assert.deepEqual(first,flags(['store','comparison']))
  assert.notEqual(first,rehearsalPlan(request))
  expect(request,['store','comparison'])
})
