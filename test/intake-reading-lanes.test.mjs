import assert from 'node:assert/strict'
import {test} from 'node:test'
import {readingLanes} from '../intake/reading-lanes.mjs'

const empty={total:0,ordinary:0,separate:0,collection:0,unassigned:0,ambiguous:0}
const proposal=(provider,i=0)=>({id:i.toString(16).padStart(64,'0'),provider})
const batch=changes=>({proposals:[],primary:[],separate:[],collections:[],...changes})

function verify(input,expected){
  const counts=readingLanes(input)
  assert.deepEqual(counts,{...empty,...expected})
  const {total,ordinary,separate,collection,unassigned,ambiguous}=counts
  assert.equal(total,input.proposals.length)
  assert.equal(ordinary+separate+collection+unassigned+ambiguous,total)
}

function invalid(input){
  assert.throws(()=>readingLanes(input),error=>{
    assert.equal(error.constructor,TypeError)
    assert.equal(error.message,'Invalid reading lanes input')
    assert.equal(error.stack,error.toString())
    assert.equal(error.cause,undefined)
    assert.deepEqual(Object.keys(error),[])
    return true
  })
}

test('all eight memberships either select one bucket or violate the separate subset',()=>{
  const yes=['p'],no=[],proposals=[proposal('p')]
  for(const [primary,separate,collections,lane] of [
    [no,no,no,'unassigned'],[no,no,yes,'collection'],
    [no,yes,no,null],[no,yes,yes,null],
    [yes,no,no,'ordinary'],[yes,no,yes,'ambiguous'],
    [yes,yes,no,'separate'],[yes,yes,yes,'ambiguous']
  ]){
    const input={proposals,primary,separate,collections}
    if(lane===null)invalid(input)
    else verify(input,{total:1,[lane]:1})
  }
})

test('200 distinct proposals count by identity across repeated providers in any order',()=>{
  const names=[...Array(6).fill('day'),...Array(4).fill('later'),...Array(3).fill('union'),
    ...Array(2).fill('gap'),...Array(4).fill('both'),'laterboth']
  const proposals=Array.from({length:200},(_,i)=>proposal(names[i%names.length],i))
  const input={proposals,primary:['day','later','both','laterboth'],separate:['later','laterboth'],
    collections:['union','both','laterboth']}
  const expected={total:200,ordinary:60,separate:40,collection:30,unassigned:20,ambiguous:50}
  const before=structuredClone(input)
  verify(input,expected)
  assert.deepEqual(input,before)
  const reversed=Object.fromEntries(Object.entries(input).map(([key,rows])=>[key,rows.toReversed()]))
  verify(reversed,expected)
})

test('a configuration change can leave both a gap and a conflict at the same total',()=>{
  const proposals=['a','b','c','d'].map(proposal)
  const input={proposals,primary:['a','b','d'],separate:['b','d'],collections:['c']}
  verify(input,{total:4,ordinary:1,separate:2,collection:1})
  verify({...input,primary:['b','d'],collections:['c','d']},
    {total:4,separate:1,collection:1,unassigned:1,ambiguous:1})
})

test('empty demand and unused routes contribute nothing but still require valid configuration',()=>{
  verify(batch(),empty)
  verify(batch({primary:['some'],separate:['some'],collections:['some','other']}),empty)
  invalid(batch({separate:['other'],collections:['other']}))
  for(const key of ['primary','separate','collections']){
    invalid(batch({primary:['one','two'],[key]:['one','two','one']}))
  }
})

test('frozen plain records accept exact provider boundaries without reserving object names',()=>{
  const plain=row=>Object.freeze(Object.assign(Object.create(null),row))
  const primary=Object.freeze(['a','z'+'9'.repeat(31),'constructor','a0'])
  const proposals=Object.freeze(primary.map((provider,i)=>plain({provider,id:proposal(provider,i).id})))
  const input=plain({collections:Object.freeze([]),primary,proposals,separate:Object.freeze(['a0'])})
  const first=readingLanes(input)
  first.total=0
  verify(input,{total:4,ordinary:3,separate:1})
})

test('the same identity cannot count twice even in different lanes',()=>{
  const first=proposal('north')
  for(const copy of [{...first},{...first,provider:'south'}]){
    invalid(batch({proposals:[first,proposal('east',1),copy],primary:['north'],collections:['south']}))
  }
  const id='a'.repeat(64)
  for(const value of [null,0,true,Object(id),[id],'',id.slice(1),id+'0',id.toUpperCase(),'g'.repeat(64),id+'\n'])
    invalid(batch({proposals:[{id:value,provider:'north'}]}))
})

test('apply the same strict provider spelling to proposals and all three lists',()=>{
  for(const name of [null,1,false,Object('a'),['a'],'','1a','A','aB','a-b','a_b','å','a ',
    'a\n','a'.repeat(33),'https://private.example']){
    invalid(batch({proposals:[proposal(name)]}))
    invalid(batch({primary:[name]}))
    invalid(batch({primary:['a'],separate:[name]}))
    invalid(batch({collections:[name]}))
  }
})

test('require exact records and dense arrays without evaluating caller code',()=>{
  let calls=0
  function trap(){calls++;throw Error('privateMarker')}
  const traps={get:trap,getPrototypeOf:trap,getOwnPropertyDescriptor:trap,ownKeys:trap}
  const source=proposal('sample')
  const input=batch({proposals:[source],primary:['sample']})
  for(const [sample,wrap] of [[input,row=>row],[source,row=>batch({proposals:[row]})]]){
    const reject=row=>invalid(wrap(row))
    for(const row of [null,undefined,0,[],{},Object.create(sample),new Proxy(sample,traps),
      Object.assign(Object.create({extra:true}),sample),{...sample,privateMarker:true},
      {...sample,[Symbol('marker')]:1},Object.defineProperty({...sample},'hidden',{value:1})])reject(row)
    for(const name of Object.keys(sample)){
      const missing={...sample}
      delete missing[name]
      reject(missing)
      reject({...missing,extra:'privateMarker'})
      reject(Object.defineProperty({...sample},name,{get:trap}))
      reject({...sample,[name]:{[Symbol.toPrimitive]:trap}})
    }
  }
  for(const key of Object.keys(input)){
    const value=key==='proposals'?source:'sample'
    for(const rows of [null,undefined,{},'sample',new Set([value]),Array(1),new Proxy([value],traps),
      Object.assign([value],{extra:true}),Object.defineProperty([value],0,{get:trap})])
      invalid({...input,[key]:rows})
  }
  assert.equal(calls,0)
})
