import assert from 'node:assert/strict'
import {test} from 'node:test'
import {rankDirectory} from '../intake/directory-priority.mjs'
import {planRegistryDelivery} from '../intake/registry-delivery.mjs'

const key=(ats,board,region='')=>['board',ats,region,board].join('\n')
const row=(ats,board,historical=1,exact=false,region='')=>({key:key(ats,board,region),historical,exact})
const options={limit:30,perProvider:6}
const provider=item=>item.key.split('\n')[1]
const total=rows=>rows.reduce((n,item)=>n+item.historical,0)

test('reserve one turn per provider, then spend the remaining places by yield',()=>{
  const rows=Object.freeze([
    row('lever','a',100),row('lever','b',90),row('lever','c',80),
    row('lever','d',70),row('lever','e',69),row('ashby','a',12),
    row('ashby','b',11),row('greenhouse','a',75),row('greenhouse','b',65),
    row('other-ats','a',0)
  ].map(Object.freeze))
  const rank=(limit,perProvider)=>rankDirectory(rows,{limit,perProvider})
  assert.deepEqual(rank(8,4),[0,7,5,9,1,2,3,8])
  assert.deepEqual(rank(2,4),[0,7])
  assert.deepEqual(rank(12,1),[0,7,5,9])
  assert.deepEqual(rank(12,2),[0,7,5,9,1,8,6])
  assert.deepEqual(rank(0,4),[])
  assert.deepEqual(rank(12,0),[])
  assert.deepEqual(rankDirectory([],options),[])
})

test('one whole observation per key, without summing, borrowing exactness or losing precision',()=>{
  const max=Number.MAX_SAFE_INTEGER
  const rows=[
    row('ashby','a',max-1,true),row('ashby','a',max),row('ashby','a',max),
    row('lever','z',max,true),row('ashby','b',5),row('ashby','b',5,true),
    row('ashby','c',6),row('ashby','d',5),row('ashby','d',5)
  ]
  assert.deepEqual(rankDirectory(rows,options),[3,1,6,5,7])
})

test('break ties by literal link then binary UTF-8 key, sharing the cap across regions',()=>{
  const rows=['\u{10000}','\ue000','é','e\u0301','a','A'].map(name=>row('ashby',name))
  rows.push(row('ashby','A',1,true,'us'),row('ashby','A',1,false,'eu'),
    row('lever','A',1,true),row('constructor','A'))
  assert.deepEqual(rankDirectory(rows,{limit:20,perProvider:8}),[6,8,9,5,4,3,2,1,0,7])
  assert.deepEqual(rankDirectory(rows,{limit:20,perProvider:2}),[6,8,9,5])
})

function* permutations(items){
  if(!items.length)yield []
  for(const [i,item] of items.entries()){
    for(const rest of permutations(items.toSpliced(i,1)))yield [item,...rest]
  }
}

test('all file orders select the same observations, including conflicting repeats',()=>{
  const items=[
    row('ashby','a',10),row('ashby','a',5,true),row('ashby','b',10,true),
    row('lever','a',10),row('lever','b',10),row('greenhouse','a',1)
  ]
  let checked=0
  for(const rows of permutations(items)){
    const selected=rankDirectory(rows,{limit:4,perProvider:2}).map(i=>rows[i])
    assert.deepEqual(selected,[items[2],items[3],items[5],items[0]])
    checked++
  }
  assert.equal(checked,720)
})

test('one traversal snapshots reused rows and returns only zero-based positions',()=>{
  let traversals=0
  const rows={*[Symbol.iterator](){
    traversals++
    const item=Object.create(null)
    yield Object.assign(item,row('ashby','a',10))
    yield Object.assign(item,row('lever','a',4))
    yield Object.assign(item,row('ashby','b',12))
    item.key='changed'
  }}
  assert.deepEqual(rankDirectory(rows,Object.assign(Object.create(null),options)),[2,1,0])
  assert.equal(traversals,1)
})

