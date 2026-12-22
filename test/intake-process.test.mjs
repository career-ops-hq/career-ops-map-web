// All employer responses are synthetic. Exercises the real SQLite lease,
// provider boundary, process handoff and progress API with no external I/O.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createCanvas} from '@napi-rs/canvas'
import {companyProcess} from '../intake/process.mjs'
import {openInbox} from '../intake/store.mjs'
import {resolveLead,resolvePlatform} from '../intake/resolve.mjs'
import {readReview} from '../intake/review.mjs'
import {asSource} from '../intake/snapshot.mjs'

const website='https://example.com/'
const board='https://jobs.ashbyhq.com/Example'
const digest='f'.repeat(64)
const profile={name:'Example',domain:'example.com',id:'signed',image:'verified image'}
const cards=[{id:'jc_'+'a'.repeat(24),title:'Researcher'},{id:'jc_'+'b'.repeat(24),title:'Designer'}]
const reading={key:'employer:Example',url:board,profile,cards}
const source=asSource(reading)
const core={
  aggregatorDomains:new Set(['portal.example']),
  recognize:url=>url===board?board:null,
  candidate:url=>url===board?{ats:'ashby',board:'Example'}:null
}
const map={digest,version:'v1',hasName:()=>false,identify:s=>({domain:s.brandKey||s.domain}),
  verify:async()=>({matches:2,countries:1,country:'GB',version:'v2'})}
const directory={digest,lookup:()=>null}
const defaults={core,directory,map,network:true,discover:async()=>({board})}

function sandbox(t){
  const dir=mkdtempSync(join(tmpdir(),'map-inbox-'))
  let time=Date.parse('2026-01-31T23:59:52Z')
  const connect=()=>openInbox(dir,{now:()=>time})
  const store=connect(),workers=[]
  t.after(async()=>{
    for(const worker of workers)await worker.close()
    store.close()
    rmSync(dir,{recursive:true,force:true})
  })
  const worker=opts=>{
    const current=companyProcess({...defaults,store,...opts})
    workers.push(current)
    return current
  }
  return {dir,store,worker,connect,tick:ms=>time+=ms}
}

function trialFor(result=reading){
  return {
    read:async(url,candidate,{accept,onProfile})=>{
      if(!accept(result.profile))return null
      onProfile(result.profile.name)
      return result
    },
    stage:async()=>'next-edition',activate:async()=>{}
  }
}
function provider(){
  const calls=[]
  const canvas=createCanvas(90,90)
  const g=canvas.getContext('2d')
  g.fillStyle='navy'
  g.fillRect(0,0,90,90)
  const png=canvas.toBuffer('image/png')
  return {calls,allowPaid:true,limit:1,token:'fixture-only',request:async(url,options)=>{
    calls.push({url:String(url),...options})
    if(calls.length===1)return Response.json({data:{url:'https://img.logo.dev/assets/id'}})
    return new Response(png,{headers:{'content-type':'image/png'}})
  }}
}

test('issuer survives a restart and no result is ready before the successor proves search',async t=>{
  const {store,worker,connect}=sandbox(t)
  const brand=provider()
  const trial=trialFor()
  const stages=[]
  const step=store.step.bind(store)
  store.step=(job,state,details)=>{stages.push(state);step(job,state,details)}
  const first=worker({trial,brand,artwork:async()=>null})
  first.start()
  const receipt=first.submit(website)
  assert.equal(first.submit(website).ticket,receipt.ticket)
  await first.idle()
  const progress=store.status(receipt.ticket)
  assert.deepEqual(stages,['checking','checking','branding','mapping','indexing'])
  assert.equal(progress.state,'indexing')
  assert.equal(progress.matches,undefined)
  assert.deepEqual(progress.titles,['Researcher','Designer'])
  assert.equal(brand.calls.length,2)
  assert.equal(brand.calls[0].url,'https://api.logo.dev/v2/brands/logo?domain=example.com')
  assert.equal(brand.calls[0].headers.authorization,'Bearer fixture-only')
  assert.equal(brand.calls[1].headers,undefined)
  assert.equal(brand.calls[1].credentials,'omit')
  assert.equal(store.brand(source.brandKey).origin,'logo.dev')
  assert.equal(store.brand('example.com'),null)
  await first.close()
  const restored=connect()
  const next=worker({store:restored,brand,added:[source],map:{...map,version:'v2'}})
  next.start()
  await next.idle()
  const ready=restored.status(receipt.ticket)
  assert.equal(ready.state,'ready')
  assert.equal(ready.added,true)
  assert.equal(ready.matches,2)
  assert.equal(ready.version,'v2')
  assert.equal(ready.icon,progress.icon)
  assert.ok(restored.image(ready.icon).length)
  assert.equal(ready.titles,undefined)
  for(const field of ['url','org','next','ref','seal','lease','data','source','attempts','created','careers'])
    assert.equal(Object.hasOwn(ready,field),false)
  assert.equal(next.submit(website).ticket,ready.ticket)
  await next.idle()
  assert.equal(brand.calls.length,2)
  await next.close()
  restored.close()
})

