const format=new Intl.NumberFormat('es-ES',{useGrouping:'always'}).format
const number=value=>format(value===0?0:value)
const dollars=new Intl.NumberFormat('es-ES',{
  useGrouping:'always',minimumFractionDigits:2,maximumFractionDigits:6
}).format
const timeZone='Europe/Madrid'
const day=new Intl.DateTimeFormat('es-ES',{timeZone,dateStyle:'medium'}).format
const utcDay=new Intl.DateTimeFormat('es-ES',{timeZone:'UTC',dateStyle:'medium'}).format
const clock=new Intl.DateTimeFormat('es-ES',{
  timeZone,hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'
}).format
const blockStates=new Map(Object.entries({
  ok:'Comprobado',review:'Revisión',paused:'En pausa',unknown:'Sin evaluar'
}))
const incidentStates=new Map(Object.entries({
  open:'Abierta',assigned:'Asignada',diagnosed:'Diagnosticada',tested:'Prueba realizada',
  confirmed:'Recuperación confirmada'
}))
const trialStates=new Map(Object.entries({
  checking:'En comprobación',running:'En curso','verified-locally':'Verificado en local',held:'En pausa'
}))
const turnStates=new Map(Object.entries({
  planned:'Programada',running:'En curso',closed:'Cerrada',verified:'Verificada en privado',held:'Por revisar'
}))
const riskCauses=new Map(Object.entries({
  reader:'Revisión del lector',interrupted:'Turno interrumpido',separate:'Lector independiente'
}))
const stepStates=new Map(Object.entries({
  waiting:'En espera',running:'En curso',checked:'Comprobado',held:'En pausa',reused:'Prueba anterior vigente'
}))
const trialOrder=[
  ['build','Construcción'],['replay','Repetición'],['map','Proyección de Map','Map'],
  ['store','Proyección de MCP','MCP'],['comparison','Contraste']
]
const stepNames=new Intl.ListFormat('es-ES')
const systems=new Map(Object.entries({
  adp:'ADP',adpmyjobs:'ADP MyJobs',applicantpro:'ApplicantPro',bamboohr:'BambooHR',breezy:'Breezy HR',
  clearcompany:'ClearCompany',icims:'iCIMS',jazzhr:'JazzHR',join:'JOIN',oraclecloud:'Oracle Cloud',
  pageup:'PageUp',smartrecruiters:'SmartRecruiters',successfactors:'SAP SuccessFactors'
}))
const count=value=>Number.isSafeInteger(value)&&value>=0
const optionalCount=value=>value===null||count(value)
const record=value=>value!==null&&typeof value==='object'&&!Array.isArray(value)
const present=value=>typeof value==='string'&&value.trim()!==''
const total=value=>value===null?'Sin dato':number(value)
const quantity=(n,one,many,space=' ')=>number(n)+space+(n===1?one:many)

// Keep operational copy bounded even for an unbroken string. Never use a
// payload value as markup, a URL, a DOM identifier or a CSS selector.
function brief(value,limit){
  const clean=value.replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g,' ').replace(/\s+/g,' ').trim()
  const chars=Array.from(clean.slice(0,limit*2+2))
  return chars.length>limit?chars.slice(0,limit-1).join('').trimEnd()+'…':clean
}

function instant(value){
  if(typeof value!=='string')return
  const match=/^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(?:\.(\d{1,3}))?(?:Z|\+00:00)$/.exec(value)
  if(!match)return
  const iso=match[1]+'.'+(match[2]||'').padEnd(3,'0')+'Z'
  const date=new Date(iso)
  if(date.getUTCFullYear()>0&&date.toISOString()===iso)return date
}

function readings(value,generatedAt){
  if(!record(value))return
  const asOf=instant(value.asOf)
  if(!asOf||asOf>generatedAt)return
  const {sample,sevenDays,fourteenDays,sources,eligible,failed,planned,plannedJobs,systems,
    renewalRisk,riskJobs}=value
  const counts={sample,sevenDays,fourteenDays,sources,eligible,failed,planned,plannedJobs,systems,
    renewalRisk,riskJobs}
  if(!Object.values(counts).every(count))return
  if(fourteenDays>sevenDays||sevenDays>sample||eligible>sources-failed||planned>eligible)return
  if(systems>14||systems>planned||(!systems&&planned))return
  if(plannedJobs>sample||(!planned&&plannedJobs)||(!renewalRisk&&riskJobs))return
  return {asOf,counts}
}

function exact(value,keys){
  return record(value)&&Reflect.ownKeys(value).length===keys.length&&keys.every(key=>Object.hasOwn(value,key))
}

const utcSecond=value=>typeof value==='string'&&value.length===20?instant(value):undefined

const studioLogs=[
  ['intake','Entradas',{
    web:'Buzón web',community:'GitHub',cross:'Cruce de fuentes',
    read:'Lectura de portal',close:'Verificación del incremento',release:'Contraste de la edición pública'
  }],
  ['fast','Preparación rápida',{increment:'Preparación de novedades'}],
  ['batch','Lote completo',{program:'Coordinación del lote'}],
  ['catalog','Consolidación local',{
    catalog:'Catálogo',projection:'Proyección',writer:'Escritura del índice',search:'Búsqueda'
  }],
  ['package','Empaquetado web local',{container:'Contenedor web'}]
]
const studioStates=new Map(Object.entries({
  empty:'Sin registros',unavailable:'Diario no disponible',checked:'Terminado y verificado en local',
  held:'Requiere revisión',interrupted:'Interrumpido',running:'En curso al consultar',
  unconfirmed:'Turno abierto · Actividad sin confirmar'
}))
const studioSteps=new Map(Object.entries({
  checked:'Verificada',held:'Requiere revisión',running:'En curso',unconfirmed:'Sin confirmar'
}))
const openStudioState=state=>state==='running'||state==='unconfirmed'
const studioList=(items,limit)=>Array.isArray(items)&&items.length<=limit&&Reflect.ownKeys(items).length===items.length+1

// Each journal reports one turn. Repeated steps are valid, especially when
// several portals were read. Neither the order nor the number implies a total.
function studioReading(value){
  if(!exact(value,['observedAt','lanes']))return
  const observedAt=utcSecond(value.observedAt),lanes=[]
  if(!observedAt||!studioList(value.lanes,studioLogs.length)||value.lanes.length!==studioLogs.length)return
  for(const [i,[kind,label,names]] of studioLogs.entries()){
    const row=value.lanes[i]
    if(!record(row)||row.kind!==kind||!studioStates.has(row.state))return
    const {state}=row
    if(state==='empty'||state==='unavailable'){
      if(!exact(row,['kind','state']))return
      lanes.push({kind,label,state})
      continue
    }
    if(!exact(row,['kind','state','opened','closed','issues','calls','steps']))return
    const opened=instant(row.opened),closed=row.closed===null?null:instant(row.closed)
    if(!opened||opened>observedAt||closed===undefined||openStudioState(state)!==(closed===null))return
    if(closed&&(closed<opened||closed>observedAt))return
    if(!count(row.issues)||!count(row.calls)||!studioList(row.steps,250))return
    const steps=[]
    for(const entry of row.steps){
      if(!exact(entry,['step','state','ms']))return
      const {step,state,ms}=entry
      if(typeof step!=='string'||!Object.hasOwn(names,step)||!studioSteps.has(state))return
      if(!optionalCount(ms)||(openStudioState(state)&&ms!==null))return
      steps.push({label:names[step],state,ms})
    }
    lanes.push({kind,label,state,opened,closed,issues:row.issues,calls:row.calls,steps})
  }
  return {observedAt,lanes}
}

