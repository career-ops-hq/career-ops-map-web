import assert from 'node:assert/strict'
import {test} from 'node:test'
import {planSourceFallback} from '../intake/source-fallback.mjs'

const fingerprint=i=>i.toString(16).padStart(64,'0')
const row=(i,state='no-link',approved=true)=>({fingerprint:fingerprint(i),state,approved})
const limits=overrides=>({budgetMicros:20,maxRequests:4,prices:{treg:3,firecrawl:5},used:[],...overrides})
const plan=(action,reason,micros=0)=>({action,reason,micros})
const hold=reason=>plan('hold',reason)
const search=plan('treg','no-link',3)
const collect=plan('firecrawl','dynamic',5)
const states=['covered','pending','known-ats','no-link','dynamic','blocked','rate-limit',
  'partial','unresolved']

test('a late conflict vetoes every occurrence before any reservation in either order',()=>{
  let pairs=0
  for(const first of states)for(const other of states){
    if(first===other)continue
    const rows=[row(1,first),row(2),row(1,other),row(1,first)]
    const conflict=hold('conflict')
    assert.deepEqual(planSourceFallback(rows,limits({budgetMicros:3,maxRequests:1})),{
      plans:[conflict,search,conflict,conflict],reservedMicros:3,requests:1
    })
    pairs++
  }
  assert.equal(pairs,72)
})

test('only two locally exhausted states reserve external calls, with no source fields',()=>{
  const rows=states.map((state,i)=>row(i,state,state==='no-link'||state==='dynamic'))
  const expected=[
    plan('skip','covered'),plan('skip','pending'),plan('reader','known-ats'),search,collect,
    hold('blocked'),hold('rate-limit'),plan('review','partial'),plan('review','unresolved')
  ]
  assert.deepEqual(planSourceFallback(rows,limits()),{plans:expected,reservedMicros:8,requests:2})
  assert.deepEqual(planSourceFallback([],limits()),{plans:[],reservedMicros:0,requests:0})
})

test('a suspension never triggers a reader, a search or a different provider',()=>{
  const rows=[row(1,'blocked'),row(2,'rate-limit'),row(1,'blocked'),row(2,'rate-limit')]
  assert.deepEqual(planSourceFallback(rows,limits()),{
    plans:rows.map(r=>hold(r.state)),reservedMicros:0,requests:0
  })
})

test('a denial covers the source even if permission was granted on another copy',()=>{
  for(const state of ['no-link','dynamic']){
    for(const approved of [false,true]){
      const rows=[row(1,state,approved),row(2,state,false),row(1,state,!approved)]
      assert.deepEqual(planSourceFallback(rows,limits()),{
        plans:rows.map(()=>hold('not-approved')),reservedMicros:0,requests:0
      })
    }
  }
})

test('an unpriced provider cannot borrow a price or switch to the other route',()=>{
  const rows=[row(1),row(2,'dynamic')]
  for(const [prices,plans,reservedMicros,requests] of [
    [{treg:null,firecrawl:5},[hold('no-price'),collect],5,1],
    [{treg:3,firecrawl:null},[search,hold('no-price')],3,1],
    [{treg:null,firecrawl:null},[hold('no-price'),hold('no-price')],0,0]
  ])assert.deepEqual(planSourceFallback(rows,limits({prices})),{plans,reservedMicros,requests})
})

test('used and repeated fingerprints cannot initiate a second attempt',()=>{
  const used=Object.freeze([fingerprint(0),fingerprint(0),fingerprint(2)])
  const rows=[row(0),row(1,'dynamic'),row(0),row(1,'dynamic'),row(2,'known-ats'),
    row(3,'known-ats',false),row(3,'known-ats'),row(4)]
  const expected={
    plans:[hold('used'),collect,hold('used'),hold('duplicate'),hold('used'),
      plan('reader','known-ats'),hold('duplicate'),search],
    reservedMicros:8,requests:2
  }
  assert.deepEqual(planSourceFallback(rows,limits({used})),expected)
  const history=new Set(used)
  assert.deepEqual(planSourceFallback(rows,limits({used:history})),expected)
  assert.deepEqual(history,new Set(used))
})