test('verified board art takes precedence and an existing receipt sees a repaired image',async t=>{
  const {store,worker}=sandbox(t)
  const brand=provider()
  const owned={source:'board',bytes:Buffer.from('local tile')}
  const first=worker({brand,trial:trialFor(),artwork:async()=>owned})
  const {ticket}=first.submit(board)
  await first.idle()
  assert.equal(brand.calls.length,0)
  assert.equal(store.brand(source.brandKey).origin,'board')
  assert.deepEqual(store.image(store.status(ticket).icon),owned.bytes)
  assert.equal(store.reserve('another.example',1),true)
})

test('direct board submissions require the claimed website to link back for a domain logo',async t=>{
  const {store,worker}=sandbox(t)
  const brand=provider(),pages=[]
  const first=worker({brand,trial:trialFor(),artwork:async()=>null,
    discover:async url=>{pages.push(url);return {board:'https://jobs.ashbyhq.com/SomeoneElse'}}})
  const {ticket}=first.submit(board)
  await first.idle()
  assert.deepEqual(pages,[website])
  assert.equal(brand.calls.length,0)
  assert.equal(store.status(ticket).state,'indexing')
  const next=worker({brand,added:[source],map:{...map,version:'v2'}})
  next.start()
  await next.idle()
  assert.equal(store.status(ticket).state,'ready')
  assert.equal(store.status(ticket).icon,undefined)
  const id=store.saveBrand(source.brandKey,{bytes:Buffer.from('recovered'),source:'board'})
  assert.equal(store.status(ticket).icon,id)
})

test('incomplete evidence, namesakes or empty results do not spend or stage anything',async t=>{
  for(const [changes,state] of [
    [{trial:undefined},'review'],
    [{map:{...map,hasName:()=>true}},'review'],
    [{trial:trialFor({...reading,profile:{...profile,domain:'other.example'}})},'review'],
    [{trial:trialFor({...reading,cards:[]})},'empty']
  ]){
    const {store,worker}=sandbox(t)
    const brand=provider()
    const first=worker({trial:trialFor(),brand,artwork:async()=>null,...changes})
    const {ticket}=first.submit(website)
    await first.idle()
    assert.equal(store.status(ticket).state,state)
    assert.equal(brand.calls.length,0)
    assert.equal(store.due(),null)
  }
})

test('fresh publisher only crawls unknown sites and only retries review on a new closed base',async t=>{
  const {store,worker}=sandbox(t)
  let calls=0
  const run=async(version,seal)=>{
    const next=worker({directory:{...directory,digest:seal},map:{...map,version},
      discover:async()=>{calls++;return {} }})
    next.start()
    next.submit(website)
    next.submit('https://portal.example/')
    await next.idle()
    await next.close()
  }
  await run('v1',digest)
  await run('v2',digest)
  assert.equal(calls,1)
  await run('v3','e'.repeat(64))
  assert.equal(calls,2)
  assert.equal(store.review().length,1)
})

test('published sources still require the same edition, identity and actual search matches',async t=>{
  for(const [changes,state] of [
    [{digest:'stale'},'publishing'],[{identify:()=>null},'review'],
    [{verify:async()=>null},'publishing'],[{},'ready']
  ]){
    const {store,worker}=sandbox(t)
    const known={...source,brandKey:null}
    const first=worker({map:{...map,...changes},directory:{digest,lookup:()=>known},
      discover:()=>assert.fail('known source must not trigger discovery')})
    const {ticket}=first.submit(board)
    await first.idle()
    assert.equal(store.status(ticket).state,state)
  }
})

test('bounded spend is durable across calendar months, restarts and competing workers',t=>{
  const {store,connect,tick}=sandbox(t)
  const other=connect()
  try{
    assert.equal(store.reserve('one.example',0),false)
    assert.equal(store.reserve('one.example',1),true)
    assert.equal(other.reserve('one.example',2),false)
    tick(86400000)
    assert.equal(other.reserve('two.example',1),false)
    assert.equal(other.reserve('two.example',2),true)
    assert.equal(store.reserve('three.example',2),false)
    store.saveBrand('four.example',{bytes:Buffer.from('existing'),source:'cache'})
    assert.equal(other.reserve('four.example',4),false)
  }finally{other.close()}
})

