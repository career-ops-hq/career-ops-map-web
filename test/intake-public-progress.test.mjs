import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {setImmediate as flush} from 'node:timers/promises'
import {JSDOM} from 'jsdom'

// Exercise the real form, address normalization and canonical sharing URLs.
// Only the surrounding map, navigation, clipboard and HTTP are simulated.
const script=['links','intake'].map(name=>readFileSync('public/'+name+'.js','utf8')).join('\n;')
const editions='<meta name="map-editions" content="1">'
const receipts='<meta name="company-receipts" content="v1">'
const lab='<meta name="company-progress">'
const submitPath='/api/v1/companies',versionPath='/map-version.json'
const asset=type=>'/map-assets/'+'a'.repeat(24)+'-'+type+'.json'
const tile=type=>'/map-assets/'+'d'.repeat(24)+'-'+type+'.webp'
const hint={version:'current',entities:asset('entity-index'),companies:asset('companies'),community:asset('community')}
const company={board:'https://job-boards.greenhouse.io/Orchid',domain:'orchid.example',
  name:'Orchid Collective',matches:3,countries:2,org:'b'.repeat(20),profile:{path:'/map/company/orchid-collective'}}
const index=(...companies)=>({version:hint.version,companies})
const response=(body,status=200)=>({ok:status===200,status,json:async()=>body})
const result=status=>response({results:[{status}]})
const exact={employer:company.name,exact:'1',org:company.org}

function page(t,{tags=editions,version=hint.version,scope,submit=result('saved'),read=()=>response(index(company)),
  discover=()=>response(hint),exploring=false}={}){
  const w=new JSDOM(tags+'<dialog id="panel"><div id="contents"></div></dialog>',
    {url:'https://replica.example/map#explore?country=ES',runScripts:'outside-only'}).window
  t.after(()=>w.close())
  const $=q=>w.document.querySelector(q),dialog=$('dialog'),contents=$('#contents')
  const node=(tag,text='',cls='')=>Object.assign(w.document.createElement(tag),{textContent:text,className:cls})
  const calls=[],visits=[],copies=[],reloads=[],events=[],images=[]
  // Image loads bypass fetch. Record the privacy policy at the instant
  // the URL is assigned, even for an image that is never attached.
  const prototype=w.HTMLImageElement.prototype
  const {set}=Object.getOwnPropertyDescriptor(prototype,'src')
  t.mock.setter(prototype,'src',function(src){
    images.push({src,policy:this.getAttribute('referrerpolicy')})
    set.call(this,src)
  })
  const storage=['getItem','setItem','removeItem'].map(name=>t.mock.method(w.Storage.prototype,name))
  const open=()=>w.mapConfig.companyLinks.open({scope})
  dialog.close=()=>{dialog.open=false;dialog.dispatchEvent(new w.Event('close'))}
  Object.assign(w,{mapConfig:{version,companyIndex:hint.companies},contents,dialog,node,
    panel:()=>{contents.replaceChildren();dialog.open=true},
    action:(s,onclick,cls)=>Object.assign(node('button',s,cls),{onclick,type:'button'}),
    external:(s,href)=>Object.assign(node('a',s,'textLink'),{href}),controlIcon:()=>node('i'),
    selected:()=>exploring,empty:()=>({}),metric:event=>events.push(event),
    explore:(q,tab)=>visits.push({q:{...q},tab}),
    load:(q,center,opts)=>visits.push({q:{...q},center,...opts}),
    copy:async url=>{copies.push(url);return true},
    navigation:{origin:w.location.origin,hash:w.location.hash,reload:()=>reloads.push(w.location.hash)},
    fetch:async(path,options)=>{
      calls.push({path,...options})
      if(path===submitPath||path==='/map/intake/submit')return submit
      if(path===versionPath)return discover()
      if(path===hint.community)return read()
      return response(null,404)
    }})
  w.eval('(function(location){\n'+script+'\n})(navigation)')
  open()
  async function send(value=company.board){
    const url=$('#boardLink')
    url.value=value
    url.dispatchEvent(new w.Event('input'))
    const button=$('button[type=submit]')
    assert.equal(button.disabled,false)
    button.click()
    button.click()
    await flush()
  }
  async function check(){
    const button=$('.boardCheck')
    assert.ok(button,'Offer a publication check without resubmitting')
    button.click()
    await flush()
  }
  const paths=()=>calls.map(c=>c.path)
  return {w,$,dialog,contents,calls,paths,open,send,check,visits,copies,events,storage,reloads,images}
}

