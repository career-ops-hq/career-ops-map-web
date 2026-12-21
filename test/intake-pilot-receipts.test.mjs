import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {setImmediate as flush} from 'node:timers/promises'
import {JSDOM} from 'jsdom'
import EntitySearch from '../experiments/entities/model.js'

// Real submission, receipt UI and sharing code. All transport stays in memory.
const script=['links','intake'].map(s=>readFileSync('public/'+s+'.js','utf8')).join('\n;')
const tags='<meta name="map-editions" content="1"><meta name="company-receipts" content="v1">'
const hostApi='<meta name="company-receipt-api" content="host">'
const submit='/api/v1/companies',progress='/map/intake/progress'
const hostProgress='/api/v1/companies/progress'
const key='career-ops.map.pilot-receipts.v1',labKey='career-ops.map.company-receipts.v1'
const ticket='ab_-'.repeat(8),host='orchid.example'
const pending={ticket,host,state:'review'}
const profile={path:'/map/company/orchid-collective',logo:'/map-assets/'+'a'.repeat(24)+'-logo.webp',
  inset:true,accent:'#A8f9ce'}
const ready={...pending,state:'ready',name:'Orchid Collective',org:'e'.repeat(20),matches:3,countries:2,
  profile,version:'current'}
const exact={employer:ready.name,org:ready.org,exact:'1'}
const response=(body,status=200)=>({ok:status>=200&&status<300,status,json:async()=>body})
const saved=p=>response({results:[{status:'saved',progress:p}]},202)
const status=p=>response({progress:p})
const withoutHost=({host,...progress})=>status(progress)
const day=86400000

function page(t,{stored,blocked=false,scope,version=ready.version,meta=tags}={}){
  const w=new JSDOM(meta+'<dialog id="panel"><button id="dismiss">Close</button><main></main></dialog>',
    {url:'https://replica.example/map#add-company',runScripts:'outside-only'}).window
  t.after(()=>w.close())
  const $=s=>w.document.querySelector(s)
  const node=(tag,text='',cls='')=>Object.assign(w.document.createElement(tag),{textContent:text,className:cls})
  const dialog=$('dialog'),contents=$('main'),calls=[],answers=[],jobs=[],copies=[],reloads=[],images=[]
  const open=opts=>w.mapConfig.companyLinks.open({scope,...opts})
  // Loading an image bypasses fetch. Record even a transient or detached request.
  const prototype=w.HTMLImageElement.prototype
  const {set}=Object.getOwnPropertyDescriptor(prototype,'src')
  t.mock.setter(prototype,'src',function(src){
    images.push({src,policy:this.getAttribute('referrerpolicy')})
    set.call(this,src)
  })
  if(stored)w.localStorage.setItem(key,stored)
  if(blocked)Object.defineProperty(w,'localStorage',{get(){throw new w.DOMException('Unavailable','SecurityError')}})
  let now=Date.now(),elapsed=0,hidden=false
  w.Date.now=()=>now
  w.performance.now=()=>elapsed
  Object.defineProperty(w.document,'hidden',{get:()=>hidden})
  dialog.close=()=>{dialog.open=false;dialog.dispatchEvent(new w.Event('close'))}
  Object.assign(w,{mapConfig:{version,companyIndex:'/map-assets/'+'c'.repeat(24)+'-companies.json'},
    dialog,contents,node,panel:()=>{contents.replaceChildren();dialog.open=true},
    action:(s,onclick,cls)=>Object.assign(node('button',s,cls),{onclick,type:'button'}),
    external:(s,href)=>Object.assign(node('a',s),{href}),controlIcon:()=>node('i'),
    searchCounts:{allowed:()=>true},explore:(q,tab)=>jobs.push({q:{...q},tab}),
    copy:url=>copies.push(url),navigation:{origin:w.location.origin,hash:'',reload:()=>reloads.push(w.location.hash)},
    fetch:async(path,options)=>{
      calls.push({path,at:elapsed,...options})
      const answer=answers.shift()
      if(answer instanceof Error)throw answer
      return answer??response(null,404)
    }})
  w.eval('(function(location){\n'+script+'\n})(navigation)')
  open()
  const records=()=>JSON.parse(w.localStorage.getItem(key)||'[]')
  const paths=()=>calls.map(c=>c.path)
  const visible=value=>{hidden=!value;w.document.dispatchEvent(new w.Event('visibilitychange'))}
  async function send(answer,address=host+'/careers?draft=private#apply'){
    const url=$('#boardLink')
    url.value=address
    url.dispatchEvent(new w.Event('input'))
    answers.push(answer)
    const button=$('button[type=submit]')
    assert.equal(button.disabled,false)
    button.click()
    button.click()
    await flush()
  }
  async function check(answer,selector='.boardCheck'){
    const button=$(selector)
    assert.ok(button,selector)
    answers.push(answer)
    button.click()
    button.click()
    await flush()
  }
  async function tick(ms=60000){
    elapsed+=ms
    t.mock.timers.tick(ms)
    await flush()
  }
  return {w,$,open,dialog,records,send,check,calls,paths,answers,visible,tick,advance:ms=>{now+=ms},
    jobs,copies,reloads,images}
}

// Exercise the actual company, result, detail and search renderers without a map or a catalog.
function explorer(w,{entities=false}={}){
  const read=file=>readFileSync('public/'+file,'utf8')
  const part=(file,start,end)=>{const s=read(file+'.js');return s.slice(s.indexOf(start),s.indexOf(end))}
  w.document.body.insertAdjacentHTML('beforeend',read('index.html').match(/<aside id="explorer"[\s\S]*?<\/aside>/)[0]+
    '<button id="save">Share</button><div class="regional"></div><form id="heroForm"><input></form>'+
    '<div id="home"></div><canvas id="globeCanvas"></canvas><button id="fitMap"></button><button id="moreMap"></button>'+
    '<form id="roleForm"><input></form><button id="heroOptions"></button>')
  const code=[read('links.js'),part('app','const dateFormat=','// The dot reports'),
    part('app','const app=document.body','const sharedMeta='),
    part('app','function postingLocation(','function explainMap('),part('app','async function show(','async function load('),
    read('companies.js'),part('personal','function followButton(','function openLibrary('),
    part('panels','function cleanLocation(','function explainScore('),part('flags','function hasFlag(','function flagText('),
    read('mobile.js')]
  if(entities)code.push(readFileSync('experiments/entities/search.js','utf8'))
  const noop=()=>{}
  Object.assign(w,{$:s=>w.document.querySelector(s),empty:()=>({}),fmt:String,metric:noop,
    matchMedia:query=>({get matches(){return w.innerWidth<=Number(query.match(/max-width:(\d+)px/)[1])}}),
    views:['jobs'],view:'jobs',incoming:false,hoverTimer:null,overlayStep:false,selected:()=>false,findSaved:noop,
    updateLocationChoices:noop,listMode:noop,explainMap:noop,renderSearchTools:noop,
    EntitySearch,entityIndex:'',reviewForEvaluation:null,full:{countries:[{code:'ES',name:'Spain'}]},countryName:()=>'Spain',
    atlas:{flat:()=>w.innerWidth<1000,set:noop,locations:noop},regional:{lights:noop},shortlist:{attach:noop},listScroller:()=>w.document.body})
  w.searchCounts.preferenceUI=noop
  return w.eval('(function(){"use strict";let state,last;\n'+code.join('\n;\n')+'\n'+
    'return {mapKey,mapPath,orgFilters,postingLocation,cardView,detail,offerSearchRetry,render(filters,bundle){state=filters;'+
    'orgCache.set(bundle.profile.id,bundle);return show(bundle.data,false,"jobs")}}})()')
}

