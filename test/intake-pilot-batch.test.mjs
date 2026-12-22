import {test} from 'node:test'
import assert from 'node:assert/strict'
import {planPilotBatch} from '../intake/pilot-batch.mjs'
import {publishedSource} from '../intake/lookup.mjs'

const eu='board\nfixture\neu\nStudio',us='board\nfixture\nus\nStudio'
const other='board\nfixture\n\nOther'
const at=second=>'2026-12-19T10:00:'+String(second).padStart(2,'0')+'Z'
const row=(id,key,channel='web',second=0,decision='eligible')=>
  ({id,key,channel,receivedAt:at(second),decision})
const empty={work:[],review:[],excluded:[],deferred:[]}

test('one board keeps all three receipts private, distinct and replayable',()=>{
  const rows=Object.freeze([
    row('a',eu,'catalog',0),{...row('b',eu,'web',2),internal:'private-marker'},row('c',eu,'cli',1)
  ].map(Object.freeze))
  const expected={...empty,work:[{key:eu,ids:['c','b','a']}]}
  const result=planPilotBatch(rows,{limit:1})
  assert.deepEqual(result,expected)
  const byId=new Map(rows.map(r=>[r.id,r]))
  assert.deepEqual(result.work[0].ids.map(id=>byId.get(id).channel),['cli','web','catalog'])
  result.work[0].ids.length=0
  assert.deepEqual(planPilotBatch(rows),expected)
  assert.deepEqual(planPilotBatch([...rows.toReversed(),...structuredClone(rows)]),expected)
})

test('only an eligible human receipt can move a board ahead of catalog work',()=>{
  const rows=[
    row('old',eu,'catalog',0),row('late',eu,'web',8),
    row('held',other,'web',1,'review'),row('discovered',other,'catalog',2),
    row('first',us,'cli',3),row('also',us,'catalog',9)
  ]
  assert.deepEqual(planPilotBatch(rows),{
    ...empty,work:[{key:us,ids:['first','also']},{key:eu,ids:['late','old']},
      {key:other,ids:['discovered']}],review:['held']
  })
  // A second receipt for the winning key still fits after the cut.
  assert.deepEqual(planPilotBatch(rows.toReversed(),{limit:1}),{
    work:[{key:us,ids:['first','also']}],review:['held'],excluded:[],deferred:['late','old','discovered']
  })
})

test('a late exclusion vetoes its entire key, including review, before the cut',()=>{
  const rows=[
    row('first',eu,'web',0),row('held',eu,'cli',1,'review'),
    row('next',us,'cli',2),row('last',eu,'catalog',59,'excluded')
  ]
  const expected={...empty,work:[{key:us,ids:['next']}],excluded:['first','held','last']}
  assert.deepEqual(planPilotBatch(rows,{limit:1}),expected)
  assert.deepEqual(planPilotBatch(rows.toReversed(),{limit:1}),expected)
  assert.deepEqual(planPilotBatch(rows,{limit:0}),{...expected,work:[],deferred:['next']})
  assert.deepEqual(planPilotBatch(rows.slice(0,3),{limit:1}),
    {...empty,work:[{key:eu,ids:['first']}],review:['held'],deferred:['next']})
})

test('review does not inherit approval and a missing key never groups unrelated receipts',()=>{
  const rows=[
    row('approved',eu),row('unchecked',eu,'catalog',1,'review'),
    row('unresolved',null,'web',2),row('unknown',null,'cli',3,'review'),
    row('refused',null,'catalog',4,'excluded')
  ]
  assert.deepEqual(planPilotBatch(rows),{
    ...empty,work:[{key:eu,ids:['approved']}],
    review:['unresolved','unknown','unchecked'],excluded:['refused']
  })
})

