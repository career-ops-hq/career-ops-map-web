import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {JSDOM} from 'jsdom'
import {renderRelease} from '../intake/dashboard/release.mjs'

// Two sources can nominate the same portal. The archive and the trial
// have different deltas, and each reader sees the same four new postings.
const board={name:'Orquídea',ats:'Ashby',channels:['web','community'],jobs:4,map:4,mcp:4,
  elapsedMs:2150,href:'/map/company/orquidea'}
const other={name:'Bruma',ats:'Lever',channels:['control'],jobs:2,map:2,mcp:2,
  elapsedMs:800,href:'/map/company/bruma'}
const sample={
  state:'checking',builtAt:'2026-06-10T00:15:00+02:00',
  before:10000,added:31,removed:65,base:9966,listed:9972,checked:4,
  selected:3,read:2,waiting:1,requests:12,providers:2,peak:2,
  boards:[board,{...other,mcp:0}],
  waves:[
    {state:'done',providers:['Ashby'],jobs:4,elapsedMs:60250},
    {state:'reading',providers:['Lever'],jobs:2,elapsedMs:850},
    {state:'held',providers:['Ashby'],jobs:0,elapsedMs:400},
    {state:'waiting',providers:['Lever'],jobs:0,elapsedMs:0}
  ],
  webUrl:'/map#explore?q=Sample%20role',statusUrl:'/status'
}
const ready={state:'ready',checked:6,boards:[board,other],waiting:0}
const baseAt='2026-06-09T21:45:00.000Z'
const earlier={...board,readAt:'2026-06-08T23:59:58.000Z'}
const later={...other,readAt:'2026-06-09T22:15:04.000Z'}
const coverageReview={previousAt:'2026-06-08T00:39:50Z',absent:105,previouslyListed:21429}

function frame(t,changes={}){
  const {window}=new JSDOM('<main></main><button>Otro panel</button>')
  t.after(()=>window.close())
  const {document}=window,root=document.querySelector('main')
  const $=selector=>root.querySelector(selector)
  const all=selector=>Array.from(root.querySelectorAll(selector))
  const show=props=>renderRelease(root,structuredClone({...sample,...props}))
  show(changes)
  return {root,document,window,$,all,show}
}

test('the UTC cut, archive changes, trial additions and verified subset stay distinct',t=>{
  const {$,all,root}=frame(t)
  assert.equal($('.release').lang,'es')
  assert.equal($('time').dateTime,'2026-06-09T22:15:00.000Z')
  assert.match($('time').textContent,/9 jun.*2026.*22:15:00 UTC/)
  assert.equal($('[role=status]').textContent,'Comprobando ofertas')
  assert.deepEqual(all('.release-ledger dd').map(e=>e.textContent),['10.000','+31','−65','9.966','+6'])
  assert.deepEqual(all('.release-total strong').map(e=>e.textContent),['9.972','4'])
  assert.match($('.release-change').textContent,/−28 /)
  assert.deepEqual(all('.release-counts dd').map(e=>e.textContent),['3','2','1','12','2','2'])
  assert.equal($('progress').max,6)
  assert.equal($('progress').value,4)
  assert.match($('progress').getAttribute('aria-label'),/Map y MCP/)
  assert.match(root.textContent,/Map de prueba/)
  assert.match(root.textContent,/MCP de prueba/)
  assert.doesNotMatch(root.textContent,/producción|publicad[ao]|oficial/i)
  assert.deepEqual(all('li .release-state').map(e=>e.textContent),['Leída','En lectura','Detenida','En espera'])
  assert.match($('ol').textContent,/1 min 0 s/)
  assert.match($('ol').textContent,/850 ms/)
})