const flowCounts=['received','pending','review','map','mcp','postings']
const flowNumber=value=>count(value)&&value<=1e9
const flowStates=new Map(Object.entries({
  listening:'A la espera de altas',busy:'Procesando altas',retry:'Reintentando',stopped:'Lector detenido'
}))
const flowChannels=new Map([['inbox','Web o línea de comandos'],['catalog','Descubrimiento']])
const flowPhases=new Map(Object.entries({
  received:'Página recibida',checking:'Comprobando',branding:'Preparando la imagen',publishing:'Publicando',
  mapped:'En el mapa',consolidated:'Consolidada',review:'En revisión',empty:'Sin ofertas',
  retry:'Reintento',excluded:'Excluida'
}))
const flowReasons=new Map(Object.entries({
  none:'',known:'Página ya conocida',unsupported:'Sin lector compatible',hold:'Alta retenida',
  unavailable:'Página no disponible',unresolved:'Origen sin identificar',paused:'Lectura en pausa',
  receipt:'Recibo por verificar',operator:'Decisión del operador',policy:'Criterio de admisión',other:'Otro motivo'
}))
const handoffStates=new Map(Object.entries({
  sent:'Lote enviado',check:'Envío por verificar',empty:'Sin envíos'
}))
const recoveryModes=new Map(Object.entries({
  waiting:'En espera',active:'En curso',paused:'En pausa',done:'Lote finalizado'
}))
const recoveryCounts=['waiting','running','mapped','held']

function flowRecovery(value,received){
  if(!exact(value,['total','mode',...recoveryCounts]))return
  const {total,mode,waiting,running,mapped,held}=value
  if(![total,waiting,running,mapped,held].every(flowNumber)||!total||total>received)return
  if(waiting+running+mapped+held!==total||!recoveryModes.has(mode))return
  // Finishing the pass says nothing about publication of the held receipts.
  if((mode==='done')!==(waiting+running===0))return
  return {total,mode:recoveryModes.get(mode),waiting,running,mapped,held}
}

// Both observations can predate the current reader. Null means missing
// evidence, while an invalid record disqualifies the whole heartbeat.
function flowRelease(value,at){
  if(value===null)return null
  if(!exact(value,['observed','built','postings','boards','added','sources']))return
  const observed=utcSecond(value.observed),built=utcSecond(value.built)
  if(!observed||!built||built>observed||observed>at)return
  const {postings,boards,added,sources}=value
  if(![postings,boards,added,sources].every(flowNumber)||!postings||!boards)return
  if((sources===0)!==(added===0)||sources>added||added>postings||sources>boards)return
  return {observed,built,postings,boards,added,sources}
}

function flowHandoff(value,at){
  if(value===null)return null
  if(!exact(value,['cut','status','forms','discoveries','waiting']))return
  const cut=utcSecond(value.cut),{status,forms,discoveries,waiting}=value
  if(!cut||cut>at||!handoffStates.has(status)||![forms,discoveries,waiting].every(flowNumber))return
  // Deferred pages stay in the inbox even when the batch sent nothing.
  if(status==='empty'&&(forms||discoveries))return
  return {cut,status,forms,discoveries,waiting}
}

// A transition may share a second with another one. The counters may overlap
// and the age of a page is independent of the current operator's uptime.
function flowReading(value){
  const version=value?.version
  if(![1,2,3,4].includes(version))return
  const root=['version','at','started','state','counts','recent']
  if(version>=3)root.push('release','handoff')
  if(version===4)root.push('recovery')
  if(!exact(value,root))return
  const {state,counts,recent}=value
  const at=utcSecond(value.at),started=utcSecond(value.started)
  if(!at||!started||started>at||at>Date.now()||!flowStates.has(state))return
  if(!exact(counts,flowCounts)||!flowCounts.every(key=>flowNumber(counts[key]))||!studioList(recent,16))return
  const release=version>=3?flowRelease(value.release,at):null
  const handoff=version>=3?flowHandoff(value.handoff,at):null
  const recovery=version===4?flowRecovery(value.recovery,counts.received):null
  if(release===undefined||handoff===undefined||recovery===undefined)return
  const keys=['at','channel','phase','seconds','jobs']
  if(version>=2)keys.push('number','reason')
  let previous=at
  const events=[]
  for(const entry of recent){
    if(!exact(entry,keys))return
    const time=utcSecond(entry.at),{channel,phase,seconds,jobs}=entry
    if(!time||time<started||time>previous||!flowChannels.has(channel)||!flowPhases.has(phase))return
    if(!flowNumber(seconds)||!flowNumber(jobs))return
    // History is a moving window. Only Studio can identify the same
    // submission across polls, and v1 gives us no such evidence.
    let id=null,reason=''
    if(version>=2){
      id=entry.number
      const code=entry.reason
      if(!flowNumber(id)||id===0||!flowReasons.has(code))return
      if(phase==='review'||phase==='excluded')reason=flowReasons.get(code)
    }
    events.push({time,id,reason,channel,phase,seconds,jobs})
    previous=time
  }
  return {at,started,state,counts,events,release,handoff,recovery}
}

function publicClosing(value){
  if(!exact(value,['observedAt','webAt','mcpAt','web','mcp','sameEdition','deadline','risk']))return
  const {web,mcp,sameEdition,risk}=value
  const observedAt=utcSecond(value.observedAt),deadline=utcSecond(value.deadline)
  const webAt=utcSecond(value.webAt),mcpAt=utcSecond(value.mcpAt)
  if(!observedAt||!webAt||!mcpAt||!deadline||webAt>observedAt||mcpAt>observedAt||deadline<=observedAt)return
  if(!count(web)||!count(mcp)||typeof sameEdition!=='boolean')return
  if(sameEdition&&(web!==mcp||value.webAt!==value.mcpAt))return
  if(!Array.isArray(risk)||risk.length>riskCauses.size||Reflect.ownKeys(risk).length!==risk.length+1)return
  const groups=new Map(),totals={sources:0,jobs:0}
  for(const row of risk){
    if(!exact(row,['cause','sources','jobs']))return
    const {cause,sources,jobs}=row
    if(!riskCauses.has(cause)||groups.has(cause)||!count(sources)||!sources||!count(jobs))return
    totals.sources+=sources
    totals.jobs+=jobs
    if(!count(totals.sources)||totals.jobs>mcp)return
    groups.set(cause,{sources,jobs})
  }
  return {observedAt,webAt,mcpAt,web,mcp,sameEdition,deadline,groups,totals}
}

function availabilityEvidence(value,closing){
  if(!closing||!exact(value,['editionAt','active','total','hidden','watching','reviewedAt','added','verified','writerMs']))return
  const {active,total,hidden,watching,added,verified,writerMs}=value
  const editionAt=utcSecond(value.editionAt),reviewedAt=utcSecond(value.reviewedAt)
  if(!editionAt||editionAt.getTime()!==closing.mcpAt.getTime()||active!==closing.mcp)return
  if(!reviewedAt||reviewedAt<=editionAt||![active,total,hidden,watching,added,verified,writerMs].every(count))return
  if(total-active!==hidden||watching>active||!added||verified-active!==added||!writerMs)return
  return {editionAt,active,total,hidden,watching,reviewedAt,added,verified,writerMs}
}

