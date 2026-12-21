import {after,beforeEach,test} from 'node:test'
import assert from 'node:assert/strict'
import {registerHooks} from 'node:module'
import {join} from 'node:path'
import {fileURLToPath,pathToFileURL} from 'node:url'
import {boardProposals} from '../intake/board-proposals.mjs'
import {boardEligibility} from '../intake/board-eligibility.mjs'
import {prepareRegistryBatch} from '../intake/registry-batch.mjs'
import {planRegistryDelivery} from '../intake/registry-delivery.mjs'
import {screenRegistryInbox} from '../intake/registry-screen.mjs'

// Only the external checkout is synthetic. Expose each function at its real
// module path so an accidental dependency on another reader fails offline.
const registryRoot=fileURLToPath(new URL('../.qa/screen%20fixture%20%23/',import.meta.url))
const modules=new Map([
  ['intake/address.mjs','readAddress'],
  ['catalog/registry-seed/identity.mjs','identityOf,identityOfRow'],
  ['catalog/registry-seed/vendor/career-ops/seeds/employers-validate.mjs','loadAggregatorDomains'],
  ['catalog/registry-seed/candidates.mjs','importCandidates'],
  ['catalog/registry-seed/vendor/career-ops/seeds/employers-inbox.mjs','inboxCareersUrl'],
  ['catalog/read-list.mjs','registryBoardKey']
].map(([path,names])=>[pathToFileURL(join(registryRoot,path)).href,
  'data:text/javascript,'+encodeURIComponent('export {'+names+'} from '+JSON.stringify(import.meta.url))]))
const hooks=registerHooks({resolve(name,context,next){
  if(modules.has(name))return {url:modules.get(name),shortCircuit:true}
  return next(name,context)
}})
after(()=>hooks.deregister())

const day='2024-02-29'
const ash=board=>'https://jobs.ashbyhq.com/'+board
const us='https://jobs.lever.co/OrchidSynthetic',eu='https://jobs.eu.lever.co/OrchidSynthetic'
const work=site=>'https://synthetic.wd3.myworkdayjobs.com/'+site
const workday=(tenant,instance,site)=>'https://'+tenant+'.'+instance+'.myworkdayjobs.com/'+site
const oracle=(host,site)=>'https://'+host+'/hcmUI/CandidateExperience/en/sites/'+site+'/jobs'
const many=n=>Array.from({length:n},(_,i)=>ash('Synthetic'+i))
const entry=(url,key,rank)=>({key,url,rank,origin:'inbox',name:''})
const expected=(received,accepted,review=0)=>({received,accepted,registered:0,retired:0,stopped:0,review})
const screen=(urls,extra={})=>screenRegistryInbox({urls,registryRoot,policy,day,...extra})

function coordinates(url){
  if(url===us||url===eu)return {ats:'lever',region:url===us?'us':'eu',board:'OrchidSynthetic'}
  if(url.startsWith(work('')))return {ats:'workday',region:'wd3',board:'synthetic',site:url.slice(work('').length)}
  if(url.startsWith(ash('')))return {ats:'ashby',board:url.slice(ash('').length)}
  if(url==='https://synthetic.jobs.personio.com')return {ats:'personio',region:'com',board:'synthetic'}
  const wd=/^https:\/\/([\w-]+)\.(wd\d+)\.myworkdayjobs\.com\/([\w-]+)$/.exec(url)
  if(wd)return {ats:'workday',board:wd.slice(1).join('/'),site:wd[3]}
  const oc=/^https:\/\/([\w.-]+)\/hcmUI\/CandidateExperience\/en\/sites\/([\w-]+)\/jobs$/.exec(url)
  if(oc)return {ats:'oraclecloud',board:oc.slice(1).join('/'),site:oc[2]}
}

function canonicalUrl({ats,board,region,site}){
  if(ats==='oraclecloud')return oracle(...board.split('/'))
  if(ats==='workday')return board.includes('/')?workday(...board.split('/')):work(site)
  if(ats==='lever')return region==='us'?us:eu
  return ash(board)
}

