import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {setImmediate as flush} from 'node:timers/promises'
import {JSDOM} from 'jsdom'
import {watchOperations} from '../intake/dashboard/operations.mjs'

const source=ext=>readFileSync(new URL('../intake/dashboard/operations.'+ext,import.meta.url),'utf8')
const html=source('html')
const sample={
  mode:'shadow',generatedAt:'2026-01-03T08:05:06.789Z',editionAt:null,map:541,mcp:539,sameEdition:false,
  automatic:14,groups:16,externalCalls:7,costMicros:0,blocks:[],incidents:[],runs:[]
}
const kinds=['intake','fast','batch','catalog','package']
const observedAt='2026-07-04T22:32:10Z'
const opened='2026-07-04T21:15:16Z',closed='2026-07-04T22:12:34Z'
const record=(kind,state,steps=[])=>({kind,state,opened,closed:['running','unconfirmed'].includes(state)?null:closed,
  issues:0,calls:0,steps})
const stage=(step,state,ms)=>({step,state,ms})
const studio={observedAt,lanes:[
  {...record('intake','running',[
    stage('web','checked',140),stage('community','checked',8400),stage('cross','checked',0),
    stage('read','checked',62100),stage('read','running',null)
  ]),issues:2,calls:1},
  record('fast','checked',[stage('increment','checked',123)]),
  record('batch','unconfirmed',[stage('program','unconfirmed',null)]),
  {...record('catalog','held',[stage('catalog','checked',8),stage('projection','checked',null),
    stage('writer','held',110000)]),issues:1},
  {kind:'package',state:'empty'}
]}
const report={...sample,studio}

function frame(t,hash=''){
  const {window:win}=new JSDOM(html,{pretendToBeVisual:true,url:'about:blank'+hash})
  const doc=win.document,$=s=>doc.querySelector(s),all=s=>[...doc.querySelectorAll(s)]
  const visits=[],requests=[],timers=new Map()
  let serial=0
  win.Element.prototype.scrollIntoView=function(...args){
    visits.push({id:this.id,hidden:!!this.closest('[hidden]'),args})
  }
  win.setInterval=()=>assert.fail('automatic polling')
  win.setTimeout=(fn,ms)=>{
    timers.set(++serial,{fn,ms})
    return serial
  }
  win.clearTimeout=id=>timers.delete(id)
  watchOperations(doc,(path,options)=>{
    const request={path,options,...Promise.withResolvers()}
    requests.push(request)
    return request.promise
  })
  const button=$('#refresh')
  async function reply(value,request=requests.at(-1)){
    request.resolve({ok:true,json:async()=>structuredClone(value)})
    await flush()
  }
  async function update(data){
    button.click()
    await reply(data)
  }
  t.after(()=>win.close())
  return {doc,win,$,all,requests,visits,timers,reply,update,button,status:$('#status'),section:$('#studio')}
}

test('a late Studio reader adds one local shortcut and honors the initial fragment just once',async t=>{
  const {doc,win,$,all,section,reply,update,button,requests,visits,timers}=frame(t,'#studio')
  const original=win.location.href,focus=doc.activeElement
  await reply(sample)
  assert.equal(section.hidden,true)
  assert.deepEqual(all('a').map(a=>a.hash),['#incidents'])
  assert.deepEqual(visits,[])
  await update(report)
  assert.equal(section.hidden,false)
  assert.deepEqual(visits,[{id:'studio',hidden:false,args:[]}])
  assert.equal(win.location.href,original)
  assert.equal(doc.activeElement,focus)
  const link=$('a[href="#studio"]')
  assert.match(link.textContent,/Studio/)
  assert.equal(section.tabIndex,-1)
  section.focus()
  assert.equal(doc.activeElement,section)
  link.focus()
  await update(report)
  assert.equal(doc.activeElement,link)
  assert.equal(all('a[href="#studio"]').length,1)
  await update(sample)
  assert.equal(doc.activeElement,button)
  assert.equal(section.hidden,true)
  assert.equal($('a[href="#studio"]'),null)
  await update(report)
  win.dispatchEvent(new win.Event('pageshow'))
  doc.dispatchEvent(new win.Event('visibilitychange'))
  assert.equal(visits.length,1)
  assert.equal(timers.size,0)
  assert.equal(requests.length,5)
  for(const {path,options} of requests){
    assert.deepEqual([path,options.method,options.cache,options.credentials],['/status','GET','no-store','omit'])
  }
})