function migrationEvidence(value,closing){
  const keys=['active','cycles','compared','referenceMs','mapsMs','firstBoards','kept','blockedJobs']
  if(!closing||!exact(value,['editionAt',...keys]))return
  const editionAt=utcSecond(value.editionAt)
  const {active,cycles,compared,referenceMs,mapsMs,firstBoards,kept,blockedJobs}=value
  if(!editionAt||editionAt.getTime()!==closing.mcpAt.getTime()||active!==closing.mcp)return
  if(!keys.every(key=>count(value[key])&&value[key]>0))return
  if(cycles!==2||compared<kept||kept<active||blockedJobs>active||firstBoards>active)return
  return {editionAt,active,compared,referenceMs,mapsMs,firstBoards,kept,blockedJobs}
}

function rehearsal(value){
  if(!exact(value,['at','state','mode','seconds','listed','sources','added','returned','missing','steps']))return
  const {state,mode,seconds,listed,sources,added,returned,missing,steps}=value
  const at=instant(value.at)
  if(!at||value.at.length!==20||!trialStates.has(state)||(mode!=='routine'&&mode!=='final'))return
  if(![seconds,listed,sources,added,returned,missing].every(count)||returned>added||added>listed)return
  if(!Array.isArray(steps)||steps.length!==trialOrder.length||Reflect.ownKeys(steps).length!==steps.length+1)return
  const checks=[],held=[],running=[]
  let done=0
  for(const [i,[id,name,short=name]] of trialOrder.entries()){
    const step=steps[i]
    if(!exact(step,['id','status','ms'])||step.id!==id||!stepStates.has(step.status))return
    const {status,ms}=step
    if(status==='checked' ? !count(ms) : ms!==null)return
    if(status==='checked'||status==='reused')done++
    if(status==='held')held.push(short)
    if(status==='running')running.push(short)
    checks.push({name,status,ms})
  }
  // Completed evidence alone cannot promote a pass still being checked.
  if(state==='verified-locally'&&done!==checks.length)return
  if(state==='held'&&!held.length)return
  return {at,mode,state,seconds,counts:{listed,sources,added,returned,missing},checks,done,held,running}
}

function contributionGroup(value){
  if(!exact(value,['boards','jobs']))return false
  const {boards,jobs}=value
  return count(boards)&&count(jobs)&&(boards===0?jobs===0:jobs>=boards)
}

function boardContributions(value,{listed,sources}){
  if(!exact(value,['registered','candidate']))return
  const {registered,candidate}=value
  if(!contributionGroup(registered)||!contributionGroup(candidate))return
  // Bound sums before adding. Reviewed pages can include previously listed jobs.
  if(registered.boards>30-candidate.boards||registered.jobs>listed-candidate.jobs)return
  const boards=registered.boards+candidate.boards
  if(!boards||boards>sources)return
  return {registered,candidate,boards,jobs:registered.jobs+candidate.jobs}
}

// Only the observed phase can confirm a start, a close or a private comparison.
function firstReading(value){
  if(!exact(value,['checkedAt','plannedAt','phase','admitted','selected','due','read','complete','listed']))return
  const {phase,admitted,selected,due,read,complete,listed}=value
  const checkedAt=instant(value.checkedAt),plannedAt=instant(value.plannedAt)
  if(!checkedAt||value.checkedAt.length!==20||!plannedAt||value.plannedAt.length!==20||!turnStates.has(phase))return
  if(![admitted,selected,due].every(count)||!admitted||selected>admitted||due>selected)return
  if(due<admitted&&phase!=='held')return
  if(read===null){
    if(complete!==null||phase==='closed'||phase==='verified')return
  }else if(phase==='planned'||phase==='running'||!count(read)||!count(complete)||read>due||complete>read)return
  if(phase==='verified' ? !count(listed)||complete!==admitted : listed!==null)return

  const label=turnStates.get(phase)+(due<admitted?' · '+number(admitted-due)+' sin lectura prevista':'')
  const amount=(n,one,many)=>quantity(n,one,many,'\u00a0')
  let summary=amount(admitted,'empresa admitida','empresas admitidas')+' · '+number(selected)+' en el lote · '+
    amount(due,'prevista','previstas')
  summary+=read===null?' para lectura.':'. '+amount(read,'lectura','lecturas')+', '+amount(complete,'completa','completas')+'.'
  if(phase==='planned')summary+=' Lote comprobado. Inicio sin confirmar.'
  if(phase==='running')summary+=' Inicio confirmado.'
  if(phase==='closed')summary+=' Ofertas pendientes de cotejo.'
  if(phase==='verified')summary+=' '+amount(listed,'oferta cotejada','ofertas cotejadas')+
    ' en Map privado y MCP para estas empresas. El cotejo no confirma la publicación.'
  return {checkedAt,plannedAt,phase,label,summary}
}

function inboxDelivery(value){
  if(!exact(value,['day','checkedAt','acknowledged','total','registered','retired','conflict','awaiting','stopped'])||
    !exact(value.awaiting,['ordinary','separate','collection','unassigned','ambiguous']))return
  const {acknowledged,total,registered,retired,conflict,stopped}=value
  const {ordinary,separate,collection,unassigned,ambiguous}=value.awaiting
  // The batch key stays in UTC even if the check falls on the next day in Madrid.
  const batch=typeof value.day==='string'&&instant(value.day+'T00:00:00Z'),checkedAt=instant(value.checkedAt)
  if(!batch||!checkedAt||value.checkedAt.length!==20||batch>checkedAt||typeof acknowledged!=='boolean')return
  if(!total||![total,registered,retired,conflict,stopped,ordinary,separate,collection,unassigned,ambiguous]
    .every(n=>count(n)&&n<=200))return
  const routed=ordinary+separate+collection,pending=routed+unassigned+ambiguous
  if(registered+retired+conflict+pending!==total||stopped>routed)return

  // Registry issues are outside the pending count. Missing or ambiguous
  // readers are part of it, even when no single route can be proposed.
  const review=[retired&&quantity(retired,'coincide con un registro retirado','coinciden con registros retirados'),
    conflict&&quantity(conflict,'conflicto entre clave y dirección','conflictos entre clave y dirección')].filter(Boolean)
  const routes=[ordinary&&number(ordinary)+' con lector ordinario',separate&&number(separate)+' en turno separado',
    collection&&quantity(collection,'en una colección','en colecciones')].filter(Boolean)
  const unresolved=[unassigned&&number(unassigned)+' sin ruta de lectura',
    ambiguous&&number(ambiguous)+' con varias rutas posibles'].filter(Boolean)
  return {day:value.day,batch,checkedAt,pending,
    text:{
      pending:quantity(pending,'pendiente','pendientes')+' de admisión',
      summary:quantity(total,'propuesta','propuestas')+' · '+number(registered)+' en el registro activo. '+
        (acknowledged?'Acuse de recepción registrado':'Sin acuse de recepción'),
      review:review.length?'Registro por revisar · '+review.join(' · '):'',
      routes:routes.length?'Reparto posible · '+routes.join(' · '):'',
      stopped:stopped?'La lista de paradas excluye '+quantity(stopped,'propuesta','propuestas')+' de este reparto.':'',
      unresolved:unresolved.length?'Entre las pendientes · '+unresolved.join(' · '):''
    }}
}

