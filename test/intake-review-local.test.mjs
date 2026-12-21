import assert from 'node:assert/strict'
import {test} from 'node:test'
import {discoveryHistory} from '../intake/discovery-history.mjs'
import {reviewLocal} from '../intake/review-local.mjs'

const key=(ats,board,region='')=>['board',ats,region,board].join('\n')
const a=key('lever','a'),b=key('ashby','b'),c=key('lever','c'),d=key('lever','d')
const row=(key,channel='directory',decision='review',evidence='verified')=>({key,channel,decision,evidence})
const zero={blocked:0,covered:0,pending:0,prior:0,conflict:0,missing:0,hold:0}
const count=(rows,keys,overrides={})=>({rows,keys,repeats:rows-keys,excluded:zero,deferred:0,
  partial:0,systems:0,...overrides})

function resolve(rows,limit){
  const {indices,leads,stats}=reviewLocal(rows,limit)
  const selected=[...indices,...leads]
  assert.equal(new Set(selected.map(i=>rows[i].key)).size,selected.length)
  assert.equal(stats.keys,selected.length+stats.deferred+Object.values(stats.excluded).reduce((a,b)=>a+b,0))
  assert.equal(stats.rows,stats.keys+stats.repeats)
  assert.equal(stats.rows,rows.length)
  for(const i of indices)assert.equal(rows[i].evidence,'verified')
  for(const i of leads){
    assert.equal(rows[i].evidence,'lead')
    assert.equal(rows[i].decision,'review')
  }
  return {indices:indices.map(i=>rows[i].key),leads:leads.map(i=>rows[i].key),stats}
}

test('the verified link and the partial-history hold must belong to the same observation',()=>{
  const rows=[
    row(a,'directory','hold','lead'),row(a,'web'),
    row(b,'directory','hold'),row(b,'web'),
    row(c,'web','review','lead'),row(c,'directory'),
    row(d,'community','review','lead'),row(d,'community','review','lead'),
    row(key('lever','e'),'community','hold'),row(key('lever','e'),'scanner','hold','lead')
  ]
  const stats=count(10,5,{excluded:{...zero,hold:2},partial:1,systems:2})
  assert.deepEqual(reviewLocal(rows,30),{indices:[2,5],leads:[6],stats})
  assert.deepEqual(resolve(rows.toReversed(),30),{indices:[b,c],leads:[d],stats})
  assert.deepEqual(resolve(rows,2),{indices:[b,c],leads:[],stats:{...stats,deferred:1}})
})

test('all pairs of history and evidence states obey the veto before the limit in both orders',()=>{
  const states=['blocked','covered','pending','prior','hold','review']
  const choices=states.flatMap(decision=>['verified','lead','missing','conflict'].map(evidence=>
    ({decision,evidence})))
  let checked=0
  for(const first of choices)for(const second of choices){
    const same=[{key:a,channel:'web',...first},{key:a,channel:'directory',...second}]
    const veto=same.some(r=>!['review','hold'].includes(r.decision)||
      ['missing','conflict'].includes(r.evidence)||(r.decision==='hold'&&r.evidence!=='verified'))
    const verified=same.some(r=>r.evidence==='verified')
    for(const input of [same,same.toReversed()]){
      const {indices,leads,stats}=reviewLocal(input,1)
      assert.equal(indices.length,Number(!veto&&verified))
      assert.equal(leads.length,Number(!veto&&!verified))
      assert.equal(stats.partial,Number(!veto&&same.some(r=>r.decision==='hold')))
      if(indices.length){
        assert.equal(input[indices[0]].evidence,'verified')
        assert.equal(input[indices[0]].decision,stats.partial?'hold':'review')
      }
      checked++
    }
  }
  assert.equal(checked,1152)
})

