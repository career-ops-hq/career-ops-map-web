// The two readers observe the same postings. Neither their counts nor the
// channels that nominated a portal are additive.
const channels=new Map([
  ['web','Buzón web y CLI'],['community','Contribución'],['scanner','Catálogo de la comunidad'],
  ['discovery','Descubrimiento'],['control','Piloto anterior']
])
const states=new Map([
  ['reading','Leyendo portales'],['checking','Comprobando ofertas'],
  ['ready','Lista para revisión'],['held','En pausa']
])
const waveStates=new Map([
  ['waiting','En espera'],['reading','En lectura'],['done','Leída'],['held','Detenida']
])
const number=new Intl.NumberFormat('es-ES',{useGrouping:'always'})
const date=new Intl.DateTimeFormat('es-ES',{dateStyle:'medium',timeStyle:'medium',timeZone:'UTC'})
const catalogDay=new Intl.DateTimeFormat('es-ES',{dateStyle:'medium',timeZone:'UTC'})
const count=value=>Number.isSafeInteger(value)&&value>=0
const n=value=>count(value)?number.format(value):'—'
const signed=value=>(value>0?'+':value<0?'−':'')+n(Math.abs(value))
const label=value=>typeof value==='string'?value.trim():''
const list=value=>Array.isArray(value)?value:[]
const views=new WeakMap()

function instant(value){
  if(typeof value!=='string'||!/^\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:Z|[+-]\d\d:\d\d)$/.test(value))return
  const ms=Date.parse(value),day=new Date(value.slice(0,10))
  if(Number.isFinite(ms)&&day.toISOString().slice(0,10)===value.slice(0,10))return new Date(ms)
}

function readingInstant(value){
  const at=instant(value)
  // Date.parse rolls 24:00 into another day. Keep legacy report parsing separate.
  if(!at||value.includes('T24:'))return
  // Date truncates sub-millisecond digits. Compare the significant decimal
  // digits after a common UTC second so .1234 and .123400 remain equal.
  const fraction=(value.match(/\.(\d+)/)?.[1]??'').replace(/0+$/,'')
  return {at,fraction,order:at.toISOString().split('.')[0]+'.'+fraction}
}

// These counts describe two official catalog days, independently of the
// published map and the candidate. Only show them with the complete interval.
function coverageChange(review,baseAt){
  if(!baseAt||!review||typeof review!=='object'||Array.isArray(review))return
  const {absent,previouslyListed}=review
  const previous=readingInstant(review.previousAt)
  if(!previous||previous.order.slice(0,10)>=baseAt.order.slice(0,10))return
  if(!count(absent)||!absent||!count(previouslyListed))return
  return {previous,baseAt,absent,previouslyListed}
}

function duration(ms){
  if(!Number.isFinite(ms)||ms<0||ms>Number.MAX_SAFE_INTEGER)return '—'
  if(ms<1000)return n(Math.floor(ms))+' ms'
  const s=Math.floor(ms/1000)
  return s<60?s+','+Math.floor(ms%1000/100)+' s':n(Math.floor(s/60))+' min '+s%60+' s'
}