test('restored scrolling and other destinations take precedence over a delayed Studio entry',async t=>{
  for(const action of ['scroll','focus','hash','other']){
    const {win,$,button,reply,visits,section}=frame(t,action==='other'?'#studio-others':'#studio')
    if(action==='scroll')win.dispatchEvent(new win.Event('scroll'))
    if(action==='focus'){
      await reply(sample)
      button.click()
      $('#decisions a').focus()
    }
    if(action==='hash')win.location.hash='#incidents'
    await reply(report)
    assert.equal(section.hidden,false)
    assert.deepEqual(visits,[],action)
  }
})

test('intake separates the inbox, historical Studio turns and the current Cloudflare Worker state',async t=>{
  const {$,all,section,reply,status,requests}=frame(t)
  await reply(report)
  assert.equal(status.dataset.state,'ready')
  assert.equal($('#generated-at').dateTime,sample.generatedAt)
  assert.equal($('#studio-observed-at').dateTime,'2026-07-04T22:32:10.000Z')
  assert.match($('#studio-observed-at').textContent,/5 jul.*2026.*00:32:10/)
  assert.match(section.textContent,/Consulta.*Madrid/s)
  assert.match($('#studio-source').textContent,/Studio.*por turnos.*propuestas web.*buzón.*Vercel Blob.*GitHub/s)
  assert.match($('#studio-worker').textContent,/turnos.*estado actual.*Worker de Cloudflare/s)
  assert.doesNotMatch($('#studio-worker').textContent,/prueba aparte|[Nn]o hay.*permanente/s)
  assert.doesNotMatch(section.textContent,/publicado|publicadas|MCP público|procesos activos/i)
  assert.equal(section.querySelector('a,button,input,img,form,[style]'),null)
  const intake=$('#studio-intake')
  assert.match(intake.textContent,/Entradas.*En curso al consultar.*4 jul.*23:15:16.*2 incidencias abiertas.*1 consulta de diagnóstico/s)
  assert.equal(all('#studio-intake time').length,1)
  assert.deepEqual(all('#studio-intake li strong').map(n=>n.textContent),
    ['Buzón web','GitHub','Cruce de fuentes','Lectura de portal','Lectura de portal'])
  assert.deepEqual(all('#studio-intake li').map(n=>n.dataset.state),['checked','checked','checked','checked','running'])
  assert.deepEqual(all('#studio-intake .studio-ms').map(n=>n.textContent),['140 ms','8,4 s','0 ms','1 min 02 s',''])
  assert.equal($('#studio-others').open,false)
  $('#studio-others summary').click()
  const other=all('#studio-others article')
  assert.deepEqual(other.map(n=>n.dataset.kind),kinds.slice(1))
  assert.match(other[0].textContent,/Preparación rápida.*Terminado.*verificado en local.*23:15:16.*00:12:34.*0 incidencias abiertas.*0 consultas de diagnóstico.*123 ms/s)
  assert.match(other[1].textContent,/Lote completo.*Actividad sin confirmar/s)
  assert.doesNotMatch(other[1].textContent,/En curso|Terminado/)
  assert.match(other[2].textContent,/Consolidación local.*Requiere revisión.*1 incidencia abierta.*Sin medición.*1 min 50 s/s)
  assert.match(other[3].textContent,/Empaquetado web local.*Sin registros/s)
  assert.equal(other[3].querySelector('time,li'),null)
  assert.equal($('#external-calls').textContent,'7')
  assert.equal($('#pending').textContent,'Sin registros')
  assert.equal(requests.length,1)
})

