import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {setImmediate as flush} from 'node:timers/promises'
import {JSDOM} from 'jsdom'
import {watchOperations} from '../intake/dashboard/operations.mjs'

const source=ext=>readFileSync(new URL('../intake/dashboard/operations.'+ext,import.meta.url),'utf8')
const html=source('html')
const start=Date.parse('2026-12-21T17:10:32Z')
const instant=offset=>new Date(start+offset*1000).toISOString().slice(0,19)+'Z'
const transition={at:instant(-8),channel:'inbox',phase:'mapped',seconds:15,jobs:7}
const sample={version:1,at:instant(0),started:instant(-632),state:'listening',
  counts:{received:6,pending:0,review:1,map:3,mcp:1,postings:23},recent:[transition]}
const report={
  mode:'shadow',generatedAt:'2026-01-03T08:05:06.789Z',editionAt:null,map:541,mcp:539,sameEdition:false,
  automatic:14,groups:16,externalCalls:7,costMicros:0,blocks:[],incidents:[],runs:[],
  studio:{observedAt:'2026-07-04T22:32:10Z',
    lanes:['intake','fast','batch','catalog','package'].map(kind=>({kind,state:'empty'}))}
}

function frame(t,hash='#studio',hidden=false){
  t.mock.timers.enable({apis:['Date'],now:start})
  const {window:win}=new JSDOM(html,{pretendToBeVisual:true,url:'https://panel.invalid/'+hash})
  const doc=win.document,$=selector=>doc.querySelector(selector),all=selector=>[...doc.querySelectorAll(selector)]
  const timers=new Map(),requests=[],visits=[],focus=[]
  let serial=0
  Object.defineProperty(doc,'visibilityState',{get:()=>hidden?'hidden':'visible'})
  Object.defineProperty(doc,'hidden',{get:()=>hidden})
  win.Element.prototype.scrollIntoView=function(){visits.push(this.id)}
  doc.addEventListener('focusin',event=>focus.push(event.target))
  win.setInterval=()=>assert.fail('polling must follow completion')
  win.setTimeout=(fn,ms)=>{
    timers.set(++serial,{fn,ms,due:Date.now()+ms})
    return serial
  }
  win.clearTimeout=id=>timers.delete(id)
  function navigate(hash){
    win.history.replaceState(null,'','/'+hash)
    win.dispatchEvent(new win.Event('hashchange'))
  }
  function visibility(value){
    hidden=value==='hidden'
    doc.dispatchEvent(new win.Event('visibilitychange'))
  }
  async function advance(ms){
    const end=Date.now()+ms
    for(;;){
      const next=[...timers].sort((a,b)=>a[1].due-b[1].due)[0]
      if(!next||next[1].due>end)break
      const [id,{fn,due}]=next
      timers.delete(id)
      t.mock.timers.setTime(due)
      fn()
      await flush()
    }
    t.mock.timers.setTime(end)
  }
  watchOperations(doc,(path,options)=>{
    const request={path,options,...Promise.withResolvers()}
    requests.push(request)
    return request.promise
  })
  const flows=()=>requests.filter(r=>r.path==='/flow')
  const reports=()=>requests.filter(r=>r.path==='/status')
  async function reply(value,request=flows().at(-1),status=200){
    request.resolve({status,ok:status===200,json:async()=>structuredClone(value)})
    await flush()
  }
  t.after(()=>win.close())
  return {doc,win,$,all,requests,visits,focus,timers,advance,navigate,visibility,flows,reports,reply,
    panel:$('#flow'),state:$('#flow-state'),button:$('#refresh'),history:$('#flow-history')}
}