const suffix=' - Nuestras ofertas de Empleo'
function visibleText(el){
  const copy=el.cloneNode(true)
  for(const hidden of copy.querySelectorAll('.countryAnnounce'))hidden.remove()
  return copy.textContent
}
test('only the pilot hides the editorial tail in a ready receipt and keeps the full employer filter',async t=>{
  const name='Acme Digital'+suffix,company={...ready,name}
  const {w,$,send,jobs,copies}=page(t)
  await send(saved(company))
  assert.equal($('.boardCompany bdi').textContent,'Acme Digital')
  assert.ok(!visibleText($('.boardCompany')).includes(suffix))
  assert.ok($('.boardCompany').textContent.includes(name))
  assert.equal($('.boardExplore').getAttribute('aria-label'),'View 3 jobs at '+name)
  assert.equal($('.boardShare').getAttribute('aria-label'),'Copy jobs link at '+name)
  assert.equal($('.boardLinks a').getAttribute('href'),profile.path)
  $('.boardShare').click()
  assert.deepEqual(copies,['https://career-ops.org'+profile.path])
  $('.boardExplore').click()
  assert.deepEqual(jobs,[{q:{...exact,employer:name},tab:'jobs'}])
  assert.deepEqual({...w.mapConfig.companyLinks.matchingFilters(company,{remote:'1'})},
    {...exact,employer:name,remote:'1'})
  const lab=page(t,{meta:tags+'<meta name="company-progress">'})
  await lab.send(saved(company))
  assert.equal(lab.$('.boardCompany bdi').textContent,name)
})

test('a shorter pilot label keeps company and job names accessible and matches the original search key',async t=>{
  const {w,$}=page(t),ui=explorer(w)
  const label='Acme - Digital, S.A.',name=label+suffix
  const company=Object.freeze({...profile,id:ready.org,name,total:1,markets:1,roles:[],related:[],top:[]})
  const card=Object.freeze({org:company.id,company:name,title:'Engineer',location:'Sevilla',locations:[],brand:{}})
  const bundle={profile:company,data:{meta:{version:ready.version,built:'2026-01-01'},matches:1,cards:[card]}}
  const filters=Object.freeze({...w.mapConfig.companyLinks.filters({...ready,name})})
  const field=$('#find input')
  field.value=name
  await ui.render(filters,bundle)
  assert.equal($('#orgPane h1').textContent,label)
  assert.match($('#orgPane').textContent,/Map catalog · 1 January 2026/)
  assert.equal($('#orgPane h1').getAttribute('aria-label'),name)
  assert.equal($('#orgPane .follow').getAttribute('aria-label'),'Follow '+name)
  assert.equal(field.placeholder,'Search jobs at '+label)
  assert.equal(field.getAttribute('aria-description'),'Search jobs at '+name)
  assert.equal(field.value,name)
  assert.equal($('#employer').textContent,'Company · '+name+' ×')
  assert.equal(visibleText($('#employer')),'Company · '+label+' ×')
  assert.equal(visibleText($('#found')),'1 job at '+label)
  assert.equal($('#found').textContent,'1 job at '+name)
  assert.equal(visibleText($('.result span')),label+' · Sevilla')
  assert.equal($('.result span').textContent,name+' · Sevilla')
  assert.equal(visibleText(ui.postingLocation({company:name},'')),label)
  assert.equal(ui.cardView({company:'Árbol'+suffix,location:''}).querySelector('.companyIcon').textContent,'Á')
  ui.detail(card,null,false)
  assert.equal(visibleText($('.postingIntro .employerName')),label)
  assert.equal($('.postingIntro .employerName').textContent,name)
  assert.equal($('.postingIntro .follow').getAttribute('aria-label'),'Follow '+name)
  assert.equal($('.orgBrief summary').textContent,'About '+label)
  assert.equal($('.orgBrief summary').getAttribute('aria-label'),'About '+name)
  $('.orgBrief').open=true
  await $('.orgBrief').ontoggle()
  assert.equal(visibleText($('.orgBrief b')),label)
  assert.equal($('.orgBrief .orgLink').textContent,'Explore '+label+' worldwide →')
  assert.equal($('.orgBrief .orgLink').getAttribute('aria-label'),'Explore '+name+' worldwide →')
  assert.equal($('.orgBrief .orgLink').getAttribute('href'),profile.path)
  assert.deepEqual({...ui.orgFilters(company)},filters)
  assert.equal(ui.mapKey(filters),ui.mapKey({...exact,employer:name}))
  assert.notEqual(ui.mapKey(filters),ui.mapKey({...exact,employer:label}))
  const path=ui.mapPath({...filters,q:''},bundle.data,'jobs')
  assert.equal(new URL(path,w.location).searchParams.get('employer'),name)
  await ui.render({...filters,remote:'1'},bundle)
  assert.equal($('.orgMore h3').textContent,'All jobs at '+label)
  await ui.render({},bundle)
  assert.equal(field.placeholder,'Job title, company or place')
  assert.equal(field.hasAttribute('aria-description'),false)
})

test('only the active pilot organization is shortened across chips, counts and the mobile summary',async t=>{
  const {w,$}=page(t),ui=explorer(w,{entities:true})
  const label='Acme - Digital, S.A.',name=label+suffix
  const company={id:ready.org,name,total:2,markets:1,roles:[],related:[],top:[]}
  const bundle={profile:company,data:{meta:{version:ready.version,built:'2026-01-01'},matches:2,cards:[]}}
  const filters=Object.freeze({...exact,employer:name,country:'ES',q:name,remote:'1'})
  const resize=width=>{w.innerWidth=width;w.dispatchEvent(new w.Event('resize'))}
  const field=$('#find input')
  field.value=name
  await ui.render(filters,bundle)
  const chip=$('#extras [data-type=org]')
  assert.equal(chip.querySelector('.entityEdit').textContent,label)
  assert.equal(chip.querySelector('.entityEdit').getAttribute('aria-label'),'Edit Company · '+name)
  assert.equal(chip.querySelector('.entityRemove').getAttribute('aria-label'),'Remove Company · '+name)
  assert.equal(visibleText($('#found')),'2 remote jobs at '+label)
  assert.equal($('#found').textContent,'2 remote jobs at '+name)
  ui.offerSearchRetry(new w.AbortController(),0,()=>assert.fail('Unexpected retry'),false,{current:'25 km',target:'50 km'})
  assert.ok($('#found button'))
  $('.keepArea').click()
  assert.equal(visibleText($('#found')),'2 remote jobs at '+label)
  assert.equal($('#found').textContent,'2 remote jobs at '+name)
  assert.equal(field.placeholder,'Search jobs at '+label)
  resize(479)
  assert.equal($('#resultPane [data-type=org]'),chip)
  assert.equal($('[data-type=text] .entityEdit').textContent,'Keywords · '+name)
  assert.equal(visibleText($('#sheetScope')),'Spain · '+label+' · '+name)
  assert.equal($('#sheetScope').textContent,'Spain · '+name+' · '+name)
  assert.equal($('#sheetScope').title,$('#sheetScope').textContent)
  assert.equal($('#grip').getAttribute('aria-describedby'),'sheetTotal sheetScope')
  assert.ok($('#sheetScope .countryFlag'))
  assert.equal(field.placeholder,'Search jobs')
  assert.equal(field.getAttribute('aria-description'),'Search jobs at '+name)
  resize(480)
  assert.equal(field.placeholder,'Search jobs at '+label)
  resize(1024)
  assert.equal(field.placeholder,'Search jobs at '+label)
  assert.equal(field.value,name)
  assert.equal($('#extras [data-type=org]'),chip)
  resize(320)
  await ui.render({q:name},bundle)
  assert.equal($('#sheetScope').textContent,name)
  assert.equal(visibleText($('#sheetScope')),name)
  assert.equal($('#found').textContent,'2 job postings')
  assert.equal(field.placeholder,'Job title, company or place')
  assert.equal(field.hasAttribute('aria-description'),false)
})