test('a saved link stays private until a manual check finds one verified public board',async t=>{
  const submit=response({results:[{status:'saved',progress:{ticket:'t'.repeat(32),state:'ready',name:'Private'}}]})
  const {w,$,send,check,calls,paths,copies,visits,events,storage}=page(t,{submit})
  await send('http://boards.greenhouse.io/Orchid/jobs/42?token=private#apply')
  assert.deepEqual(paths(),[submitPath])
  assert.equal(calls[0].method,'POST')
  assert.deepEqual(JSON.parse(calls[0].body),{boards:[company.board]})
  assert.match($('.boardReply').textContent,/saved for review/)
  assert.doesNotMatch($('.boardReply').textContent,/Orchid|private|already on|published|on the map/i)
  assert.equal($('.boardHistory, .boardAuto, .boardExplore, .boardShare'),null)
  assert.equal($('#boardLink').value,'')
  assert.equal(w.document.activeElement,$('.boardCheck'))
  await check()
  assert.deepEqual(paths(),[submitPath,versionPath,hint.community])
  for(const call of calls){
    assert.equal(call.credentials,'omit')
    assert.equal(call.referrerPolicy,'no-referrer')
    assert.equal(call.redirect,'error')
    if(call.path===submitPath)continue
    assert.equal(call.method||'GET','GET')
    assert.equal(call.mode,'same-origin')
    assert.equal(call.cache,'no-store')
    assert.equal(call.body,undefined)
    assert.equal(call.headers,undefined)
  }
  assert.equal($('.boardReply').dataset.state,'ready')
  assert.match($('.boardReply').textContent,/Orchid Collective/)
  assert.match($('.boardExplore').textContent,/3 jobs/)
  assert.equal(w.document.activeElement,$('.boardExplore'))
  assert.equal($('.boardLinks a').getAttribute('href'),company.profile.path)
  assert.doesNotMatch($('.boardReply').textContent,/private|preview|ticket|your link put|NaN/i)
  assert.deepEqual(visits,[])
  $('.boardShare').click()
  await flush()
  assert.deepEqual(copies,['https://career-ops.org'+company.profile.path])
  $('.boardExplore').click()
  assert.deepEqual(visits,[{q:exact,tab:'jobs'}])
  assert.deepEqual(paths(),[submitPath,versionPath,hint.community])
  assert.deepEqual(events,[])
  for(const method of storage)assert.equal(method.mock.callCount(),0)
})

test('a receipt alone or a partial opt-in never enables progress, history or private routes',async t=>{
  const progress={...company,host:company.domain,state:'ready',ticket:'s'.repeat(32),version:hint.version}
  const submit=response({results:[{status:'saved',progress}]})
  for(const tags of ['',receipts,editions,editions+receipts.replace('v1','v2'),editions.replace('"1"','"0"')+receipts]){
    const {w,send,check,$,paths,storage}=page(t,{tags,submit})
    await send()
    assert.match($('.boardReply').textContent,/saved for review/)
    assert.equal($('.boardProgress, .boardHistory, .boardAuto, .boardExplore, .boardLinks'),null)
    assert.equal(w.mapConfig.companyLinks.lookup,null)
    assert.deepEqual(paths(),[submitPath])
    if(tags.includes(editions)){
      await check()
      assert.deepEqual(paths(),[submitPath,versionPath,hint.community])
    }else assert.equal($('.boardCheck'),null)
    for(const method of storage)assert.equal(method.mock.callCount(),0)
  }
})

test('a pilot without a usable receipt keeps the manual public check on the original acknowledgement',async t=>{
  const tags=editions+receipts
  const progress={state:'queued',ticket:'u'.repeat(32),host:company.domain}
  for(const row of [{status:'saved'},{status:'saved',progress:null},{status:'unreadable',progress},
    {status:'saved',progress:{...progress,ticket:'short'}}]){
    const {w,$,send,check,paths}=page(t,{tags,submit:response({results:[row]})})
    await send()
    assert.equal($('#boardLink').value,'')
    assert.equal($('.boardProgress, .boardRecent, .boardAuto'),null)
    assert.equal(w.document.activeElement,$('.boardCheck'))
    assert.equal(w.localStorage.length,0)
    await check()
    assert.equal($('.boardLinks a').getAttribute('href'),company.profile.path)
    assert.equal(w.document.activeElement,$('.boardExplore'))
    assert.deepEqual(paths(),[submitPath,versionPath,hint.community])
  }
})

