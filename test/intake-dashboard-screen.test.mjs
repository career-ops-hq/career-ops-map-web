import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {setImmediate as flush} from 'node:timers/promises'
import {JSDOM} from 'jsdom'
import {renderRelease} from '../intake/dashboard/release.mjs'

const read=file=>readFileSync(new URL('../intake/dashboard/'+file,import.meta.url),'utf8')
const html=read('candidate.html'),client=read('screen.mjs').replace(/^import .*$/gm,'')
const first={name:'Bruma',ats:'A',jobs:2,map:2,mcp:2,href:'/map/company/bruma'}
const other={name:'Lirio',ats:'B',jobs:1,map:1,mcp:1,href:'/map/company/lirio'}
const report={
  version:'trial',digest:'a'.repeat(64),server:'local',from:'ayer',state:'ready',builtAt:'2026-06-10T00:15:00Z',
  before:10,base:10,added:0,removed:0,checked:3,listed:13,selected:2,read:2,waiting:0,boards:[first,other]
}
const names=['finding','checking','branding','mapping','indexing','publishing','verifying']
const stages=times=>times.map((ms,i)=>({name:names[i],ms}))
const rehearsal={ms:15672,receipts:2,readers:2,stages:stages([12,21,40,45,682,763,14877])}
function result(board=first){
  const jobs=Array.from({length:board.jobs},(_,i)=>({id:'jc_'+String(i+1).padStart(24,'0'),
    title:'Role '+i,url:'https://example.test/jobs/'+i,place:'Example'}))
  return {version:report.version,href:board.href,map:board.map,mcp:board.mcp,at:report.builtAt,jobs}
}

async function screen(t){
  const {window:w}=new JSDOM(html,{url:'https://example.test/candidata',runScripts:'outside-only'})
  t.after(()=>w.close())
  const {document}=w,$=s=>document.querySelector(s),all=s=>[...document.querySelectorAll(s)]
  const dialog=$('dialog'),requests=[],timers=[],errors=[]
  w.addEventListener('error',event=>errors.push(event.message))
  t.after(()=>assert.deepEqual(errors,[]))
  // Model the queued close event and allow an old response to arrive even
  // after cancellation. No request or timeout leaves this fixture.
  dialog.showModal=()=>{dialog.open=true}
  dialog.close=()=>{
    dialog.open=false
    w.queueMicrotask(()=>dialog.dispatchEvent(new w.Event('close')))
  }
  w.AbortSignal.timeout=ms=>{
    const timer=new w.AbortController()
    timers.push({ms,timer})
    return timer.signal
  }
  w.fetch=(path,options)=>{
    const request={path,options,...Promise.withResolvers()}
    requests.push(request)
    if(path==='/candidata/resumen')request.resolve({ok:true,json:async()=>structuredClone(report)})
    return request.promise
  }
  await w.eval('(async renderRelease=>{\n"use strict"\n'+client+'\n})')(renderRelease)
  const detail=$('#rehearsal')
  const reply=async(data,request=requests.at(-1))=>{
    request.resolve({ok:true,json:async()=>structuredClone(data)})
    await flush()
  }
  const again=()=>$('form').dispatchEvent(new w.Event('submit',{cancelable:true}))
  const choose=value=>{
    $('#company').value=value
    $('#company').dispatchEvent(new w.Event('change'))
  }
  function hidden(){
    assert.ok(detail?.hidden)
    assert.equal(detail.open,false)
    assert.equal(detail.querySelectorAll('tbody tr').length,0)
    assert.doesNotMatch(detail.textContent,/15,7|14,877/)
  }
  return {document,$,all,detail,requests,timers,reply,again,choose,hidden}
}

test('a legacy response still compares both readers with no rehearsal or extra request',async t=>{
  const {$,all,requests,reply,hidden}=await screen(t)
  hidden()
  $('#review').click()
  hidden()
  await reply(result())
  hidden()
  assert.deepEqual(requests.map(r=>r.path),['/candidata/resumen','/candidata/empresa/bruma'])
  assert.equal($('#open').getAttribute('href'),first.href)
  assert.equal($('#open').hidden,false)
  assert.deepEqual(all('#jobs code').map(el=>el.textContent),result().jobs.map(job=>job.id))
  assert.match($('#feedback').textContent,/Coinciden/)
})