// Validate the full pass before replacing any part of the last good reading.
function sample(data){
  if(!record(data)||data.mode!=='shadow')return
  const generatedAt=instant(data.generatedAt)
  const editionAt=data.editionAt===null?null:instant(data.editionAt)
  if(!generatedAt||editionAt===undefined)return
  const freshness=Object.hasOwn(data,'freshness')?readings(data.freshness,generatedAt):null
  const trial=Object.hasOwn(data,'trial')?rehearsal(data.trial):null
  const turn=Object.hasOwn(data,'turn')?firstReading(data.turn):null
  const inboxPlan=Object.hasOwn(data,'inboxPlan')?inboxDelivery(data.inboxPlan):null
  const closing=Object.hasOwn(data,'closing')?publicClosing(data.closing):null
  const availability=Object.hasOwn(data,'availability')?availabilityEvidence(data.availability,closing):null
  const migration=Object.hasOwn(data,'migration')?migrationEvidence(data.migration,closing):null
  if([freshness,trial,turn,inboxPlan,closing,availability,migration].includes(undefined))return
  if(Object.hasOwn(data,'contributions')){
    if(trial?.state!=='verified-locally')return
    trial.contributions=boardContributions(data.contributions,trial.counts)
    if(!trial.contributions)return
  }
  const {map,mcp,sameEdition,groups,automatic,externalCalls,costMicros,blocks,incidents,runs}=data
  if(!optionalCount(map)||!optionalCount(mcp)||!(sameEdition===null||typeof sameEdition==='boolean'))return
  if(![groups,automatic,externalCalls,costMicros].every(count)||automatic>groups)return
  if(![blocks,incidents,runs].every(Array.isArray))return
  const names=new Map(),seen=new Set()
  for(const row of blocks){
    if(!record(row)||!present(row.id)||names.has(row.id)||!present(row.name)||!present(row.owner))return
    if(!blockStates.has(row.state)||typeof row.summary!=='string'||!count(row.checks))return
    names.set(row.id,brief(row.name,64))
  }
  for(const row of incidents){
    if(!record(row)||!present(row.id)||seen.has(row.id)||!present(row.block)||!present(row.owner))return
    if(!incidentStates.has(row.state)||!present(row.title)||!count(row.observations))return
    if(row.ats!==null&&!present(row.ats))return
    if(typeof row.next!=='string'&&!(row.state==='confirmed'&&row.next===null))return
    seen.add(row.id)
  }
  for(const row of runs){
    if(!record(row)||typeof row.day!=='string'||!instant(row.day+'T00:00:00Z'))return
    if(!optionalCount(row.listed)||!optionalCount(row.seconds)||typeof row.confirmed!=='boolean')return
    if(row.exit!==null&&!Number.isSafeInteger(row.exit))return
  }
  // An optional journal failure must not discard an otherwise valid report.
  const studio=Object.hasOwn(data,'studio')?studioReading(data.studio):null
  return {generatedAt,editionAt,map,mcp,sameEdition,groups,automatic,externalCalls,costMicros,
    blocks,incidents,runs,names,freshness,trial,turn,inboxPlan,closing,availability,migration,studio}
}

function stamp(node,date){
  if(!date){
    node.removeAttribute('datetime')
    node.textContent=''
    return
  }
  node.dateTime=date.toISOString()
  node.textContent=day(date)+' · '+clock(date)
}

function showReadings(section,reading,closing){
  if(!reading&&section.hidden)return
  // Keep the measurements at their own cutoff. Only one forecast belongs on screen.
  const risk=section.querySelector('#reading-risk')
  risk.hidden=!!(reading&&closing)
  section.querySelector('h2').textContent=risk.hidden?'Antigüedad de las lecturas del pase local':'Antigüedad de las lecturas'
  stamp(section.querySelector('time'),reading?.asOf)
  for(const node of section.querySelectorAll('[data-freshness]')){
    node.textContent=reading&&!(risk.hidden&&risk.contains(node))?number(reading.counts[node.dataset.freshness]):''
  }
  section.hidden=!reading
}

function coverageGroup(doc,name,{sources,jobs}){
  const group=doc.createElement('div'),label=doc.createElement('dt'),value=doc.createElement('dd')
  label.textContent=name
  value.textContent=quantity(sources,'fuente','fuentes','\u00a0')+', '+quantity(jobs,'oferta','ofertas','\u00a0')
  group.append(label,value)
  return group
}

function duration(seconds,gap=' '){
  if(seconds===null)return 'Sin dato'
  const parts=[],hours=Math.floor(seconds/3600),minutes=Math.floor(seconds%3600/60)
  if(hours)parts.push(number(hours)+gap+'h')
  if(minutes)parts.push(minutes+gap+'min')
  if(seconds%60||!seconds)parts.push(seconds%60+gap+'s')
  return parts.join(' ')
}

// Keep each value with its unit when a long duration wraps on a phone.
const flowAge=seconds=>duration(seconds,seconds<60?' ':'\u00a0')

function flowDuration(events,index){
  const end=events[index],total=flowAge(end.seconds)+' desde el alta'
  if(end.id===null||(end.phase!=='mapped'&&end.phase!=='review'))return total
  // Scan only this validated, newest-first window. Each step in the same
  // attempt must agree on the submission time, even across a long wait.
  for(let i=index+1;i<events.length;i++){
    const step=events[i]
    if(step.id!==end.id||step.channel!==end.channel)continue
    const elapsed=end.seconds-step.seconds
    if(end.time-step.time!==elapsed*1000)break
    if(step.phase==='checking'){
      if(elapsed>0&&elapsed<end.seconds)return flowAge(elapsed)+' desde comprobación · '+total
      break
    }
    if(step.phase!=='branding'&&step.phase!=='publishing')break
  }
  return total
}

function trialStep(doc,{name,status,ms}){
  const item=doc.createElement('li'),label=doc.createElement('strong'),result=doc.createElement('span')
  label.textContent=name
  result.textContent=stepStates.get(status)+(ms===null?'':' · '+number(ms)+' ms')
  item.dataset.state=status
  item.append(label,' ',result)
  return item
}

// Only the step evidence distinguishes reuse from fresh work. A short
// elapsed time can also belong to a pass that ran some checks again.
function trialWork({checks,done}){
  if(!done)return checks.every(step=>step.status==='waiting')?'Pruebas en espera':''
  const reused=checks.filter(step=>step.status==='reused').length
  if(reused===checks.length)return 'Se reutilizaron todas las pruebas sin reconstruir el índice.'
  if(reused===done)return quantity(reused,'prueba reutilizada','pruebas reutilizadas')
  const performed=quantity(done-reused,'prueba realizada','pruebas realizadas')
  return reused?performed+' y '+quantity(reused,'reutilizada','reutilizadas'):performed
}

function showContributions(node,groups){
  if(!groups){
    if(node.hidden)return
    node.hidden=true
    node.replaceChildren()
    return
  }
  const {boards,jobs,registered,candidate}=groups
  // Keep each count with its unit when the text wraps on a phone.
  const offers=n=>quantity(n,'oferta','ofertas','\u00a0')
  const pages=quantity(boards,'página de empleo revisada','páginas de empleo revisadas','\u00a0')
  const pending=quantity(candidate.boards,'página pendiente de admisión','páginas pendientes de admisión')
  const sentences=[
    'El ensayo local de Map y MCP incluye '+offers(jobs)+' de '+pages+'.',
    quantity(registered.boards,'página','páginas')+' en el registro ('+offers(registered.jobs)+').',
    pending+' ('+offers(candidate.jobs)+').',
    'El registro no confirma la publicación.'
  ]
  // Leave the live region alone when a refresh only changes other observations.
  if(node.textContent===sentences.join(' '))return
  node.hidden=false
  node.replaceChildren(...sentences.map((sentence,index)=>{
    const part=node.ownerDocument.createElement(index?'span':'strong')
    part.textContent=(index?' ':'')+sentence
    return part
  }))
}

