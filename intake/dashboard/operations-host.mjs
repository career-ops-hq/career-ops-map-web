import {isProxy} from 'node:util/types'
import {reportHost} from './report-host.mjs'

// The adapter owns the display text and team assignments for each code.
const phases=new Map(Object.entries({
  discover:['Descubrimiento','descubrimiento'],
  admit:['Alta de empresas','altas'],
  read:['Lectura','altas'],
  join:['Unión del catálogo','canonico'],
  roles:['Clasificación de puestos','busqueda'],
  enrich:['Enriquecimiento','busqueda'],
  places:['Ubicación','rutas'],
  search:['Búsqueda','busqueda'],
  publish:['Publicación','canonico'],
  map:['Map público','experiencia'],
  audit:['Auditoría','canonico']
}))
// Keep this closed list in sync with the growth report. A syntactically
// plausible system name could still be an internal or employer identifier.
const providers=new Set([
  'workday','smartrecruiters','phenom','greenhouse','successfactors','oraclecloud',
  'paylocity','adpmyjobs','lever','ashby','workable','jazzhr','teamtailor','personio',
  'recruitee','breezy','join','pinpoint','applicantpro','avature','clearcompany',
  'taleez','pageup','homerun'
])
const blockStates=new Set(['ok','review','paused','unknown'])
const incidentStates=new Set(['open','assigned','diagnosed','tested','confirmed'])
const pauses=new Set(['blocked','rate-limit','suspended'])
const reasons=new Map(Object.entries({
  'no-proof':['Falta evidencia de la fuente',
    'Comprobar el origen de la fuente antes de admitirla.'],
  identity:['Identidad de la empresa por verificar',
    'Contrastar la empresa y el portal con la información oficial.'],
  blocked:['Acceso bloqueado',
    'Revisar el motivo del bloqueo en la respuesta guardada.'],
  'rate-limit':['Límite de solicitudes (429)',
    'Respetar el plazo de espera de la fuente y revisar el registro del límite.'],
  suspended:['Fuente suspendida',
    'Comprobar el alcance de la suspensión sin enviar solicitudes.'],
  partial:['Lectura parcial',
    'Localizar las páginas que faltan en la lectura guardada antes de inferir bajas.'],
  missing:['Falta el recuento de la lectura',
    'Comprobar si la lectura terminó antes de interpretar el resultado como cero.'],
  'parse-error':['Error al interpretar la respuesta',
    'Reproducir el error con la respuesta guardada y comprobar su formato.'],
  'invalid-loss':['Pérdida de ofertas asociada a referencias ilegibles',
    'Localizar las referencias ilegibles y medir cuántas ofertas dejaron de contarse.'],
  redirect:['Redirección de la fuente',
    'Verificar el destino autorizado antes de seguir la redirección.'],
  fault:['Fallo de lectura',
    'Reproducir el fallo con la última lectura guardada.'],
  'total-mismatch':['El recuento difiere del total esperado',
    'Cotejar el total anunciado con las referencias distintas de todas las páginas.'],
  'empty-after-active':['Una fuente con ofertas aparece vacía',
    'Contrastar la lectura con la anterior antes de considerar retiradas las ofertas.'],
  'sharp-drop':['Caída brusca del número de ofertas',
    'Comparar las páginas de ambos cortes y comprobar si la lectura está completa.'],
  expiry:['Vigencia de las ofertas por comprobar',
    'Revisar las fechas de caducidad en la edición de referencia.'],
  signature:['La firma no coincide',
    'Contrastar la firma de la edición con la esperada.'],
  'role-order':['Orden de los puestos por revisar',
    'Comparar el orden de los puestos con el de sus menciones en el título.'],
  loss:['Pérdida de cobertura en fichas comunes',
    'Comparar las mismas fichas en ambos cortes y aislar las que perdieron cobertura.'],
  'intermediate-clock':['Fecha intermedia en el cotejo',
    'Cotejar la edición con la fecha de la unión final. La fecha intermedia es orientativa.'],
  receipt:['Comprobantes de publicación por verificar',
    'La recepción no confirma el cierre. Cotejar los comprobantes de ambos destinos con la unión.'],
  serving:['La edición servida difiere de la esperada',
    'Contrastar la edición disponible con el catálogo unido y sus recuentos.'],
  unstable:['La edición cambió durante la comprobación',
    'Comparar la edición antes y después de la consulta sobre un corte estable.'],
  query:['Fallo en la consulta de comprobación',
    'Reproducir la consulta de prueba y cotejar el resultado con la edición esperada.'],
  'map-lag':['Map público en una edición anterior',
    'Comparar la edición visible en Map con la del MCP y la de la unión final.'],
  contract:['Datos fuera del formato acordado',
    'Comprobar los campos obligatorios y sus tipos en la muestra guardada.']
}))