test('a direct Studio visit reads only local paths and exposes the flow even if the report fails',async t=>{
  const {doc,$,all,requests,flows,reports,reply,panel,state,visits,button}=frame(t)
  assert.deepEqual(requests.map(r=>r.path),['/status','/flow'])
  const {method,cache,mode,credentials,redirect,referrerPolicy,body}=flows()[0].options
  assert.deepEqual([method,cache,mode,credentials,redirect,referrerPolicy,body],
    ['GET','no-store','same-origin','omit','error','no-referrer',undefined])
  await reply(sample)
  assert.equal(panel.closest('[hidden]'),null)
  assert.equal(button.getAttribute('aria-disabled'),'true')
  await reply(null,reports()[0],503)
  assert.equal($('#status').dataset.state,'error')
  assert.equal($('#snapshot').hidden,true)
  assert.equal($('#studio-journal').hidden,true)
  assert.equal(panel.closest('[hidden]'),null)
  assert.equal($('#studio').getAttribute('aria-labelledby'),'flow-heading')
  assert.equal($('a[href="#studio"]').hash,'#studio')
  assert.deepEqual(visits,['studio'])
  assert.equal(doc.activeElement,doc.body)
  assert.equal(panel.dataset.state,'listening')
  assert.match(state.textContent,/espera de altas/)
  assert.equal(state.getAttribute('role'),'status')
  assert.equal(state.getAttribute('aria-atomic'),'true')
  assert.equal(all('#flow [aria-live],#flow [role="status"]').length,1)
  assert.match($('#flow-note').textContent,/5 s.*Madrid/)
  assert.match($('#flow-at').textContent,/21 dic.*18:10:32/)
  assert.match($('#flow-started').parentElement.textContent,/Cifras desde .*21 dic.*18:00:00/)
  assert.deepEqual(all('#flow-counts dd').map(n=>n.textContent),['6','0','1','3','1','23'])
  assert.match($('#flow-overlap').textContent,/varios estados/)
  assert.match($('#flow-recent').textContent,/18:10:24.*En el mapa.*Web.*15 s desde el alta.*7 ofertas/s)
  assert.equal(panel.querySelector('a,button,form,img,script,[style]'),null)
  assert.equal(requests.length,2)
})

test('only the exact visible fragment polls, and suspended or abandoned requests cannot paint on reentry',async t=>{
  const {win,visibility,navigate,flows,requests,reports,reply,advance,timers,panel,$}=frame(t,'#studio-others')
  await reply(report,reports()[0])
  await advance(12000)
  assert.equal(requests.length,1)
  assert.equal(panel.hidden,true)
  visibility('hidden')
  navigate('#studio')
  assert.equal(flows().length,0)
  visibility('visible')
  win.dispatchEvent(new win.Event('pageshow'))
  visibility('visible')
  assert.equal(flows().length,1)
  const first=flows()[0]
  visibility('hidden')
  assert.equal(first.options.signal.aborted,true)
  assert.equal(timers.size,0)
  await advance(20000)
  visibility('visible')
  assert.equal(flows().length,2)
  await reply({...sample,at:instant(32),state:'busy'})
  await reply(sample,first)
  assert.equal(panel.dataset.state,'busy')
  navigate('#incidents')
  assert.equal(timers.size,0)
  assert.equal(panel.hidden,true)
  assert.equal($('#studio-journal').hidden,false)
  assert.equal($('#studio').getAttribute('aria-labelledby'),'studio-heading')
  await advance(20000)
  navigate('#studio')
  const pending=flows()[2],body=Promise.withResolvers()
  pending.resolve({ok:true,json:()=>body.promise})
  await flush()
  win.dispatchEvent(new win.Event('pagehide'))
  assert.equal(pending.options.signal.aborted,true)
  assert.equal(timers.size,0)
  win.dispatchEvent(new win.Event('pageshow'))
  await reply({...sample,at:instant(52),state:'retry'})
  body.resolve(sample)
  await flush()
  assert.equal(panel.dataset.state,'retry')
  await advance(5000)
  assert.equal(flows().length,5)
  navigate('')
  assert.equal(flows()[4].options.signal.aborted,true)
  assert.equal(timers.size,0)
  assert.equal(reports().length,1)
})

