import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {JSDOM} from 'jsdom'
import {loadJourney} from '../intake/dashboard/journey.mjs'

const source=ext=>readFileSync(new URL('../intake/dashboard/journey.'+ext,import.meta.url),'utf8')
const html=source('html')
const first={name:'Lirio',ats:'A',jobs:3,map:3,mcp:3,elapsedMs:2400,channels:['web','community'],href:'/map/one'}
const other={name:'Lirio',ats:'B',jobs:1,map:1,mcp:1,elapsedMs:350,channels:['scanner'],href:'/map/two'}
// The same portal arrives twice. An unrelated read completes but stays
// outside the candidate, so neither the waves nor the channels are totals.
const trial={
  state:'ready',builtAt:'2026-02-01T01:03:04+02:00',
  before:12000,added:18,removed:51,base:11967,listed:11971,checked:4,
  selected:4,read:3,waiting:2,requests:12,providers:2,peak:2,
  boards:[first,{...first,channels:['discovery']},other],
  waves:[{state:'done',providers:['A','B'],jobs:7,elapsedMs:3000}]
}

function frame(t){
  const {window}=new JSDOM(html)
  t.after(()=>window.close())
  const doc=window.document,$=query=>doc.querySelector(query)
  const all=query=>Array.from(doc.querySelectorAll(query))
  const requests=[]
  const show=overrides=>loadJourney(doc,async(path,options)=>{
    requests.push({path,options})
    return {ok:true,json:async()=>structuredClone({...trial,...overrides})}
  })
  const values=()=>Object.fromEntries(all('[data-count]').map(node=>[node.dataset.count,node.textContent]))
  function unavailable(){
    assert.equal($('#status').dataset.state,'unavailable')
    assert.equal($('#figures').hidden,true)
    assert.equal($('time'),null)
    assert.ok(all('[data-count]').every(node=>!node.textContent))
    assert.doesNotMatch(doc.body.textContent,/\d|NaN|undefined|Invalid Date/)
    assert.equal(all('.route>li').length,4)
    assert.equal(all('a[download]').length,2)
  }
  return {doc,$,all,requests,show,values,unavailable}
}

test('the private guide, both publication paths and downloads work without a summary or scripts',t=>{
  const {doc,$,all}=frame(t)
  assert.equal(doc.documentElement.lang,'es')
  assert.equal(all('h1').length,1)
  assert.match($('.scope').textContent,/Ensayo privado/)
  assert.match($('.intro').textContent,/sin desplegar.*cerrar la página/)
  assert.deepEqual(all('.branches li').map(el=>el.textContent.trim()),
    ['Buzón web y CLI','Aportaciones','Descubrimiento','Map en la web','MCP privado'])
  assert.match($('.route').textContent,/Studio.*espacia.*proveedor.*edición anterior/s)
  assert.match($('.route').textContent,/identidad.*permiso.*misma edición.*ambas búsquedas/s)
  assert.match($('.publication').textContent,/suplemento.*aprobadas.*consolidación.*MCP oficial.*Canónico/s)
  assert.equal($('#figures').hidden,true)
  assert.equal($('#status').getAttribute('role'),'status')
  assert.doesNotMatch(doc.body.textContent,/\d/)
  assert.deepEqual(all('nav a').map(a=>a.getAttribute('href')),['/candidata','/candidata/panel'])
  assert.deepEqual(all('a[download]').map(a=>[a.getAttribute('href'),a.download,a.hreflang]),[
    ['/candidata/dossier.md','dossier.md','es'],['/candidata/architecture.md','architecture.md','en']
  ])
  assert.equal(all('a').length,4)
  assert.equal($('form,button,input,iframe,[style],style,script:not([src])'),null)
  assert.ok(all('*').every(node=>node.getAttributeNames().every(name=>!name.startsWith('on'))))
  assert.deepEqual(all('[src]').map(node=>node.getAttribute('src')),['/candidata/journey.mjs','/candidata/mark.svg'])
  assert.equal($('script').type,'module')
  assert.deepEqual(all('link').map(node=>node.getAttribute('href')),['/candidata/mark.svg','/candidata/journey.css'])
  assert.deepEqual(source('css').match(/url\([^)]+\)/g),["url('/candidata/sans.woff2')"])
})

