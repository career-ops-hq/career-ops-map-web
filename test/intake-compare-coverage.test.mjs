import assert from 'node:assert/strict'
import {test} from 'node:test'
import {classifyCoverage} from '../intake/compare-coverage.mjs'

const ref=n=>'jc_'+n.toString(16).padStart(24,'0')
const [a,b,c,d,e]=[0,1,2,3,4].map(ref)
const listed=id=>({id,state:'listed'})
const historical=id=>({id,state:'not_listed'})
const complete={complete:true,stopped:false}
const compare=(previous,current,reading=null)=>classifyCoverage({previous,current,reading})
const empty={before:0,retained:0,added:0,notListed:0,absent:0,unconfirmed:0}

test('empty pages, first listings and unrelated historical cards have distinct effects',()=>{
  assert.deepEqual(compare([],[]),empty)
  assert.deepEqual(compare([],[historical(a)],complete),empty)
  assert.deepEqual(compare([],[historical(a),listed(b)]),{...empty,added:1})
  assert.deepEqual(compare([a],[listed(a),historical(b)]),{...empty,before:1,retained:1})
})

test('incomplete empty readings on seven separate pages leave all ten references unconfirmed',()=>{
  // Synthetic partition. No page borrows a match from any other page.
  let absent=0,unconfirmed=0
  for(const size of [1,2,1,2,1,2,1]){
    const previous=Array.from({length:size},(_,i)=>ref(absent+i))
    const result=compare(previous,[],{complete:false,stopped:false})
    assert.deepEqual(result,{...empty,before:size,absent:size,unconfirmed:size})
    absent+=result.absent
    unconfirmed+=result.unconfirmed
  }
  assert.equal(absent,10)
  assert.equal(unconfirmed,10)
})

test('equal active volumes can hide a replacement and an explicit change of state',()=>{
  const previous=[a,b,c]
  const current=[listed(d),historical(b),listed(a),listed(e),historical(ref(5))]
  const expected={before:3,retained:1,added:2,notListed:1,absent:1,unconfirmed:1}
  assert.deepEqual(compare(previous,current),expected)
  assert.deepEqual(compare(new Set(previous.toReversed()),new Set(current.toReversed()),complete),
    {...expected,unconfirmed:0})
})

test('only an uninterrupted complete reading clears unconfirmed and never changes absent',()=>{
  for(const reading of [null,complete,{complete:false,stopped:false},
    {complete:false,stopped:true},{complete:true,stopped:true}]){
    const unconfirmed=reading===complete?0:2
    assert.deepEqual(compare([a,b,c,d],[historical(a),listed(b)],reading),
      {before:4,retained:1,added:0,notListed:1,absent:2,unconfirmed})
    assert.deepEqual(compare([a,b],[],reading),{...empty,before:2,absent:2,unconfirmed})
    assert.deepEqual(compare([a,b],[historical(a),historical(b)],reading),{...empty,before:2,notListed:2})
  }
})

test('snapshot the reading before opening single-use cursors that reuse mutable rows',()=>{
  let opened=0,steps=0
  const reading={complete:true,stopped:true}
  class Stream {
    constructor(iterator){this.iterator=iterator}
    [Symbol.iterator](){
      assert.ok(this.iterator)
      const cursor=this.iterator
      this.iterator=null
      opened++
      return cursor
    }
  }
  function* cards(){
    // The cursor can reuse caller-owned storage as soon as it advances.
    reading.stopped=false
    const row=Object.create(null)
    for(const card of [listed(a),historical(b),listed(d),historical(e)]){
      steps++
      yield Object.assign(row,card)
    }
  }
  const input={previous:new Stream([a,b,c].values()),current:new Stream(cards()),reading}
  assert.deepEqual(classifyCoverage(input),{before:3,retained:1,added:1,notListed:1,absent:1,unconfirmed:1})
  assert.equal(opened,2)
  assert.equal(steps,4)
})

test('frozen records are repeatable and results retain neither private data nor shared state',()=>{
  const freeze=record=>Object.freeze(Object.assign(Object.create(null),record))
  const previous=Object.freeze([ref(15),a])
  const current=Object.freeze([freeze(listed(a)),freeze(historical(ref(15)))])
  const input=freeze({previous,current,reading:freeze(complete)})
  const first=classifyCoverage(input)
  const expected={...empty,before:2,retained:1,notListed:1}
  assert.deepEqual(first,expected)
  const second=classifyCoverage(input)
  assert.notEqual(first,second)
  assert.deepEqual(second,expected)
  assert.deepEqual(compare([a],[]),{...empty,before:1,absent:1,unconfirmed:1})
})

function invalid(input){
  assert.throws(()=>classifyCoverage(input),error=>{
    assert.equal(error.constructor,TypeError)
    assert.equal(error.message,'Invalid coverage input')
    assert.equal(error.stack,error.toString())
    assert.equal(error.cause,undefined)
    assert.deepEqual(Object.keys(error),[])
    return true
  })
}