test('opening a background tab without a journal still reaches the flow just once',async t=>{
  const {win,visibility,flows,reports,reply,visits,panel,$}=frame(t,'#studio',true)
  const {studio,...withoutJournal}=report
  await reply(withoutJournal,reports()[0])
  assert.equal(flows().length,0)
  assert.deepEqual(visits,[])
  visibility('visible')
  await reply(sample)
  assert.equal(panel.closest('[hidden]'),null)
  assert.deepEqual(visits,['studio'])
  visibility('hidden')
  visibility('visible')
  await reply(sample)
  win.dispatchEvent(new win.Event('pageshow'))
  assert.equal($('#studio-journal').hidden,true)
  assert.deepEqual(visits,['studio'])
})

test('a late manual report cannot pull the reader back to the fragment after scrolling',async t=>{
  const {win,reports,reply,visits,advance,panel,$}=frame(t)
  await reply(sample)
  win.dispatchEvent(new win.Event('scroll'))
  await reply(report,reports()[0])
  assert.equal(panel.closest('[hidden]'),null)
  assert.equal($('#studio-journal').hidden,false)
  await advance(5000)
  await reply({...sample,at:instant(5),state:'retry'})
  assert.deepEqual(visits,[])
})

test('the shortcut works without a journal and a resumed clock catches up before delayed timers',async t=>{
  const {win,$,navigate,reply,reports,flows,visits,panel}=frame(t,'')
  await reply(null,reports()[0],503)
  assert.equal(flows().length,0)
  assert.equal($('#studio').hidden,true)
  navigate($('a[href="#studio"]').hash)
  await reply(sample)
  assert.equal(panel.closest('[hidden]'),null)
  assert.deepEqual(visits,['studio'])
  t.mock.timers.setTime(start+40001)
  win.dispatchEvent(new win.Event('pageshow'))
  assert.equal(panel.dataset.state,'stale')
  assert.equal(flows().length,1)
  assert.deepEqual(visits,['studio'])
})

test('the five second delay starts after the body settles and a timeout cannot overwrite its successor',async t=>{
  const {reply,advance,flows,reports,timers,panel,button}=frame(t)
  await reply(report,reports()[0])
  const body=Promise.withResolvers()
  flows()[0].resolve({ok:true,json:()=>body.promise})
  await flush()
  await advance(8000)
  assert.equal(flows().length,1)
  body.resolve(sample)
  await flush()
  await advance(4999)
  assert.equal(flows().length,1)
  await advance(1)
  assert.equal(flows().length,2)
  button.click()
  button.click()
  assert.equal(reports().length,2)
  assert.equal(flows().length,2)
  await reply(report,reports()[1])
  const late=flows()[1]
  await advance(10000)
  assert.equal(late.options.signal.aborted,true)
  assert.equal(button.getAttribute('aria-disabled'),'false')
  assert.equal(panel.dataset.state,'error')
  assert.deepEqual([...timers.values()].map(n=>n.ms),[5000])
  await advance(5000)
  await reply({...sample,at:instant(28),state:'stopped'})
  await reply(sample,late)
  assert.equal(panel.dataset.state,'stopped')
  assert.equal(flows().length,3)
})

test('a heartbeat expires strictly after forty seconds even while a refresh is pending',async t=>{
  const {reply,advance,reports,flows,panel,state,$,visibility}=frame(t)
  await reply(report,reports()[0])
  await reply({...sample,at:instant(-35),recent:[]})
  assert.equal(panel.dataset.state,'listening')
  assert.match($('#flow-empty').textContent,/Sin cambios/)
  assert.match($('#studio-worker').textContent,/lector de altas funciona por separado/)
  await advance(5000)
  assert.equal(flows().length,2)
  assert.equal(panel.dataset.state,'listening')
  await advance(1)
  assert.equal(panel.dataset.state,'stale')
  assert.match(state.textContent,/Sin latido reciente.*desactualizados/)
  assert.doesNotMatch(panel.textContent,/A la espera de altas|Procesando altas/)
  assert.match($('#flow-at').textContent,/18:09:57/)
  await reply({...sample,at:instant(5),state:'busy'})
  assert.match(state.textContent,/Procesando altas/)
  visibility('hidden')
  await advance(41000)
  visibility('visible')
  assert.equal(panel.dataset.state,'stale')
  assert.equal(flows().length,3)
  await reply({...sample,at:instant(46),state:'stopped'})
  assert.match(state.textContent,/Lector detenido/)
  assert.match($('#studio-worker').textContent,/lector de altas está detenido/)
  assert.equal($('#studio-observed-at').dateTime,'2026-07-04T22:32:10.000Z')
  assert.equal($('#generated-at').dateTime,report.generatedAt)
})