test('stale workers cannot overwrite a reclaimed ticket and transient errors remain recoverable',t=>{
  const {store,tick}=sandbox(t)
  const {ticket}=store.submit(website,'v1')
  const stale=store.take()
  assert.equal(store.take(),null)
  tick(60001)
  const again=store.take()
  assert.throws(()=>store.step(stale,'ready'),/Lost company lease/)
  store.failed(again)
  assert.equal(store.take(),null)
  tick(10001)
  store.failed(store.take())
  assert.equal(store.status(ticket).state,'paused')
  assert.equal(store.retry(ticket),1)
  assert.equal(store.retry(ticket),0)
  assert.equal(store.take().attempts,1)
})

test('operator can repair a missing tile without importing the jobs a second time',async t=>{
  const {store,worker}=sandbox(t)
  const brand=provider(),lookups=[],published=[]
  const trial={
    profile:async(s,candidate)=>{
      assert.equal(s.key,source.key)
      assert.equal(candidate.ats,'ashby')
      lookups.push(s.key)
      return profile
    },
    read:async()=>assert.fail('repair should not read job listings')
  }
  const opts={trial,brand,added:[source],artwork:async()=>null,onIcon:(...args)=>published.push(args)}
  const initial=worker(opts)
  const {ticket}=initial.submit(board)
  await initial.idle()
  assert.equal(store.status(ticket).state,'ready')
  assert.equal(store.status(ticket).icon,undefined)
  assert.equal(lookups.length,0)
  assert.equal(brand.calls.length,0)
  for(let i=0;i<2;++i){
    const repair=worker({...opts,repairMissing:true})
    repair.start()
    await repair.idle()
  }
  assert.deepEqual(lookups,[source.key])
  assert.equal(brand.calls.length,2)
  assert.equal(store.brand(source.brandKey).origin,'logo.dev')
  assert.deepEqual(published,[[source.brandKey,store.status(ticket).icon]])
  assert.equal(store.status(ticket).matches,2)
})

test('repair cannot transfer artwork or spend credits after a tenant identity change',async t=>{
  for(const changed of [null,{...profile,name:'Someone else'},{...profile,domain:'other.example'}]){
    const {store,worker}=sandbox(t)
    const brand=provider()
    let artworkCalls=0
    const repair=worker({trial:{profile:async()=>changed},brand,added:[source],repairMissing:true,
      artwork:async()=>{artworkCalls++;return null}})
    repair.start()
    await repair.idle()
    assert.equal(artworkCalls,0)
    assert.equal(brand.calls.length,0)
    assert.equal(store.brand(source.brandKey),null)
    assert.equal(store.reserve('another.example',1),true)
  }
})

test('a website linking a verified Greenhouse board without a domain grants no alias or logo budget',async t=>{
  const {worker}=sandbox(t)
  const url='https://job-boards.greenhouse.io/example'
  const platform={...core,recognize:input=>input===url?url:null,
    candidate:()=>({ats:'greenhouse',board:'example',region:'us'})}
  const trial=trialFor({...reading,url,profile:{name:'Example',domain:null}})
  let staged
  trial.stage=async row=>{staged=row;return 'next-edition'}
  const brand=provider()
  const run=worker({trial,brand,core:platform,discover:async()=>({board:url}),artwork:async()=>null})
  run.start()
  run.submit(website)
  await run.idle()
  assert.equal(staged.url,url)
  assert.equal(staged.linked,false)
  assert.equal(brand.calls.length,0)
})

test('private review keeps the employer site and can resolve its original receipt later',async t=>{
  const {dir,worker,store}=sandbox(t)
  const careers='https://careers.example.com/'
  const first=worker({discover:async(_url,{onHold})=>{onHold('blocked');return {careers}}})
  first.start()
  const {ticket}=first.submit(website)
  await first.idle()
  await first.close()
  assert.equal(store.status(ticket).state,'review')
  assert.equal(store.status(ticket).reason,undefined)
  assert.deepEqual(readReview(dir),[{url:website,careers,state:'review',reason:'blocked'}])
  const resolve=portal=>resolveLead({directory:dir,core,website,board:portal})
  assert.throws(()=>resolve('https://outside.example/'),/canonical/)
  assert.throws(()=>resolveLead({directory:dir,core,website:website+'?key=x'}),/exact clean/)
  assert.deepEqual(resolve(board),{queued:true,notify:true})
  assert.throws(()=>resolve(board),/Only a pending/)
  const added=worker({added:[source],map:{...map,version:'v2'},discover:async()=>assert.fail('never refetch on resolution')})
  added.start()
  await added.idle()
  assert.equal(store.status(ticket).state,'ready')
  assert.equal(store.status(ticket).matches,2)
  assert.equal(added.submit(website).ticket,ticket)
  assert.throws(()=>resolve(board),/Only a pending/)
  assert.deepEqual(readReview(dir,{count:true}),{review:0,paused:0})
})