test('a submitted company site matches an exact hostname and keeps filters optional',async t=>{
  const scope={q:'Node.js',country:'ES',city:'7',remote:'1'}
  const {send,check,$,visits,copies,paths}=page(t,{submit:result('unreadable'),scope,exploring:true})
  await send('http://WWW.ORCHID.EXAMPLE./careers/open?ref=private#apply')
  assert.equal($('.boardHost').textContent,company.domain)
  assert.doesNotMatch($('.boardReply').textContent,/careers|private|published/i)
  await check()
  assert.ok($('.boardExplore'))
  assert.ok($('.boardScope'))
  assert.doesNotMatch($('.boardScope').textContent,/3 jobs/)
  $('.boardShare').click()
  await flush()
  assert.deepEqual(copies,['https://career-ops.org'+company.profile.path])
  $('.boardScope').click()
  assert.equal(visits.length,1)
  assert.deepEqual(visits[0].q,{...scope,...exact})
  assert.equal(visits[0].tab,'jobs')
  assert.equal(visits[0].openResults,true)
  assert.deepEqual(paths(),[submitPath,versionPath,hint.community])
})

test('a changed edition reopens exact results without a website, receipt or search draft',async t=>{
  const {send,check,$,reloads,visits}=page(t,{version:'previous',scope:{remote:'1'}})
  await send('orchid.example/careers?ref=private')
  await check()
  $('.boardExplore').click()
  assert.deepEqual(visits,[])
  assert.equal(reloads.length,1)
  assert.ok(reloads[0].startsWith('#explore?'))
  assert.deepEqual(Object.fromEntries(new URLSearchParams(reloads[0].slice(9))),{...exact,view:'jobs'})
})

test('a canonical tenant can match without a company website or a known country',async t=>{
  for(const [input,board] of [
    ['jobs.eu.lever.co/Orchid/posting?source=private','https://jobs.eu.lever.co/Orchid'],
    ['Orchid.recruitee.com/o/role#apply','https://orchid.recruitee.com'],
    ['jobs.smartrecruiters.com/Orchid/123','https://careers.smartrecruiters.com/Orchid']
  ]){
    const row={...company,board,domain:null,matches:1,countries:0}
    const {send,check,$,calls}=page(t,{read:()=>response(index(row))})
    await send(input)
    assert.deepEqual(JSON.parse(calls[0].body),{boards:[board]})
    await check()
    assert.equal($('.boardCompany strong').textContent,'On the map')
    assert.equal($('.boardExplore').textContent,'View 1 job →')
    assert.equal($('.boardTrack, .boardScope, .boardHistory, .boardSymbol img'),null)
    assert.equal($('.boardSymbol').textContent,'OC')
    assert.doesNotMatch($('.boardProgress').textContent,/0 markets|0 countries|private|review/i)
  }
})

