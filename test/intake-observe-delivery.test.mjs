import {after,before,test} from 'node:test'
import assert from 'node:assert/strict'
import {registerHooks} from 'node:module'
import {join} from 'node:path'
import {pathToFileURL} from 'node:url'
import {sha} from '../catalog-source.mjs'
import {destinationReceipts} from '../intake/destination-receipts.mjs'

// Keep the verified delivery, catalogs, registry and served views in memory.
// Only this import uses the fixtures. Exercise the real proof validator,
// admission identity and downstream receipt decision.
const directory='/synthetic/private',registryRoot='/synthetic/registry'
const moduleURL=new URL('../intake/observe-delivery.mjs?synthetic',import.meta.url).href
const storeURL=new URL('../intake/store.mjs?synthetic',import.meta.url).href
const rules=pathToFileURL(join(registryRoot,'contracts/03-index/rules.mjs')).href
let observeDelivery,observeDeliveries,boardTasks,hooks,f
before(async()=>{
  const boundaries=['./consolidate.mjs','./consumer.mjs','../map-edition.mjs','./map-projection.mjs',
    './receipt-company.mjs','node:fs/promises',rules]
  hooks=registerHooks({resolve(name,context,next){
    const {parentURL}=context
    if(parentURL===moduleURL&&name==='./store.mjs')return {url:storeURL,shortCircuit:true}
    if(parentURL===moduleURL&&boundaries.includes(name)||parentURL===storeURL&&name==='./brand-identity.mjs')
      return {url:import.meta.url,shortCircuit:true}
    return next(name,context)
  }})
  const adapter=await import(moduleURL)
  observeDelivery=adapter.observeDelivery
  observeDeliveries=adapter.observeDeliveries
  boardTasks=adapter.boardTasks
})
after(()=>hooks.deregister())

export const brandWriter=()=>assert.fail('Unexpected write')
export const canonicalJson=JSON.stringify
export function activeDelivery(options){
  assert.deepEqual(options,{directory,registryRoot,primary:f.primary,signal:f.signal})
  f.activeCalls++
  return f.active
}
export function* publishedParents(joined,root){
  assert.equal(joined,f.active.joined)
  assert.equal(root,join(directory,'editions'))
  f.histories++
  yield* f.parents
  if(f.incomplete)throw Error(directory)
}
export function recheckPolicy(root,rows,part,policy,signal){
  assert.equal(root,registryRoot)
  assert.equal(part,f.active.part)
  assert.equal(policy,f.eligibility)
  assert.equal(signal,f.signal)
  f.policies.push(rows.map(row=>row.key))
  return policy.requireCandidates(rows,signal)
}
export function readFile(file,{signal}){
  assert.equal(signal,f.signal)
  f.reads.push(file)
  f.onRead?.(file)
  if(!f.files.has(file))throw Error(file)
  return Buffer.from(f.files.get(file))
}
export function mapProjection({catalog,cards,signal}){
  assert.equal(signal,f.signal)
  const item=f.items.find(x=>x.row.cards[0].id===cards[0].id)
  assert.deepEqual(cards,item.row.cards)
  f.probes.push(catalog)
  return item.counts[catalog]
}
export function resolveReceiptCompany(options){
  assert.equal(options.edition,f.active.joined)
  const item=f.items.find(x=>x.row.url===options.board)
  assert.deepEqual(options,{edition:f.active.joined,board:item.row.url,domain:item.source.domain,
    refs:item.row.cards.map(card=>card.id)})
  f.resolved.push(options.board)
  f.onResolve?.(options.board)
  return item.company
}

const ref=n=>'jc_'+String(n).padStart(24,'0')
function board(region,ids,tenant='fictional'){
  const url='https://jobs.'+(region==='eu'?'eu.':'')+'lever.co/'+tenant
  const key='board\nlever\n'+region+'\n'+tenant
  const profile={name:'Example',domain:tenant+'.example'}
  const cards=ids.map(i=>({id:ref(i),source:{posting_id:'job-'+i},title:'Synthetic '+i}))
  const source={...profile,url,key,brandKey:'board:'+sha(url),n:cards.length,linked:true,ref:cards[0].id}
  const tasks=cards.map(card=>({source:key,posting_id:card.source.posting_id,card_id:card.id,
    revision:sha(canonicalJson(card))}))
  return {source,tasks,row:{key,url,profile,cards,linked:true}}
}

