// All user-facing environments submit to the same route. Intercept fetch in
// automated tests so a synthetic fixture cannot enter the employer registry.
import {readFileSync as read} from 'node:fs'
import {setImmediate as flush} from 'node:timers/promises'
import {JSDOM} from 'jsdom'
import assert from 'node:assert/strict'
import test from 'node:test'
const script=read('public/intake.js','utf8')

function form(t,origin='https://career-ops.org',res,tracking=false){
  const w=new JSDOM('<a data-add-board href="/guide">Add a company</a><dialog><div></div></dialog>',
    {url:origin+'/map',runScripts:'outside-only'}).window
  t.after(()=>w.close())
  if(tracking)w.document.head.innerHTML='<meta name="company-progress">'
  const calls=[],jobs=[]
  const $=q=>w.document.querySelector(q)
  const node=(tag,text,cls='')=>Object.assign(w.document.createElement(tag),{textContent:text,className:cls})
  Object.assign(w,{mapConfig:{api:origin},contents:$('div'),dialog:$('dialog'),panel(){},node,controlIcon:()=>node('i',''),
    action:(s,onclick,cls)=>Object.assign(node('button',s,cls),{onclick}),external:(s,href)=>Object.assign(node('a',s),{href}),
    explore:(q,tab)=>jobs.push({q,tab}),
    fetch:async (url,options)=>{
      calls.push({url,...options})
      if(typeof res==='function')return res(url,options)
      return res??{ok:true,json:async()=>({results:[{status:'known',name:'Sample <em>name</em>'}]})}
    }})
  w.dialog.close=()=>w.dialog.dispatchEvent(new w.Event('close'))
  w.eval(script)
  $('[data-add-board]').click()
  function type(value){
    $('input').value=value
    $('input').dispatchEvent(new w.Event('input'))
    return $('output').textContent.replace(/^Link to share · /,'')
  }
  return {$,type,calls,jobs,w}
}