test('one verified logo appears with a single job count and a direct, named action',async t=>{
  const profile={...company.profile,logo:tile('logo'),inset:true,accent:'#8bA2Ff'}
  const published={...company,matches:18,countries:1,profile}
  const other={...company,board:'https://jobs.lever.co/Other',domain:null,org:'e'.repeat(20),
    profile:{path:'/map/company/other',logo:tile('initials')}}
  const {w,$,send,check,paths,images,visits,copies,storage}=page(t,{read:()=>response(index(other,published))})
  await send()
  assert.deepEqual(images,[])
  await check()
  assert.deepEqual(paths(),[submitPath,versionPath,hint.community])
  assert.deepEqual(images,[{src:profile.logo,policy:'no-referrer'}])
  const mark=$('.boardSymbol'),img=mark.querySelector('img')
  assert.equal(mark.getAttribute('aria-hidden'),'true')
  assert.equal(img.getAttribute('alt'),'')
  assert.equal(img.getAttribute('src'),profile.logo)
  assert.ok(img.classList.contains('logoInset'))
  assert.equal($('.boardCompany').style.getPropertyValue('--company-accent'),profile.accent)
  assert.equal($('.boardCompany bdi').textContent,company.name)
  assert.equal($('.boardCompany strong').textContent,'On the map')
  assert.equal($('.boardReply').textContent.match(/18 jobs/g)?.length,1)
  const button=$('.boardExplore')
  assert.equal(button.textContent,'View 18 jobs →')
  assert.equal(button.getAttribute('aria-label'),'View 18 jobs at '+company.name)
  assert.equal(w.document.activeElement,button)
  assert.equal($('.boardLinks a').getAttribute('href'),profile.path)
  $('.boardShare').click()
  await flush()
  assert.deepEqual(copies,['https://career-ops.org'+profile.path])
  // A missing file must not start a second request or disturb the actions.
  img.dispatchEvent(new w.Event('error'))
  assert.equal(mark.querySelector('img'),null)
  assert.equal(mark.textContent,'OC')
  assert.equal($('.boardExplore'),button)
  assert.equal(w.document.activeElement,button)
  button.click()
  assert.deepEqual(visits,[{q:exact,tab:'jobs'}])
  assert.deepEqual(paths(),[submitPath,versionPath,hint.community])
  assert.equal(images.length,1)
  for(const method of storage)assert.equal(method.mock.callCount(),0)
})

test('artwork, padding and color are independent and older path-only profiles still work',async t=>{
  for(const fields of [{},{logo:tile('initials')},{logo:tile('logo'),inset:false},{inset:true},{accent:'#75dA88'}]){
    const row={...company,profile:{...company.profile,...fields}}
    const {send,check,$,images,paths}=page(t,{read:()=>response(index(row))})
    await send()
    await check()
    assert.ok($('.boardExplore'))
    assert.match($('.boardCompany strong').textContent,/2 markets/)
    assert.equal($('.boardProgress').textContent.match(/3 jobs/g)?.length,1)
    assert.equal($('.boardCompany').style.getPropertyValue('--company-accent'),fields.accent||'')
    assert.deepEqual(images,fields.logo?[{src:fields.logo,policy:'no-referrer'}]:[])
    assert.equal($('.boardSymbol img.logoInset'),null)
    assert.equal($('.boardSymbol').textContent,'OC')
    assert.deepEqual(paths(),[submitPath,versionPath,hint.community])
  }
})

test('a saved domain can wrap beside its mark and the verified logo respects the profile inset',async t=>{
  const row={...company,domain:'a'.repeat(63)+'.orchid.example',profile:{...company.profile,logo:tile('logo'),inset:true}}
  const {w,send,check,$}=page(t,{read:()=>response(index(row))})
  const style=w.document.createElement('style')
  style.textContent=readFileSync('public/style.css','utf8')
  w.document.head.append(style)
  await send(row.domain)
  const host=$('.boardHost')
  assert.equal(host.textContent,row.domain)
  assert.equal(host.querySelector('bdi')?.textContent,row.domain)
  assert.ok(host.querySelector('wbr'))
  const layout=w.getComputedStyle(host)
  assert.equal(layout.display,'grid')
  assert.match(layout.gridTemplateColumns,/^23px minmax\(0(?:px)?,\s*1fr\)$/)
  assert.equal(layout.overflowWrap,'anywhere')
  await check()
  assert.equal(w.getComputedStyle($('.boardSymbol img')).paddingTop,'3px')
  assert.equal(w.getComputedStyle($('.boardExplore')).minHeight,'48px')
})

function assertUnconfirmed($){
  assert.equal($('.boardReply').dataset.state,'received')
  assert.equal($('.boardReply').getAttribute('role'),'status')
  assert.match($('.boardReply').textContent,/saved for review/)
  assert.doesNotMatch($('.boardReply').textContent,/Orchid Collective|published|already on|preview|ticket|0 jobs/i)
  assert.doesNotMatch($('.boardReply').textContent,/on the map|listed in|\bavailable\b/i)
  assert.equal($('.boardCheck').hasAttribute('aria-busy'),false)
  assert.equal($('.boardCheck').hasAttribute('aria-disabled'),false)
  assert.match($('.boardCheck').textContent,/Check again/)
  assert.equal($('.boardExplore, .boardShare, .boardReply a, .boardScope, .boardAvailable'),null)
}