test('a shared label never merges two organization filters when another chip is removed',async t=>{
  const {w,$,jobs}=page(t),ui=explorer(w,{entities:true})
  const paths=new Set()
  w.innerWidth=390
  for(const [org,name] of [[ready.org,'Acme'+suffix],['b'.repeat(20),'Acme']]){
    const company={id:org,name,total:1,roles:[],related:[],top:[]}
    const data={meta:{version:ready.version,built:'2026-01-01'},matches:1,cards:[]}
    const filters=w.mapConfig.companyLinks.filters({org,name})
    await ui.render({...filters,remote:'1'},{profile:company,data})
    assert.equal($('[data-type=org] .entityEdit').textContent,'Acme')
    assert.equal(visibleText($('#sheetScope')),'Acme')
    assert.equal($('#sheetScope').textContent,name)
    assert.equal($('#find input').placeholder,'Search jobs')
    assert.equal($('#find input').getAttribute('aria-description'),'Search jobs at '+name)
    $('[data-type=mode] .entityRemove').click()
    const submitted=jobs.at(-1).q
    assert.deepEqual(submitted,{org,employer:name,exact:'1'})
    assert.equal(ui.mapKey(submitted),ui.mapKey(ui.orgFilters(company)))
    const url=new URL(ui.mapPath({...submitted,q:''},data,'jobs'),w.location)
    assert.equal(url.searchParams.get('org'),org)
    assert.equal(url.searchParams.get('employer'),name)
    paths.add(url.href)
  }
  assert.equal(paths.size,2)
})

test('public, publisher, inexact and text-only employers retain their original labels on narrow screens',async t=>{
  const name='Acme'+suffix
  for(const [meta,org,exact] of [['',ready.org,'1'],[tags+'<meta name="company-progress">',ready.org,'1'],
    [tags,ready.org,''],[tags,ready.org,'0'],[tags,'','1'],[tags,'','']]){
    const {w,$}=page(t,{meta}),ui=explorer(w,{entities:true})
    w.innerWidth=320
    const company={id:ready.org,name,total:1,roles:[],related:[],top:[]}
    const data={meta:{version:ready.version,built:'2026-01-01'},matches:1,cards:[]}
    await ui.render({org,employer:name,exact,q:name},{profile:company,data})
    assert.equal(visibleText($('#found')),'1 job at '+name)
    assert.equal(visibleText($('#sheetScope')),name+' · '+name)
    assert.equal($('.entityChip:not([data-type=text]) .entityEdit').textContent,name)
    assert.equal($('#find input').placeholder,org?'Search jobs at '+name:'Job title, company or place')
    assert.equal($('#find input').hasAttribute('aria-description'),false)
  }
})

test('the explicit trailing phrase leaves other names and non-pilot views intact',t=>{
  for(const meta of [tags,'',tags.replace('v1','v2'),tags.replace('"1"','"0"'),tags+'<meta name="company-progress">']){
    const ui=explorer(page(t,{meta}).w)
    const names=['Acme - Digital, S.A.','Acme - Ofertas de Empleo','Nuestras ofertas de Empleo',suffix,
      'Acme'+suffix+' S.L.','Acme | Nuestras ofertas de Empleo','Acme - Careers']
    if(meta!==tags)names.push('Acme'+suffix)
    else assert.equal(visibleText(ui.postingLocation({company:'Árbol'+suffix.toLowerCase()},'')),'Árbol')
    for(const company of names)assert.equal(visibleText(ui.postingLocation({company},'')),company)
  }
})

test('one public submission creates a private receipt and a single accessible action for verified jobs',async t=>{
  const {w,$,send,check,records,calls,paths,images,jobs,copies}=page(t,{scope:{remote:'1'}})
  const extra={fresh:true,imported:true,added:true,icon:'c'.repeat(24),country:'GB',city:{id:5},
    preparingProfile:true,boardHost:'private.example',examples:[{title:'Private posting'}],reason:'Private reason'}
  assert.equal(w.mapConfig.companyLinks.lookup,null)
  assert.equal($('.boardAuto'),null)
  assert.equal($('button[type=submit]').textContent,'Share this link →')
  await send(saved({...pending,...extra}))
  assert.equal($('.boardForm').hidden,true)
  assert.equal($('#boardLink').value,'')
  assert.equal($('.boardReply').getAttribute('role'),'status')
  assert.equal($('.boardProgress').dataset.stage,'review')
  assert.equal(w.document.activeElement,$('.boardCheck'))
  assert.equal($('.boardExplore, .boardShare, .boardTrack, .boardSymbol img'),null)
  assert.deepEqual(images,[])
  assert.deepEqual(records(),[{ticket,label:host,expires:w.Date.now()+30*day}])
  await check(status({...ready,...extra}))
  w.mapConfig.companyLinks.opened()
  assert.deepEqual(paths(),[submit,progress])
  for(const request of calls){
    assert.equal(request.method,'POST')
    assert.equal(request.mode,'same-origin')
    assert.equal(request.credentials,'omit')
    assert.equal(request.referrerPolicy,'no-referrer')
    assert.equal(request.cache,'no-store')
    assert.equal(request.redirect,'error')
    assert.deepEqual({...request.headers},{'Content-Type':'application/json'})
  }
  assert.deepEqual(JSON.parse(calls[0].body),{boards:['https://'+host+'/careers']})
  assert.deepEqual(JSON.parse(calls[1].body),{ticket})
  assert.deepEqual(images,[{src:profile.logo,policy:'no-referrer'}])
  assert.equal($('.boardSymbol img.logoInset').alt,'')
  assert.equal($('.boardSymbol').getAttribute('aria-hidden'),'true')
  assert.equal($('.boardCompany').style.getPropertyValue('--company-accent'),profile.accent)
  assert.equal($('.boardReply').textContent.match(/3 jobs/g)?.length,1)
  assert.doesNotMatch($('.boardReply').textContent,/private|your link put|added/i)
  assert.ok(!w.document.body.innerHTML.includes(ticket))
  assert.equal($('.boardLinks a').getAttribute('href'),profile.path)
  const button=$('.boardExplore')
  assert.equal(button.getAttribute('aria-label'),'View 3 jobs at '+ready.name)
  assert.equal(w.document.activeElement,button)
  $('.boardSymbol img').dispatchEvent(new w.Event('error'))
  assert.equal($('.boardSymbol').textContent,'OC')
  assert.equal(w.document.activeElement,button)
  assert.ok($('.boardScope'))
  assert.deepEqual(jobs,[])
  $('.boardShare').click()
  assert.deepEqual(copies,['https://career-ops.org'+profile.path])
  button.click()
  assert.deepEqual(jobs,[{q:exact,tab:'jobs'}])
  assert.deepEqual(paths(),[submit,progress])
  assert.deepEqual(records(),[{ticket,label:host,expires:w.Date.now()+30*day}])
})