test('one polite coverage notice precedes the counters without changing trial results or navigation',t=>{
  const data={...ready,baseAt,boards:[earlier,later]}
  const {$,all,show,window}=frame(t,data)
  const grid=$('.release-grid').outerHTML,heading=$('.release-heading').outerHTML
  const links=all('a')
  assert.equal($('.release-coverage'),null)
  show({...data,coverageReview})
  const notice=$('.release-coverage')
  assert.equal(all('.release-coverage').length,1)
  assert.ok(notice.closest('[aria-live=polite][aria-atomic=true]'))
  assert.ok($('.release-heading').compareDocumentPosition(notice)&window.Node.DOCUMENT_POSITION_FOLLOWING)
  assert.ok(notice.compareDocumentPosition($('.release-grid'))&window.Node.DOCUMENT_POSITION_FOLLOWING)
  assert.match(notice.querySelector('h3').textContent,/Revisa la cobertura antes de publicar/)
  assert.match(notice.textContent,/8 jun.*2026.*9 jun.*2026.*UTC/)
  assert.deepEqual(all('.release-coverage time').map(el=>el.dateTime),['2026-06-08T00:39:50.000Z',baseAt])
  assert.match(notice.textContent,/catálogo oficial faltan 105 portales.*tenían 21\.429 ofertas activas/)
  assert.match(notice.textContent,/no confirma cierres/)
  assert.doesNotMatch(notice.textContent,/[:;]|altas|bajas|aprobada/i)
  assert.equal(notice.querySelector('a,button,[tabindex]'),null)
  assert.equal($('.release-grid').outerHTML,grid)
  assert.equal($('.release-heading').outerHTML,heading)
  assert.deepEqual(all('a'),links)
})

test('coverage compares UTC catalog days and inflects portals and previously active jobs independently',t=>{
  const {$,show}=frame(t)
  const update=(absent,previouslyListed)=>{
    show({baseAt:'2027-01-01T00:30:00Z',
      coverageReview:{previousAt:'2027-01-01T01:45:00+02:00',absent,previouslyListed}})
    return $('.release-coverage')?.textContent
  }
  assert.match(update(1,1),/31 dic.*2026.*1 ene.*2027.*UTC.*falta 1 portal.*tenía 1 oferta activa\./)
  assert.match(update(1,0),/falta 1 portal.*tenía 0 ofertas activas/)
  assert.match(update(1,-0),/tenía 0 ofertas activas/)
  assert.match(update(2,1),/faltan 2 portales.*tenían 1 oferta activa\./)
  assert.equal($('[role=status]').textContent,'Comprobando ofertas')
})

test('a damaged but present review keeps a generic warning and clears the entire previous comparison',t=>{
  const data={...ready,baseAt,coverageReview}
  const {$,show}=frame(t,data)
  const literal='<a href="/map">Untrusted</a>'
  const bad=[undefined,null,false,0,[],literal,{},...[
    {previousAt:literal},{previousAt:'2026-02-29T00:00:00Z'},{previousAt:'2026-06-08T24:00:00Z'},
    {previousAt:'2026-06-08T00:00:00'},{previousAt:baseAt},{previousAt:'2026-06-10T00:00:00Z'},
    {absent:0},{absent:-1},{absent:1.5},{absent:'105'},{absent:Number.MAX_SAFE_INTEGER+1},
    {previouslyListed:null},{previouslyListed:-1},{previouslyListed:NaN},{previouslyListed:'21429'}
  ].map(patch=>({...coverageReview,...patch}))]
  for(const props of [...bad.map(coverageReview=>({coverageReview})),{baseAt:null},
    {baseAt:'2026-04-31T12:00:00Z'},{baseAt:'2026-06-08T23:30:00Z'}]){
    show(data)
    assert.match($('.release-coverage')?.textContent,/21\.429/)
    show({...data,...props})
    const notice=$('.release-coverage')
    assert.match(notice.textContent,/Revisa la cobertura antes de publicar/)
    assert.doesNotMatch(notice.textContent,/\d|[:;]|Untrusted|Invalid Date|undefined|NaN/)
    assert.equal(notice.querySelector('time,a'),null)
    assert.equal($('[role=status]').textContent,'Lista para revisión')
    assert.equal($('progress').value,6)
  }
})

