import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {setImmediate as flush} from 'node:timers/promises'
import {JSDOM} from 'jsdom'

// Keep the real request, history, fragment restoration and retry handlers.
// Each navigation is recorded instead of loading a document from the network.
const read=name=>readFileSync(new URL('../public/'+name,import.meta.url),'utf8')
const html=read('index.html')
const scripts=['links','data','app','panels','personal','companies','intake'].map(s=>read(s+'.js')).join('\n;\n')
const edition=(version,hash)=>({version,entities:'/map-assets/'+hash.repeat(24)+'-entity-index.json',
  companies:'/map-assets/'+hash.repeat(24)+'-companies.json'})
const old=edition('base','a'),next=edition('addition-2','b')
const answer=(data,status=200)=>({ok:status===200,status,json:async()=>data})
const expired=()=>answer(null,410)
const hint='/map-version.json',search='/api/map'
const result=version=>({meta:{version,built:'2026-01-03T08:00:00Z',boards:2,total:80},
  countries:[{code:'ES',name:'Spain'}],local:{places:[]},cards:[],matches:2,total:80,unplaced:0})

async function page(t,{url='/map#explore?',loaded=old,landing,version=()=>answer(next),
  results=()=>expired(),shared=true}={}){
  const w=new JSDOM(html,{url:new URL(url,'https://map.example').href,runScripts:'outside-only'}).window
  t.after(()=>w.close())
  await flush()
  const doc=w.document,$=selector=>doc.querySelector(selector)
  const meta=(name,content)=>doc.head.append(Object.assign(doc.createElement('meta'),{name,content}))
  if(shared)meta('map-editions','1')
  if(landing)meta('map-state',JSON.stringify(landing))
  const config={version:loaded.version,companyIndex:loaded.companies,entityIndex:loaded.entities,
    initial:{'':result(loaded.version)}}
  doc.head.append(Object.assign(doc.createElement('script'),{id:'map-data',type:'application/json',
    textContent:JSON.stringify(config)}))
  const calls=[],jumps=[],shown=[],messages=[]
  const record=()=>jumps.push(new URL(w.location.href))
  const navigation={get hash(){return w.location.hash},get search(){return w.location.search},
    get href(){return w.location.href},get pathname(){return w.location.pathname},reload:record}
  const noop=()=>{},map={flat:()=>false,lighting:noop,locations:noop,lights:noop,set:noop,highlight:noop,
    worldPose:noop,snapshot:noop,restoreWorld:noop}
  Object.assign(w,{noop,makeEarth:()=>map,cityMap:()=>map,matchMedia:()=>({addEventListener:noop}),
    measureMapVisit:noop,entryType:noop,searchCounts:{preferenceUI:noop,allowed:()=>false},
    syncMobile:noop,sheetState:()=>'split',setSheet:noop,shown,messages,
    fetch:async(path,options)=>{
      const body=Object.fromEntries(new URLSearchParams(options.body))
      calls.push({path,body,options})
      if(path===hint)return version()
      if(path===search)return results(body)
      return answer(null,404)
    }})
  const ui=w.eval('(function(location){\n'+scripts+`
    app.classList.add('exploring')
    full=last=mapConfig.initial['']
    pushContext=refreshRegion=showResultHeading=rememberSearch=searched=detail=openedJob=noop
    toast=text=>messages.push(text)
    show=(data,center,tab)=>{last=data;shown.push({data,tab,filters:{...state}})}
    return {mapConfig,device,load,restore:()=>restorePage(history.state),cancel:()=>pending?.abort()}
  })`)(navigation)
  return {...ui,w,$,calls,jumps,shown,messages,paths:()=>calls.map(c=>c.path)}
}

test('a 410 reopens only the validated edition with the latest public filters in the fragment',async t=>{
  const view=await page(t,{url:'/map?search=classic&utm_source=private#explore?country=ES'})
  const filters={q:'orchid & fern',country:'ES',city:'7',drive:'30',week:'1',remote:'1',offset:10}
  await view.load(filters,true,{tab:'cities'})
  assert.deepEqual(view.paths(),[search,hint])
  assert.equal(view.calls[0].body.snapshot,old.version)
  assert.equal(view.calls[0].options.method,'POST')
  assert.equal(view.jumps.length,1)
  const [jump]=view.jumps
  assert.equal(jump.pathname,'/map')
  assert.equal(jump.search,'?edition='+next.version)
  assert.deepEqual(Object.fromEntries(new URLSearchParams(jump.hash.slice(9))),{...filters,offset:'10',view:'cities'})
  assert.equal(view.w.history.length,1)
  assert.equal(view.w.history.state,null)
  assert.equal(view.w.sessionStorage.length,0)
  assert.equal(view.w.localStorage.length,0)
  const current=await page(t,{url:jump.href,loaded:next,results:()=>answer(result(next.version))})
  await current.restore()
  assert.deepEqual(current.paths(),[search])
  assert.equal(current.calls[0].body.snapshot,next.version)
  assert.equal(current.shown[0].filters.q,filters.q)
  assert.equal(current.shown[0].tab,'cities')
  assert.deepEqual(current.jumps,[])
})

