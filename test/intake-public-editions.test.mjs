import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {setImmediate as flush} from 'node:timers/promises'
import {JSDOM} from 'jsdom'
import EntitySearch from '../experiments/entities/model.js'

// Use the browser's real search, edition selection and 410 handling. Only
// the map rendering, navigation and HTTP responses are simulated.
const script=file=>readFileSync(new URL('../'+file,import.meta.url),'utf8')
const story=script('public/story.js'),app=script('public/app.js')
const client=['public/links.js','public/data.js','public/intake.js','experiments/entities/search.js'].map(script)
client.push(story.slice(story.indexOf('function strongestCities('),story.indexOf('const roleForm=')),
  app.slice(app.indexOf('async function load('),app.indexOf('function selectCountry(')))
const shared='<meta name="map-editions" content="1">'
const receipts='<meta name="company-receipts" content="v1">'
const lab='<meta name="company-progress">'
const edition=(version,hash)=>({version,entities:'/map-assets/'+hash.repeat(24)+'-entity-index.json',
  companies:'/map-assets/'+hash.repeat(24)+'-companies.json'})
const base=edition('base','a'),next=edition('addition','b')
const employer={type:'org',name:'Orchid Collective',value:'c'.repeat(20),n:3}
const versionPath='/map-version.json'
const response=(data,status=200)=>({ok:status===200,status,json:async()=>data})

function page(t,{tags=shared,version=()=>response(next),results,exploring=false,assets=new Map()}={}){
  const full={matches:5,total:5,cards:[],places:[],local:{places:[]},countries:[],meta:{version:base.version}}
  const config={version:base.version,companyIndex:base.companies,entityIndex:base.entities,
    initial:{'q=orchid':{...full,total:0,matches:0}}}
  const w=new JSDOM(tags+'<script id="map-data" type="application/json">'+JSON.stringify(config)+'</script>'+
    '<div id="app"><form id="heroForm"><input></form><button id="heroOptions"></button>'+
    '<form id="roleForm"><input></form><form id="find"><input></form></div><dialog><main></main></dialog>'+
    '<div class="regional" hidden></div><div id="roleMode"></div><button id="roleJobs"></button>'+
    '<button id="roleShare"></button><div id="marketSource"></div><div id="explorer"></div>'+
    '<div id="found"></div><div id="sheetTotal"></div><button id="save"></button>'+
    '<button id="bookmark"></button><div id="stamp"></div>',
    {url:'https://map.example/map#explore?country=ES',runScripts:'outside-only'}).window
  t.after(()=>w.close())
  const $=s=>w.document.querySelector(s)
  const node=(tag,text='',cls='')=>Object.assign(w.document.createElement(tag),{textContent:text,className:cls})
  const dialog=$('dialog'),contents=$('main'),calls=[],shown=[],reloads=[],errors=[]
  const atlas={opening:{aim(){}},highlight(){},flat:()=>true}
  const noop=()=>{}
  let now=100000
  w.Date.now=()=>now
  $('#heroForm').onsubmit=()=>errors.push('Unexpected native fallback')
  dialog.close=()=>{dialog.open=false;dialog.dispatchEvent(new w.Event('close'))}
  Object.assign(w,{$,EntitySearch,node,dialog,contents,full,state:{},atlas,last:full,app:$('#app'),
    field:$('#find input'),roleEntry:$('#roleForm input'),roleForm:$('#roleForm'),roleMode:$('#roleMode'),
    restoreRole:noop,roleLabel:'',storyModel:null,activeCompany:null,orgCache:new Map(),reviewForEvaluation:null,
    entityIndex:base.entities,visibleMap:()=>atlas,regional:{},cityControls:{},selected:()=>exploring,
    trackSearchViewport:()=>noop,hasFlag:()=>false,device:{saved:[]},fmt:String,countryName:()=> 'Spain',
    controlIcon:()=>node('i'),empty:()=>({}),pending:null,view:'jobs',mapRoot:'/map',
    sync:noop,syncMobile:noop,show:data=>shown.push(data),pushContext:noop,sheetState:()=> 'split',
    ownSearch:false,searchId:JSON.stringify,incoming:false,
    params:s=>new URLSearchParams(Object.entries(s).filter(([,v])=>v)).toString(),
    action:(s,onclick,cls)=>Object.assign(node('button',s,cls),{onclick,type:'button'}),
    external:(s,href)=>Object.assign(node('a',s),{href}),
    panel:title=>{dialog.open=true;contents.replaceChildren(Object.assign(node('h2',title),{id:'panelTitle'}))},
    storyRequest:null,currentChapter:0,storyRegion:null,globeData:null,homePose:null,
    localExample:(data,local)=>({data,local,place:{code:'ES'}}),presentSearch:(q,model)=>shown.push(model.world),
    searched:noop,rememberSearch:noop,resetControl:noop,cityCopy:noop,updateProfessionChips:noop,
    measureStory:noop,goToChapter:noop,drawStory:noop,toast:message=>errors.push(message),
    searchCounts:{allowed:()=>true},metric:noop,
    navigation:{hash:w.location.hash,reload:()=>reloads.push(w.location.hash)},
    fetch:async(path,options)=>{
      calls.push({path,options})
      if(path===versionPath)return version()
      if(assets.has(path))return assets.get(path)
      if(path===base.entities||path===next.entities)return response({seed:path===next.entities?[employer]:[],groups:{}})
      if(path==='/api/map'){
        const params=new URLSearchParams(options.body)
        if(params.get('cities'))return response({places:[]})
        return results?.(params)??response({...full,matches:3,meta:{version:params.get('snapshot')}})
      }
      if(path==='/map/intake/lookup')return response({company:null})
      if(path==='/api/v1/companies')return response({results:[{status:'saved',
        progress:{ticket:'t'.repeat(32),host:'pending.example',state:'queued'}}]})
      return response(null,404)
    }})
  w.eval('(function(location){\n'+client.join('\n;\n')+'\n;window.mapConfig=mapConfig\n})(navigation)')
  const open=()=>$(exploring?'#find input':'#heroOptions').click()
  function edit(value,inputType='insertText'){
    const input=$('.entityInput')
    input.value=value
    input.dispatchEvent(new w.InputEvent('input',{inputType}))
  }
  const enter=()=>$('.entityInput').dispatchEvent(new w.KeyboardEvent('keydown',{key:'Enter',cancelable:true}))
  const requests=path=>calls.filter(c=>c.path===path)
  return {w,$,open,edit,enter,dialog,calls,requests,shown,reloads,errors,advance:ms=>{now+=ms}}
}

