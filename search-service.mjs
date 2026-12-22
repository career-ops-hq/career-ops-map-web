// SQLite's synchronous API belongs off the HTTP event loop. Reuse a small
// pool per process and pin every worker to the same immutable map edition.
import {Worker} from 'node:worker_threads'
import {mapEdition} from './map-edition.mjs'
import {decodeColumns} from './search-columns.mjs'
import {searchColumns,installColumns,search,suggestions,meta,cityDB,withPostingFacts} from './catalog.mjs'
import {compact} from './snapshot.mjs'

// One dedicated reader keeps small origins responsive. Increase only after
// measuring sustained throughput and resident memory on the target host.
const defaultWorkers=1
const busy=()=>Object.assign(Error('Search busy'),{status:429})
const unavailable=()=>Object.assign(Error('Search unavailable'),{status:503})

export function compactFor(params,data){
  const mode=params.get('compact')
  if((mode==='area'||mode==='commute')&&data.vicinity?.towns&&data.local?.places&&
    data.countries&&data.meta?.version&&data.meta.version===params.get('snapshot')){
    // Omit unchanged arrays before structured cloning across the worker
    // boundary. Each switch still returns the current page and employers.
    const {countries,local,vicinity,...result}=data
    const {towns,...details}=vicinity
    const sameArea={mapped:local.mapped,places:local.places.length,towns:towns.length}
    if(mode==='commute'&&details.journeyKey){
      // A caller with the same guide only needs to know which examples
      // are now in the results. The browser verifies the checksum first.
      const {examples,drive,driveTotals,driveOverlap,...page}=details
      sameArea.included=examples.map(item=>Number(item.inResults))
      return {...result,vicinity:page,sameArea}
    }
    return {...result,vicinity:details,sameArea}
  }
  if(mode!=='1'&&mode!=='known')return data
  const area=params.get('cities')==='world'?'':params.get('country')
  return compact(data,area,mode==='known')
}

// Keep identical semantics in command-line tools and workers. A plain query
// string crosses the thread boundary because URLSearchParams is not cloned.
export function execute({kind,input,times,departure}){
  if(kind==='related')return withPostingFacts(suggestions(Number(input)))
  const params=new URLSearchParams(input)
  return compactFor(params,withPostingFacts(search(params,times,departure)))
}

function sharedColumns(source){
  const columns={...source}
  for(const [key,column] of Object.entries(columns)){
    if(!ArrayBuffer.isView(column)||column.buffer instanceof SharedArrayBuffer)continue
    const copy=new column.constructor(new SharedArrayBuffer(column.byteLength))
    copy.set(column)
    columns[key]=copy
  }
  installColumns(columns)
  return columns
}

export function searchService(indexBytes,size=Number(process.env.MAP_SEARCH_WORKERS??defaultWorkers),metrics){
  if(!Number.isInteger(size)||size<0||size>8)throw Error('Use 0–8 search workers')
  if(!size){
    if(indexBytes)installColumns(decodeColumns(indexBytes(),meta))
    return {
      async run(kind,input,cancelled,times,departure){
        const done=metrics?.enqueue(0)()
        try{return execute({kind,input,times,departure})}
        finally{done?.()}
      },
      close:async()=>{}
    }
  }
  const workers=new Set(),waiting=[]
  const selected=mapEdition()
  const root=selected.manifest?.intake&&(selected.release?.root??process.env.MAP_PRIVATE_EDITION_ROOT)
  if(selected.manifest?.intake&&!root)throw Error('Missing supplemental edition root')
  // With one prepared worker transfer ownership instead of duplicating
  // 40+ MB in each isolate. A larger pool shares immutable typed arrays.
  const columns=size===1&&indexBytes?null:sharedColumns(indexBytes?decodeColumns(indexBytes(),meta):searchColumns())
  const cityOrder=cityDB.dictionary().map(place=>place.id)
  let closed=false
  function fail(slot){
    if(!workers.delete(slot))return
    if(!closed)metrics?.count('workerError')
    slot.job?.reject(unavailable())
    slot.job=null
    if(!workers.size)for(const job of waiting.splice(0))job.reject(unavailable())
  }
  function abandoned(job){
    if(!job.cancelled())return false
    metrics?.count('cancelled')
    job.reject(Error('Request closed'))
    return true
  }
  function dispatch(slot){
    if(closed||slot.job)return
    while(waiting.length){
      const job=waiting.shift()
      if(abandoned(job))continue
      slot.job=job
      job.done=job.begin?.()
      slot.worker.ref()
      slot.worker.postMessage(job.request)
      return
    }
    // Idle threads must not keep CLI verification or shutdown alive.
    slot.worker.unref()
  }
  function start(){
    // Validate before accepting traffic. A mismatched bundle is a startup
    // error, not a series of failed user requests and worker restarts.
    const bytes=columns?null:indexBytes()
    const payload=columns||decodeColumns(bytes,meta)
    const worker=new Worker(new URL('./search-worker.mjs',import.meta.url),{
      // Only the selected immutable edition and the sample flag cross this
      // boundary. Never inherit provider credentials or the full environment.
      env:{MAP_EDITION:selected.id,
        ...(root?{MAP_PRIVATE_EDITION_ROOT:root}:{}),
        ...((process.env.MAP_SITE_ORIGIN?
        process.env.MAP_ATLAS_DIR&&process.env.MAP_ATLAS_ORIGIN:process.env.MAP_CONTEXT_DIR)?
        {MAP_CITY_SAMPLES:'1'}:{})},workerData:{columns:payload,cityOrder},execArgv:[],
      transferList:columns?[]:[payload.day.buffer]
    })
    const slot={worker,job:null}
    workers.add(slot)
    worker.on('message',({error,data})=>{
      const job=slot.job
      if(!job)return
      slot.job=null
      job.done?.()
      if(error)job.reject(Error(error))
      else job.resolve(data)
      dispatch(slot)
    })
    worker.on('error',()=>fail(slot))
    worker.on('exit',()=>fail(slot))
    worker.unref()
  }
  for(let i=0;i<size;i++)start()
  function run(kind,input,cancelled=()=>false,times,departure){
    if(closed)return Promise.reject(unavailable())
    // Typing or map movement may already have cancelled some queued reads.
    // Only scan the queue at its limit, preserving FIFO order for live work.
    if(waiting.length>=32){
      for(let i=waiting.length-1;i>=0;i--)if(abandoned(waiting[i]))waiting.splice(i,1)
    }
    if(waiting.length>=32){
      metrics?.count('busy')
      return Promise.reject(busy())
    }
    // Only replace an exited worker when there is actual demand. Never spin
    // an automatic restart loop on a missing or inconsistent edition.
    if(workers.size<size)start()
    return new Promise((resolve,reject)=>{
      const begin=metrics?.enqueue(waiting.length+Number([...workers].every(slot=>slot.job)))
      waiting.push({request:{kind,input,times,departure},resolve,reject,cancelled,begin})
      for(const slot of workers)dispatch(slot)
    })
  }
  async function close(){
    closed=true
    for(const job of waiting.splice(0))job.reject(unavailable())
    await Promise.all([...workers].map(({worker})=>worker.terminate()))
  }
  return {run,close}
}