test('failures withdraw only live evidence and recover without touching the displayed report',async t=>{
  const {reply,advance,flows,reports,panel,state,$,button}=frame(t)
  await reply(report,reports()[0])
  await reply(sample)
  const snapshot=$('#snapshot').outerHTML,journal=$('#studio-intake article')
  for(const failure of ['unavailable','http','network','json','invalid','older']){
    await advance(5000)
    const request=flows().at(-1)
    if(failure==='unavailable')await reply(sample,request,503)
    if(failure==='http')await reply(sample,request,500)
    if(failure==='network')request.reject(Error('private'))
    if(failure==='json')request.resolve({ok:true,json:async()=>{throw SyntaxError('private')}})
    if(failure==='invalid')await reply({...sample,state:'private'})
    if(failure==='older')await reply(sample)
    await flush()
    if(failure==='unavailable'){
      assert.match(state.textContent,/Lector no disponible/)
      assert.match($('#studio-worker').textContent,/No hay un lector de altas disponible/)
    }else if(['invalid','older'].includes(failure))assert.equal(panel.dataset.state,'invalid')
    else assert.equal(panel.dataset.state,'error')
    assert.equal($('#flow-data').hidden,true)
    assert.equal(panel.querySelector('[datetime],li'),null)
    assert.equal($('#flow-postings').textContent,'')
    assert.doesNotMatch(panel.textContent,/private|18:10:|A la espera de altas/)
    assert.equal($('#snapshot').outerHTML,snapshot)
    assert.equal($('#studio-intake article'),journal)
    assert.equal($('#status').dataset.state,'ready')
    assert.equal(button.getAttribute('aria-disabled'),'false')
    await advance(5000)
    await reply({...sample,at:instant((Date.now()-start)/1000)})
    assert.equal(panel.dataset.state,'listening')
    assert.equal($('#flow-data').hidden,false)
  }
  assert.equal(reports().length,1)
})