test('only opted-in readers and the private lab check editions, only the lab looks up links',async t=>{
  for(const tags of ['',shared.replace('"1"','"0"'),receipts,shared,shared+receipts,lab,lab+shared,lab+shared+receipts]){
    const {w,open,edit,requests,dialog}=page(t,{tags})
    const privateLab=tags.includes(lab)
    const enabled=privateLab||tags.includes(shared)
    assert.equal(typeof w.mapConfig.checkAdditions,enabled?'function':'undefined')
    assert.equal(!!w.mapConfig.companyLinks.lookup,privateLab)
    assert.equal(requests(versionPath).length,0)
    for(let i=0;i<2;i++){
      open()
      edit('https://pending.example/jobs?draft=private','insertFromPaste')
      await flush()
      dialog.close()
    }
    assert.equal(requests(versionPath).length,privateLab?2:enabled?1:0)
    assert.equal(requests('/map/intake/lookup').length,privateLab?2:0)
    assert.equal(requests('/api/map').length,0)
  }
})

test('after consolidation a recent receipt opens the current profile even with no community index',async t=>{
  const tags=shared+receipts
  const submit='/api/v1/companies',progress='/map/intake/progress'
  const first={ticket:'aB_-'.repeat(8),state:'ready',host:'pending.example',name:'Old Orchid',
    matches:1,countries:1,org:'e'.repeat(20),profile:{path:'/map/company/old-orchid'},version:base.version}
  const current={...first,version:next.version,name:employer.name,org:employer.value,matches:employer.n,countries:2,
    profile:{path:'/map/company/orchid-collective',index:next.companies}}
  const assets=new Map([[submit,response({results:[{status:'saved',progress:first}]})],[progress,response({progress:current})]])
  let served=base
  const {w,$,open,edit,enter,dialog,calls,requests,reloads,shown}=page(t,{tags,assets,version:()=>response(served)})
  open()
  edit('https://pending.example/careers?draft=private','insertFromPaste')
  enter()
  await flush()
  assert.equal($('#boardLink').value,'https://pending.example/careers')
  assert.equal(requests(submit).length,0)
  $('.boardForm button[type=submit]').click()
  await flush()
  assert.equal($('.boardLinks a')?.getAttribute('href'),first.profile.path)
  dialog.close()
  served={...next,community:null}
  await w.mapConfig.checkAdditions()
  assert.equal(w.mapConfig.newIndex.community,null)
  w.mapConfig.companyLinks.open()
  assert.equal($('.boardLinks a'),null)
  assert.equal(requests(progress).length,0)
  const before=calls.length
  $('.boardRecent').click()
  await flush()
  assert.deepEqual(calls.slice(before).map(c=>c.path),[progress])
  assert.deepEqual(JSON.parse(requests(progress)[0].options.body),{ticket:first.ticket})
  assert.equal($('.boardLinks a').getAttribute('href'),current.profile.path)
  assert.equal($('.boardCompany bdi').textContent,current.name)
  assert.match($('.boardExplore').textContent,/3 jobs/)
  assert.deepEqual(reloads,[])
  $('.boardExplore').click()
  assert.equal(reloads.length,1)
  assert.deepEqual(Object.fromEntries(new URLSearchParams(reloads[0].slice('#explore?'.length))),
    {org:current.org,employer:current.name,exact:'1',view:'jobs'})
  assert.deepEqual(shown,[])
  assert.equal(requests(submit).length,1)
  assert.equal(requests('/api/map').length,0)
  assert.equal(requests('/map/intake/lookup').length,0)
})

