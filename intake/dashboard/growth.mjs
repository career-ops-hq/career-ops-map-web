const format=new Intl.NumberFormat('es-ES',{useGrouping:'always'}).format
const number=value=>format(value===0?0:value)
const signed=value=>value===0?'0':(value>0?'+':'−')+number(Math.abs(value))
const zone='Europe/Madrid'
const day=new Intl.DateTimeFormat('es-ES',{timeZone:zone,dateStyle:'medium'})
const clock=new Intl.DateTimeFormat('es-ES',{
  timeZone:zone,hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'
})
const record=value=>value!==null&&typeof value==='object'&&!Array.isArray(value)
const count=value=>Number.isSafeInteger(value)&&value>=0
// Match Map's brand spellings without loading its public submission script.
const providerNames=new Map(Object.entries({
  adp:'ADP',adpmyjobs:'ADP MyJobs',applicantpro:'ApplicantPro',bamboohr:'BambooHR',breezy:'Breezy HR',
  clearcompany:'ClearCompany',icims:'iCIMS',jazzhr:'JazzHR',join:'JOIN',
  oraclecloud:'Oracle Cloud',pageup:'PageUp',smartrecruiters:'SmartRecruiters',
  successfactors:'SAP SuccessFactors'
}))
const metrics=['large','sources','listed','p50','p90']

// Builds can omit milliseconds. Reject local timestamps and calendar dates
// that the Date constructor would silently move into a different month.
function instant(value){
  if(typeof value!=='string')return
  const match=/^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(?:\.(\d{1,3}))?(?:Z|\+00:00)$/.exec(value)
  if(!match)return
  const iso=match[1]+'.'+(match[2]||'').padEnd(3,'0')+'Z'
  const date=new Date(iso)
  if(date.getUTCFullYear()>0&&date.toISOString()===iso)return date
}

function edition(value,observed){
  if(!record(value)||!count(value.listed)||!count(value.uniqueUrls)||value.uniqueUrls>value.listed)return
  const built=instant(value.built)
  if(built&&built<=observed)return {built,listed:value.listed,uniqueUrls:value.uniqueUrls}
}

function sample(data){
  if(!record(data)||typeof data.sameEdition!=='boolean'||!count(data.target)||!data.target)return
  const observed=instant(data.observed)
  if(!observed)return
  const mcp=edition(data.mcp,observed),map=edition(data.map,observed)
  if(!mcp||!map||!record(data.previous)||!count(data.previous.listed))return
  if(data.sameEdition&&(map.listed!==mcp.listed||map.uniqueUrls!==mcp.uniqueUrls))return
  const previous=instant(data.previous.built)
  if(!previous||previous>=mcp.built)return
  const {gains,losses,top200,leads,providers}=data
  if(![gains,losses,top200].every(count)||top200>mcp.listed)return
  const net=mcp.listed-data.previous.listed
  if(gains-losses!==net||gains>mcp.listed||losses>data.previous.listed)return
  if(Object.hasOwn(data,'leads')){
    if(!record(leads)||![leads.considered,leads.matched,leads.newAccounts,leads.pendingProof].every(count))return
    // Pending evidence belongs to a separate pool, not a step after matching.
    if(leads.matched>leads.considered)return
  }
  if(!Array.isArray(providers)||providers.length>40)return
  const seen=new Set()
  for(const row of providers){
    if(!record(row)||typeof row.ats!=='string'||!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(row.ats)||seen.has(row.ats))return
    seen.add(row.ats)
    if(![row.sources,row.large,row.listed].every(count)||row.listed>mcp.listed||row.large>row.sources)return
    if(!Number.isFinite(row.p50)||!Number.isFinite(row.p90)||row.p50<0||row.p50>row.p90||row.p90>row.listed)return
  }
  // The target concerns one edition. A shared URL cannot establish whether
  // two listings represent the same vacancy.
  const gap=Math.max(0,data.target-mcp.listed)
  return {observed,mcp,map,previous,prior:data.previous.listed,net,gains,losses,top200,
    gap,target:data.target,sameEdition:data.sameEdition,leads,providers}
}

function text(node,value){
  if(node.textContent!==value)node.textContent=value
}

function stamp(node,date){
  node.dateTime=date.toISOString()
  text(node,day.format(date)+' · '+clock.format(date))
}

