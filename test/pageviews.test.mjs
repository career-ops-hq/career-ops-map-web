// Simulate the public origin without running any remote code or sending data.
// The script queue and the callback are the boundary with Vercel's HTML SDK.
import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {JSDOM} from 'jsdom'

const source=readFileSync('public/usage.js','utf8')
const home='https://career-ops.org/map'
const shared=home+'/private-role/secret-city?q=private&job=123#explore?employer=test'
const exclude='career-ops.map.excludeSearches'
const sdk='/_vercel/insights/script.js'

const tick=()=>new Promise(resolve=>setImmediate(resolve))
const policy=value=>new Response(null,{headers:{'X-Map-Allow-Counts':value,'Cache-Control':'private, no-store'}})

async function visit(t,{url=shared,referrer,setup=()=>{},hint,reply=()=>policy('1')}={}){
  const {window:w}=new JSDOM('<p id="searchPrivacy"></p>',{
    url,referrer,runScripts:'outside-only',pretendToBeVisual:true
  })
  t.after(()=>w.close())
  const checks=[]
  w.fetch=async(path,options)=>{
    checks.push({path,options})
    return reply()
  }
  setup(w)
  const counter=w.eval(source+'\n;searchCounts')
  if(hint)counter.observeHint(hint)
  await new Promise(resolve=>w.addEventListener('load',resolve,{once:true}))
  await tick()
  return {w,counter,checks,scripts:()=>w.document.querySelectorAll('script[src="'+sdk+'"]')}
}

test('one fixed view per map document, including a search with sensitive terms in its path',async t=>{
  for(const url of [home,home+'/',home+'?q=private#explore?city=123',shared]){
    const {w,scripts,checks}=await visit(t,{url,referrer:'https://github.com/'})
    assert.equal(checks.length,1)
    assert.equal(checks[0].path,'/map-country.json')
    assert.deepEqual({...checks[0].options},{method:'HEAD',credentials:'omit',
      cache:'no-store',redirect:'error',referrerPolicy:'no-referrer',priority:'low'})
    assert.equal(scripts().length,1)
    const [script]=scripts()
    assert.equal(script.dataset.disableAutoTrack,'1')
    assert.equal(script.referrerPolicy,'no-referrer')
    assert.equal(script.fetchPriority,'low')
    assert(script.async)
    const [[hook,filter],[kind,view]]=w.vaq
    assert.equal(hook,'beforeSend')
    assert.equal(kind,'pageview')
    assert.deepEqual({...view},{path:'/map',route:'/map'})
    assert.equal(filter({type:'event',url,payload:{name:'first_search'}}),null)
    const clean=filter({type:'pageview',url,payload:{job:123},__cdp:{email:'demo@example.org'}})
    assert.deepEqual({...clean},{type:'pageview',url:home})
    w.history.pushState(null,'','/map/company/private#explore')
    w.dispatchEvent(new w.Event('popstate'))
    w.document.dispatchEvent(new w.Event('visibilitychange'))
    assert.equal(w.vaq.length,2)
    assert.equal(filter({type:'pageview',url}),null)
    assert.equal(scripts().length,1)
  }
  // The host proxy sets its own Referrer-Policy. Resource requests from
  // a search page also need protection before the first script runs.
  const html=readFileSync('public/index.html','utf8')
  assert.match(html.split('<link')[0],/<meta name="referrer" content="no-referrer">/)
})

test('private contexts, company traffic and sensitive referrers never load the SDK',async t=>{
  for(const url of ['http://127.0.0.1:3211/map','https://preview.vercel.app/map',
    'https://career-ops.org.example.com/map','http://career-ops.org/map',
    home+'/company/private',home+'/companies',home+'/role/area/preview.png']){
    const {w,scripts}=await visit(t,{url})
    assert.equal(scripts().length,0,url)
    assert.equal(w.vaq,undefined)
  }
  for(const referrer of ['https://source.example/path','https://source.example/?q=secret',
    home+'?employer=secret']){
    assert.equal((await visit(t,{referrer})).scripts().length,0)
  }
})

