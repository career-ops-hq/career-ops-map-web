import assert from 'node:assert/strict'
import {test} from 'node:test'
import {readingShortfall} from '../intake/reading-shortfall.mjs'

const short={previous:80,observed:70,end:'short_of_total',largestTotal:58,largestTotalIds:55}
const absent={largestTotal:null,largestTotalIds:null}

function expect(row,reason,observedDrop,reportedGap){
  const result=readingShortfall(Object.freeze(row))
  assert.deepEqual(result,{reason,observedDrop,reportedGap})
  assert.deepEqual(Reflect.ownKeys(result).sort(),['observedDrop','reason','reportedGap'])
}

test('a same-locale gap and a change in card count are independent measurements',()=>{
  const row={previous:13050,observed:13044,end:'short_of_total',largestTotal:13932,largestTotalIds:13044}
  expect(row,'total-short',6,888)
  expect({...row,previous:12000},'total-short',0,888)
  expect({...row,previous:13044,largestTotalIds:13932},'total-short',0,null)
})

test('70 cards with a largest total of 58 do not tell which locale fell short',()=>{
  // Disjoint walks with 55 of 58 and 15 of 15 retain 55 for the first walk.
  expect(short,'total-short',10,3)
  // Both 58 of 58 plus 12 of 15 and 58 of 58 plus 12 of 58 retain
  // the first complete pair. A tie never replaces the earlier walk.
  expect({...short,largestTotalIds:58},'total-short',10,null)
})

test('overlapping locales, repeated IDs and rejected cards keep distinct denominators',()=>{
  // Two IDs in the largest walk and three in another share one ID.
  expect({...short,previous:4,observed:4,largestTotal:4,largestTotalIds:2},'total-short',0,2)
  // Four rows yield three IDs and only two cards after dropping a missing title.
  expect({...short,previous:5,observed:2,largestTotal:5,largestTotalIds:3},'total-short',3,2)
})

test('a short walk need not report any total or have a positive gap in the retained pair',()=>{
  // Repeated pages without progress can end a locale without a reported total.
  expect({...short,...absent,previous:20,observed:10},'total-short',10,null)
  expect({...short,largestTotal:0,largestTotalIds:0},'total-short',10,null)
  expect({...short,largestTotalIds:60},'total-short',10,null)
  expect({...short,observed:0,largestTotalIds:0},'total-short',80,58)
})

test('completed locale walks can exceed the first total or lack one entirely',()=>{
  const row={...short,end:'locales_read',previous:45,observed:30}
  expect({...row,...absent},'observed-only',15,null)
  expect({...row,largestTotal:30,largestTotalIds:30},'observed-only',15,null)
  // A total first supplied on the second page can change on the third.
  expect({...row,largestTotal:23,largestTotalIds:30},'observed-only',15,null)
  expect({...row,largestTotal:0,largestTotalIds:2},'observed-only',15,null)
})

test('tile endings distinguish the page cap, stalled progress and a shorter final page',()=>{
  const row={previous:120,...absent}
  expect({...row,observed:100,end:'at_page_cap'},'page-cap',20,null)
  expect({...row,observed:2,end:'ambiguous_end'},'uncertain-end',118,null)
  expect({...row,observed:3,end:'short_end'},'observed-only',117,null)
})

test('zero and safe integer boundaries need neither a sum nor a threshold',()=>{
  const max=Number.MAX_SAFE_INTEGER
  const row={...short,previous:max,observed:0,largestTotal:max,largestTotalIds:0}
  expect(row,'total-short',max,max)
  expect({...row,previous:0,observed:0},'total-short',0,max)
  expect({...row,...absent,end:'short_end',previous:0,observed:max},'observed-only',0,null)
})

function invalid(row){
  assert.throws(()=>readingShortfall(row),error=>{
    assert.equal(error.constructor,TypeError)
    assert.equal(error.message,'Invalid reading shortfall input')
    assert.equal(error.stack,error.toString())
    assert.equal(error.cause,undefined)
    assert.deepEqual(Object.keys(error),[])
    return true
  })
}

test('the adapter emits the two counters together and only for locale walks',()=>{
  for(const end of ['short_of_total','locales_read']){
    invalid({...short,end,largestTotal:null,largestTotalIds:0})
    invalid({...short,end,largestTotal:0,largestTotalIds:null})
  }
  for(const end of ['at_page_cap','short_end','ambiguous_end']){
    invalid({...short,end})
    invalid({...short,end,largestTotal:0,largestTotalIds:0})
  }
  // A positive deficit in the retained locale increments locales_short.
  invalid({...short,end:'locales_read'})
})

test('only explicit closed records with valid counts and supported exits are accepted',()=>{
  for(const row of [null,undefined,0,false,'',{},Object.assign([],short),Object.create(short),
    Object.assign(Object.create({}),short),{...short,other:0},{...short,[Symbol()]:0},
    Object.defineProperty({...short},'hidden',{value:1})])invalid(row)
  for(const key of Object.keys(short)){
    const row={...short}
    delete row[key]
    invalid(row)
    invalid({...row,extra:1})
    invalid({...short,[key]:undefined})
    invalid(Object.defineProperty({...short},key,{enumerable:false}))
  }
  for(const key of ['previous','observed'])invalid({...short,[key]:null})
  for(const key of ['previous','observed','largestTotal','largestTotalIds']){
    for(const n of [-1,0.5,NaN,Infinity,-Infinity,Number.MAX_SAFE_INTEGER+1,'1',true,1n,Object(1)])
      invalid({...short,[key]:n})
  }
  for(const end of ['at_request_cap','csb_empty','fault','partial','sharp-drop','short_end ',
    'constructor','__proto__',null,Symbol(),Object('short_of_total')])invalid({...short,...absent,end})
})

test('unexpected objects cannot expose input through access, coercion or diagnostics',()=>{
  let visits=0
  function trap(){visits++;throw Error('private data')}
  const hostile=new Proxy(short,{get:trap,getPrototypeOf:trap,ownKeys:trap,getOwnPropertyDescriptor:trap})
  invalid(hostile)
  const revoked=Proxy.revocable({},{})
  revoked.revoke()
  invalid(revoked.proxy)
  for(const key of Object.keys(short)){
    invalid(Object.defineProperty({...short},key,{get:trap}))
    invalid(Object.defineProperty({...short},key,{set:trap}))
    invalid({...short,[key]:{[Symbol.toPrimitive]:trap}})
    invalid({...short,[key]:hostile})
  }
  assert.equal(visits,0)
})

test('replaying a frozen projection with no prototype produces independent measurements',()=>{
  const row=Object.freeze(Object.assign(Object.create(null),short))
  const first=readingShortfall(row)
  first.reportedGap=0
  expect(row,'total-short',10,3)
})