let policy,audits,checks,imports,adjust,resolveUrl,resolveKey
export const loadAggregatorDomains=()=>new Set()
export const identityOf=({ats,region,board,site})=>
  JSON.stringify([ats,region??(ats==='lever'?'us':null),board.toLowerCase(),site])
export const identityOfRow=identityOf
export function readAddress(url){
  const coords=coordinates(url)
  return coords?{url,coords,ok:true,identity:identityOf(coords)}:{ok:false,reason:'unknown'}
}
export function importCandidates(csv){
  const lines=csv.split('\n')
  assert.equal(lines.shift(),'url')
  assert.equal(lines.pop(),'')
  const urls=lines.map(line=>JSON.parse(line))
  imports.push(urls)
  const candidates=urls.map(url=>({...coordinates(url),name:'Ignore this inferred name'})).reverse()
  return adjust({candidates,rejected:[]},urls)
}
export function inboxCareersUrl(candidate){return resolveUrl(candidate)}
export function registryBoardKey(row){
  assert.equal(row.careers_url,inboxCareersUrl(row))
  return resolveKey(row)
}

beforeEach(async()=>{
  audits=[]
  checks=[]
  imports=[]
  adjust=batch=>batch
  resolveUrl=canonicalUrl
  resolveKey=({ats,region,board})=>['board',ats,region??'',board.toLowerCase()].join('\n')
  const systems=['ashby','lever','workday','oraclecloud']
  const rows=['Known','Old'].map(board=>({ats:'ashby',board,careers_url:ash(board),retired:board==='Old'}))
  const stopList=[{kind:'employer_board',ats:'ashby',board:'Hold'}]
  const classify=await boardEligibility({registryRoot,rows,stopList,checkedSystems:systems})
  policy={
    snapshot:{systems,commit:'a'.repeat(40)},
    assertCurrent(){checks.push(imports.length)},
    async audit(urls,signal){
      audits.push([...urls])
      const result=await boardProposals({registryRoot,urls,signal})
      for(const row of result.boards)row.status=classify(row)
      return result
    }
  }
})

test('one complete audit keeps holds, missing decisions, exact regions and original ranks apart',async t=>{
  const fetch=t.mock.method(globalThis,'fetch',()=>{throw Error('Unexpected request')})
  const urls=Object.freeze([work('External'),ash('Old'),us,ash('Known'),'https://unknown.example/careers',
    ash('Hold'),ash('AgencyRecruiting'),eu,'https://synthetic.jobs.personio.com',ash('Upper'),ash('upper')])
  const wanted=[
    entry(work('External'),'board\nworkday\nwd3\nsynthetic',0),
    entry(us,'board\nlever\nus\norchidsynthetic',2),
    entry(ash('AgencyRecruiting'),'board\nashby\n\nagencyrecruiting',6),
    entry(eu,'board\nlever\neu\norchidsynthetic',7)
  ]
  const result=await screen(urls)
  assert.deepEqual(result,{entries:wanted,
    summary:{received:11,accepted:4,registered:1,retired:1,stopped:1,review:4}})
  assert.deepEqual(audits,[urls])
  assert.equal(checks[0],0)
  assert.equal(checks.at(-1),imports.length)
  assert.equal(fetch.mock.callCount(),0)

  const {entries}=result
  const plan=planRegistryDelivery({entries:entries.map(({key,origin,rank})=>({key,origin,rank}))})
  assert.deepEqual(plan.selected,entries.map(row=>row.key))
  const batch=await prepareRegistryBatch({registryRoot,day,entries:entries.map(({rank,...row})=>row)})
  assert.equal(batch.count,4)
  assert.equal(batch.public,'')
  assert.ok(batch.inbox.trimEnd().split('\n').every(line=>line.split('\t')[1]===''))
})

test('only the registry assigns default regions and the spelling of an opaque account',async()=>{
  adjust=batch=>{
    for(const row of batch.candidates)if(row.region==='us')delete row.region
    return batch
  }
  resolveUrl=({region})=>region==='eu'?eu:us
  resolveKey=({region})=>['board','lever',region??'us','AccountExact'].join('\n')
  const entries=[entry(eu,'board\nlever\neu\nAccountExact',0),entry(us,'board\nlever\nus\nAccountExact',1)]
  const batch=await prepareRegistryBatch({registryRoot,day,entries:entries.map(({rank,...row})=>row)})
  assert.equal(batch.count,2)
  assert.deepEqual(await screen([eu,us]),{entries,summary:expected(2,2)})
})

