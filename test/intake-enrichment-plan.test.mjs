import {test} from 'node:test'
import assert from 'node:assert/strict'
import {planEnrichment} from '../intake/enrichment-plan.mjs'

const hash=n=>n.toString(16).padStart(64,'0')
const question=(n,state='missing')=>({key:hash(n),state})
const row=(n,questions=[question(1)],changes={})=>({
  input:hash(n),model:hash(100),method:hash(200),permitted:true,questions,...changes
})
const limits=changes=>({approved:true,maxCalls:10,maxQuestions:20,...changes})
const call=(index,...keys)=>({index,keys:keys.map(hash)})

test('combine pending keys once, sort the call and keep every original question position',()=>{
  const rows=[
    row(1,[question(4),question(3),question(1)]),
    row(2,[question(4)]),
    row(1,[question(2),question(4),question(3,'local')]),
    row(1,[question(1,'cached'),question(2)])
  ]
  assert.deepEqual(planEnrichment(rows,limits()),{
    calls:[call(0,2,4),call(1,4)],
    plans:[['request','reuse','reuse'],['request'],['request','reuse','local'],['cached','reuse']]
  })
  assert.deepEqual(planEnrichment([],limits()),{calls:[],plans:[]})
})

test('the first group appearance sets its index and priority even before its first missing key',()=>{
  const rows=[row(1,[question(1,'local')]),row(2),row(1,[question(2)]),row(1,[question(2)])]
  assert.deepEqual(planEnrichment(rows,limits({maxCalls:1})),{
    calls:[call(0,2)],plans:[['local'],['hold'],['request'],['reuse']]
  })
})

test('input, model, method and question fingerprints have independent scopes',()=>{
  const rows=[
    row(1),row(2),row(1,undefined,{model:hash(101)}),row(1,undefined,{method:hash(201)}),
    row(1,[question(1,'cached'),question(2)]),row(2),row(1,undefined,{model:hash(200),method:hash(100)})
  ]
  assert.deepEqual(planEnrichment(rows,limits()),{
    calls:[call(0,2),call(1,1),call(2,1),call(3,1),call(6,1)],
    plans:[['reuse'],['request'],['request'],['request'],['cached','request'],['reuse'],['request']]
  })
})

test('a late permission veto holds the entire matching payload before any budget is used',()=>{
  const rows=[row(1),row(2),row(1,[question(2)],{permitted:false}),row(1)]
  assert.deepEqual(planEnrichment(rows,limits({maxCalls:1,maxQuestions:1})),{
    calls:[call(1,1)],plans:[['hold'],['request'],['hold'],['hold']]
  })
  assert.deepEqual(planEnrichment(rows,limits({approved:false})),{
    calls:[],plans:rows.map(()=>['hold'])
  })
})

test('a denied or uncertain key suppresses all requests for that key, never its neighbors',()=>{
  for(const stop of ['denied','uncertain']){
    const rows=[row(1,[question(1),question(2)]),row(1),row(1,[question(1,stop)])]
    for(const input of [rows,rows.toReversed()]){
      assert.deepEqual(planEnrichment(input,limits({maxQuestions:1})),{
        calls:[call(0,2)],plans:input.map(item=>item.questions.map(q=>q.key===hash(1)?'hold':'request'))
      })
    }
  }
})

test('limits count distinct pending questions across calls and never split oversized batches',()=>{
  const rows=[row(1,[question(2),question(1)]),row(2),row(1,[question(3)]),row(3),row(2)]
  assert.deepEqual(planEnrichment(rows,limits({maxQuestions:2})),{
    calls:[call(1,1),call(3,1)],plans:[['hold','hold'],['request'],['hold'],['request'],['reuse']]
  })
  assert.deepEqual(planEnrichment(rows,limits({maxQuestions:4})),{
    calls:[call(0,1,2,3),call(1,1)],plans:[['request','request'],['request'],['request'],['hold'],['reuse']]
  })
  assert.deepEqual(planEnrichment(rows,limits({maxCalls:1,maxQuestions:3})),{
    calls:[call(0,1,2,3)],plans:[['request','request'],['hold'],['request'],['hold'],['hold']]
  })
})

test('valid peer evidence works with no remaining balance, unfunded work never produces reuse',()=>{
  const rows=[
    row(1,[question(2),question(1),question(3)]),
    row(1,[question(1,'local'),question(2,'cached'),question(3)])
  ]
  for(const policy of [limits({maxCalls:0}),limits({maxQuestions:0})]){
    assert.deepEqual(planEnrichment(rows,policy),{
      calls:[],plans:[['reuse','reuse','hold'],['local','cached','hold']]
    })
  }
})

