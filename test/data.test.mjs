// Run the real classic browser scripts without a browser or network. A
// controlled transport makes cancellation and cache races deterministic.
import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync as read} from 'node:fs'
import {runInNewContext} from 'node:vm'
import {setImmediate as flush} from 'node:timers/promises'

const source=['links','data'].map(name=>read(new URL('../public/'+name+'.js',import.meta.url),'utf8')).join('\n;\n')
function client(fetch=assert.fail,config={},clock=Date){
  const document={getElementById:()=>({textContent:JSON.stringify(config)})}
  return runInNewContext(source+'\n;({mapConfig,mapData,sharedRead,expandCounts,tabResults,placeIndexes,mapRequests,rememberMarket})',
    {document,URLSearchParams,fetch,AbortController,Date:clock})
}

test('embedded examples restore shared geography without merging their cards or counts',async()=>{
  const initial={
    '':{countries:[{code:'ES',n:12}],matches:12,cards:[{id:1}]},
    'country=ES':{countries:{sameAs:''},local:{places:[{id:22,n:2}]},matches:12,cards:[{id:3}]},
    'country=ES&city=22':{countries:{sameAs:''},local:{sameAs:'country=ES'},matches:2,cards:[{id:4}]}
  }
  const {mapData}=client(assert.fail,{initial})
  const world=await mapData({}),home=await mapData({country:'ES'}),city=await mapData({country:'ES',city:22})
  assert.equal(world.countries,home.countries)
  assert.equal(city.countries,world.countries)
  assert.equal(city.local,home.local)
  assert.equal(city.local.places[0].n,2)
  assert.equal(city.matches,2)
  assert.equal(home.matches,12)
  assert.equal(city.cards[0].id,4)
  assert.equal(home.cards[0].id,3)
})

test('a story sample primes only its complete country page in the matching edition',async()=>{
  const {mapData,rememberMarket,tabResults,mapRequests}=client(assert.fail,{version:'spring'})
  const filters={q:'Data scientist',scope:'title',country:'ES'}
  const key='q=Data+scientist&scope=title&country=ES'
  const sample={version:'spring',key,matches:1,mapped:1,cards:[{id:7}]}
  const market={country:'ES',places:[{id:12,n:1}],sample}
  const data={matches:1,total:10,countryCount:1,cards:[],city:null}
  for(const change of [{version:'winter'},{key:'country=ES'},{matches:2},{mapped:undefined},{cards:[]}]){
    rememberMarket({...market,sample:{...sample,...change}},filters,data)
  }
  for(const change of [{city:12},{country:'PT'},{remote:1},{offset:10},{q:'Nurse'}]){
    rememberMarket(market,{...filters,...change},data)
  }
  mapRequests.set(key,{})
  rememberMarket(market,filters,data)
  mapRequests.clear()
  assert.equal(tabResults.size,0)
  rememberMarket(market,filters,data)
  const result=await mapData(filters)
  assert.equal(tabResults.size,1)
  assert.equal(result.local.mapped,1)
  assert.equal(result.local.places,market.places)
  assert.equal(result.cards,sample.cards)
  assert.equal((await mapData({...filters,count:1})).matches,1)
  // The country preview must not modify the pending city view or replace
  // results a visitor already opened, even when both have one listing.
  rememberMarket({...market,sample:{...sample,cards:[{id:8}]}},filters,data)
  assert.equal(await mapData(filters),result)
  assert.deepEqual(data.cards,[])
})

test('retyping a prefix joins the same request and one cancellation leaves the second reader alive',async()=>{
  const {sharedRead,mapRequests}=client()
  const a=new AbortController(),b=new AbortController()
  let calls=0,underlying,finish
  const load=signal=>{
    underlying=signal
    calls++
    return new Promise(resolve=>{finish=resolve})
  }
  const first=sharedRead('sa',a.signal,load)
  const second=sharedRead('sa',b.signal,load)
  a.abort()
  await assert.rejects(first,{name:'AbortError'})
  assert.equal(underlying.aborted,false)
  finish('Santander')
  assert.equal(await second,'Santander')
  assert.equal(calls,1)
  assert.equal(mapRequests.size,0)
})

