// Read-only companion to the private operator dashboard. Only the server
// chooses the upstream readers. A browser can request a proven slug, never
// a URL, a board submission, an access token or a catalog path.
import {renderRelease} from './release.mjs'
const $=selector=>document.querySelector(selector)
const dialog=$('dialog'),select=$('#company'),feedback=$('#feedback'),list=$('#jobs')
const rehearsal=$('#rehearsal')
const steps=[
  ['finding','Buscar el portal'],['checking','Revisar ofertas'],['branding','Preparar la ficha'],
  ['mapping','Ubicar ofertas'],['indexing','Preparar la búsqueda'],
  ['publishing','Publicar el suplemento'],['verifying','Verificar el mapa']
]
const number=new Intl.NumberFormat('es-ES',{maximumFractionDigits:3,useGrouping:'always'})
const slug=/^\/map\/company\/([a-z0-9]+(?:-[a-z0-9]+)*)$/
const boards=new Map()
let pending,version

async function load(path,signal){
  const res=await fetch(path,{signal,credentials:'omit',cache:'no-store',redirect:'error',referrerPolicy:'no-referrer'})
  if(!res.ok)throw Error('Reader unavailable')
  return res.json()
}
function job(card){
  const url=new URL(card.url)
  if(url.protocol!=='https:'||url.username||url.password||!/^jc_[0-9a-f]{24}$/.test(card.id))throw Error()
  const li=document.createElement('li'),link=document.createElement('a')
  link.target='_blank'
  link.rel='noopener noreferrer'
  link.href=url.href
  link.textContent=card.title+' ↗'
  const geo=document.createElement('small'),id=document.createElement('code')
  geo.textContent=card.place||'Ubicación sin especificar'
  id.textContent=card.id
  li.append(link,geo,id)
  return li
}
function elapsed(ms,compact=false){
  if(ms<1000)return ms+' ms'
  if(compact)ms=Math.round(ms/100)*100
  const minutes=Math.floor(ms/60000),seconds=ms%60000/1000
  const parts=[]
  if(minutes)parts.push(number.format(minutes)+' min')
  if(seconds)parts.push(number.format(seconds)+' s')
  return parts.join(' ')
}
function clearRehearsal(){
  if(dialog.open&&rehearsal.contains(document.activeElement))select.focus()
  rehearsal.open=false
  rehearsal.hidden=true
  $('#rehearsal summary span').textContent=$('#rehearsal caption span').textContent=''
  $('#rehearsal tbody').replaceChildren()
}
function showRehearsal(value){
  const {ms,receipts,readers,stages}=value??{}
  if(receipts!==2||readers!==2||!Number.isSafeInteger(ms)||ms<0||
     !Array.isArray(stages)||stages.length!==steps.length)return
  // Starts are offsets from receipt. Adjacent steps can share a millisecond.
  let previous=0
  for(const [i,stage] of stages.entries()){
    if(stage?.name!==steps[i][0]||!Number.isSafeInteger(stage.ms)||stage.ms<previous||stage.ms>ms)return
    previous=stage.ms
  }
  const rows=steps.map(([,label],i)=>{
    const row=document.createElement('tr'),heading=document.createElement('th')
    heading.scope='row'
    heading.textContent=label
    row.append(heading)
    const start=stages[i].ms,end=stages[i+1]?.ms??ms
    row.insertCell().textContent=elapsed(start)
    row.insertCell().textContent=elapsed(end-start)
    return row
  })
  // Include the interval before the first stage in the reported total.
  $('#rehearsal summary span').textContent=elapsed(ms,true)
  $('#rehearsal caption span').textContent=elapsed(ms)
  $('#rehearsal tbody').replaceChildren(...rows)
  rehearsal.hidden=false
}
async function inspect(){
  pending?.abort()
  const request=pending=new AbortController()
  const board=boards.get(select.value)
  clearRehearsal()
  list.replaceChildren()
  $('#mapcount').textContent=$('#mcpcount').textContent='—'
  $('#open').hidden=true
  feedback.textContent='Consultando las dos búsquedas…'
  try{
    if(!board)throw Error()
    const signal=AbortSignal.any([request.signal,AbortSignal.timeout(20000)])
    const result=await load('/candidata/empresa/'+select.value,signal)
    if(pending!==request||!dialog.open)return
    if(signal.aborted||result.version!==version||result.href!==board.href||result.map!==board.jobs||
       result.mcp!==board.jobs||result.jobs.length!==board.jobs||new Set(result.jobs.map(x=>x.id)).size!==board.jobs)
      throw Error()
    list.replaceChildren(...result.jobs.map(job))
    $('#mapcount').textContent=String(result.map)
    $('#mcpcount').textContent=String(result.mcp)
    $('#open').href=board.href
    $('#open').hidden=false
    const when=new Date(result.at).toLocaleTimeString('es-ES')
    feedback.textContent='Coinciden los identificadores, enlaces y títulos. Comprobado a las '+when+'.'
    showRehearsal(result.rehearsal)
  }catch{
    if(!request.signal.aborted)feedback.textContent='No he podido confirmar ambas lecturas. Reintenta o recarga la edición.'
  }
}
$('#review').onclick=()=>{dialog.showModal();select.focus();inspect()}
$('#close').onclick=()=>dialog.close()
rehearsal.ontoggle=()=>{
  // On a short screen the disclosure may start at the foot of the dialog.
  if(rehearsal.open&&dialog.open&&rehearsal.getBoundingClientRect().bottom>dialog.getBoundingClientRect().bottom)
    rehearsal.scrollIntoView({block:'nearest',behavior:'instant'})
}
dialog.onclose=()=>{
  // A queued close event can arrive after the dialog has been reopened.
  if(dialog.open)return
  pending?.abort()
  clearRehearsal()
}
$('form').onsubmit=event=>{event.preventDefault();inspect()}
select.onchange=inspect

try{
  const data=await load('/candidata/resumen',AbortSignal.timeout(9000))
  version=data.version
  const root=$('#report')
  renderRelease(root,data)
  if(!data.version||data.state!=='ready'||data.checked!==data.listed-data.base)throw Error()
  for(const board of data.boards){
    const key=slug.exec(board.href)?.[1]
    if(!key||boards.has(key)||board.map!==board.jobs||board.mcp!==board.jobs||board.jobs<=0)throw Error()
    boards.set(key,board)
    select.add(new Option(board.name+' · '+board.jobs,key))
  }
  $('#review').disabled=!boards.size
  $('#description').textContent='Esta vista compara la base de Map del '+data.from+' con un ensayo privado del catálogo y sus incorporaciones. La versión pública se mantiene aparte.'
  $('#stamp').textContent='Map '+data.version+' · Catálogo '+data.digest.slice(0,12)+' · MCP '+data.server
}catch{
  $('#report').textContent='No se ha podido confirmar la candidata. Recarga para comprobar las dos lecturas.'
  $('.context').hidden=true
}finally{$('#report').setAttribute('aria-busy','false')}