test('recognized jobs yield the public board only and never share on paste',t=>{
  const {type,calls,$}=form(t)
  for(const [input,board] of [
    ['http://boards.greenhouse.io/Foo/jobs/12?email=fixture@example.org','job-boards.greenhouse.io/Foo'],
    ['https://job-boards.eu.greenhouse.io/embed/job_app?for=demo&token=secret','job-boards.eu.greenhouse.io/demo'],
    ['jobs.eu.lever.co/Space/123#fragment','jobs.eu.lever.co/Space'],
    ['https://jobs.ashbyhq.com/Space/123?utm=invalid','jobs.ashbyhq.com/Space'],
    ['https://jobs.smartrecruiters.com/Foo/123','careers.smartrecruiters.com/Foo'],
    ['https://foo.wd3.myworkdayjobs.com/en-GB/External/job/Spain/123','foo.wd3.myworkdayjobs.com/External'],
    ['https://wd3.myworkdaysite.com/en-GB/recruiting/Foo/Careers/job/United-States','wd3.myworkdaysite.com/recruiting/foo/Careers'],
    ['https://acme.jobs.personio.de/job/22','acme.jobs.personio.de'],
    ['https://boards-api.greenhouse.io/v1/boards/Space/jobs/1','job-boards.greenhouse.io/Space'],
    ['https://careers.example.com/jobs/123?x=private#what','careers.example.com/jobs/123']
  ])assert.equal(type(input),'https://'+board)
  for(const value of ['','not a link','person@example.org','https://user:pass@example.org',
    'mailto:test@example.org','file:///jobs','https://example.org/token/123','http://localhost:3000/',
    'https://example.org/jane%40example.org','https://example.org/'+('a'.repeat(301))]){
    type(value)
    assert($('button').disabled,value)
  }
  assert.equal(calls.length,0)
})
test('one submission confirms only the careers page and waits for an exact job search',async t=>{
  const {type,calls,jobs,$}=form(t)
  type('jobs.lever.co/Hello/id?email=fixture@example.org#abc')
  $('button').click()
  $('button').click()
  await flush()
  assert.equal(calls.length,1)
  const [send]=calls
  assert.equal(send.url,'/api/v1/companies')
  assert.equal(send.method,'POST')
  assert.equal(send.credentials,'omit')
  assert.equal(send.referrerPolicy,'no-referrer')
  assert.equal(send.redirect,'error')
  assert.deepEqual(JSON.parse(send.body),{boards:['https://jobs.lever.co/Hello']})
  assert.equal($('.boardReceipt').textContent,'Good news! We already have the careers page for Sample <em>name</em>.')
  assert.equal($('.boardReply em, .boardHost'),null)
  assert.doesNotMatch($('.boardReply').textContent,/already on the map|See its jobs|lever\.co|https?:|\d/)
  assert.equal($('#boardLink').value,'')
  assert.equal(jobs.length,0)
  const search=$('.boardReply .primary')
  assert.equal(search.textContent,'Search for jobs →')
  search.click()
  await flush()
  assert.equal(calls.length,1)
  assert.equal(jobs.length,1)
  assert.deepEqual({...jobs[0].q},{employer:'Sample <em>name</em>',exact:'1'})
  assert.equal(jobs[0].tab,'jobs')
})
test('unreadable, saved, paused and rate-limited replies never retry automatically',async t=>{
  for(const [value,pattern] of [
    [{paused:true},/couldn’t confirm/],[{results:[{status:'saved'}]},/saved for review/],
    [{results:[{status:'unreadable'}]},/saved for review/],[{results:[{status:'not_accepted'}]},/isn’t eligible/],
    [null,/Too many requests/]
  ]){
    const {type,calls,$}=form(t,undefined,{ok:!!value,status:value?200:429,json:async()=>value})
    type('https://work.example.org/hiring?q=name#tracking')
    $('button').click()
    await flush()
    assert.equal(calls.length,1)
    assert.equal(calls[0].body,'{"boards":["https://work.example.org/hiring"]}')
    assert.match($('.boardReply').textContent,pattern)
    assert($('a[href*="add-your-company"]'))
  }
})
test('the Mac, Tailscale and the public site offer the same Vercel journey',async t=>{
  for(const origin of ['http://127.0.0.1:3306','http://test.example.ts.net:3307','https://career-ops.org']){
    const {type,calls,jobs,$}=form(t,origin,{ok:true,json:async()=>({results:[{status:'known',name:'Vercel'}]})})
    const board='https://job-boards.greenhouse.io/vercel'
    assert.equal(type(board),'','Do not repeat an unchanged address')
    assert.equal(calls.length,0)
    assert.equal($('form button').textContent,'Share this link →')
    $('form button').click()
    await flush()
    assert.equal(calls.length,1)
    assert.equal(calls[0].url,'/api/v1/companies')
    assert.deepEqual(JSON.parse(calls[0].body),{boards:[board]})
    assert.equal($('.boardReceipt').textContent,'Good news! We already have the careers page for Vercel.')
    assert($('form').hidden)
    $('.boardReply button').click()
    assert.equal(jobs[0].q.employer,'Vercel')
    assert.equal(jobs[0].q.exact,'1')
  }
})
test('a saved receipt allows another submission only after a new gesture',async t=>{
  const {type,calls,$}=form(t,'http://127.0.0.1:3306',{ok:true,json:async()=>({results:[{status:'saved'}]})})
  type('jobs.lever.co/Foo')
  $('form button').click()
  await flush()
  assert($('form').hidden)
  $('.boardReply button').click()
  assert(!$('form').hidden)
  assert.equal($('input').value,'')
  assert($('form button').disabled)
  assert.equal($('.boardReply').textContent,'')
  assert.equal(calls.length,1)
})