// Simulate rapid edits while transport promises are still pending. The final
// unsubscribe should release the request and its cache slot.
test('the last reader aborts the fetch and failures never poison a later retry',async()=>{
  const {sharedRead,mapRequests}=client()
  const c=new AbortController()
  let cancelled=false
  const request=sharedRead('later',c.signal,signal=>new Promise((resolve,reject)=>{
    signal.addEventListener('abort',()=>{cancelled=true;reject(signal.reason)},{once:true})
  }))
  await flush()
  c.abort()
  await assert.rejects(request,{name:'AbortError'})
  await flush()
  assert(cancelled)
  assert.equal(mapRequests.size,0)
  await assert.rejects(sharedRead('later',null,()=>{throw Error('offline')}),/offline/)
  assert.equal(await sharedRead('later',null,async()=>123),123)
})

test('cancellation while waiting for the dictionary wins even over an embedded hit',async()=>{
  const {mapData,mapConfig}=client(assert.fail,{version:'spring',initial:{'q=seed':{matches:3}}})
  const pending=Promise.withResolvers(),controller=new AbortController()
  mapConfig.checkingIndex=pending.promise
  const request=mapData({q:'seed'},controller.signal)
  controller.abort()
  pending.resolve()
  await assert.rejects(request,{name:'AbortError'})
})

test('a late refusal of a cancelled transport cannot block the next search',async()=>{
  const pending=Promise.withResolvers(),controller=new AbortController(),calls=[]
  const {mapData}=client(async(path,{body})=>{
    calls.push(new URLSearchParams(body).get('q'))
    return calls.length===1?pending.promise:{ok:true,json:async()=>({matches:3})}
  },{version:'spring'})
  const first=mapData({q:'abandoned'},controller.signal)
  await flush()
  controller.abort()
  await assert.rejects(first,{name:'AbortError'})
  pending.resolve(new Response('',{status:503,headers:{'Retry-After':'60'}}))
  await flush()
  assert.equal((await mapData({q:'garden'})).matches,3)
  assert.deepEqual(calls,['abandoned','garden'])
})

test('a job from another snapshot cannot use the open edition or its cached rows',async()=>{
  let calls=0
  const {mapData}=client(async()=>{
    calls++
    return {ok:true,json:async()=>({matches:1})}
  },{version:'spring',initial:{'job=4&v=winter':{job:{id:4}}}})
  await assert.rejects(mapData({job:4,v:'winter'}),/catalog-changed/)
  await assert.rejects(mapData({job:4}),/catalog-changed/)
  assert.equal(calls,0)
  assert.equal((await mapData({job:4,v:'spring'})).matches,1)
  assert.equal(calls,1)
})

test('story lights can reuse a full city list but never truncate the explorer cache',async()=>{
  const reads=[]
  const {mapData}=client(async (url,options)=>{
    const body=new URLSearchParams(options.body)
    const sample=body.get('pulses')==='1'
    assert.equal(body.get('cities'),'world')
    reads.push(sample)
    const places=Array.from({length:sample?40:140},(_,id)=>({id}))
    return {ok:true,json:async()=>({places})}
  })
  const query={q:'Nurse',scope:'title',cities:'world'}
  const lights=await mapData({...query,pulses:1})
  assert.equal(lights.places.length,40)
  assert.equal((await mapData(query)).places.length,140)
  const other={...query,q:'Analyst'}
  const full=await mapData(other)
  const fromCache=await mapData({...other,pulses:1})
  assert.equal(fromCache.places.length,40)
  fromCache.places.push({id:900})
  assert.equal(full.places.length,140)
  assert.deepEqual(reads,[true,false,false])
})