test('a verified company discloses measured starts, adjacent durations and the full receipt-to-end time',async t=>{
  const {$,all,document,detail,requests,reply}=await screen(t)
  const reportHTML=$('#report').innerHTML
  $('#review').click()
  await reply({...result(),rehearsal})
  assert.equal(detail?.localName,'details')
  assert.equal(detail.hidden,false)
  assert.equal(detail.open,false)
  assert.equal($('#feedback').nextElementSibling,detail)
  assert.equal(detail.nextElementSibling,$('#jobs'))
  const summary=detail.querySelector('summary')
  assert.equal(summary.textContent.trim(),'Cómo se incorporó · 15,7 s')
  summary.focus()
  summary.click()
  assert.equal(detail.open,true)
  assert.equal(document.activeElement,summary)
  assert.match(detail.querySelector('caption').textContent,/15,672 s/)
  assert.match(detail.textContent,/web.*CLI.*una (sola )?empresa/i)
  assert.match(detail.textContent,/dos lectores del mapa.*suplemento/i)
  assert.match(detail.textContent,/lectura guardada.*proveedor.*logo.*MCP oficial.*en vivo.*MCP privado/is)
  assert.match(detail.querySelector('caption').textContent,/recepción/i)
  assert.deepEqual(all('#rehearsal th[scope=col]').map(el=>el.textContent),['Paso','Inicio','Duración'])
  assert.deepEqual(all('#rehearsal th[scope=row]').map(el=>el.textContent),[
    'Buscar el portal','Revisar ofertas','Preparar la ficha','Ubicar ofertas',
    'Preparar la búsqueda','Publicar el suplemento','Verificar el mapa'
  ])
  assert.deepEqual(all('#rehearsal tbody tr').map(row=>[...row.querySelectorAll('td')].map(e=>e.textContent)),[
    ['12 ms','9 ms'],['21 ms','19 ms'],['40 ms','5 ms'],['45 ms','637 ms'],['682 ms','81 ms'],
    ['763 ms','14,114 s'],['14,877 s','795 ms']
  ])
  assert.doesNotMatch(detail.textContent,/finding|verifying|%|jc_|example\.test/)
  assert.equal($('#report').innerHTML,reportHTML)
  assert.equal(requests.length,2)
})

test('tied starts, a zero offset and a minute boundary preserve exact intervals without echoing input',async t=>{
  const {$,detail,reply,again}=await screen(t)
  const raw='<img src=x onerror=alert(1)> private'
  const data={...rehearsal,ms:60001,stages:stages([0,0,1,2,3,4,60001]),note:raw}
  data.stages[1].label=raw
  $('#review').click()
  await reply({...result(),rehearsal:data})
  assert.equal(detail.hidden,false)
  assert.doesNotMatch(detail.textContent,/private|alert|onerror/)
  assert.equal(detail.querySelector('img,a,script'),null)
  assert.equal(detail.querySelector('summary span').textContent,'1 min')
  assert.match(detail.querySelector('caption').textContent,/1 min 0,001 s/)
  assert.equal(detail.querySelector('tr:first-child td').textContent,'0 ms')
  assert.equal(detail.querySelector('tbody tr:first-child td:last-child').textContent,'0 ms')
  assert.equal(detail.querySelector('tbody tr:last-child td:last-child').textContent,'0 ms')
  again()
  await reply({...result(),rehearsal:{...rehearsal,ms:870,stages:stages([0,1,2,3,4,5,6])}})
  assert.equal(detail.querySelector('summary span').textContent,'870 ms')
})

