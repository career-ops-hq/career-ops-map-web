import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync as read} from 'node:fs'
import {JSDOM} from 'jsdom'
import {projectStars,websiteStars,withStars} from '../project-stars.mjs'

const repo='https://github.com/career-ops-hq/career-ops'
const fact=(n,overrides={})=>({'@type':'InteractionCounter',name:'GitHub stars',
  interactionType:'https://schema.org/LikeAction',userInteractionCount:n,...overrides})
const home=(n,project=repo)=>'<script type="application/ld+json">broken</script>'+
  '<script data-key="software" type="application/ld+json">'+JSON.stringify({'@graph':[
    {'@type':'Article',interactionStatistic:fact(200000)},
    {'@type':'SoftwareSourceCode',codeRepository:project,interactionStatistic:[
      fact(300000,{name:'GitHub forks'}),fact(400000,{interactionType:'https://schema.org/JoinAction'}),fact(n)]}
  ]})+'</script>'
const html=body=>new Response(body,{headers:{'content-type':'text/html; charset=utf-8'}})
const turn=()=>new Promise(resolve=>setImmediate(resolve))

test('read the core repository counter from JSON-LD only',()=>{
  assert.equal(websiteStars(home(89286)),89286)
  assert.equal(websiteStars(home(90123,repo+'-map-web')),undefined)
  for(const n of [0,null,69000,'89286',89300.5,1e15])assert.equal(websiteStars(home(n)),undefined)
  assert.equal(websiteStars('<p>123K GitHub stars</p>'),undefined)
})

test('reuse the last value on a slow request, concurrent visits and upstream failures',async()=>{
  let t=0,calls=0,resolve,recorded
  const get=projectStars((href,options)=>{
    calls++
    recorded={href,options}
    return new Promise(ok=>{resolve=ok})
  },()=>t)
  assert.equal(get(),undefined)
  assert.equal(recorded.href,'https://career-ops.org/')
  assert.equal(recorded.options.credentials,'omit')
  assert.equal(recorded.options.referrerPolicy,'no-referrer')
  assert.equal(recorded.options.redirect,'error')
  assert(!('Authorization' in recorded.options.headers))
  for(let i=0;i<100;i++)assert.equal(get(),undefined)
  assert.equal(calls,1)
  resolve(html(home(89299)))
  await turn()
  t=3599999
  assert.equal(get(),'89.2K')
  assert.equal(calls,1)
  for(const bad of [new Response(null,{status:503}),new Response(home(99444)),
    html('x'.repeat(512*1024)+home(99444)),html(home(69000)),html('unavailable')]){
    t+=3600000
    assert.equal(get(),'89.2K')
    resolve(bad)
    await turn()
    assert.equal(get(),'89.2K')
  }
  t+=3600000
  assert.equal(get(),'89.2K')
  resolve(html(home(90020)))
  await turn()
  assert.equal(get(),'90K')
  assert.equal(calls,7)
})

test('a failed connection backs off without making the landing wait',async()=>{
  let calls=0
  const get=projectStars(async()=>{calls++;throw Error('offline')},()=>0)
  assert.equal(get(),undefined)
  await turn()
  assert.equal(get(),undefined)
  assert.equal(calls,1)
})

test('a counter can only replace the project link’s numeric label',()=>{
  const text=read('public/index.html','utf8')
  assert.equal(withStars(text,'"><script>'),text)
  assert.equal(withStars(text,undefined),text)
  assert.equal(withStars('<p data-stars="89.2K">', '91K'),'<p data-stars="89.2K">')
  assert.match(withStars(text,'99.4K'),/<a id="coreRepo" data-stars="99\.4K"/)
})

test('a late project count updates both placements, the accessible label and neither SVG',t=>{
  const {window}=new JSDOM(read('public/index.html','utf8'),{runScripts:'outside-only'})
  t.after(()=>window.close())
  window.eval(`
    const $=s=>document.querySelector(s),storyPeople=[]
    const node=(tag,text,cls)=>{const el=document.createElement(tag);el.textContent=text;if(cls)el.className=cls;return el}
    const external=(s,url,cls)=>Object.assign(node('a',s,cls),{href:url})
    const mapConfig=window.config={}
    `+read('experiments/story/recognition.js','utf8')+'\ndocument.body.append(recognition())')
  const d=window.document
  const header=d.querySelector('#coreRepo'),nav=d.querySelector('.repoStars')
  const close=d.querySelector('.closingLinks .statLink strong')
  const icons=[nav.firstChild,close.firstChild]
  assert.equal(nav.textContent,close.textContent)
  assert.equal(nav.textContent,header.dataset.stars)
  header.focus()
  window.config.updateStars('91.3K')
  assert.equal(d.activeElement,header)
  assert.equal(nav.textContent,'91.3K')
  assert.equal(close.textContent,'91.3K')
  assert.match(header.getAttribute('aria-label'),/91\.3K stars/)
  assert.equal(nav.firstChild,icons[0])
  assert.equal(close.firstChild,icons[1])
})