test('a shared search restored without a job can cross an edition boundary',async t=>{
  const view=await page(t,{url:'/map/orchid/world?v=base',landing:{q:'orchid',scope:'title',view:'jobs'}})
  await view.restore()
  assert.deepEqual(view.paths(),[search,hint])
  assert.equal(view.jumps.length,1)
  assert.equal(view.jumps[0].search,'?edition='+next.version)
  assert.deepEqual(Object.fromEntries(new URLSearchParams(view.jumps[0].hash.slice(9))),
    {q:'orchid',scope:'title',view:'jobs'})
})

test('a stale response to an edition jump neither loops nor repeats the expired POST',async t=>{
  const view=await page(t,{url:'/map?edition='+next.version+'#explore?q=orchid&view=jobs'})
  await view.restore()
  assert.deepEqual(view.jumps,[])
  assert.deepEqual(view.paths(),[hint])
  assert.equal(view.$('#explorer').hasAttribute('aria-busy'),false)
  assert.equal(view.$('#searchRecovery').hidden,false)
  assert.equal(view.shown.length,0)
  view.$('#reloadCatalog').click()
  assert.equal(view.jumps.length,1)
  assert.equal(view.jumps[0].search,'?edition='+next.version)
  assert.equal(view.jumps[0].hash,'#explore?q=orchid&view=jobs')
  assert.deepEqual(view.paths(),[hint])
})

test('a malformed or unconfirmed hint cannot navigate or prevent a later generic search',async t=>{
  let version
  const view=await page(t,{version:()=>answer(version),
    results:body=>body.q==='garden'?answer(result(old.version)):expired()})
  const previous=view.w.localStorage
  previous.setItem('saved-test','untouched')
  for(const candidate of [old,{...next,version:'new&job=3'},{...next,version:'e'.repeat(129)},
    {...next,version:' https://invalid.example'},{...next,entities:'/map-assets/bad.json'},
    {...next,companies:null}]){
    version=candidate
    await view.load({q:'orchid'})
    assert.equal(view.$('#searchRecovery').hidden,false)
    assert.equal(view.$('#explorer').hasAttribute('aria-busy'),false)
    assert.deepEqual(view.jumps,[])
  }
  const retry=view.$('#searchRecovery button')
  await view.load({q:'garden'})
  assert.equal(view.shown.at(-1).filters.q,'garden')
  assert.equal(view.$('#searchRecovery').hidden,true)
  assert.equal(view.$('#reloadCatalog').hidden,true)
  assert.equal(view.paths().at(-1),search)
  const count=view.calls.length
  retry.click()
  assert.equal(view.calls.length,count)
  assert.equal(previous.getItem('saved-test'),'untouched')
})

test('an expired search bypasses a recently cached hint and ignores a replaced submission',async t=>{
  const delayed=Promise.withResolvers()
  let checks=0
  const view=await page(t,{version:()=>++checks===1?answer(old):delayed.promise})
  const dialog=view.$('#panel')
  dialog.classList.add('entityDialog')
  dialog.open=true
  await view.mapConfig.checkAdditions()
  const first=view.load({q:'orchid'})
  await flush()
  assert.equal(checks,2)
  const latest=view.load({q:'new garden',country:'ES',remote:'1'},true,{tab:'jobs'})
  await flush()
  delayed.resolve(answer(next))
  await Promise.all([first,latest])
  assert.equal(view.jumps.length,1)
  assert.equal(checks,2)
  assert.deepEqual(view.paths(),[hint,search,hint])
  const filters=new URLSearchParams(view.jumps[0].hash.slice(9))
  assert.equal(filters.get('q'),'new garden')
  assert.equal(filters.get('country'),'ES')
  assert.equal(filters.get('remote'),'1')
  assert.equal(view.jumps[0].search,'?edition='+next.version)
  const options=view.calls.findLast(c=>c.path===hint).options
  assert.deepEqual([options.method,options.cache,options.credentials,options.referrerPolicy,options.body],
    ['GET','no-store','omit','no-referrer',undefined])
})

test('a manual retry refreshes a failed hint before sending the expired search again',async t=>{
  let outage=true
  const view=await page(t,{version:()=>outage?answer(null,503):answer(next)})
  await view.load({q:'second search',remote:'1'},true,{tab:'jobs'})
  assert.deepEqual(view.paths(),[search,hint])
  assert.deepEqual(view.jumps,[])
  view.$('#searchRecovery button').click()
  await flush()
  assert.deepEqual(view.paths(),[search,hint,hint])
  assert.equal(view.$('#searchRecovery').hidden,false)
  outage=false
  view.$('#searchRecovery button').click()
  view.$('#reloadCatalog').click()
  await flush()
  assert.deepEqual(view.paths(),[search,hint,hint,hint])
  assert.equal(view.jumps.length,1)
  assert.equal(view.jumps[0].search,'?edition='+next.version)
  assert.equal(view.jumps[0].hash,'#explore?q=second+search&remote=1&view=jobs')
})

