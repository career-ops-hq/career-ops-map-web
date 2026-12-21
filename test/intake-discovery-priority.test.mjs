import assert from 'node:assert/strict'
import {test} from 'node:test'
import {discoveryPriority} from '../intake/discovery-priority.mjs'

const key=(ats,board,region='')=>['board',ats,region,board].join('\n')
const workday=(tenant,instance,site)=>key('workday',[tenant,instance,site].join('/'))
const oracle=(host,site)=>key('oraclecloud',host+'/'+site)
const row=(key,last30=1,last8=0,independent=false)=>({key,last30,last8,independent})

test('corroboration comes first, then recent activity, then the full month',()=>{
  const rows=[
    row(key('lever','a'),100,90),row(key('lever','b'),10,5,true),
    row(key('lever','c'),1,0,true),row(key('lever','d'),10000,89),
    row(key('lever','e'),20,5,true),row(key('lever','f'),5,5,true),
    row(key('lever','g'),9,6,true)
  ]
  assert.deepEqual(discoveryPriority(rows),{ordered:[6,4,1,5,2,0,3],secondary:[],inactive:[]})
})

test('full UTF-8 byte order breaks ties without folding case, regions or Unicode',()=>{
  const rows=['\u{10000}','\ue000','é','e\u0301','a','A'].map(name=>row(key('ashby',name)))
  rows.push(row(key('ashby','A','us')),row(key('ashby','A','eu')),row(key('lever','A')))
  assert.deepEqual(discoveryPriority(rows),{ordered:[5,4,3,2,1,0,7,6,8],secondary:[],inactive:[]})
})

test('the best active site wins per Workday tenant or complete Oracle host',()=>{
  const host='cedar.fa.oraclecloud.com'
  const rows=Object.freeze([
    row(workday('cedar','wd1','Open'),1000,800),
    row(oracle(host,'Open'),9,3,true),
    row(oracle(host,'Closed'),0,0,true),
    row(workday('cedar','wd72','Campus'),3,2,true),
    row(oracle('cedar.fa.us2.oraclecloud.com','Open'),8,6),
    row(oracle(host,'Campus'),7,6,true),
    row(workday('birch','wd1','Closed'),0,0,true),
    row(workday('cedar','wd5','Other'),4,2),
    row(workday('birch','wd1','Open'),1,1),
    row(key('lever','cedar'),100,25),
    row(workday('birch','wd2','Campus'),2,0),
    row(key('ashby','cedar'),0)
  ].map(Object.freeze))
  assert.deepEqual(discoveryPriority(rows),{ordered:[5,3,9,4,8],secondary:[1,0,7,10],inactive:[2,6,11]})
})

test('empty and inactive inputs never nominate a site, even when corroborated',()=>{
  assert.deepEqual(discoveryPriority([]),{ordered:[],secondary:[],inactive:[]})
  const rows=[
    row(workday('cedar','wd9','Zero'),0),row(key('lever','a'),0,0,true),
    row(workday('cedar','wd1','Campus'),0,0,true),row(key('ashby','b'),0)
  ]
  assert.deepEqual(discoveryPriority(rows),{ordered:[],secondary:[],inactive:[0,1,2,3]})
})

function* permutations(items){
  if(!items.length)yield []
  for(const [i,item] of items.entries()){
    for(const rest of permutations(items.toSpliced(i,1)))yield [item,...rest]
  }
}

test('all input permutations choose the same keys and rank secondary sites identically',()=>{
  const host='cedar.fa.ocs.oraclecloud2.com'
  const a=workday('cedar','wd12','Open'),b=workday('cedar','wd5','Campus')
  const c=oracle(host,'a'),d=oracle(host,'B')
  const e=key('ashby','cedar'),f=key('lever','cedar')
  const items=[a,b,c,d,e].map(k=>row(k,10,8))
  items.push(row(f,0,0,true))
  let checked=0
  for(const rows of permutations(items)){
    const {ordered,secondary,inactive}=discoveryPriority(rows)
    const source=i=>rows[i].key
    assert.deepEqual(ordered.map(source),[e,d,a])
    assert.deepEqual(secondary.map(source),[c,b])
    assert.deepEqual(inactive.map(source),[f])
    checked++
  }
  assert.equal(checked,720)
})