const check=ok=>{if(!ok)throw Error('Operations observation unavailable')}
const count=value=>Number.isSafeInteger(value)&&value>=0
const optionalCount=value=>value===null||count(value)
const format=new Intl.NumberFormat('es-ES',{useGrouping:'always'}).format

// Read each selected scalar once. Neither getters nor an observer's custom
// iterator, array species or serialization hooks belong in a report.
function field(source,key){
  const entry=Object.getOwnPropertyDescriptor(source,key)
  check(entry&&Object.hasOwn(entry,'value'))
  return entry.value
}
function fields(source,names){
  check(source&&typeof source==='object'&&!isProxy(source)&&!Array.isArray(source))
  const result={}
  for(const name of names)result[name]=field(source,name)
  return result
}
function rows(source,project){
  check(!isProxy(source)&&Array.isArray(source))
  const result=[]
  for(let i=0;i<source.length;i++)result.push(project(field(source,i)))
  return result
}
function timestamp(value){
  check(typeof value==='string'&&/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(value))
  const parsed=new Date(value)
  check(parsed.getUTCFullYear()>0&&parsed.toISOString()===value.replace(/(\d\d:\d\d:\d\d)Z$/,'$1.000Z'))
  return parsed.getTime()
}

function summary(state,checks,held){
  if(held)return format(held)+(held===1?' observación pendiente':' observaciones pendientes')+' en la última medición.'
  // An older incident may still need review after a pass with no new holds.
  const latest=checks?'Sin observaciones pendientes en la última medición.':'Sin observaciones en la última medición.'
  if(state==='paused')return latest+' Se mantiene la pausa.'
  if(state==='review')return latest+' La revisión sigue abierta.'
  return latest
}
function blockSnapshot(row,present){
  const {id,state,checks,held}=fields(row,['id','state','checks','held'])
  check(phases.has(id)&&!present.has(id)&&blockStates.has(state))
  check(count(checks)&&count(held)&&held<=checks)
  if(state==='ok')check(held===0)
  const [name,team]=phases.get(id)
  const block={id,name,owner:'map-'+team,state,summary:summary(state,checks,held),checks}
  present.set(id,block)
  return block
}
function incidentSnapshot(row,present,seen){
  const {id,block,ats,reason,state,observations}=fields(row,['id','block','ats','reason','state','observations'])
  check(typeof id==='string'&&/^[0-9a-f]{12}$/.test(id)&&!seen.has(id))
  check(present.has(block)&&(ats===null||providers.has(ats))&&reasons.has(reason))
  check(incidentStates.has(state)&&count(observations)&&observations>0)
  seen.add(id)
  const phase=present.get(block),[title,step]=reasons.get(reason)
  let next=null
  if(state!=='confirmed'){
    const paused=phase.state==='paused'||pauses.has(reason)
    next=(paused?'Mantener la pausa. ':'')+step
    if(state==='tested')next+=' Comparar una nueva prueba del mismo alcance antes de confirmar la recuperación.'
  }
  return {id,block,ats,owner:phase.owner,title,state,observations,next}
}
function runSnapshot(row,generated){
  const {day,seconds,listed,exit,confirmed}=fields(row,['day','seconds','listed','exit','confirmed'])
  check(typeof day==='string'&&/^\d{4}-\d\d-\d\d$/.test(day))
  check(timestamp(day+'T00:00:00Z')<=generated)
  check(optionalCount(seconds)&&optionalCount(listed)&&(exit===null||Number.isSafeInteger(exit)))
  // Both destinations can confirm publication even if the launcher reports an error.
  check(typeof confirmed==='boolean')
  return {day,seconds,listed,exit,confirmed}
}

