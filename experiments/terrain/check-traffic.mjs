// Measure a cold city visit and subsequent changes of the time limit against
// a local edition. A fresh browser context per city isolates the HTTP cache.
// Count compressed response bodies. This is neither a page weight nor a bill.
import assert from 'node:assert/strict'
import {createRequire} from 'node:module'

const {chromium}=createRequire(import.meta.url)('playwright-core')
const host=new URL(process.env.CITY_HOST||'http://127.0.0.1:3323').origin
const [size,...cities]=process.argv.slice(2)
assert(['mobile','desktop'].includes(size)&&cities.length,
  'Usage: node experiments/terrain/check-traffic.mjs mobile ES/3117735/45 US/5391959/30')
const mobile=size==='mobile'
const viewport=mobile?{width:390,height:844}:{width:1600,height:950}

function count(rows){
  const bytes=kind=>rows.reduce((n,r)=>n+(r.kind===kind?r.bytes:0),0)
  const cells=bytes('cells'),roads=bytes('roads')
  return {bytes:cells+roads,cells,roads,requests:rows.length}
}
function summarize(rows){
  const avg=key=>Math.round(rows.reduce((n,r)=>n+r[key],0)/rows.length)
  const sizes=rows.map(r=>r.bytes).sort((a,b)=>a-b)
  return {meanBytes:avg('bytes'),meanCells:avg('cells'),meanRoads:avg('roads'),
    p95Bytes:sizes[Math.ceil(sizes.length*.95)-1],requests:rows.reduce((n,r)=>n+r.requests,0)}
}

async function visit(browser,sample){
  const [,country,city,limit]=/^([A-Z]{2})\/(\d+)\/(30|45|60)$/.exec(sample)||[]
  assert(city,'Expected country/city/minutes, got '+sample)
  const context=await browser.newContext({viewport,deviceScaleFactor:mobile?2:1,isMobile:mobile,
    hasTouch:mobile,serviceWorkers:'block',extraHTTPHeaders:{DNT:'1'}})
  try{
    const page=await context.newPage()
    page.setDefaultTimeout(12000)
    const transfers=[],errors=[]
    let opening=true
    page.on('pageerror',error=>errors.push(error.message))
    page.on('response',response=>{
      const {pathname,origin}=new URL(response.url())
      if(origin!==host||!response.ok())errors.push([pathname,response.status()])
      const kind=pathname.startsWith('/map-urban/')?'cells':pathname.startsWith('/map-roads/')?'roads':null
      if(!kind)return
      const duringOpen=opening
      // request.sizes waits for the body to finish. A cancelled download
      // is an incomplete run, even if response headers gave us a length.
      transfers.push(response.request().sizes().then(s=>({kind,opening:duringOpen,bytes:s.responseBodySize}),
        ()=>{errors.push('Incomplete '+pathname)}))
    })
    async function selected(n){
      await page.waitForFunction(([id,time])=>typeof last!=='undefined'&&last?.city?.id===id&&
        last.vicinity?.minutes===time&&!document.querySelector('#explorer').hasAttribute('aria-busy'),[+city,n])
    }
    await page.goto(host+'/map#explore?country='+country+'&city='+city+'&drive='+limit+'&view=jobs',
      {waitUntil:'domcontentloaded'})
    await selected(+limit)
    if(mobile)await page.evaluate(()=>setSheet('map'))
    await page.locator('.roadTrace').waitFor({state:'visible'})
    // Wait through the camera approach and the trailing imagery requests.
    await page.waitForTimeout(1200)
    opening=false
    let current=+limit,changes=0
    for(const n of [45,60,30,0,60]){
      if(n===current)continue
      const button=page.locator('.areaOption[data-minutes="'+n+'"]')
      if(mobile)await button.tap()
      else await button.click()
      await selected(n)
      await page.waitForTimeout(1520)
      current=n
      changes++
    }
    const rows=await Promise.all(transfers)
    assert.deepEqual(errors,[],sample+': '+JSON.stringify(errors))
    assert(rows.every(r=>Number.isSafeInteger(r.bytes)&&r.bytes>0),'Missing response sizes for '+sample)
    const open=count(rows.filter(r=>r.opening))
    assert(open.cells&&open.roads,'Choose a city with both layers and a reachable job: '+sample)
    assert.equal(rows.filter(r=>r.kind==='roads').length,1,'Changing the time limit reloaded roads at '+sample)
    return {sample,changes,open,explore:count(rows)}
  }finally{await context.close()}
}

const browser=await chromium.launch({channel:process.env.CHROME_CHANNEL||'chrome',headless:true})
try{
  const visits=[]
  for(const sample of cities)visits.push(await visit(browser,sample))
  console.log(JSON.stringify({viewport,open:summarize(visits.map(v=>v.open)),
    explore:summarize(visits.map(v=>v.explore)),visits},null,2))
}finally{await browser.close()}