test('individual safe counts remain exact without pooling evidence or overflowing across sites',()=>{
  const max=Number.MAX_SAFE_INTEGER
  const rows=[
    row(workday('cedar','wd1','First'),max-1,max-1),
    row(workday('cedar','wd2','Other'),max,max-2),
    row(key('lever','cedar'),max,max),
    row(key('ashby','cedar'),max,max-1)
  ]
  assert.deepEqual(discoveryPriority(rows),{ordered:[2,3,0],secondary:[1],inactive:[]})
})

test('a single traversal snapshots reused rows and returns positions without reading private fields',()=>{
  let traversals=0,reads=0
  const rows={*[Symbol.iterator](){
    traversals++
    const item={get url(){reads++;throw Error('private address')}}
    yield Object.assign(item,row(key('lever','private'),7,2))
    yield Object.assign(item,row(workday('private','wd1','Open'),0,0,true))
    yield Object.assign(item,row(workday('private','wd1','Campus'),1,1,true))
    yield Object.assign(item,row(workday('private','wd5','Open'),18,3))
    item.key='changed'
  }}
  assert.deepEqual(discoveryPriority(rows),{ordered:[2,0],secondary:[3],inactive:[1]})
  assert.equal(traversals,1)
  assert.equal(reads,0)
})

function rejects(rows){
  assert.throws(()=>discoveryPriority(rows),error=>{
    assert(error instanceof Error)
    assert.equal(error.message,'Unable to prioritize discovery leads')
    assert.equal(error.stack,error.toString())
    assert.equal(error.cause,undefined)
    assert.deepEqual(Object.keys(error),[])
    return true
  })
}

test('repeated keys fail across active and inactive rows even when their signals differ',()=>{
  for(const k of [workday('cedar','wd1','Open'),oracle('cedar.fa.oraclecloud.com','Site'),
    key('lever','cedar','eu')]){
    for(const [first,last] of [[0,0],[1,0],[0,1],[1,1]]){
      rejects([row(k,first),row(key('ashby','other')),row(k,last,last,true)])
    }
  }
})

test('invalid keys and ambiguous legacy accounts fail even without recent signals',()=>{
  for(const k of [
    '',1,null,{},'https://private.example/careers','portal\nsample\naccount',
    key('lever','..'),key('other','account/site'),key('icims','account'),key('rippling','account'),
    key('workday','legacy'),key('workday','legacy','wd5'),key('oraclecloud','legacy'),
    key('workday','cedar/wd1234/Site'),key('workday','cedar/wd5/Site','eu'),
    key('oraclecloud','cedar.fa.oraclecloud.com'),key('oraclecloud','cedar.fa.oraclecloud01.com/Site'),
    key('oraclecloud','cedar.fa.oraclecloud.com/Site/extra'),key('lever','a'.repeat(1024))
  ]){
    for(const n of [0,1])rejects([row(key('lever','valid')),row(k,n)])
  }
})

test('wrong types, missing fields, unsafe counts and inconsistent windows reject the batch',()=>{
  const k=key('lever','private'),valid=row(k)
  for(const rows of [null,undefined,'','text',{},1,false,Array(1),[null],[[valid]],
    [Object.create(valid)],{0:valid,length:1}])rejects(rows)
  for(const name of Object.keys(valid)){
    const missing={...valid}
    delete missing[name]
    rejects([missing])
  }
  for(const value of [-1,0.5,NaN,Infinity,-Infinity,Number.MAX_SAFE_INTEGER+1,null,'0',true,1n]){
    rejects([row(k,value)])
    rejects([row(k,Number.MAX_SAFE_INTEGER,value)])
  }
  for(const value of [0,1,null,'true',{},new Boolean(false)])rejects([row(k,0,0,value)])
  rejects([row(k,2,3)])
  rejects([row(k,0,1)])
})

test('aborts on accessors, proxies or iteration failures without exposing a partial result',()=>{
  const valid=row(key('lever','private'))
  let reads=0
  const fail=()=>{throw Error('private https://private.example/tenant')}
  for(const name of Object.keys(valid)){
    const item=Object.defineProperty({...valid},name,{get(){reads++;fail()}})
    rejects([item])
  }
  const traps={get(){reads++;fail()},getOwnPropertyDescriptor(){reads++;fail()}}
  rejects([new Proxy(valid,traps)])
  rejects(new Proxy([valid],traps))
  assert.equal(reads,0)
  rejects({get [Symbol.iterator](){fail()}})
  rejects((function*(){yield valid;fail()})())
})