function freshnessSnapshot(source,generated){
  const keys=['sample','sevenDays','fourteenDays','sources','eligible','failed',
    'planned','plannedJobs','systems','renewalRisk','riskJobs']
  const reading=fields(source,['asOf',...keys])
  check(timestamp(reading.asOf)<=generated&&keys.every(key=>count(reading[key])))
  const {sample,sevenDays,fourteenDays,sources,eligible,failed,planned,plannedJobs,systems,
    renewalRisk,riskJobs}=reading
  check(fourteenDays<=sevenDays&&sevenDays<=sample)
  // Partial readings are held out of the candidate pool. Subtract before
  // comparing so the bound remains exact at the safe integer limit.
  check(eligible<=sources-failed&&planned<=eligible)
  check(systems<=14&&systems<=planned&&(planned===0||systems>0))
  // A selected source may list zero jobs. Its due date is independent of
  // the age thresholds, and the risk counts belong to other collections.
  check(plannedJobs<=sample&&(planned>0||plannedJobs===0))
  check(renewalRisk>0||riskJobs===0)
  return reading
}

// Require exact JSON records to keep execution and company details private.
function exactFields(source,names){
  const copy=fields(source,names)
  const proto=Object.getPrototypeOf(source)
  check((proto===null||proto===Object.prototype)&&Reflect.ownKeys(source).length===names.length
    &&Object.keys(source).length===names.length)
  return copy
}

function utcSecond(value){
  check(typeof value==='string'&&value.length===20)
  return timestamp(value)
}

const trialOrder=['build','replay','map','store','comparison']
function trialSnapshot(source){
  const trial=exactFields(source,['at','state','mode','seconds','listed','sources','added','returned','missing','steps'])
  const {at,state,mode,seconds,listed,sources,added,returned,missing,steps}=trial
  // The operator can observe a new rehearsal after the official pass.
  utcSecond(at)
  check(['checking','running','verified-locally','held'].includes(state))
  check(mode==='routine'||mode==='final')
  check([seconds,listed,sources,added,returned,missing].every(count)&&returned<=added&&added<=listed)
  check(!isProxy(steps)&&Array.isArray(steps)&&Object.getPrototypeOf(steps)===Array.prototype
    &&steps.length===trialOrder.length&&Reflect.ownKeys(steps).length===steps.length+1)
  trial.steps=trialOrder.map((id,i)=>{
    const step=exactFields(field(steps,i),['id','status','ms'])
    check(step.id===id&&['waiting','running','checked','held','reused'].includes(step.status))
    check(step.status==='checked'?count(step.ms):step.ms===null)
    return step
  })
  if(state==='verified-locally')check(trial.steps.every(step=>step.status==='checked'||step.status==='reused'))
  if(state==='held')check(trial.steps.some(step=>step.status==='held'))
  return trial
}

// Admission is a second observation about the same reviewed cohort. It
// does not certify publication or identify the page that was submitted.
function contributionsSnapshot(source,trial){
  check(trial?.state==='verified-locally')
  const rows=exactFields(source,['registered','candidate'])
  let boards=0,jobs=0
  for(const key of ['registered','candidate']){
    const row=exactFields(rows[key],['boards','jobs'])
    check(count(row.boards)&&count(row.jobs)&&row.jobs>=row.boards&&(row.jobs===0)===(row.boards===0))
    boards+=row.boards
    jobs+=row.jobs
    rows[key]=row
  }
  check(boards>0&&boards<=30&&boards<=trial.sources&&jobs<=trial.listed)
  return rows
}

// The reader owns these clocks. Its check can follow the rehearsal, and
// neither a scheduled start nor a rehearsal proves a real reading.
function turnSnapshot(source){
  const turn=exactFields(source,['checkedAt','plannedAt','phase','admitted','selected','due','read','complete','listed'])
  const {phase,admitted,selected,due,read,complete,listed}=turn
  utcSecond(turn.checkedAt)
  utcSecond(turn.plannedAt)
  check(['planned','running','closed','verified','held'].includes(phase))
  check([admitted,selected,due].every(count)&&admitted>0&&admitted>=selected&&selected>=due)
  check(phase==='held'||due===admitted)
  if(read===null)check(complete===null&&phase!=='closed'&&phase!=='verified')
  else check(phase!=='planned'&&phase!=='running'&&count(read)&&count(complete)&&due>=read&&read>=complete)
  check(phase==='verified'?complete===admitted&&count(listed):listed===null)
  return turn
}