// Show fractions for quick runs and keep the exact value on the longer ones.
function showElapsed(label,ms){
  const exact=ms==null?'':format(ms+'e-3')+' s'
  if(ms>=60000){
    const seconds=Math.round(ms/1000)
    label.textContent=number(Math.floor(seconds/60))+' min '+String(seconds%60).padStart(2,'0')+' s'
    label.setAttribute('title',exact)
  }else{
    label.textContent=exact
    label.removeAttribute('title')
  }
}

function showMigration(section,evidence){
  if(!evidence&&section.hidden)return
  const $=selector=>section.querySelector(selector)
  stamp($('#migration-at'),evidence?.editionAt)
  $('#migration-active').textContent=evidence?quantity(evidence.active,'oferta activa','ofertas activas'):''
  $('#migration-compared').textContent=evidence?number(evidence.compared):''
  // Scale by raw elapsed time, even if the labels round to the same second.
  for(const key of ['reference','maps']){
    const node=$('#migration-'+key),bar=node.querySelector('rect')
    const ms=evidence?.[key+'Ms']
    showElapsed(node.querySelector('span'),ms)
    if(evidence)bar.setAttribute('width',String(ms/Math.max(evidence.referenceMs,evidence.mapsMs)))
    else bar.removeAttribute('width')
  }
  $('#migration-boards').textContent=evidence?
    'Simulamos una oferta por página en '+quantity(evidence.firstBoards,'página real','páginas reales')+
    '. Maps conservó '+quantity(evidence.kept,'ficha previa','fichas previas')+
    (evidence.kept===1?'.':', incluidas las retiradas.'):''
  $('#migration-blocked').textContent=evidence?
    'Hicimos fallar una colección. Maps retuvo la edición porque habría dejado fuera '+
    quantity(evidence.blockedJobs,'oferta','ofertas')+'. Ninguna oferta desapareció de producción por el ensayo.':''
  if(!evidence)$('details').open=false
  section.hidden=!evidence
}

function showTrial(section,badge,trial){
  if(!trial&&section.hidden)return
  const $=selector=>section.querySelector(selector)
  const state=trial?trialStates.get(trial.state):''
  const label=trial?'Ensayo local · '+(trial.state==='verified-locally'?'Verificado':state):'Ensayo local'
  if(badge.textContent!==label)badge.textContent=label
  if(trial)section.dataset.state=trial.state==='verified-locally'?'ok':trial.state==='held'?'paused':'review'
  else delete section.dataset.state
  $('#trial-title').textContent=trial?(trial.mode==='final'?'Ensayo final':'Ensayo de rutina'):''
  $('#trial-state').textContent=state
  stamp($('#trial-at'),trial?.at)
  for(const node of section.querySelectorAll('[data-trial]')){
    node.textContent=trial?number(trial.counts[node.dataset.trial]):''
  }
  $('#trial-duration').textContent=trial?duration(trial.seconds):''
  showContributions($('#trial-contributions'),trial?.contributions)
  const work=$('#trial-work')
  work.textContent=trial?trialWork(trial):''
  work.hidden=!work.textContent
  $('#trial-progress').textContent=trial?trial.done+' de '+trial.checks.length+' pasos resueltos':''
  // Map and MCP can be in different states at the same observation.
  for(const status of ['held','running']){
    const node=$('#trial-'+status),names=trial?.[status]
    node.textContent=names?.length?stepStates.get(status)+' · '+stepNames.format(names):''
    node.hidden=!node.textContent
  }
  // Keep the native disclosure and its keyboard position across updates.
  $('#trial-steps').replaceChildren(...(trial?.checks??[]).map(step=>trialStep(section.ownerDocument,step)))
  if(!trial)$('details').open=false
  section.hidden=!trial
}

function showTurn(section,turn){
  if(!turn&&section.hidden)return
  const $=selector=>section.querySelector(selector)
  const state=$('#turn-state'),summary=$('#turn-summary'),planned=$('#turn-planned-at'),checked=$('#turn-checked-at')
  // Avoid repeating a live announcement when only the trial or incidents change.
  if(turn&&state.textContent===turn.label&&summary.textContent===turn.summary&&
    planned.dateTime===turn.plannedAt.toISOString()&&checked.dateTime===turn.checkedAt.toISOString())return
  if(turn)section.dataset.state=turn.phase==='held'?'paused':turn.phase==='verified'?'ok':'review'
  else delete section.dataset.state
  state.textContent=turn?.label??''
  summary.textContent=turn?.summary??''
  stamp(planned,turn?.plannedAt)
  stamp(checked,turn?.checkedAt)
  section.hidden=!turn
}

function showInbox(section,plan){
  if(!plan&&section.hidden)return
  const $=selector=>section.querySelector(selector)
  const batch=$('#inbox-day'),checked=$('#inbox-checked-at')
  const lines=['pending','summary','review','routes','stopped','unresolved'].map(key=>[$('#inbox-'+key),plan?.text[key]??''])
  // Equal totals can hide a new delivery or changed registry conflicts.
  if(plan&&batch.dateTime===plan.day&&checked.dateTime===plan.checkedAt.toISOString()&&
    lines.every(([node,text])=>node.textContent===text))return
  if(plan){
    section.dataset.state=plan.pending?'review':'unknown'
    batch.dateTime=plan.day
    batch.textContent=utcDay(plan.batch)
  }else{
    delete section.dataset.state
    stamp(batch,null)
  }
  stamp(checked,plan?.checkedAt)
  for(const [node,text] of lines){
    node.textContent=text
    node.hidden=!text
  }
  section.hidden=!plan
}

function studioStep(doc,{label,state,ms}){
  const item=doc.createElement('li'),name=doc.createElement('strong')
  const result=doc.createElement('span'),elapsed=doc.createElement('span')
  item.dataset.state=state
  name.textContent=label
  result.textContent=studioSteps.get(state)
  elapsed.className='studio-ms'
  if(ms===null)elapsed.textContent=openStudioState(state)?'':'Sin medición'
  else if(ms<1000)elapsed.textContent=number(ms)+' ms'
  else showElapsed(elapsed,ms)
  item.append(name,' ',result,' ',elapsed)
  return item
}

function studioLane(template,lane,steps=lane.steps){
  const article=template.content.firstElementChild.cloneNode(true)
  const $=selector=>article.querySelector(selector)
  article.dataset.kind=lane.kind
  article.dataset.state=lane.state
  $('h3').textContent=lane.label
  $('.tag').textContent=studioStates.get(lane.state)
  if(!lane.opened){
    $('.studio-record').remove()
    return article
  }
  const [start,end]=article.querySelectorAll('time')
  stamp(start,lane.opened)
  if(lane.closed)stamp(end,lane.closed)
  else end.parentElement.remove()
  const [issues,calls]=article.querySelectorAll('.studio-counts span')
  issues.textContent=quantity(lane.issues,'incidencia abierta','incidencias abiertas')
  if(lane.issues)issues.className='studio-issues'
  calls.textContent=quantity(lane.calls,'consulta de diagnóstico','consultas de diagnóstico')
  if(steps.length)$('ol').append(...steps.map(step=>studioStep(template.ownerDocument,step)))
  else $('ol').replaceWith('Sin etapas registradas.')
  return article
}