test('one local GET separates the earlier Map, MCP baseline and additions verified in both readers',async t=>{
  const {doc,$,show,values,requests}=frame(t)
  $('nav a').focus()
  await show()
  assert.equal(doc.activeElement,$('nav a'))
  assert.equal(requests.length,1)
  assert.equal(requests[0].path,'/candidata/resumen')
  const {method,mode,cache,redirect,body,signal}=requests[0].options
  assert.deepEqual([method,mode,cache,redirect,body],['GET','same-origin','no-store','error',undefined])
  assert.ok(signal instanceof AbortSignal)
  assert.equal($('#status').dataset.state,'ready')
  assert.equal($('time').dateTime,'2026-01-31T23:03:04.000Z')
  assert.match($('time').textContent,/23:03:04 UTC/)
  assert.equal($('#figures').hidden,false)
  assert.deepEqual(values(),{
    before:'12.000',added:'18 altas',removed:'51 bajas',base:'11.967',listed:'11.971',
    checked:'4 nuevas verificadas en Map y el MCP privado',selected:'4',read:'3',waiting:'2',
    requests:'12',providers:'2',peak:'2'
  })
  $('summary').click()
  assert.ok($('details').open)
  assert.equal(requests.length,1)
})

test('a single new posting and a trial with no additions make different claims',async t=>{
  const {show,values,$}=frame(t)
  await show({before:100,added:1,removed:1,base:100,listed:101,checked:1,boards:[other]})
  assert.equal(values().added,'1 alta')
  assert.equal(values().removed,'1 baja')
  assert.equal(values().checked,'1 nueva verificada en Map y el MCP privado')
  await show({listed:trial.base,checked:0,boards:[],selected:1,read:1,waiting:1})
  assert.equal($('#figures').hidden,false)
  assert.equal(values().listed,values().base)
  assert.match(values().checked,/Sin ofertas nuevas/)
})

test('a portal outside the candidate cannot inflate or erase the verified subset',async t=>{
  const {show,values,$,unavailable}=frame(t)
  const pending={...first,name:'Azahar',map:0,mcp:0,href:undefined}
  const boards=[...trial.boards,pending,{...pending,name:'Olmo',jobs:0}]
  await show({boards})
  assert.equal($('#status').dataset.state,'ready')
  assert.equal(values().checked,'4 nuevas verificadas en Map y el MCP privado')
  assert.equal(values().waiting,'2')
  await show({boards,listed:trial.listed+pending.jobs,checked:trial.checked+pending.jobs})
  unavailable()
  await show({boards:[{...first,mcp:0},first,other]})
  unavailable()
})

test('partial checks, conflicting nominations and impossible counts suppress the full ledger',async t=>{
  const {show,unavailable}=frame(t)
  await show()
  for(const patch of [
    {state:'checking'},{state:'reading'},{state:'held'},{state:'constructor'},
    {builtAt:'2026-02-30T12:15:00Z'},{builtAt:'2026-03-01T15:00:00'},{builtAt:null},
    {before:10},{added:-1},{removed:50},{listed:trial.base},{checked:3},{checked:5},
    {selected:2},{read:1},{waiting:1.5},{requests:'12'},{providers:Infinity},{peak:13},
    {before:2**53},{boards:[]},{boards:null},{boards:[first,null]},
    {boards:[first,{...other,mcp:0}]},{boards:[first,{...other,map:'1'}]},
    {boards:[first,other,{...first,map:2}]},{boards:[first,other,{...first,href:'/map/another'}]},
    {boards:[first,{...other,ats:'A'}]},{boards:[first,{...other,name:' '}]}
  ]){
    await show(patch)
    unavailable()
  }
})

test('failed reads clear earlier values, retain the explanation and never expose server text',async t=>{
  const {doc,show,unavailable,$}=frame(t)
  for(const reader of [
    async()=>{throw Error('private response')},
    async()=>({ok:false,json:async()=>trial}),
    async()=>({ok:true,json:async()=>JSON.parse('private response')}),
    async()=>({ok:true,json:async()=>null})
  ]){
    await show()
    await loadJourney(doc,reader)
    unavailable()
    assert.match($('#status').textContent,/resumen privado|verificar/)
    assert.doesNotMatch(doc.body.textContent,/private response/)
  }
})

test('the summary cannot supply text, markup or destinations to the guide',async t=>{
  const {doc,show,all,$}=frame(t)
  const literal='<img src="https://invalid.example/" onerror="bad()">'
  const links=all('a').map(a=>a.getAttribute('href'))
  await show({boards:[{...first,name:literal,ats:literal,href:'//invalid.example',channels:[literal]},other],
    webUrl:literal,statusUrl:literal,waves:[{providers:[literal]}]})
  assert.equal($('#figures').hidden,false)
  assert.deepEqual(all('a').map(a=>a.getAttribute('href')),links)
  assert.doesNotMatch(doc.body.innerHTML,/invalid\.example|onerror/)
})