// Unrecognized employer websites are valuable leads. Only a response from
// the registry can acknowledge receipt. Do not equate that with publication.
test('a company website gets a receipt even when the board is not recognized',async t=>{
  for(const [input,clean,domain] of [
    ['https://www.apple.com/careers/us/','https://www.apple.com/careers/us/','apple.com'],
    ['https://stripe.com/careers/search?ref=ads#apply','https://stripe.com/careers/search','stripe.com'],
    ['example.org','https://example.org/','example.org']
  ]){
    const {type,calls,$}=form(t,undefined,{ok:true,json:async()=>({results:[{status:'unreadable'}]})})
    type(input)
    assert.equal(calls.length,0)
    $('form button[type=submit]').click()
    await flush()
    assert.equal(calls.length,1)
    assert.deepEqual(JSON.parse(calls[0].body),{boards:[clean]})
    assert.equal($('.boardHost').textContent,domain)
    assert.match($('.boardReceipt').textContent,/saved for review/)
    assert.doesNotMatch($('.boardReceipt').textContent,/already on the map|can’t read/)
    assert.equal($('.boardReply button').textContent,'Add another company')
    assert($('form').hidden)
  }
})
test('using only the website is an explicit edit, never a submission of the private path',async t=>{
  for(const suffix of ['a'.repeat(320),'login/account','profile/you%40example.org']){
    const {type,calls,$}=form(t)
    type('https://company.example/'+suffix+'?source=tracking')
    const share=$('button[type=submit]'),replace=$('button[type=button]')
    assert(share.disabled&&share.hidden)
    assert(!replace.hidden)
    assert.match(replace.textContent,/company\.example/)
    replace.click()
    assert.equal(calls.length,0)
    assert.equal($('input').value,'https://company.example/')
    assert(!share.hidden&&!share.disabled&&replace.hidden)
    share.click()
    await flush()
    assert.equal(calls.length,1)
    assert.deepEqual(JSON.parse(calls[0].body),{boards:['https://company.example/']})
  }
  const {type,calls,$}=form(t)
  for(const input of ['mailto:me@example.com','https://user@acme.com/private','https://localhost/login','file:///jobs','https://127.0.0.1/secret']){
    type(input)
    assert($('button[type=submit]').disabled&&$('button[type=button]').hidden,input)
  }
  assert.equal(calls.length,0)
})
test('failed, paused, excluded or unexpected replies never show a saved receipt',async t=>{
  for(const result of [{status:502},{ok:true,body:{paused:true}},{ok:true,body:{results:[{status:'other'}]}},
    {ok:true,body:{results:[{status:'not_accepted'}]}}]){
    const {type,calls,$}=form(t,undefined,{...result,json:async()=>result.body})
    type('company.example/careers?ref=ads')
    $('button[type=submit]').click()
    await flush()
    assert.equal(calls.length,1)
    assert.doesNotMatch($('.boardReply').textContent,/saved for review|already on the map/)
    if(result.body?.results?.[0]?.status==='not_accepted'){
      assert.equal($('.boardReply').dataset.state,'excluded')
      assert.match($('.boardReply').textContent,/website/)
    }else{
      assert(!$('form').hidden)
      assert.equal($('input').value,'https://company.example/careers')
      assert(!$('button[type=submit]').disabled)
      assert.match($('.boardReply').textContent,/couldn’t confirm/)
    }
  }
})

const receiptKey='career-ops.map.company-receipts.v1'
const fixture={
  ticket:'x'.repeat(32),name:'Example <em>Lab</em>',host:'example.org',
  found:true,boardHost:'jobs.ashbyhq.com',icon:'a'.repeat(24),foundJobs:6,
  titles:['Analyst <em>One</em>','Analyst Two','Analyst Three'],added:true
}

test('returning to an in-progress receipt shows the same logo and opens the verified employer once',async t=>{
  const response=value=>({ok:true,json:async()=>value})
  const {w,type,calls,jobs,$}=form(t,undefined,url=>url.endsWith('submit')?
    response({results:[{progress:{...fixture,state:'indexing'}}]}):
    response({progress:{...fixture,state:'ready',country:'GB',matches:6}}),true)
  type('https://example.org/careers?tracking=private')
  $('form button').click()
  await flush()
  assert.equal(calls.length,1)
  assert.equal(calls[0].url,'/map/intake/submit')
  assert.equal($('.boardProgress').dataset.stage,'indexing')
  assert.equal($('.boardProgress em'),null)
  assert.equal(w.document.querySelectorAll('.boardJob').length,2)
  assert.equal($('.boardJob').textContent,fixture.titles[0])
  assert.equal($('.boardProgress img').getAttribute('src'),'/map/intake/'+fixture.icon+'.webp')
  assert.equal(jobs.length,0)
  assert.equal(w.document.hidden,true)
  Object.defineProperty(w.document,'hidden',{value:false})
  w.document.dispatchEvent(new w.Event('visibilitychange'))
  await flush()
  assert.equal(calls.length,2)
  assert.equal(calls[1].url,'/map/intake/progress')
  assert.deepEqual(JSON.parse(calls[1].body),{ticket:fixture.ticket})
  assert.equal($('.boardProgress').dataset.stage,'ready')
  assert.match($('.boardProgress strong').textContent,/6 jobs added/)
  const saved=w.localStorage.getItem(receiptKey)
  assert.doesNotMatch(saved,/careers|private|Analyst/)
  assert.equal(JSON.parse(saved).length,1)
  assert.equal(JSON.parse(saved)[0].ticket,fixture.ticket)
  $('.boardProgress button').click()
  assert.equal(jobs.length,1)
  assert.deepEqual({...jobs[0].q},{employer:fixture.name,country:'GB',exact:'1'})
  assert.equal(jobs[0].tab,'jobs')
})