test('a late veto, conflict or missing evidence removes the whole key and frees its slot',()=>{
  const causes=['blocked','covered','pending','prior','conflict','missing','hold']
  const keys=causes.map(name=>key('lever',name))
  const rows=keys.map(k=>row(k,'web'))
  rows.push(row(b))
  for(const [i,name] of causes.entries()){
    if(i<4)rows.push(row(keys[i],'directory',name))
    else if(i<6)rows.push(row(keys[i],'scanner','review',name))
    else rows.push(row(keys[i],'community','hold','lead'))
  }
  rows.push(row(keys[0],'scanner','covered','conflict'),row(keys[4],'web','review','missing'))
  const excluded=Object.fromEntries(causes.map(s=>[s,1]))
  for(const input of [rows,rows.toReversed()]){
    assert.deepEqual(resolve(input,1),{indices:[b],leads:[],stats:count(17,8,{excluded,systems:1})})
  }
})

test('a history gap yields only a local index and explicit history still wins',()=>{
  const keys=[a,b,c,d]
  const facts=[{key:c,reason:'prior'},{key:d,reason:'pending'}]
  const history=discoveryHistory(keys,facts,[{ats:'ashby',complete:true}])
  const rows=keys.map((k,i)=>row(k,'community',history[i].state))
  const result=reviewLocal(rows,30)
  assert.deepEqual(result,{indices:[1,0],leads:[],stats:count(4,4,{
    excluded:{...zero,prior:1,pending:1},partial:1,systems:2
  })})
  assert.equal(rows[result.indices[1]].decision,'hold')
})

test('direct contributions, distinct corroboration and verified evidence outrank repeats',()=>{
  const e=key('other','echo')
  const rows=[row(a,'web'),row(a,'web'),row(a,'web'),row(b,'scanner'),row(b),
    row(c,'community'),row(c,'directory'),row(d,'web','review','lead'),row(e,'cli')]
  assert.deepEqual(resolve(rows,1).indices,[c])
  assert.deepEqual(resolve(rows,3).indices,[c,e,a])
  assert.deepEqual(resolve(rows,4).leads,[])
  const full=resolve(rows,5)
  assert.deepEqual(full.indices,[c,e,a,b])
  assert.deepEqual(full.leads,[d])
  assert.deepEqual(resolve(rows.toReversed(),5),full)
})

test('each system gets a turn before repeats, then the remaining systems exhaust their queues',()=>{
  const rows=[row(d),row(b),row(c),row(a),row(key('workday','orchid/wd5/Open'))]
  const ordered=[b,a,rows[4].key,c,d]
  for(const input of [rows,rows.toReversed()]){
    for(let limit=0;limit<=rows.length+1;limit++){
      const {indices,stats}=resolve(input,limit)
      assert.deepEqual(indices,ordered.slice(0,limit))
      assert.equal(stats.systems,Math.min(limit,3))
      assert.equal(stats.deferred,Math.max(0,rows.length-limit))
    }
  }
})

test('regions, sites, case and full binary UTF-8 order survive exact consolidation',()=>{
  const keys=[key('lever','z','us'),key('lever','z','eu'),key('lever','\u{10000}'),
    key('lever','\ue000'),key('lever','A'),key('lever','a'),
    key('workday','orchid/wd5/Open'),key('workday','orchid/wd5/Campus')]
  const expected=[4,7,5,6,3,2,1,0].map(i=>keys[i])
  const rows=keys.map(k=>row(k))
  assert.deepEqual(resolve(rows,30).indices,expected)
  assert.deepEqual(resolve(rows.toReversed(),30).indices,expected)
})

test('one shared cap applies to both lists with a default of 30 and an absolute maximum of 200',()=>{
  const rows=Array.from({length:230},(_,i)=>row(key('ashby','a'+String(i).padStart(3,'0')),
    'scanner','review',i<160?'verified':'lead'))
  const sample=reviewLocal(rows)
  assert.deepEqual(sample.indices,Array.from({length:30},(_,i)=>i))
  assert.equal(sample.stats.deferred,200)
  assert.deepEqual(reviewLocal(rows,0),{indices:[],leads:[],stats:count(230,230,{deferred:230})})
  const full=reviewLocal(rows,200)
  assert.equal(full.indices.length,160)
  assert.equal(full.leads.length,40)
  assert.equal(full.stats.deferred,30)
  assert.deepEqual(reviewLocal(rows,Number.MAX_SAFE_INTEGER),full)
  assert.deepEqual(reviewLocal([],0),{indices:[],leads:[],stats:count(0,0)})
})