test('the public version check is anonymous and sharing still needs an explicit public submission',async t=>{
  const {w,$,open,edit,enter,calls}=page(t)
  open()
  edit('https://pending.example/jobs?draft=private#secret','insertFromPaste')
  enter()
  await flush()
  assert.equal($('#boardLink').value,'https://pending.example/jobs')
  assert.equal($('.boardHistory, .boardAuto'),null)
  const actions=()=>calls.filter(c=>c.path!==base.entities&&c.path!==next.entities)
  assert.deepEqual(actions().map(c=>c.path),[versionPath])
  const [{options}]=actions()
  assert.equal(options.method||'GET','GET')
  assert.equal(options.body,undefined)
  assert.equal(options.credentials,'omit')
  assert.equal(options.referrerPolicy,'no-referrer')
  assert.equal(options.redirect,'error')
  assert.equal(options.cache,'no-store')
  $('.boardForm button[type=submit]').click()
  await flush()
  w.mapConfig.companyLinks.opened()
  assert.deepEqual(actions().map(c=>c.path),[versionPath,'/api/v1/companies'])
  const submit=actions()[1].options
  assert.equal(submit.method,'POST')
  assert.deepEqual(JSON.parse(submit.body),{boards:['https://pending.example/jobs']})
  assert.equal(w.localStorage.length,0)
  assert.equal($('.boardProgress'),null)
  assert.match($('.boardReply').textContent,/saved for review/)
})

test('a shared reader never resumes a receipt or touches the private submission history',t=>{
  const {w,$,calls}=page(t)
  const reads=t.mock.method(w.Storage.prototype,'getItem')
  w.mapConfig.companyLinks.open({receipt:{ticket:'t'.repeat(32),host:'pending.example',state:'queued'}})
  assert.equal($('.boardProgress, .boardHistory, .boardAuto'),null)
  assert.equal($('.boardForm').hidden,false)
  assert.equal(reads.mock.callCount(),0)
  assert.equal(w.localStorage.length,0)
  assert.deepEqual(calls,[])
})