test('coverage updates are quiet on identical polls and leave the focused company link mounted',t=>{
  const data={...ready,baseAt}
  const {$,all,show,root,document,window}=frame(t,data)
  const original=root.innerHTML,link=$('tbody a')
  link.focus()
  const events=[]
  link.addEventListener('blur',()=>events.push('blur'))
  show({...data,coverageReview})
  const observer=new window.MutationObserver(()=>{})
  observer.observe(root,{childList:true,attributes:true,characterData:true,subtree:true})
  show({...data,coverageReview})
  assert.deepEqual(observer.takeRecords(),[])
  observer.disconnect()
  const notice=$('.release-coverage')
  show({...data,baseAt:'2026-06-07T04:30:00Z',
    coverageReview:{previousAt:'2026-06-06T00:00:00Z',absent:2,previouslyListed:7}})
  assert.equal($('.release-coverage'),notice)
  assert.deepEqual(all('.release-coverage time').map(el=>el.dateTime),
    ['2026-06-06T00:00:00.000Z','2026-06-07T04:30:00.000Z'])
  assert.match(notice.textContent,/2 portales.*7 ofertas activas/)
  assert.doesNotMatch(notice.textContent,/105|21\.429/)
  show({...data,coverageReview:null})
  assert.ok($('.release-coverage'))
  show(data)
  assert.equal(root.innerHTML,original)
  assert.equal(document.activeElement,link)
  assert.equal($('tbody a'),link)
  assert.deepEqual(events,[])
})

test('a changing warning keeps a visible company in place without following an offscreen focus',t=>{
  const data={...ready,baseAt}
  const {$,show,window}=frame(t,data)
  const link=$('tbody tr:last-child a')
  link.focus()
  // Model a narrow viewport where the second link would fall below the fold.
  let scroll=900
  const moves=[]
  Object.defineProperty(window,'scrollY',{get:()=>scroll})
  window.scrollBy=({top,behavior})=>{
    assert.equal(behavior,'instant')
    moves.push(top)
    scroll+=top
  }
  link.getBoundingClientRect=()=>{
    const height=$('.release-coverage time')?210.375:$('.release-coverage')?140.125:0
    const top=window.innerHeight-110+900-scroll+height
    return {top,bottom:top+44}
  }
  show({...data,coverageReview})
  assert.equal(Math.round(link.getBoundingClientRect().top),window.innerHeight-110)
  show({...data,coverageReview})
  show({...data,coverageReview:null})
  show(data)
  scroll=0
  show({...data,coverageReview})
  assert.deepEqual(moves,[210,-70,-140])
})

test('portal readings use the parent catalog cut in UTC, even when a read ends after the report starts',t=>{
  const {$,all,show}=frame(t,{...ready,baseAt,boards:[earlier,later]})
  assert.equal($('.release-intro time').dateTime,'2026-06-09T22:15:00.000Z')
  assert.equal($('caption time')?.dateTime,baseAt)
  assert.match($('caption time').textContent,/9 jun.*2026.*21:45:00 UTC/)
  assert.match($('caption').textContent,/Conservada.*no se releyó.*Nueva lectura.*tras el corte del catálogo/)
  assert.deepEqual(all('tbody th time').map(el=>el.dateTime),[earlier.readAt,later.readAt])
  const [first,second]=all('tbody tr')
  assert.match(first.textContent,/Conservada.*8 jun.*2026.*23:59:58 UTC/)
  assert.match(second.textContent,/Nueva lectura.*9 jun.*2026.*22:15:04 UTC/)
  assert.equal(first.cells.length,3)
  assert.match(first.cells[2].textContent,/2,1 s/)
  assert.equal($('[role=status]').textContent,'Lista para revisión')
  show({...ready,baseAt,boards:[{...board,readAt:'2026-06-09T23:45:00+02:00'},
    {...other,readAt:'2026-06-09T21:45:00.001Z'}]})
  assert.equal(first.querySelector('time').dateTime,baseAt)
  assert.match(first.textContent,/Conservada/)
  assert.match(second.textContent,/Nueva lectura/)
  assert.match(second.querySelector('time').textContent,/21:45:00,001 UTC/)
})

test('fractions within a millisecond remain ordered while equivalent UTC readings agree',t=>{
  const cut='2026-06-09T21:45:00.123400Z'
  const equal={...board,readAt:'2026-06-09T23:45:00.1234+02:00'}
  const newer={...board,readAt:'2026-06-09T21:45:00.123401Z'}
  const {$,show}=frame(t,{baseAt:cut,boards:[newer]})
  assert.match($('tbody').textContent,/Nueva lectura.*21:45:00,123401 UTC/)
  show({baseAt:cut,boards:[equal,{...board,readAt:cut}]})
  assert.match($('tbody').textContent,/Conservada/)
  show({baseAt:cut,boards:[equal,newer]})
  assert.equal($('table time'),null)
})

