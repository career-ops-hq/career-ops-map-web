import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {setImmediate as flush} from 'node:timers/promises'
import {JSDOM} from 'jsdom'
import {watchRecovery} from '../intake/dashboard/recovery.mjs'

const source=ext=>readFileSync(new URL('../intake/dashboard/recovery.'+ext,import.meta.url),'utf8')
const html=source('html')
const sample={
  observed:'2026-02-01T00:01:02.345Z',
  reading:{boards:120,rechecked:101,withResults:64,back:12004,newInBothCuts:23,retained:4280},
  intake:{examined:11,accepted:6,rejected:5},
  batch:{total:42,pendingPR:3,inbox:5,public:34},
  official:{day:'2026-01-31',active:2345678},released:false
}
const queue={
  screened:1287,known:1012,paused:17,review:23,eligible:235,
  proposed:200,deferred:35,providers:6,day:'2026-02-01'
}
const comparison={
  checked:'2026-02-01T00:00:00.001Z',tested:5,
  map:{day:'2026-02-01',active:20,pilot:0,back:2},mcp:{pilot:4,back:3}
}
const compared={...sample,reading:{...sample.reading,back:3},comparison}
const deliveries={
  days:1,inbox:4,public:1,pendingDays:1,pending:200,
  latest:{day:'2026-02-01',state:'reserved',inbox:200,public:0}
}

function frame(t,hidden=false){
  const {window:w}=new JSDOM(html,{pretendToBeVisual:true})
  const doc=w.document,$=s=>doc.querySelector(s),all=s=>[...doc.querySelectorAll(s)]
  const requests=[],timers=new Map()
  let now=0,id=0
  Object.defineProperty(doc,'hidden',{get:()=>hidden})
  w.setTimeout=(fn,ms)=>{
    timers.set(++id,{fn,at:now+ms})
    return id
  }
  w.clearTimeout=key=>timers.delete(key)
  function advance(ms){
    const end=now+ms
    for(let i=0;;i++){
      const next=[...timers].find(([,timer])=>timer.at<=end)
      if(!next)break
      assert.ok(i<10,'unexpected retry loop')
      timers.delete(next[0])
      now=next[1].at
      next[1].fn()
    }
    now=end
  }
  function visibility(value){
    hidden=value
    doc.dispatchEvent(new w.Event('visibilitychange'))
  }
  const page=type=>w.dispatchEvent(new w.Event(type))
  // Deliberately allow an aborted transport to settle out of order.
  watchRecovery(doc,(path,options)=>{
    const request={path,options,...Promise.withResolvers()}
    requests.push(request)
    return request.promise
  })
  async function reply(value,request=requests.at(-1)){
    request.resolve({ok:true,json:async()=>structuredClone(value)})
    await flush()
  }
  t.after(()=>{page('pagehide');w.close()})
  return {doc,$,all,requests,timers,advance,visibility,page,reply,button:$('#refresh'),status:$('#status')}
}

async function pageLayout(doc){
  const {loadHTMLEngine}=await import('@open-pencil/html-engine')
  const engine=await loadHTMLEngine()
  const font=readFileSync(new URL('../public/fonts/Inter-latin.woff2',import.meta.url))
  engine.addFont(engine.decodeFont(font),'Inter')
  const head='<!doctype html><html lang="es"><head><style>'+source('css')
  return (width,fontSize)=>{
    const zoom=fontSize?':root{font-size:'+fontSize+'%}':''
    const html=head+zoom+'</style></head>'+doc.body.outerHTML+'</html>'
    return engine.layoutSync(html,{viewport:{width,height:568}}).nodes
  }
}

