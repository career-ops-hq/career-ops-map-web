import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {setImmediate as flush} from 'node:timers/promises'
import {JSDOM} from 'jsdom'
import {watchOperations} from '../intake/dashboard/operations.mjs'

const source=ext=>readFileSync(new URL('../intake/dashboard/operations.'+ext,import.meta.url),'utf8')
const html=source('html')
const block={id:'read',name:'Lectura',owner:'map-altas',state:'review',summary:'Falta una página.',checks:24}
const incident={
  id:'abababababab',block:'read',ats:'successfactors',owner:'map-altas',state:'open',
  title:'Lectura incompleta',observations:122,next:'Repetir la lectura cerrada.'
}
const run={day:'2026-01-03',seconds:6405,listed:2412345,exit:4,confirmed:true}
const sample={
  generatedAt:'2026-01-03T08:05:06.789Z',editionAt:'2026-01-02T23:45:50Z',mode:'shadow',
  map:2600001,mcp:2412345,sameEdition:false,groups:1000,automatic:978,externalCalls:0,costMicros:0,
  blocks:[block],incidents:[incident],runs:[run]
}
const freshness={
  asOf:'2026-01-01T23:15:20Z',sample:1683373,sevenDays:1670780,fourteenDays:799535,
  sources:47079,eligible:41500,failed:955,planned:200,plannedJobs:13303,systems:12,renewalRisk:56,riskJobs:149
}

function trial(state='running',statuses=['checked','reused','running','running','waiting']){
  return {
    at:'2026-07-01T22:15:20Z',state,mode:'routine',seconds:137,listed:2500123,sources:7300,
    added:1728,returned:110,missing:2051,
    steps:['build','replay','map','store','comparison'].map((id,i)=>({
      id,status:statuses[i],ms:statuses[i]==='checked'?i*1200:null
    }))
  }
}

const contributions={registered:{boards:4,jobs:27},candidate:{boards:8,jobs:68}}
const verified={...trial('verified-locally',Array(5).fill('reused')),added:0,returned:0}
const turn={
  checkedAt:'2026-12-20T20:20:00Z',plannedAt:'2026-12-21T00:30:00Z',phase:'planned',
  admitted:4,selected:4,due:4,read:null,complete:null,listed:null
}
const inboxPlan={
  day:'2026-07-08',checkedAt:'2026-07-08T22:17:23Z',acknowledged:false,
  total:20,registered:3,retired:0,conflict:0,stopped:0,
  awaiting:{ordinary:12,separate:4,collection:1,unassigned:0,ambiguous:0}
}
const noRoutes={ordinary:0,separate:0,collection:0,unassigned:0,ambiguous:0}
const reviewPlan={...inboxPlan,registered:0,retired:1,conflict:2,stopped:3,
  awaiting:{ordinary:6,separate:4,collection:2,unassigned:3,ambiguous:2}}

const closing={
  observedAt:'2026-07-04T22:22:23Z',webAt:'2026-07-03T22:10:00Z',mcpAt:'2026-07-04T21:15:16Z',
  web:70231,mcp:70123,sameEdition:false,deadline:'2026-07-05T22:25:00Z',
  risk:[{cause:'reader',sources:8,jobs:1582},{cause:'interrupted',sources:2,jobs:11},{cause:'separate',sources:1,jobs:0}]
}

const migration={
  editionAt:closing.mcpAt,active:closing.mcp,cycles:2,compared:146720,referenceMs:14520,
  mapsMs:23841,firstBoards:6,kept:71104,blockedJobs:83
}

const inventoryClosing={...closing,web:987,mcp:1000,risk:[]}
const availability={
  editionAt:inventoryClosing.mcpAt,active:1000,total:1150,hidden:150,watching:20,
  reviewedAt:'2026-07-04T22:32:10Z',added:4,verified:1004,writerMs:65432
}
const linkedReport={...sample,closing:inventoryClosing,turn,inboxPlan,availability,
  migration:{...migration,active:availability.active}}

function frame(t,hash='',prepare){
  const {window:w}=new JSDOM(html,{pretendToBeVisual:true,url:'about:blank'+hash})
  const doc=w.document,$=s=>doc.querySelector(s),all=s=>[...doc.querySelectorAll(s)]
  const requests=[],timers=new Map()
  let serial=0
  w.setInterval=()=>assert.fail('automatic polling')
  w.setTimeout=(fn,ms)=>{
    timers.set(++serial,{fn,ms})
    return serial
  }
  w.clearTimeout=id=>timers.delete(id)
  prepare?.(w)
  watchOperations(doc,(path,options)=>{
    const request={path,options,...Promise.withResolvers()}
    requests.push(request)
    return request.promise
  })
  async function reply(value,request=requests.at(-1)){
    request.resolve({ok:true,json:async()=>structuredClone(value)})
    await flush()
  }
  t.after(()=>w.close())
  return {doc,$,all,requests,timers,reply,button:$('#refresh'),status:$('#status'),snapshot:$('#snapshot')}
}

function linkedFrame(t,hash,scrollY=0){
  const visits=[]
  const ui=frame(t,hash,w=>{
    w.scrollY=scrollY
    w.Element.prototype.scrollIntoView=function(...args){
      visits.push({id:this.id,hidden:!!this.closest('[hidden]'),args})
    }
  })
  return {...ui,visits,win:ui.doc.defaultView}
}

test('a late first report reveals only the requested optional section once, without focus or URL changes',async t=>{
  t.mock.timers.enable({apis:['Date'],now:Date.parse(closing.deadline)})
  for(const id of ['inbox','turn','coverage','migration','availability']){
    const {doc,win,reply,button,visits,timers,snapshot}=linkedFrame(t,'#'+id)
    const url=win.location.href,focus=doc.activeElement
    await flush()
    assert.equal(snapshot.hidden,true)
    assert.deepEqual(visits,[])
    await reply(linkedReport)
    assert.deepEqual(visits,[{id,hidden:false,args:[]}])
    assert.equal(doc.activeElement,focus)
    assert.equal(win.location.href,url)
    assert.equal(timers.size,0)
    for(const next of [linkedReport,sample,linkedReport]){
      button.click()
      await reply(next)
    }
    assert.equal(visits.length,1)
  }
})

test('a failed entry can recover at the top even with the retry button focused',async t=>{
  const {doc,button,reply,visits,requests,status}=linkedFrame(t,'#inbox')
  requests[0].reject(Error('offline'))
  await flush()
  assert.equal(status.dataset.state,'error')
  button.focus()
  button.click()
  await reply({...sample,inboxPlan:null})
  assert.deepEqual(visits,[])
  button.click()
  await reply({...sample,inboxPlan})
  assert.deepEqual(visits,[{id:'inbox',hidden:false,args:[]}])
  assert.equal(doc.activeElement,button)
})

test('an entry link never overrides a restored position, scrolling or a later navigation choice',async t=>{
  for(const action of ['restored','moved','root scroll','back at top','changed hash','changed back','another link']){
    const {win,reply,visits,button,$}=linkedFrame(t,'#turn',action==='restored'?160:0)
    if(action==='restored')win.scrollY=0
    if(action==='moved')win.scrollY=120
    if(action==='root scroll')win.document.documentElement.scrollTop=120
    if(action==='back at top'){
      win.scrollY=120
      win.dispatchEvent(new win.Event('scroll'))
      win.scrollY=0
    }
    if(action==='changed hash')win.location.hash='#inbox'
    if(action==='changed back'){
      win.location.hash='#incidents'
      win.location.hash='#turn'
      win.dispatchEvent(new win.Event('hashchange'))
    }
    if(action==='another link'){
      await reply(sample)
      button.click()
      $('#decisions a').focus()
    }
    await reply({...sample,turn,inboxPlan})
    assert.deepEqual(visits,[],action)
  }
})

test('absent sections, unrelated anchors and malformed fragments do not trigger scrolling',async t=>{
  for(const hash of ['#inbox','#coverage','#turn','#migration','#availability']){
    const {reply,visits,button}=linkedFrame(t,hash)
    await reply(sample)
    assert.deepEqual(visits,[])
    button.click()
    await reply(linkedReport)
    assert.deepEqual(visits.map(v=>v.id),[hash.slice(1)])
  }
  for(const hash of ['','#incidents','#trial','#inbox-title','#turn,body','#coverage[','#%69nbox','#turn%','#migration-title','#availability,body']){
    const {reply,visits,status}=linkedFrame(t,hash)
    await reply({...linkedReport,trial:verified})
    assert.equal(status.dataset.state,'ready',hash)
    assert.deepEqual(visits,[],hash)
  }
})

test('availability reconciles MCP counts, keeps watched records searchable and isolates the local Studio check',async t=>{
  t.mock.timers.enable({apis:['Date'],now:Date.parse(closing.observedAt)})
  const {doc,$,all,button,reply,status,requests,timers}=frame(t)
  const base={...sample,closing:inventoryClosing,trial:verified,contributions,turn,inboxPlan,freshness,
    migration:{...migration,active:availability.active}}
  const panels=()=>['mode','production','consumption','coverage','migration','trial','turn','inbox','freshness']
    .map(id=>$('#'+id).outerHTML)
  const section=$('#availability'),details=$('#availability details'),summary=$('#availability summary')
  await reply(base)
  assert.equal(section.hidden,true)
  assert.doesNotMatch(section.textContent,/verificado|coinciden/i)
  const before=panels(),empty=section.outerHTML
  button.click()
  await reply({...base,availability})
  assert.equal(status.dataset.state,'ready')
  assert.equal(section.hidden,false)
  assert.equal(details.open,false)
  assert.equal($('#availability-at').dateTime,$('#mcp-at').dateTime)
  assert.match($('#availability-at').textContent,/4 jul.*2026.*23:15:16/)
  assert.deepEqual(all('#availability dt').map(n=>n.textContent),
    ['Guardadas','Ocultas','Consultables','Añadidas sin publicar','Total verificado'])
  assert.deepEqual(all('#availability dd').map(n=>n.textContent),['1.150','150','1.000','4','1.004'])
  assert.match($('#availability-watch').textContent,/consultables.*20.*en observación/i)
  assert.match($('#availability-rule').textContent,/faltan en dos lecturas completas.*al menos 48\sh/)
  assert.match($('#availability-studio').textContent,/Studio.*Prueba local.*mapa.*MCP locales coinciden e incluyen las añadidas/s)
  assert.doesNotMatch(section.textContent,/cerrad|se publicarán|ahorro|%/i)
  assert.equal(section.querySelector('button,a,input,[style],[data-state=ok]'),null)
  summary.focus()
  summary.click()
  assert.equal(details.open,true)
  assert.equal(doc.activeElement,summary)
  assert.equal($('#availability-web-at').dateTime,$('#web-at').dateTime)
  assert.match(details.textContent,/Mapa público.*987 ofertas.*4 jul.*2026.*00:10:00.*Madrid/s)
  assert.equal($('#availability-reviewed').dateTime,'2026-07-04T22:32:10.000Z')
  assert.match(details.textContent,/Studio.*5 jul.*2026.*00:32:10.*Madrid/s)
  assert.match(details.textContent,/indexado completo.*local.*1 min 05 s.*no mide la espera de quien propone una empresa/is)
  assert.equal($('#availability-duration').title,'65,432 s')
  assert.equal(requests.length,2)
  assert.equal(timers.size,1)
  assert.deepEqual(panels(),before)
  button.click()
  summary.focus()
  await reply(base)
  assert.equal(doc.activeElement,button)
  assert.equal(section.outerHTML,empty)
  assert.doesNotMatch(section.textContent,/verificado|coinciden/i)
  assert.deepEqual(panels(),before)
})

test('availability refreshes both editions, explicit zeroes and exact boundaries without mixing Studio checks',async t=>{
  const {doc,$,all,reply,button,status}=frame(t)
  const report={...sample,closing:inventoryClosing,availability}
  await reply(report)
  const summary=$('#availability summary'),details=$('#availability details')
  summary.focus()
  summary.click()
  // An equal count can belong to a different edition with its own Studio clock.
  const edition={...inventoryClosing,mcpAt:'2026-07-04T21:16:00Z'}
  button.click()
  await reply({...sample,closing:edition,availability:{...availability,editionAt:edition.mcpAt,
    reviewedAt:'2026-07-04T21:16:01Z',added:2,verified:1002}})
  assert.equal(status.dataset.state,'ready')
  assert.equal($('#availability-verified').textContent,'1.002')
  assert.equal($('#availability-at').dateTime,$('#mcp-at').dateTime)
  const next={...edition,mcp:0,web:1,webAt:closing.mcpAt}
  const check={editionAt:next.mcpAt,active:0,total:0,hidden:0,watching:0,added:1,verified:1,
    reviewedAt:'2026-07-04T21:16:01Z',writerMs:1}
  button.click()
  await reply({...sample,closing:next,availability:check})
  assert.equal(status.dataset.state,'ready')
  assert.equal(details.open,true)
  assert.equal(doc.activeElement,summary)
  assert.deepEqual(all('#availability dd').map(n=>n.textContent),['0','0','0','1','1'])
  assert.match($('#availability-watch').textContent,/0.*en observación/)
  assert.equal($('#availability-duration').textContent,'0,001 s')
  assert.equal($('#availability-duration').hasAttribute('title'),false)
  assert.match(details.textContent,/1 oferta\b.*23:15:16.*23:16:01/s)
  assert.doesNotMatch($('#availability').textContent,/1\.150|1\.004|65,432|00:32:10|987/)
  const max=Number.MAX_SAFE_INTEGER
  button.click()
  await reply({...sample,closing:{...next,mcp:max-1},availability:{...check,active:max-1,total:max,hidden:1,
    watching:max-1,verified:max,writerMs:max}})
  assert.equal($('#availability-total').textContent,'9.007.199.254.740.991')
  assert.equal($('#availability-active').textContent,$('#mcp').textContent)
  assert.equal($('#availability-verified').textContent,$('#availability-total').textContent)
  assert.equal($('#availability-duration').title,'9.007.199.254.740,991 s')
  button.click()
  await reply(sample)
  assert.equal($('#availability').hidden,true)
  assert.equal(details.open,false)
  assert.ok(all('#availability time').every(n=>!n.textContent&&!n.hasAttribute('datetime')))
  assert.ok(all('#availability dd').every(n=>!n.textContent))
})

