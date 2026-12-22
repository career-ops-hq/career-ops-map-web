import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import test from 'node:test'
import {dailyCut} from '../intake/daily-cut.mjs'

const names=['source','pages','map','mcp','compare']
const hash=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex')
const previous=hash('previous'),catalog=hash('current'),other=hash('other')
const stepsOf=fn=>Object.fromEntries(names.map((name,i)=>[name,fn(name,i)]))
const input=steps=>({previous,catalog,kv:catalog,search:catalog,steps})
const waiting={state:'waiting',ready:[],accepted:[]}
const done={state:'verified-locally',ready:[],accepted:names}
const running=(ready,accepted=[])=>({state:'running',ready,accepted})

function proof(name,digest,parents,revision=0){
  const seal=hash({name,digest,parents,revision})
  return {digest,seal,parents}
}

function issue(name,digest,steps,revision=0){
  switch(name){
    case 'source':return proof(name,digest,[digest],revision)
    case 'pages':
    case 'mcp':return proof(name,digest,[steps.source.seal],revision)
    case 'map':return proof(name,digest,[steps.source.seal,steps.pages.seal],revision)
    case 'compare':return proof(name,digest,[steps.map.seal,steps.mcp.seal],revision)
    default:assert.fail('Unexpected step')
  }
}

function complete(digest=catalog){
  const steps={}
  for(const name of names)steps[name]=issue(name,digest,steps)
  return steps
}

test('all 64 observation triples wait except a new digest confirmed at both destinations',()=>{
  const values=[null,previous,catalog,other]
  for(const observed of values)for(const kv of values)for(const search of values){
    const confirmed=[catalog,other].includes(observed)&&kv===observed&&search===observed
    const cut={previous,catalog:observed,kv,search,steps:complete(observed??catalog)}
    assert.deepEqual(dailyCut(cut),confirmed?done:waiting)
    cut.steps=stepsOf(()=>null)
    assert.deepEqual(dailyCut(cut),confirmed?running(['source']):waiting)
  }
})

test('only a proven source unlocks pages and MCP, neither waiting on the other',()=>{
  const steps=stepsOf(()=>null)
  const cut=input(steps)
  assert.deepEqual(dailyCut(cut),running(['source']))
  steps.source=issue('source',catalog,steps)
  assert.deepEqual(dailyCut(cut),running(['pages','mcp'],['source']))
  steps.pages=issue('pages',catalog,steps)
  assert.deepEqual(dailyCut(cut),running(['map','mcp'],['source','pages']))
  steps.map=issue('map',catalog,steps)
  assert.deepEqual(dailyCut(cut),running(['mcp'],['source','pages','map']))
  steps.mcp=issue('mcp',catalog,steps)
  assert.deepEqual(dailyCut(cut),running(['compare'],['source','pages','map','mcp']))
  steps.compare=issue('compare',catalog,steps)
  assert.deepEqual(dailyCut(cut),done)
})

test('losing pages blocks descendants, restoring the same seal recovers them',()=>{
  const steps=complete()
  const saved=steps.pages
  steps.pages=null
  assert.deepEqual(dailyCut(input(steps)),running(['pages'],['source','mcp']))
  steps.pages=saved
  assert.deepEqual(dailyCut(input(steps)),done)
  steps.pages=issue('pages',catalog,steps,1)
  assert.deepEqual(dailyCut(input(steps)),running(['map'],['source','pages','mcp']))
  steps.map=issue('map',catalog,steps)
  assert.deepEqual(dailyCut(input(steps)),running(['compare'],['source','pages','map','mcp']))
  steps.compare=issue('compare',catalog,steps)
  assert.deepEqual(dailyCut(input(steps)),done)
})

test('a newer edition cannot borrow evidence, even when all referenced parents match',()=>{
  const old=complete(previous)
  assert.deepEqual(dailyCut(input(old)),running(['source']))
  for(const name of names){
    const steps=complete()
    const {parents}=steps[name]
    steps[name]=null
    const missing=dailyCut(input(steps))
    steps[name]=proof(name,other,parents)
    assert.deepEqual(dailyCut(input(steps)),missing)
  }
  const steps=complete()
  steps.source=issue('source',catalog,steps,1)
  assert.deepEqual(dailyCut(input(steps)),running(['pages','mcp'],['source']))
})