test('only a new verified board or a two-way alias resolves a matching review without crawling others',async t=>{
  for(const linked of [true,false]){
    const {store,worker}=sandbox(t)
    let visits=0
    const discover=async url=>{
      visits++
      return url===website&&!linked?{board}:{}
    }
    const first=worker({discover})
    first.start()
    const {ticket}=first.submit(website)
    const other=first.submit('https://elsewhere.example/')
    await first.idle()
    await first.close()
    assert.equal(store.status(ticket).state,'review')
    const second=worker({added:[{...source,linked}],map:{...map,version:'v2'},discover})
    second.start()
    await second.idle()
    assert.equal(store.status(ticket).state,'ready')
    assert.equal(store.status(other.ticket).state,'review')
    assert.equal(visits,2)
  }
})

test('an operator suggestion cannot bypass tenant checks or authorize a domain lookup',async t=>{
  const {dir,worker,store}=sandbox(t)
  const run=worker({discover:async()=>({}),added:[{...source,domain:'other.example'}]})
  const {ticket}=run.submit(website)
  await run.idle()
  resolveLead({directory:dir,core,website,board})
  run.wake()
  await run.idle()
  assert.equal(store.status(ticket).state,'review')
  assert.equal(readReview(dir)[0].reason,'unverified')
  resolveLead({directory:dir,core,website})
  run.wake()
  await run.idle()
  assert.deepEqual(readReview(dir),[{url:website,state:'review',reason:'no-board'}])
})

test('unsupported platforms and capacity limits retain the website without querying or buying a logo',async t=>{
  const other='https://example.wd1.myworkdayjobs.com/External'
  for(const [ats,url,why] of [['workday',other,'unsupported'],['ashby',board,'limit']]){
    const {dir,worker,store}=sandbox(t)
    const brand=provider()
    const trial={atCapacity:()=>true,read:async()=>assert.fail('no read')}
    const platform={...core,recognize:input=>input===url?url:null,candidate:()=>({ats,board:'Example'})}
    const run=worker({trial,brand,core:platform,discover:async()=>({board:url})})
    const {ticket}=run.submit(website)
    await run.idle()
    assert.equal(store.status(ticket).state,'review')
    assert.equal(store.status(ticket).boardHost,new URL(url).hostname)
    assert.deepEqual(readReview(dir),[{url:website,state:'review',careers:url,reason:why,ats}])
    assert.equal(brand.calls.length,0)
  }
})

test('a complete kit takes precedence over a free square and never buys the logo again',async t=>{
  const {store,worker}=sandbox(t)
  const brand=provider(),calls=[]
  const kit={allowPaid:true,limit:1,token:'fixture-kit',request:async(url,params)=>{
    calls.push({url:String(url),auth:params.headers?.authorization})
    if(calls.length===1)return Response.json({data:{status:'ready',name:profile.name,domain:profile.domain,
      description:'An employer.',colors:[{hex:'#00B8AB'}],logo:{url:'https://img.logo.dev/assets/square'}}})
    const canvas=createCanvas(90,90)
    canvas.getContext('2d').fillRect(5,5,80,80)
    return new Response(canvas.toBuffer('image/png'),{headers:{'content-type':'image/png'}})
  }}
  let art=0,staged=false
  const run=worker({trial:{...trialFor(),stage:async()=>{
    staged=store.hasKit(source)&&!!store.brand(source.brandKey)
    return 'new'
  }},brand,kit,artwork:async()=>{art++;return null}})
  const {ticket}=run.submit(website)
  await run.idle()
  assert.equal(staged,true)
  assert.equal(store.status(ticket).state,'indexing')
  assert.equal(calls.length,2)
  assert.equal(calls[0].auth,'Bearer fixture-kit')
  assert.equal(calls[1].auth,undefined)
  assert.equal(brand.calls.length,0)
  assert.equal(art,0)
  assert.equal(store.brand(source.brandKey).origin,'logo.dev')
  assert.equal(store.reserveKit('different.example',1),false)
  const retry=worker({kit,brand,added:[source],map:{...map,version:'v2'}})
  retry.start()
  await retry.idle()
  assert.equal(store.status(ticket).state,'ready')
  assert.equal(calls.length,2)
  assert.equal(brand.calls.length,0)
  assert.doesNotMatch(JSON.stringify(store.status(ticket)),/url|token|Bearer|logo\.dev|bio|metadata/i)
})