function studioPanel(doc,refresh,live){
  const section=doc.getElementById('studio'),template=doc.getElementById('studio-lane')
  const link=doc.getElementById('studio-access').content.firstElementChild.cloneNode(true)
  const $=selector=>section.querySelector(selector)
  const journal=$('#studio-journal'),flow=$('#flow')
  const earlier=$('#studio-earlier'),others=$('#studio-others'),warning=$('#studio-warning')
  if(live)refresh.before(link)
  let latest
  return reading=>{
    if(reading===null&&journal.hidden)return
    // This clock belongs to the local consultation, never to a publication,
    // the indexing rehearsal or the last change in the main report.
    if(reading&&latest&&reading.observedAt<latest)reading=undefined
    const absent=reading===null
    if(absent&&!live){
      if(doc.activeElement===link||section.contains(doc.activeElement))refresh.focus()
      link.remove()
    }else if(!link.isConnected)refresh.before(link)
    if(reading)latest=reading.observedAt
    stamp($('#studio-observed-at'),reading?.observedAt)
    $('#studio-clock').hidden=!reading
    warning.hidden=reading!==undefined
    warning.textContent=warning.hidden?'':'No se pudo verificar la consulta del Studio. Pulsa Actualizar para reintentar.'

    // Keep the latest intake steps in view even after a long series of portal
    // reads. Keep both native disclosures stable across manual refreshes.
    const [intake,...rest]=reading?.lanes??[]
    const steps=intake?.steps??[],previous=steps.slice(0,-6)
    if(!previous.length){
      if(earlier.contains(doc.activeElement))refresh.focus()
      earlier.open=false
    }
    if(!reading){
      if(others.contains(doc.activeElement))refresh.focus()
      others.open=false
    }
    $('#studio-intake').replaceChildren(...(intake?[studioLane(template,intake,steps.slice(-6))]:[]))
    earlier.querySelector('ol').replaceChildren(...previous.map(step=>studioStep(doc,step)))
    earlier.hidden=!previous.length
    $('#studio-lanes').replaceChildren(...rest.map(lane=>studioLane(template,lane)))
    $('#studio-content').hidden=!reading
    journal.hidden=absent
    section.hidden=absent&&flow.hidden
  }
}

function readOptions(signal){
  return {method:'GET',mode:'same-origin',cache:'no-store',credentials:'omit',
    redirect:'error',referrerPolicy:'no-referrer',signal}
}

function flowPanel(doc){
  const $=id=>doc.getElementById(id)
  const panel=$('flow'),status=$('flow-state')
  const template=$('flow-event'),list=$('flow-recent'),empty=$('flow-empty')
  const details=$('flow-data'),beat=$('flow-at'),started=$('flow-started')
  const cells=flowCounts.map(key=>[key,$('flow-'+key)])
  const recovered=recoveryCounts.map(key=>[key,$('flow-recovery-'+key)])
  const delivery=['forms','discoveries','waiting'].map(key=>[key,$('flow-'+key)])
  const totals=(jobs,boards)=>quantity(jobs,'oferta','ofertas')+' · '+quantity(boards,'portal','portales')
  const change=(node,text)=>{if(node.textContent!==text)node.textContent=text}
  const time=(node,value)=>{
    const iso=value?.toISOString()??''
    if(node.dateTime===iso)return
    if(node!==beat)return stamp(node,value)
    if(value)beat.dateTime=iso
    else beat.removeAttribute('datetime')
    change(beat.firstElementChild,value?day(value):'')
    change(beat.lastElementChild,value?'· '+clock(value):'')
  }
  const messages={
    loading:'Consultando el lector…',unavailable:'Sin datos del lector',stale:'Sin latido reciente · Datos desactualizados',
    invalid:'Lectura no válida',error:'No se pudo consultar el lector'
  }
  return (data,state)=>{
    // Only the state is live. A heartbeat must not announce every timestamp,
    // replace a focused scroll region or rebuild the manual report.
    if(panel.dataset.state!==state){
      panel.dataset.state=state
      change(status,flowStates.get(state)??messages[state]??'')
    }
    time(beat,data?.at)
    time(started,data?.started)
    for(const [key,cell] of cells)change(cell,data?number(data.counts[key]):'')
    const events=data?.events??[]
    while(list.childElementCount>events.length)list.lastElementChild.remove()
    for(const [index,event] of events.entries()){
      const row=list.children[index]??template.content.firstElementChild.cloneNode(true)
      const [at,step,channel,seconds,jobs]=row.children
      const [label,phase,reason]=step.children
      time(at,event.time)
      change(label,event.id===null?'':'Alta '+number(event.id))
      change(phase,flowPhases.get(event.phase))
      change(reason,event.reason)
      change(channel,flowChannels.get(event.channel))
      change(seconds,flowDuration(events,index))
      change(jobs,quantity(event.jobs,'oferta','ofertas'))
      if(!row.parentNode)list.append(row)
    }
    change(empty,events.length?'':data?'Sin cambios recientes.':'Sin datos.')
    empty.toggleAttribute('hidden',!!events.length)
    details.toggleAttribute('hidden',!data)

    // Keep this subset separate from the totals and the scrollable history.
    const recovery=data?.recovery
    change($('flow-recovery-mode'),recovery?(state==='stale'?'Último estado · ':'')+recovery.mode:'')
    change($('flow-recovery-total'),recovery?
      quantity(recovery.total,'recibo ya incluido','recibos ya incluidos')+' en el total.':'')
    for(const [key,cell] of recovered)change(cell,recovery?number(recovery[key]):'')
    $('flow-recovery').toggleAttribute('hidden',!recovery)

    // The release already includes its increment. Neither the reader's
    // counts nor a delivery to the registry add to the public totals.
    const release=data?.release,handoff=data?.handoff
    change($('flow-release-total'),release?totals(release.postings,release.boards):'')
    change($('flow-release-added'),release?totals(release.added,release.sources):'')
    time($('flow-built'),release?.built)
    time($('flow-observed'),release?.observed)
    change($('flow-handoff-state'),handoff?handoffStates.get(handoff.status):'')
    time($('flow-cut'),handoff?.cut)
    for(const [key,cell] of delivery)change(cell,handoff?number(handoff[key]):'')
    $('flow-release').toggleAttribute('hidden',!release)
    $('flow-handoff').toggleAttribute('hidden',!handoff)
    $('flow-context').toggleAttribute('hidden',!release&&!handoff)
  }
}

