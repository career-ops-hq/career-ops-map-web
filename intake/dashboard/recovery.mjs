const format=new Intl.NumberFormat('es-ES',{useGrouping:'always'}).format
const digits=value=>format(BigInt(value))
const day=new Intl.DateTimeFormat('es-ES',{dateStyle:'medium',timeZone:'UTC'})
const clock=new Intl.DateTimeFormat('es-ES',{
  hour:'2-digit',minute:'2-digit',second:'2-digit',fractionalSecondDigits:3,timeZone:'UTC'
})
const parts=['back','newInBothCuts','retained']
const record=value=>value!==null&&typeof value==='object'&&!Array.isArray(value)
const count=value=>Number.isSafeInteger(value)&&value>=0

// Require a real UTC calendar date. Date parsing alone can silently move an
// impossible day into the next month or accept a local time with no zone.
function utc(value,dateOnly=false){
  if(typeof value!=='string')return
  const iso=dateOnly?value+'T00:00:00.000Z':value.replace(/\+00:00$/,'Z')
  if(iso.length!==24)return
  const at=new Date(iso)
  if(at.getUTCFullYear()>0&&at.toISOString()===iso)return at
}

function readQueue(value){
  if(!record(value))return
  const {screened,known,paused,review,eligible,proposed,deferred,providers}=value
  const date=utc(value.day,true)
  if(!date||![screened,known,paused,review,eligible,proposed,deferred,providers].every(count))return
  // Keep the partitions local to the queue. The inbox counts links and
  // providers describe only the draft.
  if(screened!==known+paused+review+eligible||eligible!==proposed+deferred)return
  if(proposed>200||providers>proposed||(proposed>0&&providers===0))return
  return {date,counts:value}
}

function readComparison({comparison,reading,official},observed,cut){
  if(!record(comparison))return
  const {map,mcp,tested}=comparison
  const checked=utc(comparison.checked)
  if(!checked||checked.toISOString()!==comparison.checked||checked>observed||!count(tested))return
  // A recovered reference can also be in the trial. Bound each group
  // independently against its own population and the active edition.
  function edition(matches,date,active){
    if(!record(matches)||!date||date>checked||!count(active))return
    const {pilot,back}=matches
    if(!count(pilot)||pilot>tested||pilot>active)return
    if(!count(back)||back>reading.back||back>active)return
    return {date,active,pilot,back}
  }
  const web=edition(map,utc(map?.day,true),map?.active)
  const service=edition(mcp,cut,official.active)
  if(web&&service)return {checked,tested,recovered:reading.back,map:web,mcp:service}
}

function readDeliveries(value,observed){
  if(!record(value)||!record(value.latest))return
  const {days,inbox,public:discovery,pendingDays,pending,latest}=value
  if(![days,inbox,discovery,pendingDays,pending,latest.inbox,latest.public].every(count))return
  const date=utc(latest.day,true)
  if(!date||date>observed)return
  // Both states share one slot per UTC date, including the latest day.
  const availableDays=1+(date-Date.parse('0001-01-01T00:00:00Z'))/86400000
  if(days+pendingDays>availableDays)return
  const confirmed=latest.state==='acknowledged'
  if(!confirmed&&latest.state!=='reserved')return
  const total=inbox+discovery,size=latest.inbox+latest.public
  if(!count(total)||size<1||size>200)return
  if(confirmed&&(latest.inbox>inbox||latest.public>discovery))return
  // Remove the latest batch only for validation. Each remaining day
  // must still account for 1–200 portals within its own group.
  function fits(batches,portals,includesLatest){
    const remainingDays=batches-(includesLatest?1:0)
    const remainingPortals=portals-(includesLatest?size:0)
    return remainingDays>=0&&remainingPortals>=remainingDays&&remainingPortals<=200*remainingDays
  }
  if(!fits(days,total,confirmed)||!fits(pendingDays,pending,!confirmed))return
  const totals={days,total,inbox,public:discovery}
  if(pendingDays)Object.assign(totals,{pendingDays,pending})
  return {date,size,confirmed,totals}
}