test('only exact, bounded, ordered operator data can be displayed',async t=>{
  const {reply,advance,reports,panel,$,all}=frame(t)
  await reply(report,reports()[0])
  const max=1e9,counts={received:max,pending:max,review:max,map:max,mcp:max,postings:max}
  const phases=['received','checking','branding','publishing','mapped','consolidated','review','empty','retry','excluded']
  const recent=Array.from({length:16},(_,i)=>({...transition,at:instant(-Math.floor(i/2)),
    channel:i%2?'inbox':'catalog',phase:phases[i%phases.length],seconds:i?max:0,jobs:i===1?1:i?max:0}))
  await reply({...sample,counts,recent})
  assert.equal(panel.dataset.state,'listening')
  assert.deepEqual(all('#flow-counts dd').map(n=>n.textContent),Array(6).fill('1.000.000.000'))
  const rows=all('#flow-recent li')
  assert.equal(rows.length,16)
  assert.deepEqual(rows.slice(0,10).map(row=>row.querySelector('strong').textContent),
    ['Página recibida','Comprobando','Preparando la imagen','Publicando','En el mapa','Consolidada',
      'En revisión','Sin ofertas','Reintento','Excluida'])
  assert.match(rows[0].textContent,/Descubrimiento.*0 s desde el alta.*0 ofertas/s)
  assert.match(rows[1].textContent,/Web.*1\.000\.000\.000 s desde el alta.*1 oferta\s*$/s)
  assert.match(rows[15].textContent,/18:10:25.*1\.000\.000\.000 ofertas/s)
  const invalid=[
    null,[],{}, {...sample,version:2},{...sample,version:'1'},{...sample,name:'private'},
    {...sample,at:'2026-12-21T17:10:32.000Z'},{...sample,started:'2026-12-21T17:00:00+00:00'},
    {...sample,at:'2026-02-29T17:10:32Z'},{...sample,at:instant(10000)},{...sample,started:instant(1)},
    {...sample,state:'constructor'},{...sample,counts:null},{...sample,counts:{...counts,url:'private'}},
    {...sample,counts:{received:0}},{...sample,recent:{}},{...sample,recent:new Array(1)},
    {...sample,recent:[...recent,transition]},{...sample,recent:[transition,recent[0]]},
    ...[-1,1.5,max+1,'1',false,null].map(pending=>({...sample,counts:{...counts,pending}})),
    ...[{id:'private'},{channel:'private'},{phase:'__proto__'},{at:instant(-633)},{at:instant(1)},
      {at:'bad'},{seconds:max+1},{jobs:-1},{jobs:0.1},{seconds:null},{phase:'<img src=private>'}]
      .map(patch=>({...sample,recent:[{...transition,...patch}]}))
  ]
  for(const [index,value] of invalid.entries()){
    await advance(5000)
    await reply(value)
    assert.equal(panel.dataset.state,'invalid','case '+index)
    assert.equal(panel.querySelector('li,img,[datetime]'),null)
    assert.ok(all('#flow-counts dd').every(n=>!n.textContent))
    assert.doesNotMatch(panel.outerHTML,/private/)
    assert.equal($('#status').dataset.state,'ready')
  }
})

test('flow v2 identifies interleaved steps and clears the number and reason when a row is reused',async t=>{
  const {doc,$,all,reply,advance,reports,history,panel,requests}=frame(t)
  await reply(report,reports()[0])
  const first={...transition,number:32,reason:'unsupported',phase:'review'}
  const recent=[first,{...first,number:7,phase:'excluded',reason:'known'},
    {...first,phase:'checking',reason:'known'},{...first,phase:'received',reason:'none'}]
  const counts={received:2,pending:1,review:1,map:1,mcp:0,postings:7}
  await reply({...sample,version:2,counts,recent})
  assert.equal(panel.dataset.state,'listening')
  assert.deepEqual(all('#flow-counts dd').map(n=>n.textContent),['2','1','1','1','0','7'])
  assert.match($('#flow-overlap').textContent,/varios estados/)
  assert.match($('#flow-overlap').textContent,/MCP.*admi|admi.*MCP/)
  const rows=all('#flow-recent li')
  assert.deepEqual(rows.map(row=>row.querySelector('.flow-number').textContent),['Alta 32','Alta 7','Alta 32','Alta 32'])
  assert.match(rows[0].textContent,/Alta 32\s+En revisión\s+Sin lector compatible/)
  assert.match(rows[1].textContent,/Alta 7\s+Excluida\s+Página ya conocida/)
  assert.doesNotMatch(rows[2].textContent,/conocida|known/)
  assert.equal(all('#flow [aria-live],#flow [role="status"]').length,1)
  history.focus()
  history.scrollTop=20
  await advance(5000)
  await reply({...sample,version:2,at:instant(5),recent:[{...first,number:7,reason:'none'}]})
  assert.equal($('#flow-recent li'),rows[0])
  assert.match(rows[0].textContent,/Alta 7\s+En revisión/)
  assert.doesNotMatch(rows[0].textContent,/compatible|none|Alta 32/)
  await advance(5000)
  await reply({...sample,at:instant(10)})
  assert.equal($('#flow-recent li'),rows[0])
  assert.doesNotMatch(rows[0].textContent,/Alta |compatible|conocida/)
  assert.match(rows[0].textContent,/En el mapa/)
  assert.equal(doc.activeElement,history)
  assert.equal(history.scrollTop,20)
  assert.deepEqual(requests.map(r=>r.path),['/status','/flow','/flow','/flow'])
})