test('incomplete provider data falls back to the exact board and the verified employer homepage',async t=>{
  const {store,worker}=sandbox(t)
  const brand=provider()
  let domainCalls=0,providerCalls=0
  const run=worker({
    trial:trialFor({...reading,profile:{...profile,wordmark:'trusted'}}),brand,
    discover:async(url,{onHome})=>{
      domainCalls++
      onHome({domain:'example.com',title:'Example | Home',description:'Example designs and builds useful things for everyone.'})
      return {board}
    },
    kit:{home:true,allowPaid:true,token:'fixture',limit:1,request:async()=>{
      providerCalls++
      return new Response(null,{status:202})
    }},
    artwork:async()=>({source:'board',bytes:Buffer.from('test tile')}),
    wordmark:async()=>Buffer.from('test horizontal mark')
  })
  const {ticket}=run.submit(website)
  await run.idle()
  assert.equal(store.status(ticket).state,'indexing')
  assert.equal(domainCalls,1)
  assert.equal(providerCalls,1)
  assert.equal(store.hasSite(source),true)
  assert.equal(store.hasWordmark(source),true)
  assert.equal(store.hasKit(source),false)
  assert.equal(store.brand(source.brandKey).origin,'board')
  assert.equal(store.reserveKit(source.domain,100),false)
  assert.equal(brand.calls.length,0)
})
test('unverified tenants get no corporate details or spend even when claiming a cached employer domain',async t=>{
  const {store,worker}=sandbox(t)
  const brand=provider()
  let checks=0,calls=0
  const run=worker({trial:trialFor(),brand,discover:async(url,{onHome})=>{
    checks++
    onHome?.({domain:'example.com',title:'Example',description:'Example makes handmade shoes and custom crafts for everyone.'})
    return {board:'https://jobs.ashbyhq.com/Another'}
  },kit:{home:true,allowPaid:true,token:'fixture',limit:1,request:async()=>{calls++},lookup:()=>({bio:'Reviewed.'})},
  artwork:async()=>null})
  const {ticket}=run.submit(board)
  await run.idle()
  assert.equal(store.status(ticket).state,'indexing')
  assert.equal(checks,1)
  assert.equal(calls,0)
  assert.equal(store.hasSite(source),false)
  assert.equal(store.hasKit(source),false)
  assert.equal(store.reserveKit('example.com',1),true)
  assert.equal(brand.calls.length,0)
})
test('verified employer can reuse a reviewed kit without a new reservation or image requests',async t=>{
  const {store,worker}=sandbox(t)
  let calls=0
  const run=worker({trial:trialFor(),kit:{
    allowPaid:true,token:'fixture',limit:1,request:async()=>{calls++},
    lookup:(domain,name)=>domain===source.domain&&name===source.name?{bio:'Approved.',colors:['#123456']}:null
  },artwork:async()=>null})
  const {ticket}=run.submit(website)
  await run.idle()
  assert.equal(store.status(ticket).state,'indexing')
  assert.equal(store.hasKit(source),true)
  assert.equal(store.reserveKit('another.example',1),true)
  assert.equal(calls,0)
})