function watchFlow(doc,read,enter){
  const win=doc.defaultView,section=doc.getElementById('studio'),panel=doc.getElementById('flow')
  const journal=doc.getElementById('studio-journal'),show=flowPanel(doc)
  let suspended=false,active,next,expiry,latest,current
  const selected=()=>win.location.hash==='#studio'
  const visible=()=>selected()&&!suspended&&doc.visibilityState==='visible'

  // Expire the evidence even if the next response is slow or the tab slept.
  function heartbeat(){
    win.clearTimeout(expiry)
    if(!current||!visible())return
    const remaining=current.at.getTime()+40000-Date.now()
    show(current,remaining<0?'stale':current.state)
    if(remaining>=0)expiry=win.setTimeout(heartbeat,remaining+1)
  }

  function finish(request,data,reason='invalid'){
    if(active!==request)return
    active=null
    win.clearTimeout(request.deadline)
    if(!visible())return
    if(data&&latest&&data.at<latest)data=undefined
    current=data
    if(data){
      latest=data.at
      heartbeat()
    }else{
      win.clearTimeout(expiry)
      show(null,reason)
    }
    next=win.setTimeout(poll,5000)
  }

  async function poll(){
    next=undefined
    if(active||!visible())return
    const request=active={controller:new win.AbortController()}
    request.deadline=win.setTimeout(()=>{
      request.controller.abort()
      finish(request,null,'error')
    },10000)
    try{
      const response=await read('/flow',{...readOptions(request.controller.signal),headers:{'X-Studio-Flow':'4'}})
      if(active!==request)return
      if(!response.ok)return finish(request,null,response.status===503?'unavailable':'error')
      const data=await response.json()
      if(active===request)finish(request,flowReading(data))
    }catch{
      finish(request,null,'error')
    }
  }

  function sync(event){
    const route=selected()
    if(!visible()){
      win.clearTimeout(next)
      win.clearTimeout(expiry)
      next=undefined
      if(active){
        win.clearTimeout(active.deadline)
        active.controller.abort()
        active=null
      }
      if(!route&&!panel.hidden){
        current=undefined
        show(null,'off')
        panel.hidden=true
        section.setAttribute('aria-labelledby','studio-heading')
        section.hidden=journal.hidden
      }
      return
    }
    // On wake the page can be shown before overdue timers have run. Recheck
    // the evidence without duplicating an existing request or its next tick.
    if(current)heartbeat()
    if(active||next!==undefined)return
    const hidden=section.hidden
    panel.hidden=false
    section.hidden=false
    section.setAttribute('aria-labelledby','flow-heading')
    if(!current)show(null,'loading')
    // A native fragment cannot find a section hidden for lack of a journal.
    if(hidden&&event?.type==='hashchange')section.scrollIntoView?.()
    else enter()
    poll()
  }
  win.addEventListener('hashchange',sync)
  doc.addEventListener('visibilitychange',sync)
  win.addEventListener('pagehide',()=>{suspended=true;sync()})
  win.addEventListener('pageshow',()=>{suspended=false;sync()})
  sync()
}

function systemName(id){
  if(id===null)return 'Fallo común'
  return systems.get(id)??brief(id,48).replace(/-/g,' ').replace(/^./,c=>c.toUpperCase())
}

function item(template,row,name,state){
  const li=template.content.firstElementChild.cloneNode(true)
  li.dataset.state=row.state
  li.querySelector('h3').textContent=name
  li.querySelector('.tag').textContent=state
  li.querySelector('.owner').textContent=brief(row.owner,48)
  return li
}

function blockItem(template,row,names){
  const checked=row.state==='ok'&&!row.checks?'unknown':row.state
  const li=item(template,row,names.get(row.id),blockStates.get(checked))
  li.dataset.state=checked
  li.querySelector('.summary').textContent=brief(row.summary,200)
  li.querySelector('.checks').textContent=quantity(row.checks,'comprobación','comprobaciones')
  return li
}

function incidentItem(template,row,names){
  const li=item(template,row,brief(row.title,96),incidentStates.get(row.state))
  li.querySelector('.system').textContent=systemName(row.ats)
  li.querySelector('.phase').textContent=names.get(row.block)??brief(row.block,64)
  li.querySelector('.observations').textContent=quantity(row.observations,'observación','observaciones')
  const step=brief(row.next??'',200)
  li.querySelector('.action').hidden=!step
  li.querySelector('.action span').textContent=step
  return li
}

function runRow(doc,row,labels){
  const tr=doc.createElement('tr'),th=doc.createElement('th'),time=doc.createElement('time')
  time.dateTime=row.day
  time.textContent=day(new Date(row.day+'T00:00:00Z'))
  th.scope='row'
  th.append(time)
  tr.append(th)
  // An exit code and the independent confirmation of the run can coexist.
  const values=[duration(row.seconds),total(row.listed),row.exit===null?'Sin dato':String(row.exit),
    row.confirmed?'Confirmada':'Sin confirmar']
  values.forEach((value,i)=>{
    const td=doc.createElement('td'),label=doc.createElement('span')
    label.setAttribute('aria-hidden','true')
    label.textContent=labels[i]
    td.append(label,value)
    tr.append(td)
  })
  return tr
}

// Native fragment navigation can run while the first report is still hidden.
// Only retry the original destination, and yield to any later navigation.
function sectionEntry(doc,refresh){
  const win=doc.defaultView,hash=win.location?.hash
  const id=['inbox','turn','coverage','availability','migration','studio'].find(name=>hash==='#'+name)
  const target=id&&doc.getElementById(id)
  if(!target)return
  const root=doc.scrollingElement??doc.documentElement
  const moved=()=>win.scrollY||win.scrollX||root?.scrollTop||root?.scrollLeft
  if(moved())return
  const intent=new win.AbortController(),{signal}=intent
  const cancel=()=>intent.abort()
  win.addEventListener('hashchange',cancel,{signal})
  // A native #studio jump can focus AND scroll the section while the
  // journal above it is empty. At large text sizes it can even hit the
  // bottom of the short page. Yield to actual input before retrying.
  const nativeJump=()=>id==='studio'&&doc.activeElement===target
  if(id==='studio'){
    for(const event of ['pointerdown','touchstart','wheel','keydown']){
      win.addEventListener(event,cancel,{capture:true,passive:true,signal})
    }
  }
  win.addEventListener('scroll',()=>{if(!nativeJump())cancel()},{signal})
  doc.addEventListener('focusin',event=>{
    if(event.target!==refresh&&event.target!==target)cancel()
  },{signal})
  return ()=>{
    if(signal.aborted)return
    if(win.location?.hash!==hash||moved()&&!nativeJump())return cancel()
    if(target.hidden||id==='studio'&&doc.visibilityState==='hidden')return
    cancel()
    target.scrollIntoView?.()
  }
}