const sample={previous:[a,b],current:[listed(a)],reading:complete}
const records=[
  [sample,x=>x],[complete,x=>({...sample,reading:x})],[listed(a),x=>({...sample,current:[x]})]
]

test('duplicates abort either collection, even for unrelated historical cards or conflicting states',()=>{
  invalid({...sample,previous:[a,b,a]})
  for(const id of [a,c]){
    for(const first of [listed(id),historical(id)]){
      for(const last of [listed(id),historical(id)])
        invalid({...sample,current:[first,listed(b),last]})
    }
  }
})

test('references, states and both reading flags must be canonical without coercion',()=>{
  for(const id of [null,undefined,1,1n,false,Object(a),listed(a),'',a.slice(1),a.slice(0,-1),a+'0',
    a+'\n',' '+a,'JC_'+a.slice(3),'jc_'+'A'.repeat(24),'jc_'+'g'.repeat(24)]){
    invalid({...sample,previous:[id]})
    invalid({...sample,current:[listed(id)]})
  }
  for(const state of [null,undefined,0,false,'','missing','LISTED','listed\n','not-listed',Object('listed')])
    invalid({...sample,current:[{id:a,state}]})
  for(const value of [null,undefined,'true',0,1,Object(false)]){
    invalid({...sample,reading:{complete:value,stopped:true}})
    invalid({...sample,reading:{complete:false,stopped:value}})
  }
})

test('only exact data records and synchronous collections are accepted',()=>{
  for(const key of ['previous','current']){
    for(const rows of [null,undefined,'',Object(''),a,0,false,{},Array(1),{[Symbol.iterator]:null},
      {async *[Symbol.asyncIterator](){}}])invalid({...sample,[key]:rows})
  }
  for(const [record,wrap] of records){
    for(const bad of [undefined,0,false,'',[],{},Object.create(record),{...record,extra:'private'},
      {...record,[Symbol('extra')]:1},Object.defineProperty({...record},'extra',{value:1})])invalid(wrap(bad))
    for(const key of Object.keys(record)){
      const copy={...record}
      delete copy[key]
      invalid(wrap(copy))
      invalid(wrap({...copy,other:record[key]}))
    }
  }
  invalid(null)
  invalid({...sample,current:[null]})
})

test('accessors, proxy traps and implicit conversions never see private data',()=>{
  let calls=0
  function trap(){calls++;throw Error('private')}
  const accessor={get:trap}
  const traps={get:trap,getPrototypeOf:trap,getOwnPropertyDescriptor:trap,ownKeys:trap,apply:trap}
  for(const [record,wrap] of records){
    invalid(wrap(new Proxy(record,traps)))
    for(const key of Object.keys(record))
      invalid(wrap(Object.defineProperty({...record},key,accessor)))
  }
  const opaque={[Symbol.toPrimitive]:trap}
  invalid({...sample,previous:[opaque]})
  invalid({...sample,current:[listed(opaque)]})
  invalid({...sample,current:[{id:a,state:opaque}]})
  const method=new Proxy(trap,traps)
  for(const rows of [new Proxy([a],traps),Object.defineProperty([a],0,accessor),
    Object.create(Object.defineProperty({},Symbol.iterator,accessor)),
    {[Symbol.iterator]:method},{[Symbol.iterator](){return {next:method}}},
    {[Symbol.iterator](){return {get next(){return trap()}}}}])invalid({...sample,previous:rows})
  for(const name of ['value','done']){
    const step=Object.defineProperty({done:false,value:a},name,accessor)
    invalid({...sample,previous:{[Symbol.iterator]:()=>({next:()=>step})}})
  }
  assert.equal(calls,0)
})

test('early rejection closes the active cursor and hides iteration and cleanup failures',()=>{
  let closed=0,opened=0
  function* duplicate(value){
    try{
      yield value
      yield value
    }finally{
      closed++
      throw Error('private cleanup')
    }
  }
  function* broken(){
    opened++
    yield listed(a)
    throw Error('private cursor')
  }
  invalid({...sample,previous:duplicate(a),current:broken()})
  assert.equal(opened,0)
  invalid({...sample,current:duplicate(historical(c))})
  assert.equal(closed,2)
  invalid({...sample,current:broken()})
  assert.equal(opened,1)
  invalid({...sample,previous:{[Symbol.iterator](){throw Error('private open')}}})
})

test('custom array iterators cannot turn indexed getters into accepted references',()=>{
  let reads=0
  const rows=Object.assign([a,b],{*[Symbol.iterator](){yield this[1]}})
  assert.deepEqual(compare(rows,[listed(b)]),{...empty,before:1,retained:1})
  Object.defineProperty(rows,1,{get(){reads++;return b}})
  invalid({...sample,previous:rows})
  assert.equal(reads,0)
})