// The receipt covers this delivery only. A stop excludes a proposal from
// one of the three single-reader routes without adding it to the batch again.
function inboxSnapshot(source){
  const plan=exactFields(source,['day','checkedAt','acknowledged','total','registered','retired','conflict','awaiting','stopped'])
  const {day,checkedAt,acknowledged,total,registered,retired,conflict,stopped}=plan
  check(typeof day==='string'&&utcSecond(day+'T00:00:00Z')<=utcSecond(checkedAt))
  check(typeof acknowledged==='boolean')
  plan.awaiting=exactFields(plan.awaiting,['ordinary','separate','collection','unassigned','ambiguous'])
  const {ordinary,separate,collection,unassigned,ambiguous}=plan.awaiting
  check([total,registered,retired,conflict,stopped,ordinary,separate,collection,unassigned,ambiguous]
    .every(n=>count(n)&&n<=200))
  const routed=ordinary+separate+collection
  check(total>0&&total===registered+retired+conflict+routed+unassigned+ambiguous&&stopped<=routed)
  return plan
}

// Production has its own observation clock. Only the observer knows whether
// two editions with matching timestamps and counts also share a digest.
function closingSnapshot(source){
  const closing=exactFields(source,['observedAt','webAt','mcpAt','web','mcp','sameEdition','deadline','risk'])
  const {webAt,mcpAt,web,mcp,sameEdition,risk}=closing
  const observed=utcSecond(closing.observedAt)
  check(utcSecond(webAt)<=observed&&utcSecond(mcpAt)<=observed&&utcSecond(closing.deadline)>observed)
  check(count(web)&&count(mcp)&&typeof sameEdition==='boolean')
  if(sameEdition)check(webAt===mcpAt&&web===mcp)

  const causes=new Set(['reader','interrupted','separate'])
  check(!isProxy(risk)&&Array.isArray(risk)&&Object.getPrototypeOf(risk)===Array.prototype&&risk.length<=causes.size
    &&Reflect.ownKeys(risk).length===risk.length+1&&Object.keys(risk).length===risk.length)
  let sources=0,jobs=0
  closing.risk=rows(risk,row=>{
    const group=exactFields(row,['cause','sources','jobs'])
    check(causes.delete(group.cause)&&count(group.sources)&&group.sources>0&&count(group.jobs))
    sources+=group.sources
    jobs+=group.jobs
    check(count(sources)&&jobs<=mcp)
    return group
  })
  return closing
}

function availabilitySnapshot(source,closing){
  const evidence=exactFields(source,['editionAt','active','total','hidden','watching','reviewedAt','added','verified','writerMs'])
  const {editionAt,active,total,hidden,watching,reviewedAt,added,verified,writerMs}=evidence
  check(closing&&editionAt===closing.mcpAt&&active===closing.mcp)
  check(utcSecond(reviewedAt)>utcSecond(editionAt))
  check([active,total,hidden,watching,added,verified,writerMs].every(count))
  // Subtraction stays exact at the safe integer limit. Watched records
  // remain searchable and Studio additions only affect the local copy.
  check(total-active===hidden&&watching<=active)
  check(added>0&&verified-active===added&&writerMs>0)
  return evidence
}

function migrationSnapshot(source,closing){
  const keys=['active','cycles','compared','referenceMs','mapsMs','firstBoards','kept','blockedJobs']
  const evidence=exactFields(source,['editionAt',...keys])
  const {editionAt,active,cycles,compared,firstBoards,kept,blockedJobs}=evidence
  // Match the exact UTC second already checked on this response's MCP edition.
  check(closing&&editionAt===closing.mcpAt&&active===closing.mcp)
  check(keys.every(key=>count(evidence[key])&&evidence[key]>0))
  check(cycles===2&&compared>=kept&&kept>=active&&blockedJobs<=active&&firstBoards<=active)
  return evidence
}