test('opaque aliases and distinct sites sharing one key lose both ends across 30-row groups',async()=>{
  const valid=many(61)
  const rows=[ash('Alias'),work('North'),...valid,work('South'),ash('ALIAS')]
  for(const urls of [rows,rows.toReversed()]){
    const {entries,summary}=await screen(urls)
    assert.deepEqual(summary,expected(65,61,4))
    assert.deepEqual(entries.map(row=>row.url),urls.slice(2,-2))
    assert.deepEqual(entries.map(row=>row.rank),valid.map((_,i)=>i+2))
  }
  assert.deepEqual(audits,[rows,rows.toReversed()])
  assert.ok(imports.some(group=>group.length===30))
  assert.ok(imports.every(group=>group.length<=30))
})

test('one rejected alias still vetoes its rival and no withheld URL is retried alone',async()=>{
  const first=ash('Alias'),last=ash('ALIAS'),valid=many(32)
  const held=[ash('Known'),ash('Old'),ash('Hold'),'https://synthetic.jobs.personio.com']
  adjust=(batch,group)=>group.includes(last)?{candidates:[],rejected:[{reason:'private'}]}:batch
  const urls=[first,...valid,...held,last]
  const {entries,summary}=await screen(urls)
  assert.deepEqual(summary,{received:38,accepted:32,registered:1,retired:1,stopped:1,review:3})
  assert.deepEqual(entries.map(row=>row.url),valid)
  assert.deepEqual(audits,[urls])
  for(const url of [first,last,...held])assert.equal(imports.filter(group=>group.includes(url)).length,1)
})

test('a late joint rejection with a private diagnostic affects only its own row',async()=>{
  const urls=many(66)
  adjust=(batch,group)=>{
    if(group.length>1&&group.includes(urls[41])){
      batch.candidates=batch.candidates.filter(c=>c.board!=='Synthetic41')
      batch.rejected.push({reason:'private diagnostic'})
    }
    return batch
  }
  const {entries,summary}=await screen(urls)
  assert.deepEqual(summary,expected(66,65,1))
  assert.deepEqual(entries,urls.flatMap((url,i)=>i===41?[]:[entry(url,'board\nashby\n\nsynthetic'+i,i)]))
})

test('a joint import cannot substitute a key or URL, even into another group',async()=>{
  const urls=many(63)
  for(const mode of ['key','url','case','region','unrelated','duplicate']){
    adjust=(batch,group)=>{
      if(group.length>1&&group.includes(urls[60])){
        const row=batch.candidates.find(c=>c.board==='Synthetic60')
        if(mode==='key')row.key='board\nashby\n\nsynthetic0'
        if(mode==='url')row.page=urls[0]
        if(mode==='case')row.page=urls[60].toLowerCase()
        if(mode==='region')row.key='board\nashby\neu\nsynthetic60'
        if(mode==='unrelated')row.key='board\nashby\n\nother'
        if(mode==='duplicate')row.board='Synthetic61'
      }
      return batch
    }
    resolveUrl=({page,board})=>page??ash(board)
    resolveKey=({key,board})=>key??'board\nashby\n\n'+board.toLowerCase()
    const blocked=new Set([60])
    if(mode==='key'||mode==='url')blocked.add(0)
    if(mode==='duplicate')blocked.add(61)
    const {entries,summary}=await screen(urls)
    assert.deepEqual(summary,expected(63,63-blocked.size,blocked.size))
    assert.deepEqual(entries.map(row=>row.url),urls.filter((_,i)=>!blocked.has(i)))
  }
})

