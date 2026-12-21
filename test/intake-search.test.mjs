// Run both real browser controllers in the same document. No network,
// geolocation, catalog or persistent mailbox is involved in this suite.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {setImmediate as flush} from 'node:timers/promises'
import {JSDOM} from 'jsdom'
import EntitySearch from '../experiments/entities/model.js'

const company={state:'ready',name:'Example Lab',org:'e'.repeat(20),matches:7,countries:2,version:'v'}
function search(t,{resolve=()=>company,state={},count=()=>7,publisher=true}={}){
  const w=new JSDOM('<div id="app"><form id="heroForm"><input></form><button id="heroOptions"></button>'+
    '<form id="roleForm"><input></form><form id="find"><input></form></div><dialog><main></main></dialog>',
    {url:'https://map.test/map',runScripts:'outside-only'}).window
  t.after(()=>w.close())
  if(publisher)w.document.head.innerHTML='<meta name="company-progress">'
  const $=s=>w.document.querySelector(s)
  const node=(tag,text='',cls='')=>Object.assign(w.document.createElement(tag),{textContent:text,className:cls})
  const dialog=$('dialog'),contents=$('main'),atlas={highlight(){},flat:()=>true}
  const lookups=[],other=[],counts=[],opened=[]
  const full={matches:100,total:100,cards:[],places:[],local:{places:[]},countries:[]}
  dialog.close=()=>{dialog.open=false;dialog.dispatchEvent(new w.Event('close'))}
  const response=data=>({ok:true,json:async()=>data})
  Object.assign(w,{$,EntitySearch,node,dialog,contents,full,state,atlas,last:full,app:$('#app'),
    field:$('#find input'),roleEntry:$('#roleForm input'),restoreRole(){},roleLabel:'',storyModel:null,
    mapConfig:{version:'v'},activeCompany:null,orgCache:new Map(),reviewForEvaluation:null,
    entityIndex:'seed',readJSON:async()=>({seed:[],groups:{}}),sharedRead:(_k,s,load)=>load(s),
    visibleMap:()=>atlas,regional:{},cityControls:{},selected:()=>false,trackSearchViewport:()=>()=>{},
    hasFlag:()=>false,device:{saved:[]},fmt:String,countryName:()=> 'Spain',jobCountText:n=>n+' jobs',
    controlIcon:()=>node('i'),empty:()=>({}),explore:(filters,tab,personal,id)=>opened.push({filters,tab,id}),
    action:(s,onclick,cls)=>Object.assign(node('button',s,cls),{onclick,type:'button'}),
    external:(s,href)=>Object.assign(node('a',s),{href}),
    panel:title=>{dialog.open=true;contents.replaceChildren(Object.assign(node('h2',title),{id:'panelTitle'}))},
    mapData:async q=>{counts.push(q);return {...full,matches:count(q)}},
    fetch:async(url,options)=>{
      if(url==='/map-version.json')return response({})
      if(url!=='/map/intake/lookup'){other.push(url);return {ok:false}}
      const body=JSON.parse(options.body)
      lookups.push({body,options})
      return response({company:await resolve(body)})
    }})
  for(const file of ['public/intake.js','experiments/entities/search.js'])
    w.eval(readFileSync(file,'utf8'))
  function edit(value,kind='insertFromPaste',target='.entityInput'){
    $(target).value=value
    $(target).dispatchEvent(new w.InputEvent('input',{inputType:kind}))
  }
  const key=name=>$('.entityInput').dispatchEvent(new w.KeyboardEvent('keydown',{key:name,cancelable:true}))
  return {$,dialog,edit,key,lookups,other,counts,opened}
}

test('paste and immediate Enter on all three surfaces join one private lookup for the exact job',async t=>{
  for(const target of ['#heroForm input','#roleForm input','#find input']){
    const ui=search(t,{resolve:()=>({...company,jobId:42,jobTitle:'Researcher'})})
    const board='https://jobs.lever.co/Example'
    ui.edit(board+'/123?q=personal#private','insertFromPaste',target)
    ui.key('Enter')
    await flush()
    assert.equal(ui.lookups.length,1)
    const {body,options}=ui.lookups[0]
    assert.deepEqual(body,{board,job:board+'/123'})
    assert.equal(options.credentials,'omit')
    assert.equal(options.referrerPolicy,'no-referrer')
    assert.equal(ui.other.length+ui.counts.length,0)
    assert.equal(ui.opened.length,1)
    assert.equal(ui.opened[0].id,42)
    assert.equal(ui.opened[0].filters.org,company.org)
  }
})

test('a pasted website stays out of keyword previews and never submits itself for review',async t=>{
  for(const publisher of [true,false]){
    const ui=search(t,{publisher,resolve:()=>null})
    ui.$('#heroOptions').click()
    ui.edit('https://new.example/careers?email=private#token')
    await flush()
    if(publisher)assert.deepEqual(ui.lookups[0].body,{board:'https://new.example/'})
    else assert.equal(ui.lookups.length,0)
    ui.key('Enter')
    await flush()
    assert.equal(ui.$('#boardLink').value,'https://new.example/careers')
    assert.equal(ui.other.length+ui.counts.length+ui.opened.length,0)
    assert.equal(ui.$('dialog').classList.contains('entityDialog'),false)
  }
})