// Keep links on the operator host, including after URL normalization. Do
// not echo a rejected target as the fallback label.
function path(value){
  if(typeof value!=='string'||!/^\/(?:map|status)(?:[/?#]|$)/.test(value)||/\s/.test(value))return
  try{
    const decoded=decodeURIComponent(value)
    if(decoded.includes('//')||/[\\\p{Cc}]|%(?:2[ef]|5c|25)/iu.test(decoded)||
       /(?:^|\/)\.{1,2}(?:\/|$)/.test(decoded.split(/[?#]/,1)[0]))return
    return value
  }catch{return}
}

function verifiedBoards(boards,baseAt){
  const groups=new Map()
  for(const row of boards){
    const name=label(row?.name),ats=label(row?.ats)
    if(!name||!ats)continue
    const href=path(row.href),readAt=baseAt&&readingInstant(row.readAt)
    // The operator projection has no portal ID. Preserve case and keep
    // homonyms at separate providers apart. Never combine conflicting links.
    const key=JSON.stringify([name,ats])
    let item=groups.get(key)
    if(!item){
      item={key,name,ats,href,jobs:row.jobs,elapsedMs:row.elapsedMs,origins:new Set(),baseAt,readAt}
      groups.set(key,item)
    }
    // Keep verified counts visible when only the optional timestamps disagree.
    if(item.readAt?.order!==readAt?.order)item.readAt=undefined
    // Conflicting observations for one portal cannot prove visibility.
    if(!count(row.jobs)||!row.jobs||row.map!==row.jobs||row.mcp!==row.jobs||
       row.jobs!==item.jobs||href!==item.href)item.conflict=true
    for(const id of list(row.channels))if(channels.has(id))item.origins.add(id)
  }
  return [...groups.values()].filter(item=>!item.conflict)
}

function text(node,value){
  if(node.textContent!==value)node.textContent=value
}

function attribute(node,key,value){
  if(node.getAttribute(key)===value)return
  if(value===null)node.removeAttribute(key)
  else node.setAttribute(key,value)
}

// Keep existing rows (especially a focused link) mounted across polls.
function rows(parent,create){
  const items=new Map()
  return records=>{
    const keys=new Set(records.map(r=>r.key))
    for(const [key,item] of items)if(!keys.has(key)){
      item.node.remove()
      items.delete(key)
    }
    const active=parent.ownerDocument.activeElement
    let next=parent.firstChild
    for(const record of records){
      let item=items.get(record.key)
      if(!item){
        item=create()
        items.set(record.key,item)
      }
      item.update(record)
      // Move siblings around the focused row. Moving the row itself can
      // fire another focus announcement even if focus is restored at once.
      if(next!==item.node&&!item.node.contains(active))parent.insertBefore(item.node,next)
      next=item.node.nextSibling
    }
  }
}

function mount(root){
  const doc=root.ownerDocument
  function el(tag,css,...children){
    const node=doc.createElement(tag)
    if(css)node.className='release-'+css
    node.append(...children)
    return node
  }
  function link(slot,title,url){
    const href=path(url)
    let target=slot.firstChild
    if(!target||target.localName!==(href?'a':'span')){
      target=el(href?'a':'span','target',el('bdi'))
      if(href){
        target.target='_blank'
        target.rel='noopener noreferrer'
        const arrow=el('span','arrow','↗')
        arrow.setAttribute('aria-hidden','true')
        target.append(arrow)
      }
      slot.replaceChildren(target)
    }
    text(target.firstChild,title)
    if(href){
      attribute(target,'href',href)
      attribute(target,'aria-label',title+' (abre otra pestaña)')
    }
  }
  const fields={}
  function metric(key,title){
    const value=fields[key]=el('dd')
    return el('div',key,el('dt','',title),value)
  }
  function timestamp(node,{at,fraction}){
    text(node,date.format(at)+(fraction?','+fraction:'')+' UTC')
    attribute(node,'datetime',at.toISOString())
  }
  const title=el('h2','','Edición candidata'),status=el('span','state')
  title.tabIndex=-1
  status.setAttribute('role','status')
  const time=el('time'),web=el('div','service'),mcp=el('div','service')
  const heading=el('div','heading',
    el('div','intro',el('div','title',title,status),time),
    el('div','services',web,mcp))

  // Keep the live region mounted so a new review can be announced without
  // moving focus or replacing the trial's own status.
  const announcements=el('div')
  announcements.setAttribute('aria-live','polite')
  announcements.setAttribute('aria-atomic','true')
  const start=el('time'),end=el('time'),detail=el('p')
  const period=el('span','period','Del ',start,' al ',end,' (UTC) ')
  const coverage=el('section','coverage',el('h3','','Revisa la cobertura antes de publicar'),' ',detail)
  coverage.setAttribute('aria-label','Cobertura del catálogo oficial')
  function showCoverage(change){
    if(change){
      for(const [node,{at}] of [[start,change.previous],[end,change.baseAt]]){
        text(node,catalogDay.format(at))
        attribute(node,'datetime',at.toISOString())
      }
      if(!period.parentNode)coverage.insertBefore(period,detail)
      const {absent,previouslyListed}=change
      const portals=absent===1?'falta 1 portal que antes tenía ':'faltan '+n(absent)+' portales que antes tenían '
      // The count is already validated. Normalize negative zero for Intl.
      const jobs=previouslyListed===1?'1 oferta activa':n(Math.abs(previouslyListed))+' ofertas activas'
      text(detail,'En el catálogo oficial '+portals+jobs+'. Su ausencia no confirma cierres.')
    }else{
      period.remove()
      text(detail,'No se ha podido confirmar qué cambió en el catálogo oficial.')
    }
    if(!coverage.parentNode)announcements.append(coverage)
  }

  const total=el('strong'),change=el('span','change')
  const ledger=el('section','box',el('h3','','Ofertas en la candidata'),
    el('p','total',total,change),
    el('dl','ledger',metric('before','Edición anterior'),metric('added','Altas del archivo'),
      metric('removed','Bajas del archivo'),metric('base','Base del archivo'),metric('batch','Altas del lote')))

  const verified=el('strong','verified'),of=el('span'),meter=el('progress')
  meter.setAttribute('aria-label','Ofertas nuevas verificadas en Map y MCP')
  const message=el('p','note')
  const checks=el('section','box',el('h3','','Ofertas nuevas verificadas en Map y MCP'),
    el('p','total',verified,of),meter,
    el('dl','counts',metric('selected','Portales seleccionados'),metric('read','Lecturas completas'),
      metric('waiting','En revisión')),message)

  const companyTitle=el('h3','','Empresas visibles en ambas pruebas')
  companyTitle.tabIndex=-1
  const empty=el('p','empty'),body=el('tbody')
  const columns=['Empresa y origen','Ofertas','Tiempo']
  const headings=columns.map(name=>{
    const th=el('th','',name)
    th.scope='col'
    return th
  })
  const caption=el('caption','','Cada portal aparece una vez, con todas sus ofertas verificadas.')
  const reference=el('time')
  const legend=el('span','reference',' ',el('strong','','Conservada'),' si no se releyó. ',
    el('strong','','Nueva lectura'),' tras el corte del catálogo (',reference,').')
  const table=el('table','',caption,el('thead','',el('tr','',...headings)),body)
  // Keep the table relationships in browsers that drop them when narrow
  // layouts put the two figures on a separate line below the row header.
  table.setAttribute('role','table')
  body.setAttribute('role','rowgroup')
  function cell(index,value){
    const hint=el('span','mobile',columns[index])
    hint.setAttribute('aria-hidden','true')
    const td=el('td','',hint,value)
    td.setAttribute('role','cell')
    return td
  }
  const companies=el('section','box',companyTitle,empty,table)
  function updateCoverage(data,baseAt,active){
    const open=Object.hasOwn(data,'coverageReview')
    if(!open&&!coverage.parentNode)return
    // A warning above the table can push keyboard focus out of the viewport.
    // Measure only its own shift and respect a user who has scrolled away.
    const viewport=doc.defaultView
    const before=companies.contains(active)&&active.getBoundingClientRect()
    if(open)showCoverage(coverageChange(data.coverageReview,baseAt))
    else coverage.remove()
    if(before&&before.bottom>0&&before.top<viewport.innerHeight){
      const after=active.getBoundingClientRect()
      // Round both positions to avoid accumulating fractional scroll errors.
      const top=Math.round(after.top)-Math.round(before.top)
      if(top&&(viewport.scrollY||after.bottom>viewport.innerHeight))
        viewport.scrollBy({top,behavior:'instant'})
    }
  }
  const updateBoards=rows(body,()=>{
    const name=el('div','name'),source=el('small'),header=el('th','',name,source)
    const kind=el('strong'),when=el('time'),reading=el('small','reading',kind,' ',when)
    header.scope='row'
    header.setAttribute('role','rowheader')
    const jobs=el('span'),elapsed=el('span')
    const node=el('tr','',header,cell(1,jobs),cell(2,elapsed))
    node.setAttribute('role','row')
    return {node,update(item){
      link(name,item.name,item.href)
      const origins=[...channels].filter(([id])=>item.origins.has(id)).map(([,name])=>name)
      text(source,[item.ats,...origins].join(' · '))
      if(item.readAt){
        text(kind,item.readAt.order>item.baseAt.order?'Nueva lectura':'Conservada')
        timestamp(when,item.readAt)
        if(!reading.parentNode)header.append(reading)
      }else reading.remove()
      text(jobs,n(item.jobs))
      text(elapsed,duration(item.elapsedMs))
    }}
  })

  const waves=el('ol','waves'),noWaves=el('p','empty')
  const activity=el('section','box',el('h3','','Lectura por tandas'),
    el('dl','counts',metric('requests','Peticiones'),metric('providers','Proveedores'),
      metric('peak','Pico simultáneo')),waves,noWaves)
  const updateWaves=rows(waves,()=>{
    const providers=el('strong'),state=el('span','state'),facts=el('small')
    return {node:el('li','',el('div','',providers,facts),state),update({wave,key}){
      const names=[...new Set(list(wave?.providers).map(label).filter(Boolean))]
      text(providers,names.join(' · ')||'Tanda '+n(key+1))
      const phase=waveStates.has(wave?.state)?wave.state:'unknown'
      text(state,waveStates.get(phase)??'Sin confirmar')
      attribute(state,'data-state',phase)
      text(facts,phase==='waiting'?'Pendiente de lectura':
        n(wave?.jobs)+(wave?.jobs===1?' oferta':' ofertas')+' · '+duration(wave?.elapsedMs))
    }}
  })

  const view=el('section','',heading,announcements,el('div','grid',ledger,checks,companies,activity))
  view.className='release'
  view.lang='es'
  view.setAttribute('aria-label','Edición de prueba')
  root.replaceChildren(view)
  return {view,update(data){
    const active=doc.activeElement
    const fallback=companies.contains(active)?companyTitle:view.contains(active)?title:null
    const {before,added,removed,base,listed,checked,selected,read,waiting}=data
    const built=instant(data.builtAt)
    const valid=[before,added,removed,base,listed,checked].every(count)&&
      base-before===added-removed&&listed>=base&&checked<=listed-base
    const batch=valid?listed-base:null
    const baseAt=readingInstant(data.baseAt)
    const boards=verifiedBoards(list(data.boards),baseAt)
    // During checks some confirmed jobs can belong to a portal that is
    // not yet fully verified. Never promote that partial row to the table.
    const visible=boards.reduce((sum,b)=>sum+b.jobs,0)
    const consistent=valid&&built&&states.has(data.state)&&[selected,read,waiting].every(count)&&
      read<=selected&&boards.length<=read&&visible<=checked
    const complete=checked===batch&&visible===checked
    const state=!consistent?'unknown':data.state==='ready'&&!complete?'partial':data.state
    text(status,state==='partial'?'Verificación incompleta':states.get(state)??'Datos incompletos')
    attribute(status,'data-state',state)
    text(time,built?'Corte del '+date.format(built)+' UTC':'Fecha del corte sin confirmar')
    attribute(time,'datetime',built?built.toISOString():null)
    link(web,'Map de prueba',data.webUrl)
    link(mcp,'Estado del MCP de prueba',data.statusUrl)
    text(total,valid?n(listed):'—')
    text(change,valid?signed(listed-before)+' frente a la edición anterior':'Diferencia sin confirmar')
    for(const key of ['before','base','selected','read','waiting','requests','providers','peak'])
      text(fields[key],n(data[key]))
    text(fields.added,count(added)?signed(added):'—')
    text(fields.removed,count(removed)?signed(-removed):'—')
    text(fields.batch,valid?signed(batch):'—')
    text(verified,consistent?n(checked):'—')
    text(of,!valid?'Sin total confirmado':!batch?'Sin altas en el lote':
      'de '+n(batch)+(batch===1?' oferta del lote':' ofertas del lote'))
    attribute(meter,'hidden',consistent&&batch?null:'')
    attribute(meter,'max',String(batch||1))
    attribute(meter,'value',String(consistent?checked:0))
    text(message,!consistent?'Revisa la fecha y los recuentos antes de confirmar la edición.':
      selected||waiting?'Un portal leído puede seguir en revisión.':'No hay portales seleccionados.')
    if(consistent&&boards.some(item=>item.readAt)){
      timestamp(reference,baseAt)
      if(!legend.parentNode)caption.append(legend)
    }else legend.remove()
    updateBoards(consistent?boards:[])
    attribute(table,'hidden',body.children.length?null:'')
    attribute(empty,'hidden',body.children.length?'':null)
    text(empty,body.children.length?'':!consistent?'No se puede confirmar qué empresas están visibles.':
      waiting?'Hay portales en revisión. Aún no hay empresas verificadas en ambos servicios.':
      !selected?'El lote está vacío.':'Ninguna empresa tiene aún todas sus ofertas verificadas en ambos servicios.')
    const turns=list(data.waves)
    updateWaves(turns.map((wave,key)=>({wave,key})))
    attribute(noWaves,'hidden',turns.length?'':null)
    text(noWaves,turns.length?'':'Sin tandas de lectura.')
    updateCoverage(data,baseAt,active)
    if(fallback&&active!==doc.activeElement)(view.contains(active)?active:fallback).focus({preventScroll:true})
  }}
}

export function renderRelease(root,data){
  let current=views.get(root)
  if(!current||current.view.parentNode!==root){
    current=mount(root)
    views.set(root,current)
  }
  current.update(data??{})
}