test('a rejected or ambiguous identity stays in review while independent accounts survive',async()=>{
  const urls=many(11)
  const audit=policy.audit
  policy.audit=async(...args)=>{
    const result=await audit(...args)
    adjust=(batch,group)=>{
      if(group.length===1&&group[0]===urls[0])return {candidates:[],rejected:[{reason:'private rejection'}]}
      for(const row of batch.candidates)if(row.board==='Synthetic6')row.region='us'
      return batch
    }
    return result
  }
  resolveUrl=({board})=>board==='Synthetic1'?null:board==='Synthetic2'?urls[3]:ash(board)
  resolveKey=({board})=>{
    if(board==='Synthetic4')return null
    if(board==='Synthetic5')return 'portal\nashby\n\nsynthetic5'
    if(board==='Synthetic6')return 'board\nashby\neu\nsynthetic6'
    if(board==='Synthetic7')return 'board\nashby\n\nprivate/name'
    if(board==='Synthetic8')return 'board\nother\n\nsynthetic8'
    return 'board\nashby\n\n'+board.toLowerCase()
  }
  assert.deepEqual(await screen(urls),{
    entries:[entry(urls[9],'board\nashby\n\nsynthetic9',9),entry(urls[10],'board\nashby\n\nsynthetic10',10)],
    summary:expected(11,2,9)
  })
})

test('a full inbox is neither truncated at delivery size nor resorted by identity',async()=>{
  const urls=Object.freeze(many(5000).reverse())
  const {entries,summary}=await screen(urls)
  assert.deepEqual(summary,expected(5000,5000))
  assert.deepEqual(audits,[urls])
  assert.deepEqual(entries,urls.map((url,i)=>entry(url,'board\nashby\n\nsynthetic'+(4999-i),i)))
  assert.deepEqual(imports.filter(group=>group.length>1).map(group=>group.length),[...Array(166).fill(30),20])
})

test('empty and entirely withheld inboxes still verify the policy and need no key adapter',async()=>{
  const registryRoot='unused'
  assert.deepEqual(await screen([],{registryRoot}),{entries:[],summary:expected(0,0)})
  const urls=[ash('Known'),ash('Old'),ash('Hold'),ash('A'),ash('a'),'https://unknown.example/careers']
  assert.deepEqual(await screen(urls,{registryRoot}),{entries:[],
    summary:{received:6,accepted:0,registered:1,retired:1,stopped:1,review:3}})
  assert.deepEqual(audits,[[],urls])
  assert.equal(checks.length,4)
  assert.ok(imports.every(group=>group.length===1))
})

test('a caller cannot replace the original input during the policy audit',async()=>{
  const urls=[us,ash('Hold'),eu]
  const pending=screen(urls)
  urls.splice(0,3,work('Other'))
  assert.deepEqual(await pending,{entries:[
    entry(us,'board\nlever\nus\norchidsynthetic',0),entry(eu,'board\nlever\neu\norchidsynthetic',2)
  ],summary:{...expected(3,2),stopped:1}})
  assert.deepEqual(audits,[[us,ash('Hold'),eu]])
})

function denied(promise,name='Error'){
  return assert.rejects(promise,error=>{
    assert.equal(error.name,name)
    assert.match(error.message,/^(Invalid registry screen input|Unable to screen registry inbox|Registry screening cancelled)$/)
    assert.equal(error.stack,error.toString())
    assert.equal(error.cause,undefined)
    assert.deepEqual(Object.keys(error),[])
    return true
  })
}

test('invalid input, including a late duplicate, fails before any policy or registry call',async()=>{
  const bad=promise=>denied(promise,'TypeError')
  for(const urls of [undefined,null,us,new Set([us]),[null],[{}],[us,1],new Array(1),
    [us,...many(4998),us],many(5001),[us,eu,us]]){
    await bad(screen(urls))
  }
  for(const day of ['2025-02-29','2024-02-30','2024-02-29\n','2024-02-29T00:00:00Z','2025-13-01',null])
    await bad(screen([us],{day}))
  for(const extra of [{registryRoot:' '},{registryRoot:null},{signal:{}},{names:['private']},
    {policy:{}},{policy:{...policy,snapshot:{}}},{policy:{...policy,assertCurrent:undefined}}])
    await bad(screen([us],extra))
  await bad(screenRegistryInbox())
  let touched=0
  const get=()=>{touched++;throw Error('private accessor')}
  await bad(screen(Object.defineProperty([us],0,{get})))
  await bad(screen(new Proxy([us],{get})))
  await bad(screenRegistryInbox(Object.defineProperty({registryRoot,policy,day,urls:[us]},'signal',{get})))
  assert.equal(touched,0)
  assert.deepEqual([checks,audits,imports],[[],[],[]])
})

