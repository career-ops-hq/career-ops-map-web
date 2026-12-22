import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {setImmediate as flush} from 'node:timers/promises'
import {JSDOM} from 'jsdom'

const read=file=>readFileSync(new URL('../'+file,import.meta.url),'utf8')
const html=read('public/index.html')
const scripts=['links','data','app','panels','personal','companies'].map(name=>read('public/'+name+'.js')).join('\n;\n')
const closing=read('experiments/story/closing.js').split('  const sky=')[0]+'\n})()'
const built='2026-03-01T06:00:00.500Z',asOf='2026-03-09T00:00:01Z'
const seconds=s=>Math.floor(Date.parse(s)/1000)
const key='career-ops.map.v1'
const filters={q:'Orchid'}

// Exercise the explorer, library and real storage across independent page loads.
// Supply only synthetic responses and replace unrelated map and navigation effects.
async function page(t,meta,device){
  const w=new JSDOM(html,{url:'https://map.example/map',runScripts:'outside-only'}).window
  t.after(()=>w.close())
  await flush()
  if(device)w.localStorage.setItem(key,JSON.stringify(device))
  const noop=()=>{},requests=[]
  const data={meta:{total:18,boards:3,version:'joined',...meta},countries:[],cards:[],local:{places:[]},
    matches:12,total:12,offset:0,unplaced:0}
  const map={flat:()=>false,lighting:noop,locations:noop,lights:noop,set:noop,highlight:noop}
  Object.assign(w,{noop,makeEarth:()=>map,cityMap:()=>map,matchMedia:()=>({addEventListener:noop}),
    measureMapVisit:noop,entryType:noop,searchCounts:{preferenceUI:noop,allowed:()=>false},
    syncMobile:noop,recognition:()=>w.document.createElement('div'),
    fetch:async(path,options)=>{
      assert.equal(path,'/api/map')
      const f=Object.fromEntries(new URLSearchParams(options.body))
      requests.push(f)
      const result=f.count?{matches:2}:f.insights?{series:[0,0,1,1],periods:[1,2,2],employers:[],built}:
        f.since?{...data,matches:2}:data
      return {ok:true,status:200,json:async()=>result}
    }})
  const ui=w.eval(scripts+`
    ${closing}
    Object.assign(mapConfig,{codes:[],version:'joined'})
    sync=pushContext=refreshRegion=listMode=explainMap=showResultHeading=renderJobRows=noop
    app.classList.add('exploring')
    ;({$,mapConfig,load,parseFilters,startPersonal,openLibrary,rememberSearch,checkUpdates,companyHeader,
      detail,shareCaption,mapPath,trends:()=>renderTrends($('#contents'),last)})
  `)
  const dialog=ui.$('#panel')
  dialog.showModal=()=>{dialog.open=true}
  dialog.close=()=>{dialog.open=false}
  await ui.load({},false,{push:false})
  ui.startPersonal()
  await flush()
  return {...ui,w,data,requests,saved:()=>JSON.parse(w.localStorage.getItem(key))}
}

test('saved and recent searches use seconds even when both UTC dates look the same',async t=>{
  const later='2026-03-01T22:00:00Z',end=seconds(later),seen=end-1
  const row={label:'Orchid',filters,seen,alert:true}
  const {saved,$,parseFilters,requests,checkUpdates,load}=await page(t,{built,asOf:later},{saved:[row],recent:row})
  assert.equal(saved().saved.length,1)
  assert.equal(saved().recent.seen,seen)
  assert.equal(saved().saved[0].checked,end)
  assert.equal($('#stamp').textContent,'as of 1 March 2026')
  assert.equal(parseFilters({since:String(end)}).since,String(end))
  assert.equal(parseFilters({since:String(end+1)}).since,'')
  await checkUpdates()
  assert.deepEqual(requests.filter(f=>f.count).map(f=>f.since),[String(seen)])
  await load(filters,false,{restore:{ownSearch:true},push:false})
  assert.equal(saved().saved[0].seen,seen)
  assert.match($('#welcome').textContent,/2 new/)
  $('#welcome .idea').click()
  await flush()
  assert.equal(requests.at(-1).since,String(seen))
  assert.equal(saved().saved[0].seen,end)
  assert.equal(saved().recent.seen,end)
  assert.doesNotMatch($('#welcome').textContent,/new|updated/)
})