export function watchOperations(doc,read=fetch){
  const win=doc.defaultView,$=selector=>doc.querySelector(selector)
  const status=$('#status'),message=$('#message'),button=$('#refresh'),label=button.querySelector('.label')
  const enter=sectionEntry(doc,button)
  // The optional same-origin endpoint needs an HTTP origin. Standalone
  // documents still support the existing one-shot journal reader.
  const live=['http:','https:'].includes(win.location?.protocol)
  const showStudio=studioPanel(doc,button,live)
  const block=$('#block'),incident=$('#incident')
  const trial=$('#trial'),migration=$('#migration')
  const availability=$('#availability')
  const coverage=$('#coverage'),forecast=$('#forecast-state')
  const columns=Array.from(doc.querySelectorAll('thead th'),n=>n.textContent).slice(1)
  let latest,active,published,reviewedAt,expiry
  const trackingTime=()=>published?'Seguimiento local al':'Seguimiento al'

  // A tab may stay open past the cutoff or return from suspension. Change
  // only the time label, never fetch a new report or infer an actual loss.
  function checkDeadline(){
    win.clearTimeout(expiry)
    if(!published)return
    const remaining=published.deadline-Date.now()
    const label=remaining>0?'Previsión vigente':'Previsión vencida'
    if(forecast.textContent!==label)forecast.textContent=label
    coverage.dataset.state=remaining>0&&published.groups.size?'review':'unknown'
    // Longer delays would overflow the browser's signed millisecond timer.
    if(remaining>0)expiry=win.setTimeout(checkDeadline,Math.min(remaining,2147483647))
  }

  function showProduction(data){
    const {closing}=data
    const same=closing?.sameEdition??data.sameEdition
    $('#map').textContent=total(closing?.web??data.map)
    $('#mcp').textContent=total(closing?.mcp??data.mcp)
    const edition=$('#same-edition')
    edition.textContent=same===null?'Sin comparar':same?'Misma edición':'Ediciones distintas'
    edition.dataset.state=same===null?'unknown':same?'ok':'review'
    $('#reference').hidden=!!closing
    $('#edition-at').hidden=!!closing||!data.editionAt
    $('#no-edition').hidden=!!closing||!!data.editionAt
    stamp($('#edition-at'),closing?null:data.editionAt)
    for(const [id,date] of [['#web-at',closing?.webAt],['#mcp-at',closing?.mcpAt],['#observed-at',closing?.observedAt]]){
      const time=$(id)
      stamp(time,date)
      time.parentElement.hidden=!closing
    }
    $('#mode span').textContent=closing?'El ensayo no confirma la publicación.':'El sistema anterior sigue publicando.'
    const groups=coverage.querySelector('dl')
    stamp($('#coverage-deadline'),closing?.deadline)
    if(closing){
      const rows=[coverageGroup(doc,'Total estimado',closing.totals)]
      for(const [id,name] of riskCauses){
        if(closing.groups.has(id))rows.push(coverageGroup(doc,name,closing.groups.get(id)))
      }
      groups.replaceChildren(...rows)
    }else{
      groups.replaceChildren()
      forecast.textContent=''
      delete coverage.dataset.state
    }
    coverage.hidden=!closing
    published=closing
  }

  function showAvailability(evidence,closing){
    if(!evidence&&availability.hidden)return
    if(!evidence){
      if(availability.contains(doc.activeElement))button.focus()
      availability.querySelector('details').open=false
    }
    stamp($('#availability-at'),evidence?.editionAt)
    stamp($('#availability-reviewed'),evidence?.reviewedAt)
    stamp($('#availability-web-at'),evidence?closing.webAt:null)
    $('#availability-web').textContent=evidence?quantity(closing.web,'oferta','ofertas'):''
    for(const key of ['total','hidden','active','added','verified']){
      $('#availability-'+key).textContent=evidence?number(evidence[key]):''
    }
    $('#availability-watch').textContent=evidence?
      'Las consultables incluyen '+quantity(evidence.watching,'ficha','fichas')+' en observación.':''
    $('#studio-total-label').textContent=evidence?'Total verificado':''
    $('#studio-note').textContent=evidence?'El mapa y el MCP locales coinciden e incluyen las añadidas.':''
    showElapsed($('#availability-duration'),evidence?.writerMs)
    availability.hidden=!evidence
  }

  function show(data){
    const blocks=doc.createDocumentFragment(),pending=doc.createDocumentFragment()
    const recovered=doc.createDocumentFragment(),runs=doc.createDocumentFragment()
    let reviews=0
    for(const row of data.blocks){
      blocks.append(blockItem(block,row,data.names))
      if(row.state==='review')reviews++
    }
    // An incident can cover many observations. Only confirmation retires it.
    for(const row of data.incidents){
      const list=row.state==='confirmed'?recovered:pending
      list.append(incidentItem(incident,row,data.names))
    }
    for(const row of [...data.runs].sort((a,b)=>b.day.localeCompare(a.day))){
      runs.append(runRow(doc,row,columns))
    }
    const waiting=quantity(pending.childElementCount,'pendiente','pendientes')
    const confirmed=recovered.childElementCount
    $('#comparison').hidden=!data.groups
    $('#no-groups').hidden=!!data.groups
    $('#automatic').textContent=number(data.automatic)
    $('#groups').textContent=number(data.groups)
    $('#pending').textContent=data.incidents.length?waiting:'Sin registros'
    showProduction(data)
    showAvailability(data.availability,data.closing)
    $('#external-calls').textContent=number(data.externalCalls)
    // Pass an exact decimal to Intl so a one-micro charge never appears free.
    $('#cost').textContent=dollars(data.costMicros+'e-6')
    // The operator may have tabbed into the disclosure during a slow refresh.
    if(!data.trial&&trial.contains(doc.activeElement))button.focus()
    if(!data.migration&&migration.contains(doc.activeElement))button.focus()
    showMigration(migration,data.migration)
    showTrial(trial,$('#mode-label'),data.trial)
    showTurn($('#turn'),data.turn)
    showInbox($('#inbox'),data.inboxPlan)
    showStudio(data.studio)
    $('#review-count').textContent=reviews?number(reviews)+' en revisión':''
    $('#incident-count').textContent=data.incidents.length
      ?waiting+(confirmed?' · '+quantity(confirmed,'confirmada','confirmadas'):''):''
    $('#block-list').replaceChildren(blocks)
    $('#block-list').hidden=!data.blocks.length
    $('#no-blocks').hidden=!!data.blocks.length
    $('#incident-list').replaceChildren(pending,recovered)
    $('#incident-list').hidden=!data.incidents.length
    $('#no-incidents').hidden=!!data.incidents.length
    showReadings($('#freshness'),data.freshness,data.closing)
    $('#runs').replaceChildren(runs)
    $('table').hidden=!data.runs.length
    $('#no-runs').hidden=!!data.runs.length
    stamp($('#generated-at'),data.generatedAt)
    latest=data.generatedAt
    reviewedAt=data.availability?.reviewedAt
    $('#observation').hidden=false
    $('#snapshot').hidden=false
  }

  function busy(value){
    // Keeping the button focusable avoids losing the keyboard position.
    button.setAttribute('aria-disabled',String(value))
    label.textContent=value?'Actualizando…':'Actualizar'
  }

  function finish(request,data){
    if(active!==request)return
    win.clearTimeout(request.deadline)
    // A newer incident can advance the local clock while the accompanying
    // production observation regresses. Keep the last complete report then.
    const olderClosing=published&&data?.closing&&data.closing.observedAt<published.observedAt
    // The local inventory check is comparable only for the same MCP edition.
    const review=data?.availability
    const olderReview=review&&reviewedAt&&review.editionAt.getTime()===published.mcpAt.getTime()
      &&review.active===published.mcp&&review.reviewedAt<reviewedAt
    const accepted=data&&!olderClosing&&!olderReview&&(!latest||data.generatedAt>=latest)
    if(accepted){
      show(data)
      status.dataset.state='ready'
      message.textContent=published?'Último cambio en el seguimiento local':'Último cambio en el seguimiento'
    }else{
      // A deep link can leave the page-level stale warning off screen.
      // Withdraw Studio's evidence until a complete reading verifies it again.
      showAvailability(null)
      showStudio(null)
      status.dataset.state=latest?'stale':'error'
      message.textContent=latest?'Datos desactualizados. '+trackingTime():'No se pudo cargar el seguimiento. Pulsa Actualizar.'
    }
    checkDeadline()
    busy(false)
    active=null
    if(accepted||live&&win.location.hash==='#studio')enter?.()
  }

  async function refresh(){
    if(active)return
    checkDeadline()
    const request=active={controller:new win.AbortController()}
    busy(true)
    // The button reports progress. Only a valid response can clear a stale warning.
    if(status.dataset.state!=='stale'){
      status.dataset.state='loading'
      message.textContent=latest?'Actualizando… '+trackingTime():'Cargando el seguimiento…'
    }
    // A one-shot deadline bounds a stalled request without starting another.
    request.deadline=win.setTimeout(()=>{
      request.controller.abort()
      finish(request)
    },10000)
    try{
      const response=await read('/status',readOptions(request.controller.signal))
      if(active!==request)return
      if(!response.ok)throw Error()
      const data=await response.json()
      if(active===request)finish(request,sample(data))
    }catch{
      finish(request)
    }
  }
  button.addEventListener('click',refresh)
  win.addEventListener('pageshow',checkDeadline)
  doc.addEventListener('visibilitychange',checkDeadline)
  refresh()
  // The initial fragment may become visible only after a background tab is
  // restored. Wait for the first report to settle above it before scrolling.
  if(live)watchFlow(doc,read,()=>{if(!active)enter?.()})
}

if(typeof document!=='undefined')watchOperations(document)
