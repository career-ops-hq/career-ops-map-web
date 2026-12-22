import assert from 'node:assert/strict'
import {test} from 'node:test'
import {discoveryHistory} from '../intake/discovery-history.mjs'

const board=(ats,account,region='')=>['board',ats,region,account].join('\n')
const workday=board('workday','Orchid/wd5/Open')
const oracle=board('oraclecloud','orchid.fa.eu.ocs.oraclecloud2.com/Open')
const phenom=board('phenom','careers.orchid.example')
const lever=board('lever','Orchid','eu')
const fact=(key,reason)=>({key,reason})
const scope=(ats,complete=true)=>({ats,complete})
const review={state:'review',reasons:[]}
const hold={state:'hold',reasons:[]}

function rejects(keys,facts,coverage){
  assert.throws(()=>discoveryHistory(keys,facts,coverage),error=>{
    assert(error instanceof TypeError)
    assert.equal(error.message,'Invalid discovery history input')
    assert.equal(error.stack,error.toString())
    assert.equal(error.cause,undefined)
    assert.deepEqual(Object.keys(error),[])
    return true
  })
}

test('absence requires explicit, complete coverage of the exact provider',()=>{
  assert.deepEqual(discoveryHistory([],[],[]),[])
  assert.deepEqual(discoveryHistory([],[fact(workday,'prior')],[scope('workday')]),[])
  assert.deepEqual(discoveryHistory([workday,workday],[],[]),[hold,hold])
  const coverage=[scope('workday'),scope('oraclecloud',false),scope('lever')]
  const keys=[workday,oracle,phenom,lever,board('lever','Orchid','us'),workday]
  assert.deepEqual(discoveryHistory(keys,[],coverage),[review,hold,hold,review,review,review])
})

test('all reason subsets survive replays in priority order, regardless of coverage',()=>{
  const priority=['blocked','covered','pending','prior']
  for(let subset=0;subset<16;subset++){
    const reasons=priority.filter((_,index)=>subset&(1<<index))
    const facts=reasons.flatMap(reason=>[fact(phenom,reason),fact(phenom,reason)])
    for(const coverage of [[],[scope('phenom',false)],[scope('phenom')]]){
      const fallback=coverage[0]?.complete?'review':'hold'
      const expected=[{state:reasons[0]??fallback,reasons}]
      assert.deepEqual(discoveryHistory([phenom],facts,coverage),expected)
      assert.deepEqual(discoveryHistory([phenom],facts.toReversed(),coverage),expected)
    }
  }
})

test('mixed decisions retain every input position without source fields or shared results',()=>{
  const keys=Object.freeze([oracle,lever,workday,phenom,oracle,lever])
  const facts=Object.freeze([
    fact(oracle,'pending'),fact(workday,'prior'),fact(phenom,'covered'),
    fact(oracle,'prior'),fact(phenom,'blocked'),fact(oracle,'covered'),
    fact(workday,'pending'),fact(board('lever','other'),'blocked')
  ].map(Object.freeze))
  const coverage=Object.freeze([scope('oraclecloud',false),scope('lever')].map(Object.freeze))
  const known={state:'covered',reasons:['covered','pending','prior']}
  const expected=[known,review,{state:'pending',reasons:['pending','prior']},
    {state:'blocked',reasons:['blocked','covered']},known,review]
  const results=discoveryHistory(keys,facts,coverage)
  assert.deepEqual(results,expected)
  assert.deepEqual(discoveryHistory(keys.toReversed(),facts.toReversed(),coverage.toReversed()),
    expected.toReversed())
  assert.notEqual(results[0],results[4])
  assert.notEqual(results[0].reasons,results[4].reasons)
  assert.notEqual(results[1].reasons,results[5].reasons)
  for(const item of results)assert.deepEqual(Reflect.ownKeys(item).sort(),['reasons','state'])
})

test('only an exact board matches, never a related account, host, region or spelling',()=>{
  const known=[workday,oracle,phenom,lever]
  const variants=[
    board('workday','Orchid/wd05/Open'),board('workday','Orchid/wd5/Campus'),
    board('workday','Orchid/wd5/open'),board('workday','orchid/wd5/Open'),
    board('workday','Orchid'),board('oraclecloud','Orchid'),
    board('oraclecloud','orchid.fa.eu.ocs.oraclecloud2.com/Campus'),
    board('oraclecloud','orchid.fa.us.ocs.oraclecloud2.com/Open'),
    board('oraclecloud','orchid.fa.eu.ocs.oraclecloud.com/Open'),
    board('phenom','jobs.orchid.example'),board('lever','Orchid','us'),
    board('lever','Orchid'),board('other-ats','Orchid','eu')
  ]
  const coverage=['workday','oraclecloud','phenom','lever','other-ats'].map(ats=>scope(ats))
  const facts=known.map(key=>fact(key,'blocked'))
  assert.deepEqual(discoveryHistory(variants,facts,coverage),variants.map(()=>review))
  assert.deepEqual(discoveryHistory(variants,facts,[]),variants.map(()=>hold))
})