test('without two valid instants on a verified row the legacy table stays intact',t=>{
  const {$,show,root}=frame(t)
  const legacy=$('table').outerHTML
  for(const bad of [undefined,null,0,{},'','2026-06-09','2026-06-09T21:00:00',
    '2026-02-29T12:00:00Z','2026-04-31T12:00:00Z','2026-06-09T24:00:00Z','invalid']){
    show({baseAt:bad,boards:[earlier]})
    assert.equal($('table').outerHTML,legacy)
    show({baseAt,boards:[{...board,readAt:bad,startedAt:earlier.readAt},{...later,map:0}]})
    assert.equal($('table').outerHTML,legacy)
  }
  show({...ready,baseAt,boards:[earlier,other]})
  assert.match($('tbody tr:first-child').textContent,/Conservada/)
  assert.equal($('tbody tr:last-child time'),null)
  show({baseAt,boards:[earlier],checked:0})
  assert.equal($('table').hidden,true)
  assert.doesNotMatch(root.textContent,/Conservada|Nueva lectura|Invalid Date/)
})

test('overlapping nominations must agree on the instant without changing the verified count',t=>{
  const {$,show}=frame(t,{baseAt,boards:[earlier,{...earlier,readAt:'2026-06-08T23:59:58Z'}]})
  assert.equal($('tbody time')?.dateTime,earlier.readAt)
  const conflict={...board,readAt:later.readAt}
  for(const boards of [[earlier,conflict],[conflict,earlier,conflict],[earlier,board],[board,earlier]]){
    show({baseAt,boards})
    assert.equal($('table time'),null)
    assert.equal($('tbody a').getAttribute('href'),board.href)
    assert.equal($('progress').value,4)
  }
})

test('a focused portal keeps its link as evidence changes and never lends a stamp to its replacement',t=>{
  const data={...ready,baseAt,boards:[earlier,later]}
  const {$,show,root,document,window}=frame(t,data)
  const link=$('tbody a'),row=link.closest('tr')
  link.focus()
  const observer=new window.MutationObserver(()=>{})
  observer.observe(root,{childList:true,attributes:true,characterData:true,subtree:true})
  show(data)
  assert.deepEqual(observer.takeRecords(),[])
  observer.disconnect()
  show({...data,baseAt:'2026-06-01T00:00:00Z',boards:[later,earlier]})
  assert.match(row.textContent,/Nueva lectura/)
  assert.equal($('tbody tr:last-child a'),link)
  show({...data,boards:[board,later]})
  assert.equal(row.querySelector('time'),null)
  assert.doesNotMatch(row.textContent,/Conservada|Nueva lectura/)
  assert.equal(document.activeElement,link)
  show(data)
  assert.match(row.textContent,/Conservada/)
  show({...data,baseAt:null})
  assert.equal($('table time'),null)
  assert.equal(document.activeElement,link)
  show(data)
  show({baseAt,boards:[{...board,href:'/map/company/nube'}]})
  assert.equal(document.activeElement,link)
  assert.equal(link.getAttribute('href'),'/map/company/nube')
  assert.equal($('table time'),null)
  show(data)
  show({baseAt,boards:[{...board,ats:'Otro',href:'/map/company/otra'}]})
  assert.equal($('tbody a').getAttribute('href'),'/map/company/otra')
  assert.doesNotMatch($('table').textContent,/Conservada|Nueva lectura/)
  assert.equal(document.activeElement,$('table').closest('section').querySelector('h3'))
})

test('overlapping nominations retain their channels once without adding jobs or reader counts',t=>{
  const {root,all,$,show}=frame(t,{boards:[board,{...board,channels:['web','discovery','scanner','control','unknown']}]})
  assert.equal(all('tbody tr').length,1)
  assert.equal($('tbody th').scope,'row')
  assert.equal($('tbody small').textContent,'Ashby · Buzón web y CLI · Contribución · Catálogo de la comunidad · Descubrimiento · Piloto anterior')
  assert.equal($('tbody td:first-of-type span:last-child').textContent,'4')
  assert.equal($('progress').value,4)
  assert.match($('tbody').textContent,/2,1 s/)
  assert.doesNotMatch(root.textContent,/unknown/)
  show({boards:[board,{...board,mcp:3}]})
  assert.equal($('tbody tr'),null)
  show({...ready,boards:[board,{...other,name:board.name}]})
  assert.equal(all('tbody tr').length,2)
})