test('a count may reuse a complete result only with the same entities, eligibility and radius',async()=>{
  const reads=[]
  const {mapData}=client(async url=>{
    const matches=reads.push(url)
    return {ok:true,json:async()=>({matches})}
  })
  const filters={entities:'[["role","Data engineer"]]',country:'ES',city:'3117735',radius:'25',from:'ES'}
  await mapData(filters)
  assert.equal((await mapData({...filters,count:1})).matches,1)
  assert.equal(reads.length,1)
  for(const delta of [{entities:'[["role","Engineer"]]'}, {from:''}, {radius:'50'}]){
    const total=await mapData({...filters,...delta,count:1})
    assert(total.matches>1)
  }
  assert.equal(reads.length,4)
})

test('responses promote recently used keys, cap retained places and reuse simple counts only',async()=>{
  const urls=[]
  const {mapData,tabResults}=client(async (url,options)=>{
    assert.equal(options.credentials,'omit')
    urls.push(url)
    assert.equal(url,'/api/map')
    assert.equal(options.method,'POST')
    return {ok:true,json:async()=>({matches:5,local:{places:Array(options.body.includes('big')?23000:1)}})}
  })
  const first=await mapData({q:'a'})
  for(let i=0;i<11;i++)await mapData({q:String(i)})
  assert.equal(first,await mapData({q:'a'}))
  await mapData({q:'b'})
  assert(!tabResults.has('q=0'))
  assert(tabResults.has('q=a'))
  assert.equal((await mapData({q:'a',count:1})).matches,5)
  assert.equal(urls.length,13)
  await mapData({q:'a',city:'1',compare:'5'})
  await mapData({q:'a',city:'1',compare:'5',count:1})
  assert.equal(urls.length,15)
  await mapData({q:'big-one'})
  await mapData({q:'big-two'})
  assert.equal(tabResults.size,1)
  const stopped=AbortSignal.abort()
  await assert.rejects(mapData({q:'big-two'},stopped),{name:'AbortError'})
})

// Cross the transition from country-only data to a world dictionary in the same tab.
// Old subsets should no longer need separate retention.
test('the world dictionary replaces country copies and failed loads may retry',async()=>{
  const urls=[]
  const {expandCounts,placeIndexes}=client(async url=>{
    urls.push(url)
    const cities=[[1,'ES','Center','29',0,0],[2,'PT','Across','11',0,.1]]
    return {ok:urls.length!==1,json:async()=>url==='/es'?cities.slice(0,1):cities}
  },{dictionaries:{ES:'/es',world:'/world',PT:'/pt'}})
  const spain={dictionary:'ES',mapped:2,counts:[[1,2]]}
  await assert.rejects(expandCounts(spain),/unavailable/)
  assert.equal((await expandCounts(spain)).places[0].slug,'center')
  const world=await expandCounts({local:{...spain,dictionary:'world',counts:[[2,1],[1,2]]}})
  assert.equal(world.local.places[0].slug,'across')
  assert.equal(placeIndexes.size,1)
  assert.equal((await expandCounts(spain)).places[0].n,2)
  assert.deepEqual(urls,['/es','/es','/world'])
  await assert.rejects(expandCounts({...spain,counts:[[99,1]]}),/catalog-changed/)
})