function providerRows(doc,providers,labels){
  const rows=doc.createDocumentFragment()
  const ordered=[...providers].sort((a,b)=>b.large-a.large||b.listed-a.listed||a.ats.localeCompare(b.ats,'es'))
  for(const row of ordered){
    const tr=doc.createElement('tr'),name=doc.createElement('th')
    name.scope='row'
    name.textContent=providerNames.get(row.ats)??row.ats.split('-').map(word=>word[0].toUpperCase()+word.slice(1)).join(' ')
    tr.append(name)
    metrics.forEach((key,i)=>{
      const td=doc.createElement('td'),label=doc.createElement('span')
      // Narrow layouts keep a visible label next to every value. The
      // native column headers already name the cells for screen readers.
      label.setAttribute('aria-hidden','true')
      label.textContent=labels[i]
      td.append(label,number(row[key]))
      tr.append(td)
    })
    rows.append(tr)
  }
  return rows
}

export function watchGrowth(doc,read=fetch){
  const win=doc.defaultView,$=selector=>doc.querySelector(selector)
  const button=$('#refresh'),label=button.querySelector('span'),snapshot=$('#snapshot')
  const status=$('#status'),message=$('#message'),observed=$('#observed')
  const labels=Array.from(doc.querySelectorAll('thead th'),node=>node.textContent).slice(1)
  let latest,active

  function show(data){
    const rows=providerRows(doc,data.providers,labels)
    text($('#gap-title'),data.sameEdition?'Faltan en ambos buscadores':'Ofertas que faltan en el MCP')
    text($('#gap'),number(data.gap))
    text($('#target'),number(data.target))
    const requirement=data.sameEdition
      ?'Falta comprobar que cada oferta sea única.'
      :'Se necesita una edición común con ofertas únicas.'
    text($('#qualification'),data.gap?requirement:'Meta sin verificar. '+requirement)
    text($('#edition'),data.sameEdition?'Misma edición':'Ediciones distintas')
    $('#edition').toggleAttribute('data-aligned',data.sameEdition)
    for(const id of ['mcp','map']){
      const catalog=data[id]
      stamp($('#'+id+'-built'),catalog.built)
      text($('#'+id+'-listed'),number(catalog.listed))
      text($('#'+id+'-unique'),number(catalog.uniqueUrls))
    }
    stamp($('#previous-built'),data.previous)
    text($('#previous-listed'),number(data.prior))
    text($('#net'),signed(data.net))
    text($('#gains'),signed(data.gains))
    text($('#losses'),signed(-data.losses))
    const {leads}=data
    text($('#considered'),leads?number(leads.considered):'')
    text($('#matched'),leads?number(leads.matched):'')
    text($('#new-accounts'),leads?number(leads.newAccounts):'')
    text($('#pending-proof'),leads?number(leads.pendingProof):'')
    $('#leads').hidden=!leads
    text($('#top200'),number(data.top200))
    $('#providers').replaceChildren(rows)
    $('#breakdown').hidden=!data.providers.length
    $('#empty').hidden=!!data.providers.length
    stamp(observed,data.observed)
    latest=data.observed
    $('#observation').hidden=false
    snapshot.hidden=false
  }

  function busy(value){
    // Keep focus on the refresh button while its action is unavailable.
    button.setAttribute('aria-disabled',String(value))
    text(label,value?'Actualizando…':'Actualizar')
  }

  function finish(request,data){
    if(active!==request)return
    win.clearTimeout(request.deadline)
    if(data&&(!latest||data.observed>=latest)){
      show(data)
      status.dataset.state='ready'
      text(message,'Última muestra')
    }else{
      status.dataset.state=latest?'stale':'error'
      text(message,latest?'Datos desactualizados. Última muestra':'No se pudo cargar el catálogo. Vuelve a intentarlo.')
    }
    busy(false)
    active=null
  }

  async function refresh(){
    if(active)return
    const request=active={controller:new win.AbortController()}
    busy(true)
    status.dataset.state='loading'
    text(message,latest?'Actualizando… Última muestra':'Consultando la primera muestra…')
    // End a hung read without scheduling any retries or polling.
    request.deadline=win.setTimeout(()=>{
      request.controller.abort()
      finish(request)
    },10000)
    try{
      const response=await read('/status',{
        method:'GET',mode:'same-origin',cache:'no-store',credentials:'omit',
        redirect:'error',referrerPolicy:'no-referrer',signal:request.controller.signal
      })
      if(active!==request)return
      if(!response.ok)throw Error()
      const data=await response.json()
      if(active===request)finish(request,sample(data))
    }catch{
      finish(request)
    }
  }
  button.addEventListener('click',refresh)
  refresh()
}

if(typeof document!=='undefined')watchGrowth(document)