for(const outcome of ['saved','unreadable']){
  test('the host API follows '+outcome+' links through checking and verified publication',async t=>{
    t.mock.timers.enable({apis:['setTimeout']})
    const {w,$,send,tick,answers,records,calls,paths,images,jobs}=page(t,{meta:tags+hostApi})
    const checking={...ready,state:'checking',name:'Unconfirmed'}
    await send(response({results:[{status:outcome,progress:checking}]},202))
    assert.equal($('.boardProgress')?.dataset.stage,'checking')
    assert.equal($('.boardDomain').textContent,host)
    assert.equal($('#boardLink').value,'')
    assert.deepEqual(records(),[{ticket,label:host,expires:w.Date.now()+30*day}])
    assert.equal($('.boardExplore, .boardShare, .boardLinks'),null)
    assert.doesNotMatch($('.boardReply').textContent,/Unconfirmed|on the map|listed in|3 jobs/i)
    assert.deepEqual(images,[])
    assert.deepEqual({...calls[0].headers},{'Content-Type':'application/json','X-Career-Ops-Receipt':'1'})
    assert.deepEqual(JSON.parse(calls[0].body),{boards:['https://'+host+'/careers']})
    answers.push(status({ticket,state:'publishing'}),withoutHost(ready))
    await tick(4000)
    assert.equal($('.boardProgress').dataset.stage,'publishing')
    assert.equal($('.boardExplore, .boardLinks'),null)
    assert.equal($('.boardDomain').textContent,host)
    await tick(10000)
    assert.equal($('.boardProgress').dataset.stage,'ready')
    assert.equal($('.boardLinks a').getAttribute('href'),profile.path)
    assert.equal($('.boardExplore').getAttribute('aria-label'),'View 3 jobs at '+ready.name)
    assert.equal(w.document.activeElement,$('.boardExplore'))
    assert.ok(!w.document.body.innerHTML.includes(ticket))
    await tick(120000)
    assert.deepEqual(paths(),[submit,hostProgress,hostProgress])
    for(const request of calls){
      assert.deepEqual([request.method,request.mode,request.cache,request.credentials,request.referrerPolicy,request.redirect],
        ['POST','same-origin','no-store','omit','no-referrer','error'])
    }
    for(const request of calls.slice(1)){
      assert.deepEqual({...request.headers},{'Content-Type':'application/json'})
      assert.deepEqual(JSON.parse(request.body),{ticket})
    }
    assert.deepEqual(jobs,[])
    $('.boardExplore').click()
    assert.deepEqual(jobs,[{q:exact,tab:'jobs'}])
  })
}

test('only the exact host and pilot flags enable the new route, and the local publisher takes precedence',async t=>{
  const json={'Content-Type':'application/json'}
  for(const meta of [hostApi,tags.replace('v1','v2')+hostApi,tags.replace('"1"','"0"')+hostApi]){
    const {send,calls,$}=page(t,{meta})
    await send(saved(ready))
    assert.deepEqual(calls.map(c=>c.path),[submit])
    assert.deepEqual({...calls[0].headers},json)
    assert.equal($('.boardProgress, .boardExplore, .boardHistory'),null)
  }
  for(const meta of [tags,tags+hostApi.replace('host','other')]){
    const {send,check,calls,paths,records,$}=page(t,{meta})
    await send(response({results:[{status:'unreadable',progress:{...pending,state:'checking'}}]},202))
    assert.equal($('.boardReply').dataset.state,'received')
    assert.deepEqual(records(),[])
    $('.boardReply .textLink').click()
    await send(saved(pending))
    await check(status(ready))
    assert.equal($('.boardProgress').dataset.stage,'ready')
    assert.deepEqual(paths(),[submit,submit,progress])
    for(const request of calls)assert.deepEqual({...request.headers},json)
  }
  const {w,$,send,check,paths,calls,records}=page(t,{meta:tags+hostApi+'<meta name="company-progress">'})
  assert.ok($('.boardAuto input'))
  await send(saved({...pending,state:'paused'}))
  await check(status(pending),'.boardProgress button.quiet')
  assert.deepEqual(paths(),['/map/intake/submit',progress])
  assert.deepEqual(JSON.parse(calls[1].body),{ticket,retry:true})
  for(const request of calls)assert.deepEqual({...request.headers},json)
  assert.equal(JSON.parse(w.localStorage.getItem(labKey))[0].ticket,ticket)
  assert.deepEqual(records(),[])
})

test('an absent or invalid host acknowledgement preserves review without inventing a receipt',async t=>{
  t.mock.timers.enable({apis:['setTimeout']})
  const {w,$,send,calls,records,images,tick}=page(t,{meta:tags+hostApi})
  for(const outcome of ['saved','unreadable']){
    for(const value of [undefined,null,{ticket,state:'checking'},...[
      {ticket:ticket.slice(1)},{ticket:ticket+'a'},{ticket:'+'.repeat(32)},{ticket:[ticket]},
      {host:'user@'+host},{host:host+'/private'},{state:'unknown'},{matches:0},{profile:null}
    ].map(patch=>({...ready,...patch}))]){
      const result={status:outcome}
      if(value!==undefined)result.progress=value
      await send(response({results:[result],progress:ready},202))
      assert.equal($('.boardReply').dataset.state,'received')
      assert.match($('.boardReceipt').textContent,/saved for review/i)
      assert.equal($('.boardProgress, .boardLinks, .boardExplore, .boardWait'),null)
      assert.equal(w.document.activeElement,$('.boardCheck'))
      assert.equal($('#boardLink').value,'')
      assert.deepEqual(records(),[])
      await tick()
      $('.boardReply .textLink').click()
    }
  }
  assert.deepEqual(images,[])
  assert.ok(calls.every(request=>request.path===submit&&request.headers['X-Career-Ops-Receipt']==='1'))
})

test('host retries keep the original private ticket and require complete publication evidence',async t=>{
  const {w,$,send,check,calls,paths,images}=page(t,{meta:tags+hostApi,blocked:true})
  await send(response({results:[{status:'unreadable',progress:pending}]},202))
  assert.equal($('.boardProgress').dataset.stage,'review')
  const invalid=[response(null,503),withoutHost({...ready,ticket:'y'.repeat(32)}),
    status({...ready,host:'other.example'}),withoutHost({...ready,state:'unknown'}),
    withoutHost({...ready,matches:0}),withoutHost({...ready,org:''}),withoutHost({...ready,version:''}),
    withoutHost({...ready,profile:{path:'//other.example/profile'}})]
  for(const answer of invalid){
    await check(answer)
    assert.match($('.boardReply').textContent,/without sending the link again/)
    assert.equal($('.boardProgress, .boardExplore, .boardLinks'),null)
    assert.equal(w.document.activeElement,$('.boardCheck'))
    assert.deepEqual(images,[])
  }
  await check(withoutHost({...pending,state:'paused'}))
  assert.equal($('.boardDomain').textContent,host)
  await check(withoutHost(ready))
  assert.equal($('.boardExplore').getAttribute('aria-label'),'View 3 jobs at '+ready.name)
  assert.deepEqual(paths(),[submit,...Array(invalid.length+2).fill(hostProgress)])
  for(const request of calls.slice(1)){
    assert.deepEqual(JSON.parse(request.body),{ticket})
    assert.deepEqual({...request.headers},{'Content-Type':'application/json'})
  }
})

test('a reopened host receipt checks the current edition without replaying a previous publication',async t=>{
  const meta=tags+hostApi
  const first=page(t,{meta})
  const row={status:'unreadable',progress:ready}
  await first.send(response({results:[row,row]}))
  assert.deepEqual(first.records(),[])
  assert.equal(first.$('.boardExplore, .boardLinks'),null)
  await first.send(response({results:[row]}))
  assert.equal(first.$('.boardExplore').getAttribute('aria-label'),'View 3 jobs at '+ready.name)
  first.dialog.close()
  const stored=first.w.localStorage.getItem(key)
  assert.doesNotMatch(stored,/careers|private|Orchid Collective|ready|\/map|current/)
  const {w,$,calls,check,paths,advance,dialog,open}=page(t,{meta,stored})
  assert.deepEqual(paths(),[])
  assert.equal($('.boardRecent bdi').textContent,host)
  await check(withoutHost({...pending,state:'empty'}),'.boardRecent')
  assert.equal($('.boardProgress').dataset.stage,'empty')
  assert.equal($('.boardLinks, .boardExplore, .boardShare'),null)
  assert.equal(w.localStorage.getItem(key),stored)
  dialog.close()
  advance(30*day)
  open()
  assert.equal($('.boardRecent'),null)
  assert.deepEqual(paths(),[hostProgress])
  assert.deepEqual(JSON.parse(calls[0].body),{ticket})
  assert.deepEqual({...calls[0].headers},{'Content-Type':'application/json'})
})