function fixture({size=2,omitted=[]}={}){
  const main=board('eu',[3,1]),other=board('us',[2])
  const extra=Array.from({length:size-1},(_,i)=>i?board('eu',[i+3],'synthetic-'+i):other)
  const items=[...extra,main],sources=items.map(item=>item.source)
  const primary={id:'a'.repeat(24),catalog:'base'}
  const current={id:'b'.repeat(24),base:primary.id}
  const manifest={intake:{sources}}
  const part={id:current.id,catalog:'part',manifest},joined={primary,supplement:part,manifest}
  const sorted=items.flatMap(item=>item.tasks).sort((a,b)=>a.card_id.localeCompare(b.card_id))
  const bytes=canonicalJson(sorted.filter(task=>!omitted.includes(task.card_id)))+'\n'
  const hashes={'text-tasks.json':sha(bytes),'index.json':sha('local index')}
  const batch=sha(canonicalJson(hashes)),outbox=join(directory,'outbox',batch)
  const files=new Map([
    [join(directory,'trial.json'),JSON.stringify(current)],
    [join(outbox,'manifest.json'),JSON.stringify({id:batch,hashes})],
    [join(outbox,'text-tasks.json'),bytes]
  ])
  for(const item of items){
    const {name,url,n}=item.source,org=sha(url).slice(0,20)
    item.company={name,org,matches:n,countries:n,version:'mybuild-r'+part.id,
      profile:{path:'/map/company/example-'+org.slice(0,8)}}
    item.counts={base:{missing:n},part:{same:n}}
  }
  const entries=items.toReversed().map(({row,company})=>({board:row.url,decision:'approved',
    proof:{...company,profile:{...company.profile,index:'/map-assets/'+'c'.repeat(24)+'-companies.json'}}}))
  const controller=new AbortController(),signal=controller.signal
  const eligibility={
    async requireCandidates(rows,cancel){
      assert.equal(cancel,signal)
      assert.ok(rows.length)
      f.policyChecked=true
    },
    assertCurrent(){f.pinChecked=true}
  }
  const shared={directory,registryRoot,primary,eligibility,signal}
  f={...main,...shared,batch,other,items,outbox,files,controller,
    active:{part,joined,current,receipt:{batch},readings:items.map(item=>item.row)},
    parents:extra.map((_,i)=>({manifest:{intake:{sources:sources.slice(0,-1-i)}}})),
    activeCalls:0,histories:0,policies:[],reads:[],probes:[],resolved:[],
    options:{...shared,...entries[0]},group:{...shared,entries}}
  return f
}

async function refused(options=f.options,abort=false,observe=observeDelivery){
  await assert.rejects(observe(options),error=>{
    assert.equal(error.name,abort?'AbortError':'Error')
    assert.equal(error.message,abort?'Delivery observation cancelled':'Unable to verify delivery')
    assert.equal(error.stack,error.toString())
    assert.equal(error.cause,undefined)
    return true
  })
}

function batchRefused(options=f.group,abort=false){
  return refused(options,abort,observeDeliveries)
}

test('one approved regional board in a joint delivery yields Map observations and a pending MCP',async()=>{
  const {options,source,tasks,batch}=fixture()
  const observations=await observeDelivery(options)
  const {key,url,brandKey,name,domain,linked}=source
  const identity=sha(JSON.stringify([url,key,brandKey,name,domain,linked]))
  const verified=tasks.toReversed(),version=options.proof.version
  assert.deepEqual(observations,{
    owner:{key,identity,decision:'approved'},
    reading:{key,identity,n:2,batch,complete:true,tasks:verified,removed:[]},
    map:{version,receipt:{destination:'map',key,identity,batch,version,scope:'published',
      complete:true,verified,absent:[]}},
    mcp:{receipt:null}
  })
  assert.ok(f.policyChecked&&f.pinChecked)
  assert.deepEqual(f.policies,[[key]])
  assert.deepEqual(f.probes,['part','base'])
  const result=destinationReceipts(observations)
  assert.deepEqual([result.map.status,result.map.verified,result.mcp.status],['confirmed',2,'pending'])
  assert.deepEqual(await observeDelivery(options),observations)
  observations.map.receipt.verified[0].revision=sha('different')
  assert.equal(destinationReceipts(observations).map.status,'mismatch')
})

