import assert from 'node:assert/strict'
import {test} from 'node:test'
import {discoveryHistory} from '../intake/discovery-history.mjs'
import {planSourceReview} from '../intake/source-review.mjs'

const channels=['web','cli','community','scanner','directory']
const decisions=['blocked','covered','pending','prior','hold','review']
const zeros={blocked:0,covered:0,pending:0,prior:0,hold:0,review:0}
const board=(ats,account,region='')=>['board',ats,region,account].join('\n')
const a=board('workday','orchid/wd5/Open'),b=board('lever','birch'),c=board('ashby','cedar')
const row=(key,channel='directory',decision='review')=>({key,channel,decision})
const group=(index,channels,decision,repeats)=>({index,channels,decision,repeats})

test('an empty iterable still reports all six counts',()=>{
  for(const rows of [[],new Set(),(function*(){})()])
    assert.deepEqual(planSourceReview(rows),{groups:[],counts:zeros})
})

test('a late directory block vetoes the first web observation without losing any channel',()=>{
  const rows=Object.freeze([
    row(a),row(b,'cli'),row(a,'community','pending'),row(a,'web'),
    row(b,'community','prior'),row(a,'scanner','hold'),row(a,'cli','covered'),
    row(a,'web','prior'),row(a,'directory','blocked'),row(c,'scanner','hold'),
    row(c,'community'),row(b,'cli')
  ].map(Object.freeze))
  const expected=(i,j,k)=>({
    groups:[group(i,channels,'blocked',6),group(j,['cli','community'],'prior',2),
      group(k,['community','scanner'],'hold',1)],
    counts:{...zeros,blocked:1,prior:1,hold:1}
  })
  assert.deepEqual(planSourceReview(rows),expected(3,1,10))
  assert.deepEqual(planSourceReview(rows.toReversed()),expected(4,0,1))
})

function* subsets(values){
  for(let mask=1;mask<2**values.length;mask++)yield values.filter((_,i)=>mask&(1<<i))
}

test('channel and decision priorities are independent for every nonempty subset in both orders',()=>{
  let checked=0
  for(const origins of subsets(channels))for(const states of subsets(decisions)){
    const items=origins.map(channel=>row(a,channel,states.at(-1)))
    for(const state of states)items.push(row(a,origins.at(-1),state))
    for(const rows of [items,items.toReversed()]){
      const index=rows.findIndex(item=>item.channel===origins[0])
      assert.deepEqual(planSourceReview(rows),{
        groups:[group(index,origins,states[0],rows.length-1)],counts:{...zeros,[states[0]]:1}
      })
      checked++
    }
  }
  assert.equal(checked,3906)
})

test('sort by selected channel and then binary UTF-8 without normalization or case folding',()=>{
  const rows=['\u{10000}','\ue000','é','e\u0301','a','A'].map(name=>row(board('lever',name),'scanner'))
  rows.push(row(board('lever','z'),'web'),row(board('lever','y'),'cli'),
    row(board('lever','x'),'community'),row(board('ashby','A')))
  const expected=[6,7,8,5,4,3,2,1,0,9].map(i=>rows[i].key)
  for(const input of [rows,rows.toReversed()]){
    const {groups,counts}=planSourceReview(input)
    assert.deepEqual(groups.map(item=>input[item.index].key),expected)
    assert.deepEqual(counts,{...zeros,review:10})
    assert.notEqual(groups[3].channels,groups[4].channels)
  }
})

test('projected history applies only to the exact region, instance and site',()=>{
  const keys=[
    board('lever','birch','us'),board('lever','birch','eu'),b,
    board('workday','orchid/wd5/Campus'),a,board('workday','orchid/wd6/Open'),
    board('oraclecloud','orchid.fa.oraclecloud.com/One'),
    board('oraclecloud','orchid.fa.oraclecloud.com/Two')
  ]
  const facts=['blocked','covered','pending','prior'].map((reason,i)=>({key:keys[2*i],reason}))
  const coverage=[{ats:'workday',complete:true},{ats:'oraclecloud',complete:true}]
  const history=discoveryHistory(keys,facts,coverage)
  const rows=keys.map((key,i)=>row(key,'community',history[i].state))
  const {groups,counts}=planSourceReview(rows)
  assert.deepEqual(groups.map(g=>[g.index,g.decision]),[
    [2,'covered'],[1,'hold'],[0,'blocked'],[6,'prior'],[7,'review'],
    [3,'review'],[4,'pending'],[5,'review']
  ])
  assert.deepEqual(counts,{blocked:1,covered:1,pending:1,prior:1,hold:1,review:3})
})

test('a web review cannot fill a history gap or erase a later community veto',()=>{
  function observation(channel,complete,facts=[]){
    const [result]=discoveryHistory([b],facts,[{ats:'lever',complete}])
    return row(b,channel,result.state)
  }
  const rows=[observation('web',true),observation('directory',false),
    observation('community',true,[{key:b,reason:'blocked'}])]
  assert.deepEqual(planSourceReview(rows.slice(0,1)).groups,[group(0,['web'],'review',0)])
  assert.deepEqual(planSourceReview(rows.slice(0,2)).groups,[group(0,['web','directory'],'hold',1)])
  assert.deepEqual(planSourceReview(rows).groups,[group(0,['web','community','directory'],'blocked',2)])
})