test('only positive, fully matched portals appear, even if a reading was completed',t=>{
  const partial=[{map:0},{mcp:1},{map:3,mcp:3},{map:'2'},{mcp:null},
    {jobs:0,map:0,mcp:0},{jobs:1.5,map:1.5,mcp:1.5},{jobs:-1,map:-1,mcp:-1}]
  const bad=partial.map((patch,i)=>({...other,name:'Pending '+i,...patch}))
  const {$,all,root,show}=frame(t,{state:'held',boards:[null,...bad,board]})
  assert.equal($('[role=status]').textContent,'En pausa')
  assert.equal(all('tbody tr').length,1)
  assert.doesNotMatch(root.textContent,/Pending/)
  assert.equal($('tbody a').getAttribute('href'),board.href)
  show({state:'held',boards:bad,checked:0})
  assert.equal($('tbody tr'),null)
  assert.equal($('table').hidden,true)
  assert.match($('.release-empty:not([hidden])').textContent,/revisión/)
})

test('a partially checked portal contributes to the confirmed count but has no company link',t=>{
  const {$,show,all,root}=frame(t,{checked:5,boards:[board,{...other,mcp:1}]})
  assert.equal($('.release-verified').textContent,'5')
  assert.equal($('progress').value,5)
  assert.equal(all('tbody tr').length,1)
  assert.doesNotMatch(root.textContent,/Bruma/)
  show({...ready,boards:[board,{...other,mcp:1}]})
  assert.equal($('[role=status]').textContent,'Verificación incompleta')
  show(ready)
  assert.equal($('progress').value,6)
  assert.equal(all('tbody tr').length,2)
  assert.doesNotMatch(root.textContent,/Ninguna empresa|Sin tandas/)
})

test('the trial is independent of the archive and a review may overlap a complete read',t=>{
  const {$,all}=frame(t,{before:3,added:0,removed:1,base:2,listed:6,checked:4,
    selected:1,read:1,waiting:1,boards:[board],waves:[{providers:['Ashby'],state:'held',jobs:0,elapsedMs:0}]})
  assert.equal($('.release-total strong').textContent,'6')
  assert.match($('.release-change').textContent,/^\+3 /)
  assert.equal($('.release-batch dd').textContent,'+4')
  assert.equal($('progress').max,4)
  assert.deepEqual(all('.release-counts dd').slice(0,3).map(e=>e.textContent),['1','1','1'])
  assert.match($('li small').textContent,/0 ms/)
})

test('empty, unfinished and inconsistent snapshots do not imply a verified release',t=>{
  const {$,show,root}=frame(t,{state:'reading',checked:0,boards:[],waves:[],listed:sample.base,
    selected:0,waiting:0,read:0,providers:0,peak:0,requests:0})
  assert.equal($('[role=status]').textContent,'Leyendo portales')
  assert.match(root.textContent,/lote está vacío/)
  assert.match(root.textContent,/Sin tandas/)
  assert.equal($('progress').hidden,true)
  assert.equal($('table').hidden,true)
  show({state:'ready'})
  assert.notEqual($('[role=status]').dataset.state,'ready')
  for(const patch of [{listed:9900},{added:12},{checked:7},{checked:3},{read:4},
    {base:Infinity},{removed:'65'},{builtAt:'2026-02-31T12:00:00Z'},{state:'constructor'}]){
    show({...ready,...patch})
    assert.equal($('[role=status]').textContent,'Datos incompletos')
    assert.equal($('tbody tr'),null)
    assert.equal($('progress').hidden,true)
  }
  renderRelease(root,null)
  assert.equal($('time').hasAttribute('datetime'),false)
  assert.doesNotMatch(root.textContent,/NaN|undefined|Invalid Date|Orquídea/)
  show(ready)
  assert.equal($('[role=status]').textContent,'Lista para revisión')
  assert.equal($('progress').value,6)
})

