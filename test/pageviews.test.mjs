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

function visit(t,{url=shared,referrer,setup=()=>{}}={}){
  const {window:w}=new JSDOM('<p id="searchPrivacy"></p>',{
    url,referrer,runScripts:'outside-only',pretendToBeVisual:true
  })
  t.after(()=>w.close())
  setup(w)
  const counter=w.eval(source+'\n;searchCounts')
  return {w,counter,scripts:()=>w.document.querySelectorAll('script[src="'+sdk+'"]')}
}

test('one fixed view per map document, including a search with sensitive terms in its path',t=>{
  for(const url of [home,home+'/',home+'?q=private#explore?city=123',shared]){
    const {w,scripts}=visit(t,{url,referrer:'https://github.com/'})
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

test('private contexts, company traffic and sensitive referrers never load the SDK',t=>{
  for(const url of ['http://127.0.0.1:3211/map','https://preview.vercel.app/map',
    'https://career-ops.org.example.com/map','http://career-ops.org/map',
    home+'/company/private',home+'/companies',home+'/role/area/preview.png']){
    const {w,scripts}=visit(t,{url})
    assert.equal(scripts().length,0,url)
    assert.equal(w.vaq,undefined)
  }
  for(const referrer of ['https://source.example/path','https://source.example/?q=secret',
    home+'?employer=secret']){
    assert.equal(visit(t,{referrer}).scripts().length,0)
  }
})

test('opt-outs, unavailable storage, prior identity or another SDK prevent the first request',t=>{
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
    const {scripts}=visit(t,{setup})
    assert.equal(scripts().length,0,setup.toString())
  }
})

test('changes in privacy settings during the script download cancel the queued view',t=>{
  for(const stop of [
    w=>w.document.querySelector('.insightsChoice input').click(),
    w=>w.dispatchEvent(new w.CustomEvent('map:consent',{detail:false})),
    w=>w.dispatchEvent(new w.StorageEvent('storage',{key:exclude,newValue:'yes'})),
    w=>Object.defineProperty(w.navigator,'globalPrivacyControl',{value:true})
  ]){
    const {w,counter}=visit(t)
    const filter=w.vaq[0][1]
    stop(w)
    assert.equal(counter.allowed(),false)
    assert.equal(filter({type:'pageview',url:shared}),null)
  }
})

test('a background tab or prerender must become visible before counting',t=>{
  for(const prerender of [true,false]){
    let active=false
    const {w,scripts}=visit(t,{setup(w){
      Object.defineProperty(w.document,'visibilityState',{get:()=>prerender||active?'visible':'hidden'})
      Object.defineProperty(w.document,'prerendering',{get:()=>prerender&&!active})
    }})
    assert.equal(scripts().length,0)
    active=true
    w.document.dispatchEvent(new w.Event('prerenderingchange'))
    w.document.dispatchEvent(new w.Event('visibilitychange'))
    assert.equal(scripts().length,1)
  }
})