test('a single traversal snapshots reused projections and returns only independent public fields',()=>{
  let passes=0
  const input={*[Symbol.iterator](){
    passes++
    const item=Object.assign(Object.create(null),row(a,'community'))
    yield item
    yield Object.assign(item,row(b,'community','pending'))
    yield Object.assign(item,row(a,'community','hold'))
    item.key='changed'
  }}
  const result=planSourceReview(input)
  assert.equal(passes,1)
  assert.deepEqual(result,{
    groups:[group(1,['community'],'pending',0),group(0,['community'],'hold',1)],
    counts:{...zeros,pending:1,hold:1}
  })
  assert.deepEqual(Reflect.ownKeys(result).sort(),['counts','groups'])
  for(const item of result.groups)
    assert.deepEqual(Reflect.ownKeys(item).sort(),['channels','decision','index','repeats'])
  result.groups[0].channels.pop()
  assert.deepEqual(result.groups[1].channels,['community'])
  assert.deepEqual(planSourceReview(new Set([row(a),row(a)])),{
    groups:[group(0,['directory'],'review',1)],counts:{...zeros,review:1}
  })
})

test('custom iterators on arrays cannot hide a later veto behind the indexed prefix',()=>{
  const rows=[row(a,'web')]
  rows[Symbol.iterator]=function*(){yield this[0];yield row(a,'scanner','blocked')}
  assert.deepEqual(planSourceReview(rows),{
    groups:[group(0,['web','scanner'],'blocked',1)],counts:{...zeros,blocked:1}
  })
})

function rejects(rows){
  assert.throws(()=>planSourceReview(rows),error=>{
    assert(error instanceof TypeError)
    assert.equal(error.message,'Invalid source review input')
    assert.equal(error.stack,error.toString())
    assert.equal(error.cause,undefined)
    assert.deepEqual(Object.keys(error),[])
    return true
  })
}

test('invalid board keys and unrecognized enums abort the whole batch even after a veto',()=>{
  let conversions=0
  const fake={toString(){conversions++;return a}}
  for(const key of [null,undefined,0,{},fake,new String(a),'','unverified',a+'\nextra',
    board('lever','..'),board('icims','account'),board('rippling','account'),
    board('workday','orchid/wd5/Open','eu'),board('workday','orchid/wd1234/Open'),
    board('oraclecloud','orchid.fa.oraclecloud.com/One/Two'),board('other','a/b'),
    board('ashby','\ud800'),board('ashby','x'.repeat(1024))]){
    rejects([row(a),row(key)])
  }
  for(const field of ['channel','decision']){
    for(const value of [null,undefined,0,true,{},fake,[],Symbol(),new String('review'),'','web ',
      'REVIEW','catalog','discovery','approved','__proto__','constructor']){
      rejects([row(a,'web','blocked'),{...row(a),[field]:value}])
    }
  }
  assert.equal(conversions,0)
})

test('require exactly the three projected own data fields and never invoke getters or proxy traps',()=>{
  let reads=0
  const trap=()=>{reads++;throw Error('private data')}
  const accessor=(item,name)=>Object.defineProperty(item,name,{get:trap})
  const traps={get:trap,ownKeys:trap,getPrototypeOf:trap,getOwnPropertyDescriptor:trap}
  for(const name of Object.keys(row(a))){
    const missing=row(a)
    delete missing[name]
    rejects([missing])
    rejects([accessor(row(a),name)])
    rejects([Object.defineProperty(row(a),name,{enumerable:false})])
  }
  for(const value of [null,undefined,false,1,{},[row(a)],Object.create(row(a)),
    {...row(a),extra:true},{...row(a),[Symbol()]:true},accessor(row(a),'extra'),
    new Proxy(row(a),traps)])rejects([row(b),value])
  rejects(new Proxy([row(a)],traps))
  rejects(accessor([row(a)],0))
  rejects(accessor({},Symbol.iterator))
  rejects({[Symbol.iterator]:()=>accessor({},'next')})
  for(const name of ['done','value']){
    const step=accessor({done:false,value:row(a)},name)
    rejects({[Symbol.iterator]:()=>({next:()=>step})})
  }
  assert.equal(reads,0)
})

test('malformed streams and late iterator failures do not expose partial results or diagnostics',()=>{
  for(const input of [null,undefined,0,{},false,'',a,new String(''),Array(1),{length:0},
    {[Symbol.iterator]:()=>null},{[Symbol.iterator]:()=>({next:()=>false})}])rejects(input)
  rejects((function*(){yield row(a);throw Error('private diagnostic')})())
  let closed=0
  function* broken(){
    try{yield row(b);yield null}finally{closed++}
  }
  rejects(broken())
  assert.equal(closed,1)
})

test('120,000 observations keep 40,000 exact boards, their late decisions and representative positions',()=>{
  const size=40000
  const key=i=>board('lever','unit-'+String(i).padStart(5,'0'))
  const best=i=>i%2?'community':'web'
  function* input(){
    for(let i=0;i<size;i++)yield row(key(i))
    for(let i=size-1;i>=0;i--)yield row(key(i),best(i))
    for(let i=0;i<size;i++)yield row(key(i),'scanner',decisions[i%6])
  }
  const {groups,counts}=planSourceReview(input())
  assert.equal(groups.length,size)
  assert.deepEqual(counts,{blocked:6667,covered:6667,pending:6667,prior:6667,hold:6666,review:6666})
  for(const [position,item] of groups.entries()){
    const i=position<size/2?2*position:2*position-size+1
    assert.deepEqual(item,group(2*size-1-i,[best(i),'scanner','directory'],decisions[i%6],2))
  }
  assert.equal(groups.reduce((sum,g)=>sum+1+g.repeats,0),120000)
})