function sample(data,fields){
  if(!record(data)||typeof data.released!=='boolean')return
  const {reading,intake,batch,official}=data
  if(![reading,intake,batch,official].every(record))return
  const observed=utc(data.observed),cut=utc(official.day,true)
  if(!observed||!cut)return
  // Only the named counters can reach the view. Validate the entire sample
  // before replacing any part of the last successful observation.
  const values=fields.map(({group,key})=>data[group][key])
  if(!values.every(count))return
  // Admission describes the inbox subset. An unusable optional count
  // should not hide the rest of a valid delivery or add another source.
  const {inbox,admittedInbox}=batch
  const admission=inbox>0&&count(admittedInbox)&&admittedInbox<=inbox
    ?{admitted:admittedInbox,inbox}:null
  let queue
  if(Object.hasOwn(data,'queue')){
    queue=readQueue(data.queue)
    if(!queue)return
  }
  let comparison
  if(Object.hasOwn(data,'comparison')){
    comparison=readComparison(data,observed,cut)
    if(!comparison)return
  }
  let deliveries
  if(Object.hasOwn(data,'deliveries')){
    deliveries=readDeliveries(data.deliveries,observed)
    if(!deliveries)return
  }
  const references=parts.map(key=>reading[key])
  // The sum of three individually safe integers can exceed Number's precision.
  const total=references.reduce((sum,n)=>sum+BigInt(n),0n)
  return {observed,cut,values,references,total,queue,comparison,admission,deliveries,released:data.released}
}

function text(node,value){
  if(node.textContent!==value)node.textContent=value
}

function showTime(node,at,withClock=false){
  if(!at){
    node.removeAttribute('datetime')
    text(node,'')
    return
  }
  const iso=at.toISOString(),value=withClock?iso:iso.slice(0,10)
  if(node.dateTime!==value)node.dateTime=value
  text(node,day.format(at)+(withClock?' · '+clock.format(at)+' UTC':''))
}