function rejects(rows,config=options){
  assert.throws(()=>rankDirectory(rows,config),error=>{
    assert(error instanceof TypeError)
    assert.equal(error.message,'Invalid directory priority input')
    assert.equal(error.stack,error.toString())
    assert.equal(error.cause,undefined)
    assert.deepEqual(Object.keys(error),[])
    return true
  })
}

test('reject paused, grouped and malformed keys even after filling a quota',()=>{
  const valid=row('lever','a')
  for(const invalid of [
    key('icims','a'),key('rippling','a'),key('workday','legacy'),key('workday','unit/wd1/Site'),
    key('oraclecloud','legacy'),key('oraclecloud','unit.fa.oraclecloud.com/Site'),
    key('lever','..'),key('lever','a/site'),key('lever','a','x/y'),key('lever','a@b'),
    key('lever','\ud800'),key('lever','a'.repeat(1024)),key('Lever','a'),'board\nlever\na',
    'https://unit.invalid/jobs','',null,42,{}
  ]){
    const rows=[valid,{...valid,key:invalid,historical:0}]
    rejects(rows,{limit:1,perProvider:1})
    rejects(rows,{limit:0,perProvider:0})
  }
})

test('require plain records, exact booleans and nonnegative safe counts and caps',()=>{
  const valid=row('lever','a')
  for(const rows of [null,undefined,'',new String(''),{},false,Array(1),[null],[[valid]],
    [Object.create(valid)],[{...valid,url:'extra'}],[{...valid,[Symbol()]:1}],
    [{key:valid.key,historical:1}],[{...valid,exact:undefined}]])rejects(rows)
  for(const bad of [null,{},[],{limit:1},{perProvider:2},{...options,extra:true}])rejects([valid],bad)
  assert.throws(()=>rankDirectory([valid]),TypeError)
  for(const value of [-1,0.5,NaN,Infinity,-Infinity,Number.MAX_SAFE_INTEGER+1,null,'0',true,1n]){
    rejects([valid,{...valid,historical:value}])
    rejects([],{...options,limit:value})
    rejects([],{...options,perProvider:value})
  }
  for(const exact of [0,1,'true',null,{},new Boolean(false)])rejects([{...valid,exact}])
})

test('do not read accessors or proxies and mask iteration and cleanup failures',()=>{
  const valid=row('lever','a')
  let reads=0,closed=0
  const fail=()=>{throw Error('private input')}
  const trap=()=>{reads++;fail()}
  const traps={get:trap,getOwnPropertyDescriptor:trap,ownKeys:trap,getPrototypeOf:trap}
  rejects(new Proxy([valid],traps))
  rejects([new Proxy(valid,traps)])
  rejects([valid],new Proxy(options,traps))
  rejects(Object.defineProperty([valid],0,{get:trap}))
  rejects([Object.defineProperty({...valid},'historical',{get:trap})])
  rejects([valid],Object.defineProperty({...options},'perProvider',{get:trap}))
  rejects({get [Symbol.iterator](){return trap()}})
  rejects({[Symbol.iterator](){return {get next(){return trap()}}}})
  rejects({[Symbol.iterator](){return {next:()=>({get value(){return trap()}})}}})
  rejects((function*(){yield valid;fail()})())
  rejects((function*(){try{yield valid;yield null}finally{closed++;fail()}})())
  assert.equal(reads,0)
  assert.equal(closed,1)
})