test('a deferred kit follows Retry-After across workers without blocking jobs or paying twice',async t=>{
  const {store,worker,tick,connect}=sandbox(t)
  let calls=0,reloads=0
  const kit={allowPaid:true,token:'fixture',limit:1,request:async url=>{
    if(new URL(url).hostname==='img.logo.dev')return new Response(createCanvas(100,100).toBuffer('image/png'),
      {headers:{'content-type':'image/png'}})
    calls++
    if(calls===1)return Response.json({data:{status:'not_indexed'}},{status:202,headers:{'retry-after':'90'}})
    return Response.json({data:{status:'ready',name:profile.name,domain:profile.domain,
      description:'Our company',colors:[{hex:'#432198'}]}})
  }}
  const first=worker({trial:trialFor(),kit,artwork:async()=>null})
  const {ticket}=first.submit(website)
  await first.idle()
  assert.equal(calls,1)
  assert.equal(store.status(ticket).state,'indexing')
  assert.equal(store.nextKit([]),null)
  assert.equal(store.nextKit([{...source,name:'Namesake'}]),null)
  assert.equal(store.nextKit([source]).wait,90000)
  assert.equal(store.claimKit(source,1),false)
  await first.close()
  const restored=connect()
  const next=worker({store:restored,added:[source],map:{...map,version:'v2'},kit,
    trial:{refresh:async()=>{reloads++}}})
  next.start()
  await next.idle()
  assert.equal(restored.status(ticket).state,'ready')
  assert.equal(restored.hasKit(source),false)
  tick(89999)
  next.wake()
  await next.idle()
  assert.equal(calls,1)
  tick(1)
  next.wake()
  await next.idle()
  assert.equal(restored.status(ticket).state,'ready')
  assert.equal(restored.status(ticket).matches,2)
  assert.equal(restored.hasKit(source),true)
  assert.equal(calls,2)
  assert.equal(reloads,1)
  assert.equal(restored.claimKit(source,1),false)
  assert.equal(restored.reserveKit(source.domain,10),false)
  assert.equal(restored.reserveKit('other.example',1),false)
  assert.equal(restored.nextKit([source]),null)
  await next.close()
  restored.close()
})
test('follow-ups require a matching active domain, expire, and stop after two unbilled replies',async t=>{
  const {store,worker,tick}=sandbox(t)
  let requests=0
  const kit={allowPaid:true,token:'fixture',limit:1,request:async()=>{
    requests++
    return Response.json({data:{status:'not_indexed'}},{status:202})
  }}
  const first=worker({trial:trialFor(),kit,artwork:async()=>null})
  first.submit(website)
  await first.idle()
  await first.close()
  const run=worker({added:[source],kit,map:{...map,version:'v2'},trial:{refresh:()=>assert.fail('still indexing')}})
  run.start()
  await run.idle()
  for(let i=1;i<=2;i++){
    assert.equal(store.nextKit([source]).round,i)
    tick(60000)
    assert.equal(store.claimKit({...source,domain:'other.example'},i),false)
    run.wake()
    await run.idle()
  }
  assert.equal(requests,3)
  assert.equal(store.nextKit([source]),null)
  assert.equal(store.hasKit(source),false)
  assert.equal(store.reserveKit('two.example',2),true)
  const another={...source,domain:'two.example'}
  assert.equal(store.deferKit(another,5000,1),true)
  tick(86_400_001)
  assert.equal(store.nextKit([another]),null)
  assert.equal(store.claimKit(another,1),false)
})

// In the supervised path the first request can finish before a slow
// image request. Simulate replacement processes with separate DB handles.
test('a single contributor, public jobs before artwork, then a presentation-only refresh',async t=>{
  const {store,worker,connect,tick}=sandbox(t)
  const {promise:hold,resolve:resume}=Promise.withResolvers()
  const {promise:started,resolve:begin}=Promise.withResolvers()
  let reads=0,images=0,refreshes=0,imports=0
  // The actual handoff preserves the reciprocal website link observed
  // during admission. Use that exact staged identity after the restart.
  let admitted
  const trial={...trialFor(),stage:async row=>{admitted=asSource(row);return 'next-edition'},
    activate:async()=>{imports++},profile:async()=>{reads++;return profile},
    refresh:async()=>{refreshes++}}
  const artwork=async(_id,{signal})=>{
    if(!imports)return new Promise(resolve=>signal.addEventListener('abort',()=>resolve(null),{once:true}))
    images++;begin();await hold;return {bytes:Buffer.from('tile'),source:'board'}
  }
  const run=worker({trial,activeEdition:'base',artwork})
  run.start()
  const initial=run.submit(website)
  const repeat=run.submit(website)
  assert.equal(initial.fresh,true)
  assert.equal(repeat.fresh,false)
  assert.equal(repeat.ticket,initial.ticket)
  assert.equal(store.status(repeat.ticket).fresh,undefined)
  await run.idle()
  assert.equal(images,0)
  assert.equal(imports,1)
  await run.close()
  tick(1200)
  const restored=connect()
  assert.deepEqual(admitted,{...source,linked:true})
  const opts={store:restored,trial,added:[admitted],map:{...map,version:'v2'},activeEdition:'next-edition',artwork}
  const serving=worker(opts)
  serving.start()
  await started
  const ready=restored.status(initial.ticket)
  assert.equal(ready.state,'ready')
  assert.equal(ready.matches,2)
  assert.equal(ready.imported,true)
  assert.equal(ready.preparingProfile,true)
  assert.equal(ready.icon,undefined)
  assert.equal(restored.status(repeat.ticket).fresh,undefined)
  assert.equal(serving.submit(website).fresh,false)
  assert.equal(refreshes,0)
  resume()
  await serving.idle()
  assert.equal(refreshes,1)
  assert.ok(restored.status(initial.ticket).icon)
  assert.equal(restored.status(initial.ticket).preparingProfile,undefined)
  await serving.close()
  const fresh=worker(opts)
  fresh.start()
  const alias=fresh.submit(board)
  await fresh.idle()
  assert.equal(alias.fresh,true)
  assert.equal(restored.status(alias.ticket).state,'ready')
  assert.equal(restored.status(alias.ticket).imported,false)
  assert.equal(restored.status(initial.ticket).imported,true)
  assert.deepEqual({imports,reads,images,refreshes},{imports:1,reads:1,images:1,refreshes:1})
  await fresh.close()
  restored.close()
})