test('the first and last policy checks reject stale pins and replaced policies without partial results',async()=>{
  const urls=many(64),base=policy
  const fail=()=>{throw Error('private pin '+registryRoot+urls[0])}
  await denied(screen(urls,{policy:{...base,assertCurrent:fail}}))
  assert.deepEqual(audits,[])
  const key=resolveKey
  for(const change of [
    p=>p.snapshot.commit='b'.repeat(40),
    p=>p.snapshot.systems.pop(),
    p=>p.audit=fail,
    p=>p.assertCurrent=()=>{}
  ]){
    const changed={...base,snapshot:structuredClone(base.snapshot)}
    resolveKey=row=>{
      if(row.board==='Synthetic63')change(changed)
      return key(row)
    }
    await denied(screen(urls,{policy:changed}))
  }
  resolveKey=key
  for(const urls of [[],[ash('Old')],many(64)]){
    let times=0
    const stale={...base,assertCurrent(){if(++times>1)fail()}}
    await denied(screen(urls,{policy:stale}))
    assert.equal(times,2)
  }
})

test('contradictory policy results and audit exceptions cannot trigger a fallback import',async()=>{
  const first={url:us,identity:'first',status:'candidate'}
  const second={url:eu,identity:'second',status:'retired'}
  const result={boards:[first,second],duplicates:0,review:0}
  const incomplete=[first,second]
  incomplete[Symbol.iterator]=function*(){yield first}
  for(const report of [null,{},[],{...result,review:1},{...result,review:-1},{...result,duplicates:1},
    {...result,boards:incomplete},{...result,boards:new Array(2)},
    {...result,boards:[first,first]},{...result,boards:[first,{...second,url:ash('Other')}]},
    {...result,boards:[first,{...second,status:'accepted'}]},{...result,boards:[first,{...second,identity:''}]},
    {...result,boards:[first,{...second,identity:first.identity}]}]){
    await denied(screen([us,eu],{policy:{...policy,audit:async()=>report}}))
  }
  await denied(screen([us,eu],{policy:{...policy,async audit(){throw Error('private audit '+eu)}}}))
  assert.deepEqual(imports,[])
})

test('technical adapter failures in a later group discard the whole result and conceal the checkout',async()=>{
  const urls=many(74)
  const root=join(registryRoot,'private')
  await denied(screen(urls,{registryRoot:root}))
  const fail=()=>{throw Error('private adapter '+root+urls[1])}
  const page=resolveUrl,key=resolveKey
  for(const broken of [fail,()=>null,()=>({}),()=>({candidates:[],rejected:[]}),
    ()=>({candidates:[],rejected:new Array(30)}),
    batch=>({...batch,rejected:null}),batch=>{batch.candidates[0]=null;return batch}]){
    let last
    adjust=(batch,group)=>{
      if(group.length>1){
        last=group[0]
        if(last===urls[30])return broken(batch)
      }
      return batch
    }
    await denied(screen(urls))
    assert.equal(last,urls[30])
  }
  adjust=batch=>batch
  for(const broken of [fail,()=>Promise.reject(Error('private asynchronous diagnostic')),()=>({})]){
    resolveUrl=row=>row.board==='Synthetic45'?broken():page(row)
    await denied(screen(urls))
    resolveUrl=page
    resolveKey=row=>row.board==='Synthetic45'?broken():key(row)
    await denied(screen(urls))
    resolveKey=key
  }
})