test('a busy origin pauses dynamic reads without blocking static or cached searches',async()=>{
  let now=Date.parse('2026-01-01T00:00:00Z')
  const requests=[]
  const api='https://catalog.example.org'
  const {mapData}=client(async (url,options)=>{
    requests.push(url)
    if(options.body?.includes('throttle'))return new Response('',{status:429,headers:{'Retry-After':'3'}})
    if(options.body?.includes('unavailable'))return new Response('',{status:503,headers:{'Retry-After':new Date(now+4000).toUTCString()}})
    if(options.body?.includes('busy'))return new Response('',{status:503})
    return Response.json({matches:7})
  },{api,popular:{'q=popular':'/example.json'}},{now:()=>now,parse:Date.parse})
  const result=await mapData({q:'cache'})
  await assert.rejects(mapData({q:'throttle'}),{retryAt:now+3000})
  now+=2000
  await assert.rejects(mapData({q:'preview',count:1}),{message:'Try again in 1s.'})
  assert.equal(await mapData({q:'cache'}),result)
  assert.equal((await mapData({q:'popular'})).matches,7)
  assert.deepEqual(requests,[api+'/api/map',api+'/api/map','/example.json'])
  now+=1000
  assert.equal((await mapData({q:'preview',count:1})).matches,7)
  await assert.rejects(mapData({q:'unavailable'}),{retryAt:now+4000})
  now+=4000
  await assert.rejects(mapData({q:'busy'}),{retryAt:now+10000})
  assert.equal(requests.length,6)
})

test('commute changes reuse only the exact town list and never reuse job membership',async()=>{
  const config={version:'winter',terrain:{driving:{}}}
  const modes=[]
  const {mapData,tabResults}=client(async (url,options)=>{
    const query=new URLSearchParams(options.body),compact=query.get('compact')
    modes.push(compact)
    assert.equal(query.get('snapshot'),'winter')
    const limit=+(query.get('drive')||query.get('radius'))
    const data={meta:{version:'winter'},city:{id:+query.get('city'),country:'US'},total:8000,
      countryCount:4321,cards:[{id:limit}],matches:limit+3,vicinity:{minutes:+query.get('drive'),
        drive:[[2,30,1]],routes:'a'.repeat(24),examples:[{id:1,inResults:limit>=45}]}}
    if(compact==='area')data.sameArea={mapped:4000,places:11000,towns:2}
    else{
      data.countries=[{code:'US',n:4321}]
      data.local={mapped:4000,places:Array(11000)}
      data.vicinity.towns=[{id:data.city.id},{id:2}]
    }
    return {ok:true,json:async()=>data}
  },config)
  const base={q:'data',country:'US',city:42}
  const initial=await mapData({...base,radius:25})
  for(const change of [{drive:30},{drive:45},{drive:60},{drive:60,offset:10},{radius:50}]){
    const data=await mapData({...base,...change})
    assert.equal(data.countries,initial.countries)
    assert.equal(data.local,initial.local)
    assert.equal(data.vicinity.towns,initial.vicinity.towns)
    const limit=change.drive||change.radius
    assert.equal(data.cards[0].id,limit)
    assert.equal(data.vicinity.examples[0].inResults,limit>=45)
    assert.equal(data.matches,limit+3)
    assert.equal(data.vicinity.routes,'a'.repeat(24))
    assert(!('sameArea' in data))
  }
  assert.equal(tabResults.size,6)
  assert.equal(await mapData({...base,radius:25}),initial)
  assert.deepEqual(modes,['1',...Array(5).fill('area')])
  for(const change of [{q:'design'},{country:'GB'},{city:55},{remote:1},{week:1},{compare:6}]){
    await mapData({...base,radius:50,...change})
    assert.equal(modes.at(-1),'1')
  }
})

test('inconsistent area references fail closed and never enter tab results',async()=>{
  const data={meta:{version:'a'},city:{id:42,country:'ES'},countries:[],
    local:{mapped:1,places:[{id:42}]},vicinity:{towns:[{id:42}]}}
  const filters={country:'ES',city:42}
  for(const dirty of [{meta:{version:'b'}},{city:{id:43}},{sameArea:{mapped:0,places:1,towns:1}},{total:22}]){
    const {mapData,tabResults}=client(async (url,{body})=>({ok:true,json:async()=>
      body.includes('compact=area')?{meta:data.meta,city:data.city,vicinity:{},
        sameArea:{mapped:1,places:1,towns:1},...dirty}:data
    }),{version:'a',terrain:{driving:{}}})
    await mapData({...filters,drive:30})
    await assert.rejects(mapData({...filters,drive:45}),/catalog-changed/)
    assert.equal(tabResults.size,1)
  }
})