test('an open turn is not proof of activity, and a local check is not a publication',async t=>{
  const {doc,$,all,reply,update,section}=frame(t)
  const lanes=[
    record('intake','unconfirmed',[stage('web','checked',270),stage('read','unconfirmed',null)]),
    {kind:'fast',state:'unavailable'},record('batch','interrupted'),
    record('catalog','checked',[stage('search','checked',57)]),
    record('package','held',[stage('container','held',null)])
  ]
  await reply({...sample,studio:{observedAt,lanes}})
  const intake=$('#studio-intake'),summary=$('#studio-others summary')
  assert.match(intake.textContent,/Turno abierto.*Actividad sin confirmar.*Inicio.*270 ms.*Sin confirmar/s)
  assert.doesNotMatch(intake.textContent,/En curso|Terminado|Fin|Sin medición/)
  summary.click()
  summary.focus()
  const [fast,batch,catalog,pack]=all('#studio-lanes article')
  assert.match(fast.textContent,/Diario no disponible/)
  assert.equal(fast.querySelector('time,.studio-counts,ol'),null)
  assert.match(batch.textContent,/Interrumpido.*Fin.*Sin etapas registradas/s)
  assert.match(catalog.textContent,/Búsqueda.*57 ms/s)
  assert.match(pack.textContent,/Contenedor web.*Requiere revisión.*Sin medición/s)
  lanes[0]=record('intake','checked',[stage('close','checked',0),stage('release','checked',null)])
  await update({...sample,studio:{observedAt,lanes}})
  assert.equal(doc.activeElement,summary)
  assert.equal($('#studio-others').open,true)
  assert.match(intake.textContent,/Terminado y verificado en local.*Fin.*Verificación del incremento.*0 ms.*Contraste de la edición pública.*Sin medición/s)
  assert.doesNotMatch(section.textContent,/publicad[ao]|en producción|en curso/i)
  lanes[0]={kind:'intake',state:'empty'}
  await update({...sample,studio:{observedAt,lanes}})
  assert.match(intake.textContent,/Sin registros/)
  assert.equal(intake.querySelector('time,.studio-record'),null)
  assert.equal(all('#studio article').length,5)
})

test('long turns keep the last six steps visible and the earlier portal reads in order',async t=>{
  const {doc,$,all,reply,update,button,requests}=frame(t)
  const steps=Array.from({length:250},(_,i)=>stage('read','checked',i))
  const max=Number.MAX_SAFE_INTEGER
  const intake={...record('intake','checked',steps),issues:max,calls:max}
  await reply({...sample,studio:{observedAt,lanes:[intake,...studio.lanes.slice(1)]}})
  const earlier=$('#studio-earlier')
  assert.equal(earlier.hidden,false)
  assert.equal(earlier.open,false)
  assert.match($('#studio-intake .studio-counts').textContent,/9\.007\.199\.254\.740\.991 incidencias abiertas/)
  const times=area=>all(area+' .studio-ms').map(n=>n.textContent)
  assert.deepEqual(times('#studio-intake'),steps.slice(-6).map(n=>n.ms+' ms'))
  const summary=earlier.querySelector('summary')
  summary.click()
  summary.focus()
  assert.deepEqual(times('#studio-earlier'),steps.slice(0,-6).map(n=>n.ms+' ms'))
  assert.equal(requests.length,1)
  await update(report)
  assert.equal(doc.activeElement,button)
  assert.equal(earlier.hidden,true)
  assert.equal(earlier.open,false)
  assert.deepEqual(times('#studio-earlier'),[])
  assert.equal(all('#studio-intake li').length,5)
})

function assertWithdrawn(view,warning=false){
  const {$,section}=view
  assert.equal(section.hidden,!warning)
  assert.equal(!!$('a[href="#studio"]'),warning)
  assert.equal($('#studio-content').hidden,true)
  assert.equal($('#studio-clock').hidden,true)
  assert.equal($('#studio-observed-at').textContent,'')
  assert.equal(section.querySelector('article,li,[datetime],[title],details[open]'),null)
  assert.equal($('#studio-warning').hidden,!warning)
  if(warning)assert.match($('#studio-warning').textContent,/No se pudo verificar.*Actualizar/)
}