test('an older edition cannot erase or rewind a visit, and recovery counts only later arrivals',async t=>{
  const seen=seconds(asOf),row={label:'Orchid',filters,seen,count:30,alert:true}
  const invalid=[-1,0,1.2,String(seen),seen*1000].map(seen=>({...row,seen}))
  const old=await page(t,{built},{saved:[row,...invalid],recent:row})
  assert.equal(old.saved().saved.length,1)
  assert.equal(old.$('#stamp').textContent,'as of 1 March 2026')
  assert.doesNotMatch(old.$('#welcome').textContent,/new|updated/)
  assert.equal(old.requests.length,1)
  old.openLibrary()
  old.$('.savedRow button').click()
  await flush()
  for(const entry of [old.saved().saved[0],old.saved().recent]){
    assert.equal(entry.seen,seen)
    assert.equal(entry.count,30)
  }
  const recovered=await page(t,{built,asOf},old.saved())
  assert.equal(recovered.requests.length,1)
  const next=await page(t,{built,asOf:'2026-03-10T00:00:00Z'},recovered.saved())
  assert.deepEqual(next.requests.filter(f=>f.count).map(f=>f.since),[String(seen)])
  assert.match(next.$('#welcome').textContent,/2 new/)
})

test('recent and saved visits keep independent baselines through rollback and partial reads',async t=>{
  const end=seconds(asOf),entry=seen=>({label:'Orchid',filters,seen,alert:true})
  for(const [saved,recent] of [[end-20,end-5],[end-5,end-20]]){
    const old=await page(t,{built},{saved:[entry(saved)],recent:entry(recent)})
    await old.load(filters)
    assert.equal(old.saved().saved[0]?.seen,saved)
    assert.equal(old.saved().recent?.seen,recent)
    const back=await page(t,{built,asOf},old.saved())
    await back.load({...filters,since:String(end-5)})
    assert.equal(back.saved().saved[0].seen,saved===end-5?end:saved)
    assert.equal(back.saved().recent.seen,recent===end-5?end:recent)
  }
})

test('saving a resumed search during rollback keeps the most recent visit and its count',async t=>{
  const seen=seconds(asOf),recent={label:'Orchid',filters,seen,count:30}
  const {saved,$,load}=await page(t,{built},{saved:[],recent})
  await load(filters)
  $('#bookmark').click()
  assert.equal(saved().saved[0].seen,seen)
  assert.equal(saved().saved[0].count,30)
  await load(filters)
  assert.equal(saved().recent.seen,seen)
})

test('reopening the same baseline keeps a later unread count until its edition returns',async t=>{
  const seen=seconds(built),checked=seconds(asOf)
  const row={label:'Orchid',filters,seen,alert:true,checked,newCount:7}
  const old=await page(t,{built},{saved:[row],recent:row})
  await old.load(filters)
  assert.equal(old.saved().recent.checked,checked)
  assert.equal(old.saved().saved[0].checked,checked)
  const back=await page(t,{built,asOf},old.saved())
  assert.equal(back.requests.length,1)
  assert.match(back.$('#welcome').textContent,/7 new/)
})

test('a later alert is neither displayed nor consumed during a partial rollback',async t=>{
  const seen=seconds(built)-1,checked=seconds(asOf)
  const row={label:'Orchid',filters,seen,alert:true,checked,newCount:7}
  const old=await page(t,{built},{saved:[row],recent:row})
  assert.equal(old.saved().saved[0].checked,checked)
  assert.doesNotMatch(old.$('#welcome').textContent,/7 new|updated/)
  old.openLibrary()
  assert.doesNotMatch(old.$('.savedRow').textContent,/7 new/)
  old.$('.savedRow button').click()
  await flush()
  const back=await page(t,{built,asOf},old.saved())
  assert.equal(back.saved().saved[0].seen,seconds(built))
  assert.equal(back.saved().saved[0].newCount,2)
  assert.match(back.$('#welcome').textContent,/2 new/)
})

