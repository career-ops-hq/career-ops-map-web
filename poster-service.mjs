// The disk cache admits at most four distinct renders at once. Serialize
// those misses in a separate thread so drawing never holds up a job search.
// Most visits need no poster at all. Start on demand and retire when idle.
import {Worker} from 'node:worker_threads'

export function posterService(land,keepAlive=60000){
  let current,timer
  const queue=[]
  const unavailable=()=>Object.assign(Error('Poster unavailable'),{status:503})
  function retire(){
    const slot=current
    current=null
    slot?.worker.postMessage(null)
  }
  // The slot identifies one worker lifetime. A late exit from a retired worker must
  // never reject a replacement worker’s pending renders.
  function start(){
    const worker=new Worker(new URL('./poster-worker.mjs',import.meta.url))
    const slot={worker,hasLand:false}
    function fail(){
      if(slot!==current)return
      current=null
      clearTimeout(timer)
      for(const task of queue.splice(0))task.reject(unavailable())
    }
    worker.on('error',fail).on('exit',fail)
    worker.on('message',({bytes,hasLand})=>{
      if(slot!==current)return
      slot.hasLand=hasLand
      const task=queue.shift()
      if(bytes)task.resolve(Buffer.from(bytes.buffer,bytes.byteOffset,bytes.byteLength))
      else task.reject(unavailable())
      dispatch()
    })
    return slot
  }
  // Keep the head in the queue until its answer arrives. Ref the worker for real
  // work and allow the process to exit while the queue is empty.
  function dispatch(){
    if(!queue.length){
      current.worker.unref()
      timer=setTimeout(retire,keepAlive).unref()
      return
    }
    clearTimeout(timer)
    try{
      current??=start()
      current.worker.ref()
      const {job}=queue[0]
      const {country}=job.filters
      // Transfer country geometry only on the first render that needs it. A
      // world-only visit does not need the polygon data.
      const rings=!current.hasLand&&country&&country!=='XX'?land():undefined
      current.worker.postMessage({...job,rings})
    }catch{
      queue.shift().reject(unavailable())
      if(queue.length||current)dispatch()
    }
  }
  return function render(data,filters,format,branding){
    return new Promise((resolve,reject)=>{
      queue.push({job:{data,filters,format,branding},resolve,reject})
      if(queue.length===1)dispatch()
    })
  }
}