test('crossed, reordered and individually superseded parents never count as a match',()=>{
  const steps=complete()
  for(const name of names){
    const parents=steps[name].parents
    const missing=dailyCut(input({...steps,[name]:null}))
    for(const i of parents.keys()){
      const changed=parents.with(i,hash(['old',i]))
      assert.deepEqual(dailyCut(input({...steps,[name]:proof(name,catalog,changed)})),missing)
    }
    if(parents.length===2){
      const reversed=proof(name,catalog,parents.toReversed())
      assert.deepEqual(dailyCut(input({...steps,[name]:reversed})),missing)
    }
  }
  steps.map=proof('map',catalog,[steps.source.seal,steps.mcp.seal])
  assert.deepEqual(dailyCut(input(steps)),running(['map'],['source','pages','mcp']))
})

// An independent oracle for five states per slot. Both current variants
// refer to the original parent seals, so a reissue breaks its outgoing links.
function expected([source,pages,map,mcp,compare]){
  const usable=state=>state==='current'||state==='reissued'
  const root=source==='current'
  const pageChain=root&&pages==='current'
  const end=pageChain&&map==='current'&&mcp==='current'
  const valid=[usable(source),root&&usable(pages),pageChain&&usable(map),
    root&&usable(mcp),end&&usable(compare)]
  const unlocked=[true,valid[0],valid[1],valid[0],valid[2]&&valid[3]]
  return valid.every(Boolean)?done:running(
    names.filter((_,i)=>unlocked[i]&&!valid[i]),names.filter((_,i)=>valid[i]))
}

test('all 3,125 cache combinations expose exactly the next frontier and finish in four waves or less',()=>{
  const current=complete()
  const variants={
    empty:stepsOf(()=>null),
    stale:complete(previous),
    crossed:stepsOf(name=>proof(name,catalog,current[name].parents.map((_,i)=>hash([name,i])))),
    current,
    reissued:stepsOf(name=>issue(name,catalog,current,1))
  }
  const states=Object.keys(variants)
  for(let n=0;n<states.length**names.length;n++){
    const choice=names.map((_,i)=>states[Math.floor(n/states.length**i)%states.length])
    const steps=stepsOf((name,i)=>variants[choice[i]][name])
    const cut=input(steps)
    let plan=dailyCut(cut)
    assert.deepEqual(plan,expected(choice),choice.join(' '))
    let waves=0
    while(plan.state==='running'){
      waves++
      assert.ok(plan.ready.length>0&&waves<=4)
      for(const name of plan.ready)steps[name]=issue(name,catalog,steps)
      const next=dailyCut(cut)
      for(const name of [...plan.accepted,...plan.ready])assert.ok(next.accepted.includes(name))
      plan=next
    }
    assert.deepEqual(plan,done)
  }
})

test('a second cut finishes under every partial delivery order without repeating a step',()=>{
  const cut=input(complete())
  assert.deepEqual(dailyCut(cut),done)
  cut.previous=catalog
  assert.deepEqual(dailyCut(cut),waiting)
  cut.catalog=cut.kv=other
  assert.deepEqual(dailyCut(cut),waiting)
  cut.search=other
  assert.deepEqual(dailyCut(cut),running(['source']))

  function finish(steps,completed){
    const plan=dailyCut({...cut,steps})
    assert.deepEqual(plan.accepted,names.filter(name=>completed.includes(name)))
    if(plan.state==='verified-locally'){
      assert.deepEqual(plan,done)
      return 1
    }
    assert.ok(completed.length<5&&plan.ready.length>0)
    let paths=0
    for(let mask=1;mask<2**plan.ready.length;mask++){
      const batch=plan.ready.filter((_,i)=>mask&(1<<i))
      const next={...steps}
      for(const name of batch){
        assert.ok(!completed.includes(name))
        next[name]=issue(name,other,steps)
      }
      paths+=finish(next,[...completed,...batch])
    }
    return paths
  }
  assert.equal(finish(cut.steps,[]),5)
})

function reject(value){
  assert.throws(()=>dailyCut(value),error=>{
    assert.ok(error instanceof TypeError)
    assert.equal(error.message,'Invalid daily cut')
    assert.equal(error.stack,error.toString())
    assert.equal(Object.hasOwn(error,'cause'),false)
    return true
  })
}

test('repeated seals, catalog aliases, self-references and duplicate parents are ambiguous',()=>{
  const base=complete()
  for(const name of names){
    for(const seal of [catalog,previous,...names.filter(n=>n!==name).map(n=>base[n].seal)]){
      const steps=complete()
      steps[name].seal=seal
      reject(input(steps))
    }
    const steps=complete()
    steps[name].parents[0]=steps[name].seal
    reject(input(steps))
  }
  for(const name of ['map','compare']){
    const steps=complete()
    steps[name].parents[1]=steps[name].parents[0]
    reject(input(steps))
  }
  const steps=complete()
  steps.compare.digest=steps.source.seal
  reject(input(steps))
  steps.compare=complete(previous).compare
  steps.compare.seal=steps.pages.seal
  reject({...input(steps),search:null})
})