test('a fresh page recovers only by ticket, never by URL, a supplied object or cached company data',async t=>{
  const first=page(t)
  await first.send(saved(ready))
  first.dialog.close()
  const stored=first.w.localStorage.getItem(key)
  assert.doesNotMatch(stored,/careers|private|Orchid Collective|ready|\/map|current/)
  const {w,$,open,dialog,check,paths,jobs}=page(t,{stored})
  dialog.close()
  open({receipt:ready})
  assert.equal($('.boardProgress'),null)
  assert.equal($('.boardRecent bdi').textContent,host)
  assert.deepEqual(paths(),[])
  await check(status({...pending,state:'empty'}),'.boardRecent')
  assert.equal($('.boardProgress').dataset.stage,'empty')
  assert.equal($('.boardLinks, .boardExplore, .boardShare'),null)
  assert.equal(w.document.activeElement,$('.boardCheck'))
  await check(status({...ready,matches:1,countries:0,profile:{path:'/map/company/new-orchid'}}))
  assert.equal($('.boardExplore').textContent,'View 1 job →')
  assert.equal($('.boardSymbol img'),null)
  assert.equal($('.boardLinks a').getAttribute('href'),'/map/company/new-orchid')
  assert.deepEqual(jobs,[])
  assert.deepEqual(paths(),[progress,progress])
})

test('a job published after 34 seconds is visible on the fourth check without a second submission',async t=>{
  t.mock.timers.enable({apis:['setTimeout']})
  const {w,$,send,tick,answers,calls,paths,images}=page(t)
  await send(saved({...pending,state:'queued'}))
  for(const [i,state] of ['finding','checking','publishing','ready'].entries()){
    answers.push(state==='ready'?withoutHost(ready):status({ticket,state}))
    await tick(i===0?3999:9999)
    assert.equal(calls.length,i+1)
    assert.equal($('.boardLinks, .boardExplore'),null)
    assert.deepEqual(images,[])
    await tick(1)
    assert.equal($('.boardProgress').dataset.stage,state)
    if(state==='publishing'){
      assert.equal($('.boardCompany strong').textContent,'Waiting for the next map update')
      assert.ok($('.boardCheck'))
    }
  }
  assert.equal(w.document.activeElement,$('.boardExplore'))
  assert.equal($('.boardLinks a').getAttribute('href'),profile.path)
  await tick(120000)
  assert.deepEqual(paths(),[submit,progress,progress,progress,progress])
  assert.deepEqual(calls.slice(1).map(c=>c.at),[4000,14000,24000,34000])
})

test('slow reads stay ten seconds apart through the final check at 114 seconds',async t=>{
  t.mock.timers.enable({apis:['setTimeout']})
  const {w,$,send,tick,answers,calls,visible}=page(t)
  await send(saved({...pending,state:'indexing'}))
  for(let i=0;i<12;i++){
    const wait=Promise.withResolvers()
    answers.push(wait.promise)
    // Let each reply arrive just before the eight-second timeout.
    await tick(i===0?4000:2001)
    assert.equal(calls.length,i+2)
    const current=calls.at(-1)
    assert.equal(current.at,4000+i*10000)
    assert.equal(current.path,progress)
    assert.deepEqual(JSON.parse(current.body),{ticket})
    visible(true)
    await tick(7999)
    assert.equal(current.signal.aborted,false)
    assert.equal(calls.length,i+2)
    assert.equal($('.boardExplore'),null)
    wait.resolve(i===11?withoutHost(ready):status({ticket,state:i<3?'mapping':'publishing'}))
    await flush()
  }
  assert.equal(w.document.activeElement,$('.boardExplore'))
  await tick(120000)
  assert.equal(calls.length,13)
})

test('manual checks during replication and after an outage do not replenish the open receipt',async t=>{
  t.mock.timers.enable({apis:['setTimeout']})
  const {w,$,send,check,tick,answers,calls,visible,dialog,open}=page(t)
  const publishing=()=>status({ticket,state:'publishing'})
  await send(saved({...pending,state:'publishing'}))
  answers.push(response(null,503))
  await tick(4000)
  assert.match($('.boardReply').textContent,/Check again/)
  await check(publishing())
  assert.equal(w.document.activeElement,$('.boardCheck'))
  await check(publishing())
  assert.equal(calls.length,4)
  for(let i=1;i<12;i++){
    answers.push(publishing())
    await tick(9999)
    assert.equal(calls.length,i+3)
    await tick(1)
    assert.equal(calls.at(-1).at,4000+i*10000)
  }
  assert.match($('.boardReason').textContent,/Automatic checks have stopped/)
  await check(status({ticket,state:'checking'}))
  visible(false)
  visible(true)
  await tick(120000)
  assert.equal(calls.length,16)
  assert.equal(w.document.activeElement,$('.boardCheck'))
  dialog.close()
  open()
  await check(publishing(),'.boardRecent')
  answers.push(withoutHost(ready))
  await tick(4000)
  assert.equal(w.document.activeElement,$('.boardExplore'))
  assert.equal(calls.length,18)
  for(const c of calls.slice(1))assert.deepEqual(JSON.parse(c.body),{ticket})
})

test('a hidden tab cancels an active read and only one overdue check runs on return',async t=>{
  t.mock.timers.enable({apis:['setTimeout']})
  const {$,send,tick,answers,calls,visible,dialog}=page(t)
  await send(saved({...pending,state:'checking'}))
  const wait=Promise.withResolvers()
  answers.push(wait.promise)
  await tick(1000)
  visible(false)
  visible(true)
  await tick(2999)
  assert.equal(calls.length,1)
  await tick(1)
  visible(false)
  assert.equal(calls[1].signal.aborted,true)
  await tick(90000)
  assert.equal(calls.length,2)
  answers.push(status({ticket,state:'indexing'}))
  visible(true)
  await flush()
  wait.resolve(withoutHost(ready))
  await flush()
  assert.equal($('.boardProgress').dataset.stage,'indexing')
  assert.equal($('.boardExplore'),null)
  for(let i=0;i<20;i++){visible(false);visible(true)}
  await tick(9999)
  assert.equal(calls.length,3)
  answers.push(status({ticket,state:'publishing'}))
  await tick(1)
  assert.equal($('.boardProgress').dataset.stage,'publishing')
  dialog.close()
  visible(false)
  visible(true)
  await tick(120000)
  assert.deepEqual(calls.map(c=>c.at),[0,4000,94000,104000])
})

test('cancelling the twelfth read leaves manual recovery without a thirteenth automatic request',async t=>{
  t.mock.timers.enable({apis:['setTimeout']})
  const {w,$,send,tick,answers,calls,visible,check}=page(t)
  await send(saved({...pending,state:'indexing'}))
  for(let i=0;i<11;i++){
    answers.push(status({ticket,state:'indexing'}))
    await tick(i===0?4000:10000)
  }
  const wait=Promise.withResolvers()
  answers.push(wait.promise)
  await tick(10000)
  visible(false)
  assert.equal(calls.at(-1).signal.aborted,true)
  wait.resolve(withoutHost(ready))
  await flush()
  visible(true)
  await tick(120000)
  assert.equal(calls.length,13)
  assert.equal($('.boardExplore'),null)
  assert.match($('.boardReason').textContent,/Automatic checks have stopped/)
  await check(withoutHost(ready))
  assert.equal(calls.length,14)
  assert.equal(w.document.activeElement,$('.boardExplore'))
})