test('zero balances retain the local route and hold only external work',()=>{
  const rows=[row(1),row(2,'known-ats',false),row(3,'dynamic')]
  const cases=[[limits({budgetMicros:0}),'budget'],[limits({maxRequests:0}),'request-limit']]
  for(const [policy,reason] of cases){
    assert.deepEqual(planSourceFallback(rows,policy),{
      plans:[hold(reason),plan('reader','known-ats'),hold(reason)],reservedMicros:0,requests:0
    })
  }
})

test('one cumulative budget in input order admits a later affordable request',()=>{
  const a=row(1),b=row(2,'dynamic'),c=row(3),policy=limits({budgetMicros:7})
  assert.deepEqual(planSourceFallback([a,b,c],policy),{
    plans:[search,hold('budget'),search],reservedMicros:6,requests:2
  })
  assert.deepEqual(planSourceFallback([b,a,c],policy),{
    plans:[collect,hold('budget'),hold('budget')],reservedMicros:5,requests:1
  })
  assert.deepEqual(planSourceFallback([b,a,c],limits({maxRequests:2})),{
    plans:[collect,search,hold('request-limit')],reservedMicros:8,requests:2
  })
})

test('safe integer ceilings are inclusive and an overflowing sum is never reserved',()=>{
  const max=Number.MAX_SAFE_INTEGER
  const policy=limits({budgetMicros:max,maxRequests:max,prices:{treg:max-1,firecrawl:1}})
  const rows=[row(1),row(2),row(3,'dynamic'),row(4,'dynamic')]
  assert.deepEqual(planSourceFallback(rows,policy),{
    plans:[plan('treg','no-link',max-1),hold('budget'),plan('firecrawl','dynamic',1),hold('budget')],
    reservedMicros:max,requests:2
  })
})

test('reservations agree with exact integer sums across price, order and limit boundaries',()=>{
  const max=Number.MAX_SAFE_INTEGER
  const batch=[row(1),row(2,'dynamic'),row(3),row(4,'dynamic')]
  const pairs=[null,1,3,max].flatMap(treg=>[null,2,5,max-1].map(firecrawl=>({treg,firecrawl})))
  let cases=0
  for(const rows of [batch,batch.toReversed()])for(const budgetMicros of [0,1,3,5,8,max-1,max]){
    for(const maxRequests of [0,1,2,4])for(const prices of pairs){
      const {plans,reservedMicros,requests}=planSourceFallback(rows,limits({budgetMicros,maxRequests,prices}))
      let total=0n,count=0
      for(const [i,{state}] of rows.entries()){
        const cost=state==='no-link'?prices.treg:prices.firecrawl
        const fits=cost!==null&&count<maxRequests&&total+BigInt(cost)<=BigInt(budgetMicros)
        assert.equal(plans[i].micros,fits?cost:0)
        if(fits){
          total+=BigInt(cost)
          count++
        }else assert.equal(plans[i].action,'hold')
      }
      assert.equal(BigInt(reservedMicros),total)
      assert.equal(requests,count)
      cases++
    }
  }
  assert.equal(cases,896)
})

test('one pass per iterable snapshots reused data and exposes no shared mutable plans',()=>{
  let traversals=0
  const used={*[Symbol.iterator](){traversals++;yield fingerprint(4)}}
  const rows={*[Symbol.iterator](){
    traversals++
    const item=Object.assign(Object.create(null),row(1))
    yield item
    yield Object.assign(item,row(2,'dynamic'))
    yield Object.assign(item,row(3))
    yield Object.assign(item,row(4))
    item.state='blocked'
  }}
  const policy=Object.freeze(limits({used,prices:Object.freeze({treg:3,firecrawl:5})}))
  const result=planSourceFallback(rows,policy)
  assert.equal(traversals,2)
  assert.deepEqual(result,{plans:[search,collect,search,hold('used')],reservedMicros:11,requests:3})
  assert.notEqual(result.plans[0],result.plans[2])
  const frozen=Object.freeze([Object.freeze(row(1))])
  assert.deepEqual(planSourceFallback(frozen,limits()),{plans:[search],reservedMicros:3,requests:1})
})

test('custom iterators on arrays can supply prior attempts and late vetoes',()=>{
  const first={...row(1),fingerprint:'abcdef01'.repeat(8)}
  const used=[]
  used[Symbol.iterator]=function*(){yield first.fingerprint}
  assert.deepEqual(planSourceFallback([first],limits({used})),{
    plans:[hold('used')],reservedMicros:0,requests:0
  })
  const rows=[first]
  rows[Symbol.iterator]=function*(){yield first;yield {...first,state:'blocked'}}
  assert.deepEqual(planSourceFallback(rows,limits()),{
    plans:[hold('conflict'),hold('conflict')],reservedMicros:0,requests:0
  })
})