test('an existing receipt never announces a new import and an invalid icon cannot initiate a request',async t=>{
  const progress={...fixture,state:'ready',matches:6,icon:'https://outside.example/icon'}
  const {type,$,jobs}=form(t,undefined,{ok:true,json:async()=>({results:[{progress}]})},true)
  type('example.org')
  $('form button').click()
  await flush()
  assert.equal($('.boardProgress strong').textContent,'6 jobs on the map')
  assert.equal($('.boardSymbol img'),null)
  assert.equal($('.boardSymbol').textContent,'E')
  assert.equal(jobs.length,0)
})

test('discovering another link to a previous addition does not take credit for the import',async t=>{
  const response=value=>({ok:true,json:async()=>value})
  const {w,type,$,jobs}=form(t,undefined,url=>url.endsWith('submit')?
    response({results:[{progress:{...fixture,state:'finding'}}]}):
    response({progress:{...fixture,state:'ready',matches:6,examples:[{title:'Analyst'}]}}),true)
  type('example.org/about')
  $('form button').click()
  await flush()
  Object.defineProperty(w.document,'hidden',{value:false})
  w.document.dispatchEvent(new w.Event('visibilitychange'))
  await flush()
  assert.equal($('.boardProgress strong').textContent,'6 jobs on the map')
  assert.equal($('.boardAvailable'),null)
  $('.boardProgress button').click()
  assert.equal(jobs.length,1)
})

test('opening company progress removes expired receipts without sending them',t=>{
  const {w,calls,$}=form(t,undefined,null,true)
  const receipt={ticket:fixture.ticket,label:'Example',expires:Date.now()-1}
  w.localStorage.setItem(receiptKey,JSON.stringify([receipt]))
  w.dialog.close()
  w.contents.replaceChildren()
  $('[data-add-board]').click()
  assert.equal(w.localStorage.getItem(receiptKey),null)
  assert.equal($('.boardRecent'),null)
  assert.equal(calls.length,0)
})

test('only a verified city can focus the receipt and its sample stays out of browser storage',async t=>{
  const examples=[
    {title:'Analyst <em>One</em>',location:'London <img src=x>'},
    {title:'Designer',location:'London'},
    {title:'Ignored',location:'Elsewhere'}
  ]
  const progress={...fixture,state:'ready',country:'GB',matches:6,city:{id:2643743,name:'London'},examples}
  const {w,type,$,jobs}=form(t,undefined,{ok:true,json:async()=>({results:[{progress}]})},true)
  type('example.org')
  $('form button').click()
  await flush()
  assert.equal(w.document.querySelectorAll('.boardExamples li').length,2)
  assert.equal($('.boardExamples bdi').textContent,examples[0].title)
  assert.equal($('.boardLocation').textContent,examples[0].location)
  assert.equal($('.boardExamples img, .boardExamples em'),null)
  assert.doesNotMatch(w.localStorage.getItem(receiptKey),/Analyst|London|Designer/)
  $('.boardProgress button').click()
  assert.deepEqual({...jobs[0].q},{employer:fixture.name,country:'GB',city:'2643743',exact:'1'})
})

test('a submitted homepage can finish in review and later open verified jobs without resubmitting',async t=>{
  const response=value=>({ok:true,json:async()=>value})
  const pending={ticket:fixture.ticket,host:'example.org',boardHost:'jobs.example.org',found:true,state:'review'}
  const {w,type,calls,jobs,$}=form(t,undefined,url=>url.endsWith('submit')?
    response({results:[{progress:pending}]}):
    response({progress:{...fixture,state:'ready',matches:6}}),true)
  type('example.org')
  assert.equal(calls.length,0)
  $('.boardAuto input').click()
  $('button[type=submit]').click()
  await flush()
  assert.equal(calls[0].body,'{"boards":["https://example.org/"]}')
  assert.equal($('.boardTrack'),null)
  assert.equal($('.boardProgress strong').textContent,'Saved for review')
  assert.match($('.boardProgress').textContent,/jobs\.example\.org/)
  assert.equal($('.boardProgress [aria-current]'),null)
  assert.equal(jobs.length,0)
  w.document.dispatchEvent(new w.Event('visibilitychange'))
  await flush()
  assert.equal(calls.length,1)
  $('.boardProgress button').click()
  $('.boardRecent').click()
  await flush()
  assert.equal(calls.length,2)
  assert.equal(calls[1].url,'/map/intake/progress')
  assert.deepEqual(JSON.parse(calls[1].body),{ticket:pending.ticket})
  assert.equal($('.boardProgress strong').textContent,'6 jobs on the map')
  assert.equal(jobs.length,0)
  $('.boardProgress button').click()
  assert.equal(jobs.length,1)
})