test('flow v2 translates every reason locally and rejects mixed schemas and private fields',async t=>{
  const {reply,advance,reports,panel,all,$}=frame(t)
  await reply(report,reports()[0])
  const reasons=['none','known','unsupported','hold','unavailable','unresolved','paused','receipt','operator','policy','other']
  const recent=reasons.map((reason,i)=>({...transition,reason,number:i?i:1e9,phase:i%2?'review':'excluded'}))
  const good={...sample,version:2,recent}
  await reply(good)
  assert.equal(panel.dataset.state,'listening')
  assert.equal($('#flow-recent .flow-number').textContent,'Alta 1.000.000.000')
  assert.deepEqual(all('#flow-recent .flow-reason').map(n=>n.textContent),[
    '','Página ya conocida','Sin lector compatible','Alta retenida','Página no disponible','Origen sin identificar',
    'Lectura en pausa','Recibo por verificar','Decisión del operador','Criterio de admisión','Otro motivo'
  ])
  const row=recent[1]
  const invalid=[
    {version:1},{version:3},{version:'2'},{ticket:'private'},{counts:{...sample.counts,url:'private'}},
    {recent:Object.assign([...recent],{key:'private'})},{recent:[row,transition]},
    {recent:[{...transition,reason:'none'}]},{recent:[{...transition,number:1}]},
    {recent:[row,{...row,employer:'private'}]},{recent:Array(17).fill(row)},
    ...[0,-1,1.2,1e9+1,'1',true,null,NaN,Infinity].map(number=>({recent:[{...row,number}]})),
    ...['','KNOWN','known ','__proto__','constructor','<img src=private>',null,0,['other'],{}]
      .map(reason=>({recent:[{...row,phase:'mapped',reason}]}))
  ]
  for(const [index,patch] of invalid.entries()){
    await advance(5000)
    await reply({...good,...patch})
    assert.equal(panel.dataset.state,'invalid','case '+index)
    assert.equal(panel.querySelector('li,img,[datetime]'),null)
    assert.doesNotMatch(panel.outerHTML,/private|Alta [0-9]|Página ya conocida/)
    assert.equal($('#status').dataset.state,'ready')
  }
  await advance(5000)
  await reply({...good,at:instant((Date.now()-start)/1000),recent:[]})
  assert.equal(panel.dataset.state,'listening')
  assert.match($('#flow-empty').textContent,/Sin cambios/)
})

test('heartbeat ticks leave keyboard focus, scroll, native disclosures and untouched rows in place',async t=>{
  const {win,doc,$,focus,visits,panel,state,history,reply,advance,reports,button}=frame(t)
  await reply(report,reports()[0])
  const recent=Array(16).fill(transition)
  await reply({...sample,recent})
  const row=$('#flow-recent li'),summary=$('#studio-others summary')
  summary.click()
  history.focus()
  history.scrollTop=70
  const updates=[]
  const observer=new win.MutationObserver(records=>updates.push(...records))
  observer.observe(panel,{subtree:true,characterData:true,childList:true,attributes:true})
  await advance(5000)
  await reply({...sample,recent})
  assert.equal(updates.length,0)
  await advance(5000)
  await reply({...sample,at:instant(10),recent})
  assert.ok(updates.length>0)
  assert.ok(updates.every(record=>$('#flow-at').contains(record.target)))
  assert.equal($('#flow-state'),state)
  observer.disconnect()
  await advance(5000)
  await reply({...sample,at:instant(15),state:'busy',recent:[{...transition,phase:'checking'},...recent.slice(1)]})
  assert.equal($('#flow-recent li'),row)
  assert.equal($('#flow-history'),history)
  assert.equal(doc.activeElement,history)
  assert.equal(history.scrollTop,70)
  assert.deepEqual(focus,[history])
  assert.equal($('#studio-others').open,true)
  summary.focus()
  await advance(5000)
  await reply(null,undefined,503)
  assert.equal(doc.activeElement,summary)
  assert.deepEqual(focus,[history,summary])
  history.focus()
  button.click()
  await reply(null,reports()[1],503)
  assert.equal(doc.activeElement,history)
  assert.equal(panel.closest('[hidden]'),null)
  assert.equal($('#studio-journal').hidden,true)
  await advance(5000)
  await reply({...sample,at:instant(25)})
  assert.equal($('#status').dataset.state,'stale')
  assert.equal(panel.dataset.state,'listening')
  assert.deepEqual(focus,[history,summary,history])
  assert.deepEqual(visits,['studio'])
})