test('visibility changes and alternating stages share one finite budget, then require a fresh gesture',async t=>{
  t.mock.timers.enable({apis:['setTimeout']})
  const {w,$,send,check,paths,visible,tick,answers,calls}=page(t)
  visible(false)
  await send(saved({...pending,state:'queued'}))
  await tick()
  assert.deepEqual(paths(),[submit])
  const phases=['finding','checking','branding','mapping','indexing','indexing']
  for(const [i,state] of [...phases,...phases].entries()){
    answers.push(status({...pending,state}))
    if(i===0||i===3){
      visible(true)
      visible(true)
      await flush()
    }else await tick(10000)
    assert.equal($('.boardProgress').dataset.stage,state)
    assert.equal($('.boardExplore, .boardTrack, .boardLinks'),null)
    if(i===2){
      visible(false)
      await tick()
    }
    assert.equal(calls.length,i+2)
  }
  assert.equal(w.document.activeElement,$('.boardCheck'))
  assert.match($('.boardReason').textContent,/Automatic checks have stopped/)
  visible(false)
  visible(true)
  await tick()
  assert.equal(calls.length,13)
  await check(status(ready))
  assert.equal(w.document.activeElement,$('.boardExplore'))
  assert.equal(calls.length,14)
  for(const c of calls.slice(1))assert.deepEqual(JSON.parse(c.body),{ticket})
})

test('review, empty, pause and exclusion never auto-poll or claim a match',async t=>{
  t.mock.timers.enable({apis:['setTimeout']})
  const {w,$,send,check,paths,visible,tick,calls,images}=page(t)
  await send(saved(pending))
  for(const state of ['review','empty','paused','excluded']){
    await check(status({...ready,state,found:true,added:true,imported:true,fresh:true}))
    assert.equal($('.boardProgress').dataset.stage,state)
    assert.equal($('.boardLinks, .boardExplore, .boardTrack, [aria-current]'),null)
    assert.doesNotMatch($('.boardProgress').textContent,/Orchid Collective|3 jobs|on the map|resume check/i)
    assert.deepEqual(JSON.parse(calls.at(-1).body),{ticket})
    const before=paths()
    visible(false)
    visible(true)
    await tick()
    assert.deepEqual(paths(),before)
  }
  assert.equal($('.boardCheck'),null)
  assert.deepEqual(images,[])
  $('.boardAnother').click()
  assert.equal(w.document.activeElement,$('#boardLink'))
  assert.equal($('#boardLink').value,'')
  assert.equal($('button[type=submit]').disabled,true)
  assert.deepEqual(paths(),[submit,...Array(4).fill(progress)])
})

test('an outage, timeout or mismatched response can be retried in place even without device storage',async t=>{
  t.mock.timers.enable({apis:['setTimeout']})
  const {w,$,send,check,paths,visible,tick,calls,images}=page(t,{blocked:true})
  await send(saved(pending))
  assert.match($('.boardTip').textContent,/Keep this window open/)
  const wait=Promise.withResolvers()
  await check(wait.promise)
  assert.equal($('.boardReply').getAttribute('aria-busy'),'true')
  assert.equal(w.document.activeElement,$('.boardReply'))
  await tick(8100)
  assert.equal(calls[1].signal.aborted,true)
  wait.resolve(status(ready))
  await flush()
  for(const answer of [null,new TypeError('Offline'),response(null,503),response(null,429),response(null,404),
    {ok:true,json:async()=>{throw new SyntaxError()}},status(null),response({paused:true,progress:ready}),
    status({...ready,ticket:'x'.repeat(32)})]){
    if(answer)await check(answer)
    assert.match($('.boardReply').textContent,/Check again/)
    assert.equal($('.boardReply').hasAttribute('aria-busy'),false)
    assert.equal($('.boardForm').hidden,true)
    assert.equal($('.boardLinks, .boardExplore'),null)
    assert.equal(w.document.activeElement,$('.boardCheck'))
    const before=paths()
    visible(false)
    visible(true)
    await tick()
    assert.deepEqual(paths(),before)
  }
  assert.deepEqual(images,[])
  await check(status(ready))
  assert.equal(w.document.activeElement,$('.boardExplore'))
  assert.equal(paths().filter(p=>p===submit).length,1)
  for(const c of calls.slice(1))assert.deepEqual(JSON.parse(c.body),{ticket})
})

test('leaving a pending check discards late results, including after reusing the native dialog',async t=>{
  t.mock.timers.enable({apis:['setTimeout']})
  for(const mode of ['close','replace','another']){
    const {w,$,send,paths,open,dialog,tick,answers,calls,images,records}=page(t)
    await send(saved({...pending,state:'checking'}))
    const wait=Promise.withResolvers()
    answers.push(wait.promise)
    await tick()
    if(mode==='another')$('.boardAnother').click()
    else{
      if(mode==='close')dialog.close()
      open()
    }
    if(mode!=='replace')assert.equal(calls.at(-1).signal.aborted,true)
    $('#boardLink').focus()
    wait.resolve(status(ready))
    await flush()
    await tick()
    assert.equal($('.boardReply').textContent,'')
    assert.equal(w.document.activeElement,$('#boardLink'))
    assert.deepEqual(images,[])
    assert.deepEqual(paths(),[submit,progress])
    assert.equal(records().length,1)
  }
})

test('a late progress update preserves a deliberate move to another action',async t=>{
  t.mock.timers.enable({apis:['setTimeout']})
  for(const target of ['.boardAnother','#dismiss']){
    const {w,$,send,answers,tick}=page(t)
    await send(saved({...pending,state:'indexing'}))
    $(target).focus()
    answers.push(status(ready))
    await tick()
    assert.equal($('.boardLinks a').getAttribute('href'),profile.path)
    assert.equal(w.document.activeElement,$(target))
  }
})

test('only a single saved result can acknowledge verified jobs',async t=>{
  const {w,$,send,records,calls,images,dialog,open}=page(t)
  const row={status:'saved',progress:ready}
  for(const body of [{results:[row,row]},{results:{0:row}},{paused:true,results:[row]},
    {results:[{...row,status:'not_accepted'}]},{results:[{...row,status:'unknown'}]},
    {results:[{...row,status:'known',name:ticket}]}]){
    await send(response(body))
    assert.equal($('.boardProgress, .boardCheck, .boardLinks'),null)
    assert.doesNotMatch($('.boardReply').textContent,/already on the map/)
    dialog.close()
    open()
  }
  for(const bad of [{ticket:ticket.slice(1)},{ticket:ticket+'a'},{ticket:'='.repeat(32)},{ticket:[ticket]},
    {host:''},{host:host+'/private'},{host:'https://'+host},{host:'user@'+host},{host:'localhost'},
    {host:'127.0.0.1'},{host:ticket+'.example'},{host:[host]},{state:'unknown'},{state:['ready']}]){
    await send(saved({...ready,...bad}))
    assert.equal($('.boardReply').dataset.state,'received')
    assert.equal($('.boardProgress, .boardRecent, .boardLinks'),null)
    assert.equal(w.document.activeElement,$('.boardCheck'))
    $('.boardReply .textLink').click()
  }
  assert.deepEqual(records(),[])
  assert.deepEqual(images,[])
  assert.ok(calls.every(c=>c.path===submit))
})

