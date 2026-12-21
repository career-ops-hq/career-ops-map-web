import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {setImmediate as flush} from 'node:timers/promises'
import {JSDOM} from 'jsdom'

// Run the actual public form. Hold each response until the test has observed
// the intermediate UI, including requests that finish after cancellation.
const script=readFileSync('public/intake.js','utf8')
const tags='<meta name="map-editions" content="1"><meta name="company-receipts" content="v1">'
const hostApi='<meta name="company-receipt-api" content="host">'
const submit='/api/v1/companies',progress='/map/intake/progress'
const hostProgress='/api/v1/companies/progress'
const key='career-ops.map.pilot-receipts.v1'
const host='orchid.example',ticket='ab_-'.repeat(8)
const ready={name:'Orchid Collective',org:'e'.repeat(20),matches:3,countries:2,
  version:'current',profile:{path:'/map/company/orchid-collective'}}
const receipt=state=>({ticket,state,...(state==='ready'?ready:{})})
const saved=state=>({results:[{status:'saved',progress:{host,...receipt(state)}}]})
const status=state=>({progress:receipt(state)})

function page(t,{hostReceipts=false}={}){
  t.mock.timers.enable({apis:['setTimeout']})
  const meta=tags+(hostReceipts?hostApi:'')
  const w=new JSDOM(meta+'<dialog><button id="dismiss">Close</button><main></main></dialog>',
    {url:'https://replica.example/map',runScripts:'outside-only'}).window
  t.after(()=>w.close())
  const $=selector=>w.document.querySelector(selector)
  const node=(tag,text='',cls='')=>Object.assign(w.document.createElement(tag),{textContent:text,className:cls})
  const dialog=$('dialog'),contents=$('main'),calls=[]
  const open=()=>w.mapConfig.companyLinks.open()
  const records=()=>JSON.parse(w.localStorage.getItem(key)||'[]')
  let now=0,ticks=0
  w.performance.now=()=>now
  w.Date.now=()=>1_800_000_000_000+now
  Object.defineProperty(w.document,'hidden',{value:false})
  dialog.close=()=>{dialog.open=false;dialog.dispatchEvent(new w.Event('close'))}
  $('#dismiss').onclick=()=>dialog.close()
  // A removed clock can still leak a recurring callback. Observe both
  // scheduling APIs without depending on which one drives the display.
  for(const name of ['setTimeout','setInterval']){
    const schedule=w[name]
    w[name]=(fn,delay,...args)=>schedule.call(w,()=>{ticks++;fn.apply(w,args)},delay)
  }
  Object.assign(w,{mapConfig:{version:ready.version},dialog,contents,node,
    panel:()=>{contents.replaceChildren();dialog.open=true},
    action:(s,onclick,cls)=>Object.assign(node('button',s,cls),{onclick,type:'button'}),
    external:(s,href)=>Object.assign(node('a',s),{href}),controlIcon:()=>node('i'),
    fetch:(path,options)=>{
      const {promise,resolve}=Promise.withResolvers()
      calls.push({path,at:now,...options,resolve})
      return promise
    }})
  w.eval(script)
  open()

  async function tick(ms){
    // jsdom reschedules intervals with timeouts. Advance the monotonic
    // and wall clocks together so a minute still includes second ticks.
    while(ms>0){
      const step=Math.min(ms,1000)
      now+=step
      t.mock.timers.tick(step)
      ms-=step
    }
    await flush()
  }
  async function answer(body,code=200){
    const call=calls.at(-1)
    assert.ok(call?.resolve,'Expected an outstanding request')
    call.resolve({status:code,ok:code>=200&&code<300,json:async()=>body})
    delete call.resolve
    await flush()
  }
  async function send(state){
    const before=calls.length
    const input=$('#boardLink'),button=$('button[type=submit]')
    input.value=host+'/careers?draft=private#apply'
    input.dispatchEvent(new w.Event('input'))
    assert.equal(button.disabled,false)
    button.click()
    button.click()
    await flush()
    assert.equal(calls.length,before+1)
    assert.equal(calls.at(-1).path,submit)
    assert.deepEqual(JSON.parse(calls.at(-1).body),{boards:['https://'+host+'/careers']})
    assert.equal($('.boardForm').getAttribute('aria-busy'),'true')
    assert.equal(button.disabled,true)
    if(state)await answer(saved(state),202)
  }
  function noWait(){
    assert.equal($('.boardWait, .boardWaitTrack, .boardWaitInfo, .boardWaitClock, [role=progressbar]'),null)
  }
  async function idle(ms=120000){
    noWait()
    const requests=calls.length,callbacks=ticks
    await tick(ms)
    assert.equal(calls.length,requests,'No background requests after leaving the wait')
    assert.equal(ticks,callbacks,'The display timer must stop too')
    noWait()
  }
  // Check outside fetch so a product catch block cannot swallow failures.
  t.after(()=>{
    for(const call of calls){
      assert.equal(call.headers?.['X-Career-Ops-Receipt'],hostReceipts&&call.path===submit?'1':undefined)
      if(call.path==='/map-version.json')continue
      assert.equal(call.method,'POST')
      if(call.path===submit)continue
      assert.equal(call.path,hostReceipts?hostProgress:progress)
      assert.deepEqual(JSON.parse(call.body),{ticket})
    }
  })
  return {w,$,open,records,calls,send,answer,tick,idle,noWait,snapshot:()=>w.document.body.cloneNode(true)}
}