test('availability rejects incompatible or private evidence before changing any live figures',async t=>{
  t.mock.timers.enable({apis:['Date'],now:Date.parse(closing.deadline)})
  const {doc,$,status,snapshot,visits,button,reply}=linkedFrame(t,'#availability')
  const base={...sample,closing:inventoryClosing}
  const empty=$('#availability').outerHTML
  await reply({...sample,availability})
  assert.equal(status.dataset.state,'error')
  assert.equal(snapshot.hidden,true)
  assert.deepEqual(visits,[])
  button.click()
  await reply({...base,availability})
  assert.deepEqual(visits,[{id:'availability',hidden:false,args:[]}])
  const original=$('#production').outerHTML
  $('#availability summary').click()
  const bad=[null,undefined,[],false,'private',{},...[
    {url:'private'},{html:'<b>private</b>'},{company:'private'},{path:'private'},{message:'private'},{id:'private'},
    {editionAt:closing.webAt},{editionAt:availability.editionAt.replace('Z','.000Z')},
    {reviewedAt:closing.webAt},{reviewedAt:availability.editionAt},{reviewedAt:'2026-09-31T22:32:10Z'},
    {reviewedAt:availability.reviewedAt.replace('Z','+00:00')},{reviewedAt:availability.reviewedAt.replace('Z','.000Z')},
    {active:999,total:1149,verified:1003},{total:1149},{hidden:151},{watching:1001},
    {added:0,verified:1000},{added:5},{verified:1000},{writerMs:0}
  ].map(patch=>({...availability,...patch}))]
  for(const key of Object.keys(availability)){
    const raw={...availability}
    delete raw[key]
    bad.push(raw)
    if(!key.endsWith('At')){
      for(const value of [-1,1.5,NaN,Infinity,Number.MAX_SAFE_INTEGER+1,'1',true,null])bad.push({...availability,[key]:value})
    }
  }
  for(const data of [
    {closing:{...inventoryClosing,mcpAt:closing.webAt},availability},
    {closing:{...inventoryClosing,mcp:999},availability},...bad.map(value=>({closing:inventoryClosing,availability:value}))
  ]){
    button.click()
    if(!$('#availability').hidden)$('#availability summary').focus()
    await reply({...sample,...data,externalCalls:4})
    assert.equal(status.dataset.state,'stale')
    assert.equal($('#availability').outerHTML,empty)
    assert.equal(doc.activeElement,button)
    assert.equal($('#production').outerHTML,original)
    assert.equal($('#external-calls').textContent,'0')
    assert.doesNotMatch(snapshot.innerHTML,/private/)
  }
  button.click()
  await reply({...base,availability})
  assert.equal(status.dataset.state,'ready')
  assert.equal($('#availability').hidden,false)
  assert.equal($('#availability details').open,false)
  assert.equal(visits.length,1)
})

test('availability clears a previous Studio check on network failure, timeout or a regressing report',async t=>{
  t.mock.timers.enable({apis:['Date'],now:Date.parse(closing.deadline)})
  const {$,requests,timers,reply,button,status}=frame(t)
  const good={...sample,closing:inventoryClosing,availability}
  const empty=$('#availability').outerHTML
  await reply(good)
  for(const reason of ['network','timeout','older closing','older report','older Studio check']){
    assert.equal($('#availability').hidden,false)
    button.click()
    const request=requests.at(-1)
    if(reason==='network'){
      request.reject(Error('private'))
      await flush()
    }else if(reason==='timeout'){
      const {fn}=[...timers.values()].find(entry=>entry.ms===10000)
      fn()
    }else if(reason==='older closing'){
      await reply({...good,closing:{...inventoryClosing,observedAt:inventoryClosing.mcpAt}})
    }else if(reason==='older report'){
      await reply({...good,generatedAt:sample.editionAt})
    }else{
      await reply({...good,availability:{...availability,reviewedAt:closing.observedAt}})
    }
    assert.equal(status.dataset.state,'stale')
    assert.equal($('#availability').outerHTML,empty)
    button.click()
    if(reason==='timeout'){
      await reply(good,request)
      assert.equal($('#availability').outerHTML,empty)
    }
    await reply(good)
    assert.equal(status.dataset.state,'ready')
  }
})

test('migration distinguishes the two local cycles and the held copy from live totals',async t=>{
  t.mock.timers.enable({apis:['Date'],now:Date.parse(closing.observedAt)})
  const {doc,$,all,button,reply,status,requests,timers}=frame(t)
  const base={...sample,trial:verified,contributions,turn,inboxPlan,freshness,closing}
  const section=$('#migration'),summary=$('#migration summary'),details=$('#migration details')
  const panels=()=>['mode','production','consumption','coverage','trial','turn','inbox','freshness'].map(id=>$('#'+id).outerHTML)
  await reply(base)
  assert.equal(section.hidden,true)
  const original=panels(),empty=section.outerHTML
  button.click()
  await reply({...base,migration})
  assert.equal(status.dataset.state,'ready')
  assert.equal(section.hidden,false)
  assert.equal(details.open,false)
  assert.equal($('#migration .tag').textContent,'Ensayo local')
  assert.match(section.textContent,/Canónico sigue publicando.*Maps está en pruebas.*Falta validar.*publicar/s)
  assert.match(section.textContent,/MCP.*4 jul.*2026.*23:15:16.*Madrid.*70\.123 ofertas activas/s)
  assert.equal($('#migration-at').dateTime,$('#mcp-at').dateTime)
  assert.match(section.textContent,/Tiempo total.*buscador dos veces en el mismo equipo/s)
  assert.deepEqual(all('#migration dt').map(n=>n.textContent),['Canónico','Maps','Registros cotejados'])
  assert.deepEqual(all('#migration dd').map(n=>n.textContent.trim()),['14,52 s','23,841 s','146.720'])
  assert.doesNotMatch(section.textContent,/%|ahorro|USD|más rápido|verificado/i)
  assert.equal(section.querySelector('button,a,progress,[style],[data-state=ok]'),null)
  summary.focus()
  summary.click()
  assert.equal(details.open,true)
  assert.match(details.textContent,/una oferta por página en 6 páginas reales.*71\.104 fichas previas.*retiradas/s)
  assert.match(details.textContent,/copia.*colección.*retuvo la edición.*habría dejado fuera 83 ofertas/s)
  assert.match(details.textContent,/Ninguna oferta desapareció.*producción/)
  assert.deepEqual(panels(),original)
  assert.equal(requests.length,2)
  assert.equal(timers.size,1)
  button.click()
  summary.focus()
  await reply(base)
  assert.equal(doc.activeElement,button)
  assert.equal(section.outerHTML,empty)
  assert.deepEqual(panels(),original)
})

test('migration scales bars by milliseconds, keeps precise durations and preserves focus',async t=>{
  const {doc,$,all,button,reply,status}=frame(t)
  const max=Number.MAX_SAFE_INTEGER
  const base={...sample,closing:{...closing,mcp:1,risk:[]}}
  const one={...migration,active:1,kept:1,firstBoards:1,blockedJobs:1,compared:1}
  const summary=$('#migration summary')
  const large='150.119.987.579 min 01 s'
  for(const [referenceMs,mapsMs,expected] of [
    [max,1,[large,'0,001 s']],[3608283,1980331,['60 min 08 s','33 min 00 s']],
    [119999,60000,['2 min 00 s','1 min 00 s']],
    [1,max,['0,001 s',large]],[1000,1000,['1 s','1 s']]
  ]){
    if(status.dataset.state==='ready')button.click()
    await reply({...base,migration:{...one,referenceMs,mapsMs}})
    assert.equal(status.dataset.state,'ready')
    assert.deepEqual(all('#migration dd').map(node=>node.textContent.trim()),[...expected,'1'])
    const hint=$('#migration-reference span').getAttribute('title')
    if(referenceMs===3608283)assert.equal(hint,'3.608,283 s')
    if(referenceMs<60000)assert.equal(hint,null)
    const bars=all('#migration svg[aria-hidden=true] rect').map(node=>Number(node.getAttribute('width')))
    assert.deepEqual(bars,[referenceMs,mapsMs].map(ms=>ms/Math.max(referenceMs,mapsMs)))
    if(referenceMs===max){
      summary.focus()
      summary.click()
    }
    assert.equal($('#migration details').open,true)
    assert.equal(doc.activeElement,summary)
  }
  assert.match($('#migration').textContent,/1 oferta activa\b.*1 página real\b.*1 ficha previa\b.*1 oferta\b/s)
})

test('bad migration evidence rejects the full report before entry and leaves the last reading marked stale',async t=>{
  t.mock.timers.enable({apis:['Date'],now:Date.parse(closing.deadline)})
  const {$,button,reply,status,snapshot,visits}=linkedFrame(t,'#migration')
  await reply({...sample,migration})
  assert.equal(status.dataset.state,'error')
  assert.equal(snapshot.hidden,true)
  assert.equal($('#migration').hidden,true)
  assert.deepEqual(visits,[])
  button.click()
  await reply({...sample,closing,migration})
  assert.deepEqual(visits.map(v=>v.id),['migration'])
  $('#migration summary').click()
  const saved=snapshot.innerHTML
  const bad=[null,undefined,[],false,'private',{}, {...migration,company:'private'},
    {...migration,editionAt:closing.webAt},{...migration,active:closing.web},
    {...migration,editionAt:closing.mcpAt.replace('Z','.000Z')},{...migration,cycles:1},{...migration,cycles:3},
    {...migration,compared:migration.kept-1},{...migration,kept:migration.active-1},
    {...migration,blockedJobs:migration.active+1},{...migration,firstBoards:migration.active+1}]
  for(const key of Object.keys(migration)){
    const raw={...migration}
    delete raw[key]
    bad.push(raw)
    if(key!=='editionAt')bad.push({...migration,[key]:0},{...migration,[key]:Number.MAX_SAFE_INTEGER+1})
  }
  for(const key of ['referenceMs','mapsMs']){
    for(const value of [1.5,-1,'1',true,Infinity,NaN])bad.push({...migration,[key]:value})
  }
  const changed={...sample,externalCalls:83,generatedAt:'2026-07-07T21:15:16Z'}
  for(const data of [
    {...changed,migration},{...changed,closing:{...closing,observedAt:closing.mcpAt},migration},
    ...bad.map(value=>({...changed,closing,migration:value}))
  ]){
    button.click()
    await reply(data)
    assert.equal(status.dataset.state,'stale')
    assert.equal(snapshot.innerHTML,saved)
  }
  button.click()
  await reply(changed)
  assert.equal(status.dataset.state,'ready')
  assert.equal($('#migration').hidden,true)
  assert.equal($('#migration-at').hasAttribute('datetime'),false)
  assert.doesNotMatch($('#migration').textContent,/146\.720|71\.104|private/)
  assert.equal(visits.length,1)
})

test('a simulated view without location or scroll support can still render the report',async t=>{
  const bare=frame(t,'',w=>{
    const view=Object.assign(new w.EventTarget(),{
      AbortController:w.AbortController,setTimeout:w.setTimeout,clearTimeout:w.clearTimeout
    })
    Object.defineProperty(w.document,'defaultView',{value:view})
  })
  const noScroll=frame(t,'#inbox',w=>{w.Element.prototype.scrollIntoView=undefined})
  for(const {reply,status,$} of [bare,noScroll]){
    await reply({...sample,inboxPlan})
    assert.equal(status.dataset.state,'ready')
    assert.equal($('#inbox').hidden,false)
  }
})

test('shadow decisions, grouped incidents and production observations are independent',async t=>{
  const {$,status,reply,snapshot}=frame(t)
  assert.equal(snapshot.hidden,true)
  await reply(sample)
  assert.equal(status.dataset.state,'ready')
  assert.equal($('#message').textContent,'Último cambio en el seguimiento')
  assert.match($('#production .note').textContent,/Catálogo de referencia/)
  assert.equal(snapshot.hidden,false)
  assert.match($('#mode').textContent,/Ensayo local.*sistema anterior sigue publicando/s)
  assert.equal($('#automatic').textContent,'978')
  assert.equal($('#groups').textContent,'1.000')
  assert.match($('#decisions').textContent,/sin escalar.*IA/i)
  assert.equal($('#pending').textContent,'1 pendiente')
  assert.equal($('#decisions a').getAttribute('href'),'#incidents')
  assert.equal($('#incidents').tabIndex,-1)
  assert.equal($('#map').textContent,'2.600.001')
  assert.equal($('#mcp').textContent,'2.412.345')
  assert.equal($('#same-edition').textContent,'Ediciones distintas')
  assert.equal($('#generated-at').dateTime,sample.generatedAt)
  assert.match(status.textContent,/3 ene.*2026.*09:05:06.*Madrid/)
  assert.match($('#edition-at').textContent,/3 ene.*2026.*00:45:50/)
  assert.equal($('#external-calls').textContent,'0')
  assert.equal($('#cost').textContent,'0,00')
  assert.doesNotMatch(snapshot.textContent,/ahorro|cuota|%/i)
  assert.match($('#block-list').textContent,/Lectura.*Revisión.*Falta una página.*map-altas.*24 comprobaciones/s)
  assert.match($('#incident-list').textContent,/Lectura incompleta.*Abierta.*SAP SuccessFactors.*Lectura.*map-altas.*122 observaciones.*Repetir la lectura cerrada/s)
  assert.equal($('#runs time').dateTime,run.day)
  assert.match($('#runs').textContent,/1 h 46 min 45 s.*2\.412\.345.*4.*Confirmada/s)
})

