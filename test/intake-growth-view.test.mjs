import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {setImmediate as flush} from 'node:timers/promises'
import {JSDOM} from 'jsdom'
import {watchGrowth} from '../intake/dashboard/growth.mjs'

const source=ext=>readFileSync(new URL('../intake/dashboard/growth.'+ext,import.meta.url),'utf8')
const html=source('html')
const sample={
  observed:'2026-01-03T08:05:06.789Z',target:3500000,sameEdition:false,
  map:{built:'2026-01-01T23:30:25Z',listed:2600001,uniqueUrls:2592001},
  mcp:{built:'2026-01-02T23:45:50Z',listed:2400000,uniqueUrls:2378456},
  previous:{built:'2026-01-01T23:45:50Z',listed:2380000},
  gains:35000,losses:15000,top200:920000,
  leads:{considered:1501,matched:28,newAccounts:9,pendingProof:103},
  providers:[
    {ats:'smartrecruiters',listed:826000,sources:3800,p50:26,p90:120,large:3},
    {ats:'workday',listed:812000,sources:2300,p50:42,p90:304,large:18},
    {ats:'oraclecloud',listed:762000,sources:1400,p50:102,p90:701,large:3}
  ]
}

function frame(t){
  const {window:w}=new JSDOM(html,{pretendToBeVisual:true})
  const doc=w.document,$=s=>doc.querySelector(s),all=s=>[...doc.querySelectorAll(s)]
  const requests=[],timers=new Map()
  let id=0
  w.setTimeout=(fn,ms)=>{
    timers.set(++id,{fn,ms})
    return id
  }
  w.clearTimeout=key=>timers.delete(key)
  w.setInterval=()=>assert.fail('automatic polling')
  watchGrowth(doc,(path,options)=>{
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

test('one local GET on load, an accessible manual refresh and no background reads or inline code',async t=>{
  const {doc,$,all,requests,timers,reply,button,status,snapshot}=frame(t)
  assert.equal(doc.documentElement.lang,'es')
  assert.deepEqual(all('[src],[href]').map(n=>n.getAttribute('src')??n.getAttribute('href')),
    ['/favicon.png','/growth.css','/growth.mjs'])
  assert.equal($('script').type,'module')
  assert.equal($('a,form,iframe,img,style,[style],script:not([src])'),null)
  assert.ok(all('*').every(n=>n.getAttributeNames().every(key=>!key.startsWith('on'))))
  assert.doesNotMatch(source('css'),/url\s*\(|@import/i)
  assert.doesNotMatch(source('mjs'),/https?:\/\/|innerHTML|localStorage|sessionStorage|setInterval|sendBeacon/)
  assert.equal(status.getAttribute('role'),'status')
  assert.equal(status.getAttribute('aria-atomic'),'true')
  assert.equal(status.dataset.state,'loading')
  assert.equal(snapshot.hidden,true)
  assert.equal($('#observed').hasAttribute('datetime'),false)
  assert.equal(button.type,'button')
  assert.equal(button.getAttribute('aria-disabled'),'true')
  button.focus()
  button.click()
  assert.equal(requests.length,1)
  await reply(sample)
  assert.equal(button.getAttribute('aria-disabled'),'false')
  assert.equal(timers.size,0)
  doc.dispatchEvent(new doc.defaultView.Event('visibilitychange'))
  doc.defaultView.dispatchEvent(new doc.defaultView.Event('pageshow'))
  assert.equal(requests.length,1)
  button.click()
  button.click()
  assert.equal(requests.length,2)
  assert.equal(snapshot.hidden,false)
  assert.match(status.textContent,/Actualizando.*Última muestra/)
  await reply(sample)
  for(const {path,options} of requests){
    const {method,cache,mode,credentials,redirect,referrerPolicy,body}=options
    assert.deepEqual([path,method,cache,mode,credentials,redirect,referrerPolicy,body],
      ['/status','GET','no-store','same-origin','omit','error','no-referrer',undefined])
  }
  assert.equal(doc.activeElement,button)
  assert.equal(timers.size,0)
  for(const section of all('section'))assert.equal(section.getAttribute('aria-labelledby'),section.querySelector('h2').id)
})

test('different editions use only MCP volume for the gap and keep both dates and URL counts distinct',async t=>{
  const {$,reply,status,snapshot}=frame(t)
  await reply(sample)
  assert.equal(status.dataset.state,'ready')
  assert.equal(snapshot.hidden,false)
  assert.equal($('#observed').dateTime,sample.observed)
  assert.match(status.textContent,/3 ene.*2026.*09:05:06.*Madrid/)
  assert.match($('#mcp-built').textContent,/3 ene.*2026.*00:45:50/)
  assert.match($('#map-built').textContent,/2 ene.*2026.*00:30:25/)
  assert.equal($('#edition').textContent,'Ediciones distintas')
  assert.match($('#gap-title').textContent,/MCP/)
  assert.equal($('#gap').textContent,'1.100.000')
  assert.equal($('#target').textContent,'3.500.000')
  assert.equal($('#mcp-listed').textContent,'2.400.000')
  assert.equal($('#mcp-unique').textContent,'2.378.456')
  assert.equal($('#map-listed').textContent,'2.600.001')
  assert.equal($('#map-unique').textContent,'2.592.001')
  assert.match($('.catalogs .note').textContent,/enlace.*ofertas distintas/i)
  assert.match($('#qualification').textContent,/edición común.*únicas/i)
})

test('the volume threshold never certifies unique jobs, even with aligned editions or different URLs',async t=>{
  const {$,button,reply,status}=frame(t)
  for(const [sameEdition,listed,uniqueUrls] of [
    [true,3499999,3400000],[true,3500000,3500000],[true,3500001,3300000],[false,3500000,3480000]
  ]){
    const mcp={...sample.mcp,listed,uniqueUrls}
    button.click()
    await reply({...sample,mcp,map:sameEdition?mcp:sample.map,sameEdition,gains:listed-sample.previous.listed,losses:0})
    assert.equal(status.dataset.state,'ready')
    assert.equal($('#edition').textContent,sameEdition?'Misma edición':'Ediciones distintas')
    assert.match($('#gap-title').textContent,sameEdition?/ambos buscadores/:/MCP/)
    assert.match($('#qualification').textContent,sameEdition?/comprobar que cada oferta sea única/:/edición común/)
    assert.equal($('#gap').textContent,listed<sample.target?'1':'0')
    if(listed>=sample.target)assert.match($('#qualification').textContent,/sin verificar.*única/)
    assert.doesNotMatch($('.goal').textContent,/lograd[ao]|cumplid[ao]|alcanzad[ao]/i)
  }
})

test('Madrid switches to summer time between two cuts and negative changes refer to source volume',async t=>{
  const {$,reply}=frame(t)
  await reply({...sample,observed:'2026-03-29T01:03:00.000Z',
    mcp:{...sample.mcp,built:'2026-03-29T01:00:00Z'},previous:{built:'2026-03-29T00:59:59Z',listed:2415000},
    gains:2100,losses:17100})
  assert.match($('#previous-built').textContent,/29 mar.*01:59:59/)
  assert.match($('#mcp-built').textContent,/29 mar.*03:00:00/)
  assert.equal($('#previous-listed').textContent,'2.415.000')
  assert.deepEqual(['net','gains','losses'].map(id=>$('#'+id).textContent),['−15.000','+2.100','−17.100'])
  assert.match($('.changes').textContent,/volumen por fuente.*altas ni bajas individuales/)
  assert.equal($('#top200').textContent,'920.000')
  assert.match($('.top').textContent,/200 fuentes.*ya incluidas/)
})

test('directory counts stay separate, including independent proof leads, and disappear when omitted',async t=>{
  const {$,button,reply}=frame(t)
  await reply(sample)
  const totals=()=>['considered','matched','new-accounts','pending-proof'].map(id=>$('#'+id).textContent)
  assert.equal($('#leads').hidden,false)
  assert.deepEqual(totals(),['1.501','28','9','103'])
  assert.match($('#leads').textContent,/Posibles cuentas nuevas de Workday y Oracle/)
  assert.match($('#leads').textContent,/aparte de los candidatos.*Ninguna.*se suma/)
  const {leads,...without}=sample
  button.click()
  await reply(without)
  assert.equal($('#leads').hidden,true)
  assert.deepEqual(totals(),['','','',''])
  button.click()
  await reply({...without,leads:Object.fromEntries(Object.keys(leads).map(key=>[key,0]))})
  assert.equal($('#leads').hidden,false)
  assert.deepEqual(totals(),['0','0','0','0'])
  assert.equal($('#gap').textContent,'1.100.000')
  assert.equal($('#net').textContent,'+20.000')
})

test('systems rank by large sources then active volume, with row and column names at either width',async t=>{
  const {$,all,button,reply}=frame(t)
  await reply(sample)
  assert.match($('#explanation').textContent,/5\.000 ofertas o más.*mediana.*percentil 90/)
  assert.equal($('th[aria-sort="descending"]').textContent,'Fuentes grandes')
  assert.deepEqual(all('tbody th[scope="row"]').map(n=>n.textContent),['Workday','SmartRecruiters','Oracle Cloud'])
  const columns=all('thead th[scope="col"]').slice(1).map(n=>n.textContent)
  assert.deepEqual(columns,['Fuentes grandes','Fuentes totales','Ofertas activas','Mediana (P50)','P90'])
  const cells=all('tbody tr:first-child td')
  assert.deepEqual(cells.map(n=>n.lastChild.textContent),['18','2.300','812.000','42','304'])
  assert.deepEqual(cells.map(n=>n.querySelector('span[aria-hidden="true"]').textContent),columns)
  const brands=['successfactors','pageup','adp','icims']
  const providers=Array.from({length:40},(_,i)=>({
    ats:brands[i]??'system-'+(40-i),listed:60000,sources:800,p50:12.5,p90:40,large:1
  }))
  button.click()
  await reply({...sample,providers})
  assert.equal(all('tbody tr').length,40)
  assert.deepEqual(all('tbody th').slice(0,5).map(n=>n.textContent),
    ['ADP','iCIMS','PageUp','SAP SuccessFactors','System 1'])
  assert.equal($('tbody td:nth-child(5)').lastChild.textContent,'12,5')
  assert.equal($('#empty').hidden,true)
})

test('a valid empty catalog distinguishes zero from an unavailable breakdown',async t=>{
  const {$,reply,button,status}=frame(t)
  const empty={...sample.mcp,listed:0,uniqueUrls:0}
  await reply({...sample,mcp:empty,map:empty,sameEdition:true,previous:{...sample.previous,listed:0},
    gains:0,losses:0,top200:0,providers:[]})
  assert.equal(status.dataset.state,'ready')
  assert.equal($('#gap').textContent,'3.500.000')
  for(const id of ['net','losses','gains','mcp-listed','map-unique','top200'])assert.equal($('#'+id).textContent,'0')
  assert.equal($('#breakdown').hidden,true)
  assert.equal($('#providers').childElementCount,0)
  assert.equal($('#empty').hidden,false)
  button.click()
  await reply(sample)
  assert.equal($('#breakdown').hidden,false)
  assert.equal($('#empty').hidden,true)
})

test('a first failure reveals neither counters nor internal errors, and a manual retry recovers',async t=>{
  const {$,doc,requests,button,status,snapshot,reply,timers}=frame(t)
  requests[0].reject(Error('private diagnostic'))
  await flush()
  assert.equal(status.dataset.state,'error')
  assert.match(status.textContent,/Vuelve a intentarlo/)
  assert.equal(button.getAttribute('aria-disabled'),'false')
  assert.equal(snapshot.hidden,true)
  assert.equal($('#observation').hidden,true)
  assert.equal($('#gap').textContent,'')
  assert.equal(timers.size,0)
  button.click()
  assert.equal(status.dataset.state,'loading')
  await reply({...sample,detail:'private diagnostic'})
  assert.equal(status.dataset.state,'ready')
  assert.equal(snapshot.hidden,false)
  assert.doesNotMatch(doc.body.outerHTML,/private diagnostic/)
})

test('failed or older updates explicitly retain the last complete observation until a new one arrives',async t=>{
  const {$,requests,button,status,snapshot,reply,timers}=frame(t)
  await reply(sample)
  const saved=snapshot.innerHTML
  const next={...sample,observed:'2026-01-03T08:15:00Z',providers:[],top200:890000}
  const responses=[
    {ok:false,json:async()=>next},
    {ok:true,json:async()=>{throw SyntaxError('private diagnostic')}},
    {ok:true,json:async()=>({...next,observed:'2026-01-03T08:05:06.788Z'})},
    {ok:true,json:async()=>({...next,providers:[{...sample.providers[0],p90:null}]})}
  ]
  for(const response of responses){
    button.click()
    assert.equal(status.dataset.state,'loading')
    assert.match(status.textContent,/Última muestra/)
    requests.at(-1).resolve(response)
    await flush()
    assert.equal(status.dataset.state,'stale')
    assert.match(status.textContent,/Datos desactualizados.*Última muestra.*09:05:06/s)
    assert.doesNotMatch(status.textContent,/private diagnostic/)
    assert.equal($('#observed').dateTime,sample.observed)
    assert.equal(snapshot.hidden,false)
    assert.equal(snapshot.innerHTML,saved)
    assert.equal(timers.size,0)
  }
  button.click()
  await reply(next)
  assert.equal(status.dataset.state,'ready')
  assert.doesNotMatch(status.textContent,/desactualizados/)
  assert.equal($('#observed').dateTime,'2026-01-03T08:15:00.000Z')
  assert.equal($('#top200').textContent,'890.000')
  assert.equal($('#providers').childElementCount,0)
})

test('a stalled body times out once and cannot overwrite a manual retry even if it resolves late',async t=>{
  const {$,requests,timers,reply,button,status}=frame(t)
  const body=Promise.withResolvers()
  requests[0].resolve({ok:true,json:()=>body.promise})
  await flush()
  const [{fn,ms}]=timers.values()
  assert.equal(ms,10000)
  fn()
  assert.equal(requests[0].options.signal.aborted,true)
  assert.equal(status.dataset.state,'error')
  assert.equal(requests.length,1)
  assert.equal(timers.size,0)
  button.click()
  await reply(sample)
  body.resolve({...sample,observed:'2026-01-04T08:05:06Z',providers:[]})
  await flush()
  assert.equal(status.dataset.state,'ready')
  assert.equal($('#observed').dateTime,sample.observed)
  assert.equal($('#providers').childElementCount,3)
  assert.equal(requests.length,2)
  assert.equal(timers.size,0)
})

test('missing fields, invalid cuts and malformed rows do not become a partial dashboard',async t=>{
  const {doc,button,reply,status,snapshot}=frame(t)
  const row=sample.providers[0]
  const invalid=[
    null,[],{},...Object.keys(sample).filter(k=>k!=='leads').map(key=>{
      const copy={...sample}
      delete copy[key]
      return copy
    }),
    ...[
      {sameEdition:'false'},{sameEdition:true},{target:0},{gains:35001},{losses:-1},{top200:2400001},
      {observed:'2026-02-29T00:00:00Z'},{observed:'2026-01-03T08:00:00'},
      {previous:{...sample.previous,built:sample.mcp.built}},{map:{...sample.map,built:'2027-01-01T00:00:00Z'}},
      {mcp:{...sample.mcp,uniqueUrls:2400001}},{leads:null},{leads:{...sample.leads,newAccounts:1.2}},
      {leads:{...sample.leads,matched:1502}},{leads:{...sample.leads,pendingProof:Number.MAX_SAFE_INTEGER+1}},
      {providers:{}},{providers:[null]},{providers:[row,row]},
      {providers:Array.from({length:41},(_,i)=>({...row,ats:'system-'+i}))},
      ...[{ats:'<i>private diagnostic</i>'},{large:row.sources+1},{sources:'1'},{p50:400},{p90:Infinity}]
        .map(fields=>({providers:[{...row,...fields}]}))
    ].map(fields=>({...sample,...fields}))
  ]
  for(const value of invalid){
    button.click()
    await reply(value)
    assert.equal(status.dataset.state,'error')
    assert.equal(snapshot.hidden,true)
    assert.equal(button.getAttribute('aria-disabled'),'false')
  }
  assert.doesNotMatch(doc.body.outerHTML,/private diagnostic/)
})

test('the first view, refresh target and system cells fit at 320px, layout boundaries and larger text sizes',async t=>{
  const {doc,button,reply}=frame(t)
  const {loadHTMLEngine}=await import('@open-pencil/html-engine')
  const engine=await loadHTMLEngine()
  engine.addFont(engine.decodeFont(readFileSync(new URL('../public/fonts/Inter-latin.woff2',import.meta.url))),'Inter')
  const css=source('css')
  function layout(width,zoom=100){
    // Measure the rendered body offline without requesting the page's assets.
    const body=doc.body.cloneNode(true)
    body.querySelector('noscript').remove()
    const markup='<!doctype html><html lang="es"><head><style>'+css+':root{font-size:'+zoom+'%}</style></head>'+
      body.outerHTML+'</html>'
    const {nodes}=engine.layoutSync(markup,{viewport:{width,height:568}})
    const visible=nodes.filter(n=>n.box&&n.box[2]&&n.box[3])
    return {nodes,visible,byId:id=>visible.find(n=>n.attrs?.id===id)}
  }
  const widths=[320,375,640,641,768,769,800,801,912,913,1280]
  function firstScreen({byId}){
    for(const id of ['gap','qualification','edition','mcp-listed','mcp-unique']){
      const [,top,,height]=byId(id).box
      assert.ok(top+height<=568,id)
    }
  }
  const targets=()=>[320,641,801].map(width=>layout(width).byId('refresh').box)
  const initial=targets()
  await reply(sample)
  assert.deepEqual(targets(),initial)
  for(const width of widths){
    const {nodes,visible,byId}=layout(width)
    const refresh=byId('refresh').box
    assert.ok(refresh[2]>=44&&refresh[3]>=44)
    if(width===320)firstScreen({byId})
    const cells=visible.filter(n=>n.tag==='td'||n.attrs?.scope==='row')
    assert.equal(cells.length,sample.providers.length*6)
    for(const cell of cells){
      const [x,,w]=cell.box
      assert.ok(x>=0&&x+w<=width)
      assert.equal(cell.lines.length,1)
      assert.ok(cell.lines[0].width<=w+1)
    }
    const labels=visible.filter(n=>n.tag==='span'&&nodes[n.parent]?.tag==='td')
    assert.equal(labels.length,width<=768?sample.providers.length*5:0)
  }
  for(const width of [320,375,641,913,1280]){
    const {byId,visible}=layout(width,200)
    for(const id of ['refresh','gap','edition','mcp-listed','mcp-unique','map-listed','map-unique',
      'net','gains','losses','leads','systems-title','providers']){
      const [x,,w]=byId(id).box
      assert.ok(x>=0&&x+w<=width,id)
    }
    for(const id of ['gap','mcp-listed','map-listed'])assert.equal(byId(id).lines.length,1,id)
    const table=byId('providers').box
    for(const {box:[x,,w]} of visible.filter(n=>n.tag==='td')){
      assert.ok(x>=table[0]&&x+w<=table[0]+table[2])
    }
  }
  button.click()
  assert.deepEqual(targets(),initial)
  await reply(null)
  assert.deepEqual(targets(),initial)
  const mcp={...sample.mcp,listed:sample.target,uniqueUrls:sample.target}
  for(const sameEdition of [true,false]){
    button.click()
    await reply({...sample,sameEdition,mcp,map:sameEdition?mcp:sample.map,
      gains:sample.target-sample.previous.listed,losses:0})
    firstScreen(layout(320))
  }
})