test('opt-outs, unavailable storage, prior identity or another SDK prevent the first request',async t=>{
  for(const setup of [
    w=>w.localStorage.setItem(exclude,'yes'),
    w=>{w.careerOpsMapAnalytics=false},
    w=>Object.defineProperty(w.navigator,'globalPrivacyControl',{value:true}),
    w=>Object.defineProperty(w.navigator,'doNotTrack',{value:'1'}),
    w=>{w.doNotTrack='1'},
    w=>Object.defineProperty(w,'localStorage',{get(){throw Error('disabled')}}),
    w=>w.localStorage.setItem('__va_attribution','{"userId":"demo"}'),
    w=>{w.va=()=>{}},w=>{w.vai=true},w=>{w.vaq=[]}
  ]){
    const {scripts,checks}=await visit(t,{setup})
    assert.equal(checks.length,0)
    assert.equal(scripts().length,0,setup.toString())
  }
})

test('changes in privacy settings during the script download cancel the queued view',async t=>{
  for(const stop of [
    w=>w.document.querySelector('.insightsChoice input').click(),
    w=>w.localStorage.setItem(exclude,'yes'), // another tab, before the storage event
    w=>w.dispatchEvent(new w.CustomEvent('map:consent',{detail:false})),
    w=>w.dispatchEvent(new w.StorageEvent('storage',{key:exclude,newValue:'yes'})),
    w=>Object.defineProperty(w.navigator,'globalPrivacyControl',{value:true})
  ]){
    const {w,counter}=await visit(t)
    const filter=w.vaq[0][1]
    stop(w)
    assert.equal(counter.allowed(),false)
    assert.equal(filter({type:'pageview',url:shared}),null)
  }
})

test('a view rejected while hidden retries once on return unless excluded meanwhile',async t=>{
  for(const optOut of [false,true]){
    const {w,scripts}=await visit(t)
    assert.equal(scripts().length,1)
    const filter=w.vaq[0][1]
    let active=false
    Object.defineProperty(w.document,'visibilityState',{get:()=>active?'visible':'hidden'})
    const views=[]
    w.va=(type,view)=>{
      assert.equal(type,'pageview')
      assert.deepEqual({...view},{path:'/map',route:'/map'})
      const clean=filter({type,url:shared})
      if(clean)views.push(clean.url)
    }
    assert.equal(filter({type:'pageview',url:shared}),null)
    if(optOut)w.localStorage.setItem(exclude,'yes')
    for(active of [true,false,true])w.document.dispatchEvent(new w.Event('visibilitychange'))
    assert.deepEqual(views,optOut?[]:[home])
    assert.equal(scripts().length,1)
  }
})

test('a background tab or prerender must become visible before counting',async t=>{
  for(const prerender of [true,false]){
    let active=false
    const {w,scripts}=await visit(t,{setup(w){
      Object.defineProperty(w.document,'visibilityState',{get:()=>prerender||active?'visible':'hidden'})
      Object.defineProperty(w.document,'prerendering',{get:()=>prerender&&!active})
    }})
    assert.equal(scripts().length,0)
    active=true
    w.document.dispatchEvent(new w.Event('prerenderingchange'))
    w.document.dispatchEvent(new w.Event('visibilitychange'))
    await tick()
    assert.equal(scripts().length,1)
  }
})

test('reuse the country response and respect an HTTP-only exclusion',async t=>{
  for(const flag of ['0','1']){
    const response=Response.json({country:'ES'},{headers:policy(flag).headers})
    const {w,counter,checks,scripts}=await visit(t,{hint:Promise.resolve(response)})
    assert.equal(checks.length,0)
    assert.equal(scripts().length,Number(flag))
    assert.equal(counter.allowed(),flag==='1')
    assert.equal(w.document.querySelector('#searchPrivacy input').disabled,flag==='0')
    // The map still needs this body to render its example.
    assert.deepEqual(await response.json(),{country:'ES'})
  }
})

test('no view when the private eligibility check fails or a preference changes in flight',async t=>{
  for(const reply of [()=>policy('0'),()=>new Response(),()=>policy('unknown'),
    ()=>new Response(null,{status:500,headers:policy('1').headers}),
    ()=>new Response(null,{headers:{'X-Map-Allow-Counts':'1'}}),
    ()=>{throw Error('offline')}]){
    const {w,scripts,checks}=await visit(t,{reply})
    assert.equal(checks.length,1)
    assert.equal(scripts().length,0)
    assert.equal(w.vaq,undefined)
  }
  const {promise,resolve}=Promise.withResolvers()
  const {w,scripts}=await visit(t,{reply:()=>promise})
  w.document.querySelector('#searchPrivacy input').click()
  resolve(policy('1'))
  await tick()
  assert.equal(scripts().length,0)
})