test('a preview count cannot mark the open edition checked, but a deliberate story uses its own clock',async t=>{
  const row={label:'Orchid',filters,seen:seconds(built)-1,alert:false}
  const {mapConfig,requests,saved,openLibrary,$,checkUpdates,rememberSearch,data}=await page(t,{built},{saved:[row]})
  openLibrary()
  mapConfig.checkingIndex=Promise.resolve().then(()=>{mapConfig.newIndex={version:'addition'}})
  $('.savedRow [aria-pressed]').click()
  await flush()
  assert.equal(requests.at(-1).snapshot,'addition')
  assert.equal(saved().saved[0].checked,undefined)
  await checkUpdates()
  assert.equal(requests.filter(f=>f.count).length,1)
  rememberSearch(filters,{...data,meta:{built,asOf,version:'addition'}})
  assert.equal(saved().saved[0].seen,seconds(asOf))
  assert.equal(saved().recent.seen,seconds(asOf))
})

test('trend windows end at the last addition and do not clear older unread matches',async t=>{
  const row={label:'Orchid',filters,seen:seconds(built),alert:true}
  const {load,trends,saved,$,requests}=await page(t,{built,asOf},{saved:[row]})
  await load(filters,false,{restore:{ownSearch:true},push:false})
  await trends()
  assert.equal($('.trendBar:last-of-type span').textContent,'9 Mar')
  $('#contents .ideas button').click()
  await flush()
  assert.equal(requests.at(-1).since,String(seconds(asOf)-86400))
  assert.equal(saved().saved[0].seen,row.seen)
  assert.equal(saved().saved[0].newCount,2)
})

test('catalog labels distinguish the base and additions without redating profiles, jobs or links',async t=>{
  const {$,detail,data,shareCaption,companyHeader,mapPath,saved}=await page(t,{built,asOf})
  const stamp='Base 1 Mar 2026 · Additions through 9 Mar 2026'
  for(const selector of ['#stamp','#asof','#method','.closingStatus span'])
    assert.ok($(selector).textContent.includes(stamp),selector)
  const ctx={data,filters}
  assert.ok(shareCaption(ctx).endsWith(stamp))
  assert.equal(mapPath(filters,data,'jobs'),'/map/orchid/world?scope=all&v=joined')
  const profile={name:'Orchid',roles:[],related:[],top:[],bio:'Text',indexed:'2026-02-20',total:1,
    markets:1,unplaced:0,remote:0,dated:1,old:1}
  companyHeader({profile,data})
  $('.orgHeading .follow').click()
  assert.equal(saved().saved[0].seen,seconds(asOf))
  assert.equal(saved().saved[0].company,true)
  assert.ok($('.orgMore').textContent.includes(stamp))
  assert.match($('.orgMore').textContent,/Company profile · 20 February 2026/)
  const job={title:'Synthetic role',location:'',posted:'2025-03-03',firstSeen:'2026-03-02',locations:[]}
  detail(job,ctx,false)
  assert.match($('.postingIntro').textContent,/Published 3 March 2025.*First seen on the map 2 March 2026/)
  assert.match($('#contents .dateAlert').textContent,/Posted over a year ago/)
  detail({...job,posted:'2025-03-09'},ctx,false)
  assert.equal($('#contents .dateAlert'),null)
  detail({...job,availability:{signal:'closure-text',date:'2026-03-04'}},ctx,false)
  assert.match($('#contents .dateAlert').textContent,/expiry notice on 4 March 2026/)
  assert.doesNotMatch($('#contents').textContent,/Posted over a year ago/)
})

test('the standalone poster uses one day on legacy snapshots and both cutoffs on additions',async t=>{
  const {w,data}=await page(t,{built})
  const written=[],noop=()=>{}
  const canvas=new Proxy({fillText:text=>written.push(text),measureText:()=>({width:50})},{get:(ctx,k)=>ctx[k]??noop})
  w.HTMLCanvasElement.prototype.getContext=()=>canvas
  w.hasFlag=()=>false
  const poster=w.eval(read('public/poster.js')+'\nmakePoster')
  for(const portrait of [true,false]){
    for(const [meta,label] of [[{built},'Catalog as of 1 March 2026'],[{built,asOf:built},'Catalog as of 1 March 2026'],
      [{built,asOf},'Base 1 Mar 2026 · Additions through 9 Mar 2026']]){
      written.length=0
      poster({...data,meta},filters,null,portrait)
      assert.ok(written.includes(label))
    }
  }
})