// Assert on snapshots after the real request and cleanup paths have run.
// Do not tie copy, clock scheduling or CSS animation to a particular design.
function waitSeconds(body,phase){
  const waits=body.querySelectorAll('.boardWait')
  assert.equal(waits.length,1,phase+' needs one .boardWait')
  const [wait]=waits
  assert.ok(wait.closest('.boardReply'))
  assert.equal(wait.dataset.phase,phase)
  const header=body.querySelector('.boardCompany')
  if(phase==='sending'||phase==='refreshing')assert.equal(header,null)
  else{
    assert.ok(header)
    assert.ok(header.compareDocumentPosition(wait)&header.DOCUMENT_POSITION_FOLLOWING)
  }
  assert.equal(wait.childElementCount,2)
  const [track,info]=wait.children
  assert.ok(track.matches('div.boardWaitTrack[role="progressbar"]'))
  assert.equal(track.closest('[hidden], [aria-hidden="true"]'),null)
  assert.ok(track.getAttribute('aria-label')?.trim())
  assert.equal(track.hasAttribute('aria-valuenow'),false)
  assert.equal(track.childElementCount,1)
  assert.ok(track.firstElementChild.matches('span.boardWaitFill'))
  assert.equal(track.textContent.trim(),'')
  assert.ok(info.matches('div.boardWaitInfo'))
  assert.equal(info.childElementCount,2)
  const [hint,clock]=info.children
  assert.ok(hint.matches('span.boardWaitHint'))
  assert.match(hint.textContent,/[a-z]/i)
  assert.ok(clock.matches('span.boardWaitClock[aria-hidden="true"]'))
  assert.match(clock.textContent,/^\d+:[0-5]\d$/)
  const spoken=[hint.textContent,track.getAttribute('aria-label'),track.getAttribute('aria-valuetext')].join(' ')
  assert.doesNotMatch(spoken,/%|\bETA\b|\d+:\d\d|\b\d+\s*(?:seconds?|minutes?)\s+(?:left|remaining)\b/i)
  assert.doesNotMatch(wait.outerHTML,/\/careers|draft=private|#apply/)
  assert.ok(!wait.outerHTML.includes(ticket))
  const [minutes,seconds]=clock.textContent.split(':').map(Number)
  return minutes*60+seconds
}

test('sending shows a single elapsed wait before acknowledgement and stops on review',async t=>{
  const {w,$,send,calls,tick,snapshot,answer,idle,records}=page(t)
  await send()
  assert.equal($('.boardProgress'),null)
  assert.equal($('button[type=submit]').textContent,'Sending…')
  const first=snapshot()
  await tick(3000)
  const later=snapshot()
  assert.equal(calls.length,1)
  assert.deepEqual(records(),[])
  await answer(saved('review'),202)
  assert.equal($('.boardProgress').dataset.stage,'review')
  assert.equal($('.boardCompany strong').textContent,'Saved for review')
  assert.equal(w.document.activeElement,$('.boardCheck'))
  await idle()
  assert.equal(waitSeconds(first,'sending'),0)
  assert.ok(waitSeconds(later,'sending')>0)
})

test('closing a queued receipt cancels its scheduled poll and reopening starts a fresh clock',async t=>{
  const {w,$,send,open,calls,tick,answer,snapshot,idle,records}=page(t)
  await send('queued')
  await tick(2000)
  const savedRows=records()
  $('#dismiss').click()
  await idle(65000)
  open()
  $('.boardRecent').click()
  await flush()
  assert.deepEqual(calls.map(c=>c.path),[submit,progress])
  assert.equal($('.boardReply').getAttribute('aria-busy'),'true')
  assert.equal(w.document.activeElement,$('.boardReply'))
  assert.equal($('.boardProgress'),null)
  const first=snapshot()
  await tick(2000)
  const later=snapshot()
  await answer(status('ready'))
  assert.equal($('.boardProgress').dataset.stage,'ready')
  assert.equal(w.document.activeElement,$('.boardExplore'))
  assert.deepEqual(records(),savedRows)
  await idle()
  assert.equal(waitSeconds(first,'refreshing'),0)
  assert.ok(waitSeconds(later,'refreshing')>0)
})

test('automatic progress follows actual receipt stages through publication, preserving close focus',async t=>{
  const {w,$,send,calls,tick,answer,snapshot,idle}=page(t)
  await send('queued')
  assert.equal($('.boardCompany strong').textContent,'Link saved. Waiting for a check')
  $('#dismiss').focus()
  const views=[['queued',snapshot()]]
  for(const [i,state] of ['finding','checking','branding','mapping','indexing','publishing','ready'].entries()){
    const due=4000+10000*i
    await tick(due-w.performance.now()-1)
    assert.equal(calls.length,i+1)
    await tick(1)
    assert.equal(calls.length,i+2)
    assert.equal(calls.at(-1).at,due)
    if(i===0){
      // Starting a slow poll is not evidence that the queue advanced.
      await tick(3000)
      views.push(['queued',snapshot()])
    }
    assert.equal($('.boardProgress').dataset.stage,views.at(-1)[0])
    assert.equal($('.boardExplore'),null)
    await answer(status(state))
    assert.equal($('.boardProgress').dataset.stage,state)
    assert.equal(w.document.activeElement,$('#dismiss'))
    if(state!=='ready')views.push([state,snapshot()])
  }
  assert.equal($('.boardExplore').getAttribute('aria-label'),'View 3 jobs at '+ready.name)
  await idle()
  for(const [phase,body] of views)waitSeconds(body,phase)
})

test('a long queue counts up across a minute without advancing the stage or storing elapsed time',async t=>{
  const {w,$,send,calls,tick,answer,snapshot,records,idle}=page(t)
  await send('queued')
  const first=snapshot()
  const row={ticket,label:host,expires:w.Date.now()+30*86400000}
  for(let i=0;i<7;i++){
    await tick(i?10000:4000)
    assert.equal(calls.length,i+2)
    await answer(status('queued'))
    assert.equal($('.boardProgress').dataset.stage,'queued')
    assert.deepEqual(records(),[row])
  }
  const later=snapshot()
  assert.deepEqual(Object.keys(w.localStorage),[key])
  assert.equal(w.sessionStorage.length,0)
  await tick(10000)
  await answer(status('review'))
  assert.equal($('.boardCompany strong').textContent,'Saved for review')
  await idle()
  assert.equal(waitSeconds(first,'queued'),0)
  const elapsed=waitSeconds(later,'queued')
  assert.ok(elapsed>=63&&elapsed<=64,'The same queue has been visible for 64 seconds')
})

test('manual and completed receipt states never keep a clock or schedule another read',async t=>{
  const {$,send,idle}=page(t)
  for(const state of ['review','paused','empty','excluded','ready']){
    await send(state)
    assert.equal($('.boardProgress').dataset.stage,state)
    assert.equal(!!$('.boardExplore'),state==='ready')
    await idle()
    $('.boardAnother').click()
  }
})

test('a submission without a receipt has no timed progress, even during a manual map check',async t=>{
  const {$,send,calls,answer,tick,idle,noWait,records}=page(t)
  await send()
  await answer({results:[{status:'saved'}]},202)
  assert.equal($('.boardReply').dataset.state,'received')
  assert.deepEqual(records(),[])
  noWait()
  $('.boardCheck').click()
  await tick(2000)
  assert.deepEqual(calls.map(c=>c.path),[submit,'/map-version.json'])
  assert.equal($('.boardCheck').getAttribute('aria-busy'),'true')
  noWait()
  await answer({version:'current',community:null})
  assert.match($('.boardReceipt').textContent,/No confirmed match/)
  await idle()
})

test('a missed host notification keeps the one-off public map check for both accepted outcomes',async t=>{
  const {$,calls,send,answer,idle,records}=page(t,{hostReceipts:true})
  for(const outcome of ['saved','unreadable']){
    await send()
    await answer({results:[{status:outcome}]},202)
    assert.match($('.boardReceipt').textContent,/saved for review/i)
    assert.deepEqual(records(),[])
    await idle()
    $('.boardCheck').click()
    const request=calls.at(-1)
    assert.equal(request.path,'/map-version.json')
    assert.equal(request.method,'GET')
    assert.equal(request.body,undefined)
    await answer({version:'current',community:null})
    assert.match($('.boardReceipt').textContent,/No confirmed match/)
    assert.equal($('.boardExplore'),null)
    await idle()
    $('.boardReply .textLink').click()
  }
  assert.deepEqual(calls.map(c=>c.path),[submit,'/map-version.json',submit,'/map-version.json'])
})

test('a rejected or timed out submission leaves an editable form without a stale clock',async t=>{
  const {$,send,calls,answer,tick,idle,records}=page(t)
  await send()
  await answer(null,429)
  assert.match($('.boardReply').textContent,/Too many requests/)
  await idle()
  await send()
  await tick(10000)
  assert.equal(calls.at(-1).signal.aborted,true)
  await answer(saved('queued'),202)
  assert.match($('.boardReply').textContent,/couldn’t confirm/)
  assert.equal($('button[type=submit]').disabled,false)
  assert.deepEqual(records(),[])
  await idle()
})

test('a failed poll and an expired retry stop the wait without losing the ticket',async t=>{
  const {w,$,send,calls,tick,answer,idle,snapshot}=page(t)
  await send('checking')
  await tick(4000)
  await answer(null,503)
  assert.equal($('.boardProgress'),null)
  assert.equal(w.document.activeElement,$('.boardCheck'))
  await idle()
  $('.boardCheck').click()
  await flush()
  const retry=snapshot()
  await tick(8000)
  assert.equal(calls.at(-1).signal.aborted,true)
  await answer(status('queued'))
  assert.equal($('.boardProgress'),null)
  assert.equal(w.document.activeElement,$('.boardCheck'))
  await idle()
  $('.boardCheck').click()
  await answer(status('ready'))
  assert.deepEqual(calls.map(c=>c.path),[submit,progress,progress,progress])
  assert.equal(w.document.activeElement,$('.boardExplore'))
  await idle()
  assert.equal(waitSeconds(retry,'refreshing'),0)
})

test('closing during submission discards a late acknowledgement and stops the display timer',async t=>{
  const {$,send,calls,answer,records,idle}=page(t)
  await send()
  $('#dismiss').click()
  assert.equal(calls[0].signal.aborted,true)
  await idle(2000)
  await answer(saved('queued'),202)
  assert.deepEqual(records(),[])
  assert.equal($('.boardReply').textContent,'')
  await idle()
})

for(const exit of ['close','another','replace'])test(exit+' stops an active wait and ignores a late poll',async t=>{
  const {w,$,open,send,calls,tick,answer,idle}=page(t)
  await send('mapping')
  await tick(4000)
  assert.equal(calls.length,2)
  assert.equal($('.boardProgress').dataset.stage,'mapping')
  if(exit==='replace'){
    // A different panel can detach the old reply without a close event.
    // Let its timer notice that it has lost its target.
    open()
    await tick(2000)
  }else{
    $(exit==='close'?'#dismiss':'.boardAnother').click()
    assert.equal(calls[1].signal.aborted,true)
    await idle(2000)
    if(exit==='close')open()
  }
  if(exit!=='another')$('#boardLink').focus()
  await answer(status('publishing'))
  assert.equal($('.boardReply').textContent,'')
  assert.equal(w.document.activeElement,$('#boardLink'))
  await idle()
})

test('the twelfth automatic check retires the wait until an explicit new request',async t=>{
  const {w,$,send,calls,tick,answer,idle,snapshot}=page(t)
  await send('indexing')
  for(let i=0;i<11;i++){
    await tick(i?10000:4000)
    assert.equal(calls.length,i+2)
    assert.equal(calls.at(-1).at,4000+10000*i)
    await answer(status('publishing'))
  }
  const last=snapshot()
  await tick(10000)
  assert.equal(calls.length,13)
  assert.equal(calls.at(-1).at,114000)
  await answer(status('publishing'))
  assert.match($('.boardReason').textContent,/Automatic checks have stopped/)
  assert.equal(w.document.activeElement,$('.boardCheck'))
  await idle()
  $('.boardCheck').click()
  await answer(status('checking'))
  assert.equal(calls.length,14)
  assert.equal($('.boardProgress').dataset.stage,'checking')
  assert.match($('.boardReason').textContent,/Automatic checks have stopped/)
  await idle()
  waitSeconds(last,'publishing')
})

test('an unreadable host submission shares the twelve-check budget and can finish on a manual read',async t=>{
  const {w,$,send,calls,tick,answer,idle,snapshot}=page(t,{hostReceipts:true})
  await send()
  await answer({results:[{status:'unreadable',progress:{host,...receipt('queued')}}]},202)
  waitSeconds(snapshot(),'queued')
  for(let i=0;i<12;i++){
    await tick(i?10000:4000)
    assert.equal(calls.length,i+2)
    assert.equal(calls.at(-1).at,4000+10000*i)
    assert.equal($('.boardExplore, .boardLinks'),null)
    await answer(status(i?'publishing':'checking'))
  }
  assert.match($('.boardReason').textContent,/Automatic checks have stopped/)
  assert.equal(w.document.activeElement,$('.boardCheck'))
  await idle()
  $('.boardCheck').click()
  waitSeconds(snapshot(),'refreshing')
  await answer(status('ready'))
  assert.equal($('.boardExplore').getAttribute('aria-label'),'View 3 jobs at '+ready.name)
  assert.equal(w.document.activeElement,$('.boardExplore'))
  assert.deepEqual(calls.map(c=>c.path),[submit,...Array(13).fill(hostProgress)])
  await idle()
})