test('malformed rehearsal metadata never weakens or hides a successful live comparison',async t=>{
  const {$,detail,reply,again,hidden}=await screen(t)
  const {stages:valid}=rehearsal
  const bad=[null,false,[],{},'untrusted',...[
    {ms:-1},{ms:1.2},{ms:'15672'},{ms:Infinity},{ms:Number.MAX_SAFE_INTEGER+1},{ms:14876},
    {receipts:1},{receipts:'2'},{readers:0},{readers:3},{readers:'2'},
    {stages:null},{stages:{}},{stages:valid.slice(1)},{stages:[...valid,valid[0]]},
    {stages:[null,...valid.slice(1)]},{stages:[...valid].reverse()},
    {stages:[valid[1],...valid.slice(1)]},{stages:[{name:'<script>untrusted</script>',ms:0},...valid.slice(1)]},
    ...[-1,0.5,NaN,null,'12',22].map(ms=>({stages:[{name:'finding',ms},...valid.slice(1)]}))
  ].map(patch=>({...rehearsal,...patch}))]
  $('#review').click()
  await reply({...result(),rehearsal})
  for(const value of bad){
    again()
    await reply({...result(),rehearsal:value})
    hidden()
    assert.doesNotMatch(detail.textContent,/untrusted/)
    assert.match($('#feedback').textContent,/Coinciden/)
    assert.equal($('#mapcount').textContent,'2')
    assert.equal($('#mcpcount').textContent,'2')
    assert.equal($('#open').hidden,false)
    assert.equal($('#jobs').children.length,2)
  }
})

test('changing company clears an expanded trace immediately and a late response cannot restore it',async t=>{
  const {$,document,requests,reply,detail,choose,again,hidden}=await screen(t)
  $('#review').click()
  await reply({...result(),rehearsal})
  detail.querySelector('summary').focus()
  detail.open=true
  choose('lirio')
  hidden()
  assert.equal(document.activeElement,$('#company'))
  assert.equal($('#jobs').children.length,0)
  assert.equal($('#open').hidden,true)
  assert.equal(requests.at(-1).path,'/candidata/empresa/lirio')
  await reply(result(other))
  hidden()
  assert.equal($('#mapcount').textContent,'1')
  choose('bruma')
  const slow=requests.at(-1)
  choose('lirio')
  assert.equal(slow.options.signal.aborted,true)
  await reply(result(other))
  await reply({...result(),rehearsal},slow)
  hidden()
  assert.equal($('#open').getAttribute('href'),other.href)
  again()
  await reply({...result(other),rehearsal})
  assert.equal(detail.hidden,false)
  assert.equal(detail.open,false)
  detail.open=true
  again()
  hidden()
  requests.at(-1).reject(Error('private diagnostics'))
  await flush()
  hidden()
  assert.match($('#feedback').textContent,/No he podido/)
  assert.doesNotMatch($('#feedback').textContent,/private/)
})

test('rehearsal data cannot bypass version, reader, card, or timeout checks',async t=>{
  const {$,requests,timers,reply,again,hidden}=await screen(t)
  const {jobs}=result()
  $('#review').click()
  await reply({...result(),rehearsal})
  for(const patch of [{version:'old'},{href:other.href},{map:1},{mcp:0},{jobs:[]},
    {jobs:[jobs[0],jobs[0]]},{jobs:[jobs[0],{...jobs[1],url:'http://example.test/'}]}]){
    again()
    await reply({...result(),...patch,rehearsal})
    hidden()
    assert.match($('#feedback').textContent,/No he podido/)
    assert.equal($('#open').hidden,true)
    assert.equal($('#jobs').children.length,0)
  }
  again()
  assert.equal(timers.at(-1).ms,20000)
  timers.at(-1).timer.abort()
  assert.equal(requests.at(-1).options.signal.aborted,true)
  await reply({...result(),rehearsal})
  hidden()
  assert.match($('#feedback').textContent,/No he podido/)
})

test('closing aborts the active request and a queued close cannot cancel a new comparison',async t=>{
  const {$,requests,reply,detail,hidden}=await screen(t)
  $('#review').click()
  const slow=requests.at(-1)
  $('#close').click()
  await flush()
  assert.equal(slow.options.signal.aborted,true)
  await reply({...result(),rehearsal},slow)
  hidden()
  $('#review').click()
  await reply({...result(),rehearsal})
  detail.open=true
  $('#close').click()
  await flush()
  hidden()
  $('#review').click()
  $('#close').click()
  $('#review').click()
  await flush()
  assert.equal(requests.at(-1).options.signal.aborted,false)
  await reply({...result(),rehearsal})
  assert.equal(detail.hidden,false)
  assert.equal(detail.open,false)
})
