// Exercise the browser on synthetic data independently of the full-edition check.
import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {setImmediate as flush} from 'node:timers/promises'
import {JSDOM} from 'jsdom'
import '../../test/model.test.mjs'
import {fixture} from '../../test/catalog-fixture.mjs'
import {keywordQuery,companyKey} from '../../filters.mjs'
import model from './model.js'
import {DatabaseSync} from 'node:sqlite'

test('real edition matches independent counts across dimensions and ignores unrelated posting locations',async()=>{
  // Loading the catalog opens the edition. Keep it out of the offline tests.
  const {search,meta}=await import('../../catalog.mjs')
  const {mapEdition}=await import('../../map-edition.mjs')
  // Keep the oracle independent of the search helpers. A private map can
  // have two raw SQLite inputs. Count each directly after proving that a
  // posting cannot be present in both ranges.
  const ed=mapEdition()
  const inputs=(ed.supplement?[ed,ed.supplement]:[ed]).map(files=>{
    const db=new DatabaseSync(files.catalog,{readOnly:true})
    db.prepare('attach ? as cities').run('file:'+files.cities+'?mode=ro')
    return db
  })
  const query=(entities,more={})=>search(new URLSearchParams({entities:JSON.stringify(entities),...more}))
  const check=(entities,sql,cc)=>{
    const start=performance.now()
    const result=query(entities)
    const time=performance.now()-start
    const n=inputs.reduce((total,db)=>total+db.prepare('select count(*) n from facts where '+sql).get().n,0)
    console.log(meta.version,JSON.stringify(entities),n,Math.round(time)+' ms')
    assert(n>0)
    assert.equal(result.matches,n)
    assert.equal(n,query(entities,{count:1}).matches)
    assert.equal(result.cards.length,Math.min(10,n))
    if(cc)assert.deepEqual(result.countries.map(p=>p.code).sort(),cc)
  }
  try{
    if(inputs.length===2){
      const last=inputs[0].prepare('select max(rowid) as id from facts').get().id
      const first=inputs[1].prepare('select min(rowid) as id from facts').get().id
      assert.equal(first,last+1)
    }
    check([['city','3117735'],['city','3128760'],['role','Data engineer']],
      "rowid in (select card from cities.links where city in (3117735,3128760)) and rowid in (select rowid from words where words match 'title:data AND title:engineer')",['ES'])
    check([['city','3117735'],['city','2643743']], 'rowid in (select card from cities.links where city in (3117735,2643743))',['ES','GB'])
    check([['region','ES.56'],['region','ES.29']],
      "rowid in (select card from cities.links join cities.places on city=id where country='ES' and region in ('56','29'))",['ES'])
    check([['country','ES'],['country','PT'],['age','30']],
      "day between 0 and 29 and (' '||geo||' ' like '% ES %' or ' '||geo||' ' like '% PT %')",['ES','PT'])
    check([['role','Developer'],['role','Engineer'],['skill','Python'],['skill','SQL']],
      "rowid in (select rowid from words where words match 'title:(developer OR engineer) AND title:python AND title:sql')")
    const hybrid=query([['mode','hybrid']])
    assert(hybrid.cards.every(c=>/hybrid|h[ií]brid[oa]/i.test(c.title+' '+c.location)))
    assert(hybrid.matches>0)
  }finally{for(const db of inputs)db.close()}
})

const client=['../../public/links.js','../../public/data.js','./search.js']
  .map(file=>readFileSync(new URL(file,import.meta.url),'utf8')).join('\n;\n')
const company={type:'company',name:'Qivanta Health',n:2}
const other={type:'company',name:'QIVANTA Community Health Center',n:35}
const exact={employer:company.name,exact:'1'}
const version='test-1'
const result={matches:37,meta:{version},cards:[
  {company:other.name,title:'Coordinator'},{company:company.name,title:'Assistant'}
]}