test('the existing lookup can resolve a regional board but a shared domain stays ambiguous',()=>{
  const first={key:eu,url:'https://eu.example.org/studio',domain:'employer.example',linked:true}
  const second={...first,key:us,url:'https://us.example.org/studio'}
  const context={directory:{lookup:()=>null},added:[first,second]}
  const shared=publishedSource(context,'https://employer.example/')
  assert.equal(shared,null)
  const exact=source=>publishedSource(context,source.url,source.url).key
  const rows=[row('domain',shared),row('one',exact(first)),row('two',exact(second)),
    row('three',exact(first),'catalog')]
  assert.deepEqual(planPilotBatch(rows),{
    ...empty,work:[{key:eu,ids:['one','three']},{key:us,ids:['two']}],review:['domain']
  })
})

test('UTC instants sort at full precision, with equal web/CLI rank and binary id ties',()=>{
  const stamp=(id,key,suffix,channel)=>({
    ...row(id,key,channel),receivedAt:'2024-02-29T23:59:59'+suffix+'Z'
  })
  const rows=[
    stamp('a',us,'.000000002','web'),stamp('z',eu,'.000000001','cli'),
    stamp('second',eu,'','cli'),stamp('Z',other,'.000','web'),
    stamp('second',eu,'.0','cli')
  ]
  assert.deepEqual(planPilotBatch(rows),{...empty,work:[
    {key:other,ids:['Z']},{key:eu,ids:['second','z']},{key:us,ids:['a']}
  ]})
})

test('opaque keys retain case, region and an empty region without object-key collisions',()=>{
  const keys=[eu,us,eu.toLowerCase(),other,'__proto__','constructor']
  const rows=keys.map((key,i)=>row('id-'+i,key))
  assert.deepEqual(planPilotBatch(rows.toReversed()),{
    ...empty,work:keys.map((key,i)=>({key,ids:['id-'+i]}))
  })
})

test('the default budget counts boards, keeps late links and defers every losing receipt',()=>{
  assert.deepEqual(planPilotBatch([]),empty)
  const rows=Array.from({length:31},(_,i)=>row('r'+i,other+i,'web',i))
  rows.push(row('joined',other+'0','catalog',59),row('waiting',other+'30','cli',58))
  const expected=rows.slice(0,30).map(({id,key})=>({key,ids:[id]}))
  expected[0].ids.push('joined')
  assert.deepEqual(planPilotBatch(rows.toReversed()),{
    ...empty,work:expected,deferred:['r30','waiting']
  })
  const deferred=[...rows.slice(0,31).map(r=>r.id),'waiting','joined']
  assert.deepEqual(planPilotBatch(rows,{limit:0}),{...empty,deferred})
})

test('catalog-only boards take free slots by receipt time, even after a human review',()=>{
  const rows=[
    row('old',us,'web',0,'review'),row('new',us,'catalog',3),
    row('first',eu,'catalog',1),row('linked',eu,'catalog',4),row('later',other,'catalog',2)
  ]
  assert.deepEqual(planPilotBatch(rows,{limit:1}),{
    work:[{key:eu,ids:['first','linked']}],review:['old'],excluded:[],deferred:['later','new']
  })
})

function* permutations(rows){
  if(!rows.length)yield []
  for(const [i,head] of rows.entries()){
    for(const tail of permutations(rows.toSpliced(i,1)))yield [head,...tail]
  }
}

test('every permutation and cut partitions the same receipts even with a replay',()=>{
  const rows=[row('a',eu,'catalog'),row('b',us,'web',2),row('c',eu,'cli',2),
    row('d',other),row('e',other,'catalog',3,'excluded'),row('f',us,'catalog',0,'review')]
  const expected=[
    {work:[],deferred:['b','c','a']},
    {work:[{key:us,ids:['b']}],deferred:['c','a']},
    {work:[{key:us,ids:['b']},{key:eu,ids:['c','a']}],deferred:[]}
  ]
  let cases=0
  for(const order of permutations(rows)){
    for(const [limit,parts] of expected.entries()){
      const actual=planPilotBatch([...order,{...order[0]}],{limit})
      assert.deepEqual(actual,{...parts,review:['f'],excluded:['d','e']})
      cases++
    }
  }
  assert.equal(cases,2160)
})

