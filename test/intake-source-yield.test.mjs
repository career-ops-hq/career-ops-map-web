import assert from 'node:assert/strict'
import {test} from 'node:test'
import {sourceYield} from '../intake/source-yield.mjs'

const employer='employer_board',portal='portal'
const row=(key,listed,ats='sample',kind=employer)=>({key,kind,ats,listed})
const series=counts=>counts.map((n,i)=>row('private-'+i,n))

test('an empty cut and a group of silent sources have different reports',()=>{
  assert.deepEqual(sourceYield([]),{sources:0,listed:0,groups:[]})
  assert.deepEqual(sourceYield(series([0,0,0])),{sources:3,listed:0,groups:[{
    kind:employer,ats:'sample',sources:3,positive:0,listed:0,p50:0,p90:0,p99:0,max:0,
    top10:0,top200:0,atLeast1000:0,atLeast5000:0
  }]})
})

test('nearest ranks include every zero, thresholds include equality and a long tail is counted once',()=>{
  const counts=[...Array(900).fill(0),...Array(90).fill(1),2,10,95,999,1000,1001,4999,5000,5001,500000]
  const rows=series(counts)
  const expected={sources:1000,listed:518197,groups:[{
    kind:employer,ats:'sample',sources:1000,positive:100,listed:518197,p50:0,p90:0,p99:1,max:500000,
    top10:518107,top200:518197,atLeast1000:6,atLeast5000:3
  }]}
  assert.deepEqual(sourceYield(rows),expected)
  assert.deepEqual(sourceYield(rows.toReversed()),expected)
})

test('nearest ranks round up only between ranks and the top sums stop at 10 and 200',()=>{
  for(const [n,p50,p90,p99,top10,top200] of [
    [1,1,1,1,1,1],[10,5,9,10,55,55],[11,6,10,11,65,66],
    [200,100,180,198,1955,20100],[201,101,181,199,1965,20300]
  ]){
    const listed=n*(n+1)/2
    const rows=series(Array.from({length:n},(_,i)=>n-i))
    assert.deepEqual(sourceYield(rows),{sources:n,listed,groups:[{
      kind:employer,ats:'sample',sources:n,positive:n,listed,p50,p90,p99,max:n,top10,top200,
      atLeast1000:0,atLeast5000:0
    }]})
  }
})

test('equal volumes at both cutoffs fill exactly the available places',()=>{
  const rows=series([...Array(201).fill(1000),...Array(11).fill(5000)])
  assert.deepEqual(sourceYield(rows),{sources:212,listed:256000,groups:[{
    kind:employer,ats:'sample',sources:212,positive:212,listed:256000,p50:1000,p90:1000,
    p99:5000,max:5000,top10:50000,top200:244000,atLeast1000:212,atLeast5000:11
  }]})
})

test('a large portal stays separate from a namesake employer on the same ATS',()=>{
  const privateFields={name:'Private Works',url:'https://private.example/careers',board:'tenant'}
  const rows=Object.freeze([
    row('board\nsample\neu\ntenant',0),row('portal\nsample\ntenant',3500000,'sample',portal),
    row('board\nsample\nus\ntenant',12)
  ].map(item=>Object.freeze({...item,...privateFields})))
  const report=sourceYield(rows)
  assert.deepEqual(report,{sources:3,listed:3500012,groups:[
    {kind:portal,ats:'sample',sources:1,positive:1,listed:3500000,p50:3500000,p90:3500000,
      p99:3500000,max:3500000,top10:3500000,top200:3500000,atLeast1000:1,atLeast5000:1},
    {kind:employer,ats:'sample',sources:2,positive:1,listed:12,p50:0,p90:12,
      p99:12,max:12,top10:12,top200:12,atLeast1000:0,atLeast5000:0}
  ]})
  assert.doesNotMatch(JSON.stringify(report),/tenant|private|https:/i)
})

test('volume wins before ordinal kind and ATS, independently of group size or arrival order',()=>{
  const rows=[
    row('a',7,'alpha',portal),row('b',8,'alpha',portal),row('c',15,'alpha'),
    row('d',15,'Zed'),row('e',15,'__proto__'),row('f',0,'silent',portal),
    row('g',15,'Zed',portal),row('h',9,'constructor'),row('i',7,'constructor')
  ]
  const report=sourceYield(new Set(rows))
  assert.deepEqual(report.groups.map(g=>[g.kind,g.ats,g.listed]),[
    [employer,'constructor',16],[employer,'Zed',15],[employer,'__proto__',15],
    [employer,'alpha',15],[portal,'Zed',15],[portal,'alpha',15],[portal,'silent',0]
  ])
  assert.equal(report.sources,9)
  assert.equal(report.listed,91)
  assert.deepEqual(sourceYield(rows.toReversed()),report)
})