test('only complete, unambiguous employer names can override scattered company matches',()=>{
  const entry=model.index(company),org='d'.repeat(20)
  const employer={...entry,type:'org',value:org}
  const [noise,hit]=result.cards
  for(const rows of [[entry,model.index(other)],[model.index(other),entry]]){
    assert.equal(model.companyEntry(company.name.toLowerCase(),rows,[entry]),entry)
  }
  for(const input of ['Qivanta','Qívanta Health','Qivanta-Health','Health Qivanta']){
    assert.equal(model.companyEntry(input,[entry]),undefined)
  }
  assert.equal(model.companyEntry(company.name,[entry],[employer]),undefined)
  for(const n of [null,0,-1,1.5,2**53,'2']){
    assert.equal(model.companyEntry(company.name,[{...entry,n}]),undefined)
  }
  for(const name of model.coreRoles){
    for(const text of model.names({type:'role',name}))assert.equal(model.companyQuery(text),false,text)
  }
  assert.equal(model.companyQuery('qivanta harbor'),true)
  for(const text of ['health','Health Health','AI ML','remote jobs','Qivanta in Madrid','Qivanta Health*']){
    assert.equal(model.companyQuery(text),false,text)
  }
  for(const cards of [[noise,hit],[hit,noise]]){
    assert.equal(model.companyWins(entry,{...result,cards}),true)
  }
  for(const cards of [
    [hit,hit],[noise,noise],[hit,hit,hit,noise],
    [hit,{...noise,company:company.name+' Group'}],
    [noise,{...hit,org},{...hit,org:'e'.repeat(20)}],
    [{...noise,org},{...hit,org}]
  ])assert.equal(model.companyWins(entry,{...result,cards}),false)
  assert.equal(model.companyWins(employer,{...result,cards:[noise,{...hit,org:'e'.repeat(20)}]}),false)
})

// Use the same input, native submit, preview and option handlers as the landing page.
function landing(t,{rows=[other,company],preview=()=>result,state={},manifest=version,seed=[]}={}){
  const w=new JSDOM('<script id="map-data" type="application/json">'+JSON.stringify({version})+'</script>'+
    '<div id="app"><form id="heroForm"><input></form><button id="heroOptions"></button>'+
    '<form id="roleForm"><input></form><form id="find"><input></form></div><dialog><main></main></dialog>'+
    '<div id="explorer"><div id="employer"></div><div id="extras"></div><div id="resultPane"></div><div id="items"></div></div>',
    {runScripts:'outside-only'}).window
  const $=s=>w.document.querySelector(s),hero=$('#heroForm input')
  const node=(tag,text='',cls='')=>Object.assign(w.document.createElement(tag),{textContent:text,className:cls})
  const dialog=$('dialog'),contents=$('main'),atlas={opening:true,highlight(){},flat:()=>true}
  const opened=[],story=[],requests=[],reads=[],errors=[]
  const full={matches:99,total:99,cards:[],countries:[],local:{places:[]},meta:{version}}
  w.addEventListener('error',event=>errors.push(event.message))
  t.after(()=>{w.close();assert.deepEqual(errors,[])})
  dialog.close=()=>{dialog.open=false;dialog.dispatchEvent(new w.Event('close'))}
  hero.form.onsubmit=e=>{e.preventDefault();story.push(hero.value.trim())}
  const apply=q=>opened.push({...q})
  Object.assign(w,{$,EntitySearch:model,node,dialog,contents,full,state,atlas,last:full,app:$('#app'),
    field:$('#find input'),roleEntry:$('#roleForm input'),roleLabel:'',storyModel:null,
    activeCompany:null,orgCache:new Map(),reviewForEvaluation:null,pending:null,
    entityIndex:'manifest',fetch:async(file,{body,signal})=>{
      if(file==='/api/map'){
        const params=new URLSearchParams(body)
        params.delete('snapshot')
        params.delete('compact')
        const q=Object.fromEntries(params)
        requests.push(q)
        const data=await preview(q,signal)
        return {ok:true,json:async()=>({...full,...data})}
      }
      reads.push(file)
      if(file==='manifest')return {ok:true,json:async()=>({seed,version:manifest,groups:{qi:'companies',da:'companies'}})}
      if(file==='next')return {ok:true,json:async()=>({seed:[],version:'test-2',groups:{}})}
      assert.equal(file,'companies')
      return {ok:true,json:async()=>rows}
    },
    visibleMap:()=>atlas,regional:{},cityControls:{},selected:()=>false,trackSearchViewport:()=>()=>{},
    hasFlag:()=>false,device:{saved:[]},fmt:String,countryName:()=> 'Spain',compactEmployer:s=>s,pilotOrg:()=>false,
    empty:()=>({}),explore:apply,load:apply,showProfession:q=>{story.push(q);return true},
    action:(s,onclick,cls)=>Object.assign(node('button',s,cls),{onclick,type:'button'}),
    panel:title=>{dialog.open=true;contents.replaceChildren(Object.assign(node('h2',title),{id:'panelTitle'}))},
    metric:()=>{}})
  w.eval(client+'\n;window.searchId=mapKey;window.mapConfig=mapConfig')
  function edit(value,input=dialog.open?$('.entityInput'):hero){
    input.value=value
    input.dispatchEvent(new w.InputEvent('input',{inputType:'insertFromPaste'}))
  }
  const key=name=>$('.entityInput').dispatchEvent(new w.KeyboardEvent('keydown',{key:name,cancelable:true}))
  return {w,$,edit,key,hero,dialog,requests,reads,opened,story}
}