test('only the local assets and an uncached read on entry or explicit refresh are needed',async t=>{
  const {doc,$,all,requests,timers,status,reply,button}=frame(t)
  assert.equal(doc.documentElement.lang,'es')
  assert.deepEqual(all('[src],[href]').map(n=>n.getAttribute('src')??n.getAttribute('href')),
    ['/favicon.png','/operations.css','/operations.mjs','#incidents'])
  assert.equal($('script').type,'module')
  assert.equal($('form,iframe,img,style,[style],script:not([src])'),null)
  assert.ok(all('*').every(n=>n.getAttributeNames().every(key=>!key.startsWith('on'))))
  assert.doesNotMatch(source('css'),/url\s*\(|@import/i)
  assert.doesNotMatch(source('mjs'),/https?:\/\/|innerHTML|insertAdjacentHTML|localStorage|sessionStorage|indexedDB|setInterval|sendBeacon/)
  assert.equal(status.getAttribute('role'),'status')
  assert.equal(status.getAttribute('aria-atomic'),'true')
  assert.equal(status.dataset.state,'loading')
  assert.equal($('#observation').hidden,true)
  assert.deepEqual(all('button,input,select,textarea'),[button])
  assert.equal(button.type,'button')
  assert.equal(button.getAttribute('aria-disabled'),'true')
  button.focus()
  button.click()
  assert.equal(requests.length,1)
  await reply(sample)
  assert.equal(timers.size,0)
  assert.equal(button.getAttribute('aria-disabled'),'false')
  assert.equal($('.label').textContent,'Actualizar')
  doc.dispatchEvent(new doc.defaultView.Event('visibilitychange'))
  doc.defaultView.dispatchEvent(new doc.defaultView.Event('pageshow'))
  assert.equal(requests.length,1)
  button.click()
  button.click()
  assert.equal(requests.length,2)
  assert.equal(status.dataset.state,'loading')
  assert.match(status.textContent,/Actualizando.*Seguimiento al/)
  await reply(sample)
  assert.equal(doc.activeElement,button)
  assert.equal(timers.size,0)
  for(const {path,options} of requests){
    const {method,cache,mode,credentials,redirect,referrerPolicy,body}=options
    assert.deepEqual([path,method,cache,mode,credentials,redirect,referrerPolicy,body],
      ['/status','GET','no-store','same-origin','omit','error','no-referrer',undefined])
  }
  const ids=all('[id]').map(n=>n.id)
  assert.equal(new Set(ids).size,ids.length)
  for(const node of all('section,table'))assert.equal(doc.getElementById(node.getAttribute('aria-labelledby')).tagName,'H2')
  const anchor=$('#decisions a')
  anchor.focus()
  assert.equal(doc.activeElement,anchor)
  const target=doc.getElementById(anchor.hash.slice(1))
  assert.equal(target.getAttribute('tabindex'),'-1')
  target.focus()
  assert.equal(doc.activeElement,target)
})

test('an empty pass is not an all-clear, and missing values stay distinct from measured zeroes',async t=>{
  const {$,status,reply,button,snapshot}=frame(t)
  await reply(sample)
  button.click()
  await reply({...sample,editionAt:null,map:0,mcp:null,sameEdition:null,
    groups:0,automatic:0,blocks:[],incidents:[],runs:[]})
  assert.equal(status.dataset.state,'ready')
  assert.equal(snapshot.hidden,false)
  assert.equal($('#comparison').hidden,true)
  assert.equal($('#no-groups').hidden,false)
  assert.match($('#no-groups').textContent,/Sin observaciones comparables/)
  assert.equal($('#pending').textContent,'Sin registros')
  assert.equal($('#map').textContent,'0')
  assert.equal($('#mcp').textContent,'Sin dato')
  assert.equal($('#same-edition').textContent,'Sin comparar')
  assert.equal($('#no-edition').hidden,false)
  assert.equal($('#edition-at').hasAttribute('datetime'),false)
  assert.equal($('#edition-at').textContent,'')
  for(const id of ['no-blocks','no-incidents','no-runs'])assert.equal($('#'+id).hidden,false)
  for(const id of ['block-list','incident-list','runs'])assert.equal($('#'+id).childElementCount,0)
  assert.equal($('table').hidden,true)
  assert.doesNotMatch(snapshot.textContent,/todo correcto|recuperación confirmada|undefined|null|NaN/i)
  button.click()
  await reply({...sample,automatic:0,map:0,mcp:0,sameEdition:true})
  assert.equal($('#comparison').hidden,false)
  assert.equal($('#automatic').textContent,'0')
  assert.equal($('#groups').textContent,'1.000')
  assert.equal($('#same-edition').textContent,'Misma edición')
  assert.equal($('#edition-at').hidden,false)
  for(const id of ['no-groups','no-blocks','no-incidents','no-runs','no-edition'])assert.equal($('#'+id).hidden,true)
  assert.equal($('table').hidden,false)
})

test('a later rehearsal keeps production, local differences and the reading cutoff distinct',async t=>{
  const {$,all,doc,status,requests,reply}=frame(t)
  await reply({...sample,freshness,trial:trial()})
  assert.equal(status.dataset.state,'ready')
  assert.equal($('#message').textContent,'Último cambio en el seguimiento')
  assert.equal($('#generated-at').dateTime,sample.generatedAt)
  assert.equal($('#trial').hidden,false)
  assert.match($('#mode').textContent,/Ensayo local.*En curso.*sistema anterior sigue publicando/s)
  assert.match($('#trial-title').textContent,/Ensayo de rutina/)
  assert.equal($('#trial-at').dateTime,'2026-07-01T22:15:20.000Z')
  assert.match($('#trial .heading').textContent,/2 jul.*2026.*00:15:20.*Madrid/s)
  assert.deepEqual(all('#trial dd').map(n=>n.textContent),['2.500.123','7.300','1.728','110','2.051','2 min 17 s'])
  assert.match($('#trial-note').textContent,/sin publicar.*entradas incluyen los retornos.*no confirma altas históricas ni cierres/i)
  assert.doesNotMatch($('#trial').textContent,/1\.618|nuevas|cerradas|%|verified|store|replay|reused/i)
  assert.equal($('#map').textContent,'2.600.001')
  assert.equal($('#mcp').textContent,'2.412.345')
  assert.equal($('#same-edition').textContent,'Ediciones distintas')
  assert.equal($('#freshness-at').dateTime,'2026-01-01T23:15:20.000Z')
  assert.equal($('#pending').textContent,'1 pendiente')
  assert.equal($('#trial details').open,false)
  assert.match($('#trial summary').textContent,/2 de 5 pasos resueltos.*En curso.*Map y MCP/s)
  assert.equal($('#trial-work').textContent,'1 prueba realizada y 1 reutilizada')
  assert.equal($('#trial a, #trial button, #trial input'),null)
  const summary=$('#trial summary')
  summary.focus()
  summary.click()
  assert.equal(doc.activeElement,summary)
  assert.equal($('#trial details').open,true)
  assert.deepEqual(all('#trial-steps li strong').map(n=>n.textContent),
    ['Construcción','Repetición','Proyección de Map','Proyección de MCP','Contraste'])
  assert.deepEqual(all('#trial-steps li span').map(n=>n.textContent),
    ['Comprobado · 0 ms','Prueba anterior vigente','En curso','En curso','En espera'])
  assert.equal(requests.length,1)
})

test('a folded trial distinguishes waiting, reuse and work performed independently of elapsed time',async t=>{
  const {$,button,reply}=frame(t)
  const show=async(entry,seconds)=>{
    await reply({...sample,trial:{...entry,seconds}})
    assert.equal($('#trial details').open,false)
    assert.equal($('#trial-duration').previousElementSibling.textContent,'Duración del pase')
    assert.equal($('#trial-duration').getAttribute('aria-describedby'),'trial-work')
    assert.equal($('#trial summary #trial-work').hidden,false)
    return $('#trial-work').textContent
  }
  const waiting=await show(trial('checking',Array(5).fill('waiting')),0)
  assert.match(waiting,/en espera/)
  assert.doesNotMatch(waiting,/realizada|reutilizada|reconstru/i)
  button.click()
  const partial=await show(trial('running',['reused','reused','running','waiting','waiting']),3)
  assert.equal(partial,'2 pruebas reutilizadas')
  button.click()
  const reused=await show(trial('verified-locally',Array(5).fill('reused')),6)
  assert.equal($('#trial-duration').textContent,'6 s')
  assert.match(reused,/reutilizaron todas las pruebas sin reconstruir el índice/)
  assert.match($('#trial-note').textContent,/sin publicar/)
  button.click()
  const changed=await show(trial('verified-locally',['reused','reused','reused','checked','checked']),6)
  assert.equal($('#trial-duration').textContent,'6 s')
  assert.equal(changed,'2 pruebas realizadas y 3 reutilizadas')
  assert.doesNotMatch(changed,/reconstruir/)
  button.click()
  const full=await show({...trial('verified-locally',Array(5).fill('checked')),mode:'final'},1730)
  assert.equal($('#trial-duration').textContent,'28 min 50 s')
  assert.match(full,/5 pruebas realizadas/)
  assert.doesNotMatch(full,/reutiliz/)
})

test('reconnecting after an incident change advances only the tracking clock',async t=>{
  const {$,status,button,requests,reply,snapshot}=frame(t)
  const entry={...trial('verified-locally',Array(5).fill('reused')),at:'2026-01-03T08:00:00Z',seconds:6}
  await reply({...sample,trial:entry})
  const saved=snapshot.innerHTML
  button.click()
  requests.at(-1).reject(Error('offline'))
  await flush()
  assert.equal(status.dataset.state,'stale')
  assert.match(status.textContent,/Datos desactualizados.*Seguimiento al.*09:05:06/s)
  assert.equal(snapshot.innerHTML,saved)
  button.click()
  assert.equal(status.dataset.state,'stale')
  await reply({...sample,trial:entry,generatedAt:'2026-01-03T08:35:10Z',incidents:[]})
  assert.equal(status.dataset.state,'ready')
  assert.match(status.textContent,/Último cambio en el seguimiento.*09:35:10/s)
  assert.doesNotMatch(status.textContent,/oficial|desactualizados|offline/i)
  assert.equal($('#pending').textContent,'Sin registros')
  assert.equal($('#edition-at').dateTime,'2026-01-02T23:45:50.000Z')
  assert.equal($('#trial-at').dateTime,'2026-01-03T08:00:00.000Z')
  assert.equal($('#trial-duration').textContent,'6 s')
})

test('the operator can follow a hold and refresh without losing the open steps or promoting an intermediate state',async t=>{
  const {$,all,button,doc,reply,requests}=frame(t)
  const complete=['checked','reused','checked','reused','checked']
  await reply({...sample,trial:trial('checking',complete)})
  assert.match($('#trial-state').textContent,/En comprobación/)
  assert.doesNotMatch($('#snapshot').textContent,/verificado/i)
  assert.equal($('#trial-held').hidden,true)
  assert.equal($('#trial-running').hidden,true)
  $('#trial summary').click()
  button.focus()
  for(const entry of [
    trial('running',complete),trial('held',['reused','checked','held','held','waiting']),
    {...trial('verified-locally',complete),mode:'final'}
  ]){
    button.click()
    await reply({...sample,trial:entry})
    assert.equal(doc.activeElement,button)
    assert.equal($('#trial details').open,true)
    assert.equal($('#trial-steps').childElementCount,5)
    if(entry.state==='running')assert.doesNotMatch($('#snapshot').textContent,/verificado/i)
    if(entry.state==='held'){
      assert.equal($('#trial-state').textContent,'En pausa')
      assert.equal($('#trial-held').hidden,false)
      assert.match($('#trial summary').textContent,/En pausa.*Map y MCP/s)
      assert.equal(all('#trial-steps li span').filter(n=>n.textContent==='En pausa').length,2)
    }
  }
  assert.equal($('#trial-title').textContent,'Ensayo final')
  assert.equal($('#trial-state').textContent,'Verificado en local')
  assert.match($('#trial summary').textContent,/5 de 5 pasos resueltos/)
  assert.doesNotMatch($('#trial').textContent,/En pausa/)
  assert.equal($('#trial-steps li:last-child span').textContent,'Comprobado · 4.800 ms')
  assert.equal(requests.length,4)
})

test('a held projection does not hide work on its sibling or imply a completed comparison',async t=>{
  const {$,button,reply}=frame(t)
  await reply({...sample,trial:trial('held',['reused','checked','held','running','waiting'])})
  assert.equal($('#trial details').open,false)
  assert.match($('#trial summary').textContent,/2 de 5.*En pausa · Map.*En curso · MCP/s)
  assert.equal($('#trial-steps li:last-child span').textContent,'En espera')
  button.click()
  await reply({...sample,trial:trial('running',['reused','reused','checked','checked','running'])})
  assert.match($('#trial summary').textContent,/4 de 5.*En curso · Contraste/s)
  assert.doesNotMatch($('#trial').textContent,/En pausa|Verificado/)
})

test('a legacy report clears the trial and its disclosure while measured zeroes are explicit',async t=>{
  const {$,all,reply,button,doc}=frame(t)
  await reply(sample)
  assert.equal($('#trial').hidden,true)
  const original=$('#mode').textContent
  const hidden=$('#trial').outerHTML
  button.click()
  const empty={...trial('verified-locally',Array(5).fill('reused')),seconds:0,listed:0,sources:0,
    added:0,returned:0,missing:0}
  await reply({...sample,trial:empty})
  assert.deepEqual(all('#trial dd').map(n=>n.textContent),['0','0','0','0','0','0 s'])
  assert.equal($('#trial-state').textContent,'Verificado en local')
  assert.doesNotMatch($('#trial-steps').textContent,/ms/)
  $('#trial summary').click()
  button.click()
  $('#trial summary').focus()
  await reply(sample)
  assert.equal(doc.activeElement,button)
  assert.equal($('#trial').outerHTML,hidden)
  assert.equal($('#trial').hidden,true)
  assert.equal($('#mode').textContent,original)
  assert.equal($('#trial details').open,false)
  assert.equal($('#trial-at').hasAttribute('datetime'),false)
  assert.equal($('#trial-steps').childElementCount,0)
  assert.ok(all('#trial dd').every(n=>!n.textContent))
  assert.doesNotMatch($('#trial').textContent,/Verificado|2026|pasos resueltos/i)
})

test('reviewed careers pages contribute to the local trial independently of admissions and production',async t=>{
  const {$,status,reply,requests}=frame(t)
  await reply({...sample,freshness,trial:verified,contributions})
  const line=$('#trial-contributions')
  assert.equal(status.dataset.state,'ready')
  assert.equal(line.hidden,false)
  assert.equal(line.closest('section'),$('#trial'))
  assert.equal(line.closest('details'),null)
  assert.equal($('#trial details').open,false)
  assert.equal(line.getAttribute('aria-live'),'polite')
  assert.equal(line.getAttribute('aria-atomic'),'true')
  assert.equal(line.querySelector('a,button,input,summary,[tabindex]'),null)
  assert.match(line.textContent,/ensayo local de Map y MCP incluye 95\sofertas de 12\spáginas de empleo revisadas/)
  assert.match(line.textContent,/4 páginas en el registro \(27\sofertas\)/)
  assert.match(line.textContent,/8 páginas pendientes de admisión \(68\sofertas\)/)
  assert.match(line.textContent,/El registro no confirma la publicación/)
  assert.doesNotMatch(line.textContent,/comunidad|empresa|nuev|producción|publicadas/i)
  assert.equal($('[data-trial="added"]').textContent,'0')
  assert.equal($('[data-trial="listed"]').textContent,'2.500.123')
  assert.equal($('#map').textContent,'2.600.001')
  assert.equal($('#mcp').textContent,'2.412.345')
  assert.equal(requests.length,1)
})

test('only changes to the breakdown update the live region, even if the total stays the same',async t=>{
  const {doc,$,reply,button}=frame(t)
  const report={...sample,trial:verified,contributions}
  await reply(report)
  const line=$('#trial-contributions'),updates=[]
  const observer=new doc.defaultView.MutationObserver(records=>updates.push(...records))
  observer.observe(line,{subtree:true,childList:true,characterData:true,attributes:true})
  button.click()
  await reply({...report,incidents:[]})
  assert.equal(updates.length,0)
  button.click()
  await reply({...report,trial:{...verified,at:'2026-07-02T22:15:20Z',mode:'final'},
    contributions:{registered:contributions.candidate,candidate:contributions.registered}})
  observer.disconnect()
  assert.ok(updates.length)
  assert.match(line.textContent,/8 páginas en el registro \(68\sofertas\)/)
  assert.match(line.textContent,/4 páginas pendientes de admisión \(27\sofertas\)/)
  assert.doesNotMatch(line.textContent,/4 páginas en el registro|8 páginas pendientes/)
})

test('a measured empty group is explicit and singular pages and jobs agree at the boundaries',async t=>{
  const {$,reply,button,status}=frame(t)
  const empty={boards:0,jobs:0},one={boards:1,jobs:1}
  const small={...sample,trial:{...verified,sources:1,listed:1}}
  await reply({...small,contributions:{registered:one,candidate:empty}})
  const line=$('#trial-contributions')
  assert.match(line.textContent,/1\soferta de 1\spágina de empleo revisada\./)
  assert.match(line.textContent,/1 página en el registro \(1\soferta\)/)
  assert.match(line.textContent,/0 páginas pendientes de admisión \(0\sofertas\)/)
  button.click()
  await reply({...small,contributions:{registered:empty,candidate:one}})
  assert.match(line.textContent,/0 páginas en el registro \(0\sofertas\)/)
  assert.match(line.textContent,/1 página pendiente de admisión \(1\soferta\)/)
  button.click()
  const max=Number.MAX_SAFE_INTEGER
  await reply({...sample,trial:{...verified,listed:max,sources:30},
    contributions:{registered:{boards:29,jobs:max-1},candidate:one}})
  assert.equal(status.dataset.state,'ready')
  assert.match(line.textContent,/9\.007\.199\.254\.740\.991\sofertas de 30\spáginas/)
})

test('a disconnected reader keeps one marked snapshot and a new trial cannot inherit page counts',async t=>{
  const {$,reply,doc,status,button,requests,snapshot}=frame(t)
  await reply({...sample,trial:verified})
  const line=$('#trial-contributions'),summary=$('#trial summary')
  assert.equal(line.hidden,true)
  const absent=line.textContent
  summary.click()
  button.click()
  summary.focus()
  await reply({...sample,trial:verified,contributions})
  assert.equal(doc.activeElement,summary)
  assert.equal(line.hidden,false)
  const saved=snapshot.innerHTML
  button.click()
  requests.at(-1).reject(Error('private diagnostic'))
  await flush()
  assert.equal(status.dataset.state,'stale')
  assert.equal(snapshot.innerHTML,saved)
  button.click()
  const later={...verified,at:'2026-07-02T22:15:20Z'}
  await reply({...sample,trial:later})
  assert.equal(status.dataset.state,'ready')
  assert.equal(line.hidden,true)
  assert.equal(line.textContent,absent)
  assert.equal($('#trial details').open,true)
  assert.equal(doc.activeElement,summary)
  button.click()
  await reply({...sample,trial:later,contributions})
  button.click()
  await reply({...sample,trial:trial()})
  assert.equal(line.hidden,true)
  assert.equal(line.textContent,absent)
  button.click()
  await reply({...sample,trial:later,contributions})
  button.click()
  await reply(sample)
  assert.equal(doc.activeElement,button)
  assert.equal($('#trial').hidden,true)
  assert.equal(line.textContent,absent)
})

test('invalid page contributions reject the complete pass before updating any numbers',async t=>{
  const {$,reply,button,status,snapshot}=frame(t)
  await reply({...sample,contributions})
  assert.equal(status.dataset.state,'error')
  assert.equal(snapshot.hidden,true)
  button.click()
  const current={...sample,trial:verified,contributions}
  await reply(current)
  const saved=snapshot.innerHTML
  const zero={boards:0,jobs:0}
  const invalid=[null,undefined,[],false,'private',{},contributions.registered,
    {...contributions,at:verified.at},{registered:zero,candidate:zero},
    {registered:{boards:23,jobs:23},candidate:contributions.candidate}]
  for(const key of ['registered','candidate']){
    const partial={...contributions}
    delete partial[key]
    invalid.push(partial)
    for(const group of [null,[],{boards:1},{jobs:1},{boards:0,jobs:1},{boards:1,jobs:0},
      {boards:2,jobs:1},{boards:1,jobs:1,html:'<i>private</i>'}]){
      invalid.push({...contributions,[key]:group})
    }
    for(const field of ['boards','jobs'])for(const bad of [-1,1.5,NaN,2**53,'1',false,null]){
      invalid.push({...contributions,[key]:{...contributions[key],[field]:bad}})
    }
  }
  for(const patch of [
    {trial:trial('checking',Array(5).fill('checked'))},{trial:trial()},
    {trial:trial('held',['held','waiting','waiting','waiting','waiting'])},
    {trial:{...verified,sources:11}},{trial:{...verified,listed:94}},
    {trial:{...verified,listed:Number.MAX_SAFE_INTEGER},
      contributions:{registered:{boards:1,jobs:Number.MAX_SAFE_INTEGER},candidate:{boards:1,jobs:1}}},
    ...invalid.map(value=>({contributions:value}))
  ]){
    button.click()
    await reply({...current,generatedAt:'2026-07-03T00:00:00Z',automatic:0,incidents:[],...patch})
    assert.equal(status.dataset.state,'stale')
    assert.equal(snapshot.innerHTML,saved)
    assert.equal($('#generated-at').dateTime,sample.generatedAt)
  }
})

test('first reading evidence advances independently of the clock, local trial and public figures',async t=>{
  const {$,status,reply,button}=frame(t)
  const report={...sample,trial:verified,contributions}
  await reply({...report,turn})
  const section=$('#turn'),state=$('#turn-state'),summary=$('#turn-summary')
  assert.equal(status.dataset.state,'ready')
  assert.equal(section.hidden,false)
  assert.equal(section.previousElementSibling,$('#trial'))
  assert.equal(section.getAttribute('aria-live'),'polite')
  assert.equal(section.getAttribute('aria-atomic'),'true')
  assert.match(section.textContent,/Primera lectura real.*Inicio previsto.*Comprobado.*hora de Madrid/s)
  assert.match($('#turn-planned-at').textContent,/21 dic.*2026.*01:30:00/)
  assert.match($('#turn-checked-at').textContent,/20 dic.*2026.*21:20:00/)
  assert.equal($('#turn-checked-at').dateTime,'2026-12-20T20:20:00.000Z')
  assert.equal(state.textContent,'Programada')
  assert.match(summary.textContent,/4\s+empresas admitidas.*4 en el lote.*4\s+previstas.*Inicio sin confirmar/)
  const advance=async patch=>{
    button.click()
    await reply({...report,turn:{...turn,...patch}})
    assert.equal(status.dataset.state,'ready')
    assert.equal($('#map').textContent,'2.600.001')
    assert.equal($('#mcp').textContent,'2.412.345')
    assert.match($('#trial-contributions').textContent,/95\sofertas/)
    assert.equal($('#generated-at').dateTime,sample.generatedAt)
  }
  await advance({checkedAt:'2026-12-21T00:31:00Z'})
  assert.equal(state.textContent,'Programada')
  await advance({phase:'running'})
  assert.equal(state.textContent,'En curso')
  assert.match(summary.textContent,/Inicio confirmado/)
  assert.doesNotMatch(summary.textContent,/lecturas|completas|ofertas|\b0\b/)
  await advance({phase:'closed',read:1,complete:0})
  assert.equal(state.textContent,'Cerrada')
  assert.match(summary.textContent,/1\slectura, 0\scompletas.*pendientes de cotejo/)
  assert.doesNotMatch(summary.textContent,/\d\s+ofertas/)
  for(const listed of [0,1,12345]){
    await advance({phase:'verified',read:4,complete:4,listed})
    assert.equal(state.textContent,'Verificada en privado')
    assert.match(summary.textContent,/4\slecturas.*4\scompletas.*Map privado y MCP.*no confirma la publicación/)
    assert.ok(summary.textContent.replaceAll('\u00a0',' ').includes(
      listed===0?'0 ofertas cotejadas':listed===1?'1 oferta cotejada':'12.345 ofertas cotejadas'))
  }
})

test('first reading holds identify the gap between the file and policy, even without a trial',async t=>{
  const {$,button,reply,status,doc}=frame(t)
  const held={...turn,phase:'held',selected:0,due:0}
  await reply({...sample,turn:held})
  const section=$('#turn')
  assert.equal($('#trial').hidden,true)
  assert.match(section.textContent,/Por revisar.*4 sin lectura prevista/s)
  assert.match(section.textContent,/4\s+empresas admitidas.*0 en el lote.*0\s+previstas/s)
  assert.doesNotMatch(section.textContent,/lecturas|completas|ofertas/)
  const changes=[]
  const observer=new doc.defaultView.MutationObserver(records=>changes.push(...records))
  observer.observe(section,{subtree:true,childList:true,characterData:true,attributes:true})
  button.click()
  await reply({...sample,turn:held,incidents:[]})
  observer.disconnect()
  assert.equal(changes.length,0)
  button.click()
  await reply({...sample,turn:{...held,selected:4,due:3,read:2,complete:1,checkedAt:'2026-07-01T22:15:20Z'}})
  assert.equal(status.dataset.state,'ready')
  assert.match(section.textContent,/1 sin lectura prevista.*4 en el lote.*3\sprevistas.*2\slecturas.*1\scompleta\./s)
  assert.match($('#turn-checked-at').textContent,/2 jul.*2026.*00:15:20/)
  assert.doesNotMatch(section.textContent,/ofertas|diciembre/)
})

test('bad first reading evidence retains the whole last snapshot and omission clears both clocks',async t=>{
  const {$,status,reply,snapshot,button,requests}=frame(t)
  const section=$('#turn'),absent=section.outerHTML
  await reply({...sample,turn:null})
  assert.equal(status.dataset.state,'error')
  assert.equal(snapshot.hidden,true)
  button.click()
  await reply({...sample,turn:{...turn,phase:'verified',read:4,complete:4,listed:27}})
  const saved=snapshot.innerHTML
  for(const patch of [
    {phase:'private'},{company:'private'},{checkedAt:'2026-02-29T00:00:00Z'},{plannedAt:0},
    {admitted:0},{selected:5},{due:3},{phase:'held',read:0},{phase:'held',complete:1},
    {phase:'running',read:0,complete:0},{phase:'closed'},{phase:'closed',read:2,complete:3},
    {phase:'closed',read:5,complete:4},{phase:'closed',read:4,complete:4,listed:1},
    {phase:'verified',read:4,complete:3,listed:0},{phase:'verified',read:4,complete:4,listed:2**53}
  ]){
    button.click()
    await reply({...sample,incidents:[],map:0,turn:{...turn,...patch}})
    assert.equal(status.dataset.state,'stale')
    assert.equal(snapshot.innerHTML,saved)
  }
  button.click()
  requests.at(-1).reject(Error('private diagnostic'))
  await flush()
  assert.equal(status.dataset.state,'stale')
  assert.equal(snapshot.innerHTML,saved)
  button.click()
  await reply({...sample,trial:verified,contributions})
  assert.equal(status.dataset.state,'ready')
  assert.equal(section.hidden,true)
  assert.equal(section.outerHTML,absent)
})

test('the inbox separates delivery, receipt and possible routes from a verified real reading',async t=>{
  const {doc,$,reply,button,status}=frame(t)
  const report={...sample,trial:verified,contributions,closing,
    turn:{...turn,phase:'verified',read:4,complete:4,listed:16}}
  await reply(report)
  const section=$('#inbox'),absent=section.outerHTML
  const neighbors=()=>['production','trial','turn'].map(id=>$('#'+id).outerHTML)
  const before=neighbors()
  assert.equal(section.hidden,true)
  button.click()
  $('#trial summary').focus()
  await reply({...report,inboxPlan})
  assert.equal(status.dataset.state,'ready')
  assert.equal(doc.activeElement,$('#trial summary'))
  assert.equal(section.previousElementSibling,$('#turn'))
  assert.equal(section.hidden,false)
  assert.equal(section.getAttribute('aria-live'),'polite')
  assert.equal(section.getAttribute('aria-atomic'),'true')
  assert.equal(section.querySelector('button,a,input,form,progress,[tabindex]'),null)
  assert.equal($('#inbox-day').dateTime,inboxPlan.day)
  assert.match($('#inbox-day').textContent,/8 jul.*2026/)
  assert.match($('#inbox-times').textContent,/UTC.*9 jul.*2026.*00:17:23.*Madrid/s)
  assert.match($('#inbox-pending').textContent,/17\spendientes de admisión/)
  assert.match($('#inbox-summary').textContent,/20\spropuestas.*3 en el registro activo.*Sin acuse de recepción/)
  assert.match($('#inbox-routes').textContent,/12.*lector ordinario.*4.*turno separado.*1.*colección/)
  assert.match(section.textContent,/reparto previsto no confirma.*lectura.*publicación/)
  assert.doesNotMatch(section.textContent,/retirad|conflicto|sin ruta|varias rutas|paradas|%|verificad/i)
  button.click()
  await reply({...report,inboxPlan:{...inboxPlan,acknowledged:true}})
  assert.match($('#inbox-summary').textContent,/3 en el registro activo.*Acuse de recepción registrado/)
  button.click()
  await reply({...report,inboxPlan:{...inboxPlan,day:'2026-07-09',checkedAt:'2026-07-09T04:30:00Z'}})
  assert.equal($('#inbox-day').dateTime,'2026-07-09')
  assert.equal($('#inbox-checked-at').dateTime,'2026-07-09T04:30:00.000Z')
  assert.match($('#inbox-summary').textContent,/Sin acuse de recepción/)
  assert.deepEqual(neighbors(),before)
  button.click()
  await reply(report)
  assert.equal(section.outerHTML,absent)
})

test('the inbox reports conflicts at equal totals and never counts a stop twice',async t=>{
  const {$,doc,reply,button}=frame(t)
  await reply({...sample,inboxPlan})
  const section=$('#inbox'),mutations=[]
  const observer=new doc.defaultView.MutationObserver(records=>mutations.push(...records))
  observer.observe(section,{attributes:true,childList:true,characterData:true,subtree:true})
  button.click()
  await reply({...sample,inboxPlan,incidents:[]})
  assert.equal(mutations.length,0)
  button.click()
  await reply({...sample,inboxPlan:reviewPlan})
  observer.disconnect()
  assert.ok(mutations.length)
  assert.equal($('#turn').hidden,true)
  assert.match($('#inbox-pending').textContent,/17\spendientes/)
  assert.match($('#inbox-review').textContent,/1 coincide con un registro retirado.*2\sconflictos/)
  assert.match($('#inbox-unresolved').textContent,/Entre las pendientes.*3 sin ruta.*2 con varias rutas/)
  assert.match($('#inbox-stopped').textContent,/lista de paradas excluye 3\spropuestas de este reparto/)
  button.click()
  await reply({...sample,inboxPlan:{...reviewPlan,retired:0,conflict:3}})
  assert.match($('#inbox-review').textContent,/3 conflictos/)
  assert.doesNotMatch(section.textContent,/retirado/)
  button.click()
  await reply({...sample,inboxPlan:{...inboxPlan,total:1,registered:0,awaiting:{...noRoutes,ambiguous:1}}})
  assert.equal($('#inbox-pending').textContent,'1 pendiente de admisión')
  assert.equal($('#inbox-routes').hidden,true)
  assert.match($('#inbox-unresolved').textContent,/1 con varias rutas/)
  assert.doesNotMatch(section.textContent,/sin ruta|paradas|conflictos/)
  button.click()
  await reply({...sample,inboxPlan:{...inboxPlan,day:'2026-07-09',checkedAt:'2026-07-09T00:01:00Z',
    total:1,registered:1,awaiting:noRoutes}})
  assert.equal($('#inbox-day').dateTime,'2026-07-09')
  assert.match($('#inbox-pending').textContent,/0\spendientes/)
  assert.match($('#inbox-summary').textContent,/1\spropuesta · 1 en el registro activo/)
  for(const key of ['review','stopped','routes','unresolved']){
    assert.equal($('#inbox-'+key).hidden,true)
    assert.equal($('#inbox-'+key).textContent,'')
  }
})

test('a malformed inbox rejects the whole update, including when Madrid has moved to the next day',async t=>{
  const {reply,snapshot,button,status}=frame(t)
  await reply({...sample,inboxPlan:null})
  assert.equal(status.dataset.state,'error')
  assert.equal(snapshot.hidden,true)
  button.click()
  await reply({...sample,inboxPlan:reviewPlan})
  const saved=snapshot.innerHTML
  for(const patch of [
    {day:'2026-07-09'},{day:'2026-02-29'},{checkedAt:'2026-07-08T22:17:23.000Z'},{acknowledged:1},
    {url:'private'},{total:19},{total:0,registered:0,awaiting:noRoutes},{total:201,registered:201,awaiting:noRoutes},
    {conflict:-1,retired:1},{registered:'3'},{stopped:0.5},{stopped:18},{awaiting:null},
    {awaiting:{...inboxPlan.awaiting,extra:0}},{awaiting:{...noRoutes,unassigned:17},stopped:1}
  ]){
    button.click()
    await reply({...sample,incidents:[],map:0,inboxPlan:{...inboxPlan,...patch}})
    assert.equal(status.dataset.state,'stale')
    assert.equal(snapshot.innerHTML,saved)
  }
})

test('public closing replaces the old comparison and risk without changing the rehearsal or first reading',async t=>{
  t.mock.timers.enable({apis:['Date'],now:Date.parse(closing.observedAt)})
  const {$,all,button,reply,status,doc}=frame(t)
  const old={...sample,trial:verified,contributions,turn,freshness,map:321,mcp:321,sameEdition:true}
  await reply(old)
  const panels=()=>['production','trial','turn','freshness','coverage'].map(id=>$('#'+id).outerHTML)
  const original=panels()
  button.click()
  $('#trial summary').focus()
  await reply({...old,closing})
  assert.equal(status.dataset.state,'ready')
  assert.equal(doc.activeElement,$('#trial summary'))
  assert.equal($('#map').textContent,'70.231')
  assert.equal($('#mcp').textContent,'70.123')
  assert.equal($('#same-edition').textContent,'Ediciones distintas')
  assert.match($('#map').parentElement.textContent,/Map público.*4 jul.*2026.*00:10:00/s)
  assert.match($('#mcp').parentElement.textContent,/MCP oficial.*4 jul.*2026.*23:15:16/s)
  assert.match($('#production').textContent,/Observación.*Madrid.*5 jul.*2026.*00:22:23/s)
  assert.doesNotMatch($('#production').textContent,/321|ene/)
  assert.equal($('#edition-at').hasAttribute('datetime'),false)
  assert.equal($('#observed-at').dateTime,'2026-07-04T22:22:23.000Z')
  assert.equal($('#generated-at').dateTime,sample.generatedAt)
  assert.equal($('#freshness-at').dateTime,'2026-01-01T23:15:20.000Z')
  assert.equal($('#reading-risk').hidden,true)
  assert.ok(all('#reading-risk dd').every(n=>!n.textContent))
  assert.deepEqual(panels().slice(1,3),original.slice(1,3))
  assert.equal($('#coverage').hidden,false)
  assert.match($('#coverage').textContent,/Riesgo de cobertura.*6 jul.*2026.*00:25:00.*Madrid/s)
  assert.match($('#coverage-note').textContent,/MCP.*[Nn]o confirma.*cierre de vacantes/)
  assert.deepEqual(all('#coverage dt').map(n=>n.textContent),
    ['Total estimado','Revisión del lector','Turno interrumpido','Lector independiente'])
  assert.deepEqual(all('#coverage dd').map(n=>n.textContent.replaceAll('\u00a0',' ')),
    ['11 fuentes, 1.593 ofertas','8 fuentes, 1.582 ofertas','2 fuentes, 11 ofertas','1 fuente, 0 ofertas'])
  button.click()
  await reply(old)
  assert.deepEqual(panels(),original)
})

test('public closing handles matching clocks, empty risk and a change of identity at equal counts',async t=>{
  const {$,all,button,reply}=frame(t)
  const empty={...closing,webAt:closing.mcpAt,web:0,mcp:0,risk:[]}
  await reply({...sample,closing:empty})
  assert.equal($('#same-edition').textContent,'Ediciones distintas')
  assert.equal($('#map').textContent,'0')
  assert.equal($('#mcp').textContent,'0')
  assert.deepEqual(all('#coverage dd').map(n=>n.textContent.replaceAll('\u00a0',' ')),['0 fuentes, 0 ofertas'])
  button.click()
  await reply({...sample,closing:{...empty,sameEdition:true,web:1,mcp:1,risk:[{cause:'separate',jobs:1,sources:1}]}})
  assert.equal($('#same-edition').textContent,'Misma edición')
  assert.deepEqual(all('#coverage dt').map(n=>n.textContent),['Total estimado','Lector independiente'])
  assert.match($('#coverage dd').textContent,/1\sfuente, 1\soferta$/)
  assert.equal($('#trial').hidden,true)
  assert.equal($('#freshness').hidden,true)
})

test('the forecast expires at its own deadline in an open or restored tab without polling',async t=>{
  const deadline=Date.parse(closing.deadline)
  t.mock.timers.enable({apis:['Date'],now:deadline-1000})
  const {$,doc,reply,requests,timers,button}=frame(t)
  const state=$('#forecast-state')
  await reply({...sample,closing})
  assert.equal(state.getAttribute('role'),'status')
  assert.equal(state.textContent,'Previsión vigente')
  const totals=$('#coverage dl').textContent
  const [wake]=timers.values()
  assert.equal(wake.ms,1000)
  t.mock.timers.setTime(deadline)
  wake.fn()
  assert.equal(state.textContent,'Previsión vencida')
  assert.equal($('#coverage dl').textContent,totals)
  assert.equal(timers.size,0)
  assert.equal(requests.length,1)
  button.click()
  const later={...closing,observedAt:closing.deadline,deadline:'2026-07-06T22:25:00Z'}
  await reply({...sample,closing:later})
  assert.equal(state.textContent,'Previsión vigente')
  assert.equal(timers.size,1)
  t.mock.timers.setTime(Date.parse(later.deadline)+1)
  doc.defaultView.dispatchEvent(new doc.defaultView.Event('pageshow'))
  assert.equal(state.textContent,'Previsión vencida')
  assert.equal(timers.size,0)
  assert.equal(requests.length,2)
})

test('expired or missing forecasts never inherit a pending state, even when a refresh fails',async t=>{
  const deadline=Date.parse(closing.deadline)
  t.mock.timers.enable({apis:['Date'],now:deadline})
  const {$,reply,requests,timers,status,button}=frame(t)
  const state=$('#forecast-state')
  await reply({...sample,closing})
  assert.equal(state.textContent,'Previsión vencida')
  assert.equal(timers.size,0)
  button.click()
  const future={...closing,deadline:'2027-01-03T08:05:06Z'}
  await reply({...sample,closing:future})
  assert.equal(state.textContent,'Previsión vigente')
  assert.ok([...timers.values()].every(({ms})=>ms>0&&ms<=2147483647))
  button.click()
  t.mock.timers.setTime(Date.parse(future.deadline))
  requests.at(-1).reject(Error('private diagnostic'))
  await flush()
  assert.equal(status.dataset.state,'stale')
  assert.match(status.textContent,/Datos desactualizados.*Seguimiento local al.*3 ene/s)
  assert.equal(state.textContent,'Previsión vencida')
  assert.equal($('#map').textContent,'70.231')
  button.click()
  await reply({...sample,closing:{...closing,deadline:'2028-01-01T00:00:00Z'}})
  const [wake]=timers.values()
  button.click()
  await reply({...sample,map:null,mcp:null,editionAt:null,sameEdition:null})
  wake.fn()
  assert.equal(timers.size,0)
  assert.equal(state.textContent,'')
  assert.equal($('#coverage').hidden,true)
  assert.equal($('#coverage dd'),null)
  assert.equal($('#no-edition').hidden,false)
  assert.equal($('#same-edition').textContent,'Sin comparar')
  assert.equal($('#map').textContent,'Sin dato')
})

test('invalid or older public closing evidence cannot refresh any part of the last valid snapshot',async t=>{
  t.mock.timers.enable({apis:['Date'],now:Date.parse(closing.deadline)})
  const {reply,snapshot,button,status}=frame(t)
  await reply({...sample,closing:null})
  assert.equal(status.dataset.state,'error')
  assert.equal(snapshot.hidden,true)
  button.click()
  await reply({...sample,closing,trial:verified,turn,freshness})
  const saved=snapshot.innerHTML,row=closing.risk[0],max=Number.MAX_SAFE_INTEGER
  for(const patch of [
    {url:'private'},{web:-1},{mcp:2**53},{webAt:closing.deadline},{mcpAt:closing.deadline},
    {observedAt:'2026-07-04T22:22:23.000Z'},{observedAt:'2026-07-04T22:22:22Z'},
    {deadline:closing.observedAt},{deadline:'2027-02-29T00:00:00Z'},{sameEdition:'false'},
    {sameEdition:true,mcp:closing.web},{sameEdition:true,webAt:closing.mcpAt},{mcp:1592},
    {risk:{}},{risk:[null]},{risk:[row,row]},{risk:[{...row,cause:'private'}]},{risk:[{...row,link:'private'}]},
    {risk:[{...row,sources:0}]},{risk:[{...row,jobs:1.5}]},{risk:[{...row,sources:max},closing.risk[1]]},
    {mcp:max,risk:[{...row,jobs:max},closing.risk[1]]}
  ]){
    button.click()
    await reply({...sample,generatedAt:'2026-01-04T12:00:00Z',incidents:[],closing:{...closing,...patch}})
    assert.equal(status.dataset.state,'stale')
    assert.equal(snapshot.innerHTML,saved)
  }
})

test('a malformed trial never replaces all or part of the last valid report',async t=>{
  const {$,reply,button,snapshot,status}=frame(t)
  await reply({...sample,trial:null})
  assert.equal(status.dataset.state,'error')
  assert.equal(snapshot.hidden,true)
  button.click()
  await reply({...sample,trial:trial()})
  const before=snapshot.innerHTML
  const {steps}=trial()
  const patches=[
    {state:'held'},{state:'verified-locally'},{mode:'publish'},{state:'unknown'},{at:'2026-02-29T00:00:00Z'},
    {at:'2026-01-01T00:00:00.000Z'},{at:'2026-01-01T00:00:00+00:00'},{seconds:'1'},{sources:2**53},
    {added:2500124},{returned:1729},{missing:-1},{args:'private detail'},{steps:[]},{steps:[...steps].reverse()},
    ...[{ms:null},{ms:-1},{ms:0.1},{status:'reused'},{status:'done'},{html:'<i>private</i>'}]
      .map(change=>({steps:[{...steps[0],...change},...steps.slice(1)]}))
  ]
  for(const value of [null,{},'private detail',...patches.map(patch=>({...trial(),...patch}))]){
    button.click()
    await reply({...sample,trial:value,automatic:0,incidents:[],generatedAt:'2026-07-05T05:10:00Z'})
    assert.equal(status.dataset.state,'stale')
    assert.equal(snapshot.innerHTML,before)
    assert.equal($('#generated-at').dateTime,sample.generatedAt)
  }
})

test('reading age belongs to the source at the fixed cutoff, with separate simulation and collection risk',async t=>{
  const {$,all,button,reply,status}=frame(t)
  await reply({...sample,freshness})
  assert.equal(status.dataset.state,'ready')
  assert.equal($('#freshness').hidden,false)
  assert.equal($('#freshness-at').dateTime,'2026-01-01T23:15:20.000Z')
  assert.match($('#freshness-at').textContent,/2 ene.*2026.*00:15:20/)
  assert.match($('#freshness .heading').textContent,/Madrid/)
  const totals=id=>all('#'+id+' dd').map(node=>node.textContent)
  assert.deepEqual(totals('reading-age'),['1.683.373','1.670.780','799.535'])
  assert.deepEqual(totals('reading-sources'),['47.079','41.500','955'])
  assert.deepEqual(totals('reading-plan'),['200','13.303','12'])
  assert.deepEqual(totals('reading-risk'),['56','149'])
  assert.match($('#age-title').textContent,/Ronda ordinaria.*14 sistemas/)
  assert.match($('#reading-age dl').textContent,/Al menos 7 días.*De ellas, 14 días o más/s)
  assert.match($('#age-note').textContent,/última lectura de la fuente.*caducidad ni cierre/)
  assert.match($('#reading-sources').textContent,/Candidatas.*Retenidas.*lectura parcial.*bloqueadas.*otra ronda/is)
  assert.match($('#reading-plan').textContent,/simulada.*cubriría.*sin contactar/is)
  assert.match($('#reading-risk').textContent,/Otras 10 colecciones.*riesgo.*siguiente corte.*antigüedad/s)
  for(const list of all('#freshness dl')){
    assert.equal($('#'+list.getAttribute('aria-labelledby')),list.previousElementSibling)
    assert.equal($('#'+list.getAttribute('aria-describedby')),list.nextElementSibling)
  }
  assert.equal($('#freshness a, #freshness button, #freshness input'),null)
  assert.equal($('#pending').textContent,'1 pendiente')
  assert.equal($('#external-calls').textContent,'0')
  const before=$('#freshness').textContent
  button.click()
  await reply({...sample,freshness,generatedAt:'2026-01-04T08:05:06Z'})
  assert.equal($('#freshness').textContent,before)
  assert.match($('#generated-at').textContent,/4 ene.*09:05:06/)
})

test('an absent measurement is hidden, zeroes are explicit and a later legacy response clears the values',async t=>{
  const {$,all,reply,button}=frame(t)
  await reply(sample)
  assert.equal($('#freshness').hidden,true)
  const empty=Object.fromEntries(Object.keys(freshness).map(k=>[k,k==='asOf'?freshness.asOf:0]))
  button.click()
  await reply({...sample,freshness:empty})
  assert.equal($('#freshness').hidden,false)
  assert.equal(all('#freshness dd').length,11)
  assert.ok(all('#freshness dd').every(n=>n.textContent==='0'))
  button.click()
  await reply({...sample,freshness})
  assert.equal($('#reading-risk dd').textContent,'56')
  button.click()
  await reply({...sample,generatedAt:'2026-01-04T08:05:06Z'})
  assert.equal($('#freshness').hidden,true)
  assert.equal($('#freshness-at').textContent,'')
  assert.equal($('#freshness-at').hasAttribute('datetime'),false)
  assert.ok(all('#freshness dd').every(n=>!n.textContent))
})

test('invalid optional readings retain the entire stale snapshot until a valid pass arrives',async t=>{
  const {$,status,button,reply,snapshot}=frame(t)
  await reply({...sample,freshness:{asOf:freshness.asOf}})
  assert.equal(status.dataset.state,'error')
  assert.equal(snapshot.hidden,true)
  button.click()
  await reply({...sample,freshness})
  const saved=snapshot.innerHTML
  const patches=[
    {asOf:'2026-01-06T00:00:00Z'},{asOf:'2026-01-01'},
    {fourteenDays:freshness.sevenDays+1},{sevenDays:freshness.sample+1},{sources:42000},
    {planned:42000},{plannedJobs:freshness.sample+1},{systems:0},{systems:15},{failed:-1},
    {planned:0,systems:0},{renewalRisk:0},{riskJobs:'private note'}
  ]
  for(const value of [null,{},'private note',...patches.map(patch=>({...freshness,...patch}))]){
    button.click()
    await reply({...sample,generatedAt:'2026-01-05T05:30:00Z',automatic:1000,incidents:[],freshness:value})
    assert.equal(status.dataset.state,'stale')
    assert.equal(snapshot.innerHTML,saved)
    assert.equal($('#generated-at').dateTime,sample.generatedAt)
  }
  button.click()
  await reply({...sample,freshness:{...freshness,asOf:'2026-01-03T08:05:06.789Z',plannedJobs:0}})
  assert.equal(status.dataset.state,'ready')
  assert.equal($('#freshness-at').dateTime,sample.generatedAt)
  assert.equal($('[data-freshness="plannedJobs"]').textContent,'0')
})

test('block order and responsibility survive review, pause, unknown and unchecked states',async t=>{
  const {$,all,reply}=frame(t)
  const blocks=['ok','paused','unknown','review','ok'].map((state,i)=>({
    ...block,id:'phase-'+i,name:'Bloque '+i,owner:'map-'+i,state,checks:[1,0,0,5,0][i]
  }))
  await reply({...sample,blocks,incidents:[]})
  assert.deepEqual(all('#block-list h3').map(n=>n.textContent),blocks.map(row=>row.name))
  assert.deepEqual(all('#block-list .owner').map(n=>n.textContent),blocks.map(row=>row.owner))
  assert.deepEqual(all('#block-list .tag').map(n=>n.textContent),
    ['Comprobado','En pausa','Sin evaluar','Revisión','Sin evaluar'])
  assert.equal($('.checks').textContent,'1 comprobación')
  assert.equal($('#review-count').textContent,'1 en revisión')
  assert.equal($('#no-incidents').hidden,false)
})

test('only confirmed incidents are recovered, with common failures and multiple causes kept separate',async t=>{
  const {$,all,button,reply}=frame(t)
  const incidents=['confirmed','open','assigned','diagnosed','tested'].map((state,i)=>({
    ...incident,id:'issue-'+i,state,title:'Caso '+i,observations:i,ats:i===1?null:incident.ats,
    next:i===0?null:incident.next
  }))
  await reply({...sample,groups:0,automatic:0,incidents})
  assert.equal($('#no-groups').hidden,false)
  assert.equal($('#pending').textContent,'4 pendientes')
  assert.equal($('#incident-count').textContent,'4 pendientes · 1 confirmada')
  assert.deepEqual(all('#incident-list .tag').map(n=>n.textContent),
    ['Abierta','Asignada','Diagnosticada','Prueba realizada','Recuperación confirmada'])
  assert.deepEqual(all('#incident-list h3').map(n=>n.textContent),['Caso 1','Caso 2','Caso 3','Caso 4','Caso 0'])
  assert.equal($('.system').textContent,'Fallo común')
  assert.equal($('.observations').textContent,'1 observación')
  assert.equal($('#incident-list li:last-child .action').hidden,true)
  button.click()
  await reply({...sample,incidents:[incidents[0]]})
  assert.equal($('#pending').textContent,'0 pendientes')
  assert.equal($('#incident-count').textContent,'0 pendientes · 1 confirmada')
  assert.equal($('#incident-list').childElementCount,1)
})

test('Madrid uses the correct local day and daylight saving time without inferring an edition from totals',async t=>{
  const {$,reply,button}=frame(t)
  await reply({...sample,generatedAt:'2026-03-29T01:00:00.001Z',editionAt:'2026-03-29T00:59:59Z',mcp:sample.map})
  assert.match($('#edition-at').textContent,/29 mar.*01:59:59/)
  assert.match($('#generated-at').textContent,/29 mar.*03:00:00/)
  assert.equal($('#same-edition').textContent,'Ediciones distintas')
  button.click()
  await reply({...sample,generatedAt:'2026-07-07T22:35:10+00:00',editionAt:'2026-07-07T22:00:00Z',
    map:null,mcp:null,sameEdition:null})
  assert.match($('#edition-at').textContent,/8 jul.*00:00:00/)
  assert.match($('#generated-at').textContent,/8 jul.*00:35:10/)
  assert.equal($('#map').textContent,'Sin dato')
  assert.equal($('#mcp').textContent,'Sin dato')
  assert.equal($('#same-edition').textContent,'Sin comparar')
})

test('actual external usage keeps micro-dollar precision even at the safe integer limit',async t=>{
  const {$,button,reply}=frame(t)
  for(const [costMicros,expected] of [
    [1,'0,000001'],[10000,'0,01'],[1234567890,'1.234,56789'],[Number.MAX_SAFE_INTEGER,'9.007.199.254,740991']
  ]){
    button.click()
    await reply({...sample,externalCalls:1234,costMicros})
    assert.equal($('#external-calls').textContent,'1.234')
    assert.equal($('#cost').textContent,expected)
  }
})

test('newest runs come first, with null durations, zero counts and independent exit and confirmation fields',async t=>{
  const {$,all,reply}=frame(t)
  await reply({...sample,runs:[
    {...run,day:'2025-12-31',seconds:60},
    {...run,day:'2026-01-02',seconds:0,listed:0,exit:0,confirmed:false},
    {...run,seconds:null,listed:null,exit:null,confirmed:false},
    {...run,day:'2026-01-01',seconds:90001}
  ]})
  assert.equal($('thead th').getAttribute('aria-sort'),'descending')
  assert.deepEqual(all('#runs th[scope="row"] time').map(n=>n.dateTime),
    ['2026-01-03','2026-01-02','2026-01-01','2025-12-31'])
  const rows=all('#runs tr').map(row=>[...row.querySelectorAll('td')].map(n=>n.lastChild.textContent))
  assert.deepEqual(rows[0],['Sin dato','Sin dato','Sin dato','Sin confirmar'])
  assert.deepEqual(rows[1],['0 s','0','0','Sin confirmar'])
  assert.deepEqual(rows[2],['25 h 1 s','2.412.345','4','Confirmada'])
  assert.equal(rows[3][0],'1 min')
  assert.deepEqual(all('#runs tr:first-child td span[aria-hidden="true"]').map(n=>n.textContent),
    all('thead th[scope="col"]').slice(1).map(n=>n.textContent))
})

test('free text is bounded plain text and cannot introduce markup, links, actions or extra fields',async t=>{
  const {$,all,reply,snapshot}=frame(t)
  const markup='<i>solo texto</i>',long=markup+'\n\u202e'+'🌐'.repeat(250)+'tail'
  await reply({...sample,privateDetail:'never displayed',
    blocks:[{...block,name:long,owner:long,summary:long}],
    incidents:[{...incident,owner:long,ats:long,title:long,next:long}]})
  assert.equal(snapshot.hidden,false)
  assert.equal($('#snapshot i, #snapshot img, #snapshot script, #snapshot button'),null)
  assert.equal(all('a').length,1)
  assert.doesNotMatch(snapshot.textContent,/tail|\u202e|never displayed|\ufffd/)
  for(const [selector,limit] of [['#block-list h3',64],['.owner',48],['.summary',200],
    ['#incident-list h3',96],['.system',48],['.phase',64],['.action span',200]]){
    for(const node of all(selector)){
      assert.ok(node.textContent.startsWith(markup))
      assert.ok(node.textContent.endsWith('…'))
      assert.ok(Array.from(node.textContent).length<=limit)
    }
  }
})

test('first failure stays empty and private until a successful manual read',async t=>{
  const {doc,requests,button,status,snapshot,timers,reply,$}=frame(t)
  requests[0].reject(Error('private diagnostic'))
  await flush()
  assert.equal(status.dataset.state,'error')
  assert.equal(snapshot.hidden,true)
  assert.equal($('#observation').hidden,true)
  assert.equal($('#automatic').textContent,'')
  assert.equal(button.getAttribute('aria-disabled'),'false')
  assert.equal(timers.size,0)
  assert.doesNotMatch(doc.body.outerHTML,/private diagnostic/)
  button.click()
  await reply(sample)
  assert.equal(status.dataset.state,'ready')
  assert.equal(snapshot.hidden,false)
  assert.equal(requests.length,2)
})

test('failed, malformed and older updates retain one complete reading with its original timestamp',async t=>{
  const {$,requests,button,status,snapshot,timers,reply}=frame(t)
  await reply(sample)
  const saved=snapshot.innerHTML
  const fresh={...sample,generatedAt:'2026-01-03T08:15:00Z',automatic:1000,incidents:[],map:null,sameEdition:null}
  const responses=[
    {ok:false,json:async()=>fresh},
    {ok:true,json:async()=>{throw SyntaxError('private diagnostic')}},
    {ok:true,json:async()=>({...fresh,generatedAt:'2026-01-03T08:05:06.788Z'})},
    {ok:true,json:async()=>({...fresh,runs:[run,{...run,day:'2026-02-29'}]})}
  ]
  for(const response of responses){
    button.click()
    assert.equal(snapshot.innerHTML,saved)
    requests.at(-1).resolve(response)
    await flush()
    assert.equal(status.dataset.state,'stale')
    assert.match(status.textContent,/Datos desactualizados.*Seguimiento al.*09:05:06/s)
    assert.doesNotMatch(status.textContent,/private diagnostic/)
    assert.equal($('#generated-at').dateTime,sample.generatedAt)
    assert.equal(snapshot.hidden,false)
    assert.equal(snapshot.innerHTML,saved)
    assert.equal(timers.size,0)
  }
  button.click()
  assert.equal($('.label').textContent,'Actualizando…')
  assert.match(status.textContent,/Datos desactualizados.*09:05:06/s)
  await reply(fresh)
  assert.equal(status.dataset.state,'ready')
  assert.doesNotMatch(status.textContent,/desactualizados/)
  assert.equal($('#generated-at').dateTime,'2026-01-03T08:15:00.000Z')
  assert.equal($('#automatic').textContent,'1.000')
  assert.equal($('#incident-list').childElementCount,0)
  assert.equal($('#map').textContent,'Sin dato')
})

test('a timed-out body cannot overwrite a subsequent pass even if the transport ignores cancellation',async t=>{
  const {$,requests,timers,button,status,reply}=frame(t)
  await reply(sample)
  const body=Promise.withResolvers()
  button.click()
  requests[1].resolve({ok:true,json:()=>body.promise})
  await flush()
  const [{fn,ms}]=timers.values()
  assert.equal(ms,10000)
  fn()
  assert.equal(requests[1].options.signal.aborted,true)
  assert.equal(status.dataset.state,'stale')
  assert.equal(requests.length,2)
  assert.equal(timers.size,0)
  button.click()
  await reply({...sample,generatedAt:'2026-01-03T08:10:00Z',automatic:900})
  body.resolve({...sample,generatedAt:'2026-01-03T08:20:00Z',incidents:[]})
  await flush()
  assert.equal(status.dataset.state,'ready')
  assert.equal($('#automatic').textContent,'900')
  assert.equal($('#pending').textContent,'1 pendiente')
  assert.equal(requests.length,3)
  assert.equal(timers.size,0)
})

test('missing keys, unsafe counters, invalid dates and new or ambiguous states cannot publish a partial view',async t=>{
  const {reply,snapshot,button,status,$}=frame(t)
  const invalid=[null,[],{},...Object.keys(sample).map(key=>{
    const copy={...sample}
    delete copy[key]
    return copy
  })]
  for(const [list,row] of [['blocks',block],['incidents',incident],['runs',run]]){
    for(const key of Object.keys(row)){
      const copy={...row}
      delete copy[key]
      invalid.push({...sample,[list]:[copy]})
    }
  }
  const patches=[
    {mode:'live'},{generatedAt:null},{generatedAt:'2026-02-29T10:00:00Z'},{editionAt:'2026-01-03T11:00:00'},
    {map:-1},{mcp:1.75},{sameEdition:0},{groups:'1000'},{automatic:1001},{externalCalls:-1},
    {costMicros:Number.MAX_SAFE_INTEGER+1},{blocks:null},{incidents:{}},{runs:[null]},
    {blocks:[block,block]},{incidents:[incident,incident]},
    ...[{id:''},{name:null},{owner:[]},{state:'ready'},{state:'toString'},{checks:1.1},{summary:false}]
      .map(fields=>({blocks:[{...block,...fields}]})),
    ...[{block:0},{observations:-1},{title:null},{ats:1},{owner:''},{state:'closed'},{next:[]}]
      .map(fields=>({incidents:[{...incident,...fields}]})),
    ...[{day:'2026-01-32'},{seconds:-1},{listed:'10'},{exit:false},{confirmed:1}]
      .map(fields=>({runs:[{...run,...fields}]}))
  ]
  for(const value of [...invalid,...patches.map(fields=>({...sample,...fields}))]){
    button.click()
    await reply(value)
    assert.equal(status.dataset.state,'error')
    assert.equal(snapshot.hidden,true)
    assert.equal($('#observation').hidden,true)
    assert.equal(button.getAttribute('aria-disabled'),'false')
  }
})

async function pageLayout(doc){
  const {loadHTMLEngine}=await import('@open-pencil/html-engine')
  const engine=await loadHTMLEngine()
  engine.addFont(engine.decodeFont(readFileSync(new URL('../public/fonts/Inter-latin.woff2',import.meta.url))),'Inter')
  const css=source('css')
  return (width,zoom=100)=>{
    // Measure the rendered body in memory, without loading assets or starting a server.
    const body=doc.body.cloneNode(true)
    body.querySelectorAll('noscript,template').forEach(n=>n.remove())
    const markup='<!doctype html><html lang="es"><head><style>'+css+':root{font-size:'+zoom+'%}</style></head>'+
      body.outerHTML+'</html>'
    const {nodes}=engine.layoutSync(markup,{viewport:{width,height:568}})
    const visible=nodes.filter(n=>n.box&&n.box[2]&&n.box[3])
    const byId=id=>visible.find(n=>n.attrs?.id===id)
    const byTag=tag=>visible.filter(n=>n.tag===tag)
    return {nodes,visible,byId,byTag}
  }
}

test('the incident link stays in the first phone view and run cells keep their labels at layout boundaries',async t=>{
  const {doc,reply,button}=frame(t)
  const layout=await pageLayout(doc)
  const targets=()=>[320,641,801].map(width=>layout(width).byId('refresh').box)
  const initial=targets()
  await reply(sample)
  assert.deepEqual(targets(),initial)
  for(const width of [320,375,640,641,720,721,736,737,800,801,1024,1025,1280]){
    const {nodes,byId,byTag}=layout(width)
    const link=byTag('a')[0]
    for(const action of [link,byId('refresh')]){
      const [x,,w,h]=action.box
      assert.ok(x>=0&&x+w<=width&&w>=44&&h>=44)
    }
    if(width===320){
      for(const node of [byId('mode'),byId('automatic'),link,byId('same-edition')]){
        const [,top,,height]=node.box
        assert.ok(top+height<=568,node.attrs?.id)
      }
    }
    for(const area of ['blocks','incidents','history']){
      const [x,,w]=byId(area).box
      assert.ok(x>=0&&x+w<=width)
    }
    const cells=byTag('td')
    assert.equal(cells.length,4)
    for(const {box:[x,,w],lines} of cells){
      assert.ok(x>=0&&x+w<=width)
      assert.equal(lines.length,1)
      assert.ok(lines[0].width<=w+1)
    }
    const labels=byTag('span').filter(n=>nodes[n.parent]?.tag==='td')
    assert.equal(labels.length,width<=736?4:0)
  }
  button.click()
  assert.deepEqual(targets(),initial)
  await reply(null)
  assert.deepEqual(targets(),initial)
})

test('availability fits a phone screen and reflows the local check and details at enlarged text sizes',async t=>{
  const {doc,$,button,reply}=frame(t)
  const layout=await pageLayout(doc)
  const max=Number.MAX_SAFE_INTEGER
  await reply(linkedReport)
  for(const open of [false,true]){
    if(open){
      $('#availability summary').click()
      button.click()
      await reply({...sample,closing:{...inventoryClosing,mcp:max-1,web:max},availability:{...availability,
        active:max-1,total:max,hidden:1,watching:max-1,added:1,verified:max,writerMs:max}})
    }
    for(const width of [320,464,465,900,1366])for(const zoom of [100,200]){
      const {byId,visible,nodes}=layout(width,zoom)
      const section=byId('availability'),[x,y,w,h]=section.box
      const bottom=node=>node.box[1]+node.box[3]
      assert.ok(x>=0&&x+w<=width&&y>=bottom(byId('consumption'))&&y+h<=byId('coverage').box[1])
      if(!open&&zoom===100)assert.ok(h<=568)
      const studio=byId('availability-studio'),counts=byId('availability-counts')
      assert.ok(studio.box[0]>=counts.box[0]+counts.box[2]||studio.box[1]>=bottom(byId('availability-watch')))
      const figures=[],headings=[]
      let summary
      for(const node of visible){
        let parent=node
        while(parent&&parent.tag!=='section')parent=nodes[parent.parent]
        if(parent!==section)continue
        if(node.tag==='dd')figures.push(node)
        if(node.tag==='h3')headings.push(node)
        if(node.tag==='summary')summary=node
        const [left,top,span]=node.box
        assert.ok(left>=x&&left+span<=x+w&&top>=y&&bottom(node)<=y+h)
        for(const line of node.lines??[])assert.ok(line.x>=x-1&&line.x+line.width<=x+w+1)
      }
      assert.equal(figures.length,5)
      assert.ok(figures.every(n=>n.lines.length&&bottom(n)<=summary.box[1]))
      if(zoom===100||!open)assert.ok(figures.every(n=>n.lines.length===1))
      assert.ok(summary.box[3]>=44&&summary.box[1]>=bottom(studio))
      assert.equal(headings.length,open?3:1)
      assert.ok(headings.slice(1).every(n=>n.box[1]>=bottom(summary)))
    }
  }
})

test('migration keeps the comparison visible and the disclosure reachable on narrow and enlarged views',async t=>{
  const {doc,$,button,reply}=frame(t)
  const layout=await pageLayout(doc)
  const base={...sample,trial:verified,turn,inboxPlan,closing,migration}
  await reply(base)
  const max=Number.MAX_SAFE_INTEGER
  for(const open of [false,true]){
    if(open){
      $('#migration summary').click()
      button.click()
      await reply({...base,closing:{...closing,mcp:max},migration:{...migration,active:max,compared:max,
        referenceMs:1,mapsMs:max,firstBoards:max,kept:max,blockedJobs:max}})
    }
    for(const width of [320,519,520,1366])for(const zoom of [100,200]){
      const {byId,visible,nodes}=layout(width,zoom)
      const section=byId('migration'),[x,y,w,h]=section.box
      const bottom=node=>node.box[1]+node.box[3]
      assert.ok(x>=0&&x+w<=width&&y>=bottom(byId('coverage'))&&y+h<=byId('trial').box[1])
      if(!open&&zoom===100)assert.ok(h<=568)
      const bars=[]
      let summary
      for(const node of visible){
        let parent=node
        while(parent&&parent.tag!=='section')parent=nodes[parent.parent]
        if(parent!==section)continue
        if(node.tag==='svg')bars.push(node)
        if(node.tag==='summary')summary=node
        const [left,top,span]=node.box
        assert.ok(left>=x&&left+span<=x+w&&top>=y&&bottom(node)<=y+h)
        for(const line of node.lines??[])assert.ok(line.x>=x-1&&line.x+line.width<=x+w+1)
      }
      assert.equal(bars.length,2)
      assert.ok(Math.abs(bars[0].box[2]-bars[1].box[2])<=1)
      assert.ok(summary.box[3]>=44)
      for(const id of ['migration-reference','migration-maps','migration-compared']){
        assert.ok(byId(id).lines.length&&bottom(byId(id))<=summary.box[1])
      }
      for(const id of ['migration-boards','migration-blocked']){
        if(open)assert.ok(byId(id).lines.length&&byId(id).box[1]>=bottom(summary))
        else assert.equal(byId(id),undefined)
      }
    }
  }
})

test('trial progress stays visible while routine steps fold away at 320 and 1366 pixels',async t=>{
  const {doc,$,button,reply}=frame(t)
  const layout=await pageLayout(doc)
  const widths=[320,1366]
  const overview=({byId,byTag})=>[byTag('a')[0].box,...['refresh','automatic','production','consumption'].map(id=>byId(id).box)]
  await reply({...sample,freshness})
  const previous=widths.map(width=>{
    const page=layout(width)
    assert.equal(page.byId('trial'),undefined)
    return overview(page)
  })
  button.click()
  await reply({...sample,freshness,trial:trial('held',['reused','checked','held','held','waiting'])})
  for(const open of [false,true]){
    if(open)$('#trial summary').click()
    for(const [i,width] of widths.entries())for(const zoom of [100,200]){
      const page=layout(width,zoom)
      const {byId,byTag,nodes}=page
      const [x,y,w,h]=byId('trial').box
      const bottom=node=>node.box[1]+node.box[3]
      assert.ok(x>=0&&x+w<=width&&y>=bottom(byId('consumption')))
      assert.ok(y+h<=byId('blocks').box[1])
      assert.ok(byTag('summary')[0].box[3]>=44)
      const summary=['trial-progress','trial-held','trial-work'].map(byId)
      assert.ok(summary.every(node=>node.lines.length))
      // An inline time can share the parent line without a box of its own.
      const runs=page.visible.flatMap(node=>node.lines??[]).flatMap(line=>line.runs)
      for(const id of ['generated-at','edition-at','trial-at']){
        const time=nodes.find(node=>node.attrs?.id===id)
        const fragments=runs.filter(run=>run.node===time.id)
        assert.ok(fragments.length&&fragments.every(run=>run.width>0&&run.x>=0&&run.x+run.width<=width+1),id)
      }
      const steps=byTag('li').filter(n=>nodes[n.parent]?.attrs?.id==='trial-steps')
      assert.equal(steps.length,open?5:0)
      const figures=byTag('dd').filter(n=>n.attrs?.['data-trial']||n.attrs?.id==='trial-duration')
      assert.equal(figures.length,6)
      for(const node of [...steps,...figures,...summary]){
        const [left,top,span]=node.box
        assert.ok(left>=x&&left+span<=x+w&&top>=y&&bottom(node)<=y+h)
      }
      for(const {box,lines} of figures){
        assert.equal(lines.length,1,width+' at '+zoom)
        assert.ok(lines[0].width<=box[2]+1)
      }
      if(zoom===100){
        assert.deepEqual(overview(page),previous[i])
        if(width===320)assert.ok(bottom(byTag('a')[0])<=568)
        if(width===1366&&!open)assert.ok(bottom(byId('incidents-title'))<=768)
      }
    }
  }
})

test('reviewed page counts reflow above the closed disclosure without moving the incident link',async t=>{
  const {doc,reply,button}=frame(t)
  const layout=await pageLayout(doc)
  const report={...sample,trial:verified}
  await reply(report)
  const widths=[320,375,1366]
  const before=widths.map(width=>{
    const {byId,byTag}=layout(width)
    assert.equal(byId('trial-contributions'),undefined)
    return byTag('a')[0].box
  })
  button.click()
  await reply({...report,contributions})
  const bottom=node=>node.box[1]+node.box[3]
  for(const [i,width] of widths.entries())for(const zoom of [100,200]){
    const {byId,byTag,nodes,visible}=layout(width,zoom)
    const [x,y,w,h]=byId('trial-contributions').box
    const summary=byTag('summary')[0]
    assert.ok(x>=0&&x+w<=width&&y>=bottom(byId('trial-note')))
    assert.ok(y+h<=summary.box[1]&&summary.box[3]>=44)
    assert.ok(bottom(summary)<=bottom(byId('trial')))
    const parts=visible.filter(n=>nodes[n.parent]?.attrs?.id==='trial-contributions')
    assert.equal(parts.length,4)
    for(const part of parts){
      assert.ok(part.box[1]>=y&&bottom(part)<=y+h)
      assert.ok(part.lines.length&&part.lines.every(l=>l.x>=x-1&&l.x+l.width<=x+w+1))
    }
    const lines=parts.flatMap(n=>n.lines.map(l=>l.runs.map(r=>r.text).join('').replaceAll('\u00a0',' ')))
    for(const amount of [95,27,68])assert.ok(lines.some(text=>text.includes(amount+' ofertas')))
    if(zoom===100){
      assert.deepEqual(byTag('a')[0].box,before[i])
      if(width===1366)assert.equal(new Set(parts.map(n=>n.box[1])).size,2)
    }
  }
})

test('the first reading fits between the trial and incidents without moving their shortcut',async t=>{
  const {doc,reply,button}=frame(t)
  const layout=await pageLayout(doc)
  const first=page=>page.byTag('li').find(n=>page.nodes[n.parent]?.attrs.id==='incident-list').box[1]
  for(const size of [1,8]){
    const blocks=Array.from({length:size},(_,i)=>({...block,id:i?'phase-'+i:block.id}))
    const report={...sample,blocks,trial:verified,contributions,freshness}
    button.click()
    await reply(report)
    const before=[320,1366].flatMap(width=>[100,200].map(zoom=>({width,zoom,page:layout(width,zoom)})))
    button.click()
    await reply({...report,turn:{...turn,phase:'held',selected:0,due:0}})
    for(const {width,zoom,page} of before){
      const current=layout(width,zoom),{byId,byTag}=current
      const [x,y,w,h]=byId('turn').box
      assert.ok(y>=byTag('summary')[0].box[1]+44&&y+h<=byId('blocks').box[1])
      assert.ok(x>=0&&x+w<=width)
      for(const id of ['turn-title','turn-state','turn-summary','turn-planned-at','turn-checked-at']){
        const {box:[left,top,span,height],lines}=byId(id)
        assert.ok(left>=x&&left+span<=x+w&&top>=y&&top+height<=y+h,id)
        assert.ok(lines.length&&lines.every(line=>line.x>=x-1&&line.x+line.width<=x+w+1),id)
        if(zoom===100)assert.ok(lines.length<=(id==='turn-summary'&&width===320?2:1),id)
      }
      assert.deepEqual(byTag('a')[0].box,page.byTag('a')[0].box)
      const gap=byId('blocks').box[1]-y-h
      assert.ok(Math.abs(first(current)-first(page)-h-gap)<=1)
    }
  }
})

test('the inbox keeps both dates and review counts readable below the real reading on phones',async t=>{
  const {doc,reply,button}=frame(t)
  const layout=await pageLayout(doc)
  await reply({...sample,turn})
  const before=layout(320)
  button.click()
  await reply({...sample,turn,inboxPlan:reviewPlan})
  for(const width of [320,375,1366])for(const zoom of [100,200]){
    const {byId,byTag}=layout(width,zoom)
    const [x,y,w,h]=byId('inbox').box
    const bottom=node=>node.box[1]+node.box[3]
    assert.ok(x>=0&&x+w<=width&&y>=bottom(byId('turn'))&&y+h<=byId('blocks').box[1])
    for(const key of ['title','pending','day','checked-at','summary','routes','review','stopped','unresolved']){
      const {box:[left,top,span,height],lines}=byId('inbox-'+key)
      assert.ok(left>=x&&left+span<=x+w&&top>=y&&top+height<=y+h,key)
      assert.ok(lines.length&&lines.every(line=>line.x>=x-1&&line.x+line.width<=x+w+1),key)
    }
    if(width===320&&zoom===100){
      assert.deepEqual(byTag('a')[0].box,before.byTag('a')[0].box)
      assert.deepEqual(byId('turn').box,before.byId('turn').box)
      assert.equal(byId('inbox-pending').lines.length,1)
    }
  }
})

test('public editions and forecast groups reflow at phone widths and enlarged text sizes',async t=>{
  t.mock.timers.enable({apis:['Date'],now:Date.parse(closing.observedAt)})
  const {doc,reply,button}=frame(t)
  const layout=await pageLayout(doc)
  const report={...sample,trial:verified,turn,freshness}
  await reply(report)
  const link=layout(320).byTag('a')[0].box
  button.click()
  await reply({...report,closing:{...closing,web:3070123,mcp:3123894}})
  for(const width of [320,375,721,1024,1025,1366])for(const zoom of [100,200]){
    const {byId,byTag,nodes,visible}=layout(width,zoom)
    const bottom=node=>node.box[1]+node.box[3]
    assert.ok(bottom(byId('production'))<=byId('coverage').box[1])
    assert.ok(bottom(byId('coverage'))<=byId('trial').box[1])
    assert.ok(bottom(byId('trial'))<=byId('turn').box[1])
    assert.equal(byId('reading-risk'),undefined)
    const groups=[]
    for(const node of visible){
      let section=node
      while(section&&section.tag!=='section')section=nodes[section.parent]
      if(!['production','coverage'].includes(section?.attrs.id))continue
      if(section.attrs.id==='coverage'&&node.tag==='dd')groups.push(node)
      const [x,y,w]=section.box,[left,top,span]=node.box
      assert.ok(x>=0&&x+w<=width&&left>=x&&left+span<=x+w&&top>=y&&bottom(node)<=bottom(section))
      for(const line of node.lines??[])assert.ok(line.x>=x-1&&line.x+line.width<=x+w+1)
    }
    assert.equal(groups.length,4)
    if(width===320&&zoom===100){
      assert.deepEqual(byTag('a')[0].box,link)
      assert.ok(bottom(byId('same-edition'))<=568)
      assert.ok(groups.every(n=>n.lines.length<=2))
    }
  }
})

test('reading groups reflow below the same overview and incidents without clipping their figures',async t=>{
  const {doc,reply,button}=frame(t)
  const layout=await pageLayout(doc)
  const widths=[320,375,608,609,720,721,1025,1183,1184,1280]
  const priority=({byId,byTag})=>[byTag('a')[0].box,...['refresh','automatic','blocks','incidents'].map(id=>byId(id).box)]
  await reply(sample)
  const initial=widths.map(width=>{
    const page=layout(width)
    assert.equal(page.byId('freshness'),undefined)
    return priority(page)
  })
  button.click()
  await reply({...sample,freshness})
  for(const [i,width] of widths.entries())for(const zoom of [100,200]){
    const page=layout(width,zoom)
    const {byId,byTag}=page
    if(zoom===100)assert.deepEqual(priority(page),initial[i])
    const [x,y,w,h]=byId('freshness').box
    assert.ok(x>=0&&x+w<=width)
    for(const id of ['blocks','incidents']){
      const [,top,,height]=byId(id).box
      assert.ok(top+height<=y)
    }
    assert.ok(y+h<=byId('history').box[1])
    const groups=['reading-age','reading-sources','reading-plan','reading-risk'].map(id=>byId(id).box)
    for(const [j,[left,top,span,height]] of groups.entries()){
      assert.ok(left>=x&&left+span<=x+w&&top>=y&&top+height<=y+h)
      for(const [a,b,c,d] of groups.slice(0,j))assert.ok(a+c<=left||b+d<=top)
    }
    const values=byTag('dd').filter(n=>n.attrs?.['data-freshness'])
    assert.equal(values.length,11)
    for(const {box:[left,top,span,height],lines} of values){
      assert.ok(left>=x&&left+span<=x+w&&top>=y&&top+height<=y+h)
      assert.equal(lines.length,1)
      assert.ok(lines[0].width<=span+1)
    }
  }
})

test('long unbroken names, actions and large figures stay within the page at enlarged text sizes',async t=>{
  const {doc,reply}=frame(t)
  const long='X'.repeat(300)
  await reply({...sample,groups:12345678,automatic:11987654,externalCalls:123456,costMicros:1234567890,
    map:34567890,mcp:12345678,blocks:[{...block,name:long,owner:long,summary:long,checks:123456}],
    incidents:[{...incident,title:long,ats:long,owner:long,next:long,observations:123456,state:'confirmed'}],
    runs:[{...run,seconds:98765,listed:12345678,confirmed:false}]})
  const layout=await pageLayout(doc)
  for(const width of [320,375,721,737,1025,1280])for(const zoom of [100,150,200]){
    const {nodes,visible,byId}=layout(width,zoom)
    for(const node of visible){
      const parent=nodes[node.parent]
      // On phones the native column headings occupy a clipped one-pixel box.
      if(width<=736&&[node,parent,nodes[parent?.parent]].some(n=>n?.tag==='thead'))continue
      const [x,,w]=node.box
      assert.ok(x>=0&&x+w<=width,node.attrs?.id??node.tag)
      for(const line of node.lines??[])assert.ok(line.x>=0&&line.x+line.width<=width+1)
    }
    for(const id of ['automatic','map','mcp','external-calls','cost'])assert.equal(byId(id).lines.length,1,id)
  }
})

test('a short incident queue leaves room for history beside a longer phase list on wide screens',async t=>{
  const {doc,reply,button}=frame(t)
  const blocks=Array.from({length:5},(_,i)=>({...block,id:i?'phase-'+i:block.id,name:'Fase '+i}))
  const runs=Array.from({length:5},(_,i)=>({...run,day:'2025-09-'+(30-i),confirmed:i!==1}))
  await reply({...sample,blocks,runs})
  const layout=await pageLayout(doc)
  function check(width,beside){
    const {byId,byTag}=layout(width)
    const [left,top,,height]=byId('blocks').box
    const [x,y,w,h]=byId('incidents').box
    const [start,row,span]=byId('history').box
    assert.ok(row>=y+h)
    if(beside){
      assert.equal(start,x)
      assert.equal(span,w)
      assert.ok(row<top+height)
    }else{
      assert.equal(start,left)
      assert.ok(row>=top+height)
    }
    for(const cell of byTag('td')){
      assert.ok(cell.box[0]>=start&&cell.box[0]+cell.box[2]<=start+span)
      assert.equal(cell.lines.length,1)
    }
  }
  check(320,false)
  check(1183,false)
  check(1184,true)
  check(1280,true)
  button.click()
  await reply({...sample,blocks,runs,freshness})
  check(1184,true)
  const {byId}=layout(1184)
  for(const id of ['blocks','history']){
    const [,top,,height]=byId(id).box
    assert.ok(top+height<=byId('freshness').box[1])
  }
  button.click()
  await reply({...sample,blocks,runs,incidents:[incident,{...incident,id:'second'},{...incident,id:'third'}]})
  check(1280,false)
})