export function watchRecovery(doc,read=fetch){
  const win=doc.defaultView,$=selector=>doc.querySelector(selector)
  const status=$('#status'),message=$('#message'),observed=$('#observed'),cut=$('#day')
  const button=$('#refresh'),label=button.querySelector('span'),snapshot=$('#snapshot')
  const released=$('#released'),distribution=$('.distribution'),references=$('#references')
  const panel=$('#queue'),proposalDay=$('#queue-day'),queueFields=snapshot.querySelectorAll('[data-queue]')
  const comparison=$('#comparison'),summary=$('#official-summary'),checked=$('#checked')
  const admissionNote=$('#inbox-admission'),admitted=$('#admitted-inbox')
  const deliveries=$('#deliveries'),pending=$('#pending-deliveries'),deliveryDay=$('#delivery-day')
  const deliverySize=$('#delivery-size'),deliveryState=$('#delivery-state')
  const deliveryFields=snapshot.querySelectorAll('[data-delivery]')
  const catalogs=['map','mcp'].map(id=>({
    id,date:$('#'+id+'-day'),active:$('#'+id+'-active'),pilot:$('#'+id+'-pilot'),back:$('#'+id+'-back')
  }))
  const fields=Array.from(snapshot.querySelectorAll('[data-count]'),node=>{
    const [group,key]=node.dataset.count.split('.')
    return {node,group,key}
  })
  let latest,active,timer,visible=false

  function showQueue(queue){
    if(!panel)return
    panel.hidden=!queue
    for(const node of queueFields)text(node,queue?digits(queue.counts[node.dataset.queue]):'')
    showTime(proposalDay,queue?.date)
  }

  function showComparison(value){
    if(!comparison||(!value&&comparison.hidden))return
    showTime(checked,value?.checked,true)
    for(const {id,date,active,pilot,back} of catalogs){
      const edition=value?.[id]
      showTime(date,edition?.date)
      text(active,edition?digits(edition.active):'')
      text(pilot,edition?digits(edition.pilot)+' de '+digits(value.tested):'')
      text(back,edition?digits(edition.back)+' de '+digits(value.recovered):'')
    }
    const visible=Boolean(value)
    if(summary.hidden!==visible){
      summary.hidden=visible
      comparison.hidden=!visible
    }
  }

  function showDeliveries(value){
    if(!deliveries||(!value&&deliveries.hidden))return
    showTime(deliveryDay,value?.date)
    text(deliverySize,value?digits(value.size)+(value.size===1?' portal':' portales'):'')
    const state=value?.confirmed?'Recepción confirmada':'Reservada sin acuse'
    text(deliveryState,value?state:'')
    deliveryState.toggleAttribute('data-confirmed',Boolean(value?.confirmed))
    for(const node of deliveryFields){
      const n=value?.totals[node.dataset.delivery]
      text(node,n===undefined?'':digits(n))
    }
    pending.toggleAttribute('hidden',!value?.totals.pendingDays)
    deliveries.toggleAttribute('hidden',!value)
  }

  function show(data){
    latest=data.observed
    fields.forEach(({node},i)=>text(node,digits(data.values[i])))
    const total=format(data.total)
    text(references,total)
    references.classList.toggle('wide',total.length>12)
    // The strip compares observed references only. It has no recovery target.
    data.references.forEach((value,i)=>distribution.children[i].style.flexGrow=String(value))
    distribution.hidden=data.total===0n
    showTime(cut,data.cut)
    showComparison(data.comparison)
    released.dataset.live=String(data.released)
    text(released,data.released?'En producción':'Fuera de producción')
    if(admissionNote){
      const {admission}=data
      text(admitted,admission?digits(admission.admitted)+' de '+digits(admission.inbox):'')
      const hidden=!admission
      if(admissionNote.hidden!==hidden)admissionNote.hidden=hidden
    }
    showDeliveries(data.deliveries)
    showQueue(data.queue)
    showTime(observed,latest,true)
    observed.hidden=false
    snapshot.hidden=false
    status.dataset.state='ready'
    text(message,'Última muestra')
  }

  function busy(value){
    // Keep keyboard focus on the same button during a refresh.
    button.setAttribute('aria-disabled',String(value))
    text(label,value?'Actualizando…':'Actualizar')
  }

  function finish(request,data){
    if(active!==request)return
    win.clearTimeout(timer)
    if(data&&(!latest||data.observed>=latest))show(data)
    else{
      status.dataset.state=latest?'stale':'error'
      text(message,latest?'Datos desactualizados. Última muestra':'No se pudo obtener una muestra. Vuelve a intentarlo.')
    }
    active=null
    busy(false)
    timer=win.setTimeout(refresh,30000)
  }

  async function refresh(){
    if(!visible||doc.hidden||active)return
    win.clearTimeout(timer)
    const request=active=new win.AbortController()
    busy(true)
    // One timer owns either the request deadline or the next poll. No
    // automatic retries are queued while the current request is running.
    timer=win.setTimeout(()=>{
      request.abort()
      finish(request)
    },10000)
    try{
      const response=await read('/api/recovery',{
        method:'GET',mode:'same-origin',credentials:'omit',cache:'no-store',
        redirect:'error',referrerPolicy:'no-referrer',signal:request.signal
      })
      if(active!==request)return
      if(!response.ok)throw Error()
      const data=await response.json()
      if(active===request)finish(request,sample(data,fields))
    }catch{
      finish(request)
    }
  }

  function pause(){
    visible=false
    win.clearTimeout(timer)
    active?.abort()
    active=null
    busy(false)
  }
  function resume(){
    if(visible||doc.hidden)return
    visible=true
    refresh()
  }
  button.addEventListener('click',refresh)
  doc.addEventListener('visibilitychange',()=>doc.hidden?pause():resume())
  win.addEventListener('pagehide',pause)
  win.addEventListener('pageshow',resume)
  resume()
}

if(typeof document!=='undefined')watchRecovery(document)