test('a null community index means pending, while a later manual check can confirm the same submission',async t=>{
  let version={...hint,community:null}
  const {w,send,check,$,images,paths}=page(t,{discover:()=>response(version)})
  await send()
  await check()
  assertUnconfirmed($)
  assert.match($('.boardReceipt p').textContent,/No confirmed match.*Check again later/)
  assert.equal(w.document.activeElement,$('.boardCheck'))
  assert.deepEqual(paths(),[submitPath,versionPath])
  assert.deepEqual(images,[])
  version={...version,version:''}
  await check()
  assertUnconfirmed($)
  assert.match($('.boardReceipt p').textContent,/couldn’t check/)
  version=hint
  await check()
  assert.ok($('.boardExplore'))
  assert.deepEqual(paths(),[submitPath,versionPath,versionPath,versionPath,hint.community])
})

test('unknown profile keys or malformed optional fields cannot trigger an image or a publication claim',async t=>{
  const logo=tile('logo')
  let row
  const {send,check,$,images,paths}=page(t,{read:()=>response(index(row))})
  await send()
  for(const bad of [
    {icon:'a'.repeat(24)},{index:hint.companies},{unknown:false},{srcset:logo},
    {inset:null},{inset:1},{inset:'false'},{accent:null},{accent:['#abcdef']},{accent:'#fff'},
    {accent:'#abcdef01'},{accent:'url(/other)'},{accent:'#abcdef; color: red'},
    {logo:null},{logo:[logo]},{logo:''},{logo:'https://replica.example'+logo},{logo:'//other.example'+logo},
    {logo:'/map/intake/'+'d'.repeat(24)+'.webp'},{logo:logo+'?source=private'},{logo:logo+'#part'},
    {logo:logo.replace('dd','DD')},{logo:logo.replace('dd','d')},{logo:tile('orbit')},
    {logo:logo.replace('/map-assets/','/map-assets/../map-assets/')},{logo:logo.replace('.webp','.png')}
  ]){
    row={...company,profile:{...company.profile,logo,inset:true,accent:'#aabbcc',...bad}}
    await check()
    assertUnconfirmed($)
    assert.deepEqual(images,[])
  }
  assert.ok(paths().every(path=>[submitPath,versionPath,hint.community].includes(path)))
})

test('unrelated domains, ambiguous employers and platforms without an exact tenant never match',async t=>{
  let data
  const {w,send,check,$,calls,visits,storage}=page(t,{read:()=>response(data)})
  const other={...company,board:'https://jobs.lever.co/Other',name:'Other',org:'c'.repeat(20),
    profile:{path:'/map/company/other'}}
  for(const [input,...rows] of [
    ['unknown.example/jobs',company],
    ['careers.orchid.example',company],
    ['orchid.example.elsewhere.example',company],
    ['orchid.example',company,other],
    [company.board,company,{...other,board:company.board}],
    ['job-boards.greenhouse.io/orchid',company],
    ['job-boards.eu.greenhouse.io/Orchid',company],
    ['job-boards.greenhouse.io/Mixed',{...company,domain:'job-boards.greenhouse.io'}],
    ['jobs.lever.co',{...other,domain:'jobs.lever.co'}],
    ['www.lever.co',{...other,domain:'lever.co'}],
    ['apply.workable.com/j/short',{...other,board:'https://apply.workable.com/Other',domain:'apply.workable.com'}],
    ['orchid.example',{...company,domain:null}]
  ]){
    data=index(...rows)
    await send(input)
    await check()
    assertUnconfirmed($)
    $('.boardReply .textLink').click()
    assert.equal(w.document.activeElement,$('#boardLink'))
    assert.equal($('#boardLink').value,'')
  }
  assert.deepEqual(visits,[])
  assert.ok(calls.every(({path})=>[submitPath,versionPath,hint.community].includes(path)))
  for(const method of storage)assert.equal(method.mock.callCount(),0)
})