test('one traversal snapshots a reused row without parsing keys or accessing employer details',()=>{
  let traversals=0,reads=0
  const rows={
    *[Symbol.iterator](){
      traversals++
      const item={get url(){reads++;throw Error('private')}}
      yield Object.assign(item,row('Case',2))
      yield Object.assign(item,row('case',3))
      yield Object.assign(item,row('Case\n',5))
      yield Object.assign(item,row('board\nsample\n\naccount',6,'sample',portal))
      item.listed=-1
    }
  }
  const report=sourceYield(rows)
  assert.equal(traversals,1)
  assert.equal(reads,0)
  assert.deepEqual(report,sourceYield([row('a',2),row('b',3),row('c',5),row('d',6,'sample',portal)]))
})

function rejects(rows){
  assert.throws(()=>sourceYield(rows),error=>{
    assert(error instanceof Error)
    assert.equal(error.message,'Unable to measure source yield')
    assert.equal(error.stack,error.toString())
    assert.equal(error.cause,undefined)
    assert.deepEqual(Object.keys(error),[])
    return true
  })
}

test('repeating any opaque identity fails globally even after silent or unrelated rows',()=>{
  const key='https://private.example/account'
  for(const duplicate of [row(key,0),row(key,8),row(key,0,'other'),row(key,2,'other',portal)]){
    rejects([row(key,0),row('second',6),duplicate])
  }
})

test('a misplaced address or multiline account key cannot become a public ATS label',()=>{
  for(const ats of ['https://private.example/tenant','//private.example/jobs','team@private.example',
    'board\nsample\neu\naccount','portal\nsample\naccount']){
    rejects([row('first',2),row('second',7,ats,portal)])
  }
})

test('invalid input, incomplete records and unsafe counts fail without coercion',()=>{
  for(const input of [null,undefined,false,0,'','text',{},Promise.resolve([]),Array(1),
    [null],[42],[[]],[Object.create(row('inherited',1))]])rejects(input)
  const valid=row('private',2)
  for(const key of Object.keys(valid)){
    const missing={...valid}
    delete missing[key]
    rejects([missing])
    rejects([Object.defineProperty({...valid},key,{get(){throw Error('private')}})])
  }
  for(const field of ['key','ats']){
    for(const value of [null,'',' \t',42,true,[],{},Symbol(),'bad\ud800'])
      rejects([{...valid,[field]:value}])
  }
  for(const kind of ['','board','Portal',null,'__proto__',{},true])
    rejects([{...valid,kind}])
  for(const listed of [null,NaN,Infinity,-Infinity,-1,0.5,true,'0',0n,Number.MAX_SAFE_INTEGER+1])
    rejects([{...valid,listed}])
})

test('all safe totals remain exact and overflow fails both within and across groups',()=>{
  const max=Number.MAX_SAFE_INTEGER
  const counts=[max-2,1,-0,1]
  assert.deepEqual(sourceYield(series(counts)),{sources:4,listed:max,groups:[{
    kind:employer,ats:'sample',sources:4,positive:3,listed:max,p50:1,p90:max-2,p99:max-2,
    max:max-2,top10:max,top200:max,atLeast1000:1,atLeast5000:1
  }]})
  assert.deepEqual(sourceYield(series([-0])),sourceYield(series([0])))
  rejects(series([max,1]))
  rejects([row('a',max),row('b',1,'other')])
  rejects([row('a',2),row('b',max-1,'sample',portal)])
})

test('a late iterator failure stays private and an invalid row closes the iterator',()=>{
  const fail=()=>{throw Error('https://private.example/tenant')}
  rejects({[Symbol.iterator]:fail})
  rejects((function*(){yield row('first',3);fail()})())
  let closed=false
  function* stream(){
    try{
      yield row('first',2)
      yield row('second',-1)
    }finally{closed=true}
  }
  rejects(stream())
  assert.equal(closed,true)
})