test('each iterable is consumed once and mutable projections are read before advancing',()=>{
  let traversals=0
  function once(rows){
    let started=false
    return {*[Symbol.iterator](){
      assert.equal(started,false)
      started=true
      traversals++
      yield* rows
    }}
  }
  function* facts(){
    const row=Object.assign(Object.create(null),fact(workday,'prior'))
    yield row
    Object.assign(row,fact(oracle,'pending'))
    yield row
  }
  function* coverage(){
    const row=Object.assign(Object.create(null),scope('lever'))
    yield row
    Object.assign(row,scope('phenom',false))
    yield row
  }
  const keys=new Set([lever,oracle,workday,phenom])
  assert.deepEqual(discoveryHistory(once(keys),once(facts()),once(coverage())),[
    review,{state:'pending',reasons:['pending']},{state:'prior',reasons:['prior']},hold
  ])
  assert.equal(traversals,3)
})

test('unrecognized leads are held in place while the same keys invalidate facts',()=>{
  let conversions=0
  const fake={toString(){conversions++;return workday}}
  const longest='z'.repeat(64)
  const valid=board(longest,'Unit').padEnd(1024,'x')
  const invalid=[
    null,undefined,0,false,Symbol(),fake,[workday],'',' ','\ud800',valid+'x',
    'portal\nlever\n\nOrchid',lever+'\nextra',board('lever','a/b'),board('lever','..'),
    board('lever','name@example.test'),board('workday','Orchid/wd5'),
    board('workday','Orchid/wd5/Open','eu'),board('oraclecloud','orchid.fa.oraclecloud.com'),
    board('oraclecloud','orchid.fa.oraclecloud.com/Site/More'),
    board('icims','Unit'),board('rippling','Unit')
  ]
  const coverage=[scope('lever'),scope('workday'),scope('oraclecloud'),scope(longest)]
  assert.deepEqual(discoveryHistory([valid,...invalid,lever],[],coverage),
    [review,...invalid.map(()=>hold),review])
  for(const key of invalid)rejects([],[fact(workday,'covered'),fact(key,'prior')],[])
  assert.equal(conversions,0)
})

test('duplicate or invalid coverage aborts the batch even without leads',()=>{
  for(const a of [true,false])for(const b of [true,false]){
    rejects([],[],[scope('lever',a),scope('workday'),scope('lever',b)])
  }
  for(const ats of ['',null,false,1,{},['lever'],Symbol(),'Workday','workday ','lever\n\nUnit',
    'a'.repeat(65),'bad--ats','bad_ats','icims','rippling','-lever','lever-','\ud800']){
    rejects([lever],[],[scope('workday'),scope(ats)])
  }
  for(const complete of [null,undefined,0,1,'true','false',{},[],new Boolean(true)]){
    rejects([lever],[],[{ats:'lever',complete}])
  }
})

test('only the four projected reasons are valid, including for unrelated facts',()=>{
  for(const reason of ['','hold','review','registered','rejected','Blocked','prior ','constructor',
    '__proto__',null,undefined,true,0,[],{},Symbol(),new String('covered')]){
    rejects([lever],[fact(lever,'blocked'),fact(oracle,reason)],[scope('lever')])
  }
})

test('both projections require exactly two own data fields and never invoke traps',()=>{
  let reads=0
  function trap(){reads++;throw Error('private data')}
  for(const row of [scope('lever'),fact(lever,'blocked')]){
    const [first,second]=Object.keys(row)
    for(const input of [null,undefined,0,'',false,[],{},[row],{[first]:row[first]},
      {[second]:row[second]},Object.create(row),{...row,extra:'private'},
      {...row,[Symbol()]:true},Object.defineProperty({...row},second,{enumerable:false}),
      {[first]:row[first],get [second](){return trap()}},
      {get [first](){return trap()},[second]:row[second]},
      new Proxy(row,{get:trap,getPrototypeOf:trap,ownKeys:trap,getOwnPropertyDescriptor:trap})]){
      if(first==='ats')rejects([lever],[],[input])
      else rejects([lever],[input],[])
    }
  }
  assert.equal(reads,0)
})

test('malformed streams and late failures never expose input or return partial output',()=>{
  const fail=()=>{throw Error('private https://private.example/path')}
  const valid=[[lever],[fact(lever,'blocked')],[scope('lever')]]
  for(const [index,rows] of valid.entries()){
    const failing={*[Symbol.iterator](){yield* rows;fail()}}
    for(const bad of [null,undefined,0,{},'',lever,new String(lever),{length:0},
      {get [Symbol.iterator](){fail()}},failing]){
      rejects(...valid.with(index,bad))
    }
  }
  let closed=0
  function* broken(rows){
    try{yield* rows;yield null}finally{closed++}
  }
  rejects([],broken(valid[1]),[])
  rejects([],[],broken(valid[2]))
  assert.equal(closed,2)
})