test('ready needs an exact employer, a positive count, a local profile and an edition',async t=>{
  const {w,$,send,check,calls,images,records}=page(t)
  await send(saved(pending))
  const before=records()
  const paths=['//other.example/map/company/other',profile.path+'?query=private',profile.path+'#private',
    '/map/company/../other','/map/company/'+ticket,'/map/intake/lookup',[profile.path]]
  for(const bad of [{matches:0},{matches:-1},{matches:'3'},{matches:1.5},{matches:Number.MAX_SAFE_INTEGER+1},
    {countries:-1},{countries:null},{countries:'2'},{org:undefined},{org:[ready.org]},{org:'a'.repeat(19)},
    {name:' '},{name:'Bad\nname'},{name:'A <b>name</b>'},{name:'https://other.example'},{name:ticket},
    {version:null},{version:1},{version:['current']},{version:' '},{version:'v2\n'},{profile:null},
    ...paths.map(path=>({profile:{...profile,path}}))]){
    await check(status({...ready,...bad}))
    assert.equal($('.boardExplore, .boardShare, .boardLinks, .boardScope'),null)
    assert.equal(w.document.activeElement,$('.boardCheck'))
    assert.deepEqual(records(),before)
  }
  const invalidArt={...profile,logo:'/map/intake/'+'a'.repeat(24)+'.webp',inset:'true',
    accent:'url(https://other.example)',index:'https://other.example',icon:'d'.repeat(24)}
  await check(status({...ready,profile:invalidArt}))
  assert.deepEqual(images,[])
  assert.equal($('.boardSymbol').textContent,'OC')
  assert.equal($('.boardCompany').style.getPropertyValue('--company-accent'),'')
  assert.equal($('.boardLinks a').getAttribute('href'),profile.path)
  assert.equal(calls.filter(c=>c.path===submit).length,1)
  assert.ok(calls.slice(1).every(c=>c.path===progress))
})

test('expiry, invalid local records and clearing the last four never touch publisher history',async t=>{
  const row={ticket,label:host,expires:Date.now()+day}
  const stored=JSON.stringify([{...row,expires:0},{...row,expires:'9999999999999'},{...row,expires:Date.now()+31*day},
    {...row,label:host+'/private'},{...row,label:[host]},{...row,ticket:'short'},{...row,owner:true},null])
  const {w,$,send,records,advance,paths,dialog,open,check}=page(t,{stored})
  const lab=JSON.stringify([row])
  w.localStorage.setItem(labKey,lab)
  assert.deepEqual(records(),[])
  assert.equal($('.boardRecent'),null)
  const tickets=Array.from('abcde',c=>c.repeat(32))
  for(const id of tickets){
    await send(saved({...pending,ticket:id}))
    $('.boardAnother').click()
  }
  assert.deepEqual(records().map(r=>r.ticket),tickets.slice(1).reverse())
  assert.equal(w.document.querySelectorAll('.boardRecent').length,4)
  const expires=records()[0].expires
  advance(29*day)
  await check(status({...ready,ticket:tickets.at(-1)}),'.boardRecent')
  assert.equal(records()[0].expires,expires)
  dialog.close()
  advance(day)
  open()
  assert.equal($('.boardRecent'),null)
  assert.equal(w.localStorage.getItem(key),null)
  assert.deepEqual(paths(),[...Array(5).fill(submit),progress])
  await send(saved(pending))
  $('.boardAnother').click()
  $('.boardHistory header button').click()
  assert.equal(w.document.activeElement,$('#boardLink'))
  assert.equal($('.boardRecent'),null)
  assert.equal(w.localStorage.getItem(key),null)
  assert.equal(w.localStorage.getItem(labKey),lab)
})

test('the history header stays in flow instead of placing Clear over the dialog close control',t=>{
  const stored=JSON.stringify([{ticket,label:host,expires:Date.now()+day}])
  const {w,$}=page(t,{stored})
  const style=w.document.createElement('style')
  style.textContent=readFileSync('public/style.css','utf8')
  w.document.head.append(style)
  const section=$('.boardHistory'),header=section.querySelector('header'),clear=header.querySelector('button')
  assert.equal(w.document.getElementById(section.getAttribute('aria-labelledby')).textContent,'Recent submissions')
  assert.match(clear.getAttribute('aria-label'),/Clear company receipts/)
  for(const mode of ['','exploring','exploring shortKeyboard']){
    w.document.body.className=mode
    assert.equal(w.getComputedStyle(header).position,'static')
    assert.equal(w.getComputedStyle(header).display,'flex')
    assert.equal(w.getComputedStyle(clear).minWidth,'44px')
    assert.equal(w.getComputedStyle(clear).minHeight,'44px')
  }
})

test('tickets reflected in valid-looking paths, artwork and restored filters never reach public actions',async t=>{
  const id='a'.repeat(32)
  const logo='/map-assets/'+'c'.repeat(24)+'-initials.webp'
  const reflected='c'.repeat(24)+'-initial'
  const {w,$,send,check,images,reloads,copies}=page(t,{scope:{q:'designer '+reflected},version:'previous'})
  await send(saved({...pending,ticket:id}))
  await check(status({...ready,ticket:id,profile:{path:'/map/company/'+id}}))
  assert.equal($('.boardExplore, .boardLinks'),null)
  $('.boardAnother').click()
  await send(saved({...ready,ticket:reflected,profile:{...profile,logo}}))
  assert.equal($('.boardScope'),null)
  assert.ok(!w.document.body.innerHTML.includes(reflected))
  assert.deepEqual(images,[])
  $('.boardShare').click()
  assert.deepEqual(copies,['https://career-ops.org'+profile.path])
  $('.boardExplore').click()
  assert.equal(w.location.pathname,'/map')
  assert.equal(w.location.search,'?edition='+ready.version)
  assert.deepEqual(Object.fromEntries(new URLSearchParams(reloads[0].slice(9))),{...exact,view:'jobs'})
})

test('a ticket is never accepted as a public edition for a catalog jump',async t=>{
  const {w,$,send,records,reloads}=page(t,{meta:tags+hostApi,version:'previous'})
  await send(saved({...ready,version:'edition-'+ticket}))
  assert.equal($('.boardExplore, .boardShare, .boardLinks'),null)
  assert.deepEqual(records(),[])
  assert.deepEqual(reloads,[])
  assert.ok(!w.location.href.includes(ticket))
})

test('a changed directory reopens the current employer with user filters only by explicit choice',async t=>{
  const scope={q:'Node.js',remote:'1'}
  const {w,$,send,paths,jobs,reloads}=page(t,{scope:{...scope,job:'8',v:'prior',ticket:'private',user:'private'}})
  const index='/map-assets/'+'b'.repeat(24)+'-companies.json'
  await send(saved({...ready,profile:{...profile,index}}))
  assert.deepEqual(reloads,[])
  assert.deepEqual(jobs,[])
  assert.equal(w.document.activeElement,$('.boardExplore'))
  $('.boardScope').click()
  assert.equal(reloads.length,1)
  assert.equal(w.location.search,'?edition='+ready.version)
  assert.deepEqual(Object.fromEntries(new URLSearchParams(reloads[0].slice(9))),{...scope,...exact,view:'jobs'})
  assert.deepEqual(paths(),[submit])
})

test('a late acknowledgement after a timeout or close cannot save a receipt or trigger a second send',async t=>{
  t.mock.timers.enable({apis:['setTimeout']})
  for(const close of [false,true]){
    const {w,$,send,tick,calls,dialog,records,images}=page(t)
    const wait=Promise.withResolvers()
    await send(wait.promise)
    assert.equal($('.boardForm').getAttribute('aria-busy'),'true')
    assert.equal($('button[type=submit]').disabled,true)
    if(close)dialog.close()
    else await tick(10100)
    assert.equal(calls[0].signal.aborted,true)
    wait.resolve(saved(ready))
    await flush()
    await tick()
    assert.equal($('.boardForm').hasAttribute('aria-busy'),false)
    assert.equal($('.boardProgress'),null)
    assert.deepEqual(records(),[])
    assert.deepEqual(images,[])
    assert.equal(calls.length,1)
    if(!close){
      assert.match($('.boardReply').textContent,/couldn’t confirm/)
      assert.equal($('#boardLink').value,'https://'+host+'/careers')
      assert.equal($('button[type=submit]').disabled,false)
    }else assert.equal(w.document.querySelector('.boardReply').textContent,'')
  }
})