test('all digest, seal and parent positions require canonical lowercase SHA-256 text',()=>{
  const cut=input(complete())
  const slots=['previous','catalog','kv','search'].map(key=>[cut,key])
  for(const receipt of Object.values(cut.steps)){
    slots.push([receipt,'digest'],[receipt,'seal'])
    for(const i of receipt.parents.keys())slots.push([receipt.parents,i])
  }
  for(const [object,key] of slots){
    const value=object[key]
    for(const bad of [undefined,0,false,'',value.slice(1),value+'0','A'.repeat(64),
      'g'.repeat(64),value+'\n',' '+value,[value],new String(value)]){
      object[key]=bad
      reject(cut)
    }
    if(!['catalog','kv','search'].includes(key)){
      object[key]=null
      reject(cut)
    }
    object[key]=value
  }
  assert.deepEqual(dailyCut(cut),done)
})

test('invalid input throws even while waiting or downstream of a missing source',()=>{
  for(const bad of [undefined,null,[],true,{},new Map(),'private-marker']){
    reject(bad)
    reject({...input(bad),catalog:null})
    if(bad!==null)reject(input({...complete(),source:null,compare:bad}))
  }
  for(const name of names){
    const original=complete()[name]
    for(const parents of [null,{},'private-marker',[],original.parents.slice(1),
      [...original.parents,other],new Array(original.parents.length)]){
      const steps={...complete(),[name]:{...original,parents}}
      reject({...input(steps),kv:null})
    }
  }
  const stale=complete(previous)
  stale.compare.parents[0]='private-marker'
  reject(input(stale))
})

test('closed records and dense parent arrays reject hidden, inherited and active data',()=>{
  let reads=0
  function trap(){reads++;throw Error('private-marker')}
  const traps={get:trap,getPrototypeOf:trap,ownKeys:trap,getOwnPropertyDescriptor:trap}
  const revoked=Proxy.revocable({},traps)
  revoked.revoke()
  reject(revoked.proxy)
  reject(new Proxy(input(complete()),traps))
  const cut=input(complete())
  for(const object of [cut,cut.steps,cut.steps.map,cut.steps.map.parents]){
    for(const key of Object.keys(object)){
      const field=Object.getOwnPropertyDescriptor(object,key)
      delete object[key]
      reject(cut)
      Object.defineProperty(object,key,{...field,enumerable:false})
      reject(cut)
      Object.defineProperty(object,key,{get:trap,enumerable:true,configurable:true})
      reject(cut)
      Object.defineProperty(object,key,field)
    }
    for(const key of ['extra',Symbol('extra')]){
      Object.defineProperty(object,key,{value:true,configurable:true})
      reject(cut)
      delete object[key]
    }
    const proto=Object.getPrototypeOf(object)
    Object.setPrototypeOf(object,Object.create(proto))
    reject(cut)
    Object.setPrototypeOf(object,proto)
  }
  for(const [object,key] of [[cut,'steps'],[cut.steps,'map'],[cut.steps.map,'parents']]){
    const value=object[key]
    object[key]=new Proxy(value,traps)
    reject(cut)
    object[key]=value
  }
  cut.steps.mcp.seal={[Symbol.toPrimitive]:trap}
  reject(cut)
  assert.equal(reads,0)
})

test('repeated reads are independent of key order and return fresh lists without advancing the cut',()=>{
  const steps=Object.fromEntries(Object.entries(complete()).reverse())
  steps.pages=null
  const cut=input(steps)
  for(const receipt of Object.values(steps)){
    if(receipt){Object.freeze(receipt.parents);Object.freeze(receipt)}
  }
  Object.setPrototypeOf(steps,null)
  Object.freeze(steps)
  Object.freeze(cut)
  const first=dailyCut(cut)
  assert.deepEqual(Reflect.ownKeys(first),['state','ready','accepted'])
  assert.deepEqual(first,running(['pages'],['source','mcp']))
  const second=dailyCut(cut)
  assert.notEqual(first.ready,second.ready)
  assert.notEqual(first.accepted,second.accepted)
  assert.deepEqual(second,first)
  assert.equal(cut.previous,previous)
})
