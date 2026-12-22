const format=new Intl.NumberFormat('es-ES',{useGrouping:'always'}).format
const date=new Intl.DateTimeFormat('es-ES',{dateStyle:'medium',timeStyle:'medium',timeZone:'UTC'})
const counts=['before','added','removed','base','listed','checked','selected','read','waiting','requests','providers','peak']
const count=value=>Number.isSafeInteger(value)&&value>=0

function cut(value){
  if(typeof value!=='string'||!/^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?(?:Z|[+-]\d\d:\d\d)$/.test(value))return
  const ms=Date.parse(value)
  // Date.parse can roll an impossible day into the following month.
  if(Number.isFinite(ms)&&new Date(value.slice(0,10)).toISOString().slice(0,10)===value.slice(0,10))return new Date(ms)
}

function verified(data){
  if(data?.state!=='ready'||!counts.every(key=>count(data[key]))||!Array.isArray(data.boards))return false
  const {before,added,removed,base,listed,checked,selected,read,requests,peak}=data
  // The earlier archive changes end at the MCP baseline. A completed
  // read can still be waiting for approval, so those groups can overlap.
  if(base-before!==added-removed||removed>before||listed-base!==checked||read>selected||peak>requests)return false

  // Match the candidate panel's portal identity. Channels can overlap,
  // waves describe work and the two readers observe the same postings.
  const portals=new Map()
  for(const board of data.boards){
    const {name,ats,jobs,map,mcp,href}=board??{}
    if(typeof name!=='string'||!name.trim()||typeof ats!=='string'||!ats.trim())continue
    const key=JSON.stringify([name.trim(),ats.trim()])
    const previous=portals.get(key)
    // A portal outside the candidate need not have completed either check.
    // A conflicting nomination excludes that identity in either order.
    if(previous===null)continue
    if(!count(jobs)||!jobs||map!==jobs||mcp!==jobs||
       previous&&(previous.jobs!==jobs||previous.href!==href))portals.set(key,null)
    else portals.set(key,board)
  }
  let remaining=checked,confirmed=0
  for(const board of portals.values()){
    if(!board)continue
    if(board.jobs>remaining)return false
    remaining-=board.jobs
    confirmed++
  }
  return remaining===0&&confirmed<=read
}

export async function loadJourney(doc,read=fetch){
  const figures=doc.querySelector('#figures'),status=doc.querySelector('#status')
  const fields=figures.querySelectorAll('[data-count]')
  figures.hidden=true
  for(const field of fields)field.textContent=''
  status.dataset.state='loading'
  status.textContent='Comprobando el resumen privado…'
  try{
    const response=await read('/candidata/resumen',{
      method:'GET',mode:'same-origin',cache:'no-store',redirect:'error',signal:AbortSignal.timeout(10000)
    })
    if(!response.ok)throw Error('Summary unavailable')
    const data=await response.json()
    const built=cut(data?.builtAt)
    if(!built||!verified(data)){
      status.dataset.state='unavailable'
      status.textContent=data?.state==='held'?'Ensayo en pausa. Las cifras siguen sin confirmar.':
        ['reading','checking'].includes(data?.state)?'Ensayo en curso. Las cifras se mostrarán al terminar.':
        'No se han podido verificar las cifras del ensayo.'
      return
    }

    // Only expose formatted counts and the UTC cut. Portal names, URLs
    // and provider responses never become content or navigation targets.
    const {added,removed,checked}=data
    const labels={
      added:format(added)+(added===1?' alta':' altas'),
      removed:format(removed)+(removed===1?' baja':' bajas'),
      checked:!checked?'Sin ofertas nuevas que comprobar':
        format(checked)+(checked===1?' nueva verificada':' nuevas verificadas')+' en Map y el MCP privado'
    }
    for(const field of fields){
      const key=field.dataset.count
      field.textContent=labels[key]??format(data[key])
    }
    const time=doc.createElement('time')
    time.dateTime=built.toISOString()
    time.textContent=date.format(built)+' UTC'
    figures.hidden=false
    status.dataset.state='ready'
    status.replaceChildren('Corte del ',time)
  }catch{
    status.dataset.state='unavailable'
    status.textContent='No se pudo leer el resumen privado. El recorrido sigue disponible sin cifras.'
  }
}

if(typeof document!=='undefined')loadJourney(document)
