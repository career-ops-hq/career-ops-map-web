import assert from 'node:assert/strict'
import {test} from 'node:test'
import {firstReadCoverage} from '../intake/first-read-coverage.mjs'

const pending=['aster','birch','cedar','dahlia']
const recurring=['elm','fern']
const selected=[...recurring,...pending]
const batch={pending,selected,due:selected,deferred:[]}
const full={pending:4,deferred:0,ready:4,missing:0,delayed:0,covered:true}

test('a batch closed before four admissions misses all four despite two recurring reads',()=>{
  const earlier={...batch,selected:recurring,due:recurring}
  assert.deepEqual(firstReadCoverage(earlier),{...full,ready:0,missing:4,covered:false})
  assert.deepEqual(firstReadCoverage(batch),full)
})

test('an independent turn covers only its own pending page',()=>{
  const selected=['elm','cedar','fern','aster','dahlia']
  const plan={pending,selected,due:selected.toReversed(),deferred:['birch']}
  assert.deepEqual(firstReadCoverage(plan),{...full,ready:3,deferred:1})
  assert.deepEqual(firstReadCoverage({...plan,deferred:[]}),{...full,ready:3,missing:1,covered:false})
})

test('a selected first read outside its window is delayed even when all other pages are due',()=>{
  assert.deepEqual(firstReadCoverage({...batch,due:selected.slice(0,-1)}),
    {...full,ready:3,delayed:1,covered:false})
  assert.deepEqual(firstReadCoverage({...batch,due:pending}),full)
})

test('one page in each partition cannot be hidden by extra recurring reads',()=>{
  assert.deepEqual(firstReadCoverage({pending,selected:['elm','fern','cedar','aster'],
    due:['elm','cedar','fern'],deferred:['birch']}),
    {pending:4,deferred:1,ready:1,missing:1,delayed:1,covered:false})
})

test('empty demand, recurring work and a fully deferred registry are covered',()=>{
  const empty={pending:0,deferred:0,ready:0,missing:0,delayed:0,covered:true}
  assert.deepEqual(firstReadCoverage({pending:[],selected:[],due:[],deferred:[]}),empty)
  assert.deepEqual(firstReadCoverage({...batch,pending:[],due:recurring}),empty)
  assert.deepEqual(firstReadCoverage({pending,selected:[],due:[],deferred:pending}),
    {...full,deferred:4,ready:0})
})

test('compare exact opaque keys once, independently of order and input representation',()=>{
  const board='board\nworkable\n\nsample'
  const pages=Object.freeze([board,'A','a','__proto__'])
  const input=Object.freeze(Object.assign(Object.create(null),{
    pending:pages,selected:new Set(pages.toReversed()),due:pages,deferred:[]
  }))
  assert.deepEqual(firstReadCoverage(input),full)
  assert.deepEqual(firstReadCoverage(input),full)
  let opened=0
  function once(values){
    let used=false
    return {*[Symbol.iterator](){
      assert.equal(used,false)
      used=true
      opened++
      yield* values
    }}
  }
  assert.deepEqual(firstReadCoverage({pending:once(pages),selected:once(['a',board,'A']),
    due:once([board,'A']),deferred:once(['__proto__'])}),
    {...full,ready:2,deferred:1,delayed:1,covered:false})
  assert.equal(opened,4)
})

test('a custom array iterator defines which pages the reader actually accepted',()=>{
  const accepted=[...selected]
  accepted[Symbol.iterator]=function*(){
    for(let i=this.length-2;i>=0;i--)yield this[i]
  }
  assert.deepEqual(firstReadCoverage({...batch,selected:accepted,due:accepted}),
    {...full,ready:3,missing:1,covered:false})
  let calls=0
  Object.defineProperty(accepted,0,{get(){calls++;return 'elm'}})
  invalid({...batch,selected:accepted,due:[]})
  assert.equal(calls,0)
})

function invalid(input){
  assert.throws(()=>firstReadCoverage(input),error=>{
    assert.equal(error.constructor,TypeError)
    assert.equal(error.message,'Invalid first read coverage input')
    assert.equal(error.stack,error.toString())
    assert.equal(error.cause,undefined)
    assert.deepEqual(Object.keys(error),[])
    return true
  })
}

test('duplicates in every collection fail even when the repeated page is recurring',()=>{
  const valid={pending,selected:['aster','elm'],due:['aster','elm'],deferred:['birch']}
  for(const name of Object.keys(valid)){
    const rows=valid[name]
    invalid({...valid,[name]:[...rows,rows.at(-1)].values()})
  }
})

test('reject impossible claims even if their counts would balance',()=>{
  invalid({...batch,due:[...recurring,'other']})
  invalid({...batch,selected:recurring,due:['aster']})
  invalid({...batch,selected:recurring,due:recurring,deferred:['other']})
  invalid({...batch,deferred:['aster']})
  invalid({...batch,due:[],deferred:['aster']})
  invalid({...batch,selected:[],due:['aster'],deferred:pending})
})

test('malformed records, collections, keys and URLs cannot supply coverage',()=>{
  for(const bad of [null,undefined,[],{},Object.create(batch),{...batch,extra:1},
    {...batch,[Symbol('extra')]:1},Object.defineProperty({...batch},'hidden',{value:1})])invalid(bad)
  for(const name of Object.keys(batch)){
    const partial={...batch}
    delete partial[name]
    invalid(partial)
    for(const rows of [null,undefined,0,false,'','abc',Object(''),{},Array(1),{[Symbol.iterator]:null}])
      invalid({...batch,[name]:rows})
  }
  for(const key of [null,undefined,0,true,{},Object('key'),'',' \t\n','a\0b','\ud800',
    'https://example.test/jobs',' HTTP://example.test ','//example.test','ftp://example.test']){
    invalid({...batch,pending:[key]})
    invalid({...batch,selected:[key],due:[]})
  }
})

test('do not evaluate accessors, proxies or coercions and never relay iterator diagnostics',()=>{
  let calls=0,closed=0
  function trap(){calls++;throw Error('private key')}
  const traps={get:trap,getOwnPropertyDescriptor:trap,ownKeys:trap,getPrototypeOf:trap}
  invalid(new Proxy(batch,traps))
  invalid(Object.defineProperty({...batch},'pending',{get:trap}))
  invalid({...batch,pending:new Proxy(pending,traps)})
  invalid({...batch,pending:[{[Symbol.toPrimitive]:trap}]})
  invalid({...batch,pending:Object.defineProperty([],0,{get:trap})})
  invalid({...batch,pending:{get [Symbol.iterator](){return trap()}}})
  invalid({...batch,selected:{[Symbol.iterator]:()=>({get next(){return trap()}})}})
  invalid({...batch,due:{[Symbol.iterator]:()=>({next:()=>({get done(){return trap()}})})}})
  assert.equal(calls,0)
  function* broken(){
    yield 'aster'
    throw Error('private cursor')
  }
  function* conflict(){
    try{yield 'aster'}
    finally{closed++;throw Error('private cleanup')}
  }
  invalid({...batch,pending:broken()})
  invalid({...batch,deferred:conflict()})
  assert.equal(closed,1)
})