test('the first board can progress from local checks to a served version without a new batch',async()=>{
  const {options}=fixture({size:1})
  Object.assign(options.proof.profile,{logo:'/map-assets/'+'1'.repeat(24)+'-logo.webp',inset:true,accent:'#ffe044'})
  const local=await observeDelivery({...options,proof:null})
  assert.equal(local.map.version,null)
  assert.equal(destinationReceipts(local).map.status,'projected')
  const served=await observeDelivery(options)
  assert.deepEqual(served.reading,local.reading)
  assert.equal(served.map.version,options.proof.version)
  assert.equal(destinationReceipts(served).map.status,'confirmed')
  assert.equal(destinationReceipts(served).mcp.status,'pending')
})

test('an unapproved proposal or an owner veto cannot publish',async()=>{
  const {options}=fixture()
  for(const decision of [undefined,'review','eligible','rejected']){
    const observations=await observeDelivery({...options,decision})
    assert.equal(observations.map.receipt.scope,'local')
    const result=destinationReceipts(observations)
    assert.equal(result.permission,decision==='rejected'?'rejected':'review')
    assert.equal(result.map.status,'blocked')
  }
})

test('bind every served field, including the path, to the exact board and edition',async()=>{
  const {options,other}=fixture(),{proof}=options
  for(const change of [{org:sha(other.row.url).slice(0,20)},{name:'Other'},{matches:1},{countries:1},
    {version:'new-r'+'b'.repeat(24)},{profile:{...proof.profile,path:'/map/company/other'}},
    {profile:{path:proof.profile.path}},{profile:{...proof.profile,index:directory}},{extra:true}])
    await refused({...options,proof:{...proof,...change}})
  await refused({...options,board:options.board+'/unrelated'})
  f.items.at(-1).company=null
  await refused()
})

test('reject partial or outdated projections, base overlaps, ambiguous boards and missing layers',async()=>{
  for(const counts of [{part:{same:1,changed:1}},{part:{same:1,missing:1}},
    {base:{missing:1,same:1}},{base:{missing:1,changed:1}}]){
    Object.assign(fixture().counts,counts)
    await refused()
  }
  fixture().active.readings.push(f.row)
  await refused()
  fixture().active.part=null
  await refused()
})

test('an earlier replacement, broken prefix or missing history cannot imply zero removals',async()=>{
  fixture().active.part.manifest.intake.replaces='1'.repeat(24)
  await refused()
  fixture().parents[0].manifest.intake.replaces='2'.repeat(24)
  await refused()
  fixture().parents[0].manifest.intake.sources=[f.source]
  await refused()
  fixture().parents=[]
  await refused()
  fixture().incomplete=true
  await refused()
})

test('reopening the outbox requires both the task digest and the original batch',async()=>{
  const {files,outbox,batch}=fixture()
  const path=join(outbox,'text-tasks.json'),manifest=join(outbox,'manifest.json')
  const bytes=files.get(path).replace(f.tasks[0].revision,sha('old title'))
  files.set(path,bytes)
  await refused()
  files.set(manifest,JSON.stringify({id:batch,hashes:{'text-tasks.json':sha(bytes)}}))
  await refused()
  files.delete(path)
  await refused()
})

test('policy, pointer races and cancellation fail closed without private diagnostics',async()=>{
  const {options}=fixture()
  await refused({...options,eligibility:null})
  f.eligibility.requireCandidates=async()=>{throw Error(directory)}
  await refused()
  fixture().eligibility.assertCurrent=()=>{throw Error(registryRoot)}
  await refused()
  fixture().files.set(join(directory,'trial.json'),JSON.stringify({...f.active.current,id:'c'.repeat(24)}))
  await refused()
  fixture().controller.abort(Error(directory))
  await refused(f.options,true)
  fixture().eligibility.requireCandidates=async()=>f.controller.abort(Error(registryRoot))
  await refused(f.options,true)
})