test('an unrelated edition, failed promotion or changed board cannot grant attribution',async t=>{
  const admitted={...source,linked:true}
  for(const [activeEdition,boardRow] of [['different',admitted],['next-edition',{...admitted,key:'other'}],
    ['next-edition',{...admitted,name:'Another firm'}],['next-edition',{...admitted,domain:'other.test'}],
    ['next-edition',{...admitted,linked:false}]]){
    const {store,worker}=sandbox(t)
    const trial={...trialFor(),profile:()=>assert.fail('wrong source'),refresh:()=>assert.fail('no refresh')}
    const staging=worker({trial,activeEdition:'base'})
    staging.start()
    const {ticket}=staging.submit(website)
    await staging.idle()
    await staging.close()
    const next=worker({trial,activeEdition,added:[boardRow],map:{...map,version:'v2'}})
    next.start()
    await next.idle()
    if(boardRow.domain!==source.domain){
      assert.equal(store.status(ticket).state,'review')
      assert.equal(store.status(ticket).imported,undefined)
    }else{
      assert.equal(store.status(ticket).state,'ready')
      assert.equal(store.status(ticket).imported,false)
    }
    assert.equal(store.nextArtwork([boardRow]),null)
  }
})

test('background profile validates the tenant again and never reserves a second paid request',async t=>{
  for(const mode of ['unavailable','identity changed','verified']){
    const {store,worker}=sandbox(t)
    let spends=0
    const kit={allowPaid:true,limit:1,token:'fixture-kit',request:async()=>{
      spends++
      return Response.json({data:{status:'ready',name:profile.name,domain:profile.domain,
        colors:['#684fd1'],description:'This is an approved brand description.'}})
    }}
    let refreshes=0
    let admitted
    const trial={...trialFor(),stage:async row=>{admitted=asSource(row);return 'next-edition'},
      profile:async()=>mode==='unavailable'?null:
      mode==='identity changed'?{...profile,domain:'other.test'}:profile,
      refresh:async()=>{refreshes++}}
    const prepare=worker({trial,kit,activeEdition:'base'})
    prepare.start()
    const {ticket}=prepare.submit(website)
    await prepare.idle()
    assert.equal(spends,0)
    await prepare.close()
    for(let i=0;i<2;i++){
      assert.deepEqual(admitted,{...source,linked:true})
      const promoted=worker({trial,kit,activeEdition:'next-edition',added:[admitted],
        artwork:async()=>null,map:{...map,version:'v2'}})
      promoted.start()
      await promoted.idle()
      await promoted.close()
      assert.equal(store.status(ticket).state,'ready')
    }
    assert.equal(spends,mode==='verified'?1:0)
    assert.equal(refreshes,mode==='verified'?1:0)
    assert.equal(store.nextArtwork([source]),null)
  }
})

test('provider holds keep the submitted URL, board and one receipt without buying artwork',async t=>{
  const posted='https://acme.breezy.hr'
  const {dir,worker,store}=sandbox(t)
  const platform={...core,recognize:input=>input===posted?posted:null,candidate:()=>({ats:'breezy',board:'acme'})}
  const brand=provider()
  const run=worker({core:platform,brand,trial:{handles:()=>true,read:async(url,candidate,{onHold})=>{
    onHold('incomplete')
    return null
  }},discover:async()=>({board:posted})})
  const {ticket}=run.submit(website)
  await run.idle()
  assert.equal(run.submit(website).ticket,ticket)
  const view=store.status(ticket)
  assert.equal(view.state,'review')
  assert.equal(view.ats,'breezy')
  assert.equal(view.reason,undefined)
  assert.deepEqual(readReview(dir),[{url:website,careers:posted,state:'review',reason:'incomplete',ats:'breezy'}])
  assert.equal(brand.calls.length,0)
})

test('links that need a company name are ordinary leads, while excluded portals remain excluded',async t=>{
  const url='https://careers.pageuppeople.com/123/cw/en'
  const {dir,worker,store}=sandbox(t)
  const platform={...core,recognize:input=>input===url?url:null,candidate:()=>null,system:()=> 'pageup'}
  const run=worker({core:platform,trial:{read:async()=>assert.fail('never read a board requiring review')}})
  const receipt=run.submit(url)
  const rejected=run.submit('https://portal.example/jobs')
  await run.idle()
  assert.equal(store.status(receipt.ticket).state,'review')
  assert.equal(store.status(receipt.ticket).ats,'pageup')
  assert.equal(store.status(rejected.ticket).state,'excluded')
  assert.deepEqual(readReview(dir),[{url,careers:url,state:'review',reason:'unverified',ats:'pageup'}])
})

