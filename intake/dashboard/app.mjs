import {icon} from './icons.mjs'
import {groupActivity} from './activity.mjs'
import {timeline,stageLabel,duration} from './timing.mjs'

// Escape by construction: all employer data is text. Only server-owned
// destinations and explicitly projected local assets can become links.
const $=id=>document.getElementById(id)
function el(tag,css,...children){
  const node=document.createElement(tag)
  if(css)node.className=css
  node.append(...children.filter(x=>x!=null))
  return node
}
const txt=(t,c)=>el('span',c,t)
const div=(c,...nodes)=>el('div',c,...nodes)
const strong=t=>el('strong','',t)
const small=t=>el('small','',t)
const paragraph=t=>el('p','explain',t)
const num=new Intl.NumberFormat('es-ES',{useGrouping:'always'})
const n=v=>Number.isFinite(v)?num.format(v):'—'
const plural=(v,one,many)=>n(v)+' '+(v===1?one:many)
const posts=v=>plural(v,'oferta','ofertas')
const shortTime=new Intl.DateTimeFormat('es-ES',{hour:'2-digit',minute:'2-digit',second:'2-digit'})
const shortDate=new Intl.DateTimeFormat('es-ES',{day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'})
const localTime=at=>Number.isFinite(at)?shortTime.format(at):'—'
const stamp=at=>at?shortDate.format(at):'—'
const link=(text,url,css='button subtle')=>{
  const a=el('a',css,txt(text),icon('arrowUp'))
  a.target='_blank'
  a.rel='noopener noreferrer'
  a.href=url
  return a
}
function candidateURL(value){
  // Check the literal route too. URL normalizes dot segments and can
  // report empty fields even when @, ? or # was supplied.
  if(typeof value!=='string'||!/^[a-zA-Z]+:\/\/[^@/?#\\\s]+\/candidata$/.test(value))return
  try{
    const url=new URL(value)
    if(url.protocol===location.protocol&&url.hostname===location.hostname)return url.href
  }catch{}
}
function candidateNote(value){
  const note=div('resources subhead',
    txt('Las cifras son del piloto. La edición candidata usa otro catálogo de prueba y un MCP local.','sub'))
  const candidate=candidateURL(value)
  if(candidate){
    const compare=link('Comparar Map y MCP',candidate)
    compare.append(txt(' en la edición candidata (se abre en otra pestaña)','sr'))
    note.append(compare)
  }
  return note
}
const kv=(name,value,css='')=>div('kv',txt(name),txt(value,'v '+css))
const title=(label,symbol)=>div('subhead',icon(symbol),el('h2','',label))
function shape(tag,attrs){
  const node=document.createElementNS('http://www.w3.org/2000/svg',tag)
  for(const [key,value] of Object.entries(attrs))node.setAttribute(key,value)
  return node
}

const pages={altas:'Altas de empresas',rendimiento:'Rendimiento',sistema:'Estado del sistema'}
const completed=new Set(['ready','empty','paused','excluded','failed','review','pending','known'])
const waiting=new Set(['pending','review','paused','failed'])
const pendingRow=row=>waiting.has(row.state)||!completed.has(row.state)
const shortLabels={ready:'En el mapa',review:'En revisión',empty:'Sin ofertas',known:'Ya existía',
  excluded:'Excluida',failed:'Error',paused:'En pausa',pending:'Pendiente',queued:'En cola',publishing:'Publicando'}
const why={
  replayed:'Estos resultados proceden de una lectura guardada. La copia de prueba se ha cerrado y el mapa compartido sigue igual.',
  published:'Las ofertas ya se pueden buscar en las dos réplicas del piloto.',
  existing:'La empresa ya estaba en el piloto. Se comprobó de nuevo en los dos mapas, sin volver a importarla.',
  known:'El registro ya conoce este portal. No se ha creado otra alta.',
  review:'Se ha guardado el enlace. Hace falta confirmar a qué portal de empleo corresponde.',
  rejected:'El enlace no ha superado las condiciones de admisión.',
  waiting:'El enlace queda en la bandeja del piloto. Falta procesarlo o confirmar que la edición ya es visible.',
  unconfirmed:'El formulario guardó el enlace, pero no confirmó el seguimiento. Revisa la bandeja antes de repetir.',
  interrupted:'Se interrumpió la prueba. El cronómetro se detuvo en el último paso registrado. Comprueba el piloto antes de reintentar.',
  error:'No se pudo confirmar el resultado. Revisa el estado del sistema antes de repetir.',
  invalid:'El formulario no pudo confirmar este enlace.',
  changed:'Ha cambiado la fuente o su autorización. Hace falta revisar la muestra.',
  empty:'El portal no devolvió ofertas verificables.',retry:'No se confirmó la publicación. Revisa las réplicas antes de repetir.',
  offline:'No se pudo contactar con el servicio.',expired:'La autorización de la muestra ha caducado.',
  capacity:'Se ha alcanzado la capacidad de esta edición.'
}
const modes={test:'Ensayo local',pilot:'Envío al piloto',cloud:'Piloto compartido'}
const registryLabels={candidate:'Candidata',registered:'Admitida',stopped:'Detenida',retired:'Retirada',review:'En revisión'}
const pane=()=>Object.hasOwn(pages,location.hash.slice(1))?location.hash.slice(1):'altas'
let config,frame,stream,offset=0,mode='test',busy=false,connected=false,selection=null,lastActive=null
let showDays=7,speedMode='test',historyRows=[],moreRows=[],requested=null,activeClock=null
const samples=()=>config?.examples??[]
const definitions={test:'',pilot:''}
const remote=()=>frame?.remote
const queue=()=>remote()?.queue
const live=()=>remote()?.live
const now=()=>Date.now()+offset
for(const i of document.querySelectorAll('i[data-icon]'))i.replaceWith(icon(i.dataset.icon))

function status(row){
  const {state,kind}=row
  if(state==='ready'&&kind==='test')return 'Verificada'
  if(state==='ready'&&row.reason==='existing')return 'Ya visible'
  return shortLabels[state]||'En curso'
}
function badge(row){
  const c=['ready','known'].includes(row.state)?'ok':
    ['failed','excluded'].includes(row.state)?'bad':completed.has(row.state)?'wait':'busy'
  return txt(status(row),'pill '+c)
}
function face(row){
  const pic=txt('','face'+(row.kind==='test'?' test':''))
  const fallback=()=>{pic.removeAttribute('data-image');pic.replaceChildren(row.kind==='test'?icon('lab'):txt(row.name.slice(0,1).toUpperCase()))}
  // The local journal can arrive before the first live proof. Only that
  // proof enables the asset route. Don't request stale logos on startup.
  const logo=row.kind==='test'?null:row.result?.logo
  const visible=logo&&queue()?.rows.some(r=>r.result?.logo===logo)
  if(visible&&/^\/map-assets\/[0-9a-f]{24}-logo\.webp$/.test(logo)){
    const img=new Image()
    img.alt=''
    img.onerror=fallback
    pic.setAttribute('data-image','')
    img.src=logo
    pic.append(img)
  }else fallback()
  return pic
}
const org=(row,line)=>div('org',face(row),div('text',strong(row.name),small(line)))
function setLive(){
  const ok=connected&&remote()?.online
  $('live').className='live '+(ok?'ok':connected&&!remote()?'':'bad')
  $('liveText').textContent=ok?'En directo':!connected?'Reconectando':remote()?'Datos parciales':'Conectando'
  const alert=!connected&&frame?'Se ha perdido la conexión. Conservamos la última lectura y estamos reconectando.':
    connected&&remote()&&!remote().online?'La cola no responde. Se conserva la última lectura disponible.':
    connected&&remote()&&!live()?.agree?'Las dos réplicas aún no confirman la misma edición. Los enlaces sin verificar quedan en espera.':''
  $('warning').textContent=alert
  $('warning').hidden=!alert
  $('updated').textContent=remote()?.checked?'Última comprobación · '+localTime(remote().checked):''
  formState()
}
const tile=(name,symbol,value,desc)=>div('tile',div('tile-label',icon(symbol),txt(name)),strong(n(value)),small(desc))
function metrics(){
  const q=queue(),t=q?.totals,m=live()
  const toReview=q?.rows.filter(pendingRow).length
  const pending=t?Math.max(t.review+t.pending,toReview):null
  const pendingText=t?[t.review&&n(t.review)+' en revisión',t.pending&&n(t.pending)+' sin asignar',
    t.active&&n(t.active)+' en curso'].filter(Boolean).join(' · '):''
  $('metrics').replaceChildren(
    tile('Envíos · 30 días','inbox',t?t.web+t.cli:null,t?n(t.web)+' web · '+n(t.cli)+' CLI':'Esperando la cola'),
    tile('Empresas del piloto','office',q?.companies,t?plural(t.links,'enlace','enlaces')+' · '+plural(t.boards,'portal','portales'):'Esperando la cola'),
    tile('Ofertas añadidas','case',m?.delta,Number.isFinite(m?.total)?n(m.total)+' en el piloto':'Verificando el piloto'),
    tile('Pendientes','hour',pending,t?(pending?pendingText||'Esperando confirmación':'Sin altas en espera'):'Esperando la cola'))
  if(q?.limited)$('metrics').children[1].querySelector('small').textContent='En el tramo observado'
}
function formState(){
  const input=$('url')
  const s=samples().find(x=>x.url===input.value.trim())
  const test=mode==='test'
  const active=!!frame?.active||busy
  $('clear').hidden=!input.value
  $('submit').disabled=!config||!connected||active||(test?!s:!input.value.trim())
  $('submitText').textContent=active?'En curso…':test?'Iniciar prueba':'Enviar al piloto'
  for(const b of $('examples').children)b.setAttribute('aria-pressed',String(b.dataset.sample===s?.id))
  const hint=test?s?s.ats+' · Lectura guardada. Se procesa desde cero, sin publicar ni gastar créditos.':
      'Elige un ejemplo para ensayarlo. Para otra web, usa «Enviar al piloto».':
    s?'Se guardará el enlace y se intentará publicar en el piloto con la lectura revisada.':
      'Se guarda en el piloto privado. Las empresas sin revisión quedan en la bandeja. Sin compras.'
  if($('hint').textContent!==hint)$('hint').replaceChildren(icon(test?'lab':'info'),txt(hint))
}
function chooseMode(kind){
  const current=$('url').value
  definitions[mode]=current
  // Carry an address the operator pasted before choosing a destination.
  // Never prefill a live submission with a default rehearsal suggestion.
  if(kind==='pilot'&&mode==='test'&&current.trim()&&!samples().some(s=>s.url===current.trim()))
    definitions.pilot=current
  mode=kind
  for(const b of $('mode').children)b.setAttribute('aria-pressed',String(b.dataset.mode===mode))
  $('url').value=definitions[mode]
  $('message').hidden=true
  formState()
}
function examples(){
  $('examples').replaceChildren(...samples().map(row=>{
    const button=el('button','chip',row.name)
    button.type='button'
    button.dataset.sample=row.id
    button.title=row.ats+' · '+posts(row.n)
    button.onclick=()=>{
      $('url').value=row.url
      requested=null
      $('message').hidden=true
      formState()
    }
    return button
  }))
}
function announce(text,alert=false){
  $('speak').textContent=text
  if(alert){$('message').textContent=text;$('message').hidden=false}
}
function select(id,scroll=true){
  selection=id
  renderHistory()
  if(scroll&&matchMedia('(max-width:760px)').matches)$('detail').scrollIntoView({
    block:'start',behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'instant':'smooth'})
}
function requestKey(){
  return Array.from(crypto.getRandomValues(new Uint8Array(16)),b=>b.toString(16).padStart(2,'0')).join('')
}
async function submit(e){
  e.preventDefault()
  if($('submit').disabled)return
  const url=$('url').value.trim(),kind=mode
  if(!requested||requested.url!==url||requested.kind!==kind)requested={kind,url,key:requestKey()}
  $('message').hidden=true
  busy=true
  formState()
  try{
    const reply=await fetch('/api/run',{method:'POST',headers:{'Content-Type':'application/json','X-Map-Action':'trial'},
      body:JSON.stringify(requested),signal:AbortSignal.timeout(15000)})
    const data=await reply.json()
    if(!reply.ok&&reply.status!==409){
      requested=null
      return announce(reply.status===400?'Introduce una web pública de empresa o un enlace a su portal de empleo.':
        reply.status===429?'Demasiados intentos. Espera un minuto.':'No se pudo iniciar. Comprueba la conexión al Studio.',true)
    }
    requested=null
    if(!data.id)throw Error()
    $('scope').value='all'
    $('filter').value=''
    select(data.id)
    announce(data.status==='busy'?'Ya hay un alta en curso.':'Prueba recibida.')
  }catch{announce('No se confirmó el inicio. Si reintentas el mismo enlace, se recuperará la petición.',true)}
  finally{busy=false;formState()}
}

// Keep the selected record and keyboard focus while fresh frames arrive.
// The input and mode controls live outside this tree.
let previousList='',previousDetail=''
function rows(){
  const cloud=(queue()?.rows??[]).map((r,i)=>({...r,kind:'cloud',id:'cloud-'+(r.id||i)}))
  const local=[...(frame?.history.items??[]),...moreRows].map(r=>({...r,
    name:r.label.replace(/(\S) - Nuestras ofertas de Empleo$/i,'$1')}))
  const distinct=[...new Map([...cloud,...local].map(r=>[r.id,r])).values()]
  return distinct.sort((a,b)=>b.updated-a.updated||b.started-a.started)
}
function recordButton(row){
  const summary=row.result?posts(row.result.matches):row.kind==='cloud'?plural(row.aliases,'enlace','enlaces'):
    row.completed?duration(row.completed-row.started):'En curso'
  const company=row.activity??(row.kind==='cloud'?row:null)
  const note=company?plural(company.web+company.cli,'envío','envíos')+' · '+stamp(row.updated):modes[row.kind]+' · '+stamp(row.started)
  const timing=row.result&&row.completed?small(duration(row.completed-row.started)):null
  const button=el('button','record',org(row,note),badge(row),div('right',txt(summary),timing),icon('right'))
  button.lastChild.classList.add('chev')
  button.type='button'
  button.dataset.row=row.id
  button.setAttribute('aria-pressed',String(row.id===selection))
  button.onclick=()=>select(row.id)
  return button
}
function renderHistory(){
  historyRows=rows()
  const scope=$('scope').value
  const filter=$('filter').value.trim().toLocaleLowerCase('es')
  const source=scope==='all'||scope==='waiting'?groupActivity(historyRows,frame?.active):historyRows
  const visible=source.filter(r=>scope==='all'||(scope==='cloud'&&r.kind==='cloud')||
    (scope==='runs'&&r.kind!=='cloud')||(scope==='waiting'&&pendingRow(r)))
    .filter(r=>(r.name+' '+(r.host??'')).toLocaleLowerCase('es').includes(filter))
  if(!selection||!visible.find(r=>r.id===selection)){
    selection=visible.find(r=>r.id===frame?.active)?.id||visible[0]?.id
  }
  const key=JSON.stringify([scope,!!filter,!!remote(),selection,visible.map(v=>[v.id,v.state,v.updated,v.result?.version,v.name,
    v.activity?.web??v.web,v.activity?.cli??v.cli])])
  if(previousList!==key){
    const focus=document.activeElement?.dataset.row
    previousList=key
    $('history').replaceChildren(...visible.map(recordButton))
    if(!visible.length)$('history').append(div('empty',filter?'No hay coincidencias en la actividad cargada.':
      scope==='runs'?'Aún no has hecho pruebas. Elige un ejemplo para comenzar.':
      scope==='waiting'?'Todo al día. No hay altas pendientes.':remote()?'Aún no hay actividad.':'Leyendo los envíos…'))
    if(focus)Array.from($('history').children).find(b=>b.dataset.row===focus)?.focus({preventScroll:true})
  }
  $('more').hidden=scope==='cloud'||!frame||frame.history.total<=historyRows.filter(r=>r.kind!=='cloud').length
  detail(visible.find(r=>r.id===selection))
}
function timeRow(name,value,active=false){
  const row=el('li','time-row',div('stage-label',icon(active?'refresh':'check'),txt(name)),txt(value,'time'))
  row.dataset.state=active?'active':'done'
  return row
}
const stripColors=['#b57644','#d99454','#ffd393','#87d5ad','#8ebaee','#c5a8e8','#ffad61','#76d8bb','#e7c688']
function strip(steps){
  const chart=shape('svg',{viewBox:'0 0 1000 8',preserveAspectRatio:'none',class:'stage-line','aria-hidden':'true'})
  const total=steps.reduce((s,x)=>s+(x.ms??0),0)
  if(!total)return chart
  let start=0
  for(const [i,s] of steps.entries()){
    if(!s.ms)continue
    const width=s.ms/total*1000
    const part=shape('rect',{x:start,y:0,width,height:8,fill:stripColors[i%stripColors.length]})
    const t=shape('title',{})
    t.textContent=s.label+' · '+duration(s.ms)
    part.append(t)
    chart.append(part)
    start+=width
  }
  return chart
}
function renderClock(root,row){
  const observed=timeline(row.events,now())
  const group=div('hero-time',txt(observed.finished?'Tiempo de la prueba':'Tiempo transcurrido'),strong(duration(observed.elapsed)))
  const list=el('ol','steps')
  for(const step of observed.steps){
    if(completed.has(step.state))continue
    list.append(timeRow(step.label,duration(step.ms),step.active))
  }
  let chart=strip(observed.steps)
  root.append(group,chart,list)
  if(!observed.finished){
    let updated=observed.elapsed
    activeClock=()=>{
      const next=timeline(row.events,now())
      group.lastChild.textContent=duration(next.elapsed)
      const current=list.querySelector('[data-state=active] .time')
      if(current)current.textContent=duration(next.steps.at(-1)?.ms)
      if(next.elapsed-updated>=350){
        const nextChart=strip(next.steps)
        chart.replaceWith(nextChart)
        chart=nextChart
        updated=next.elapsed
      }
    }
  }
}

function renderCloud(root,row){
  const lines=row.historical
  if(lines?.length){
    const last=lines.at(-1).ms
    const steps=lines.map((s,i)=>({
      label:({finding:'Asignar el trabajo',indexing:'Recuperar el lote',publishing:'Verificar y publicar'})[s.state]||stageLabel(s.state),
      ms:s.ms-(lines[i-1]?.ms??0)
    }))
    root.append(div('hero-time',txt('Último intento medido'),strong(duration(last))),strip(steps),
      el('ol','steps',...steps.map(r=>timeRow(r.label,duration(r.ms)))),
      paragraph('Es el tiempo de recuperación tras una interrupción. La espera inicial y la validación final quedaron fuera de esta medición.'))
  }else root.append(kv('Primera recepción',stamp(row.started)),kv('Último movimiento',stamp(row.updated)),kv('Intentos del Studio',n(row.attempts)))
  if(!row.verified){
    root.append(paragraph(row.state==='publishing'?'Esperando que los dos mapas devuelvan la misma versión y las mismas ofertas.':
      row.state==='review'||row.state==='pending'?'Se conserva el enlace hasta que se revise su portal de empleo.':stageLabel(row.state)))
  }
  renderSource(root,row)
}
function renderSource(root,row){
  const stats=el('details','source-info',el('summary','',txt('Procedencia y reintentos'),icon('chevron')),
    kv('Envíos web · 30 días',n(row.web)),kv('Envíos por CLI · 30 días',n(row.cli)),kv('Pista del catálogo',row.catalog?'Sí':'Sin constancia'),
    kv('Enlaces agrupados',n(row.aliases)),kv('Intentos de procesamiento',n(row.attempts)),kv('Primera recepción',stamp(row.started)))
  root.append(stats)
}
function detail(row){
  const elDetail=$('detail')
  const shared=row?.kind==='pilot'?historyRows.find(s=>s.kind==='cloud'&&s.trials?.includes(row.id)):null
  const stampKey=JSON.stringify([row,shared,remote()?.online,live()?.version,!!config])
  if(stampKey===previousDetail)return
  previousDetail=stampKey
  activeClock=null
  if(!row){
    elDetail.replaceChildren(el('h2','', 'Seguimiento'),div('placeholder',remote()?'Elige una empresa o inicia una prueba para ver cada paso.':'Consultando la bandeja…'))
    return
  }
  const panel=document.createDocumentFragment()
  panel.append(div('box-title',el('h2','','Seguimiento'),badge(row)))
  const sample=samples().find(s=>s.id===row.sample)
  const line=[sample?.ats??row.host,modes[row.kind]].filter(Boolean).join(' · ')
  panel.append(org(row,line))
  if(row.kind==='cloud')renderCloud(panel,row)
  else{
    renderClock(panel,row)
    const description=why[row.reason]||(row.kind==='test'?'Se procesa en una copia aislada del mapa. Puedes salir y volver.':'El Studio está preparando el alta. Puedes salir y volver.')
    panel.append(paragraph(description))
  }
  if(shared&&completed.has(row.state)&&!row.result){
    const current=el('button','button subtle',txt('Ver estado actual · '+status(shared)),icon('right'))
    current.onclick=()=>{$('scope').value='cloud';$('filter').value='';select(shared.id)}
    panel.append(current)
  }
  const result=shared?.result??row.result
  if(result){
    const historic=row.kind!=='test'&&result.version!==live()?.version
    const verified=row.kind==='test'||(!historic&&live()?.agree&&remote()?.online&&(row.kind==='cloud'?row:shared)?.verified)
    const mcp=shared?.mcp??row.mcp,check=shared?.checks??row.checks
    panel.append(div('proof',txt(posts(result.matches),'status ok'),
      txt(verified?'2 de 2 mapas':historic&&live()?.version?'Edición anterior':'Sin verificar','status'+(verified?' ok':'')),
      row.kind==='test'?txt('Prueba local','status'):null))
    if(row.kind!=='test'&&config&&verified)panel.append(link('Ver '+posts(result.matches)+' en el mapa',config.links.b+result.path))
    if(row.kind!=='test'){
      const official=mcp?'Publicación confirmada':check?.at?n(check.found)+' de '+n(check.count)+' encontradas':'Sin confirmación'
      panel.append(div('mini-title','Catálogo de career-ops'),
        kv('MCP en el Studio',check?plural(check.count,'ficha validada','fichas validadas'):'Sin verificar',check?'ok':''))
      if(check?.decision)panel.append(kv('Fuente en el registro local',registryLabels[check.decision],
        check.decision==='registered'?'ok':'gold'))
      panel.append(
        kv('MCP oficial',official,mcp?'ok':'gold'))
      if(!mcp&&check?.decision==='candidate'&&!check.found)
        panel.append(paragraph('Para que las ofertas lleguen al MCP oficial, el registro debe admitir el portal y Canónico publicar una edición que las incluya.'))
      if(!mcp&&(check?.registryAt||check?.at))panel.append(paragraph(
        [check.registryAt&&'Registro local · '+stamp(check.registryAt),check.at&&'Consulta por identificador · '+stamp(check.at)].filter(Boolean).join(' / ')))
    }
    if(row.kind==='test'&&result.examples?.length){
      panel.append(div('mini-title','Resultados de la prueba'))
      for(const post of result.examples)panel.append(div('job',strong(post.title),post.location?small(post.location):null))
    }
  }
  if(row.activity&&row.kind==='pilot')renderSource(panel,row.activity)
  if(sample&&row.kind!=='cloud'&&completed.has(row.state)){
    const retry=el('button','button subtle retry',icon('refresh'),txt('Preparar otro ensayo'))
    retry.onclick=()=>{
      chooseMode('test')
      $('url').value=sample.url
      formState()
      $('submit').focus({preventScroll:true})
      $('trial').scrollIntoView({block:'center'})
    }
    panel.append(retry)
  }
  elDetail.replaceChildren(panel)
}
$('more').onclick=async()=>{
  $('more').disabled=true
  try{
    const offset=historyRows.filter(r=>r.kind!=='cloud').length
    const response=await fetch('/api/history/'+offset)
    if(!response.ok)throw Error()
    moreRows.push(...(await response.json()).items)
    renderHistory()
  }catch{announce('No se pudo cargar el histórico. Reintenta en unos segundos.',true)}
  finally{$('more').disabled=false}
}

// Daily observations use UTC, just like D1. A blank date before the first
// observed receipt is not presented as evidence that nobody visited Map.
function buttonGroup(values,current,name,act){
  const box=div('segment')
  box.setAttribute('role','group')
  box.setAttribute('aria-label',name)
  for(const [key,text] of values){
    const button=el('button','',text)
    button.setAttribute('aria-pressed',String(current===key))
    button.onclick=()=>act(key)
    box.append(button)
  }
  return box
}
function traffic(){
  const data=frame.summary.days
  const days=[]
  const start=Date.parse(new Date(now()).toISOString().slice(0,10)+'T00:00:00Z')
  for(let i=showDays-1;i>=0;i--){
    const day=new Date(start-i*86400000).toISOString().slice(0,10)
    days.push(data.find(d=>d.day===day)||{day,web:0,cli:0})
  }
  const value=div('chart-value')
  const label=d=>d.day.slice(8)+'/'+d.day.slice(5,7)
  const show=d=>{value.textContent=label(d)+' · '+n(d.web)+' web · '+n(d.cli)+' CLI'}
  const width=matchMedia('(max-width:760px)').matches?320:520
  const chart=shape('svg',{viewBox:'0 0 '+width+' 185',class:'chart',role:'group','aria-label':'Envíos por canal y día, en UTC'})
  const maximum=Math.max(2,...days.map(d=>d.web+d.cli))
  const tick=Math.ceil(maximum/3),unit=138/(tick*3)
  for(let i=0;i<4;i++){
    const y=151-tick*i*unit
    const text=shape('text',{x:0,y:y+4})
    text.textContent=n(tick*i)
    chart.append(shape('line',{x1:29,x2:width-2,y1:y,y2:y}),text)
  }
  const gap=(width-32)/showDays
  days.forEach((day,i)=>{
    const x=29+gap*i,w=Math.min(36,gap*.6)
    const group=shape('g',{tabindex:0,role:'img','aria-label':label(day)+' UTC, '+n(day.web)+' web y '+n(day.cli)+' CLI'})
    group.append(shape('rect',{x,y:5,width:gap,height:152,class:'hit',rx:4}))
    const h=day.web*unit
    if(h)group.append(shape('rect',{x:x+(gap-w)/2,y:151-h,width:w,height:h,rx:Math.min(3,h/2)}))
    if(day.cli)group.append(shape('rect',{x:x+(gap-w)/2,y:151-h-day.cli*unit,width:w,height:day.cli*unit,rx:Math.min(3,day.cli*unit/2),class:'cli'}))
    if((showDays===7&&width>400)||i%Math.ceil(showDays/4)===0||i===showDays-1){
      const text=shape('text',{x:Math.min(x+gap/2,width-15),y:174,'text-anchor':'middle'})
      text.textContent=label(day)
      group.append(text)
    }
    const display=()=>show(day)
    group.addEventListener('focus',display)
    group.addEventListener('pointerenter',display)
    group.addEventListener('click',display)
    chart.append(group)
  })
  show(days.at(-1))
  const sum=k=>days.reduce((a,b)=>a+b[k],0)
  return el('section','panel',div('box-title',el('h2','','Envíos al piloto'),
    buttonGroup([[7,'7 días'],[30,'30 días']],showDays,'Periodo',v=>{showDays=v;performanceTab()})),
    div('legend',txt('Web · '+n(sum('web')),'dot-label'),txt('CLI · '+n(sum('cli')),'dot-label cli')),
    chart,value,paragraph('Por fecha UTC. Cuenta envíos con recibo, incluso si corresponden a la misma empresa.'))
}
function comparison(){
  const summary=frame.summary
  const speed=summary.speed[speedMode]
  const all=summary.groups.filter(g=>g.kind===speedMode)
  const stats=div('numbers',...[[speed.mean,'Media'],[speed.median,'Mediana'],[speed.p95,'Percentil 95']].map(([ms,label])=>
    div('',small(label),strong(duration(ms)))))
  const box=el('section','panel',div('box-title',el('h2','','Tiempo de alta'),
    buttonGroup([['test','Ensayos'],['pilot','Piloto']],speedMode,'Tipo de medición',v=>{speedMode=v;performanceTab()})),
    stats,kv('Pruebas iniciadas',n(all.reduce((s,r)=>s+r.n,0))),kv('Altas nuevas verificadas',n(speed.n),'ok'),
    kv('Interrumpidas o fallidas',n(all.filter(r=>['failed','paused'].includes(r.state)).reduce((s,r)=>s+r.n,0))))
  const phases=summary.stages?.filter(s=>s.kind===speedMode)??[]
  const total=phases.reduce((v,s)=>v+s.ms,0)
  if(total>0){
    const top=phases[0]
    const label=stageLabel(top.state)
    const share=Math.round(top.ms/total*100)
    const breakdown=el('details','source-info',el('summary','',txt('Tiempo medio por etapa'),icon('chevron')))
    for(const s of phases)breakdown.append(kv(stageLabel(s.state),duration(Math.round(s.ms/s.n))))
    box.append(div('focus-time',txt('Etapa más larga'),strong(label),txt(share+' % del tiempo total')),breakdown)
  }
  box.append(paragraph(speed.n?'Desde el inicio hasta comprobar la búsqueda en las dos réplicas. Las empresas repetidas y los enlaces pendientes se excluyen del cálculo.':
    'Falta una incorporación completa en este modo. Solo se miden altas iniciadas desde el panel que llegan a las dos réplicas.'))
  return box
}
function performanceTab(){
  if(!frame)return
  const t=queue()?.totals
  const days=frame.summary.days
  const totals=div('panel',title('Acumulado observado','chart'),
    kv('Recibos web',n(days.reduce((n,r)=>n+r.web,0))),kv('Recibos CLI',n(days.reduce((n,r)=>n+r.cli,0))),
    kv('Enlaces únicos en la cola',n(t?.links)),kv('Portales de empleo identificados',n(t?.boards)),
    kv('Intentos de procesamiento',n(t?.attempts)),
    paragraph('Se conserva el mayor recuento observado de cada día. Los recibos duran 30 días. Si el panel pasa más de ese tiempo cerrado, puede faltar actividad.'))
  const history=div('panel',title('Últimas pruebas completas','clock'))
  const completedRows=(frame.history.items??[]).filter(r=>r.state==='ready'&&['published','replayed'].includes(r.reason)).slice(0,6)
  if(!completedRows.length)history.append(paragraph('Cuando termines una prueba podrás comparar aquí las duraciones.'))
  const max=Math.max(1,...completedRows.map(r=>r.completed-r.started))
  for(const r of completedRows){
    const meter=el('meter')
    meter.max=max
    meter.value=r.completed-r.started
    meter.setAttribute('aria-label',r.label+' · '+duration(meter.value))
    const inspect=el('button','stats-row',txt(r.label+' · '+modes[r.kind]),txt(duration(meter.value),'time'),icon('right'))
    inspect.type='button'
    inspect.onclick=()=>{
      $('scope').value='runs'
      $('filter').value=''
      selection=r.id
      location.hash='altas'
    }
    history.append(inspect,meter)
  }
  const expanded=$('rendimiento').querySelector('.source-info')?.open
  $('rendimiento').replaceChildren(div('grid secondary',traffic(),comparison(),totals,history))
  const breakdown=$('rendimiento').querySelector('.source-info')
  if(breakdown&&expanded)breakdown.open=true
}
const systemPanels=div('grid secondary')
function systemTab(){
  const data=remote(),t=queue()?.totals,m=live(),b=data?.studio?.brands
  if(!config)return
  const cluster=div('panel',title('Mapas del piloto','map'))
  for(let i=0;i<2;i++){
    const r=m?.readers?.[i]
    cluster.append(kv('Réplica '+(i?'B':'A'),r?.online?'En línea · '+duration(r.ms):'Sin respuesta',r?.online?'ok':'gold'))
  }
  cluster.append(kv('Misma edición e índices',m?.agree?'Sí':'Sin confirmar',m?.agree?'ok':'gold'),
    kv('Base de ofertas',n(m?.base)),kv('Total con el suplemento',n(m?.total)),kv('Edición del piloto',m?.version||'—'),
    div('resources',link('Mapa A',config.links.a+'/map'),link('Mapa B',config.links.b+'/map')))
  const queueInfo=div('panel',title('Recepción y procesamiento','inbox'),
    kv('Cola de Cloudflare D1',data?.online?'Conectada':'Sin confirmar',data?.online?'ok':'gold'),
    kv('Bandeja del Studio',data?.studio?'Disponible':'Sin lectura',data?.studio?'ok':'gold'),
    kv('Trabajos en curso',n(t?.active)),kv('Enlaces en revisión',n(t?.review)),kv('En espera de asignación',n(t?.pending)),
    kv('Enlaces excluidos',n(t?.excluded)),kv('Pistas del catálogo',n(t?.catalog)),
    paragraph('La bandeja privada de Vercel guarda los enlaces y el Studio los procesa en las pruebas que inicias. El panel no ejecuta rondas programadas.'))
  const accounting=config.allowance
  const branding=div('panel',title('Marca y consumo','layers'),
    kv('Kits completos guardados',n(b?.kits)),kv('Iconos guardados',n(b?.icons)),
    kv('Reservas de kit / icono',n(b?.kitReservations)+' / '+n(b?.iconReservations)),
    kv('Kits pendientes',n(b?.pendingKits)),kv('Gasto verificado en Logo.dev',accounting?accounting.usd.toLocaleString('es-ES',{style:'currency',currency:'USD'})+' · '+n(accounting.credits)+' créditos':'—'),
    kv('Compras desde este panel','Desactivadas'),
    paragraph('El importe corresponde al kit comprobado el '+(accounting?.verified??'—')+'. Una reserva de crédito puede no acabar en un cargo.'))
  const checked=queue()?.rows.filter(r=>r.checks)??[]
  const validation=checked.reduce((s,r)=>s+r.checks.count,0)
  const official=checked.filter(r=>r.checks.at&&!r.mcp)
  const candidates=checked.filter(r=>r.checks.decision==='candidate'&&!r.mcp)
  const delivery=div('panel',title('Comprobaciones del piloto','globe'),
    kv('Portales confirmados en el piloto',n(t?.ready),'ok'),
    kv('MCP local · fichas validadas',checked.length?n(validation):'Sin lectura',checked.length?'ok':''),
    ...(candidates.length?[kv('Registro local · fuentes candidatas',n(candidates.length),'gold')]:[]),
    kv('MCP oficial · portales confirmados',n(t?.mcp)),
    ...official.slice(0,5).map(r=>kv(r.name+' · '+stamp(r.checks.at),n(r.checks.found)+' de '+n(r.checks.count)+' en el MCP oficial')),
    kv('Web pública','Sin cambios'),kv('Acceso al panel','Titular de Tailscale'),
    paragraph('El piloto valida las fichas en una copia local. Las consultas con fecha indican cuántas ofertas devolvió el MCP oficial en ese momento. La publicación se confirma por separado.'),
    div('resources',link('Ver el piloto',config.links.pilot)))
  systemPanels.replaceChildren(cluster,queueInfo,branding,delivery)
}

function switchTab(){
  const tab=pane()
  $('title').textContent=pages[tab]
  document.title=pages[tab]+' · career-ops'
  for(const a of document.querySelectorAll('nav a')){
    if(a.hash==='#'+tab)a.setAttribute('aria-current','page')
    else a.removeAttribute('aria-current')
  }
  for(const section of document.querySelectorAll('[data-tab]'))section.hidden=section.dataset.tab!==tab
  if(tab==='rendimiento')performanceTab()
  if(tab==='sistema')systemTab()
  if(tab==='altas')renderHistory()
}
function render(){
  setLive()
  metrics()
  if(pane()==='altas')renderHistory()
  if(pane()==='rendimiento'&&!$('rendimiento').contains(document.activeElement))performanceTab()
  if(pane()==='sistema'&&!systemPanels.contains(document.activeElement))systemTab()
}
let timer=null
function connect(){
  if(stream||document.hidden)return
  stream=new EventSource('/api/live')
  stream.onmessage=event=>{
    const incoming=JSON.parse(event.data)
    offset=incoming.now-Date.now()
    const previous=frame
    frame=incoming
    connected=true
    const latest=frame.history.items[0]
    if(frame.active&&lastActive!==frame.active)selection=frame.active
    if(lastActive&&!frame.active&&latest?.id===lastActive)announce(latest.label+' · '+status(latest))
    lastActive=frame.active
    if(previous&&frame.history.total>previous.history.total&&moreRows.length){
      const ids=new Set(frame.history.items.map(r=>r.id))
      moreRows=[...previous.history.items.filter(r=>!ids.has(r.id)),...moreRows]
    }
    render()
  }
  stream.onerror=()=>{connected=false;setLive()}
  timer=setInterval(()=>{if(connected&&pane()==='altas')activeClock?.()},160)
}
function disconnect(){
  stream?.close()
  stream=null
  connected=false
  clearInterval(timer)
}
document.addEventListener('visibilitychange',()=>document.hidden?disconnect():connect())
window.addEventListener('pagehide',disconnect)
window.addEventListener('pageshow',connect)
window.addEventListener('hashchange',()=>{switchTab();window.scrollTo(0,0)})
for(const b of $('mode').children)b.onclick=()=>chooseMode(b.dataset.mode)
$('trial').addEventListener('submit',submit)
$('url').addEventListener('input',()=>{requested=null;$('message').hidden=true;formState()})
$('clear').onclick=()=>{$('url').value='';$('url').focus();$('message').hidden=true;formState()}
$('scope').onchange=renderHistory
$('toggleFilter').onclick=()=>{
  const input=$('filter')
  input.hidden=!input.hidden
  $('toggleFilter').setAttribute('aria-expanded',String(!input.hidden))
  if(input.hidden){input.value='';renderHistory()}else input.focus()
}
$('filter').oninput=renderHistory
$('filter').onkeydown=event=>{if(event.key==='Escape'){$('toggleFilter').click();$('toggleFilter').focus()}}
switchTab()
try{
  const response=await fetch('/api/config',{cache:'no-store'})
  if(!response.ok)throw Error()
  config=await response.json()
  // Keep the operator's links outside the live metrics, receipts and system panels.
  const note=candidateNote(config.links.candidate)
  $('altas').prepend(note)
  $('sistema').append(note.cloneNode(true),systemPanels)
  $('openMap').href=config.links.a+'/map'
  $('url').value=config.examples[0]?.url??''
  examples()
  formState()
  connect()
  render()
}catch{announce('No se pudo abrir la configuración del piloto. Recarga para volver a intentarlo.',true)}