test('only an aborted country lookup can fall back to a single independent check',async t=>{
  for(const result of ['1','0','cancel','optOut','networkError']){
    const hint=Promise.withResolvers()
    const {w,scripts,checks}=await visit(t,{hint:hint.promise,reply:()=>{
      if(result==='cancel')throw new DOMException('cancelled','AbortError')
      return policy(result)
    }})
    assert.equal(checks.length,0)
    if(result==='optOut')w.document.querySelector('#searchPrivacy input').click()
    hint.reject(result==='networkError'?Error('offline'):new DOMException('superseded','AbortError'))
    await tick()
    assert.equal(checks.length,['optOut','networkError'].includes(result)?0:1)
    if(checks.length){
      assert.equal(checks[0].options.method,'HEAD')
      assert.equal(checks[0].options.signal,undefined)
    }
    assert.equal(scripts().length,result==='1'?1:0)
  }
  const denied=await visit(t,{hint:Promise.resolve(policy('0'))})
  assert.equal(denied.counter.allowed(),false)
  denied.counter.observeHint(Promise.resolve(policy('1')))
  await tick()
  assert.equal(denied.counter.allowed(),true)
  assert.equal(denied.scripts().length,0)
  assert.equal(denied.checks.length,0)
})

test('only a fresh private response can lift a header block, and only for future searches',async t=>{
  const {w,counter,scripts}=await visit(t)
  const send=w.vaq[0][1]
  const stale=Promise.withResolvers()
  counter.observeHint(stale.promise)
  counter.observeHint(Promise.resolve(policy('0')))
  await tick()
  stale.resolve(policy('1'))
  await tick()
  assert.equal(counter.allowed(),false)
  counter.observeHint(Promise.resolve(new Response(null,{headers:{'X-Map-Allow-Counts':'1'}})))
  await tick()
  assert.equal(counter.allowed(),false)
  counter.observeHint(Promise.resolve(policy('1')))
  await tick()
  assert.equal(counter.allowed(),true)
  assert.equal(w.document.querySelector('#searchPrivacy input').disabled,false)
  assert.equal(send({type:'pageview',url:shared}),null)
  assert.equal(scripts().length,1)
})

test('a failed removal keeps the saved exclusion visible and effective',async t=>{
  const {w,counter,scripts}=await visit(t,{setup(w){
    w.localStorage.setItem(exclude,'yes')
    w.Storage.prototype.removeItem=()=>{throw Error('read-only')}
  }})
  const toggle=w.document.querySelector('#searchPrivacy input')
  toggle.click()
  assert.equal(toggle.checked,true)
  assert.match(w.document.querySelector('#searchPrivacy [role=status]').textContent,/still active/)
  assert.equal(counter.allowed(),false)
  assert.equal(scripts().length,0)
})

test('when load precedes the hint, the idle callback reuses the pending GET',async t=>{
  let idle
  const {counter,scripts,checks}=await visit(t,{setup(w){
    w.requestIdleCallback=fn=>{idle=fn}
  }})
  counter.observeHint(Promise.resolve(policy('1')))
  idle()
  await tick()
  assert.equal(checks.length,0)
  assert.equal(scripts().length,1)
})

test('unavailable storage leaves weekly counts under tab control and never loads Analytics',async t=>{
  const {w,counter,scripts,checks}=await visit(t,{setup(w){
    Object.defineProperty(w,'localStorage',{get(){throw Error('disabled')}})
  }})
  const toggle=w.document.querySelector('#searchPrivacy input')
  assert.equal(counter.allowed(),true)
  assert.equal(counter.allowed({requireStorage:true}),false)
  toggle.click()
  assert.equal(counter.allowed(),false)
  toggle.click()
  assert.equal(counter.allowed(),true)
  assert.equal(scripts().length,0)
  assert.equal(checks.length,0)
})