test('each retry gets a fresh version and refuses missing, unsafe and malformed index paths',async t=>{
  let answer
  const {send,check,$,paths}=page(t,{discover:()=>response(answer)})
  await send()
  for(const change of [
    {community:undefined},{community:[hint.community]},
    {community:'https://other.example'+hint.community},{community:'//other.example'+hint.community},
    {community:hint.community+'?query=private'},{community:hint.community+'#part'},
    {community:hint.community.replace('aa','AA')},{community:hint.community.replace('aa','a')},
    {community:hint.companies},{version:1},{version:' '},{version:'current\n'},
    {companies:'https://other.example/list'},{entities:hint.community}
  ]){
    answer={...hint,...change}
    const before=paths().length
    await check()
    assert.deepEqual(paths().slice(before),[versionPath])
    assertUnconfirmed($)
  }
  answer=hint
  await check()
  assert.ok($('.boardExplore'))
  assert.equal(paths().filter(p=>p===submitPath).length,1)
})

const others=Array.from({length:160},(_,i)=>({...company,board:'https://jobs.lever.co/Other'+i,
  name:'Other '+i,domain:null,org:i.toString(16).padStart(20,'0'),profile:{path:'/map/company/other-'+i}}))

for(const size of [26,160])test('a saved board can match the last of '+size+' public companies in one check',async t=>{
  const data=index(...others.slice(0,size-1),{...company,domain:null})
  assert.ok(Buffer.byteLength(JSON.stringify(data))<=64*1024)
  const {w,send,check,$,paths,visits}=page(t,{read:()=>response(data)})
  await send()
  assert.deepEqual(paths(),[submitPath])
  await check()
  assert.equal($('.boardReply').dataset.state,'ready')
  assert.equal($('.boardCompany bdi').textContent,company.name)
  assert.equal($('.boardLinks a').getAttribute('href'),company.profile.path)
  assert.equal(w.document.activeElement,$('.boardExplore'))
  $('.boardExplore').click()
  assert.deepEqual(visits,[{q:exact,tab:'jobs'}])
  assert.deepEqual(paths(),[submitPath,versionPath,hint.community])
})

test('a first match needs a complete, current and unambiguous index through the final row',async t=>{
  const first={...company,profile:{...company.profile,logo:tile('logo')}}
  const prefix=[first,...others.slice(0,158)],last=others[158]
  const valid=index(...prefix,last)
  for(const key of ['board','domain']){
    let reply
    const {send,check,$,paths,images}=page(t,{read:()=>reply})
    await send(company[key])
    // Neither a failed response carrying a valid body nor a truncated list
    // can prove that the first entry uniquely identifies the submission.
    for(const [value,message] of [
      [response(valid,503),/couldn’t check/],
      [response(index(first,...others)),/couldn’t check/],
      [response({...valid,version:'previous'}),/couldn’t check/],
      [response(index(...prefix,{...last,profile:{path:company.profile.path+'?private'}})),/couldn’t check/],
      [response(index(...prefix,{...last,[key]:company[key]})),/No confirmed match/]
    ]){
      reply=value
      const before=paths()
      await check()
      assertUnconfirmed($)
      assert.match($('.boardReceipt p').textContent,message)
      assert.deepEqual(images,[])
      assert.deepEqual(paths(),[...before,versionPath,hint.community])
    }
    reply=response(valid)
    const before=paths()
    await check()
    assert.equal($('.boardReply').dataset.state,'ready')
    assert.equal(images.length,1)
    assert.deepEqual(paths(),[...before,versionPath,hint.community])
    assert.equal(paths().filter(path=>path===submitPath).length,1)
  }
})

test('the entire public index must agree with the version and the bounded public schema',async t=>{
  let data
  const {send,check,$,paths}=page(t,{read:()=>response(data)})
  await send()
  const invalid=[
    {board:'https://unrecognized.example/jobs'},{board:company.board+'/jobs/123'},
    {board:company.board+'?source=other'},{board:7},{domain:undefined},{domain:'www.orchid.example'},
    {domain:'https://orchid.example'},{domain:'orchid.example/private'},{name:''},{name:'  '},
    {name:'<b>Other</b>'},{name:'https://other.example'},{name:'x'.repeat(151)},
    {matches:'1'},{matches:0},{matches:1.5},{matches:Number.MAX_SAFE_INTEGER+1},{countries:-1},{countries:null},
    {org:null},{org:[company.org]},{org:'a'.repeat(19)},{org:company.org.toUpperCase()},
    {profile:null},{profile:{path:[company.profile.path]}},{profile:{path:'https://elsewhere.example/map/company/other'}},
    {profile:{path:'/map/company/../other'}},{profile:{path:'/map/company/other?source=private'}},
    {profile:{path:'/map/company/other#piece'}},{profile:{path:company.profile.path,logo:'https://other.example'}},
    {ticket:'unexpected'}
  ]
  for(const value of [
    null,{},index(),index(null),{...index(company),version:'previous'},{...index(company),companies:{}},
    {...index(company),extra:{}},index(company,{...company,org:''}),
    ...invalid.map(change=>index({...company,...change}))
  ]){
    data=value
    await check()
    assertUnconfirmed($)
  }
  data=index(...others.slice(0,24),company)
  await check()
  assert.ok($('.boardExplore'))
  assert.equal(paths().filter(p=>p===submitPath).length,1)
})

