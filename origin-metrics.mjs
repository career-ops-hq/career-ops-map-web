// Opt-in local diagnostics. The only dimensions are fixed operation names and
// counters. This module never needs a request, a query, an ID or a cache key.
import {createHistogram,monitorEventLoopDelay,performance} from 'node:perf_hooks'

// Keep microseconds internally to preserve fast cache hits. Histograms use
// bounded memory regardless of request count. Percentiles are approximate.
const distribution=()=>createHistogram({figures:2,highest:3_600_000_000})
const record=(histogram,ms)=>histogram.record(Math.max(1,Math.min(3_600_000_000,Math.round(ms*1000))))
const rounded=value=>Math.round(value*100)/100
function summary(histogram,scale=1000){
  if(!histogram.count)return {count:0}
  const quantile=p=>rounded(histogram.percentile(p)/scale)
  return {count:histogram.count,p50:quantile(50),p95:quantile(95),p99:quantile(99),max:rounded(histogram.max/scale)}
}

export function originMetrics({now=()=>performance.now(),emit=line=>console.log(line)}={}){
  const loop=monitorEventLoopDelay({resolution:20})
  const routes=new Map(['map','asset','page','poster','related','places','other'].map(key=>[key,distribution()]))
  const queue=distribution(),run=distribution()
  const counters={hit:0,join:0,miss:0,cancelled:0,busy:0,workerError:0,
    aborted:0,expired:0,limited:0,rejected:0,failed:0}
  let since=now(),cpu=process.cpuUsage(),active=0,peak=0,peakWaiting=0,timer
  const count=key=>{if(Object.hasOwn(counters,key))counters[key]++}

  // A socket can emit close after finish. Account for it once, separating
  // abandoned transfers from completed response times and HTTP failures.
  function observe(res){
    const start=now()
    let route='other'
    peak=Math.max(peak,++active)
    const done=()=>{
      active--
      if(!res.writableFinished){count('aborted');return}
      const code=res.statusCode
      if(code===410)count('expired')
      else if(code===429)count('limited')
      else if(code>=500)count('failed')
      else if(code>=400)count('rejected')
      else record(routes.get(route),now()-start)
    }
    // ServerResponse.close covers both a completed response and a disconnect.
    res.once('close',done)
    return key=>{if(routes.has(key))route=key}
  }

  // Called only for work that reaches the search engine. The run histogram
  // includes worker startup and result transfer but excludes HTTP compression.
  function enqueue(waiting){
    peakWaiting=Math.max(peakWaiting,waiting)
    const at=now()
    return ()=>{
      const start=now()
      record(queue,start-at)
      return ()=>record(run,now()-start)
    }
  }

  function snapshot(){
    const end=now(),elapsed=end-since,used=process.cpuUsage(cpu)
    const httpMs=Object.fromEntries([...routes].filter(([,h])=>h.count).map(([name,h])=>[name,summary(h)]))
    const report={type:'map-perf',windowMs:rounded(elapsed),httpMs,queueMs:summary(queue),runMs:summary(run),
      active,peak,peakWaiting,...counters,loopMs:summary(loop,1e6),
      cpuMs:rounded((used.user+used.system)/1000),rssMiB:rounded(process.memoryUsage.rss()/1048576)}
    for(const h of [...routes.values(),queue,run,loop])h.reset()
    for(const key of Object.keys(counters))counters[key]=0
    since=end
    cpu=process.cpuUsage()
    peak=active
    peakWaiting=0
    return report
  }

  function flush(){
    const report=snapshot()
    if(report.peak||report.runMs.count||report.workerError)emit(JSON.stringify(report))
  }
  function start(){
    if(timer)return
    loop.enable()
    timer=setInterval(flush,60000).unref()
  }
  function close(){
    clearInterval(timer)
    timer=undefined
    loop.disable()
    flush()
  }
  return {count,observe,enqueue,snapshot,start,close}
}