test('only local map and status paths are links, including on a later refresh',t=>{
  const {$,all,show,root}=frame(t)
  assert.deepEqual(all('a').map(a=>a.getAttribute('href')),[sample.webUrl,sample.statusUrl,board.href])
  for(const a of all('a')){
    assert.equal(a.tabIndex,0)
    assert.equal(a.target,'_blank')
    assert.equal(a.rel,'noopener noreferrer')
    assert.match(a.getAttribute('aria-label'),/otra pestaña/)
  }
  for(const bad of ['//example.test','https://example.test/map','javascript:void(0)','/maps',
    '/map/../elsewhere','/status/%2e%2e/other','/map//other','/map\\other','/map/%5Cother',
    '/status/%252fother','/map/%2fother','/map/%0aother','/status\n','/map/%',null,{}]){
    show({webUrl:bad,statusUrl:bad,boards:[{...board,href:bad}]})
    assert.equal($('a'),null,String(bad))
    assert.match(root.textContent,/Map de prueba/)
    assert.match(root.textContent,/MCP de prueba/)
    assert.match($('tbody').textContent,/Orquídea/)
    assert.doesNotMatch(root.textContent,/example\.test|javascript:|other/)
  }
  show({webUrl:'/map/',statusUrl:'/status/check?test=1'})
  assert.equal(all('a').length,3)
})

test('operator text stays text and unrecognized terms never acquire a state or markup',t=>{
  const literal='<img src=x onerror=alert(1)> & "mañana"'
  const {$,root}=frame(t,{boards:[{...board,name:literal,ats:literal,channels:['__proto__',literal]}],
    waves:[{...sample.waves[0],providers:[literal],state:'__proto__'}]})
  assert.equal($('tbody bdi').textContent,literal)
  assert.equal($('tbody small').textContent,literal)
  assert.equal($('li strong').textContent,literal)
  assert.equal($('li .release-state').textContent,'Sin confirmar')
  assert.equal($('img,script,svg,[onerror]'),null)
  assert.doesNotMatch(root.textContent,/__proto__/)
})

test('an unchanged frame causes no writes and focus follows a portal, not its row number',t=>{
  const {$,root,show,document,window}=frame(t,ready)
  const observer=new window.MutationObserver(()=>{})
  observer.observe(root,{childList:true,attributes:true,characterData:true,subtree:true})
  const a=$('tbody a')
  a.focus()
  const events=[]
  for(const name of ['focus','blur'])a.addEventListener(name,()=>events.push(name))
  show(ready)
  show({...ready,boards:[{...board,channels:['community','web','community']},other]})
  assert.deepEqual(observer.takeRecords(),[])
  show({...ready,boards:[other,{...board,elapsedMs:3100}]})
  assert.equal(document.activeElement,a)
  assert.equal($('tbody tr:last-child a'),a)
  assert.match($('tbody tr:last-child').textContent,/3,1 s/)
  show(ready)
  assert.equal(document.activeElement,a)
  assert.equal($('tbody tr:first-child a'),a)
  assert.deepEqual(events,[])
  show({boards:[{...board,mcp:1}],checked:0})
  assert.equal(document.activeElement,$('table').closest('section').querySelector('h3'))
  const service=$('a')
  service.focus()
  show({webUrl:'/map?view=companies'})
  assert.equal(document.activeElement,service)
  show({webUrl:null})
  assert.equal(document.activeElement,$('h2'))
  const outside=document.querySelector('button')
  outside.focus()
  show(ready)
  assert.equal(document.activeElement,outside)
  observer.disconnect()
})

test('mobile labels complement scoped table headers and the stylesheet stays inside the release',t=>{
  const {document,all,$}=frame(t)
  const style=document.createElement('style')
  style.textContent=readFileSync(new URL('../intake/dashboard/release.css',import.meta.url),'utf8')
  document.head.append(style)
  const labels=all('thead th[scope=col]').map(e=>e.textContent)
  assert.deepEqual(labels,['Empresa y origen','Ofertas','Tiempo'])
  assert.deepEqual(all('td .release-mobile[aria-hidden=true]').map(e=>e.textContent),labels.slice(1))
  assert.ok($('table caption').textContent)
  function scoped(rules){
    for(const rule of rules){
      if(rule.selectorText)assert.match(rule.selectorText,/^\.release\b/)
      else scoped(rule.cssRules)
    }
  }
  assert.ok(style.sheet.cssRules.length)
  scoped(style.sheet.cssRules)
})