test('provider totals expose only known platforms, states and reasons',async t=>{
  const {dir,store}=sandbox(t)
  const rows=[
    ['workday','unsupported','review'],['workday','unverified','review'],
    ['personio','incomplete','paused'],['private-example','private-note','review']
  ]
  for(const [i,[ats,reason,state]] of rows.entries()){
    const url='https://private-'+i+'.example/board'
    store.submit(url,'new')
    const job=store.take()
    store.step(job,state,{ats,reason,name:'Private Name',careers:url})
  }
  const tally=readReview(dir,{byAts:true})
  assert.deepEqual(tally,[
    {ats:'workday',total:2,review:2,paused:0,reasons:{unsupported:1,unverified:1}},
    {ats:'other',total:1,review:1,paused:0,reasons:{'needs-review':1}},
    {ats:'personio',total:1,review:0,paused:1,reasons:{incomplete:1}}
  ])
  assert.doesNotMatch(JSON.stringify(tally),/private|ticket|https/i)
})

test('host pauses survive publisher restart and never overwrite a later deadline',async t=>{
  const {store,connect}=sandbox(t)
  const until=Date.parse('2026-02-01T10:00:00Z')
  store.cooldowns.hold('apply.workable.com',until)
  store.cooldowns.hold('apply.workable.com',until-1000)
  const next=connect()
  t.after(()=>next.close())
  assert.equal(next.cooldowns.get('apply.workable.com'),until)
  assert.equal(next.cooldowns.get('api.smartrecruiters.com'),undefined)
})

test('a Workable short link stays in review without treating the shared host as the employer',async t=>{
  const url='https://apply.workable.com/j/C0DE'
  const {dir,worker,store}=sandbox(t)
  const run=worker({
    discover:async()=>assert.fail('never discover an account on the shared ATS site'),
    directory:{...directory,lookup:()=>assert.fail('never match this domain as an employer')}
  })
  const {ticket}=run.submit(url)
  await run.idle()
  assert.equal(store.status(ticket).state,'review')
  assert.deepEqual(readReview(dir),[{url,state:'review',reason:'unverified',ats:'workable'}])
})

test('operators can preview and retry only newly supported boards with the original evidence',t=>{
  const {dir,store,tick}=sandbox(t)
  const platform={
    recognize:url=>/^https:\/\/[a-z]+\.breezy\.hr$/.test(url)?url:null,
    candidate:url=>({ats:'breezy',board:new URL(url).hostname.split('.')[0]})
  }
  const plan=(limit,systems)=>resolvePlatform({directory:dir,core:platform,ats:'breezy',limit,systems})
  const first='https://orion.breezy.hr',second='https://vega.breezy.hr'
  function add(url,careers,reason='unsupported',state='review',ats='breezy'){
    const {ticket}=store.submit(url,'previous')
    const job=store.take()
    store.step(job,state,{ats,careers,reason,linked:careers!==url})
    tick(10)
    return ticket
  }
  const original=add(website,first),alias=add(first,first),next=add(second,second)
  const skip=[
    add('https://one.example/','https://foo.breezy.hr','blocked'),
    add('https://two.example/','https://bar.breezy.hr','unsupported','paused'),
    add('https://three.example/','https://three.breezy.hr','unsupported','review','workday'),
    add('https://other.breezy.hr','https://different.breezy.hr'),
    add('https://four.example/','https://four.breezy.hr','unsupported','excluded')
  ]
  assert.deepEqual(plan(),{ats:'breezy',eligible:2,queued:0})
  assert.equal(plan(1,'none').queued,0)
  assert.throws(()=>plan(26),/at most 25/)
  assert.equal(store.take(),null)
  assert.deepEqual(plan(1),{ats:'breezy',eligible:2,queued:1,notify:true})
  const job=store.take()
  assert.equal(job.ticket,original)
  assert.deepEqual(job.data,{ats:'breezy',careers:first,linked:true})
  assert.equal(store.status(alias).state,'review')
  assert.deepEqual(plan(25),{ats:'breezy',eligible:1,queued:1,notify:true})
  assert.equal(store.take().ticket,next)
  assert.equal(plan(25).queued,0)
  assert.equal(store.take(),null)
  assert.deepEqual(skip.map(ticket=>store.status(ticket).state),['review','paused','review','review','excluded'])
})