// The operator's local journals advance independently of both the catalog
// edition and the incident report. Only known steps and aggregate timings
// belong here. A missing journal must never erase the rest of the report.
const studioSteps={
  intake:['web','community','cross','read','close','release'],
  fast:['increment'],batch:['program'],
  catalog:['catalog','projection','writer','search'],package:['container']
}
const studioKinds=Object.keys(studioSteps)
const openTurn=state=>state==='running'||state==='unconfirmed'
function studioLane(source,expected,observed){
  const {kind,state}=fields(source,['kind','state'])
  check(kind===expected)
  if(state==='empty'||state==='unavailable')return {kind,state}
  check(openTurn(state)||['checked','held','interrupted'].includes(state))
  const {opened,closed,issues,calls,steps}=fields(source,['opened','closed','issues','calls','steps'])
  const start=timestamp(opened)
  check(start<=observed&&count(issues)&&count(calls))
  if(openTurn(state))check(closed===null)
  else{
    const end=timestamp(closed)
    check(start<=end&&end<=observed)
  }
  check(!isProxy(steps)&&Array.isArray(steps)&&steps.length<=250)
  let unfinished=false
  const projected=rows(steps,item=>{
    const {step,state:phase,ms}=fields(item,['step','state','ms'])
    check(!unfinished&&studioSteps[kind].includes(step)&&optionalCount(ms))
    if(openTurn(phase)){
      check(phase===state&&ms===null)
      unfinished=true
    }else{
      check(phase==='checked'||phase==='held'&&state!=='checked')
    }
    return {step,state:phase,ms}
  })
  check(state!=='checked'||projected.length>0)
  return {kind,state,opened,closed,issues,calls,steps:projected}
}
function studioSnapshot(source){
  const {observedAt,lanes}=fields(source,['observedAt','lanes'])
  check(typeof observedAt==='string'&&observedAt.length===20)
  const observed=timestamp(observedAt)
  check(!isProxy(lanes)&&Array.isArray(lanes)&&lanes.length===studioKinds.length)
  return {observedAt,lanes:studioKinds.map((kind,index)=>{
    try{return studioLane(field(lanes,index),kind,observed)}
    catch{return {kind,state:'unavailable'}}
  })}
}

export function operationsSnapshot(data){
  const {generatedAt,editionAt,mode,map,mcp,sameEdition,groups,automatic,externalCalls,costMicros,
    blocks,incidents,runs}=fields(data,[
    'generatedAt','editionAt','mode','map','mcp','sameEdition','groups','automatic','externalCalls',
    'costMicros','blocks','incidents','runs'
  ])
  check(mode==='shadow')
  const generated=timestamp(generatedAt)
  if(editionAt!==null)check(timestamp(editionAt)<=generated)
  check(optionalCount(map)&&optionalCount(mcp)&&(sameEdition===null||typeof sameEdition==='boolean'))
  if(sameEdition)check(map!==null&&map===mcp)
  check([groups,automatic,externalCalls,costMicros].every(count)&&automatic<=groups)
  const present=new Map(),seen=new Set()
  const report={generatedAt,editionAt,mode,map,mcp,sameEdition,groups,automatic,externalCalls,costMicros,
    blocks:rows(blocks,row=>blockSnapshot(row,present)),
    incidents:rows(incidents,row=>incidentSnapshot(row,present,seen)),
    runs:rows(runs,row=>runSnapshot(row,generated))}
  if(Object.hasOwn(data,'freshness'))report.freshness=freshnessSnapshot(field(data,'freshness'),generated)
  if(Object.hasOwn(data,'trial'))report.trial=trialSnapshot(field(data,'trial'))
  if(Object.hasOwn(data,'contributions'))report.contributions=contributionsSnapshot(field(data,'contributions'),report.trial)
  if(Object.hasOwn(data,'turn'))report.turn=turnSnapshot(field(data,'turn'))
  if(Object.hasOwn(data,'inboxPlan'))report.inboxPlan=inboxSnapshot(field(data,'inboxPlan'))
  if(Object.hasOwn(data,'closing'))report.closing=closingSnapshot(field(data,'closing'))
  if(Object.hasOwn(data,'availability'))report.availability=availabilitySnapshot(field(data,'availability'),report.closing)
  if(Object.hasOwn(data,'migration'))report.migration=migrationSnapshot(field(data,'migration'),report.closing)
  if(Object.hasOwn(data,'studio')){
    try{report.studio=studioSnapshot(field(data,'studio'))}
    catch{/* An invalid observation is not a last-known good reading. */}
  }
  return report
}