test('invalid optional journals withdraw their evidence while the rest of the report advances',async t=>{
  const view=frame(t,'#studio')
  const {doc,$,button,section,reply,update,status}=view
  await reply(report)
  $('#studio-others summary').click()
  $('#studio-others summary').focus()
  const {lanes}=studio
  const first=patch=>({...studio,lanes:[{...lanes[0],...patch},...lanes.slice(1)]})
  const invalid=[
    null,undefined,[],{}, {...studio,extra:'<img src=private>'},
    {...studio,observedAt:'2026-07-04T22:32:10.000Z'},{...studio,observedAt:'2026-02-29T22:32:10Z'},
    {...studio,lanes:null},{...studio,lanes:lanes.slice(1)},{...studio,lanes:[...lanes,lanes[0]]},
    {...studio,lanes:lanes.toReversed()},{...studio,lanes:lanes.with(2,lanes[1])},
    {...studio,lanes:lanes.with(4,{...lanes[4],calls:0})},
    first({state:'constructor'}),first({state:'checked'}),first({state:'unknown'}),first({closed}),
    first({opened:'2026-07-04T21:15:16-01:00'}),first({opened:'2026-07-05T00:00:00Z'}),
    first({state:'held',closed:'2026-07-04T20:00:00Z'}),first({state:'interrupted',closed:'bad'}),
    first({state:'checked',closed:'2026-07-05T00:00:00Z'}),first({issues:-1}),first({calls:'0'}),
    first({calls:Number.MAX_SAFE_INTEGER+1}),first({steps:new Array(1)}),first({steps:0}),
    first({steps:Array(251).fill(stage('read','checked',1))}),
    ...[null,stage('program','checked',1),stage('__proto__','held',1),stage('web','interrupted',0),
      stage('web','running',1),stage('web','checked',-1),stage('web','checked',0.5),
      stage('web','checked','0'),{...stage('read','checked',0),name:'private'}].map(step=>first({steps:[step]}))
  ]
  for(const [index,bad] of invalid.entries()){
    const generatedAt=new Date(Date.parse(sample.generatedAt)+index+1).toISOString()
    await update({...sample,generatedAt,externalCalls:100+index,studio:bad})
    assert.equal(status.dataset.state,'ready')
    assert.equal($('#generated-at').dateTime,generatedAt)
    assert.equal($('#external-calls').textContent,String(100+index))
    assertWithdrawn(view,true)
    assert.equal(section.querySelector('img'),null)
    assert.doesNotMatch(section.textContent,/private|En curso|verificado en local/)
    assert.equal(doc.activeElement,button)
  }
  await update({...report,generatedAt:'2026-01-03T08:06:00Z'})
  assert.equal($('#studio-warning').hidden,true)
  assert.equal($('#studio-warning').textContent,'')
  assert.equal($('#studio-content').hidden,false)
})

test('the journal clock can lead or trail the report clock but never move backwards',async t=>{
  const view=frame(t)
  const {$,reply,update,status}=view
  await reply(report)
  const generatedAt='2026-10-04T23:10:08Z'
  const older={...sample,generatedAt,studio:{...studio,observedAt:'2026-07-04T22:32:09Z'}}
  await update(older)
  assertWithdrawn(view,true)
  assert.equal(status.dataset.state,'ready')
  assert.equal($('#generated-at').dateTime,'2026-10-04T23:10:08.000Z')
  await update({...sample,generatedAt})
  assertWithdrawn(view)
  await update(older)
  assertWithdrawn(view,true)
  await update({...older,studio:{...studio,observedAt:'2026-07-04T22:32:11Z'}})
  assert.match($('#studio-observed-at').textContent,/5 jul.*00:32:11/)
  assert.equal($('#studio-content').hidden,false)
})

test('a coverage deadline and an inventory check do not advance the journal clock',async t=>{
  const closing={
    web:10,mcp:10,sameEdition:false,webAt:'2026-07-02T18:10:00Z',mcpAt:'2026-07-03T22:32:10Z',
    observedAt:'2026-07-04T22:40:00Z',deadline:'2026-07-04T23:00:00Z',risk:[{cause:'reader',sources:1,jobs:2}]
  }
  const availability={editionAt:closing.mcpAt,active:10,total:12,hidden:2,watching:1,
    reviewedAt:'2026-07-04T22:50:00Z',added:2,verified:12,writerMs:500}
  const deadline=Date.parse(closing.deadline)
  t.mock.timers.enable({apis:['Date'],now:deadline-1000})
  const view=frame(t,'#availability')
  const {doc,$,visits,reply,update,timers,requests}=view
  await reply({...report,closing,availability})
  assert.deepEqual(visits.map(v=>v.id),['availability'])
  assert.equal($('#forecast-state').textContent,'Previsión vigente')
  assert.equal($('#observed-at').dateTime,'2026-07-04T22:40:00.000Z')
  assert.equal($('#availability-reviewed').dateTime,'2026-07-04T22:50:00.000Z')
  assert.equal($('#studio-observed-at').dateTime,'2026-07-04T22:32:10.000Z')
  const [wake]=timers.values()
  assert.equal(wake.ms,1000)
  t.mock.timers.setTime(deadline)
  wake.fn()
  doc.dispatchEvent(new doc.defaultView.Event('visibilitychange'))
  assert.equal($('#forecast-state').textContent,'Previsión vencida')
  assert.equal($('#studio-observed-at').dateTime,'2026-07-04T22:32:10.000Z')
  assert.equal(requests.length,1)
  assert.equal(timers.size,0)
  await update({...sample,closing,availability,studio:null})
  assertWithdrawn(view,true)
  assert.equal($('#availability').hidden,false)
  assert.equal($('#forecast-state').textContent,'Previsión vencida')
  assert.equal(visits.length,1)
})