test('failures and an absent match preserve the acknowledgement without polling or resubmission',async t=>{
  let step=0
  const {w,send,check,$,paths}=page(t,{
    discover:()=>step===0?response(null,503):response(hint),
    read:()=>{
      if(step===1)throw new TypeError('Offline')
      if(step===2)return response(null,404)
      if(step===3)return {ok:true,json:async()=>{throw new SyntaxError()}}
      return response(step===4?index():index(company))
    }
  })
  t.mock.timers.enable({apis:['setTimeout']})
  await send()
  for(;step<5;step++){
    await check()
    assertUnconfirmed($)
    assert.match($('.boardReceipt p').textContent,step===4?/No confirmed match/:/couldn’t check/)
    const before=paths()
    w.document.dispatchEvent(new w.Event('visibilitychange'))
    t.mock.timers.tick(60000)
    await flush()
    assert.deepEqual(paths(),before)
  }
  await check()
  assert.ok($('.boardExplore'))
  assert.equal(paths().filter(p=>p===versionPath).length,6)
  assert.equal(paths().filter(p=>p===submitPath).length,1)
})

test('repeated clicks join one check and a late response cannot replace a different submission',async t=>{
  const wait=Promise.withResolvers()
  let reads=0
  const {send,check,$,calls,paths,w}=page(t,{read:()=>++reads===1?wait.promise:response(index(company))})
  await send()
  const first=$('.boardCheck')
  first.click()
  first.click()
  await flush()
  assert.deepEqual(paths(),[submitPath,versionPath,hint.community])
  assert.equal(first.getAttribute('aria-busy'),'true')
  assert.equal(first.getAttribute('aria-disabled'),'true')
  $('.boardReply .textLink').click()
  assert.equal(calls[2].signal.aborted,true)
  await send('unknown.example')
  await check()
  assertUnconfirmed($)
  wait.resolve(response(index(company)))
  await flush()
  first.click()
  assertUnconfirmed($)
  assert.equal(w.document.activeElement,$('.boardCheck'))
  assert.deepEqual(paths(),[submitPath,versionPath,hint.community,submitPath,versionPath,hint.community])
})

test('closing or replacing the modal during either read discards the result and leaves focus alone',async t=>{
  const late={...company,profile:{...company.profile,logo:tile('logo')}}
  for(const phase of ['version','index','replace']){
    const wait=Promise.withResolvers()
    const {w,dialog,open,send,check,$,calls,paths,visits,images}=page(t,{
      discover:()=>phase==='index'?response(hint):wait.promise,read:()=>wait.promise
    })
    await send()
    await check()
    const request=calls.at(-1)
    assert.equal(request.path,phase==='index'?hint.community:versionPath)
    if(phase!=='replace'){
      dialog.close()
      assert.equal(request.signal.aborted,true)
    }
    open()
    $('#boardLink').focus()
    wait.resolve(response(phase==='index'?index(late):hint))
    await flush()
    assert.equal(w.document.activeElement,$('#boardLink'))
    assert.equal($('.boardReply').textContent,'')
    assert.equal($('.boardForm').hidden,false)
    assert.deepEqual(paths(),phase==='index'?[submitPath,versionPath,hint.community]:[submitPath,versionPath])
    assert.deepEqual(visits,[])
    assert.deepEqual(images,[])
  }
})

test('a late response to the original submission cannot announce progress after close',async t=>{
  for(const answer of [result('saved'),response(null,429),response(null,503)]){
    const wait=Promise.withResolvers()
    const {dialog,send,$,paths}=page(t,{submit:wait.promise})
    await send()
    dialog.close()
    wait.resolve(answer)
    await flush()
    assert.equal($('.boardReply').textContent,'')
    assert.equal($('#boardLink').value,'')
    assert.deepEqual(paths(),[submitPath])
  }
})