const flowReasons=new Set(['none','known','unsupported','hold','unavailable','unresolved',
  'paused','receipt','operator','policy','other'])

// These are two independently dated facts. A completed handoff records
// delivery to the registry inbox. Only the authenticated operator has the
// underlying URLs, receipts and deployment identifiers.
function publishedFlow(source,observed,bounded){
  if(source===null)return null
  const data=exactFields(source,['observed','built','postings','boards','added','sources'])
  const at=utcSecond(data.observed)
  check(utcSecond(data.built)<=at&&at<=observed)
  const {postings,boards,added,sources}=data
  check([postings,boards,added,sources].every(bounded)&&postings>0&&boards>0)
  check(added<=postings&&sources<=boards&&sources<=added&&(sources===0)===(added===0))
  return data
}

function handoffFlow(source,observed,bounded){
  if(source===null)return null
  const data=exactFields(source,['cut','status','forms','discoveries','waiting'])
  check(utcSecond(data.cut)<=observed&&['sent','empty','check'].includes(data.status))
  check([data.forms,data.discoveries,data.waiting].every(bounded))
  if(data.status==='empty')check(data.forms===0&&data.discoveries===0)
  return data
}

// Recovery partitions earlier submissions already in received. A completed
// pass can leave receipts for review without publishing any of them.
function recoveryFlow(source,received,bounded){
  const data=exactFields(source,['total','waiting','running','mapped','held','mode'])
  const {total,waiting,running,mapped,held,mode}=data
  check([total,waiting,running,mapped,held].every(bounded)&&total>0&&total<=received)
  check(waiting+running+mapped+held===total)
  check(['waiting','active','paused','done'].includes(mode)&&(mode==='done')===(waiting+running===0))
  return data
}

// No free text, company, job or receipt identifiers cross this boundary.
// The local number can recur across steps, independently of the totals.
// The UI marks a last-known heartbeat stale after 40 s, including on resume.
export function flowSnapshot(source){
  const {version}=fields(source,['version'])
  check([1,2,3,4].includes(version))
  const names=['version','at','started','state','counts','recent']
  if(version>=3)names.push('release','handoff')
  if(version===4)names.push('recovery')
  const data=exactFields(source,names)
  const {at,started,state,counts,recent}=data
  const began=utcSecond(started),observed=utcSecond(at)
  check(began<=observed&&observed<=Date.now())
  check(['listening','busy','retry','stopped'].includes(state))
  const totals=exactFields(counts,['received','pending','review','map','mcp','postings'])
  const bounded=value=>count(value)&&value<=1e9
  check(Object.values(totals).every(bounded))
  check(!isProxy(recent)&&Array.isArray(recent)&&recent.length<=16&&Reflect.ownKeys(recent).length===recent.length+1)
  const keys=['at','channel','phase','seconds','jobs']
  if(version>=2)keys.push('number','reason')
  let previous=observed
  const projected=rows(recent,row=>{
    const record=exactFields(row,keys)
    const time=utcSecond(record.at)
    check(time>=began&&time<=previous)
    previous=time
    check(['inbox','catalog'].includes(record.channel))
    check(['received','checking','branding','publishing','mapped','consolidated','review','empty','retry','excluded'].includes(record.phase))
    check(bounded(record.seconds)&&bounded(record.jobs))
    if(version>=2)check(bounded(record.number)&&record.number>0&&flowReasons.has(record.reason))
    return record
  })
  const result={version,at,started,state,counts:totals,recent:projected}
  if(version>=3){
    result.release=publishedFlow(data.release,observed,bounded)
    result.handoff=handoffFlow(data.handoff,observed,bounded)
  }
  if(version===4)result.recovery=recoveryFlow(data.recovery,totals.received,bounded)
  return result
}

export function operationsHost(options){
  return reportHost('operations',options,operationsSnapshot,flowSnapshot)
}
