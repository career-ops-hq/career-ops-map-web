// Completion is about the current run. A published map says nothing about MCP.
const endings=new Map([
  ['pending','Pendiente de validación'],
  ['ready','Publicada en el mapa'],
  ['review','Pendiente de revisión'],
  ['excluded','Excluida'],
  ['empty','Sin ofertas activas'],
  ['paused','En pausa'],
  ['failed','Alta fallida'],
  ['known','Ya estaba en el mapa']
])
const labels=new Map([
  ['received','Solicitud recibida'],
  ['queued','En cola'],
  ['finding','Buscando el portal de empleo'],
  ['checking','Comprobando ofertas'],
  ['branding','Preparando la ficha'],
  ['mapping','Ubicando ofertas'],
  ['indexing','Preparando la búsqueda'],
  ['publishing','Publicando en el mapa'],
  ['verifying','Verificando el mapa'],
  ...endings
])

export function stageLabel(state){
  return labels.get(state)??'—'
}

// Show only completed units so a running stopwatch never reads 60,0 s.
export function duration(ms){
  if(!Number.isFinite(ms)||ms<0||ms>Number.MAX_SAFE_INTEGER)return '—'
  if(ms<1000)return Math.floor(ms)+' ms'
  const seconds=Math.floor(ms/1000)
  if(seconds<60)return seconds+','+Math.floor(ms%1000/100)+' s'
  return Math.floor(seconds/60)+' m '+seconds%60+' s'
}

function interval(start,end){
  if(start===null||end===null)return null
  const ms=end-start
  return Number.isSafeInteger(ms)&&ms>=0?ms:null
}

// One ordered run, in UTC milliseconds. A heartbeat does not restart a phase,
// but a return to it after any other phase is a separate observed interval.
export function timeline(events,now){
  const steps=[]
  for(const event of Array.isArray(events)?events:[]){
    const state=event?.state
    const previous=steps.at(-1)
    if(!labels.has(state)||previous?.state===state)continue
    const at=Number.isSafeInteger(event.at)?event.at:null
    if(previous)previous.ms=interval(previous.at,at)
    steps.push({state,label:stageLabel(state),at,ms:null,active:false})
  }
  const last=steps.at(-1)
  if(!last)return {elapsed:null,finished:false,steps}
  const finished=endings.has(last.state)
  let end=last.at
  if(!finished){
    // The observer's clock may lag the producer. Keep all completed intervals
    // and start the live phase at zero until that clock catches up.
    end=Number.isSafeInteger(now)?Math.max(now,last.at??now):null
    last.ms=interval(last.at,end)
    last.active=true
  }
  return {elapsed:interval(steps[0].at,end),finished,steps}
}
