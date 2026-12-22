import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {setImmediate as flush} from 'node:timers/promises'
import {JSDOM} from 'jsdom'
import EntitySearch from '../experiments/entities/model.js'

// Exercise the real search controller, mobile CSS, chapter transition and query cache.
// Leave canvas painting and the final jobs list outside this focus test.
const read=file=>readFileSync(new URL('../'+file,import.meta.url),'utf8')
const html=read('public/index.html').replace('</head>','<style>'+read('experiments/story/preview.css')+'</style></head>')
const app=read('public/app.js')
const client=['public/links.js','public/data.js','public/panels.js','public/story.js'].map(read)
client.push(app.slice(app.indexOf('function searchFor('),app.indexOf("$('#find').onsubmit")),
  'drawStory=()=>{};showChapter(0)',read('experiments/entities/search.js'),read('experiments/story/preview.js'))
const company='FloraTest'
const world={total:4,matches:4,cards:[],places:[],countries:[],local:{places:[]}}
const role={type:'role',name:'Data engineer',n:4}

function page(t,{width=390,reduced=true,wait}={}){
  const w=new JSDOM(html,{url:'https://map.example/map',runScripts:'outside-only'}).window
  const {document}=w,$=s=>document.querySelector(s),dialog=$('#panel')
  const visible=selector=>w.getComputedStyle($(selector)).visibility==='visible'
  const requests=[],opened=[],updated=[],errors=[]
  w.addEventListener('error',event=>errors.push(event.message))
  t.after(()=>{w.close();assert.deepEqual(errors,[])})
  const noop=()=>{},atlas={opening:{aim:noop,begin:noop},highlight:noop,lights:noop,locations:noop,flat:()=>true,suspend:noop}
  // jsdom has no modal focus restoration and lets hidden controls take focus.
  // Browsers restore the opener synchronously, before dispatching close.
  let opener
  dialog.showModal=()=>{opener=document.activeElement;dialog.open=true}
  dialog.close=()=>{
    dialog.open=false
    opener.focus()
    w.queueMicrotask(()=>dialog.dispatchEvent(new w.Event('close')))
  }
  const next=$('#storyNext'),focus=next.focus.bind(next)
  next.focus=options=>{if(visible('#storyNext'))focus(options)}
  document.fonts={ready:Promise.resolve()}
  $('#opportunity').getBoundingClientRect=()=>({top:852,height:852})
  let frame
  const query=filters=>Object.fromEntries(Object.entries(filters).filter(([,v])=>v))
  Object.assign(w,{$,EntitySearch,app:document.body,field:$('#find input'),atlas,regional:atlas,visibleMap:()=>atlas,
    innerWidth:width,innerHeight:852,motion:{matches:reduced},paused:false,scrollTo:noop,scrollBy:noop,restoringStoryFocus:false,
    matchMedia:()=>({matches:width<1000,addEventListener:noop}),globeFrame:noop,ResizeObserver:class{observe(){}},
    requestAnimationFrame:fn=>{frame=fn;return 1},cancelAnimationFrame:()=>{frame=null},
    node:(tag,text='',cls='')=>Object.assign(document.createElement(tag),{textContent:text,className:cls}),
    full:world,last:world,empty:()=>({}),state:{},activeCompany:null,device:{saved:[]},cityControls:{},
    entityIndex:'manifest',hasFlag:()=>false,fmt:String,searchCounts:{allowed:()=>true},searchId:JSON.stringify,
    rememberSearch:noop,updateProfessionChips:noop,cityCopy:noop,toast:msg=>errors.push(msg),
    localExample:(data,local)=>({data,local,place:{code:'XX'}}),selected:()=>document.body.classList.contains('exploring'),
    explore:(filters,tab)=>opened.push([query(filters),tab]),pending:null,
    load:(filters,push,{tab})=>updated.push([query(filters),tab]),
    fetch:async(path,{body})=>{
      if(path==='manifest')return {ok:true,json:async()=>({seed:[role],groups:{da:'roles',fl:'employers'}})}
      if(path==='employers')return {ok:true,json:async()=>[{type:'company',name:company,n:4}]}
      if(path==='roles')return {ok:true,json:async()=>[role]}
      assert.equal(path,'/api/map')
      requests.push(body)
      if(wait)await wait
      return {ok:true,json:async()=>body.includes('cities=world')?{places:[]}:world}
    }})
  w.eval(client.join('\n;\n'))
  const hero=$('#heroForm input')
  function open(source=hero){
    source.focus()
    source.click()
    assert.equal(document.activeElement,$('.entityInput'))
  }
  function type(value){
    const input=$('.entityInput')
    input.value=value
    input.dispatchEvent(new w.InputEvent('input',{inputType:'insertText'}))
  }
  const key=name=>$('.entityInput').dispatchEvent(new w.KeyboardEvent('keydown',{key:name,bubbles:true,cancelable:true}))
  return {w,$,document,dialog,visible,requests,opened,updated,hero,open,type,key,finish:()=>frame(w.performance.now()+3000)}
}

test('a submitted story releases its restored input before focusing the mobile dock',async t=>{
  t.mock.timers.enable({apis:['setTimeout']})
  const {open,type,key,$,document,dialog,visible,requests,opened}=page(t)
  open()
  type(company)
  t.mock.timers.tick(900)
  await flush()
  assert.deepEqual(requests,['q='+company])
  key('Enter')
  await flush()
  assert.equal(dialog.open,false)
  assert.match($('#roleText').textContent,/4 jobs/)
  for(const control of ['.sceneDock','.storySteps','#expandMap'])assert.ok(visible(control),control)
  assert.equal(document.activeElement,$('#storyNext'))
  assert.match($('#storyAnnouncement').textContent,/Chapter 2/)
  assert.match($('#expandMap').textContent,/Explore jobs/)
  $('#expandMap').click()
  assert.deepEqual(opened,[[{q:company},'jobs']])
  assert.deepEqual(requests,['q='+company,'q='+company+'&cities=world&pulses=1'])
})