test('a commute switch reuses the verified guide and keeps logos separate from posting membership',async()=>{
  const journeyKey='ab'.repeat(12),requests=[]
  const {mapData}=client(async (url,{body})=>{
    const params=new URLSearchParams(body)
    assert(!body.includes(journeyKey))
    requests.push(params.get('compact'))
    const minutes=+params.get('drive')
    const data={meta:{version:'a'},city:{id:42,country:'ES'},total:7,countryCount:5,
      cards:[{id:minutes}],vicinity:{journeyKey,minutes,employers:[{id:minutes}]}}
    if(params.get('compact')==='commute'){
      data.sameArea={mapped:5,places:2,towns:2,included:[+(minutes>=45)]}
    }else{
      data.countries=[]
      data.local={mapped:5,places:[{id:42},{id:43}]}
      Object.assign(data.vicinity,{towns:[{id:42},{id:43}],drive:[[43,45,3]],
        driveTotals:{0:2,30:2,45:5,60:5},driveOverlap:{25:{30:2}},
        examples:[{city:43,id:5,title:'Pilot',logo:'/verified.webp',inResults:false}]})
    }
    return {ok:true,json:async()=>data}
  },{version:'a',terrain:{driving:{}}})
  const get=drive=>mapData({country:'ES',city:42,drive})
  const a=await get(30),b=await get(45)
  assert.deepEqual(requests,['1','commute'])
  assert.equal(a.vicinity.drive,b.vicinity.drive)
  assert.equal(a.vicinity.examples[0].inResults,false)
  assert.equal(b.vicinity.examples[0].inResults,true)
  assert.equal(b.vicinity.examples[0].logo,'/verified.webp')
  assert.equal(b.vicinity.employers[0].id,45)
  assert.equal(b.cards[0].id,45)
  assert.equal((await get(30)).vicinity.examples[0].inResults,false)
})

test('incompatible commute summaries cannot join two road editions or mislabel an example',async()=>{
  const version='winter',baseKey='a'.repeat(24)
  for(const [journeyKey,included] of [['b'.repeat(24),[0]],[baseKey,[]],[baseKey,[0,1]],[baseKey,[2]],[baseKey,null]]){
    const {mapData,tabResults}=client(async(url,{body})=>{
      const data={meta:{version},city:{id:10,country:'US'}}
      if(body.includes('compact=commute')){
        data.vicinity={journeyKey}
        data.sameArea={mapped:1,places:1,towns:1,included}
      }else{
        data.countries=[]
        data.local={mapped:1,places:[{id:10}]}
        data.vicinity={journeyKey:baseKey,towns:[{id:10}],drive:[],driveTotals:{},driveOverlap:{},examples:[{id:11}]}
      }
      return {ok:true,json:async()=>data}
    },{version,terrain:{driving:{}}})
    await mapData({country:'US',city:10,drive:30})
    await assert.rejects(mapData({country:'US',city:10,drive:60}),/catalog-changed/)
    assert.equal(tabResults.size,1)
  }
})

test('a submitted story search after a live addition uses the new edition even with the dialog closed',async()=>{
  const requests=[]
  const {mapData,tabResults}=client(async(path,{body})=>{
    const params=new URLSearchParams(body)
    assert.equal(path,'/api/map')
    assert.equal(params.get('snapshot'),'new')
    assert.equal(params.has('compact'),false)
    requests.push(params)
    return {ok:true,json:async()=>({matches:18})}
  },{version:'old',initial:{'q=studio':{matches:0}},newIndex:{version:'new'}})
  for(const query of [{q:'studio'},{q:'studio',country:'ES'},{q:'studio',cities:'world',pulses:1}]){
    const data=await mapData(query,undefined,false,true)
    assert.equal(data.matches,18)
  }
  assert.equal(requests.length,3)
  assert.equal(tabResults.size,0)
})