test('a complete employer name separates two jobs from 35 scattered company matches on the first Enter',async t=>{
  const rows=[company,other].flatMap(e=>Array.from({length:e.n},()=>['Assistant',e.name,'ES',0,1,1,[1]]))
  const {index,meta}=fixture(t,rows)
  const query=keywordQuery(company.name),{ids}=index.select(query.expr,0)
  const cards=index.page(ids,[query],0)
  assert.equal(ids.length,37)
  assert.equal(index.select('tags:'+companyKey(company.name),0).ids.length,2)
  const ui=landing(t,{preview:()=>({matches:ids.length,cards,meta})})
  ui.edit(company.name)
  ui.key('Enter')
  await flush()
  assert.deepEqual(ui.opened,[exact])
  assert.deepEqual(ui.story,[])
  assert.equal(ui.dialog.open,false)
  assert.deepEqual(ui.requests,[{q:company.name}])
  assert.deepEqual(ui.reads,['manifest','companies'])
})

test('native landing submit reuses a known prefix or the existing departure lookup without a new download',async t=>{
  for(const source of ['known','departures','none']){
    const ui=landing(t)
    if(source==='known'){
      ui.edit('Qivanta')
      await flush()
      ui.dialog.close()
    }
    if(source==='departures')ui.w.mapConfig.terrain={departures:true}
    ui.hero.value=company.name
    ui.hero.form.requestSubmit()
    await flush()
    if(source==='none'){
      assert.deepEqual(ui.story,[company.name])
      assert.deepEqual(ui.reads,[])
    }else{
      assert.deepEqual(ui.opened,[exact])
      assert.deepEqual(ui.story,[])
      assert.deepEqual(ui.requests,[{q:company.name}])
      assert.deepEqual(ui.reads,['manifest','companies'])
    }
  }
})

test('the organization id survives the chip, share and saved key while undo restores the exact wording',async t=>{
  const org='c'.repeat(20),words=company.name.toLowerCase()
  const ui=landing(t,{rows:[{...company,type:'org',value:org},other],
    preview:()=>({...result,cards:[result.cards[0],{...result.cards[1],org}]})})
  const {w,$}=ui
  ui.edit(words)
  ui.key('Enter')
  await flush()
  assert.deepEqual(ui.opened,[{...exact,org}])
  w.state=ui.opened[0]
  w.last={...w.full,matches:company.n}
  w.app.dispatchEvent(new w.Event('mapresults'))
  assert.match($('.entityEdit').getAttribute('aria-label'),/Company · Qivanta Health/)
  const path=w.mapPath({q:'',...w.state},w.last,'jobs')
  const params=new URLSearchParams(path.split('?')[1])
  assert.equal(params.get('v'),version)
  params.delete('v')
  assert.equal(w.mapKey(params),w.mapKey({...exact,org}))
  assert.equal(params.has('q'),false)
  assert.equal($('.exactWords').textContent,'Keywords (37)')
  $('.exactWords').click()
  assert.deepEqual(ui.opened[1],{q:words})
})

test('the counted company and the complete keyword search are separate one-click options',async t=>{
  t.mock.timers.enable({apis:['setTimeout']})
  for(const literal of [false,true]){
    const ui=landing(t)
    ui.edit(company.name)
    t.mock.timers.tick(850)
    await flush()
    const first=ui.$('.entityOption')
    assert.match(first.getAttribute('aria-label')||'',/2 jobs.*Qivanta Health.*[Cc]ompany/)
    const words=ui.$('.keywordChoice')
    assert.match(words.textContent,/keywords/i)
    assert.match(words.textContent,/37/)
    ;(literal?words:first).click()
    await flush()
    assert.deepEqual(ui.opened,[literal?{q:company.name}:exact])
    assert.deepEqual(ui.requests,[{q:company.name}])
  }
})