test('Show my map finishes the flight and a second submission updates this chapter',async t=>{
  const {open,type,key,$,document,visible,requests,opened,finish}=page(t,{reduced:false})
  open()
  type(company)
  $('.entityMap').click()
  await flush()
  assert.equal(visible('#expandMap'),true)
  finish()
  assert.equal(document.activeElement,$('#storyNext'))
  open($('#roleEntry'))
  type('TulipTest')
  key('Enter')
  await flush()
  assert.equal(document.activeElement,$('#roleForm'))
  assert.equal($('#roleForm').tabIndex,-1)
  assert.equal(visible('#expandMap'),true)
  $('#expandMap').click()
  assert.deepEqual(opened,[[{q:'TulipTest'},'jobs']])
  assert.deepEqual(requests,[company,'TulipTest'].flatMap(q=>['q='+q+'&action=results','q='+q+'&cities=world&pulses=1']))
})

test('the keyboard can choose a role suggestion without turning it into keywords',async t=>{
  const {open,type,key,$,document,dialog,visible,opened}=page(t)
  open()
  type(role.name)
  await flush()
  key('ArrowDown')
  key('ArrowDown')
  assert.equal($('.entityInput').getAttribute('aria-activedescendant'),$('.entityOption[aria-selected=true]').id)
  key('Enter')
  assert.equal(dialog.open,true)
  assert.equal(document.activeElement,$('.entityInput'))
  key('Enter')
  await flush()
  assert.equal(visible('#expandMap'),true)
  $('#expandMap').click()
  assert.deepEqual(opened,[[{entities:'[["role","Data engineer"]]'},'jobs']])
})

test('closing without submitting restores the opener and keeps the dock hidden while editing',async t=>{
  const {w,open,type,$,document,dialog,hero,visible,requests,opened}=page(t)
  open()
  type(company)
  dialog.dispatchEvent(new w.Event('cancel',{cancelable:true}))
  await flush()
  assert.equal(document.activeElement,hero)
  assert.equal(visible('#expandMap'),false)
  open($('#heroOptions'))
  $('#dismiss').click()
  await flush()
  assert.equal(document.activeElement,$('#heroOptions'))
  assert.equal(visible('#expandMap'),true)
  assert.deepEqual(requests,[])
  assert.deepEqual(opened,[])
})

test('a late story cannot take focus or change chapter during a new edit',async t=>{
  for(const reopen of [false,true]){
    const wait=Promise.withResolvers()
    const {open,type,key,$,document,hero,visible}=page(t,{wait:wait.promise})
    open()
    type(company)
    key('Enter')
    assert.equal(document.activeElement,$('#heroForm'))
    assert.equal(visible('#expandMap'),true)
    hero.focus()
    if(reopen){open();type('TulipTest')}
    wait.resolve()
    await flush()
    assert.equal(document.activeElement,reopen?$('.entityInput'):hero)
    if(reopen)assert.equal($('.entityInput').value,'TulipTest')
    assert.match($('#storyCount').textContent,/^01/)
    assert.equal($('#heroForm').hasAttribute('aria-busy'),false)
  }
})

test('See jobs and suggested interpretations still open the list directly',async t=>{
  for(const [text,button,expected] of [
    [company,'.entitySubmit',{q:company}],
    ['Data engineer remote','.entityPlan',{remote:'1',entities:'[["role","Data engineer"]]'}]
  ]){
    const {open,type,$,opened,dialog}=page(t)
    open()
    type(text)
    await flush()
    $(button).click()
    await flush()
    assert.equal(dialog.open,false)
    assert.deepEqual(opened,[[expected,'jobs']])
    assert.match($('#storyCount').textContent,/^01/)
  }
})

test('selecting the company suggestion preserves the exact employer filter',async t=>{
  const {open,type,key,document,opened,requests}=page(t)
  open()
  type(company)
  await flush()
  const names=[...document.querySelectorAll('.entityOption bdi')]
  names.find(el=>el.textContent===company).click()
  await flush()
  key('Enter')
  await flush()
  assert.deepEqual(opened,[[{employer:company,exact:'1'},'jobs']])
  const query='employer='+company+'&exact=1'
  assert.deepEqual(requests,[query,query+'&cities=world'])
})

test('refining the open map keeps its field, filters and navigation',async t=>{
  const {w,open,type,key,$,document,opened,updated}=page(t)
  document.body.classList.add('exploring')
  $('#explorer').hidden=false
  w.state.remote='1'
  open($('#find input'))
  $('.refineQuery').click()
  type(company)
  key('Enter')
  await flush()
  assert.equal(document.activeElement,$('#find input'))
  assert.deepEqual(opened,[])
  assert.deepEqual(updated,[[{remote:'1',q:company},'jobs']])
})

test('native mobile submit and desktop keyboard still reveal the story',async t=>{
  for(const width of [390,1280]){
    const {open,type,key,hero,document,$,visible,requests}=page(t,{width})
    if(width===390){
      hero.focus()
      hero.value=company
      $('#heroForm').requestSubmit()
    }else{
      open()
      type(company)
      key('Enter')
      assert.equal(document.activeElement,hero)
    }
    await flush()
    assert.equal(visible('#expandMap'),true)
    if(width===1280)assert.equal(document.activeElement,$('#storyNext'))
    assert.match($('#storyAnnouncement').textContent,/Chapter 2/)
    assert.equal(requests[0],'q='+company+'&action=results')
  }
})