test('the company name, color and local profile link stay attached to the verified result only',async t=>{
  const ready={...fixture,org:'e'.repeat(20),state:'ready',matches:6,countries:2}
  const good={path:'/map/company/example-1',logo:'/map-assets/'+'b'.repeat(24)+'-logo.webp',accent:'#8ba2ff'}
  for(const profile of [good,{path:'https://example.com',logo:'https://example.com/track',accent:'url(https://ex.test)'}]){
    const {w,type,$}=form(t,undefined,()=>({ok:true,json:async()=>({results:[{progress:{...ready,profile}}]})}),true)
    type('example.com')
    $('form button').click()
    await flush()
    assert.equal($('.boardProgress strong').textContent,'6 jobs across 2 markets')
    assert.doesNotMatch(w.localStorage.getItem(receiptKey),/\/map\/company\/|#8ba2ff|\/map-assets\//)
    const link=$('.boardLinks a')
    if(profile===good){
      assert.equal(link.getAttribute('href'),profile.path)
      assert.equal($('.boardCompany').style.getPropertyValue('--company-accent'),profile.accent)
      assert.equal($('.boardSymbol img').getAttribute('src'),profile.logo)
    }else{
      assert.equal(link,null)
      assert.equal($('.boardCompany').style.getPropertyValue('--company-accent'),'')
      assert.equal($('.boardSymbol img').getAttribute('src'),'/map/intake/'+fixture.icon+'.webp')
    }
  }
})

test('late artwork changes the company directory without changing the jobs or interrupting a draft',async t=>{
  const version='example-1'
  const first='/map-assets/'+'a'.repeat(24)+'-companies.json'
  const next='/map-assets/'+'b'.repeat(24)+'-companies.json'
  const entities='/map-assets/'+'e'.repeat(24)+'-entity-index.json'
  let companies=first
  const {w,calls,type,$}=form(t,undefined,()=>({ok:true,json:async()=>({version,entities,companies})}),true)
  Object.assign(w.mapConfig,{version,companyIndex:first})
  type('company.example.org')
  assert.equal(calls.length,0)
  for(const path of [first,'https://other.invalid'+next,undefined,next,first]){
    companies=path
    const response=await w.mapConfig.checkAdditions()
    assert.equal(response.version,version)
    assert.equal(w.mapConfig.newIndex,path===next?response:null)
    assert.equal($('input').value,'company.example.org')
    assert.equal(calls.at(-1).url,'/map-version.json')
    assert.equal(calls.at(-1).cache,'no-store')
    assert.equal(calls.at(-1).credentials,'omit')
  }
})

const profile={path:'/map/company/example-1',logo:'/map-assets/'+'b'.repeat(24)+'-logo.webp',accent:'#85ffc1'}
const confirmed={...fixture,org:'e'.repeat(20),state:'ready',matches:6,countries:2,version:'v',profile,imported:true}
const json=value=>({ok:true,json:async()=>value})

test('only the creator sees personal credit, including on return from sharing and later visits',async t=>{
  for(const fresh of [true,false]){
    const {w,type,calls,$}=form(t,undefined,url=>url.endsWith('submit')?
      json({results:[{progress:{...confirmed,fresh}}]}):json({progress:confirmed}),true)
    w.document.querySelector('meta').dataset.counts='1'
    w.searchCounts={allowed:()=>true}
    w.panel=()=>w.contents.replaceChildren()
    const title=fresh?'Your link put 6 jobs on the map.':'6 jobs across 2 markets'
    let back,shared
    w.sharePanel=(args,_extra,restore)=>{back=restore;shared=args.company}
    type('example.org')
    $('form button').click()
    await flush()
    const events=()=>calls.filter(c=>c.url.endsWith('impact')).map(c=>JSON.parse(c.body))
    const actions=fresh?[{event:'other_sent'},{event:'other_published'}]:[]
    assert.deepEqual(events(),actions)
    assert.equal($('.boardProgress strong').textContent,title)
    $('.boardShare').click()
    assert.equal(shared.path,profile.path)
    assert(!JSON.stringify(shared).includes(fixture.ticket))
    back()
    assert.equal($('.boardProgress strong').textContent,title)
    w.dialog.close()
    $('[data-add-board]').click()
    $('.boardRecent').click()
    await flush()
    assert.equal($('.boardProgress strong').textContent,title)
    assert.deepEqual(events(),actions)
    assert.equal(calls.filter(c=>c.url.endsWith('submit')).length,1)
  }
})

test('a late tile updates in place and cannot replace a focused action or cause a second promotion',async t=>{
  const fallback={...confirmed,fresh:true,icon:null,preparingProfile:true,
    profile:{...profile,logo:'/map-assets/'+'a'.repeat(24)+'-initials.webp'}}
  const {w,type,$,calls}=form(t,undefined,url=>url.endsWith('submit')?
    json({results:[{progress:fallback}]}):json({progress:confirmed}),true)
  Object.defineProperty(w.document,'hidden',{value:false})
  const timers=[]
  w.setTimeout=(fn,delay)=>{if(delay<8000)timers.push(fn)}
  type('example.org')
  $('form button').click()
  await flush()
  const button=$('.boardExplore')
  w.dialog.open=true
  button.focus()
  assert.equal(w.document.activeElement,button)
  assert.match($('.boardSymbol img').src,/initials/)
  assert.equal(timers.length,1)
  await timers.shift()()
  assert.equal($('.boardExplore'),button)
  assert.equal(w.document.activeElement,button)
  assert.equal($('.boardSymbol img').getAttribute('src'),profile.logo)
  assert.equal(calls.length,2)
  assert.equal(timers.length,0)
})

test('failed or slow background artwork never replaces a ready receipt or polls indefinitely',async t=>{
  const fallback={...confirmed,fresh:true,icon:null,profile:null,preparingProfile:true}
  const {w,type,$,calls}=form(t,undefined,url=>url.endsWith('submit')?
    json({results:[{progress:fallback}]}):{ok:false},true)
  Object.defineProperty(w.document,'hidden',{value:false,configurable:true})
  const timers=[]
  w.setTimeout=(fn,delay)=>{if(delay<8000)timers.push(fn)}
  type('example.org')
  $('form button').click()
  await flush()
  Object.defineProperty(w.document,'hidden',{value:true,configurable:true})
  w.document.dispatchEvent(new w.Event('visibilitychange'))
  await timers.shift()()
  assert.equal(calls.length,1)
  Object.defineProperty(w.document,'hidden',{value:false})
  w.document.dispatchEvent(new w.Event('visibilitychange'))
  for(let n=0;n<3;n++)await timers.shift()()
  assert.equal(timers.length,0)
  assert.equal(calls.length,4)
  assert.equal($('.boardProgress strong').textContent,'Your link put 6 jobs on the map.')
  assert(!$('.boardExplore').disabled)
})

test('a new board offers the original filters without writing them to its receipt or counters',async t=>{
  const {w,calls,$,jobs}=form(t,undefined,url=>url.endsWith('submit')?
    json({results:[{progress:{...confirmed,fresh:true}}]}):json({}),true)
  w.dialog.close()
  w.panel=()=>w.contents.replaceChildren()
  w.mapConfig.version='v'
  w.searchCounts={allowed:()=>false}
  w.document.querySelector('meta').dataset.counts='1'
  let read
  w.mapData=async query=>{read=query;return {matches:2}}
  w.mapConfig.companyLinks.open({initial:'https://example.org/careers?email=private',entry:'link',scope:{remote:'1'}})
  $('form button').click()
  await flush()
  assert.equal(read.remote,'1')
  assert.equal(read.org,confirmed.org)
  assert.equal(read.count,1)
  assert.equal(calls[0].body,'{"boards":["https://example.org/careers"]}')
  assert(!calls.some(c=>c.url.endsWith('impact')))
  assert.doesNotMatch(w.localStorage.getItem(receiptKey),/remote|careers|private/)
  const scoped=$('.boardProgress .primary')
  assert.match(scoped.textContent,/2 jobs with your filters/)
  scoped.click()
  assert.equal(jobs[0].q.remote,'1')
  assert.equal(jobs[0].q.org,confirmed.org)
})
