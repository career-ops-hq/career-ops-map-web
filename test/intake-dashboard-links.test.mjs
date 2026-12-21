import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {setImmediate as flush} from 'node:timers/promises'
import {JSDOM} from 'jsdom'

const read=file=>readFileSync(new URL('../intake/dashboard/'+file,import.meta.url),'utf8')
const html=read('index.html')
// Run the browser modules together in each window. No requests leave the fixture.
const client=['icons','activity','timing','app'].map(name=>
  read(name+'.mjs').replace(/^import .*$/gm,'').replace(/^export /gm,'')).join('\n')
const home='https://panel.example:8443/'
const candidate='https://panel.example:9443/candidata'
const pilot={a:'https://one.example',b:'https://two.example',pilot:'https://pilot.example/'}
const sample={id:'flora',name:'Flora',url:'https://flora.example/jobs',ats:'Example',n:4}
const now=Date.UTC(2026,1,1,12)
function snapshot(){
  return {now,summary:{days:[],groups:[],speed:{test:{n:0}}},history:{items:[],total:0},remote:{checked:now,online:true,
    live:{base:90,total:94,delta:4,version:'pilot',agree:true},
    queue:{rows:[],companies:1,totals:{web:3,cli:1,links:2,boards:1,ready:1,review:0,pending:0,active:0,mcp:0}}}}
}

async function panel(t,value,url=home){
  const w=new JSDOM(html,{url,runScripts:'outside-only',pretendToBeVisual:true}).window
  t.after(()=>w.close())
  const {document}=w,$=s=>document.querySelector(s),all=s=>[...document.querySelectorAll(s)]
  const links={...pilot}
  if(value!==undefined)links.candidate=value
  const requests=[],streams=[],errors=[]
  w.addEventListener('error',event=>errors.push(event.message))
  t.after(()=>assert.deepEqual(errors,[]))
  let feed,tick
  w.Date.now=()=>now
  Object.assign(w,{
    scrollTo(){},matchMedia:()=>({matches:false}),
    setInterval(fn){tick=fn;return 1},
    EventSource:class{
      constructor(path){streams.push(path);feed=this}
      close(){}
    },
    fetch:async(path,options)=>{
      requests.push({path,options})
      if(path==='/api/config')return {ok:true,json:async()=>({links,examples:[sample]})}
      if(path==='/api/run')return {ok:true,json:async()=>({id:'trial'})}
      throw Error('Unexpected request')
    }
  })
  await w.eval('(async()=>{\n"use strict"\n'+client+'\n})()')
  function tab(name){
    w.history.replaceState(null,'','#'+name)
    w.dispatchEvent(new w.HashChangeEvent('hashchange'))
  }
  const update=(frame=snapshot())=>feed.onmessage({data:JSON.stringify(frame)})
  assert.deepEqual(streams,['/api/live'])
  return {w,document,$,all,requests,streams,tab,update,tick}
}

test('the private comparison is accessible from Altas and Sistema without reading the candidate',async t=>{
  const {document,$,all,requests,streams,update,tab}=await panel(t,candidate)
  update()
  const anchor=$('#altas a')
  assert.ok(anchor)
  assert.equal(anchor.closest('form, #detail, #history'),null)
  assert.match($('#altas').textContent,/piloto.*edición candidata/is)
  anchor.focus()
  update()
  assert.equal(document.activeElement,anchor)
  tab('sistema')
  const system=$('#sistema a[href="'+candidate+'"]')
  assert.ok(system)
  for(const a of [anchor,system]){
    assert.equal(a.href,candidate)
    assert.equal(a.target,'_blank')
    assert.ok(a.relList.contains('noopener')&&a.relList.contains('noreferrer'))
    assert.match(a.textContent,/Comparar Map y MCP/i)
    assert.match(a.getAttribute('aria-label')||a.textContent,/edición candidata.*otra pestaña/)
  }
  system.focus()
  const changed=snapshot()
  changed.remote.live.total=95
  changed.remote.live.delta=5
  update(changed)
  assert.equal(document.activeElement,system)
  assert.match($('#sistema').textContent,/Total con el suplemento95/)
  update()
  assert.match($('#sistema').textContent,/suplemento/i)
  assert.match($('#sistema').textContent,/edición candidata/i)
  assert.match($('#sistema').textContent,/MCP local/i)
  assert.match($('#sistema').textContent,/MCP oficial/i)
  const reader=$('#sistema .grid a')
  reader.focus()
  update()
  assert.equal(document.activeElement,reader)
  assert.match($('#metrics').textContent,/Empresas del piloto/)
  assert.deepEqual(all('#metrics strong').map(node=>node.textContent),['4','1','4','0'])
  assert.equal($('#openMap').href,pilot.a+'/map')
  tab('rendimiento')
  assert.equal($('[data-tab]:not([hidden]) a[href="'+candidate+'"]'),null)
  tab('altas')
  assert.equal($('#altas a'),anchor)
  tab('sistema')
  assert.equal($('#sistema a[href="'+candidate+'"]'),system)
  update()
  assert.equal(all('a[href="'+candidate+'"]').length,2)
  assert.deepEqual(requests.map(r=>r.path),['/api/config'])
  assert.deepEqual(streams,['/api/live'])
})

test('the comparison accepts the same hostname across ports and direct Sistema loads',async t=>{
  for(const [url,target] of [[home,home+'candidata'],[home,'https://PANEL.example:443/candidata'],
    ['http://[::1]:8080/','http://[::1]:9090/candidata']]){
    const {$}=await panel(t,target,url+'#sistema')
    assert.equal($('#sistema').hidden,false)
    const href=new URL(target).href
    assert.ok($('#sistema a[href="'+href+'"]'))
    assert.ok($('#altas a[href="'+href+'"]'))
  }
})