test('literal job titles keep the story and offer the company only as an explicit action',async t=>{
  t.mock.timers.enable({apis:['setTimeout']})
  const preview=()=>({...result,cards:[...result.cards,{company:other.name,title:'QIVANTA — HEALTH'}]})
  for(const manual of [false,true]){
    const ui=landing(t,{preview})
    ui.edit(company.name)
    t.mock.timers.tick(850)
    await flush()
    assert.equal(ui.$('.entityOption'),ui.$('.keywordChoice'))
    assert.equal(ui.$('.entityMap').hidden,false)
    if(manual)ui.$('.entityPlan').click()
    else ui.key('Enter')
    await flush()
    assert.deepEqual(ui.story,manual?[]:[company.name])
    assert.deepEqual(ui.opened,manual?[exact]:[])
  }
})

test('the keyboard and pointer retain their target as a late preview changes the default',async t=>{
  t.mock.timers.enable({apis:['setTimeout']})
  for(const key of [true,false]){
    const ui=landing(t)
    ui.edit(company.name)
    await flush()
    const input=ui.$('.entityInput'),row=ui.$('.keywordChoice')
    if(key)ui.key('ArrowDown')
    else ui.$('.entityList').onpointerdown()
    t.mock.timers.tick(850)
    await flush()
    assert.equal(ui.$('.entityOption'),row)
    if(key){
      assert.equal(input.getAttribute('aria-activedescendant'),row.id)
      assert.equal(row.getAttribute('aria-selected'),'true')
      ui.$('.entitySubmit').click()
    }else row.click()
    await flush()
    assert.deepEqual(ui.opened,[{q:company.name}])
  }
})

test('an existing scope never becomes an employer search',async t=>{
  for(const state of [{remote:'1'},{scope:'title'},{employer:'Another Group',exact:'1'}]){
    const ui=landing(t,{state})
    ui.w.field.dispatchEvent(new ui.w.Event('editfilters'))
    ui.edit(company.name)
    await flush()
    assert.equal(ui.$('.entityPlan'),null)
    ui.key('Enter')
    await flush()
    assert.deepEqual(ui.opened,[{...state,q:company.name}])
  }
})

test('no company shortcut for incomplete names, ordinary jobs, places, homonyms or missing evidence',async t=>{
  const role={type:'role',name:'Data engineer'}
  const brand={...company,type:'org',value:'a'.repeat(20)}
  const alias={...other,aliases:[company.name]}
  for(const query of ['Qivanta','Qivanta Heal','Qivanta Health*','Data engineer','Ingeniera de datos','Customer service']){
    const ui=landing(t,{rows:[company,other,role,{...company,name:role.name}]})
    ui.edit(query)
    ui.key('Enter')
    await flush()
    assert.deepEqual(ui.story,[query])
    assert.deepEqual(ui.opened,[])
  }
  for(const patch of [
    {rows:[brand,{...brand,value:'b'.repeat(20)}]},
    {rows:[company,{...company,name:'Qívanta Health'}]},
    {rows:[company,...Array(12).fill(other),alias]},
    {rows:[company,{type:'role',name:company.name}]},
    {rows:[company,{type:'city',name:company.name,cc:'ES',value:'2'}]},
    {rows:[{...company,n:0}]},{rows:[{...company,n:undefined}]},{rows:[other],seed:[company]},
    {manifest:'old'}, {preview:()=>({...result,meta:{version:'old'}})},
    {preview:()=>({...result,matches:company.n})},{preview:()=>({...result,completion:'health'})},
    {preview:()=>({...result,cards:[]})},{preview:()=>({...result,cards:[result.cards[0]]})},
    {preview:()=>({...result,cards:[result.cards[1],{company:'Elsewhere',title:'Health editor'}]})},
    {preview:()=>({...result,cards:[...result.cards,{company:other.name,title:'Senior Qivanta Health'}]})}
  ]){
    const ui=landing(t,patch)
    ui.edit(company.name)
    ui.key('Enter')
    await flush()
    assert.deepEqual(ui.story,[company.name])
    assert.deepEqual(ui.opened,[])
    assert.ok(ui.requests.every(q=>q.q===company.name&&!q.count))
  }
})

