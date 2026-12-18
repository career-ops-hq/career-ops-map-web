// Count requests that actually reach a local server. Browser response
// events can include memory-cache hits, and Playwright's routing API
// disables HTTP caching. Open a new page in the same profile to discard
// the previous worker, JS caches and canvas.
import assert from 'node:assert/strict'
import {once} from 'node:events'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createRequire} from 'node:module'

const drivers=createRequire(import.meta.url)('playwright-core')
const restart=process.argv.includes('--restart')
const [, ,number,engine,device,...samples]=process.argv.filter(arg=>arg!=='--restart')
assert(Number.isInteger(+number)&&+number>=1024&&+number<65536&&
  ['chromium','webkit','firefox'].includes(engine)&&['mobile','desktop'].includes(device)&&samples.length,
  'Usage: node check-revisit.mjs 3340 webkit mobile ES/3117735/45 GB/2643743/60')
assert(!process.env.MAP_SITE_ORIGIN&&!process.env.MAP_API_ORIGIN)
process.argv=[process.argv[0],process.argv[1],number,'--in-process','--story-trial']
const {createMapServer}=await import('../../server.mjs')
const server=createMapServer(),host='http://127.0.0.1:'+number
const mobile=device==='mobile'
const viewport=mobile?{width:390,height:844}:{width:1600,height:950}
let network=[]
server.on('request',(req,res)=>{
  if(!/^\/map-(?:urban|roads)\//.test(req.url))return
  const destination=network
  let bytes=0
  // The local handler can write its headers directly through writeHead,
  // so count the size of the actual compressed buffers leaving the socket.
  const write=res.write,end=res.end
  res.write=function(data,...args){
    bytes+=Buffer.byteLength(data)
    return write.call(this,data,...args)
  }
  res.end=function(data,...args){
    if(data&&typeof data!=='function')bytes+=Buffer.byteLength(data)
    destination.push({url:req.url,bytes,status:res.statusCode})
    return end.call(this,data,...args)
  }
})

async function visit(context,sample){
  const [,country,city,time]=/^([A-Z]{2})\/(\d+)\/(30|45|60)$/.exec(sample)||[]
  assert(city,'Invalid sample '+sample)
  network=[]
  const page=await context.newPage()
  const errors=[],responses=new Set()
  page.on('pageerror',err=>errors.push(err.message))
  page.on('response',response=>{
    const url=new URL(response.url())
    if(url.origin!==host||!response.ok())errors.push([url.pathname,response.status()])
    if(/^\/map-(?:urban|roads)\//.test(url.pathname))responses.add(url.pathname)
  })
  try{
    page.setDefaultTimeout(15000)
    await page.goto(host+'/map#explore?country='+country+'&city='+city+'&drive='+time+'&view=jobs',
      {waitUntil:'domcontentloaded'})
    await page.waitForFunction(([id,t])=>typeof last!=='undefined'&&last?.city?.id===id&&
      last.vicinity?.minutes===t&&!document.querySelector('#explorer').hasAttribute('aria-busy'),[+city,+time])
    if(mobile)await page.evaluate(()=>setSheet('map'))
    await page.locator('.roadTrace').waitFor({state:'visible'})
    await page.waitForTimeout(1400)
    assert.deepEqual(errors,[])
    assert(network.every(r=>r.status===200&&r.bytes>0))
    return {requests:network.length,bytes:network.reduce((n,r)=>n+r.bytes,0),seen:[...responses].sort()}
  }finally{await page.close()}
}

try{
  server.listen(+number,'127.0.0.1')
  await once(server,'listening')
  for(const sample of samples){
    // Use a throwaway profile per city. Playwright's ephemeral WebKit
    // sessions disable the HTTP cache, even within a single page.
    const profile=mkdtempSync(join(tmpdir(),'map-cache-'))
    const launch=()=>drivers[engine].launchPersistentContext(profile,{
      headless:true,...(engine==='chromium'?{channel:process.env.CHROME_CHANNEL||'chrome'}:{}),
      viewport,deviceScaleFactor:mobile?2:1,isMobile:mobile&&engine!=='firefox',
      hasTouch:mobile,serviceWorkers:'block',extraHTTPHeaders:{DNT:'1'}})
    let context
    try{
      context=await launch()
      const cold=await visit(context,sample)
      assert(network.some(r=>r.url.startsWith('/map-urban/'))&&network.some(r=>r.url.startsWith('/map-roads/')),
        'Pick a city with both detail and driving routes')
      const warm=await visit(context,sample)
      // Browsers may keep objects in memory only. Measure disk reuse
      // separately. An empty second tab never proves disk persistence.
      let disk
      if(restart){
        await context.close()
        context=await launch()
        disk=await visit(context,sample)
        assert.deepEqual(disk.seen,cold.seen,'Relaunch showed different map files')
      }
      console.log(JSON.stringify({engine,device,sample,cold:cold.bytes,warm:warm.bytes,
        reopened:disk?.bytes,reopenedRequests:disk?.requests,
        coldRequests:cold.requests,warmRequests:warm.requests,seen:[cold.seen.length,warm.seen.length]}))
      assert.deepEqual(warm.seen,cold.seen,'Revisit showed different map files')
      assert.equal(warm.bytes,0,'Revisit bypassed the browser cache')
    }finally{
      try{await context?.close()}
      finally{rmSync(profile,{recursive:true,force:true})}
    }
  }
}finally{
  server.close()
}