test('missing or malformed destinations leave only the pilot links and never use a submission',async t=>{
  for(const value of [undefined,null,false,[candidate],{href:candidate},'','/candidata','//panel.example/candidata',
    'http://panel.example/candidata','https://panel.example.invalid/candidata','https://other.example/candidata',
    'https://reader@panel.example/candidata','https://:pass@panel.example/candidata','https://@panel.example/candidata',
    'https://panel.example:99999/candidata','https://panel.example@other.example/candidata',
    'https:panel.example/candidata','https://panel.example\\candidata',
    home+'Candidata',home+'other/../candidata',home+'candi\ndata',home+'%2e/candidata',home+'candidata/recorrido',
    ...['/','?','#','?test=1','#altas'].map(suffix=>candidate+suffix)]){
    const {$,all,requests,update,tab}=await panel(t,value)
    const frame=snapshot()
    frame.links={candidate}
    frame.remote.queue.rows=[{id:'one',name:'Flora',state:'pending',url:candidate,updated:now,trials:[]}]
    update(frame)
    assert.equal($('#altas a'),null)
    assert.match($('#altas').textContent,/piloto.*edición candidata/is)
    assert.equal($('#submit').disabled,false)
    tab('sistema')
    assert.deepEqual(all('#sistema a').map(a=>a.href),[pilot.a+'/map',pilot.b+'/map',pilot.pilot])
    assert.deepEqual(requests.map(r=>r.path),['/api/config'])
  }
})

test('only the pilot receipt opens the verified company and dated checks remain separate',async t=>{
  const {$,requests,tab,update}=await panel(t,candidate)
  const frame=snapshot()
  const result={version:'pilot',path:'/map/company/flora',matches:4}
  frame.remote.queue.rows=[{id:'one',name:'Flora',state:'ready',updated:now,started:now-5000,trials:[],
    result,verified:true,checks:{count:4,found:4,at:now,decision:'candidate'}}]
  update(frame)
  const receipt=$('#detail a')
  assert.equal(receipt.href,pilot.b+result.path)
  assert.match($('#detail').textContent,/MCP oficial4 de 4 encontradas/)
  assert.doesNotMatch($('#detail').textContent,/Publicación confirmada/)
  receipt.focus()
  update(frame)
  assert.equal($('#detail a'),receipt)
  frame.remote.live.version='later'
  update(frame)
  assert.equal($('#detail a'),null)
  assert.equal($('#altas a')?.href,candidate)
  tab('sistema')
  const delivery=$('#sistema .grid').lastChild
  assert.match(delivery.textContent,/MCP oficial · portales confirmados0/)
  const check=[...delivery.querySelectorAll('.kv')].find(row=>row.firstChild.textContent.startsWith('Flora · '))
  assert.match(check.firstChild.textContent,/\d{1,2}:\d{2}/)
  assert.equal(check.lastChild.textContent,'4 de 4 en el MCP oficial')
  assert.match(delivery.textContent,/consultas con fecha.*publicación se confirma por separado/i)
  assert.deepEqual(requests.map(r=>r.path),['/api/config'])
})

test('an empty pilot and an unconfirmed total stay distinct with a configured candidate',async t=>{
  const {$,update}=await panel(t,candidate)
  const frame=snapshot()
  frame.remote.live={agree:true,base:0,delta:0,total:0}
  frame.remote.queue.companies=0
  update(frame)
  assert.equal($('#metrics .tile:nth-child(3) small').textContent,'0 en el piloto')
  frame.remote.live={agree:false,base:0,delta:null,total:null}
  update(frame)
  assert.equal($('#metrics .tile:nth-child(3) strong').textContent,'—')
  assert.match($('#metrics .tile:nth-child(3) small').textContent,/Verificando/)
  assert.equal($('#altas a')?.href,candidate)
})

test('typing, a single explicit submission and its running clock survive live refreshes',async t=>{
  const {w,document,$,requests,update,tick}=await panel(t,candidate)
  update()
  const input=$('#url'),compare=$('#altas a')
  assert.ok(compare)
  assert.equal(input.value,sample.url)
  assert.equal($('#submitText').textContent,'Iniciar prueba')
  $('#mode [data-mode=pilot]').click()
  assert.equal(input.value,'')
  input.focus()
  input.value='https://panel.example:5443/candidata'
  input.dispatchEvent(new w.Event('input'))
  input.setSelectionRange(2,7)
  update()
  assert.equal(document.activeElement,input)
  assert.deepEqual([input.selectionStart,input.selectionEnd],[2,7])
  assert.equal($('#submitText').textContent,'Enviar al piloto')
  assert.equal(requests.length,1)
  $('#trial').requestSubmit()
  await flush()
  assert.deepEqual(requests.map(r=>r.path),['/api/config','/api/run'])
  const {kind,url,key}=JSON.parse(requests[1].options.body)
  assert.equal(kind,'pilot')
  assert.equal(url,input.value)
  assert.ok(key)
  assert.equal($('#speak').textContent,'Prueba recibida.')
  const frame=snapshot()
  frame.active='trial'
  frame.history={total:1,items:[{id:'trial',label:'Flora',kind:'pilot',started:now-1000,updated:now,state:'checking',
    events:[{state:'received',at:now-1000},{state:'checking',at:now-200}]}]}
  update(frame)
  const time=$('#detail .hero-time strong')
  assert.equal(time.textContent,'1,0 s')
  assert.equal($('#submit').disabled,true)
  compare.focus()
  update(frame)
  w.Date.now=()=>now+500
  tick()
  assert.equal(time.textContent,'1,5 s')
  assert.equal($('#detail .hero-time strong'),time)
  assert.equal(document.activeElement,compare)
  assert.equal(compare.href,candidate)
  assert.equal(requests.length,2)
})