test('a conflict holds missing copies even in the presence of validated peer evidence',()=>{
  for(const evidence of ['local','cached']){
    for(const veto of ['denied','uncertain']){
      const rows=[row(1),row(1,[question(1,evidence)]),row(1,[question(1,veto)])]
      for(const input of [rows,rows.toReversed()]){
        assert.deepEqual(planEnrichment(input,limits()),{
          calls:[],plans:[['hold'],[evidence],['hold']]
        })
      }
    }
  }
  const rows=[row(1),row(1,[question(1,'local')]),row(1,[question(1,'cached')])]
  assert.deepEqual(planEnrichment(rows,limits()),{
    calls:[],plans:[['reuse'],['local'],['cached']]
  })
  const held={calls:[],plans:[['hold'],['local'],['cached']]}
  assert.deepEqual(planEnrichment(rows,limits({approved:false})),held)
  rows[2].permitted=false
  assert.deepEqual(planEnrichment(rows,limits()),held)
})

test('one traversal snapshots reused projections and respects custom iterable vetoes',()=>{
  let traversals=0
  const rows={*[Symbol.iterator](){
    traversals++
    const q=Object.assign(Object.create(null),question(1))
    const entry=Object.assign(Object.create(null),row(1,[q]))
    yield entry
    entry.input=hash(2)
    yield entry
    entry.input=hash(1)
    q.state='cached'
    yield entry
    q.key=hash(2)
    q.state='missing'
    yield entry
    entry.permitted=false
    q.state='denied'
  }}
  assert.deepEqual(planEnrichment(rows,limits()),{
    calls:[call(0,2),call(1,1)],plans:[['reuse'],['request'],['cached'],['request']]
  })
  assert.equal(traversals,1)
  const custom=[row(1)]
  custom[Symbol.iterator]=function*(){yield this[0];yield row(1,[question(1,'uncertain')])}
  assert.deepEqual(planEnrichment(custom,limits()),{calls:[],plans:[['hold'],['hold']]})
})

test('the output owns its lists and exposes only selected keys, indices and decisions',()=>{
  const questions=Object.freeze([Object.freeze(question(2)),Object.freeze(question(1))])
  const first=Object.freeze(row(10,questions))
  const rows=Object.freeze([first,first,Object.freeze(row(20,questions))])
  const policy=Object.freeze(limits({maxQuestions:Number.MAX_SAFE_INTEGER,maxCalls:Number.MAX_SAFE_INTEGER}))
  const result=planEnrichment(rows,policy)
  const expected={calls:[call(0,1,2),call(2,1,2)],plans:[
    ['request','request'],['reuse','reuse'],['request','request']
  ]}
  assert.deepEqual(result,expected)
  assert.deepEqual(Reflect.ownKeys(result).sort(),['calls','plans'])
  for(const item of result.calls)assert.deepEqual(Reflect.ownKeys(item).sort(),['index','keys'])
  result.calls[0].keys.reverse()
  result.plans[0].pop()
  assert.deepEqual(result.calls[1],expected.calls[1])
  assert.deepEqual(result.plans[2],expected.plans[2])
  assert.deepEqual(planEnrichment(rows,policy),expected)
})

test('compare one call per posting to grouping with the same permissions, evidence and limits',()=>{
  const rows=Array.from({length:1000},(_,i)=>row(Math.floor(i/10),[
    question(1),question(2),question(3,i%10===0?'local':'missing'),question(4,i%10===9?'cached':'missing')
  ]))
  // The baseline already skips local and cached answers on their own row.
  const baseline=rows.map(r=>r.questions.filter(q=>q.state==='missing').length)
  assert.equal(baseline.filter(n=>n>0).length,1000)
  assert.equal(baseline.reduce((a,b)=>a+b,0),3800)
  const policy=limits({maxCalls:1000,maxQuestions:4000})
  // With distinct effective inputs the planner must match that baseline.
  const distinct=rows.map((entry,i)=>({...entry,input:hash(i)}))
  const control=planEnrichment(distinct,policy)
  assert.deepEqual(control.calls.map(c=>c.keys.length),baseline)
  const {calls,plans}=planEnrichment(rows,policy)
  assert.deepEqual(calls,Array.from({length:100},(_,i)=>call(i*10,1,2)))
  assert.equal(calls.reduce((sum,c)=>sum+c.keys.length,0),200)
  const decisions=plans.flat()
  assert.equal(decisions.filter(d=>d==='request').length,200)
  assert.equal(decisions.filter(d=>d==='reuse').length,3600)
  assert.equal(decisions.filter(d=>d==='hold').length,0)
})