test('a successful edition jump does not block a later history restoration',async t=>{
  const view=await page(t,{url:'/map?edition=base#explore?q=first&view=jobs',
    results:body=>body.q==='first'?answer(result(old.version)):expired()})
  await view.restore()
  assert.deepEqual(view.paths(),[search])
  view.w.history.replaceState({filters:{q:'second'},view:'jobs'},'','/map#explore?q=second')
  await view.restore()
  assert.deepEqual(view.paths(),[search,search,hint])
  assert.equal(view.jumps.length,1)
  assert.equal(view.jumps[0].search,'?edition='+next.version)
  assert.equal(view.jumps[0].hash,'#explore?q=second&view=jobs')
})

test('a typed edition cannot set a snapshot or force a reload of a working catalog',async t=>{
  const view=await page(t,{url:'/map?edition=made-up#explore?q=orchid',version:()=>answer(old),
    results:()=>answer(result(old.version))})
  await view.restore()
  await view.load({q:'garden'})
  assert.deepEqual(view.paths(),[hint,search,search])
  assert.deepEqual(view.calls.slice(1).map(c=>c.body.snapshot),[old.version,old.version])
  assert.deepEqual(view.jumps,[])
})

test('an ordinary error leaves the next generic search usable without an edition check',async t=>{
  for(const shared of [true,false]){
    const view=await page(t,{shared,results:body=>body.q==='orchid'?answer(null,500):answer(result(old.version))})
    await view.load({q:'orchid'})
    assert.equal(view.$('#searchRecovery').hidden,false)
    const previous=view.$('#found button')
    await view.load({q:'garden'})
    previous.click()
    await flush()
    assert.deepEqual(view.paths(),[search,search])
    assert.equal(view.shown.at(-1).filters.q,'garden')
    assert.equal(view.$('#searchRecovery').hidden,true)
    assert.deepEqual(view.jumps,[])
  }
})

test('cancelling during a 410 check cannot navigate or install a retry',async t=>{
  const delayed=Promise.withResolvers()
  const view=await page(t,{version:()=>delayed.promise})
  const pending=view.load({q:'orchid'})
  await flush()
  assert.deepEqual(view.paths(),[search,hint])
  view.cancel()
  delayed.resolve(answer(next))
  await pending
  assert.deepEqual(view.jumps,[])
  assert.deepEqual(view.messages,[])
  assert.equal(view.$('#searchRecovery button'),null)
  assert.equal(view.mapConfig.retryCatalog,undefined)
})

test('a shared posting stays pinned and is never retried in a different edition',async t=>{
  const view=await page(t,{url:'/map/orchid/world?v=base&job=4',landing:{q:'orchid',job:'4',view:'jobs'}})
  await view.restore()
  assert.deepEqual(view.paths(),[search])
  assert.equal(view.calls[0].body.job,'4')
  assert.equal(view.calls[0].body.v,old.version)
  assert.equal(view.calls[0].body.snapshot,old.version)
  assert.deepEqual(view.jumps,[])
  assert.equal(view.mapConfig.retryCatalog,undefined)
})

test('old history details and unpinned fragments keep filters without rebinding a posting',async t=>{
  for(const entry of [null,{detail:4,detailVersion:'previous',related:2,filters:{q:'orchid',country:'ES'},view:'jobs'}]){
    const view=await page(t,{url:'/map#explore?q=orchid&job=4&v=previous',results:()=>answer(result(old.version))})
    if(entry)view.w.history.replaceState(entry,'','/map#explore?')
    await view.restore()
    assert.deepEqual(view.paths(),[search])
    assert.equal(view.calls[0].body.q,'orchid')
    assert.equal(view.calls[0].body.job,undefined)
    assert.equal(view.calls[0].body.v,undefined)
    if(entry)assert.equal(view.calls[0].body.country,'ES')
  }
})

test('a working current edition makes no hint request and returning to a tab preserves the current search',async t=>{
  const view=await page(t,{results:()=>answer(result(old.version))})
  await view.load({q:'orchid',country:'ES'},true,{tab:'jobs'})
  await view.load({q:'orchid',country:'ES'},true,{tab:'jobs'})
  assert.deepEqual(view.paths(),[search])
  view.device.recent={filters:{q:'unrelated'}}
  Object.defineProperty(view.w.document,'hidden',{value:false})
  view.w.document.dispatchEvent(new view.w.Event('visibilitychange'))
  await flush()
  assert.deepEqual(view.paths(),[search,hint])
  assert.deepEqual(view.jumps,[])
  assert.equal(view.$('#reloadCatalog').hidden,false)
  view.$('#reloadCatalog').click()
  assert.equal(view.jumps.length,1)
  assert.equal(view.jumps[0].search,'?edition='+next.version)
  assert.deepEqual(Object.fromEntries(new URLSearchParams(view.jumps[0].hash.slice(9))),
    {q:'orchid',country:'ES',view:'jobs'})
})