test('only the two local assets and a read-only, uncached same-origin request are needed',async t=>{
  const {doc,$,all,requests,button,reply}=frame(t)
  assert.equal(doc.documentElement.lang,'es')
  assert.deepEqual(all('[src],[href]').map(n=>n.getAttribute('src')??n.getAttribute('href')),
    ['/recovery.css','/recovery.mjs'])
  assert.equal($('script').type,'module')
  assert.equal($('a,form,iframe,img'),null)
  assert.doesNotMatch(source('css'),/url\s*\(|@import/i)
  assert.doesNotMatch(html+source('mjs'),/https?:\/\/|localStorage|sessionStorage|innerHTML/)
  assert.equal(button.type,'button')
  assert.equal($('#status').getAttribute('role'),'status')
  assert.equal($('#snapshot').hidden,true)
  assert.equal($('#observed').hidden,true)
  assert.equal(requests.length,1)
  const {path,options}=requests[0]
  assert.equal(path,'/api/recovery')
  const {method,cache,mode,credentials,redirect,referrerPolicy,body}=options
  assert.deepEqual([method,cache,mode,credentials,redirect,referrerPolicy,body],
    ['GET','no-store','same-origin','omit','error','no-referrer',undefined])
  await reply({...sample,extra:'<img src=x>private payload'})
  assert.doesNotMatch(doc.body.textContent,/private payload/)
  assert.equal($('img'),null)
  for(const section of all('section'))assert.equal(section.getAttribute('aria-labelledby'),section.querySelector('h2').id)
})

test('observed references, links, registry sources, official MCP and Map production stay distinct',async t=>{
  const {$,all,reply,button,status}=frame(t)
  await reply(sample)
  assert.equal(status.dataset.state,'ready')
  assert.equal($('#snapshot').hidden,false)
  assert.equal($('#observed').dateTime,sample.observed)
  assert.match($('#observed').textContent,/1 feb.*2026.*00:01:02,345 UTC/)
  assert.equal($('#day').dateTime,sample.official.day)
  assert.match($('#day').textContent,/31 ene.*2026/)
  const values=group=>Object.fromEntries(all('[data-count^="'+group+'."]').map(n=>[n.dataset.count.split('.')[1],n.textContent]))
  assert.deepEqual(values('reading'),{boards:'120',rechecked:'101',withResults:'64',
    back:'12.004',newInBothCuts:'23',retained:'4.280'})
  assert.equal($('#references').textContent,'16.307')
  assert.equal($('.distribution').getAttribute('aria-hidden'),'true')
  assert.deepEqual(all('.distribution span').map(s=>s.style.flexGrow),['12004','23','4280'])
  assert.match($('.back dt').textContent,/día anterior al fallo/)
  assert.match($('.unseen dt').textContent,/dos cierres previos/)
  assert.match($('.retained dt').textContent,/último cierre/)
  assert.match($('.note').textContent,/no confirman altas oficiales/)
  assert.doesNotMatch($('.reading').textContent,/%|ofertas nuevas/i)
  assert.deepEqual(values('intake'),{examined:'11',accepted:'6',rejected:'5'})
  assert.deepEqual(values('batch'),{total:'42',pendingPR:'3',inbox:'5',public:'34'})
  assert.deepEqual(values('official'),{active:'2.345.678'})
  assert.equal($('#released').textContent,'Fuera de producción')
  button.click()
  await reply({...sample,observed:'2026-02-01T00:01:32.345Z',released:true})
  assert.equal($('#released').textContent,'En producción')
  assert.deepEqual(values('official'),{active:'2.345.678'})
})

test('a successful empty sample is visible and clears the distribution',async t=>{
  const {$,all,reply,button}=frame(t)
  await reply(sample)
  const empty=structuredClone(sample)
  for(const group of [empty.intake,empty.reading,empty.batch,empty.official])
    for(const key of Object.keys(group))if(key!=='day')group[key]=0
  button.click()
  await reply(empty)
  assert.equal($('#snapshot').hidden,false)
  assert.ok(all('[data-count],#references').every(node=>node.textContent==='0'))
  assert.equal($('.distribution').hidden,true)
  button.click()
  await reply(sample)
  assert.equal($('.distribution').hidden,false)
})

test('the first delivery counts portals and treats inbox admissions as a subset',async t=>{
  const {$,all,reply,button}=frame(t)
  await reply(compared)
  const card=$('#batch-title').closest('section')
  const label=key=>$('[data-count="batch.'+key+'"]').previousElementSibling.textContent
  assert.match(label('total'),/total de portales/i)
  assert.match(label('pendingPR'),/portales.*ya tenían.*propuesta abierta en GitHub.*entrega/i)
  assert.match(label('inbox'),/portales del buzón/i)
  assert.match(label('public'),/portales.*fuentes públicas/i)
  const note=card.querySelector('#inbox-admission')
  assert.equal(note.hidden,true)
  const sources=card.querySelector('dl').innerHTML,publication=$('.publication').innerHTML
  for(const admittedInbox of [0,2,5]){
    button.click()
    await reply({...compared,batch:{...sample.batch,admittedInbox}})
    assert.equal(note.hidden,false)
    assert.equal($('#admitted-inbox').textContent,admittedInbox+' de 5')
    assert.match(note.textContent,/empresas del buzón ya en el registro/i)
    assert.match(note.textContent,/ofertas pueden tardar en aparecer/i)
    assert.equal(card.querySelector('dl').innerHTML,sources)
    assert.equal(all('[data-count^="batch."]').length,4)
    assert.equal($('.publication').innerHTML,publication)
  }
})

test('the inbox admission fits below the source counts at 320px',async t=>{
  const {doc,reply}=frame(t)
  await reply({...compared,batch:{total:42,pendingPR:3,inbox:4,admittedInbox:4,public:35}})
  const layout=await pageLayout(doc),nodes=layout(320)
  const note=nodes.find(n=>n.attrs?.id==='inbox-admission')
  const sources=nodes.find(n=>n.parent===note.parent&&n.tag==='dl')
  const [x,y,w,h]=note.box
  assert.ok(w>0&&h>0&&x>=0&&x+w<=320)
  assert.ok(y>=sources.box[1]+sources.box[3])
  assert.match(note.lines[0].runs.map(run=>run.text).join(''),/4 de 4.*Empresas del buzón/)
  for(const line of note.lines)assert.ok(line.x>=x-1&&line.x+line.width<=x+w+1)
})

test('a missing or impossible admission hides only the note and removes the last ratio',async t=>{
  const {$,button,reply,status}=frame(t)
  const note=$('#inbox-admission'),ratio=$('#admitted-inbox')
  const max=Number.MAX_SAFE_INTEGER
  await reply({...sample,intake:{examined:max,accepted:max,rejected:0},
    batch:{total:max,pendingPR:0,inbox:max,public:0,admittedInbox:max}})
  assert.equal(ratio.textContent,'9.007.199.254.740.991 de 9.007.199.254.740.991')
  const bad=[{},{inbox:0,total:37,admittedInbox:0},
    ...[-1,6,0.5,max+1,null,false,'4',[],{},'<img src=x>private payload'].map(admittedInbox=>({admittedInbox}))]
  for(const patch of bad){
    button.click()
    await reply({...sample,released:true,batch:{...sample.batch,...patch}})
    assert.equal(status.dataset.state,'ready')
    assert.equal($('#released').textContent,'En producción')
    assert.equal(note.hidden,true)
    assert.equal(ratio.textContent,'')
    assert.doesNotMatch(note.textContent,/private payload|NaN|undefined/)
    button.click()
    await reply({...sample,batch:{...sample.batch,inbox:4,total:41,admittedInbox:4}})
    assert.equal(note.hidden,false)
    assert.equal(ratio.textContent,'4 de 4')
  }
})

test('refresh keeps the admission through connection failures until a valid legacy sample arrives',async t=>{
  const {$,doc,button,requests,advance,reply,status}=frame(t)
  const admitted={...sample,batch:{...sample.batch,admittedInbox:3}}
  await reply(admitted)
  const note=$('#inbox-admission'),ratio=$('#admitted-inbox')
  button.focus()
  let changes=0
  const observer=new doc.defaultView.MutationObserver(records=>{changes+=records.length})
  observer.observe(note,{attributes:true,childList:true,characterData:true,subtree:true})
  advance(30000)
  assert.equal(note.hidden,false)
  assert.equal(ratio.textContent,'3 de 5')
  requests.at(-1).reject(Error('connection lost'))
  await flush()
  assert.equal(status.dataset.state,'stale')
  assert.equal($('#observed').dateTime,sample.observed)
  assert.equal(ratio.textContent,'3 de 5')
  button.click()
  await reply(admitted)
  observer.disconnect()
  assert.equal(changes,0)
  advance(30000)
  await reply({...sample,observed:'2026-02-01T00:02:02.345Z'})
  assert.equal(status.dataset.state,'ready')
  assert.equal(note.hidden,true)
  assert.equal(ratio.textContent,'')
  assert.equal(doc.activeElement,button)
  assert.equal(requests.length,4)
})

test('public editions show active identifiers against the private trial and recovered references',async t=>{
  const {$,all,reply,status,requests}=frame(t)
  const extra='<img src=x>private payload'
  await reply({...compared,comparison:{...comparison,extra,map:{...comparison.map,extra},
    mcp:{...comparison.mcp,day:comparison.map.day,active:0,extra}}})
  const panel=$('#comparison'),table=panel.querySelector('table')
  assert.equal(status.dataset.state,'ready')
  assert.equal(panel.hidden,false)
  assert.equal($('#official-summary').hidden,true)
  assert.equal($('#released').closest('[hidden]'),null)
  assert.equal($('#released').textContent,'Fuera de producción')
  assert.deepEqual(all('#comparison th[scope=col]').map(n=>n.textContent),['Catálogo','Map público','MCP oficial'])
  assert.deepEqual(all('#comparison th[scope=row]').map(n=>n.textContent),
    ['Edición UTC','Ofertas activas','Ensayo privado','Recuperadas'])
  const rows=Array.from(table.tBodies[0].rows,row=>Array.from(row.cells,n=>n.textContent))
  assert.match(rows[0][1],/1 feb.*2026/)
  assert.match(rows[0][2],/31 ene.*2026/)
  assert.deepEqual(rows.slice(1).map(row=>row.slice(1)),[['20','2.345.678'],['0 de 5','4 de 5'],['2 de 3','3 de 3']])
  assert.deepEqual(all('#comparison table time').map(n=>n.dateTime),[comparison.map.day,sample.official.day])
  assert.equal($('#checked').dateTime,comparison.checked)
  assert.match($('#checked').textContent,/1 feb.*2026.*00:00:00,001 UTC/)
  assert.equal($('#observed').dateTime,sample.observed)
  assert.match(panel.textContent,/identificadores.*catálogo.*solaparse/i)
  assert.match(panel.textContent,/actualizar.*no fuerza.*servidor público/i)
  assert.doesNotMatch(panel.textContent,/private payload|%/)
  assert.equal(panel.querySelector('img,a,button,progress,meter,svg,canvas,[tabindex]'),null)
  assert.equal(requests.length,1)
})

test('empty, overlapping and large catalog matches are exact and independent of registry sources',async t=>{
  const {$,all,reply,button,status}=frame(t)
  for(const size of [0,1,Number.MAX_SAFE_INTEGER]){
    const matches={pilot:size,back:size}
    if(size)button.click()
    await reply({...compared,reading:{...compared.reading,back:size},official:{day:'2026-02-01',active:size},
      comparison:{...comparison,tested:size,map:{day:'2024-02-29',active:size,...matches},mcp:matches}})
    assert.equal(status.dataset.state,'ready')
    assert.equal($('#map-day').dateTime,'2024-02-29')
    const digits=size>1?'9.007.199.254.740.991':String(size)
    assert.deepEqual(all('#comparison tbody td').slice(2).map(n=>n.textContent),
      [digits,digits,...Array(4).fill(digits+' de '+digits)])
  }
})

test('comparison cells fit the narrowest mobile and split views without a jump on refresh',async t=>{
  const {doc,$,reply,button}=frame(t)
  const layout=await pageLayout(doc)
  function measure(width){
    const nodes=layout(width)
    const card=nodes.find(n=>n.attrs?.class==='publication')
    const cells=nodes.filter(n=>n.tag==='th'||n.tag==='td')
    assert.equal(cells.length,15)
    for(const cell of cells){
      const [x,,w]=cell.box
      assert.ok(w>0&&x>=0&&x+w<=width)
      for(const line of cell.lines)assert.ok(line.x>=x-1&&line.x+line.width<=x+w+1)
    }
    return card.box[3]
  }
  await reply(compared)
  const widths=[320,881],before=widths.map(measure)
  button.click()
  await reply({...compared,released:true,observed:'2026-09-30T23:59:59.999Z',
    reading:{...sample.reading,back:12004},official:{day:'2026-09-29',active:2674321},
    comparison:{checked:'2026-09-30T23:59:57.670Z',tested:1502,
      map:{day:'2026-09-28',active:1405342,pilot:1423,back:11782},mcp:{pilot:1502,back:12004}}})
  assert.equal($('#checked').dateTime,'2026-09-30T23:59:57.670Z')
  assert.equal($('#map-pilot').textContent,'1.423 de 1.502')
  assert.equal($('#released').textContent,'En producción')
  widths.forEach((width,i)=>assert.ok(Math.abs(measure(width)-before[i])<=1))
})

test('refresh preserves the comparison until a valid replacement and clears it on a legacy sample',async t=>{
  const {$,all,reply,doc,button,advance,visibility,requests,timers,status}=frame(t)
  const panel=$('#comparison'),summary=$('#official-summary')
  assert.equal(panel.hidden,true)
  await reply(sample)
  assert.equal(summary.hidden,false)
  const original=$('.publication').innerHTML
  button.focus()
  button.click()
  await reply({...compared,released:true})
  assert.equal($('#released').textContent,'En producción')
  let changes=0
  const observer=new doc.defaultView.MutationObserver(records=>{changes+=records.length})
  observer.observe(panel,{subtree:true,attributes:true,childList:true,characterData:true})
  advance(30000)
  assert.equal(requests.length,3)
  assert.equal(panel.hidden,false)
  await reply({...compared,observed:'2026-02-01T00:02:00.000Z'})
  observer.disconnect()
  assert.equal(changes,0)
  assert.equal($('#released').textContent,'Fuera de producción')
  button.click()
  const pending=requests.at(-1)
  visibility(true)
  advance(90000)
  assert.equal(timers.size,0)
  visibility(false)
  await reply({...sample,observed:'2026-02-01T00:03:00.000Z',queue})
  await reply({...compared,observed:'2026-02-01T00:04:00.000Z'},pending)
  assert.equal(panel.hidden,true)
  assert.equal(summary.hidden,false)
  assert.ok(all('#comparison td,#comparison time').every(n=>!n.textContent&&!n.hasAttribute('datetime')))
  assert.equal($('.publication').innerHTML,original)
  assert.equal($('#queue').hidden,false)
  assert.equal(status.dataset.state,'ready')
  assert.equal(doc.activeElement,button)
  assert.equal(requests.length,5)
  assert.equal(timers.size,1)
})

test('invalid comparison times, editions or counts reject the whole observation',async t=>{
  const {$,reply,button,status}=frame(t)
  await reply({...sample,comparison:null})
  assert.equal(status.dataset.state,'error')
  assert.equal($('#snapshot').hidden,true)
  button.click()
  await reply({...compared,queue})
  const previous=$('#snapshot').innerHTML
  const {map,mcp}=comparison
  const bad=[null,false,[],{},'private payload',...[
    {checked:'2026-02-01T00:00:00Z'},{checked:'2026-02-01T00:00:00.001+00:00'},
    {checked:'2026-02-01T00:00:00.001'},{checked:'2026-01-32T00:00:00.000Z'},
    {checked:'2026-02-01T00:01:02.347Z'},{checked:'2026-01-31T23:59:59.999Z'},
    {checked:'2026-01-30T23:59:59.999Z',map:{...map,day:'2026-01-30'}},
    {tested:3},{map:null},{mcp:[]},{map:{...map,day:'2025-02-29'}},{map:{...map,day:sample.observed}},
    {map:{...map,active:1}},{map:{...map,active:3,pilot:4}},{map:{...map,pilot:6}},
    {map:{...map,back:4}},{mcp:{...mcp,back:4}}
  ].map(patch=>({...comparison,...patch}))]
  for(const group of [null,'map','mcp']){
    const fields=group?comparison[group]:comparison
    for(const key of Object.keys(fields)){
      const missing=structuredClone(comparison)
      delete (group?missing[group]:missing)[key]
      bad.push(missing)
      if(typeof fields[key]!=='number')continue
      for(const value of [-1,0.5,'1',Number.MAX_SAFE_INTEGER+1]){
        const invalid=structuredClone(comparison)
        const target=group?invalid[group]:invalid
        target[key]=value
        bad.push(invalid)
      }
    }
  }
  const patches=bad.map(comparison=>({comparison}))
  patches.push({official:{...sample.official,active:3}},{official:{...sample.official,active:2},
    comparison:{...comparison,mcp:{...mcp,pilot:0}}})
  for(const patch of patches){
    button.click()
    await reply({...compared,released:true,observed:'2026-02-01T00:01:02.346Z',...patch})
    assert.equal(status.dataset.state,'stale',JSON.stringify(patch))
    assert.equal($('#snapshot').innerHTML,previous)
    assert.equal($('#observed').dateTime,sample.observed)
    assert.doesNotMatch(status.textContent,/private payload|Invalid|NaN|undefined/)
  }
  button.click()
  await reply({...compared,comparison:{...comparison,checked:sample.observed}})
  assert.equal(status.dataset.state,'ready')
  assert.equal($('#checked').dateTime,sample.observed)
})

test('daily batches keep the latest reservation inside its group and separate from the first delivery and draft',async t=>{
  const {$,all,reply,button,requests,status}=frame(t)
  const panel=$('#deliveries'),pending=$('#pending-deliveries')
  const totals=()=>Object.fromEntries(all('#deliveries dd').map(n=>[n.dataset.delivery,n.textContent]))
  const page={...compared,batch:{...sample.batch,admittedInbox:4},
    intake:{examined:1292,accepted:1287,rejected:5},queue:{...queue,day:'2026-02-02'}}
  assert.equal(panel.hidden,true)
  await reply(page)
  assert.equal(panel.hidden,true)
  const others=()=>all('section:not(#deliveries)').map(n=>n.innerHTML)
  const original=others()
  const extra='<img src=x>private payload'
  button.click()
  await reply({...page,deliveries:{...deliveries,extra,latest:{...deliveries.latest,extra}}})
  assert.equal(status.dataset.state,'ready')
  assert.equal(panel.hidden,false)
  assert.equal(pending.hidden,false)
  assert.equal($('#delivery-day').dateTime,deliveries.latest.day)
  assert.match($('#delivery-day').textContent,/1 feb.*2026/)
  assert.match(panel.textContent,/última tanda.*UTC/i)
  assert.equal($('#delivery-size').textContent,'200 portales')
  assert.equal($('#delivery-state').textContent,'Reservada sin acuse')
  assert.equal($('#delivery-state').hasAttribute('data-confirmed'),false)
  assert.deepEqual(totals(),{days:'1',total:'5',inbox:'4',public:'1',pendingDays:'1',pending:'200'})
  assert.match(panel.textContent,/incluida.*grupo/i)
  assert.match(panel.textContent,/no confirma.*admisión.*publicación/i)
  assert.doesNotMatch(panel.textContent,/private payload|reserved|acknowledged|%/)
  assert.equal(panel.querySelector('img,a,button,progress,meter,svg,canvas,[tabindex]'),null)
  assert.deepEqual(others(),original)
  button.click()
  await reply({...page,deliveries:{days:2,inbox:204,public:1,pendingDays:0,pending:0,
    latest:{...deliveries.latest,state:'acknowledged'}}})
  assert.equal($('#delivery-state').textContent,'Recepción confirmada')
  assert.equal($('#delivery-state').hasAttribute('data-confirmed'),true)
  assert.equal($('#delivery-size').textContent,'200 portales')
  assert.equal(pending.hidden,true)
  assert.deepEqual(totals(),{days:'2',total:'205',inbox:'204',public:'1',pendingDays:'',pending:''})
  assert.deepEqual(others(),original)
  assert.equal(requests.length,3)
})

test('the latest state fits beside the count at 320px and enlarged totals stay inside the card',async t=>{
  const {doc,reply}=frame(t)
  await reply({...compared,deliveries:{days:50,inbox:9000,public:1000,pendingDays:2,pending:201,
    latest:{day:'2025-09-30',state:'acknowledged',inbox:150,public:50}}})
  const layout=await pageLayout(doc),nodes=layout(320)
  const box=id=>nodes.find(n=>n.attrs?.id===id).box
  const [left,,width]=box('deliveries')
  assert.ok(left>=0&&width>0&&left+width<=320)
  const [x,y,w]=box('delivery-size'),[stateX,stateY,stateWidth]=box('delivery-state')
  assert.equal(y,stateY)
  assert.ok(x+w<stateX&&stateX+stateWidth<=left+width)
  const confirmed=nodes.find(n=>n.attrs?.['aria-labelledby']==='confirmed-title')
  assert.ok(confirmed.box[1]+confirmed.box[3]<=box('pending-deliveries')[1])
  const counters=nodes.filter(n=>n.attrs?.['data-delivery'])
  assert.equal(counters.length,6)
  for(const counter of counters){
    const [x,,w]=counter.box
    assert.ok(x>=left&&x+w<=left+width)
    assert.equal(counter.lines.length,1)
  }
  for(const viewport of [320,463,464,465]){
    const zoomed=layout(viewport,200)
    const [x,,w]=zoomed.find(n=>n.attrs?.id==='deliveries').box
    const values=zoomed.filter(n=>n.attrs?.['data-delivery'])
    assert.equal(values.length,6)
    for(const {box:[left,,width]} of values)assert.ok(width>0&&left>=x&&left+width<=x+w)
  }
})

test('a lone reservation and an acknowledged batch with older pending days use their own UTC date and totals',async t=>{
  const {$,reply,button,status}=frame(t)
  const latest={day:'2024-02-29',state:'reserved',inbox:0,public:1}
  await reply({...sample,deliveries:{days:0,inbox:0,public:0,pendingDays:1,pending:1,latest}})
  assert.equal(status.dataset.state,'ready')
  assert.equal($('#delivery-size').textContent,'1 portal')
  assert.match($('#delivery-day').textContent,/29 feb.*2024/)
  assert.equal($('[data-delivery=total]').textContent,'0')
  assert.equal($('[data-delivery=pending]').textContent,'1')
  button.click()
  await reply({...sample,deliveries:{days:6,inbox:1000,public:1,pendingDays:2,pending:400,
    latest:{...latest,state:'acknowledged'}}})
  assert.equal(status.dataset.state,'ready')
  assert.equal($('#delivery-state').textContent,'Recepción confirmada')
  assert.equal($('[data-delivery=total]').textContent,'1.001')
  assert.equal($('#pending-deliveries').hidden,false)
  assert.equal($('[data-delivery=pendingDays]').textContent,'2')
  assert.equal($('[data-delivery=pending]').textContent,'400')
})

test('refresh retains a good delivery on failure and erases dates, counts and state on omission',async t=>{
  const {$,all,doc,reply,advance,button,requests,status,timers}=frame(t)
  const panel=$('#deliveries')
  await reply({...sample,deliveries:{...deliveries,pendingDays:2,pending:201}})
  assert.equal($('[data-delivery=pending]').textContent,'201')
  const before=panel.outerHTML
  button.focus()
  advance(30000)
  assert.equal(panel.outerHTML,before)
  requests.at(-1).reject(Error('private payload'))
  await flush()
  assert.equal(status.dataset.state,'stale')
  assert.equal(panel.outerHTML,before)
  button.click()
  await reply({...sample,observed:'2026-02-01T00:01:02.344Z'})
  assert.equal(status.dataset.state,'stale')
  assert.equal(panel.outerHTML,before)
  button.click()
  await reply({...sample,observed:'2026-02-02T00:01:02.000Z',queue})
  assert.equal(status.dataset.state,'ready')
  assert.equal(panel.hidden,true)
  assert.equal($('#pending-deliveries').hidden,true)
  assert.ok(all('#deliveries dd,#delivery-size,#delivery-day,#delivery-state').every(n=>!n.textContent))
  assert.equal($('#delivery-day').hasAttribute('datetime'),false)
  assert.equal($('#queue').hidden,false)
  assert.equal(doc.activeElement,button)
  assert.equal(requests.length,4)
  assert.equal(timers.size,1)
})

test('malformed batches or totals that cannot include the latest day reject the complete sample',async t=>{
  const {$,reply,button,status}=frame(t)
  await reply({...sample,deliveries:null})
  assert.equal(status.dataset.state,'error')
  assert.equal($('#snapshot').hidden,true)
  button.click()
  await reply({...sample,deliveries})
  const previous=$('#snapshot').innerHTML
  const acknowledged={state:'acknowledged',day:deliveries.latest.day,inbox:4,public:1}
  const bad=[null,false,[],{},'private payload',...[
    {latest:null},{latest:[]},{days:0},{days:6},{inbox:200},{pendingDays:0},{pendingDays:2},
    {pendingDays:0,pending:0},{days:0,inbox:0,public:0,pendingDays:0,pending:0},
    {pendingDays:2,pending:202,latest:{...deliveries.latest,public:1}},
    {pendingDays:2,pending:2,latest:{...deliveries.latest,inbox:0}},
    {pendingDays:2,pending:401},{pending:199},{pending:201},{pendingDays:3,pending:201},
    {latest:acknowledged,days:2},{latest:acknowledged,days:2,inbox:205},
    {latest:acknowledged,inbox:5},{latest:acknowledged,inbox:3,public:2},
    {latest:acknowledged,inbox:5,public:0},{latest:acknowledged,pendingDays:0},
    {latest:acknowledged,pendingDays:2,pending:1},{latest:acknowledged,pending:201},
    {days:Number.MAX_SAFE_INTEGER,inbox:Number.MAX_SAFE_INTEGER},
    ...[{day:'2025-02-29'},{day:'2026-02-02'},{day:'2026-2-01'},{day:sample.observed},{day:'0001-01-01'},
      {state:'<img src=x>private payload'},{state:'ACKNOWLEDGED'},{state:null},
      {inbox:0},{public:1}].map(patch=>({latest:{...deliveries.latest,...patch}}))
  ].map(patch=>({...deliveries,...patch}))]
  for(const nested of [false,true]){
    for(const [key,value] of Object.entries(nested?deliveries.latest:deliveries)){
      const invalid=typeof value==='number'?[undefined,-1,0.5,'1',Number.MAX_SAFE_INTEGER+1]:[undefined]
      for(const replacement of invalid){
        const copy=structuredClone(deliveries),fields=nested?copy.latest:copy
        if(replacement===undefined)delete fields[key]
        else fields[key]=replacement
        bad.push(copy)
      }
    }
  }
  for(const invalid of bad){
    button.click()
    await reply({...sample,observed:'2026-02-01T00:01:03.000Z',released:true,deliveries:invalid})
    assert.equal(status.dataset.state,'stale',JSON.stringify(invalid))
    assert.equal($('#snapshot').innerHTML,previous)
    assert.equal($('#observed').dateTime,sample.observed)
    assert.doesNotMatch(status.textContent,/private payload|Invalid|NaN|undefined/)
  }
})

test('the optional queue separates candidates and draft providers from links, deliveries and jobs',async t=>{
  const {$,all,doc,requests,reply,button,status}=frame(t)
  const panel=$('#queue'),date=$('#queue-day')
  assert.equal(panel.hidden,true)
  await reply(sample)
  assert.equal(panel.hidden,true)
  const original=all('section:not(#queue)').map(n=>n.innerHTML)
  button.focus()
  button.click()
  await reply({...sample,queue:{...queue,extra:'<img src=x>private payload'}})
  assert.equal(status.dataset.state,'ready')
  assert.equal(panel.hidden,false)
  assert.match(panel.querySelector('h2').textContent,/empresas candidatas/i)
  const label=key=>$('[data-queue="'+key+'"]').previousElementSibling.textContent
  assert.match(label('screened'),/total.*primer cruce/i)
  assert.match(label('known'),/enviadas.*intento previo/i)
  assert.match(label('paused'),/pausa/i)
  assert.match(label('review'),/agencias.*cuentas dudosas/i)
  assert.match(label('eligible'),/aptas/i)
  assert.match(label('proposed'),/incluidas.*200/i)
  assert.match(label('deferred'),/aplazan/i)
  assert.match(label('providers'),/proveedores distintos.*borrador/i)
  assert.match(panel.textContent,/borrador.*UTC/i)
  assert.match(panel.textContent,/no confirma.*entregas.*publica/i)
  assert.doesNotMatch(panel.textContent,/private payload|%/)
  assert.equal(panel.querySelector('img,svg,canvas,progress,meter,button,a,[tabindex]'),null)
  assert.equal(date.dateTime,queue.day)
  assert.match(date.textContent,/1 feb.*2026/)
  assert.deepEqual(Object.fromEntries(all('#queue dd').map(n=>[n.dataset.queue,n.textContent])),{
    screened:'1.287',known:'1.012',paused:'17',review:'23',eligible:'235',
    proposed:'200',deferred:'35',providers:'6'
  })
  assert.deepEqual(all('section:not(#queue)').map(n=>n.innerHTML),original)
  button.click()
  await reply({...sample,observed:'2026-02-01T00:01:32.345Z',released:true})
  assert.equal(status.dataset.state,'ready')
  assert.equal($('#released').textContent,'En producción')
  assert.equal(panel.hidden,true)
  assert.ok(all('#queue dd,#queue time').every(n=>n.textContent===''))
  assert.equal(date.hasAttribute('datetime'),false)
  assert.equal(doc.activeElement,button)
  assert.equal(requests.length,3)
})

test('a zero queue, a fully deferred draft and both provider limits render on the existing clock',async t=>{
  const {$,all,requests,reply,timers,advance,visibility,status}=frame(t)
  const empty={screened:0,known:0,paused:0,review:0,eligible:0,proposed:0,deferred:0,providers:0,day:'2028-02-29'}
  await reply({...sample,queue:empty})
  assert.equal($('#queue').hidden,false)
  assert.ok(all('#queue dd').every(n=>n.textContent==='0'))
  assert.match($('#queue-day').textContent,/29 feb.*2028/)
  advance(29999)
  assert.equal(requests.length,1)
  advance(1)
  const max=Number.MAX_SAFE_INTEGER
  await reply({...sample,queue:{...empty,screened:max,eligible:max,deferred:max}})
  assert.equal($('[data-queue=deferred]').textContent,'9.007.199.254.740.991')
  assert.equal($('[data-queue=proposed]').textContent,'0')
  assert.equal(requests.length,2)
  advance(30000)
  const interrupted=requests.at(-1)
  visibility(true)
  advance(90000)
  assert.equal(timers.size,0)
  assert.equal(requests.length,3)
  visibility(false)
  await reply({...sample,queue:{...queue,providers:1}})
  await reply(sample,interrupted)
  assert.equal($('#queue-day').dateTime,queue.day)
  assert.equal($('[data-queue=providers]').textContent,'1')
  advance(30000)
  await reply({...sample,queue:{...queue,providers:200}})
  assert.equal($('[data-queue=providers]').textContent,'200')
  assert.equal(status.dataset.state,'ready')
  assert.equal(requests.length,5)
  assert.equal(timers.size,1)
})

test('invalid queue samples use the existing warning and cannot replace any part of the last reading',async t=>{
  const {$,button,reply,status}=frame(t)
  await reply({...sample,queue:null})
  assert.equal(status.dataset.state,'error')
  assert.equal($('#snapshot').hidden,true)
  assert.equal($('#observed').hasAttribute('datetime'),false)
  button.click()
  await reply({...sample,queue})
  const previous=$('#snapshot').innerHTML
  const bad=[false,[],0,'',null,{},...[
    {day:'2026-02-29'},{day:'2026-2-01'},{day:sample.observed},{day:null},
    {screened:1288},{deferred:34},{proposed:201,deferred:34},
    {providers:0},{providers:201},{providers:-1},{providers:1.5},{providers:'1'},
    {proposed:0,deferred:235,providers:1},{known:-1,paused:1030},
    {known:1011.5,review:23.5},{proposed:199.5,deferred:35.5},
    {known:Number.MAX_SAFE_INTEGER,screened:Number.MAX_SAFE_INTEGER+275}
  ].map(patch=>({...queue,...patch}))]
  for(const key of Object.keys(queue)){
    const missing={...queue}
    delete missing[key]
    bad.push(missing)
  }
  for(const invalid of bad){
    button.click()
    await reply({...sample,released:true,observed:'2026-02-01T00:03:00.000Z',queue:invalid})
    assert.equal(status.dataset.state,'stale',JSON.stringify(invalid))
    assert.match(status.textContent,/desactualizados.*Última muestra/)
    assert.equal($('#snapshot').innerHTML,previous)
    assert.equal($('#observed').dateTime,sample.observed)
  }
  button.click()
  await reply({...sample,observed:'2026-02-01T00:01:02.344Z'})
  assert.equal(status.dataset.state,'stale')
  assert.equal($('#snapshot').innerHTML,previous)
  button.click()
  await reply({...sample,observed:'2026-02-01T00:01:04.000Z'})
  assert.equal(status.dataset.state,'ready')
  assert.equal($('#queue').hidden,true)
})

test('the reference total stays exact across the safe integer boundary and the observation is UTC',async t=>{
  const {$,status,reply}=frame(t)
  const max=Number.MAX_SAFE_INTEGER
  await reply({...sample,observed:'2028-03-01T00:00:00.001+00:00',official:{day:'2028-02-29',active:0},
    reading:{...sample.reading,back:max,newInBothCuts:2,retained:0}})
  assert.equal(status.dataset.state,'ready')
  assert.equal($('#observed').dateTime,'2028-03-01T00:00:00.001Z')
  assert.equal($('#day').dateTime,'2028-02-29')
  assert.equal($('#references').textContent,'9.007.199.254.740.993')
})

test('manual requests reset the single poll timer, keep focus and never queue a second refresh',async t=>{
  const {button,doc,requests,timers,advance,reply,page}=frame(t)
  button.focus()
  button.click()
  page('pageshow')
  assert.equal(requests.length,1)
  await reply(sample)
  advance(29999)
  assert.equal(requests.length,1)
  advance(1)
  assert.equal(requests.length,2)
  assert.equal(button.getAttribute('aria-disabled'),'true')
  button.click()
  button.click()
  assert.equal(requests.length,2)
  await reply(sample)
  advance(29000)
  button.click()
  assert.equal(requests.length,3)
  await reply(sample)
  assert.equal(timers.size,1)
  advance(29999)
  assert.equal(requests.length,3)
  advance(1)
  assert.equal(requests.length,4)
  await reply(sample)
  assert.equal(doc.activeElement,button)
  assert.equal(button.getAttribute('aria-disabled'),'false')
})

test('a hidden tab stays idle, stops pending work and refreshes once on each return including page history',async t=>{
  const {visibility,page,requests,timers,button,advance,reply,$}=frame(t,true)
  advance(90000)
  button.click()
  page('pageshow')
  assert.equal(requests.length,0)
  visibility(false)
  page('pageshow')
  visibility(false)
  assert.equal(requests.length,1)
  const old=requests[0]
  visibility(true)
  assert.equal(old.options.signal.aborted,true)
  assert.equal(timers.size,0)
  advance(90000)
  button.click()
  assert.equal(requests.length,1)
  visibility(false)
  await reply(sample)
  await reply({...sample,released:true},old)
  assert.equal($('#released').textContent,'Fuera de producción')
  assert.equal(requests.length,2)
  page('pagehide')
  advance(90000)
  assert.equal(timers.size,0)
  page('pageshow')
  visibility(false)
  assert.equal(requests.length,3)
  await reply(sample)
  advance(30000)
  assert.equal(requests.length,4)
})

test('an initial failure never invents a date or zero counts and a later error identifies the last sample',async t=>{
  const {requests,timers,button,advance,reply,status,$,doc}=frame(t)
  requests[0].reject(Error('private diagnostics'))
  await flush()
  assert.equal(status.dataset.state,'error')
  assert.equal($('#observed').hasAttribute('datetime'),false)
  assert.equal($('#snapshot').hidden,true)
  assert.equal($('#references').textContent,'')
  assert.equal($('#released').textContent,'')
  assert.doesNotMatch(doc.body.textContent,/private diagnostics/)
  assert.equal(timers.size,1)
  advance(30000)
  await reply(sample)
  const previous=$('#snapshot').innerHTML
  for(const response of [{ok:false,json:async()=>({...sample,released:true})},
    {ok:true,json:async()=>{throw Error('private diagnostics')}}]){
    button.click()
    requests.at(-1).resolve(response)
    await flush()
    assert.equal(status.dataset.state,'stale')
    assert.match(status.textContent,/desactualizados.*Última muestra/)
    assert.equal($('#observed').dateTime,sample.observed)
    assert.equal($('#snapshot').hidden,false)
    assert.equal($('#snapshot').innerHTML,previous)
    assert.doesNotMatch(doc.body.textContent,/private diagnostics/)
  }
  button.click()
  assert.equal(status.dataset.state,'stale')
  await reply({...sample,released:true,observed:'2026-02-01T00:02:32.000Z'})
  assert.equal(status.dataset.state,'ready')
  assert.doesNotMatch(status.textContent,/desactualizados/)
  assert.equal($('#released').textContent,'En producción')
})

test('returning to the page ignores both an obsolete response and an interrupted JSON read',async t=>{
  const {visibility,requests,reply,status,$,timers}=frame(t)
  const body=Promise.withResolvers()
  requests[0].resolve({ok:true,json:()=>body.promise})
  await flush()
  visibility(true)
  visibility(false)
  const obsolete=requests.at(-1)
  visibility(true)
  visibility(false)
  await reply(sample)
  let parsed=false
  obsolete.resolve({ok:true,json:()=>{parsed=true;return sample}})
  body.reject(Error('cancelled'))
  await flush()
  assert.equal(parsed,false)
  assert.equal(status.dataset.state,'ready')
  assert.equal($('#observed').dateTime,sample.observed)
  assert.equal(timers.size,1)
})

test('invalid or older data cannot partially replace the last observation',async t=>{
  const {$,requests,button,reply,status}=frame(t)
  await reply(sample)
  const previous=$('#snapshot').innerHTML
  const bad=[null,false,[],{},...[
    {observed:'2026-02-01T00:01:02Z'},{observed:'2026-02-01T00:01:02.345'},
    {observed:'2026-02-02T00:01:02.345+02:00'},
    {observed:'2026-02-01T24:00:00.000Z'},{observed:'2026-02-29T00:01:02.345Z'},
    {observed:'2026-02-01T00:01:02.344Z'},{observed:'<script>private</script>'},
    {official:{day:'2026-01-32',active:77}},{official:{day:'2026-02-29',active:77}},
    {official:{day:sample.observed,active:77}},{official:null},{released:'false'},
    {intake:{...sample.intake,accepted:1.2}},{reading:{...sample.reading,retained:'3'}},
    {batch:{...sample.batch,pendingPR:-1}},{batch:{...sample.batch,total:Number.MAX_SAFE_INTEGER+1}}
  ].map(patch=>({...sample,released:true,...patch}))]
  for(const group of ['reading','intake','batch','official']){
    for(const key of Object.keys(sample[group])){
      const missing=structuredClone(sample)
      delete missing[group][key]
      bad.push(missing)
    }
  }
  for(const value of bad){
    button.click()
    await reply(value)
    assert.equal(status.dataset.state,'stale')
    assert.equal($('#snapshot').innerHTML,previous)
    assert.equal($('#observed').dateTime,sample.observed)
    assert.doesNotMatch(status.textContent,/private|NaN|undefined|Invalid/)
  }
  assert.equal(requests.length,bad.length+1)
})

test('a deadline ends a hung request without an immediate retry or a late overwrite',async t=>{
  const {requests,advance,reply,button,status,$}=frame(t)
  await reply(sample)
  button.click()
  const pending=requests.at(-1)
  advance(9999)
  assert.equal(pending.options.signal.aborted,false)
  advance(1)
  assert.equal(pending.options.signal.aborted,true)
  assert.equal(status.dataset.state,'stale')
  assert.equal(button.getAttribute('aria-disabled'),'false')
  advance(29999)
  assert.equal(requests.length,2)
  advance(1)
  assert.equal(requests.length,3)
  await reply({...sample,observed:'2026-02-01T00:03:00.000Z',released:true})
  await reply({...sample,observed:'2026-02-01T00:04:00.000Z'},pending)
  assert.equal($('#released').textContent,'En producción')
  assert.equal(status.dataset.state,'ready')
})