test('typing, private addresses and replaced drafts cannot initiate unwanted lookup or selection',async t=>{
  const first=Promise.withResolvers()
  const ui=search(t,{resolve:()=>first.promise})
  ui.$('#heroOptions').click()
  ui.edit('example.org','insertText')
  await flush()
  assert.equal(ui.lookups.length,0)
  ui.key('Enter')
  ui.edit('https://user:password@new.example/careers')
  ui.key('Enter')
  assert(ui.lookups[0].options.signal.aborted)
  first.resolve(company)
  await flush()
  assert.equal(ui.lookups.length,1)
  assert.equal(ui.other.length+ui.opened.length+ui.counts.length,0)
  assert(ui.$('.entitySubmit').disabled)
  assert.equal(ui.$('.linkChoice'),null)
})

test('a job without a unique employer opens the posting without constructing a company filter',async t=>{
  const hit={state:'posting',version:'v',jobId:12,jobTitle:'Researcher',name:'Namesake'}
  const ui=search(t,{resolve:()=>hit})
  ui.edit('https://boards.greenhouse.io/Example/jobs/12','insertFromPaste','#heroForm input')
  await flush()
  assert.equal(ui.$('.linkChoice bdi').textContent,hit.jobTitle)
  ui.key('Enter')
  assert.equal(ui.opened[0].id,hit.jobId)
  assert.deepEqual(Object.keys(ui.opened[0].filters),[])
  assert.equal(ui.other.length+ui.counts.length,0)
})

test('a filtered zero offers the narrowest recovery, selected explicitly and still scoped to the employer',async t=>{
  const ui=search(t,{state:{country:'ES',remote:'1'},count:q=>q.country?0:3})
  ui.$('#find input').click()
  ui.$('.refineQuery').click()
  ui.edit('example.org')
  ui.key('Enter')
  await flush()
  assert.equal(ui.opened.length,0)
  assert.equal(ui.$('.linkChoice bdi').textContent,'Without Spain')
  assert.equal(ui.other.length,0)
  assert.equal(ui.counts.filter(q=>q.org).length,3)
  ui.key('Enter')
  assert.equal(ui.opened.length,1)
  const {filters}=ui.opened[0]
  assert.equal(filters.remote,'1')
  assert(!filters.country)
  assert.equal(filters.org,company.org)
})

test('switching scope recounts the same verified employer without a second link request',async t=>{
  const ui=search(t,{state:{country:'ES'},count:query=>query.country?2:7})
  ui.$('#find input').click()
  ui.edit('example.org')
  await flush()
  assert.equal(ui.$('.entitySubmit').textContent,'View 7 jobs →')
  ui.$('.refineQuery').click()
  await flush()
  assert.equal(ui.$('.entitySubmit').textContent,'View 2 jobs →')
  ui.$('.newQuery').click()
  await flush()
  assert.equal(ui.$('.entitySubmit').textContent,'View 7 jobs →')
  assert.equal(ui.lookups.length,1)
  assert.equal(ui.counts.filter(q=>q.org).length,1)
})

test('a known board offers a labeled example without automatically opening an unrelated job',async t=>{
  const hit={state:'board',version:'v',jobId:42,jobTitle:'Researcher',name:'Example'}
  const ui=search(t,{resolve:body=>body.job?{state:'unmatched',version:'v',name:'Example'}:hit})
  ui.edit('https://boards.greenhouse.io/Example/jobs/12','insertFromPaste','#heroForm input')
  ui.key('Enter')
  await flush()
  assert.equal(ui.opened.length,0)
  assert.equal(ui.$('.entitySubmit').textContent,'Check board →')
  assert.equal(ui.$('.entityStatus').textContent,'No exact match')
  assert.doesNotMatch(ui.$('dialog').textContent,/Researcher/)
  ui.$('.entitySubmit').click()
  await flush()
  assert.equal(ui.lookups.length,2)
  assert.equal(ui.lookups[1].body.job,undefined)
  assert.equal(ui.opened.length,0)
  assert.equal(ui.$('.entitySubmit').textContent,'Open example →')
  assert.match(ui.$('.entityHint').textContent,/one of its listed jobs/)
  assert.equal(ui.$('#boardLink'),null)
  ui.$('.entitySubmit').click()
  assert.equal(ui.opened[0].id,42)
  assert.deepEqual(Object.keys(ui.opened[0].filters),[])
})

test('an empty board offers a new search without asking for the same company again',async t=>{
  const ui=search(t,{resolve:()=>({state:'empty',name:'Example'})})
  ui.edit('example.org','insertFromPaste','#heroForm input')
  ui.key('Enter')
  await flush()
  assert.equal(ui.$('.entityStatus').textContent,'No open jobs')
  assert.equal(ui.$('#boardLink'),null)
  ui.key('Enter')
  assert.equal(ui.$('.entityInput').value,'')
  assert.equal(ui.opened.length+ui.other.length,0)
})

test('clearing a link preserves the active search chips',async t=>{
  const ui=search(t,{state:{country:'ES',remote:'1'}})
  ui.$('#find input').click()
  ui.$('.refineQuery').click()
  ui.edit('example.org')
  await flush()
  assert.equal(ui.$('.entityClear').textContent,'Clear link')
  ui.$('.entityClear').click()
  await flush()
  assert.equal(ui.$('.entityInput').value,'')
  assert.equal(ui.$('.entityClear').textContent,'Clear all')
  assert.match(ui.$('.entityRail').textContent,/Spain.*Remote/)
  assert.equal(ui.opened.length,0)
})