test('repeated openings share a check, keep the draft and refresh the dictionary on the next gesture',async t=>{
  const wait=Promise.withResolvers()
  let reply=wait.promise
  const {w,$,open,edit,dialog,requests,advance,reloads}=page(t,{version:()=>reply})
  open()
  edit('o')
  dialog.close()
  open()
  for(const q of ['o','or','orc','orchid'])edit(q)
  assert.equal(requests(versionPath).length,1)
  wait.resolve(response(next))
  await flush()
  assert.equal($('.entityInput').value,'orchid')
  assert.match($('.entityList').textContent,/Orchid Collective/)
  assert.equal(w.mapConfig.newIndex.version,next.version)
  assert.equal(w.mapConfig.version,base.version)
  assert.ok(requests(next.entities).length)
  assert.equal(requests(base.entities).length,0)
  dialog.close()
  open()
  await flush()
  assert.equal(requests(versionPath).length,1)
  dialog.close()
  advance(60000)
  assert.equal(requests(versionPath).length,1)
  // The same prefix is already cached, but the active edition rolled back.
  reply=response(base)
  open()
  edit('orchid')
  await flush()
  assert.equal(requests(versionPath).length,2)
  assert.equal(requests(base.entities).length,1)
  assert.doesNotMatch($('.entityList').textContent,/Orchid Collective/)
  assert.deepEqual(reloads,[])
})

test('a late profile update is staged, malformed and failed checks preserve the usable edition',async t=>{
  let answer
  const {w,advance,open,dialog,reloads,calls}=page(t,{version:()=>answer})
  const profiles={...base,companies:next.companies}
  async function check(value){
    answer=value
    advance(60000)
    open()
    await flush()
    dialog.close()
  }
  await check(response(profiles))
  assert.equal(w.mapConfig.newIndex,profiles)
  assert.equal(w.mapConfig.companyIndex,base.companies)
  for(const invalid of [{version:' '},{version:1},{entities:[next.entities]},
    {entities:'https://outside.invalid'+next.entities},{companies:next.companies+'?x=1'},{companies:null}]){
    await check(response({...next,...invalid}))
    assert.equal(w.mapConfig.newIndex,profiles)
  }
  await check(response(null,503))
  assert.equal(w.mapConfig.newIndex,profiles)
  await check(response(base))
  assert.equal(w.mapConfig.newIndex,null)
  assert.ok(calls.every(({path})=>path===versionPath||path===base.entities))
  assert.deepEqual(reloads,[])
})

test('immediate story confirmation waits for the new snapshot even with an embedded result',async t=>{
  const wait=Promise.withResolvers()
  const {open,edit,enter,requests,shown,dialog,reloads,errors}=page(t,{version:()=>wait.promise})
  open()
  edit('orchid')
  enter()
  await flush()
  assert.equal(dialog.open,false)
  assert.equal(requests('/api/map').length,0)
  assert.equal(shown.length,0)
  wait.resolve(response(next))
  await flush()
  assert.deepEqual(errors,[])
  assert.equal(shown.length,1)
  assert.equal(shown[0].matches,3)
  assert.equal(shown[0].meta.version,next.version)
  assert.equal(requests(base.entities).length,0)
  for(const {options} of requests('/api/map')){
    const params=new URLSearchParams(options.body)
    assert.equal(params.get('snapshot'),next.version)
    assert.equal(params.has('compact'),false)
  }
  assert.deepEqual(reloads,[])
})

test('the explorer reopens the new employer filter once and never navigates while editing',async t=>{
  const {w,open,edit,enter,reloads,requests}=page(t,{exploring:true})
  open()
  edit('orchid')
  await flush()
  const match=[...w.document.querySelectorAll('.entityOption bdi')].find(el=>el.textContent===employer.name)
  assert.ok(match)
  match.click()
  await flush()
  const preview=new URLSearchParams(requests('/api/map')[0].options.body)
  assert.equal(preview.get('org'),employer.value)
  assert.equal(preview.get('snapshot'),next.version)
  assert.deepEqual(reloads,[])
  enter()
  await flush()
  assert.equal(reloads.length,1)
  const filters=new URLSearchParams(reloads[0].slice('#explore?'.length))
  assert.equal(filters.get('org'),employer.value)
  assert.equal(filters.get('employer'),employer.name)
})

test('a submitted story can recover immediately from 410 and never loops on a second 410',async t=>{
  for(const failTwice of [false,true]){
    let checks=0
    const {open,edit,enter,requests,shown,errors}=page(t,{version:()=>response(++checks===1?base:next),
      results:params=>failTwice||params.get('snapshot')===base.version?response(null,410):null})
    open()
    await flush()
    edit('botany')
    enter()
    await flush()
    assert.equal(checks,2)
    const searches=requests('/api/map').map(c=>new URLSearchParams(c.options.body)).filter(p=>!p.has('cities'))
    assert.deepEqual(searches.map(p=>p.get('snapshot')),[base.version,next.version])
    assert.equal(errors.length,failTwice?1:0)
    assert.equal(shown.length,failTwice?0:1)
  }
})

