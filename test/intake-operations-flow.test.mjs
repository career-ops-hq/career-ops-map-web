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
const release={observed:instant(-75),built:instant(-86400),postings:1307,boards:91,added:19,sources:3}
const handoff={cut:instant(-3600),status:'sent',forms:8,discoveries:5,waiting:2}
const current={...sample,version:3,release,handoff,recent:[{...transition,number:32,reason:'none'}]}
const recovery={total:5,waiting:2,running:1,mapped:1,held:1,mode:'active'}
const resumed={...current,version:4,recovery}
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
  assert.equal(flows()[0].options.headers['X-Studio-Flow'],'4')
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
  body.resolve(resumed)
  await flush()
  assert.equal(panel.dataset.state,'retry')
  assert.equal($('#flow-recovery').hidden,true)
  assert.equal($('#flow-context').hidden,true)
  assert.equal($('#flow-context [datetime]'),null)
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

test('native fragment focus keeps Studio in view as the older journal loads above it',async t=>{
  const {win,reports,reply,visits,$}=frame(t)
  $('#studio').dispatchEvent(new win.FocusEvent('focusin',{bubbles:true}))
  await reply(sample)
  await reply(report,reports()[0])
  assert.deepEqual(visits,['studio'])
})

for(const action of ['native','pointerdown','touchstart','wheel','keydown']){
  test('journal load respects the origin of a fragment scroll · '+action,async t=>{
    const {win,reports,reply,visits,$}=frame(t)
    $('#studio').focus()
    win.scrollY=284
    win.dispatchEvent(new win.Event('scroll'))
    if(action!=='native')$('#studio').dispatchEvent(new win.Event(action,{bubbles:true}))
    await reply(sample)
    await reply(report,reports()[0])
    assert.deepEqual(visits,action==='native'?['studio']:[],action)
  })
}