test('only an acknowledged public submission on a shared reader offers a check',async t=>{
  for(const tags of ['',editions.replace('"1"','"0"'),lab+editions]){
    const {send,$,paths}=page(t,{tags})
    await send()
    assert.equal($('.boardCheck'),null)
    assert.deepEqual(paths(),[tags.includes(lab)?'/map/intake/submit':submitPath])
  }
  for(const submit of [result('not_accepted'),result('unexpected'),response({paused:true}),response(null,429),
    response({results:{0:{status:'saved'}}}),response({results:[{status:'saved'},{status:'known'}]})]){
    const {send,$,paths}=page(t,{submit})
    await send()
    assert.equal($('.boardCheck, .boardExplore, .boardShare'),null)
    assert.doesNotMatch($('.boardReply').textContent,/saved for review/)
    assert.deepEqual(paths(),[submitPath])
  }
  const {send,$,paths,visits}=page(t,{submit:response({results:[{status:'known',name:company.name}]})})
  await send()
  assert.equal($('.boardReceipt').textContent,'Good news! We already have the careers page for '+company.name+'.')
  assert.doesNotMatch($('.boardReply').textContent,/already on the map|See its jobs/i)
  assert.equal($('.boardReply .primary').textContent,'Search for jobs →')
  assert.deepEqual(visits,[])
  assert.equal($('.boardCheck'),null)
  $('.boardReply .primary').click()
  assert.deepEqual(visits,[{q:{employer:company.name,exact:'1'},tab:'jobs'}])
  assert.deepEqual(paths(),[submitPath])
})

test('a late successful read after timeout cannot claim publication or request a new file',async t=>{
  for(const phase of ['version','index']){
    const wait=Promise.withResolvers()
    const {send,check,$,calls,paths}=page(t,{discover:()=>phase==='version'?wait.promise:response(hint),
      read:()=>phase==='index'?wait.promise:response(index(company))})
    t.mock.timers.enable({apis:['setTimeout']})
    await send()
    await check()
    const before=paths()
    t.mock.timers.tick(10000)
    assert.equal(calls.at(-1).signal.aborted,true)
    wait.resolve(response(phase==='version'?hint:index(company)))
    await flush()
    assert.deepEqual(paths(),before)
    assertUnconfirmed($)
    t.mock.timers.reset()
  }
})

test('a late match preserves the next action when the keyboard user has already moved on',async t=>{
  const wait=Promise.withResolvers()
  const {w,send,check,$}=page(t,{read:()=>wait.promise})
  await send()
  await check()
  $('.boardReply .textLink').focus()
  wait.resolve(response(index(company)))
  await flush()
  assert.ok($('.boardExplore'))
  assert.equal(w.document.activeElement.textContent,'Add another company')
  w.document.activeElement.click()
  assert.equal(w.document.activeElement,$('#boardLink'))
})

test('a prefilled company URL never becomes a search filter, even in a restored draft',async t=>{
  const {w,dialog,$,check,paths,visits}=page(t)
  dialog.close()
  const initial='https://orchid.example/jobs?source=private'
  w.mapConfig.companyLinks.open({initial,scope:{q:initial}})
  assert.equal($('#boardLink').value,'https://orchid.example/jobs')
  assert.deepEqual(paths(),[])
  $('button[type=submit]').click()
  await flush()
  await check()
  assert.equal($('.boardScope'),null)
  $('.boardExplore').click()
  assert.deepEqual(visits,[{q:exact,tab:'jobs'}])
  assert.deepEqual(paths(),[submitPath,versionPath,hint.community])
})

test('a queued close event from a previous dialog does not dispose a new search',async t=>{
  const {w,open,send,check,dialog,$,paths}=page(t)
  await send('unknown.example')
  // Native close events can run in a later task, after the next showModal.
  dialog.open=false
  open()
  await send()
  dialog.dispatchEvent(new w.Event('close'))
  await check()
  assert.ok($('.boardExplore'))
  assert.deepEqual(paths(),[submitPath,submitPath,versionPath,hint.community])
  dialog.close()
  assert.equal($('.boardReply').textContent,'')
})