test('the explorer can refresh a recent check after 410 and reopen the same search once',async t=>{
  let checks=0
  const {open,edit,enter,requests,reloads}=page(t,{exploring:true,
    version:()=>response(++checks===1?base:next),results:()=>response(null,410)})
  open()
  await flush()
  edit('botany')
  enter()
  await flush()
  assert.equal(requests('/api/map').length,1)
  assert.equal(checks,2)
  assert.equal(reloads.length,1)
  assert.equal(new URLSearchParams(reloads[0].slice('#explore?'.length)).get('q'),'botany')
})

test('pressing Enter in Explore while the version check is pending reopens the submitted search once',async t=>{
  const wait=Promise.withResolvers()
  const {open,edit,enter,requests,reloads,dialog}=page(t,{exploring:true,version:()=>wait.promise})
  open()
  edit('orchid')
  enter()
  await flush()
  assert.equal(dialog.open,false)
  assert.deepEqual(reloads,[])
  wait.resolve(response(next))
  await flush()
  assert.equal(reloads.length,1)
  assert.equal(new URLSearchParams(reloads[0].slice('#explore?'.length)).get('q'),'orchid')
  assert.equal(requests('/api/map').length,0)
  assert.equal(requests(base.entities).length,0)
})

test('pointer entry before a click never fetches the retired index or unused prefixes',async t=>{
  for(const field of ['#heroForm input','#roleForm input','#find input']){
    const wait=Promise.withResolvers()
    const prefix='/map-assets/'+'c'.repeat(24)+'-entities.json'
    const assets=new Map([
      [base.entities,response(null,404)],
      [next.entities,response({seed:[],groups:{or:prefix,zz:'unused.json'}})],
      [prefix,response([employer])]
    ])
    const {w,$,edit,requests,calls,advance}=page(t,{version:()=>wait.promise,assets})
    // A real click crosses the field first. Let the browser dispatch the
    // speculative read before the click, then keep the edition unresolved.
    $(field).dispatchEvent(new w.Event('pointerenter'))
    await flush()
    assert.deepEqual(calls.map(c=>c.path),[],field)
    $(field).click()
    for(const text of ['zz','o','or',employer.name]){
      edit(text)
      await flush()
    }
    const before=calls.map(c=>c.path)
    advance(300)
    wait.resolve(response(next))
    await flush()
    assert.deepEqual(before,[versionPath],field)
    assert.deepEqual(calls.map(c=>c.path),[versionPath,next.entities,prefix],field)
    assert.equal(requests(base.entities).length,0)
    assert.equal($('.entityInput').value,employer.name)
    assert.equal(w.document.activeElement,$('.entityInput'))
    assert.ok([...w.document.querySelectorAll('.entityOption bdi')].some(el=>el.textContent===employer.name))
  }
})

test('static search still warms its seed once on pointer entry without checking a version',async t=>{
  const {w,$,calls}=page(t,{tags:''})
  const field=$('#heroForm input')
  field.dispatchEvent(new w.Event('pointerenter'))
  await flush()
  assert.deepEqual(calls.map(c=>c.path),[base.entities])
  field.click()
  await flush()
  assert.deepEqual(calls.map(c=>c.path),[base.entities])
})

test('closing the dialog while checking the edition does not start a retired dictionary read',async t=>{
  const wait=Promise.withResolvers()
  const {open,edit,dialog,calls,$}=page(t,{version:()=>wait.promise})
  open()
  edit('orchid')
  await flush()
  dialog.close()
  wait.resolve(response(next))
  await flush()
  assert.deepEqual(calls.map(c=>c.path),[versionPath])
  open()
  edit('orchid')
  await flush()
  assert.deepEqual(calls.map(c=>c.path),[versionPath,next.entities])
  assert.match($('.entityList').textContent,/Orchid Collective/)
})