function rejects(rows,policy){
  assert.throws(()=>planEnrichment(rows,policy),error=>{
    assert.ok(error instanceof TypeError)
    assert.equal(error.message,'Invalid enrichment input')
    assert.equal(error.stack,error.toString())
    assert.equal(error.cause,undefined)
    assert.deepEqual(Object.keys(error),[])
    return true
  })
}

test('repeating a key within one row is invalid even for contradictory or unfunded work',()=>{
  const seen=['missing','local','cached','denied','uncertain']
  for(const first of seen)for(const last of seen){
    const duplicate=row(1,[question(1,first),question(2),question(1,last)])
    rejects([row(2),duplicate],limits())
    rejects([duplicate],limits({maxCalls:0,approved:false}))
  }
})

test('all limits and permissions are required and checked without coercion',()=>{
  for(const key of ['maxCalls','maxQuestions']){
    for(const value of [undefined,null,true,'1',1n,-1,0.5,NaN,Infinity,-Infinity,Number.MAX_SAFE_INTEGER+1]){
      rejects([],limits({[key]:value}))
    }
  }
  for(const value of [undefined,null,0,1,'true',new Boolean(false)]){
    rejects([],limits({approved:value}))
    rejects([row(1,undefined,{permitted:value})],limits({approved:false}))
  }
  for(const policy of [undefined,null,{},[],{...limits(),text:'private'},Object.create(limits())]){
    rejects([],policy)
  }
  for(const key of Object.keys(limits())){
    const policy=limits()
    delete policy[key]
    rejects([],policy)
  }
})

test('only strict fingerprints, known states and nonempty dense question lists are accepted',()=>{
  const invalid=[null,undefined,0,false,{},'','x'.repeat(64),hash(1)+'\n','a'.repeat(63),
    'b'.repeat(65),'F'.repeat(64),new String(hash(1)),Symbol()]
  for(const value of invalid){
    for(const name of ['input','model','method'])rejects([row(1,undefined,{[name]:value})],limits())
    rejects([row(1,[{key:value,state:'local'}])],limits())
  }
  for(const state of [null,undefined,'','other','toString','__proto__',new String('missing')]){
    rejects([row(1,[{key:hash(1),state}])],limits())
  }
  for(const rows of [null,undefined,{},false,'',new String(''),Array(1)])rejects(rows,limits())
  for(const questions of [null,undefined,[],Array(1),new Set([question(1)]),{0:question(1),length:1},
    [undefined],Object.assign([question(1)],{text:'private'})]){
    rejects([{...row(1),questions}],limits())
  }
})

test('private metadata, inherited fields and accessors cannot enter the projection or diagnostics',()=>{
  for(const name of Object.keys(row(1))){
    const item=row(1)
    delete item[name]
    rejects([item],limits())
  }
  for(const item of [null,[],{},Object.create(row(1)),{...row(1),title:'private'},
    Object.defineProperty(row(1),'url',{value:'private'})]){
    rejects([row(2),item],limits())
  }
  for(const q of [{key:hash(1)},{state:'missing'},Object.create(question(1)),{...question(1),text:'private'},
    {...question(1),[Symbol()]:true}]){
    rejects([row(1,[q])],limits())
  }
  let reads=0
  function trap(){reads++;throw Error('private')}
  const accessor=(item,key)=>Object.defineProperty(item,key,{get:trap})
  for(const name of Object.keys(limits()))rejects([],accessor(limits(),name))
  for(const name of Object.keys(row(1)))rejects([accessor(row(1),name)],limits())
  for(const name of Object.keys(question(1)))rejects([row(1,[accessor(question(1),name)])],limits())
  rejects(accessor([row(1)],0),limits())
  rejects([row(1,accessor([question(1)],0))],limits())
  const proxy=value=>new Proxy(value,{get:trap,ownKeys:trap,getOwnPropertyDescriptor:trap})
  rejects(proxy([row(1)]),limits())
  rejects([proxy(row(1))],limits())
  rejects([row(1,proxy([question(1)]))],limits())
  rejects([row(1,[proxy(question(1))])],limits())
  rejects([],proxy(limits()))
  assert.equal(reads,0)
  function* broken(){yield row(1);throw Error('private diagnostic')}
  rejects(broken(),limits())
})