test('one-shot and reused rows retain the first position of the best qualifying channel',()=>{
  let traversals=0
  const rows={*[Symbol.iterator](){
    traversals++
    const current=Object.create(null)
    for(const channel of ['directory','community','cli','web','web'])yield Object.assign(current,row(a,channel))
    current.key='changed'
  }}
  assert.deepEqual(reviewLocal(rows,1),{indices:[3],leads:[],stats:count(5,1,{systems:1})})
  assert.equal(traversals,1)
  const custom=[row(a)]
  custom[Symbol.iterator]=function*(){yield this[0];yield row(a,'web','blocked')}
  assert.deepEqual(reviewLocal(custom,1).stats.excluded,{...zero,blocked:1})
})

test('42,141 partial-history keys remain bounded, and late evidence changes the full ranking',()=>{
  const size=42141
  function* rows(){
    for(let i=0;i<size;i++)yield row(key('lever','unit'+i),'directory','hold')
    yield row(key('lever','unit0'),'web','blocked')
    yield row(key('ashby','other'),'web','hold')
  }
  const {indices,leads,stats}=reviewLocal(rows(),200)
  assert.equal(indices.length,200)
  assert.equal(indices[0],size+1)
  assert.equal(indices.includes(0),false)
  assert.deepEqual(leads,[])
  assert.deepEqual(stats,count(size+2,size+1,{
    excluded:{...zero,blocked:1},deferred:size-200,partial:200,systems:2
  }))
})

function rejects(rows,limit){
  assert.throws(()=>reviewLocal(rows,limit),error=>{
    assert(error instanceof TypeError)
    assert.equal(error.message,'Invalid local review input')
    assert.equal(error.stack,error.toString())
    assert.equal(error.cause,undefined)
    assert.deepEqual(Object.keys(error),[])
    return true
  })
}

test('bad limits, incomplete projections and invalid values abort even beyond a zero limit',()=>{
  for(const n of [-1,0.5,NaN,Infinity,-Infinity,Number.MAX_SAFE_INTEGER+1,null,true,'1',1n])rejects([],n)
  for(const input of [null,undefined,0,false,{},'','text',new String(''),Array(1)])rejects(input,1)
  for(const name of Object.keys(row(a))){
    const item=row(a)
    delete item[name]
    rejects([row(a),item],0)
  }
  for(const invalid of [null,undefined,[],Object.create(row(a)),{...row(a),extra:'private'},
    {...row(a),[Symbol()]:1},row('unverified'),row(key('workday','a/wd5/b','eu')),row(key('icims','a')),
    row(a,'catalog'),row(a,'web','approved'),{...row(a),evidence:null},
    row(a,'web','review','unknown'),row(a,'web','hold',new String('verified'))]){
    rejects([row(b),invalid],1)
  }
})

test('accessors and proxies remain inert and iterator errors return no diagnostic or partial plan',()=>{
  let reads=0,closed=0
  const fail=()=>{reads++;throw Error('private data')}
  const traps={get:fail,getPrototypeOf:fail,getOwnPropertyDescriptor:fail,ownKeys:fail}
  for(const name of Object.keys(row(a)))rejects([Object.defineProperty(row(a),name,{get:fail})],1)
  rejects([new Proxy(row(a),traps)],1)
  rejects(new Proxy([row(a)],traps),1)
  rejects(Object.defineProperty([],0,{get:fail}),1)
  rejects(Object.defineProperty({},Symbol.iterator,{get:fail}),1)
  assert.equal(reads,0)
  rejects((function*(){yield row(a);throw Error('private diagnostic')})(),1)
  rejects((function*(){try{yield row(b);yield null}finally{closed++}})(),1)
  assert.equal(closed,1)
})

test('a stream cannot supply a review candidate through an iterator or step getter',()=>{
  let reads=0
  for(const name of ['next','done','value']){
    const step={done:false,value:row(a,'web')}
    let finished=false
    const iterator={next(){
      if(finished)return {done:true}
      finished=true
      return step
    }}
    const target=name==='next'?iterator:step
    const value=target[name]
    Object.defineProperty(target,name,{get(){reads++;return value}})
    rejects({[Symbol.iterator]:()=>iterator},1)
  }
  assert.equal(reads,0)
})