test('match exhaustive selection under the diversity constraint for every small score vector',()=>{
  const systems=['a','a','a','b','b','c']
  const positions=[...systems.keys()]
  const subsets=Array.from({length:2**systems.length},(_,mask)=>positions.filter(i=>mask&(1<<i)))
  let checked=0
  for(const perProvider of [1,2,3])for(let limit=1;limit<=systems.length;limit++){
    // Enumerate feasible subsets independently of any ranking or greedy pass.
    const feasible=subsets.filter(indices=>{
      const groups=Object.values(Object.groupBy(indices,i=>systems[i]))
      return indices.length<=limit&&groups.length===Math.min(limit,3)&&
        groups.every(group=>group.length<=perProvider)
    })
    const size=Math.max(...feasible.map(indices=>indices.length))
    const choices=feasible.filter(indices=>indices.length===size)
    for(let code=0;code<3**systems.length;code++){
      const rows=systems.map((ats,i)=>row(ats,'unit'+i,[0,1,3][Math.floor(code/3**i)%3]))
      const score=indices=>total(indices.map(i=>rows[i]))
      const actual=rankDirectory(rows,{limit,perProvider})
      assert.equal(actual.length,size)
      assert(choices.some(choice=>choice.every(i=>actual.includes(i))))
      assert.equal(score(actual),Math.max(...choices.map(score)))
      checked++
    }
  }
  assert.equal(checked,13122)
})

// Fictitious provider sizes and linear score profiles. Only the aggregate
// page, literal-link, provider and historical counts match the brief.
function syntheticDirectory(){
  const shape=[
    ['greenhouse',100,16],['ashby',90,8],['workable',80,36],['recruitee',75,14],
    ['smartrecruiters',70,90],['lever',65,7],['personio',60,17],['teamtailor',55,11],
    ['bamboohr',40,45],['breezy',10,16]
  ]
  return shape.flatMap(([ats,n,peak])=>Array.from({length:n},(_,i)=>
    row(ats,'unit'+i,Math.ceil(peak*(n-i)/n)))).map((item,i)=>({...item,exact:i*17%645<42}))
}

function takeInOrder(rows,{limit,perProvider}){
  const used=new Map(),output=[]
  for(const item of rows){
    const ats=provider(item),count=used.get(ats)??0
    if(count>=perProvider)continue
    used.set(ats,count+1)
    output.push(item)
    if(output.length===limit)break
  }
  return output
}

test('compare file order, equal turns, reserved first turns and yield alone on 645 synthetic keys',()=>{
  const rows=syntheticDirectory()
  const byKey=new Map(rows.map(item=>[item.key,item]))
  assert.equal(byKey.size,645)
  assert.equal(total(rows),8727)
  assert.equal(rows.filter(item=>item.exact).length,42)
  assert.equal(new Set(rows.map(provider)).size,10)

  // Give the existing equal-turn planner the same within-provider priority.
  const peak=Math.max(...rows.map(item=>item.historical))
  const entries=rows.map(({key,historical,exact})=>({
    key,origin:'public',rank:(peak-historical)*2+Number(!exact)
  }))
  const {limit,perProvider}=options
  const rounds=planRegistryDelivery({entries,limit,maxPerProvider:perProvider})
  const file=takeInOrder(rows,options)
  const equal=rounds.selected.map(key=>byKey.get(key))
  const reserved=rankDirectory(rows,options).map(i=>rows[i])
  const sorted=rows.toSorted((a,b)=>b.historical-a.historical||b.exact-a.exact||
    Buffer.compare(Buffer.from(a.key),Buffer.from(b.key)))
  const yieldOnly=takeInOrder(sorted,options)
  function check(batch,systems,historical){
    assert.equal(batch.length,limit)
    assert.equal(new Set(batch.map(item=>item.key)).size,limit)
    const groups=Object.values(Object.groupBy(batch,provider))
    assert.equal(groups.length,systems)
    assert(groups.every(group=>group.length<=perProvider))
    assert.equal(total(batch),historical)
  }
  check(file,5,963)
  check(equal,10,770)
  check(reserved,10,1162)
  check(yieldOnly,6,1186)

  // When every provider must fill three places, the two strategies agree
  // on the set, even though their traversal orders can still differ.
  const tight=rankDirectory(rows,{limit,perProvider:3}).map(i=>rows[i].key)
  assert.deepEqual(new Set(tight),new Set(rounds.selected))
  const all=rankDirectory(rows,{limit:645,perProvider:100})
  assert.equal(new Set(all).size,645)
})