test('a late prefix cannot delay keywords or change a submitted search, even with a matching seed',async t=>{
  const prefix=Promise.withResolvers()
  const ui=landing(t,{rows:prefix.promise,seed:[company]})
  ui.edit(company.name)
  ui.key('Enter')
  await flush()
  assert.deepEqual(ui.story,[company.name])
  prefix.resolve([company,other])
  await flush()
  assert.deepEqual(ui.opened,[])
  assert.equal(ui.dialog.open,false)
})

test('a silent input replacement cannot reuse the previous preview as evidence for another name',async t=>{
  t.mock.timers.enable({apis:['setTimeout']})
  for(const highlighted of [false,true]){
    const ui=landing(t,{preview:q=>q.q===company.name?
      {...result,cards:[...result.cards,{company:other.name,title:company.name}]}:result})
    ui.edit('Qivanta')
    t.mock.timers.tick(850)
    await flush()
    if(highlighted){
      ui.key('ArrowDown')
      ui.key('ArrowDown')
      assert.match(ui.$('[aria-selected="true"]').textContent,/Company/)
    }
    ui.$('.entityInput').value=company.name
    ui.key('Enter')
    await flush()
    assert.deepEqual(ui.story,[company.name])
    assert.deepEqual(ui.opened,[])
  }
})

test('a cached employer remains eligible only when the pending edition check agrees',async t=>{
  for(const changed of [false,true]){
    const current={version:changed?'test-2':version,entities:changed?'next':'manifest'}
    const ui=landing(t,{preview:()=>({...result,meta:{version:current.version}})})
    ui.edit('Qivanta')
    await flush()
    ui.dialog.close()
    const check=Promise.withResolvers()
    const {mapConfig}=ui.w
    mapConfig.checkAdditions=()=>check.promise
    ui.edit(company.name)
    ui.key('Enter')
    await flush()
    assert.equal(ui.requests.length+ui.opened.length+ui.story.length,0)
    if(changed)mapConfig.newIndex=current
    check.resolve(current)
    await flush()
    assert.deepEqual(ui.opened,changed?[]:[exact])
    assert.deepEqual(ui.story,changed?[company.name]:[])
    assert.deepEqual(ui.requests,changed?[]:[{q:company.name}])
    assert.deepEqual(ui.reads,changed?['manifest','companies','next']:['manifest','companies'])
  }
})

test('a staged edition can use its own preview without starting a second keyword request',async t=>{
  t.mock.timers.enable({apis:['setTimeout']})
  const next={version:'test-2',entities:'manifest'}
  const ui=landing(t,{manifest:next.version,preview:()=>({...result,meta:{version:next.version}})})
  ui.w.mapConfig.newIndex=next
  ui.edit(company.name)
  t.mock.timers.tick(850)
  await flush()
  assert.equal(ui.$('.entityOption'),ui.$('.entityPlan'))
  ui.key('ArrowDown')
  assert.equal(ui.$('.entitySubmit').getAttribute('aria-describedby'),ui.$('.entityPlan').id)
  ui.key('Enter')
  await flush()
  assert.deepEqual(ui.requests,[{q:company.name}])
  assert.deepEqual(ui.opened,[exact])
})

test('an immediate submission shares an in-flight preview and releases it on cancellation or edit',async t=>{
  t.mock.timers.enable({apis:['setTimeout']})
  for(const intent of ['submit','cancel','edit']){
    const waiting=Promise.withResolvers()
    let active
    const ui=landing(t,{preview:(_q,signal)=>{active=signal;return waiting.promise}})
    ui.edit(company.name)
    t.mock.timers.tick(850)
    await flush()
    ui.key('Enter')
    if(intent==='cancel')ui.dialog.close()
    if(intent==='edit')ui.edit('Another query')
    await flush()
    assert.equal(active.aborted,intent!=='submit')
    waiting.resolve(result)
    await flush()
    assert.deepEqual(ui.opened,intent==='submit'?[exact]:[])
    assert.deepEqual(ui.story,[])
    assert.deepEqual(ui.requests,[{q:company.name}])
    if(intent==='edit')assert.equal(ui.$('.entityInput').value,'Another query')
  }
})