test('the operator can carry the remaining balances and attempts into the next closed batch',()=>{
  const policy=limits({budgetMicros:7,maxRequests:2})
  const previous=planSourceFallback([row(1)],policy)
  const next=planSourceFallback([row(1),row(2,'dynamic'),row(3),row(4)],{
    ...policy,used:[fingerprint(1)],budgetMicros:policy.budgetMicros-previous.reservedMicros,
    maxRequests:policy.maxRequests-previous.requests
  })
  assert.deepEqual(next,{
    plans:[hold('used'),hold('budget'),search,hold('request-limit')],reservedMicros:3,requests:1
  })
  assert.equal(previous.reservedMicros+next.reservedMicros,6)
  assert.equal(previous.requests+next.requests,2)
})

function rejects(rows,policy){
  assert.throws(()=>planSourceFallback(rows,policy),error=>{
    assert(error instanceof TypeError)
    assert.equal(error.message,'Invalid source fallback input')
    assert.equal(error.stack,error.toString())
    assert.equal(error.cause,undefined)
    assert.deepEqual(Object.keys(error),[])
    return true
  })
}

test('bad policy data fails closed even when there are no candidates',()=>{
  const invalid=[-1,0.5,NaN,Infinity,-Infinity,Number.MAX_SAFE_INTEGER+1,'1',true,1n,undefined]
  for(const name of ['budgetMicros','maxRequests']){
    for(const value of [...invalid,null])rejects([],limits({[name]:value}))
  }
  for(const name of ['treg','firecrawl']){
    for(const value of [...invalid,0])rejects([],limits({prices:{...limits().prices,[name]:value}}))
  }
  for(const value of [null,undefined,'',true,[],{},Object.create(limits())]){
    rejects([],value)
    rejects([],limits({prices:value}))
  }
  for(const name of Object.keys(limits())){
    const policy=limits()
    delete policy[name]
    rejects([],policy)
  }
})

test('all projected fields and historical fingerprints are strictly validated',()=>{
  for(const value of [null,undefined,0,false,{},'',new String(''),Array(1)]){
    rejects(value,limits())
    rejects([],limits({used:value}))
  }
  for(const fingerprint of [null,undefined,0,'','a'.repeat(63),'b'.repeat(65),'F'.repeat(64),
    'g'.repeat(64),'a'.repeat(64)+'\n',new String('a'.repeat(64)),Symbol()]){
    rejects([row(0),{...row(1,'covered'),fingerprint}],limits())
    rejects([],limits({used:[row(0).fingerprint,fingerprint]}))
  }
  for(const state of [null,'','unknown','treg','firecrawl','toString','__proto__',new String('covered')])
    rejects([row(1,state)],limits())
  for(const approved of [null,'true',1,0,new Boolean(false)])rejects([row(1,'pending',approved)],limits())
  for(const value of [null,undefined,[],Object.create(row(1)),{...row(1),extra:true}])
    rejects([value],limits())
  for(const name of Object.keys(row(1))){
    const item=row(1)
    delete item[name]
    rejects([item],limits())
  }
})

test('input errors discard all results without echoing diagnostics or running field getters',()=>{
  let reads=0
  const fail=()=>{reads++;throw Error('private diagnostic')}
  const accessor=(item,key)=>Object.defineProperty(item,key,{get:fail})
  for(const name of Object.keys(row(1)))rejects([row(2),accessor(row(1),name)],limits())
  for(const name of Object.keys(limits()))rejects([],accessor(limits(),name))
  rejects(accessor([row(1)],0),limits())
  rejects([],limits({used:accessor([fingerprint(1)],0)}))
  rejects([],limits({prices:accessor(limits().prices,'treg')}))
  const traps={get:fail,getOwnPropertyDescriptor:fail,ownKeys:fail}
  rejects([new Proxy(row(1),traps)],limits())
  rejects(new Proxy([row(1)],traps),limits())
  rejects([],new Proxy(limits(),traps))
  rejects([],limits({used:new Proxy([],traps)}))
  assert.equal(reads,0)
  function* broken(first){yield first;throw Error('private diagnostic')}
  rejects(broken(row(1)),limits())
  rejects([row(1)],limits({used:broken(fingerprint(2))}))
})
