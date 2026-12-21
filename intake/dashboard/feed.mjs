// An open dashboard shares a single observation across tabs. A Studio event
// publishes immediately. Cloud and replica reads only take place on demand.
import {inspectableJobs,operatorView,readerView,studioView} from './snapshot.mjs'
import {checkReaders} from './readers.mjs'
import {randomUUID} from 'node:crypto'

async function catalogTotal(reader,signal){
  try{
    const r=await reader('/api/map',{signal})
    if(!r.ok||!r.headers.get('content-type')?.includes('application/json'))return null
    const {meta}=await r.json()
    return meta
  }catch{return null}
}

export function observePilot({cloud,studio,readers,samples,notes,base,journal,evidence,clock=Date.now}){
  let prior=null,seen=null,pending=null,identities=new Map()
  async function refresh(){
    const signal=AbortSignal.timeout(8500)
    const result=cloud('overview',{},signal).then(snapshot=>{
      journal.observe(snapshot.days)
      prior=snapshot
      return true
    }).catch(()=>false)
    let local=null
    try{local=studio()}catch{ /* The Studio DB may be mid-cutover. */ }
    const online=await result
    const snapshot=prior
    const proofs=inspectableJobs(snapshot)
    // Keep probes bounded even for a much larger inbox. A proof for an org
    // that did not fit this read cannot be advertised as freshly confirmed.
    const distinct=[...new Map(proofs.map(p=>[p.org,p])).values()].slice(0,25)
    const checks=new Map()
    const pair=distinct.length?distinct:[null]
    let status=null
    for(let i=0;i<pair.length;i+=4){
      const observations=await Promise.all(pair.slice(i,i+4).map(proof=>checkReaders({readers,proof,signal})))
      status??=observations[0]
      observations.forEach((value,k)=>{
        const proof=pair[i+k]
        if(proof)checks.set(proof.org,{verified:value.verified,version:proof.version,matches:proof.matches})
      })
    }
    const pin=status.agree?status.readers[0].version:null
    if(!pin||seen?.version!==pin||clock()-seen.at>60000){
      const meta=pin?await catalogTotal(readers[0],signal):null
      seen=meta?.version===pin?{version:pin,total:meta.total,at:clock()}:null
    }
    const live=readerView(status,seen,base)
    // Two boards may have the same hostname and receipt second. Give each
    // a stable, opaque row id for the lifetime of the visible window.
    const next=new Map()
    const identity=ref=>{
      if(!next.has(ref))next.set(ref,identities.get(ref)??randomUUID())
      return next.get(ref)
    }
    const submissions=snapshot?journal.links(snapshot.leads.map(r=>r.ref)):new Map()
    // The operator may have independently checked the same cards locally
    // and against the public service. Never poll a public MCP on a UI timer.
    let mcpChecks
    if(evidence&&distinct.length){
      try{mcpChecks=await evidence(signal)}catch{ /* The current handoff is not available. */ }
    }
    const queue=snapshot?operatorView({snapshot,studio:local,samples,notes,checks,submissions,identity,mcpChecks}):null
    identities=next
    return {checked:clock(),online,queue,studio:local?studioView(local):null,live}
  }
  return ()=>pending??=refresh().finally(()=>{pending=null})
}

// Browsers close the event stream while hidden. The only timer below is
// tied to an active view. A POST continues its one bounded run if a tab is
// closed, and a later view reads the durable journal.
export function liveFeed({journal,observe,clock=Date.now,idleMs=12000,busyMs=4000}){
  const viewers=new Set()
  let timer=null,remote=null,loading=null,stopped=false,dirty=false,revision=0
  function state(){
    return {now:clock(),revision,remote,history:journal.page(),summary:journal.summary(),active:journal.active()}
  }
  function publish(){
    revision++
    if(!viewers.size)return
    const data=state()
    for(const fn of viewers)fn(data)
  }
  function schedule(){
    clearTimeout(timer)
    if(!viewers.size||stopped)return
    const ms=dirty?100:journal.active()?busyMs:idleMs
    timer=setTimeout(()=>void refresh(),ms)
    timer.unref?.()
  }
  function refresh(){
    if(stopped)return Promise.resolve()
    if(loading)return loading
    clearTimeout(timer)
    dirty=false
    loading=Promise.resolve().then(observe).then(row=>{remote=row},()=>{
      remote={...remote,online:false,checked:clock(),live:null}
    }).finally(()=>{
      loading=null
      if(!stopped){publish();schedule()}
    })
    return loading
  }
  function watch(fn){
    viewers.add(fn)
    fn(state())
    if(!remote||clock()-remote.checked>=busyMs)void refresh()
    else if(!timer&&!loading)schedule()
    return ()=>{
      viewers.delete(fn)
      if(!viewers.size){clearTimeout(timer);timer=null}
    }
  }
  function changed(){
    publish()
    if(!viewers.size)return
    if(!journal.active()){
      if(loading)dirty=true
      else void refresh()
    }else if(!loading)schedule()
  }
  return {watch,state,refresh,changed,async stop(){
    stopped=true
    clearTimeout(timer)
    viewers.clear()
    await loading
  }}
}