test('failed or late reports cannot keep an earlier turn on screen or restore it after a retry',async t=>{
  const view=frame(t,'#studio')
  const {doc,$,reply,update,status,requests,button,timers,visits}=view
  await reply(report)
  for(const failure of ['network','http','invalid','older','timeout']){
    button.click()
    $('#studio-others summary').focus()
    const request=requests.at(-1)
    if(failure==='network')request.reject(Error('private'))
    if(failure==='http')request.resolve({ok:false,status:503})
    if(failure==='invalid')await reply({...report,map:-1})
    if(failure==='older')await reply({...report,generatedAt:'2025-01-01T00:00:00Z'})
    if(failure==='timeout'){
      const deadline=[...timers.values()].find(timer=>timer.ms===10000)
      deadline.fn()
      assert.equal(request.options.signal.aborted,true)
    }
    await flush()
    assert.equal(status.dataset.state,'stale',failure)
    assert.equal($('#generated-at').dateTime,sample.generatedAt)
    assert.equal(doc.activeElement,button)
    assertWithdrawn(view)
    await update(report)
    if(failure==='timeout')await reply({...sample,studio:null},request)
    assert.equal(status.dataset.state,'ready')
    assert.equal($('#studio-content').hidden,false)
    assert.equal(visits.length,1)
    assert.equal(timers.size,0)
  }
})

test('the shortcut preserves Refresh and the phone overview, and enlarged journals reflow',async t=>{
  const {doc,$,reply,update}=frame(t)
  const {loadHTMLEngine}=await import('@open-pencil/html-engine')
  const engine=await loadHTMLEngine()
  engine.addFont(engine.decodeFont(readFileSync(new URL('../public/fonts/Inter-latin.woff2',import.meta.url))),'Inter')
  const css=source('css')
  function layout(width,zoom=100){
    const body=doc.body.cloneNode(true)
    body.querySelectorAll('noscript,template').forEach(n=>n.remove())
    const markup='<!doctype html><html lang="es"><head><style>'+css+':root{font-size:'+zoom+'%}</style></head>'+
      body.outerHTML+'</html>'
    const {nodes}=engine.layoutSync(markup,{viewport:{width,height:568}})
    const visible=nodes.filter(n=>n.box&&n.box[2]&&n.box[3])
    const byId=id=>visible.find(n=>n.attrs?.id===id)
    return {nodes,visible,byId}
  }
  const bottom=node=>node.box[1]+node.box[3]
  const widths=[320,641,801]
  const initial=widths.map(width=>layout(width).byId('refresh').box)
  await reply(report)
  for(const [i,width] of widths.entries()){
    const {byId,visible}=layout(width)
    assert.deepEqual(byId('refresh').box,initial[i])
    const links=visible.filter(n=>n.tag==='a')
    assert.equal(links.length,2)
    for(const {box:[x,,w,h]} of links)assert.ok(x>=0&&x+w<=width&&w>=44&&h>=44)
    assert.equal(byId('studio-lanes'),undefined)
    if(width===320){
      assert.ok(links.every(link=>bottom(link)<=568))
      assert.ok(bottom(byId('same-edition'))<=568)
      assert.ok(bottom(byId('studio-intake'))-byId('studio').box[1]+16<=568)
    }
  }
  const max=Number.MAX_SAFE_INTEGER
  const steps=['web','community','cross','read','read','close','release'].map(key=>stage(key,'checked',max))
  const intake={...record('intake','unconfirmed',steps),issues:max,calls:max}
  await update({...sample,studio:{observedAt,lanes:[intake,...studio.lanes.slice(1)]}})
  $('#studio-earlier summary').click()
  $('#studio-others summary').click()
  for(const width of [320,640,641,1366])for(const zoom of [100,200]){
    const {byId,nodes,visible}=layout(width,zoom)
    const section=byId('studio'),[x,y,w,h]=section.box
    assert.ok(x>=0&&x+w<=width)
    const rows=visible.filter(node=>{
      let parent=node
      while(parent&&parent.tag!=='section')parent=nodes[parent.parent]
      return parent===section
    })
    assert.equal(rows.filter(n=>n.tag==='article').length,5)
    assert.equal(rows.filter(n=>n.tag==='summary'&&n.box[3]>=44).length,2)
    for(const node of rows){
      const [left,top,span]=node.box
      assert.ok(left>=x&&left+span<=x+w&&top>=y&&bottom(node)<=y+h)
      for(const line of node.lines??[])assert.ok(line.x>=x-1&&line.x+line.width<=x+w+1)
    }
  }
  await update(sample)
  assert.deepEqual(widths.map(width=>layout(width).byId('refresh').box),initial)
})
