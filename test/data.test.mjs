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
  return runInNewContext(source+'\n;({mapData,sharedRead,expandCounts,tabResults,placeIndexes,mapRequests,rememberMarket})',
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