test('focus on a different control cancels the pending entry to Studio',async t=>{
  const {win,reports,reply,visits,$}=frame(t)
  $('a[href="#studio"]').dispatchEvent(new win.FocusEvent('focusin',{bubbles:true}))
  await reply(sample)
  await reply(report,reports()[0])
  assert.deepEqual(visits,[])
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
  const journal=$('#studio-journal').outerHTML
  assert.match($('#studio-heading').textContent,/Historial de turnos/)
  assert.match($('#studio-worker').textContent,/turnos no indican el estado actual del Worker de Cloudflare/)
  assert.doesNotMatch(journal,/prueba aparte|No hay un lector permanente|funciona por separado/)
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
  assert.equal($('#studio-journal').outerHTML,journal)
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
      assert.match(state.textContent,/Sin datos del lector/)
      assert.doesNotMatch($('#studio-worker').textContent,/disponible|detenido|prueba aparte/)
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
  // Keep the full billion seconds, including the remainder after hours and minutes.
  assert.match(rows[1].textContent,/Web.*277\.777\sh 46\smin 40\ss desde el alta.*1 oferta\s*$/s)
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

const timingText=node=>node.textContent.replaceAll('\u00a0',' ')

test('flow v1 keeps short ages and shows exact minutes and hours without inferring an attempt',async t=>{
  const {reply,all}=frame(t)
  const recent=[13512,13476,3600,61,60,59,0].map((seconds,i)=>({
    ...transition,seconds,at:instant(-36*i),phase:i===1?'checking':'mapped'
  }))
  await reply({...sample,recent})
  assert.deepEqual(all('#flow-recent .flow-seconds').map(timingText),
    ['3 h 45 min 12 s','3 h 44 min 36 s','1 h','1 min 1 s','1 min','59 s','0 s'].map(age=>age+' desde el alta'))
})

test('numbered flows time only the latest check for each interleaved submission and channel',async t=>{
  const {$,all,doc,history,reply,advance,reports,requests,visits}=frame(t)
  await reply(report,reports()[0])
  const step=(number,phase,ago,seconds,channel='inbox')=>({
    ...transition,at:instant(-ago),number,phase,seconds,channel,reason:'none'
  })
  const recent=[
    step(32,'mapped',0,13512),step(7,'review',1,136),step(32,'review',2,96,'catalog'),
    step(32,'publishing',4,13508),step(32,'checking',10,88,'catalog'),step(32,'branding',15,13497),
    step(32,'checking',36,13476),step(32,'checking',40,13472),step(7,'checking',61,76)
  ]
  const times=()=>all('#flow-recent .flow-seconds').map(timingText)
  for(const data of [{...sample,version:2},current,resumed]){
    if(data.version!==2)await advance(5000)
    await reply({...data,recent})
    assert.deepEqual(times().slice(0,3),[
      '36 s desde comprobación · 3 h 45 min 12 s desde el alta',
      '1 min desde comprobación · 2 min 16 s desde el alta',
      '8 s desde comprobación · 1 min 36 s desde el alta'
    ])
    assert.ok(times().slice(3).every(text=>!text.includes('comprobación')))
  }
  const first=$('#flow-recent li')
  history.focus()
  history.scrollTop=40
  await advance(5000)
  // The start has left the 16-row window, even though a previous poll saw it.
  const cut=[recent[0],...Array.from({length:15},(_,i)=>step(i+1,'received',i+1,0))]
  await reply({...resumed,at:instant(15),recent:cut})
  assert.equal(times()[0],'3 h 45 min 12 s desde el alta')
  assert.equal($('#flow-recent li'),first)
  assert.equal(doc.activeElement,history)
  assert.equal(history.scrollTop,40)
  assert.deepEqual(visits,['studio'])
  assert.deepEqual(requests.map(r=>r.path),['/status','/flow','/flow','/flow','/flow'])
})

test('a boundary or conflicting clocks suppress the attempt without hiding the total',async t=>{
  const {$,reply,advance,panel}=frame(t)
  const end={...current.recent[0],at:instant(0),seconds:120}
  const middle={...end,at:instant(-5),seconds:115}
  const check={...end,phase:'checking',at:instant(-36),seconds:84}
  const gaps=[[],[{...check,number:33}],[{...check,channel:'catalog'}],
    [{...check,seconds:121}],[{...check,seconds:85}],[{...check,seconds:0,at:instant(-120)}],
    [{...check,seconds:120,at:end.at}],[{...check,at:instant(-6)},check],
    [{...middle,phase:'publishing',seconds:50},check],
    ...['received','mapped','consolidated','review','empty','retry','excluded'].map(phase=>[{...middle,phase},check])]
  for(const [index,earlier] of gaps.entries()){
    if(index)await advance(5000)
    await reply({...resumed,at:instant(5*index),recent:[end,...earlier]})
    assert.equal(panel.dataset.state,'listening')
    assert.equal(timingText($('#flow-recent .flow-seconds')),'2 min desde el alta','case '+index)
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

test('flow v3 keeps public totals, Studio activity and source delivery on independent clocks',async t=>{
  const {$,all,reply,reports,panel,requests,button}=frame(t)
  await reply(report,reports()[0])
  const snapshot=$('#snapshot').outerHTML,journal=$('#studio-journal').outerHTML
  await reply(current)
  assert.equal(panel.dataset.state,'listening')
  assert.match($('#flow-recent').textContent,/Alta 32\s+En el mapa/)
  assert.deepEqual(all('#flow-counts dd').map(n=>n.textContent),['6','0','1','3','1','23'])
  assert.equal($('#flow-release').closest('[hidden]'),null)
  assert.match($('#flow-release h3').textContent,/Edición pública/)
  assert.equal($('#flow-release-total').textContent,'1.307 ofertas · 91 portales')
  assert.match($('#flow-release').textContent,/Incremento incluido.*19 ofertas · 3 portales/s)
  assert.equal($('#flow-built').dateTime,new Date(release.built).toISOString())
  assert.equal($('#flow-observed').dateTime,new Date(release.observed).toISOString())
  assert.match($('#flow-built').textContent,/20 dic.*18:10:32/)
  assert.match($('#flow-observed').textContent,/21 dic.*18:09:17/)
  assert.match($('#flow-observed').parentElement.textContent,/Último cotejo conjunto .*18:09:17/)
  assert.match($('#flow-release').textContent,/flujo.*puede incluir altas más recientes/)
  assert.equal($('#flow-handoff').closest('[hidden]'),null)
  assert.match($('#flow-handoff h3').textContent,/Entrega de fuentes al registro/)
  assert.equal($('#flow-handoff-state').textContent,'Lote enviado')
  assert.match($('#flow-handoff').textContent,/Cierre .*17:10:32/s)
  assert.equal($('#flow-cut').dateTime,new Date(handoff.cut).toISOString())
  assert.deepEqual(all('#flow-handoff dd').map(n=>n.textContent),['8','5','2'])
  assert.match($('#flow-handoff').textContent,/Web.*CLI.*Descubrimientos aparte.*buzón/s)
  assert.match($('#flow-handoff').textContent,/no confirma.*integración.*admisión/)
  assert.equal(all('#flow [aria-live],#flow [role="status"]').length,1)
  assert.equal(panel.querySelector('a,button,form,img,script,[style]'),null)
  assert.equal($('#snapshot').outerHTML,snapshot)
  assert.equal($('#studio-journal').outerHTML,journal)
  assert.deepEqual(requests.map(r=>r.path),['/status','/flow'])
  const live=panel.outerHTML
  button.click()
  await reply(null,reports()[1],503)
  assert.equal($('#status').dataset.state,'stale')
  assert.equal(panel.outerHTML,live)
})

test('flow v3 distinguishes a missing cut from an empty delivery, then retires both on downgrade',async t=>{
  const {$,all,reply,advance,panel}=frame(t)
  const max=1e9
  await reply({...current,handoff:null,release:{observed:instant(0),built:instant(0),postings:1,boards:1,added:1,sources:1}})
  assert.equal(panel.dataset.state,'listening')
  assert.equal($('#flow-release-total').textContent,'1 oferta · 1 portal')
  assert.equal($('#flow-release-added').textContent,'1 oferta · 1 portal')
  assert.equal($('#flow-handoff').hidden,true)
  const tick=async data=>{
    await advance(5000)
    await reply({...data,at:instant((Date.now()-start)/1000)})
    assert.equal(panel.dataset.state,'listening')
  }
  await tick({...current,release:null,handoff:{...handoff,status:'empty',forms:0,discoveries:0,waiting:max}})
  assert.equal($('#flow-release').hidden,true)
  assert.equal($('#flow-release-total').textContent,'')
  assert.equal($('#flow-release-added').textContent,'')
  assert.equal($('#flow-release [datetime]'),null)
  assert.equal($('#flow-handoff-state').textContent,'Sin envíos')
  assert.deepEqual(all('#flow-handoff dd').map(n=>n.textContent),['0','0','1.000.000.000'])
  await tick({...current,release:{...release,added:0,sources:0},handoff:{...handoff,status:'check'}})
  assert.equal($('#flow-release-added').textContent,'0 ofertas · 0 portales')
  assert.equal($('#flow-handoff-state').textContent,'Envío por verificar')
  for(const data of [{...current,release:null,handoff:null},{...sample,version:2,recent:current.recent},sample]){
    await tick(current)
    await tick(data)
    assert.equal($('#flow-context').hidden,true)
    assert.equal($('#flow-context [datetime]'),null)
    assert.equal($('#flow-handoff-state').textContent,'')
    assert.ok(all('#flow-handoff dd').every(n=>!n.textContent))
    assert.doesNotMatch($('#flow-context').textContent,/\d/)
    assert.equal($('#flow-postings').textContent,'23')
  }
})

test('flow v3 rejects partial, inconsistent or private observations before showing any evidence',async t=>{
  const {reply,advance,reports,panel,$,all}=frame(t)
  await reply(report,reports()[0])
  await reply(current)
  const snapshot=$('#snapshot').outerHTML
  const item=current.recent[0]
  const invalid=[
    {...current,version:'3'},{...current,version:4},{...current,version:2},{...current,url:'private'},
    {...current,counts:{...current.counts,boards:91}},{...current,recent:[transition]},
    {...current,recent:[{...item,number:0}]},{...current,recent:[{...item,reason:'private'}]},
    {...current,recent:[{...item,receipt:'private'}]}
  ]
  for(const key of Object.keys(current)){
    const partial={...current}
    delete partial[key]
    invalid.push(partial)
  }
  for(const [name,fields] of [['release',['postings','boards','added','sources']],['handoff',['forms','discoveries','waiting']]]){
    const valid=current[name]
    const add=value=>invalid.push({...current,[name]:value})
    for(const value of [false,0,undefined,[],'private',{...valid,link:'private'}])add(value)
    for(const key of Object.keys(valid)){
      const partial={...valid}
      delete partial[key]
      add(partial)
    }
    for(const field of fields){
      for(const value of [-1,0.5,1e9+1,NaN,Infinity,'1',true,null,[1]])add({...valid,[field]:value})
    }
    for(const field of name==='release'?['observed','built']:['cut']){
      for(const value of [instant(1),'2026-02-29T00:00:00Z','2026-12-20T01:00:00.000Z',
        '2026-12-20T01:00:00+00:00',null,0])add({...valid,[field]:value})
    }
  }
  for(const patch of [{built:instant(-74)},{postings:0,added:0,sources:0},{boards:0,added:0,sources:0},
    {added:0},{sources:0},{added:2},{added:1308},{sources:92,added:100}]){
    invalid.push({...current,release:{...release,...patch}})
  }
  for(const status of ['sent ','SENT','constructor','__proto__','<img src=private>',false,['check'],null]){
    invalid.push({...current,handoff:{...handoff,status}})
  }
  for(const [forms,discoveries] of [[1,0],[0,1]]){
    invalid.push({...current,handoff:{...handoff,status:'empty',forms,discoveries}})
  }
  for(const [i,value] of invalid.entries()){
    await advance(5000)
    await reply(value)
    assert.equal(panel.dataset.state,'invalid','case '+i)
    assert.equal($('#flow-context').hidden,true)
    assert.equal(panel.querySelector('li,img,[datetime]'),null)
    assert.ok(all('#flow dd').every(n=>!n.textContent))
    assert.doesNotMatch(panel.outerHTML,/private|1\.307|Lote enviado/)
  }
  assert.equal($('#snapshot').outerHTML,snapshot)
  await advance(5000)
  const at=instant((Date.now()-start)/1000)
  await reply({...current,at,release:{...release,built:at,observed:at},handoff:{...handoff,cut:at}})
  assert.equal(panel.dataset.state,'listening')
  assert.equal($('#flow-context').hidden,false)
  assert.equal($('#flow-handoff-state').textContent,'Lote enviado')
})

test('flow v3 ticks touch only changed fields and retire old evidence after a failed resume',async t=>{
  const {win,doc,$,panel,history,reply,advance,reports,visibility,navigate,flows}=frame(t)
  await reply(report,reports()[0])
  await reply(current)
  history.focus()
  history.scrollTop=30
  const journal=$('#studio-journal').outerHTML,updates=[]
  const observer=new win.MutationObserver(records=>updates.push(...records))
  observer.observe(panel,{subtree:true,characterData:true,childList:true,attributes:true})
  const tick=async(data,ids)=>{
    await advance(5000)
    await reply(data)
    assert.deepEqual(new Set(updates.splice(0).map(record=>record.target.closest('[id]').id)),new Set(ids))
    assert.equal(doc.activeElement,history)
    assert.equal(history.scrollTop,30)
  }
  await tick(current,[])
  await tick({...current,at:instant(10)},['flow-at'])
  const updated={...current,at:instant(15),release:{...release,observed:instant(14)}}
  await tick(updated,['flow-at','flow-observed'])
  await tick({...updated,at:instant(20),handoff:{...handoff,status:'check'}},['flow-at','flow-handoff-state'])
  observer.disconnect()
  visibility('hidden')
  await advance(40001)
  visibility('visible')
  assert.equal(panel.dataset.state,'stale')
  assert.equal($('#flow-handoff-state').textContent,'Envío por verificar')
  assert.equal($('#flow-observed').dateTime,new Date(updated.release.observed).toISOString())
  flows().at(-1).reject(Error('private'))
  await flush()
  assert.equal(panel.dataset.state,'error')
  assert.equal($('#flow-context').hidden,true)
  assert.doesNotMatch($('#flow-context').textContent,/\d|por verificar|private/)
  await advance(5000)
  await reply(current)
  assert.equal(panel.dataset.state,'invalid')
  assert.equal($('#flow-context [datetime]'),null)
  await advance(5000)
  await reply({...current,at:instant(70)})
  assert.equal($('#flow-context').hidden,false)
  navigate('#incidents')
  assert.equal(panel.hidden,true)
  assert.equal($('#flow-context [datetime]'),null)
  assert.equal($('#studio-journal').outerHTML,journal)
})

test('flow v4 shows previously counted receipts without changing the map, release or delivery',async t=>{
  const {$,all,reports,reply,advance,panel}=frame(t)
  await reply(report,reports()[0])
  await reply(current)
  const untouched=['#snapshot','#flow-counts','#flow-recent','#flow-context','#studio-journal']
  const content=()=>untouched.map(selector=>$(selector).outerHTML)
  const previous=content()
  await advance(5000)
  await reply(resumed)
  assert.equal(panel.dataset.state,'listening')
  const group=$('#flow-recovery')
  assert.equal(group.closest('[hidden]'),null)
  assert.equal(group.getAttribute('role'),'group')
  assert.match($('#'+group.getAttribute('aria-labelledby')).textContent,/Envíos previos retenidos por cupo/)
  const note=$('#'+group.getAttribute('aria-describedby'))
  assert.match(note.textContent,/5 recibos ya incluidos en el total/)
  assert.match(note.textContent,/reintentos sin publicar figuran en revisión/)
  assert.deepEqual(all('#flow-recovery dt').map(n=>n.textContent),['Pendientes','Procesando','En Map','En revisión'])
  assert.deepEqual(all('#flow-recovery dd').map(n=>n.textContent),['2','1','1','1'])
  assert.equal($('#flow-recovery-mode').textContent,'En curso')
  assert.equal(all('#flow [aria-live],#flow [role="status"]').length,1)
  assert.equal(group.querySelector('button,a,input,[tabindex],[style]'),null)
  assert.deepEqual(content(),previous)
  for(const [mode,label] of [['waiting','En espera'],['paused','En pausa'],['done','Lote finalizado']]){
    await advance(5000)
    const item={total:1,waiting:mode==='done'?0:1,running:0,mapped:0,held:mode==='done'?1:0,mode}
    await reply({...resumed,recovery:item})
    assert.equal($('#flow-recovery-mode').textContent,label)
    assert.match(note.textContent,/1 recibo ya incluido en el total/)
    assert.deepEqual(content(),previous)
  }
  assert.deepEqual(all('#flow-recovery dd').map(n=>n.textContent),['0','0','0','1'])
  assert.doesNotMatch(group.textContent,/nuevas empresas|publicados|recuperados|112/i)
})

test('flow v4 rejects a malformed subset and never attaches it to earlier editions',async t=>{
  const {reply,advance,reports,panel,$}=frame(t)
  await reply(report,reports()[0])
  await reply(resumed)
  const bad=[null,[],undefined,{...recovery,host:'private'},{...recovery,mode:'done'},
    {...recovery,mode:'constructor'},{...recovery,mode:['active']},{...recovery,mode:'<img src=private>'},
    {...recovery,waiting:0,running:0,total:2},{...recovery,total:6},{...recovery,total:7,waiting:4},
    {...recovery,mapped:0.5,running:1.5},{...recovery,waiting:-1,held:4},
    {mode:'done',total:0,waiting:0,running:0,mapped:0,held:0}]
  for(const key of Object.keys(recovery)){
    const partial={...recovery}
    delete partial[key]
    bad.push(partial,{...recovery,[key]:null},{...recovery,[key]:'1'})
  }
  const invalid=[{...current,version:4},{...resumed,version:5},{...resumed,version:'4'},
    {...resumed,release:undefined},{...resumed,handoff:{...handoff,id:'private'}},
    {...resumed,recent:[transition]},{...resumed,receipt:'private'},
    {...sample,recovery},{...sample,version:2,recent:current.recent,recovery},{...current,recovery},
    ...bad.map(recovery=>({...resumed,recovery}))]
  for(const [i,data] of invalid.entries()){
    await advance(5000)
    await reply(data)
    assert.equal(panel.dataset.state,'invalid','case '+i)
    assert.equal($('#flow-recovery').hidden,true)
    assert.doesNotMatch($('#flow-recovery').textContent,/\d|En curso/)
    assert.equal(panel.querySelector('li,img,[datetime]'),null)
    assert.doesNotMatch(panel.outerHTML,/private/)
    assert.equal($('#status').dataset.state,'ready')
  }
  await advance(5000)
  const max=1e9
  await reply({...resumed,at:instant((Date.now()-start)/1000),release:null,handoff:null,
    counts:{...sample.counts,received:max},recovery:{...recovery,total:max,waiting:max-3}})
  assert.equal(panel.dataset.state,'listening')
  assert.equal($('#flow-context').hidden,true)
  assert.match($('#flow-recovery').textContent,/1\.000\.000\.000 recibos/)
})

test('flow v4 updates only changed values, marks stale progress and clears it on downgrade or exit',async t=>{
  const {win,doc,$,panel,history,reply,advance,reports,visibility,navigate,visits}=frame(t)
  await reply(report,reports()[0])
  await reply(resumed)
  const group=$('#flow-recovery'),link=$('a[href="#studio"]'),summary=$('#studio-others summary')
  summary.click()
  history.focus()
  history.scrollTop=30
  const updates=[]
  const observer=new win.MutationObserver(records=>updates.push(...records))
  observer.observe(panel,{subtree:true,characterData:true,childList:true,attributes:true})
  await advance(5000)
  await reply(resumed)
  assert.equal(updates.length,0)
  await advance(5000)
  await reply({...resumed,recovery:{...recovery,running:0,mapped:2}})
  assert.deepEqual(updates.map(record=>record.target.id).sort(),['flow-recovery-mapped','flow-recovery-running'])
  observer.disconnect()
  assert.equal(doc.activeElement,history)
  assert.equal(history.scrollTop,30)
  assert.equal($('#studio-others').open,true)
  summary.focus()
  visibility('hidden')
  await advance(40001)
  visibility('visible')
  assert.equal(panel.dataset.state,'stale')
  assert.equal($('#flow-recovery-mode').textContent,'Último estado · En curso')
  const cleared=()=>{
    assert.equal(group.hidden,true)
    assert.doesNotMatch(group.textContent,/\d|En curso|Último estado/)
  }
  await reply(null,undefined,503)
  cleared()
  const tick=async data=>{
    await advance(5000)
    await reply({...data,at:instant(Math.floor((Date.now()-start)/1000))})
    assert.equal(panel.dataset.state,'listening')
    assert.equal(doc.activeElement,summary)
  }
  for(const previous of [current,{...sample,version:2,recent:current.recent},sample]){
    await tick(resumed)
    assert.equal(group.hidden,false)
    await tick(previous)
    cleared()
  }
  await tick(resumed)
  assert.equal($('a[href="#studio"]'),link)
  assert.equal(win.location.hash,'#studio')
  assert.deepEqual(visits,['studio'])
  navigate('#incidents')
  cleared()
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

async function flowLayout(){
  const {loadHTMLEngine}=await import('@open-pencil/html-engine')
  const engine=await loadHTMLEngine(),css=source('css')
  engine.addFont(engine.decodeFont(readFileSync(new URL('../public/fonts/Inter-latin.woff2',import.meta.url))),'Inter')
  return (body,width,zoom)=>{
    const markup='<!doctype html><html lang="es"><head><style>'+css+':root{font-size:'+zoom+'%}</style></head>'+
      body+'</html>'
    return engine.layoutSync(markup,{viewport:{width,height:568}}).nodes
  }
}

test('a longer Madrid date does not move the start time or history at midnight',async t=>{
  const {$,reply,advance}=frame(t)
  const before='2026-09-09T21:59:59Z',after='2026-09-09T22:00:04Z'
  t.mock.timers.setTime(Date.parse(before))
  const data={...current,started:before,at:before,release:null,handoff:null,recent:[{...current.recent[0],at:before}]}
  await reply(data)
  const copy=()=>'<body><main class="wrap">'+$('#studio').outerHTML+'</main></body>'
  const first=copy()
  assert.match($('#flow-at').textContent,/9 sept.*23:59:59/)
  await advance(5000)
  await reply({...data,at:after})
  const second=copy()
  assert.match($('#flow-at').textContent,/10 sept.*00:00:04/)
  const layout=await flowLayout()
  for(const [width,zoom] of [[320,100],[400,200],[610,200],[1024,100],[1366,200]]){
    const boxes=body=>{
      const nodes=layout(body,width,zoom)
      return ['flow-started','flow-counts','flow-history'].map(id=>nodes.find(n=>n.attrs?.id===id).box)
    }
    assert.deepEqual(boxes(second),boxes(first))
  }
})

for(const seconds of [13512,1e9])test('a late check stays in view on a phone after '+seconds+' s',async t=>{
  const {$,reply}=frame(t)
  const end={...current.recent[0],at:instant(-54),number:1e9,phase:'review',reason:'operator',seconds,jobs:1e9}
  const other=Array.from({length:14},(_,i)=>({...current.recent[0],number:i+1,at:instant(-55-i)}))
  const check={...end,at:instant(-90),phase:'checking',reason:'none',seconds:end.seconds-36}
  // The start is just inside the window, under a two-line stale heartbeat warning.
  await reply({...resumed,at:instant(-50),recent:[end,...other,check]})
  assert.match(timingText($('.flow-seconds')),/^36 s desde comprobación · /)
  const layout=await flowLayout(),body='<body><main class="wrap">'+$('#studio').outerHTML+'</main></body>'
  for(const width of [320,375,1024,1025])for(const zoom of [100,200]){
    const nodes=layout(body,width,zoom)
    const [x,y,w]=nodes.find(n=>n.attrs?.id==='studio').box
    const times=nodes.find(n=>n.attrs?.class?.split(' ').includes('flow-seconds')),row=nodes[times.parent]
    for(const line of times.lines){
      assert.ok(line.x>=x-1&&line.x+line.width<=x+w+1)
      assert.doesNotMatch(line.runs.map(run=>run.text).join('').trim(),/^(h|min|s)\b/)
    }
    const bottom=row.box[1]+row.box[3]
    assert.ok(times.box[1]+times.box[3]<=bottom)
    if(width===320&&zoom===100)assert.ok(bottom-y+16<=568)
  }
})

for(const version of [1,2,3,4])test('flow v'+version+' fits a phone and reflows the full history with enlarged type',async t=>{
  const {doc,reply,reports}=frame(t)
  await reply(report,reports()[0])
  const max=1e9,counts={received:max,pending:max,review:max,map:max,mcp:max,postings:max}
  const step=version===1?{phase:'branding'}:{phase:'review',number:max,reason:'operator'}
  const recent=Array.from({length:16},(_,i)=>({...transition,at:instant(-54-i),...step,seconds:max,jobs:max}))
  const context=version>=3?{
    release:{...release,postings:max,boards:max,added:max,sources:max},
    handoff:{...handoff,status:'check',forms:max,discoveries:max,waiting:max}
  }:{}
  if(version===4)context.recovery={total:max,waiting:max/4,running:max/4,mapped:max/4,held:max/4,mode:'paused'}
  await reply({...sample,version,at:instant(-50),counts,recent,...context})
  const layout=await flowLayout(),body=doc.body.cloneNode(true)
  body.querySelectorAll('noscript,template').forEach(n=>n.remove())
  const bottom=node=>node.box[1]+node.box[3]
  for(const width of [320,375,480,1024,1025,1366])for(const zoom of [100,200]){
    const nodes=layout(body.outerHTML,width,zoom)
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
    assert.equal(labels.length,version>=2?16:0)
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
    assert.equal(rows.filter(n=>n.tag==='dd'&&n.lines.length===1).length,version===4?13:version===3?9:6)
    if(version===4){
      const group=byId('flow-recovery')
      assert.ok(bottom(byId('flow-history'))<=group.box[1])
      assert.ok(bottom(group)<=byId('flow-context').box[1])
      if(width<=480&&zoom===100){
        assert.equal(byId('flow-recovery-waiting').box[1],byId('flow-recovery-running').box[1])
        assert.equal(byId('flow-recovery-mapped').box[1],byId('flow-recovery-held').box[1])
        assert.ok(bottom(byId('flow-recovery-waiting'))<=byId('flow-recovery-mapped').box[1])
      }
    }else assert.equal(byId('flow-recovery'),undefined)
    if(version>=3){
      const release=byId('flow-release'),handoff=byId('flow-handoff')
      assert.ok(bottom(byId('flow-history'))<=release.box[1])
      assert.ok(bottom(byId('flow-history'))<=handoff.box[1])
      assert.ok(bottom(handoff)<=bottom(flow))
      if(width<=375)assert.ok(bottom(release)<=handoff.box[1])
      if(width>=1024&&zoom===100)assert.ok(release.box[0]+release.box[2]<=handoff.box[0])
    }else assert.equal(byId('flow-context'),undefined)
    if(width===320&&zoom===100)assert.ok(bottom(events[0])-y+16<=568,'First change ends at '+(bottom(events[0])-y+16))
    for(const node of rows){
      const [left,,span]=node.box
      assert.ok(left>=x&&left+span<=x+w,(node.attrs?.id||node.tag)+' overflow at '+width+' / '+zoom)
      for(const line of node.lines??[])assert.ok(line.x>=x-1&&line.x+line.width<=x+w+1)
    }
  }
})