test('all triples of region, channel and decision match an independent partition',()=>{
  const choices=[]
  for(const key of [eu,us,null])for(const channel of ['web','cli','catalog']){
    for(const decision of ['eligible','review','excluded'])choices.push({key,channel,decision})
  }
  const ids=list=>list.map(r=>r.id)
  let cases=0
  for(const x of choices)for(const y of choices)for(const z of choices){
    // The reference starts in chronological order and partitions whole sets.
    const rows=[x,y,z].map((r,i)=>({...r,id:'cba'[i],receivedAt:at(i)}))
    const ordered=[...rows.filter(r=>r.channel!=='catalog'),...rows.filter(r=>r.channel==='catalog')]
    const excluded=ordered.filter(r=>r.decision==='excluded'||
      r.key!==null&&rows.some(s=>s.key===r.key&&s.decision==='excluded'))
    const review=ordered.filter(r=>!excluded.includes(r)&&(r.key===null||r.decision==='review'))
    const eligible=ordered.filter(r=>!excluded.includes(r)&&!review.includes(r))
    const keys=[...new Set(eligible.map(r=>r.key))]
    const replay=[rows[2],rows[0],rows[1],{...rows[2]}]
    for(const limit of [0,1,2]){
      const selected=keys.slice(0,limit)
      const work=selected.map(key=>({key,ids:ids(eligible.filter(r=>r.key===key))}))
      const deferred=eligible.filter(r=>!selected.includes(r.key))
      const actual=planPilotBatch(replay,{limit})
      assert.deepEqual(actual,{work,excluded:ids(excluded),review:ids(review),deferred:ids(deferred)})
      const all=[...actual.work.flatMap(w=>w.ids),...actual.review,...actual.excluded,...actual.deferred]
      assert.deepEqual(all.sort(),['a','b','c'])
      cases++
    }
  }
  assert.equal(cases,59049)
})

const invalid=(rows,options)=>assert.throws(()=>planPilotBatch(rows,options),
  {name:'TypeError',message:'Invalid pilot batch'})

test('incompatible replays fail in either order and cannot hide behind limit zero',()=>{
  const original=row('same',eu)
  for(const change of [{key:null},{key:us},{channel:'cli'},{decision:'review'},
    {decision:'excluded'},{receivedAt:at(2)}]){
    const changed={...original,...change}
    invalid([changed,original])
    invalid([original,changed],{limit:0})
  }
})

test('invalid input never returns partial work or exposes receipt data',()=>{
  const good=row('private-marker',eu)
  for(const rows of [null,undefined,{},Array(1),[null],[{}],[Object.create(good)]])invalid(rows)
  for(const limit of [-1,0.5,'1',null,NaN,Infinity,Number.MAX_SAFE_INTEGER+1])invalid([good],{limit})
  for(const options of [null,1,[]])invalid([good],options)
  for(const change of [{id:''},{id:' '},{id:null},{id:'a\nb'},{key:''},{key:'  '},
    {key:{}},{key:undefined},{channel:null},{channel:'unknown'},{decision:'approved'},
    {decision:undefined},{receivedAt:null},{receivedAt:42}]){
    invalid([good,{...row('other',us),...change}])
  }
  for(const receivedAt of ['private-marker','2026-02-29T00:00:00Z','2026-04-31T12:00:00Z',
    '2026-01-01','2026-01-01T10:00:00','2026-01-01T10:00:00+01:00',
    '2026-01-01T24:00:00Z','2026-01-01T10:00:60Z']){
    invalid([{...good,receivedAt}])
  }
  let calls=0
  const accessor={get(){calls++;throw Error('private-marker')}}
  invalid([Object.defineProperty({...good},'key',accessor)])
  invalid(Object.defineProperty([],0,accessor))
  invalid([good],Object.defineProperty({},'limit',accessor))
  invalid([new Proxy(good,{getOwnPropertyDescriptor(){throw Error('private-marker')}})])
  assert.equal(calls,0)
})