for(const version of [1,2])test('flow v'+version+' fits a phone and reflows the full history with enlarged type',async t=>{
  const {doc,reply,reports}=frame(t)
  await reply(report,reports()[0])
  const max=1e9,counts={received:max,pending:max,review:max,map:max,mcp:max,postings:max}
  const step=version===1?{phase:'branding'}:{phase:'review',number:max,reason:'operator'}
  const recent=Array.from({length:16},(_,i)=>({...transition,at:instant(-54-i),...step,seconds:max,jobs:max}))
  await reply({...sample,version,at:instant(-50),counts,recent})
  const {loadHTMLEngine}=await import('@open-pencil/html-engine')
  const engine=await loadHTMLEngine()
  engine.addFont(engine.decodeFont(readFileSync(new URL('../public/fonts/Inter-latin.woff2',import.meta.url))),'Inter')
  const body=doc.body.cloneNode(true),css=source('css')
  body.querySelectorAll('noscript,template').forEach(n=>n.remove())
  const bottom=node=>node.box[1]+node.box[3]
  for(const width of [320,375,1024,1025,1366])for(const zoom of [100,200]){
    const markup='<!doctype html><html lang="es"><head><style>'+css+':root{font-size:'+zoom+'%}</style></head>'+
      body.outerHTML+'</html>'
    const {nodes}=engine.layoutSync(markup,{viewport:{width,height:568}})
    const visible=nodes.filter(n=>n.box&&n.box[2]&&n.box[3])
    const byId=id=>visible.find(n=>n.attrs?.id===id)
    const [x,y,w]=byId('studio').box,flow=byId('flow')
    assert.ok(x>=0&&x+w<=width)
    assert.ok(bottom(flow)<=byId('studio-journal').box[1])
    const rows=visible.filter(n=>{
      let parent=n
      while(parent&&parent!==flow)parent=nodes[parent.parent]
      return parent===flow
    })
    const events=rows.filter(n=>n.tag==='li')
    assert.equal(events.length,16)
    const labels=rows.filter(n=>n.attrs?.class==='flow-number')
    const reasons=rows.filter(n=>n.attrs?.class==='flow-reason')
    assert.equal(labels.length,version===2?16:0)
    assert.equal(reasons.length,labels.length)
    const phases=rows.filter(n=>n.tag==='strong')
    for(const [i,label] of labels.entries()){
      const phase=phases[i],reason=reasons[i]
      assert.equal(label.parent,phase.parent)
      assert.equal(reason.parent,phase.parent)
      assert.ok(label.lines.length<=2,'Keep the number together at '+width+' / '+zoom)
      if(zoom===100)assert.equal(label.box[1],phase.box[1])
      assert.ok(reason.box[1]>=Math.max(bottom(label),bottom(phase)))
      assert.ok(bottom(reason)<=bottom(events[i]))
    }
    assert.ok(bottom(byId('flow-history'))<bottom(events.at(-1)))
    assert.equal(rows.filter(n=>n.tag==='dd'&&n.lines.length===1).length,6)
    if(width===320&&zoom===100)assert.ok(bottom(events[0])-y+16<=568,'First change ends at '+(bottom(events[0])-y+16))
    for(const node of rows){
      const [left,,span]=node.box
      assert.ok(left>=x&&left+span<=x+w)
      for(const line of node.lines??[])assert.ok(line.x>=x-1&&line.x+line.width<=x+w+1)
    }
  }
})