test('a proof changed while checking the active edition cannot confirm publication',async()=>{
  const {options,eligibility}=fixture()
  eligibility.assertCurrent=()=>{options.proof.profile.index='/map-assets/'+'d'.repeat(24)+'-companies.json'}
  await refused()
})

test('one renewal preserves individual observations in request order with one shared verification',async()=>{
  for(const size of [1,2,25,26,65,160]){
    const {group,items,outbox,active}=fixture({size})
    const original=structuredClone(group.entries)
    const observations=await observeDeliveries(group)
    assert.deepEqual(group.entries,original)
    assert.deepEqual(observations.map(o=>o.owner.key),items.toReversed().map(item=>item.row.key))
    assert.equal(f.activeCalls,1)
    assert.equal(f.histories,1)
    assert.deepEqual(f.policies,[active.readings.map(row=>row.key)])
    const paths=[join(outbox,'manifest.json'),join(outbox,'text-tasks.json'),join(directory,'trial.json')]
    assert.deepEqual(f.reads,paths)
    assert.ok(f.pinChecked)
    assert.deepEqual(f.probes,items.flatMap(()=>['part','base']))
    assert.deepEqual(f.resolved,original.map(entry=>entry.board))
    for(const [i,item] of items.toReversed().entries()){
      const {reading}=observations[i],{map,mcp}=destinationReceipts(observations[i])
      assert.equal(reading.batch,f.batch)
      assert.deepEqual(reading.tasks,item.tasks.toSorted((a,b)=>a.card_id.localeCompare(b.card_id)))
      assert.deepEqual([map.status,map.verified,mcp.status],['confirmed',item.source.n,'pending'])
    }

    const {entries,...shared}=fixture({size}).group
    for(const [i,entry] of entries.entries())
      assert.deepEqual(await observeDelivery({...shared,...entry}),observations[i])
    assert.equal(f.activeCalls,size)
    assert.equal(f.policies.length,size)
    for(const path of paths)assert.equal(f.reads.filter(file=>file===path).length,size)
  }
})

test('a subset rechecks every sealed board once, even if a different board loses eligibility',async()=>{
  const {group,active,other}=fixture({size:3})
  group.entries.pop()
  const all=active.readings.map(row=>row.key)
  assert.equal((await observeDeliveries(group)).length,2)
  assert.deepEqual(f.policies,[all])
  assert.ok(!f.resolved.includes(other.row.url))
  f.eligibility.requireCandidates=async rows=>{
    if(rows.includes(other.row))throw Error(registryRoot)
  }
  group.entries.pop()
  await batchRefused()
  assert.equal(f.activeCalls,2)
  assert.deepEqual(f.policies,[all,all])
  assert.equal(f.reads.length,3)
})

test('publication permission and proof stay independent per board in the same edition',async()=>{
  const {group}=fixture({size:4})
  const [served,local,veto,review]=group.entries
  Object.assign(served.proof.profile,{logo:'/map-assets/'+'1'.repeat(24)+'-logo.webp',inset:true,accent:'#ffe044'})
  delete local.proof
  veto.decision='rejected'
  delete review.decision
  const results=await observeDeliveries(group)
  assert.deepEqual(results.map(o=>o.owner.decision),['approved','approved','rejected','review'])
  assert.deepEqual(results.map(o=>o.map.receipt.scope),['published','local','local','local'])
  assert.deepEqual(results.map(o=>destinationReceipts(o).map.status),['confirmed','projected','blocked','blocked'])
  assert.equal(results[1].map.version,null)
  assert.ok(results.every(o=>o.map.receipt.version===served.proof.version&&o.mcp.receipt===null))
})

test('invalid sizes, repeated boards, incomplete entries and malformed proofs fail before delivery access',async()=>{
  const group=fixture({size:161}).group,[first]=group.entries
  for(const entries of [null,{},[],group.entries,[first,{...first,decision:'rejected'}],[first,null],
    [first,,first],[{}],[{board:''}],[{board:1}],[{...first,proof:{...first.proof,extra:true}}]])
    await batchRefused({...group,entries})
  assert.equal(f.activeCalls,0)
  assert.deepEqual(f.reads,[])
})

