// Playwright serializes this function into the page. Store only timing fields,
// never the browser's script attribution records, URLs or document contents.
export function beginTrace(){
  const initial=scrollY,ticks=[]
  let running=true,input,observer
  const mark=()=>{input??=performance.now()}
  for(const name of ['click','keydown'])addEventListener(name,mark,true)
  let longFrames=null
  if(window.PerformanceObserver?.supportedEntryTypes?.includes('long-animation-frame')){
    longFrames={count:0,blockingMs:0,styleMs:0}
    observer=new PerformanceObserver(list=>collect(list.getEntries()))
    observer.observe({type:'long-animation-frame'})
  }
  function collect(entries){
    for(const entry of entries){
      if(input==null||entry.startTime+entry.duration<input)continue
      longFrames.count++
      longFrames.blockingMs+=entry.blockingDuration||0
      for(const script of entry.scripts||[])longFrames.styleMs+=script.forcedStyleAndLayoutDuration||0
    }
  }
  function sample(now){
    if(!running)return
    if(ticks.length||Math.abs(scrollY-initial)>.1)ticks.push(now)
    requestAnimationFrame(sample)
  }
  requestAnimationFrame(sample)
  window.endTrace=()=>{
    running=false
    for(const name of ['click','keydown'])removeEventListener(name,mark,true)
    if(observer){
      collect(observer.takeRecords())
      observer.disconnect()
    }
    return {ticks,input,longFrames}
  }
}

// rAF measures scheduling. A long animation frame can additionally reveal
// blocking work, but support is optional. Missing data stays distinct from 0.
export function frameSummary({ticks,input,longFrames}){
  if(ticks.length<3)throw Error('Not enough frames')
  const dt=ticks.slice(1).map((t,i)=>t-ticks[i]).sort((a,b)=>a-b)
  const duration=ticks.at(-1)-ticks[0]
  if(duration<=0||dt[0]<0)throw Error('Invalid frame timestamps')
  const round=n=>+n.toFixed(1)
  const percentile=p=>round(dt[Math.ceil(dt.length*p)-1])
  return {
    frames:dt.length,meanRAF:Math.round(1000*dt.length/duration),
    motionMs:round(duration),inputToMovementMs:input==null?null:round(Math.max(0,ticks[0]-input)),
    p50ms:percentile(.5),p95ms:percentile(.95),p99ms:percentile(.99),worstMs:round(dt.at(-1)),
    over34ms:dt.filter(x=>x>34).length,
    longFrames:longFrames?{count:longFrames.count,blockingMs:round(longFrames.blockingMs),styleMs:round(longFrames.styleMs)}:null
  }
}
