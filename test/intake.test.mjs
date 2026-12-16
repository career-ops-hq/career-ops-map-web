// All user-facing environments submit to the same route. Intercept fetch in
// automated tests so a synthetic fixture cannot enter the employer registry.
import {readFileSync as read} from 'node:fs'
import {setImmediate as flush} from 'node:timers/promises'
import {JSDOM} from 'jsdom'
import assert from 'node:assert/strict'
import test from 'node:test'
const script=read('public/intake.js','utf8')

function form(t,origin='https://career-ops.org',res){
  const w=new JSDOM('<a data-add-board href="/guide">Add a company</a><dialog><div></div></dialog>',
    {url:origin+'/map',runScripts:'outside-only'}).window
  t.after(()=>w.close())
  const calls=[],jobs=[]
  const $=q=>w.document.querySelector(q)
  const node=(tag,text,cls='')=>Object.assign(w.document.createElement(tag),{textContent:text,className:cls})
  Object.assign(w,{mapConfig:{api:origin},contents:$('div'),dialog:$('dialog'),panel(){},node,
    action:(s,onclick)=>Object.assign(node('button',s),{onclick}),external:(s,href)=>Object.assign(node('a',s),{href}),
    explore:(q,tab)=>jobs.push({q,tab}),
    fetch:async (url,options)=>{
      calls.push({url,...options})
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
  return {$,type,calls,jobs}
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
test('one click sends one board, omits tracking and opens the known employer',async t=>{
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
  assert.equal($('.boardReply em'),null)
  $('.boardReply button').click()
  assert.equal(jobs[0].q.employer,'Sample <em>name</em>')
  assert.equal(jobs[0].q.exact,'1')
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
    assert.match($('.boardReply').textContent,/Good news! Vercel is already on the map\./)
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