test('a discrepancy at the last board prevents the entire renewal',async()=>{
  for(const change of [
    ()=>{f.group.entries[1].board+='/other'},
    ()=>{f.other.source.n++},
    ()=>{f.other.counts.part={same:0,changed:1}},
    ()=>{f.other.counts.base={missing:0,same:1}},
    ()=>{f.other.company=null},
    ()=>{f.group.entries[1].proof.profile.path='/map/company/other'},
    ()=>{f.group.entries[1].proof.version='new-r'+'d'.repeat(24)},
    ()=>{f.group.entries[1].proof.version=f.other.company.version='new-r'+'d'.repeat(24)}
  ]){
    fixture()
    change()
    await batchRefused()
    assert.equal(f.activeCalls,1)
    assert.equal(f.pinChecked,undefined)
  }
  assert.deepEqual(f.resolved,f.group.entries.map(entry=>entry.board))
})

test('the common digest covers unrequested tasks even when the file size stays constant',async()=>{
  const {group,other,files,outbox,batch,row,tasks,signal}=fixture()
  group.entries.pop()
  const path=join(outbox,'text-tasks.json'),original=files.get(path)
  const changed=original.replace(other.tasks[0].revision,sha('stale regional task'))
  assert.notEqual(changed,original)
  assert.equal(Buffer.byteLength(changed),Buffer.byteLength(original))
  files.set(path,changed)
  await batchRefused()
  assert.deepEqual(f.probes,[])
  files.set(path,original)
  assert.deepEqual(await boardTasks(directory,registryRoot,batch,row,signal),tasks.toReversed())
  assert.equal((await observeDeliveries(group)).length,1)
})

test('a matching digest cannot stand in for all tasks of the last requested board',async()=>{
  for(const omitted of [[ref(3)],[ref(1),ref(3)]]){
    const {group,other}=fixture({omitted})
    group.entries.reverse()
    await batchRefused()
    assert.deepEqual(f.resolved,[other.row.url])
    assert.deepEqual(f.probes,['part','base'])
    assert.equal(f.reads.length,2)
  }
})

test('a late change of pointer, eligibility, request or nested proof discards all results',async()=>{
  const pointer=join(directory,'trial.json')
  for(const change of [
    ()=>{f.onResolve=board=>{
      if(board===f.other.row.url)f.files.set(pointer,JSON.stringify({...f.active.current,id:'e'.repeat(24)}))
    }},
    ()=>{f.eligibility.assertCurrent=()=>{throw Error(registryRoot)}},
    ()=>{f.eligibility.assertCurrent=()=>{f.group.entries[0].decision='rejected'}},
    ()=>{f.eligibility.assertCurrent=()=>{f.group.entries[1].proof.profile.index='/map-assets/'+'d'.repeat(24)+'-companies.json'}},
    ()=>{f.eligibility.assertCurrent=()=>{f.group.entries=f.group.entries.toReversed()}}
  ]){
    const {group}=fixture()
    const requested=group.entries.map(entry=>entry.board)
    change()
    await batchRefused()
    assert.deepEqual(f.resolved,requested)
    assert.equal(f.reads.at(-1),pointer)
  }
})

test('cancellation before, during and after board checks closes the batch without private diagnostics',async()=>{
  const abort=()=>f.controller.abort(Error(directory))
  fixture()
  abort()
  await batchRefused(f.group,true)
  assert.equal(f.activeCalls,0)
  fixture().eligibility.requireCandidates=async()=>abort()
  await batchRefused(f.group,true)
  assert.deepEqual(f.reads,[])
  fixture().onResolve=abort
  await batchRefused(f.group,true)
  assert.deepEqual(f.resolved,[f.row.url])
  assert.deepEqual(f.probes,['part','base'])
  assert.equal(f.reads.length,2)
  fixture().onRead=file=>{if(file===join(directory,'trial.json'))abort()}
  await batchRefused(f.group,true)
  assert.equal(f.resolved.length,2)
  assert.equal(f.pinChecked,undefined)
})