test('ArrowDown and immediate Enter keep a submitted phrase alive through an edition change',async t=>{
  const wait=Promise.withResolvers()
  const {w,$,edit,enter,reloads,requests}=page(t,{exploring:true,version:()=>wait.promise})
  $('#find input').dispatchEvent(new w.KeyboardEvent('keydown',{key:'ArrowDown',cancelable:true}))
  edit('designer in snowtown')
  enter()
  await flush()
  assert.equal(requests(base.entities).length,0)
  wait.resolve(response(next))
  await flush()
  assert.equal(requests(base.entities).length,0)
  assert.equal(reloads.length,1)
  assert.equal(new URLSearchParams(reloads[0].slice('#explore?'.length)).get('q'),'designer in snowtown')
})

test('native Enter before the first input checks the edition before probing a possible departure',async t=>{
  const town={type:'city',name:'Meadowgate',value:'2',cc:'ES',region:'Central',originOnly:true,commute:true,drive:'30'}
  const prefix='/map-assets/'+'d'.repeat(24)+'-entities.json'
  const assets=new Map([[next.entities,response({seed:[],groups:{me:prefix}})],[prefix,response([town])]])
  for(const tags of [shared,lab]){
    const wait=Promise.withResolvers()
    const {w,$,calls,errors}=page(t,{version:()=>wait.promise,assets,tags})
    w.mapConfig.terrain={departures:true}
    $('#heroForm input').value=town.name
    const submit=$('#heroForm').onsubmit({preventDefault(){}})
    await flush()
    const before=calls.map(c=>c.path)
    wait.resolve(response(next))
    await submit
    assert.deepEqual(before,[versionPath])
    assert.deepEqual(calls.map(c=>c.path),[versionPath,next.entities,prefix])
    assert.deepEqual(errors,[])
    assert.match($('.entityPlan').textContent,/Meadowgate/)
    assert.equal($('.entityPlan').getAttribute('aria-selected'),'true')
  }
})

test('a failed check leaves the original dictionary usable, a failed dictionary still allows free text',async t=>{
  const fallback=page(t,{version:()=>{throw new TypeError('Network unavailable')},assets:new Map([
    [base.entities,response({seed:[employer],groups:{}})]
  ])})
  fallback.open()
  fallback.edit('orchid')
  await flush()
  assert.deepEqual(fallback.calls.map(c=>c.path),[versionPath,base.entities])
  assert.match(fallback.$('.entityList').textContent,/Orchid Collective/)
  const {open,edit,enter,$,shown,requests}=page(t,{assets:new Map([[next.entities,response(null,404)]])})
  open()
  edit('botany')
  await flush()
  assert.match($('.entityHint').textContent,/Suggestions unavailable/)
  enter()
  await flush()
  assert.equal(shown[0].meta.version,next.version)
  assert.equal(requests(base.entities).length,0)
})

test('the edition reply does not restart the keyboard preview delay',async t=>{
  const wait=Promise.withResolvers()
  const {open,edit,requests,advance}=page(t,{version:()=>wait.promise})
  t.mock.timers.enable({apis:['setTimeout']})
  const tick=async ms=>{advance(ms);t.mock.timers.tick(ms);await flush()}
  open()
  edit('orchid')
  await tick(300)
  assert.equal(requests('/api/map').length,0)
  wait.resolve(response(next))
  await flush()
  const delay=EntitySearch.previewDelay()(0,'insertText')
  await tick(delay-300-1)
  assert.equal(requests('/api/map').length,0)
  await tick(1)
  assert.equal(requests('/api/map').length,1)
  assert.equal(new URLSearchParams(requests('/api/map')[0].options.body).get('snapshot'),next.version)
})

test('a late failure of the previous manifest cannot evict the new one',async t=>{
  const slow=Promise.withResolvers()
  let current=base
  const {open,edit,requests,dialog,advance,$}=page(t,{version:()=>response(current),assets:new Map([[base.entities,slow.promise]])})
  open()
  await flush()
  assert.equal(requests(base.entities).length,1)
  dialog.close()
  current=next
  advance(60000)
  open()
  edit('orchid')
  await flush()
  assert.equal(requests(next.entities).length,1)
  assert.match($('.entityList').textContent,/Orchid Collective/)
  slow.resolve(response(null,404))
  await flush()
  edit('garden')
  await flush()
  assert.equal(requests(next.entities).length,1)
})