test('a late status cannot restore history cleared in another tab or extend an expired selection',async t=>{
  t.mock.timers.enable({apis:['setTimeout']})
  const {w,$,send,records,answers,tick,paths,advance}=page(t)
  await send(saved({...pending,state:'checking'}))
  assert.equal(records().length,1)
  w.localStorage.removeItem(key)
  answers.push(status(ready))
  await tick()
  assert.equal($('.boardLinks a').getAttribute('href'),profile.path)
  $('.boardAnother').click()
  assert.deepEqual(records(),[])
  assert.equal($('.boardRecent'),null)
  await send(saved(pending))
  $('.boardAnother').click()
  advance(30*day)
  $('.boardRecent').click()
  await flush()
  assert.equal($('.boardRecent'),null)
  assert.equal(w.document.activeElement,$('#boardLink'))
  assert.deepEqual(paths(),[submit,progress,submit])
})

test('an unreadable website can have a review receipt without promising listings or polling',async t=>{
  t.mock.timers.enable({apis:['setTimeout']})
  const {w,$,send,check,tick,records,paths,calls,images}=page(t)
  await send(response({results:[{status:'unreadable',progress:{...ready,state:'review'}}]},202))
  assert.deepEqual(records(),[{ticket,label:host,expires:w.Date.now()+30*day}])
  assert.equal($('#boardLink').value,'')
  assert.equal($('.boardProgress').dataset.stage,'review')
  assert.equal($('.boardCompany strong').textContent,'Saved for review')
  assert.equal(w.document.activeElement,$('.boardCheck'))
  await tick()
  assert.deepEqual(paths(),[submit])
  await check(status({ticket,state:'review',name:'Unverified',boardHost:'other.example'}))
  assert.equal($('.boardDomain').textContent,host)
  assert.equal($('.boardReply').getAttribute('role'),'status')
  assert.doesNotMatch($('.boardReply').textContent,/unverified|other\.example|will|we’ll|jobs|listed|on the map/i)
  assert.equal($('.boardExplore, .boardShare, .boardTrack, .boardLinks'),null)
  assert.deepEqual(images,[])
  assert.deepEqual(paths(),[submit,progress])
  assert.deepEqual(JSON.parse(calls[1].body),{ticket})
})

test('without storage a hostless poll, failure, retry and confirmation keep the same receipt',async t=>{
  t.mock.timers.enable({apis:['setTimeout']})
  const {w,$,send,answers,check,tick,paths,calls,jobs}=page(t,{blocked:true})
  await send(saved({...pending,state:'queued'}))
  answers.push(status({ticket,state:'checking'}))
  await tick()
  assert.equal($('.boardProgress')?.dataset.stage,'checking')
  assert.equal($('.boardDomain').textContent,host)
  answers.push(response(null,503))
  await tick()
  assert.match($('.boardReply').textContent,/Check again/)
  await check(status({ticket,state:'paused'}))
  assert.equal($('.boardDomain').textContent,host)
  assert.match($('.boardTip').textContent,/Keep this window open/)
  await check(withoutHost(ready))
  assert.equal($('.boardCompany bdi').textContent,ready.name)
  assert.equal($('.boardLinks a').getAttribute('href'),profile.path)
  assert.equal(w.document.activeElement,$('.boardExplore'))
  $('.boardExplore').click()
  assert.deepEqual(jobs,[{q:exact,tab:'jobs'}])
  assert.deepEqual(paths(),[submit,progress,progress,progress,progress])
  for(const c of calls.slice(1))assert.deepEqual(JSON.parse(c.body),{ticket})
})

test('a reopened history row supplies only its own label even if storage disappears mid-read',async t=>{
  const other={ticket:'b'.repeat(32),label:'other.example',expires:Date.now()+day}
  const stored=JSON.stringify([other,{ticket,label:host,expires:other.expires}])
  const {w,$,check,calls,paths,records}=page(t,{stored})
  const wait=Promise.withResolvers()
  $('#boardLink').value='draft.example/private'
  await check(wait.promise,'.boardRecent:last-child')
  w.localStorage.removeItem(key)
  wait.resolve(status({ticket,state:'review'}))
  await flush()
  assert.equal($('.boardDomain')?.textContent,host)
  assert.doesNotMatch($('.boardReply').textContent,/other\.example|draft|private/)
  await check(status({ticket:other.ticket,state:'review'}))
  assert.equal($('.boardProgress'),null)
  assert.match($('.boardReply').textContent,/Check again/)
  await check(status({ticket,state:'empty'}))
  assert.equal($('.boardDomain').textContent,host)
  assert.deepEqual(records(),[])
  assert.deepEqual(paths(),[progress,progress,progress])
  for(const c of calls)assert.deepEqual(JSON.parse(c.body),{ticket})
})

test('a local label cannot repair a missing initial host or turn an unreadable link into a match',async t=>{
  const rows=[{ticket,label:'previous.example',expires:Date.now()+day}]
  const {w,$,send,images,paths,records}=page(t,{stored:JSON.stringify(rows)})
  const partial={ticket,state:'review'}
  for(const row of [{status:'saved',progress:partial},{status:'unreadable',progress:partial},
    {status:'unreadable',progress:{...pending,host:host+'/private'}},{status:'unreadable',progress:ready}]){
    await send(response({results:[row]}))
    assert.equal($('.boardReply').dataset.state,'received')
    assert.equal($('.boardHost').textContent,host)
    assert.equal($('.boardProgress, .boardExplore, .boardLinks'),null)
    assert.equal(w.document.activeElement,$('.boardCheck'))
    assert.deepEqual(records(),rows)
    $('.boardReply .textLink').click()
  }
  assert.deepEqual(paths(),Array(4).fill(submit))
  assert.deepEqual(images,[])
})

test('a fallback label never masks an invalid host, unknown state or incomplete publication proof',async t=>{
  const {w,$,send,check,images,records,calls}=page(t)
  await send(saved(pending))
  const before=records()
  for(const answer of [null,'','https://other.example','user@other.example',host+'/private',ticket+'.example',[host],42]
    .map(host=>status({...ready,host})).concat([
      withoutHost({...ready,state:'unexpected'}),withoutHost({...ready,matches:0}),withoutHost({...ready,org:null}),
      withoutHost({...ready,version:''}),withoutHost({...ready,profile:{path:'//other.example/profile'}})
    ])){
    await check(answer)
    assert.equal($('.boardProgress, .boardExplore, .boardLinks'),null)
    assert.equal(w.document.activeElement,$('.boardCheck'))
    assert.match($('.boardReply').textContent,/Check again/)
    assert.deepEqual(records(),before)
  }
  assert.deepEqual(images,[])
  await check(withoutHost(pending))
  assert.equal($('.boardDomain').textContent,host)
  for(const c of calls.slice(1))assert.deepEqual(JSON.parse(c.body),{ticket})
})

test('a valid legacy host stays local to the same ticket when the next check omits it',async t=>{
  const {$,send,check,calls}=page(t,{blocked:true})
  const other={ticket:'y'.repeat(32),host:'other.example',state:'review'}
  await send(saved(pending))
  await check(status({...pending,host:'careers.example'}))
  await check(withoutHost(pending))
  assert.equal($('.boardDomain').textContent,'careers.example')
  $('.boardAnother').click()
  await send(saved(other),other.host)
  await check(withoutHost(pending))
  assert.equal($('.boardProgress'),null)
  await check(withoutHost(other))
  assert.equal($('.boardDomain').textContent,other.host)
  assert.deepEqual(calls.filter(c=>c.path===progress).map(c=>JSON.parse(c.body)),
    [{ticket},{ticket},{ticket:other.ticket},{ticket:other.ticket}])
})