test('cancellation before, during and after the audit and at import boundaries never reveals a reason',async()=>{
  const reason=Error('private abort '+registryRoot+us),urls=many(63)
  const aborted=promise=>denied(promise,'AbortError')
  await aborted(screen(urls,{signal:AbortSignal.abort(reason)}))
  assert.deepEqual([checks,audits,imports],[[],[],[]])
  const during=new AbortController()
  const cancel={...policy,async audit(input,signal){
    assert.equal(signal.aborted,false)
    const result=await policy.audit(input,signal)
    during.abort(reason)
    assert.equal(signal.aborted,true)
    return result
  }}
  await aborted(screen(urls,{signal:during.signal,policy:cancel}))
  assert.equal(imports.length,urls.length)
  const key=resolveKey
  for(const stop of [1,30,63,93,126]){
    const controller=new AbortController()
    let count=0
    resolveKey=row=>{
      if(++count===stop){
        if(stop===30||stop===93)setImmediate(()=>controller.abort(reason))
        else controller.abort(reason)
      }
      return key(row)
    }
    await aborted(screen(urls,{signal:controller.signal}))
    assert.equal(count,stop)
  }
  const last=new AbortController()
  let calls=0
  await aborted(screen([],{signal:last.signal,policy:{...policy,assertCurrent(){if(++calls===2)last.abort(reason)}}}))
})

test('a replaced signal property cannot leak an adapter exception from the error handler',async()=>{
  const controller=new AbortController()
  const secret=()=>{throw Error('private diagnostics '+registryRoot)}
  resolveKey=()=>{
    Object.defineProperty(controller.signal,'aborted',{get:secret})
    secret()
  }
  await denied(screen([us],{signal:controller.signal}))
  const broken={...policy,audit(urls,signal){
    Object.defineProperty(signal,'aborted',{get:secret})
    secret()
  }}
  await denied(screen([us],{signal:new AbortController().signal,policy:broken}))
})

const campus=site=>oracle('lilac-labs.fa.ocs.oraclecloud.com',site)
const orchid=instance=>workday('orchid-labs',instance,'Open_Roles')
const registryPairs=[
  [orchid('wd72'),'board\nworkday\n\norchid-labs/wd72/open_roles'],
  [campus('Campus_A'),'board\noraclecloud\n\nlilac-labs.fa.ocs.oraclecloud.com/campus_a'],
  [orchid('wd5'),'board\nworkday\n\norchid-labs/wd5/open_roles'],
  [campus('Campus-B'),'board\noraclecloud\n\nlilac-labs.fa.ocs.oraclecloud.com/campus-b']
]
const deliveryPairs=[
  [workday('lab-a','wd5','Site-US'),'board\nworkday\n\nLab_A/wd5/Site-US'],
  [oracle('unit-7.fa.ocs.oraclecloud.com','Site_US'),'board\noraclecloud\n\nunit-7.fa.ocs.oraclecloud.com/Site_US'],
  [workday('lab-a','wd12','Site-US'),'board\nworkday\n\nLab_A/wd12/Site-US'],
  [oracle('unit-7.fa.ocs.oraclecloud.com','site_US'),'board\noraclecloud\n\nunit-7.fa.ocs.oraclecloud.com/site_US'],
  [workday('lab-a','wd5','Site-UK'),'board\nworkday\n\nLab_A/wd5/Site-UK'],
  [oracle('unit-8.fa.eu.ocs.oraclecloud2.com','Site_US'),'board\noraclecloud\n\nunit-8.fa.eu.ocs.oraclecloud2.com/Site_US']
]
const selectionRows=entries=>entries.map(({key,origin,rank})=>({key,origin,rank}))

test('screening preserves composite keys, exact URLs and inbox gaps through selection in both orders',async()=>{
  const registryKey=resolveKey
  for(const pairs of [registryPairs,deliveryPairs]){
    // The registry can spell a key differently from the reconstructed address.
    resolveKey=pairs===registryPairs?registryKey:({ats,board})=>
      ['board',ats,'',board.replace(/^lab-a\//,'Lab_A/')].join('\n')
    for(const ordered of [pairs,pairs.toReversed()]){
      const urls=ordered.map(([url])=>url)
      urls.splice(1,0,ash('Hold'),'https://unknown.example/careers')
      const wanted=ordered.map(([url,key])=>entry(url,key,urls.indexOf(url)))
      const {entries,summary}=await screen(urls)
      assert.deepEqual(summary,{...expected(urls.length,pairs.length,1),stopped:1})
      assert.deepEqual(entries,wanted)
      const byKey=new Map(entries.map(row=>[row.key,row]))
      for(const maxPerProvider of [1,2,3]){
        const plan=planRegistryDelivery({entries:selectionRows(entries).reverse(),maxPerProvider})
        const cut=2*maxPerProvider
        assert.deepEqual(plan.selected.map(key=>byKey.get(key)),wanted.slice(0,cut))
        assert.deepEqual(plan.deferred.map(key=>byKey.get(key)),wanted.slice(cut))
      }
    }
  }
})

test('the full delivery matrix of composite accounts survives grouped screening',async()=>{
  const wd=[],oc=[]
  for(let width=1;width<=3;width++)for(let n=0;n<10**width;n++){
    const instance='wd'+String(n).padStart(width,'0')
    wd.push([workday('ten-ant-1',instance,'My_Site-2'),'board\nworkday\n\nTen-ant_1/'+instance+'/My_Site-2'])
  }
  for(const zone of ['','ocs.','zone-1.','zone-1.ocs.'])for(let n=0;n<=99;n++){
    const host='name.fa.'+zone+'oraclecloud'+(n||'')+'.com'
    oc.push([oracle(host,'My_Site-2'),'board\noraclecloud\n\n'+host+'/My_Site-2'])
  }
  resolveKey=({ats,board})=>['board',ats,'',board.replace(/^ten-ant-1\//,'Ten-ant_1/')].join('\n')
  const pairs=wd.flatMap((row,i)=>oc[i]?[oc[i],row]:[row])
  const {entries,summary}=await screen(pairs.map(([url])=>url))
  assert.deepEqual(summary,expected(1510,1510))
  assert.deepEqual(entries,pairs.map(([url,key],i)=>entry(url,key,i)))
  assert.deepEqual(imports.filter(group=>group.length>1).map(group=>group.length),[...Array(50).fill(30),10])
  const order=pairs.map(([,key])=>key)
  assert.deepEqual(planRegistryDelivery({entries:selectionRows(entries).reverse()}),{
    selected:order.slice(0,80),deferred:order.slice(80)
  })
})

test('composite collisions and swapped keys veto both claims across groups and spare unrelated sites',async()=>{
  const [[wd72],[siteA],[wd5],[siteB]]=registryPairs
  const filler=many(61),rows=[wd72,siteA,...filler,wd5,siteB]
  const keys=new Map([...registryPairs,...filler.map((url,i)=>[url,'board\nashby\n\nsynthetic'+i])])
  const keyOf=resolveKey
  resolveUrl=row=>row.page??canonicalUrl(row)
  resolveKey=row=>row.key??keyOf(row)
  for(const joint of [false,true])for(const urls of [rows,rows.toReversed()]){
    for(const [source,target,mode] of [[wd5,wd72,'key'],[siteB,siteA,'url'],[wd72,wd5,'both'],[siteA,siteB,'swap']]){
      adjust=(batch,group)=>{
        if((group.length>1)===joint)for(const row of batch.candidates){
          const url=canonicalUrl(row)
          if(mode==='swap'&&url===target)row.key=keys.get(source)
          if(url!==source)continue
          if(mode==='url'||mode==='both')row.page=target
          if(mode!=='url')row.key=keys.get(target)
        }
        return batch
      }
      const wanted=urls.flatMap((url,i)=>url===source||url===target?[]:[entry(url,keys.get(url),i)])
      const {entries,summary}=await screen(urls)
      assert.deepEqual(summary,expected(65,63,2))
      assert.deepEqual(entries,wanted)
      // The surviving pair brackets the 61 filler rows. Its second site
      // follows the second filler in round two, even at a one-board cap.
      const order=[wanted[0],wanted[1],wanted[2],wanted.at(-1),...wanted.slice(3,-1)].map(row=>row.key)
      assert.deepEqual(planRegistryDelivery({entries:selectionRows(entries),maxPerProvider:1}),{
        selected:order.slice(0,2),deferred:order.slice(2)
      })
    }
  }
})

test('identity controls keep malformed or excluded keys in review even under a permissive policy',async()=>{
  const good=[
    {ats:'lever',key:'board\nlever\nus\nDefault'},
    {ats:'lever',region:'eu',key:'board\nlever\neu\nExact'},
    {ats:'workday',region:'',key:'board\nworkday\n\nLab_A/wd5/Site-US'},
    {ats:'oraclecloud',key:'board\noraclecloud\n\nunit.fa.zone.ocs.oraclecloud99.com/Site_US'}
  ]
  const mismatches=[
    {ats:'lever',region:'',key:'board\nlever\nus\nExplicitEmpty'},
    {ats:'lever',region:'eu',key:'board\nlever\nus\nWrongRegion'},
    {ats:'workday',region:'wd5',key:'board\nworkday\n\nLab_A/wd5/WrongRegion'},
    {ats:'oraclecloud',key:'board\nworkday\n\nLab_A/wd5/WrongProvider'},
    {ats:'unknown',key:'board\nunknown\n\nUnlisted'}
  ]
  const malformed=[
    'board\nicims\n\nOne','board\nrippling\n\nTwo','board\nashby\n\nA%2FB',
    'board\nashby\n..\nOther','board\nashby\n\n.','board\nashby\n\nA/B',
    'board\nashby\nus/eu\nA','board\nworkday\nus\na/wd1/b','board\nworkday\n\na/wd1234/b',
    'board\nworkday\n\na/wd5/../x','board\nworkday\n\na%2fwd5%2fb','board\nworkday\n\nhost.example',
    'board\noraclecloud\n\nunit.fa.ocs.oraclecloud.com','board\noraclecloud\n\nunit.fa.oraclecloud0.com/A',
    'board\noraclecloud\n\nunit.fa.oraclecloud.com/A/B','board\noraclecloud\n\nuser@unit.fa.oraclecloud.com/A',
    'board\nashby\n\nA\u0000','board\nashby\n\nB\ud800','board\nashby\n\nC'.padEnd(1025,'x')
  ].map(key=>({key,ats:key.split('\n')[1]}))
  const rows=[good[0],...malformed,...mismatches,...good.slice(1)]
  const urls=many(rows.length),records=new Map(urls.map((url,i)=>[url,{...rows[i],url}]))
  // Let every identity reach the adapter, including providers excluded by delivery.
  policy.snapshot.systems.push('icims','rippling')
  policy.audit=input=>({boards:input.map((url,i)=>({url,identity:'id'+i,status:'candidate'})),duplicates:0,review:0})
  adjust=(_,group)=>({candidates:group.toReversed().map(url=>records.get(url)),rejected:[]})
  resolveUrl=row=>row.url
  resolveKey=row=>row.key
  for(const {key} of malformed)assert.throws(()=>planRegistryDelivery({entries:[{key,origin:'inbox',rank:0}]}),
    {name:'TypeError',message:'Invalid registry delivery input'})
  for(const input of [urls,urls.toReversed()]){
    const wanted=input.flatMap((url,i)=>{
      const {key}=records.get(url)
      return good.some(row=>row.key===key)?[entry(url,key,i)]:[]
    })
    const {entries,summary}=await screen(input)
    assert.deepEqual(summary,expected(rows.length,good.length,rows.length-good.length))
    assert.deepEqual(entries,wanted)
    assert.deepEqual(planRegistryDelivery({entries:selectionRows(entries)}).selected.sort(),
      good.map(row=>row.key).sort())
  }
})

test('duplicate composite URLs and technical failures never yield a partial screening result',async()=>{
  const urls=[orchid('wd5'),...many(32),campus('Campus_A')]
  await denied(screen([...urls,urls[0]]),'TypeError')
  assert.deepEqual([checks,audits,imports],[[],[],[]])
  const keyOf=resolveKey
  adjust=(batch,group)=>{
    if(group.length>1)for(const row of batch.candidates)row.joint=true
    return batch
  }
  for(const fail of [()=>({}),()=>Promise.reject(Error('private '+urls.at(-1)))]){
    let hit=false
    resolveKey=row=>{
      if(row.joint&&row.ats==='oraclecloud'){
        hit=true
        return fail()
      }
      return keyOf(row)
    }
    await denied(screen(urls))
    assert.equal(hit,true)
  }
})
