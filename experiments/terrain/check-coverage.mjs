// Delayed and failed static coverage should affect only the contextual
// map. The road transfer, search results and controls remain independent.
import assert from 'node:assert/strict'
import {createRequire} from 'node:module'

const drivers=createRequire(import.meta.url)('playwright-core')
const host=new URL(process.env.CITY_HOST||'http://127.0.0.1:3323').origin
const name=process.argv[2]||'chromium'
const browser=await drivers[name].launch({headless:true,...(name==='chromium'?{channel:process.env.CHROME_CHANNEL||'chrome'}:{})})
const errors=[]
try{
  for(const mode of ['unavailable','slow']){
    const context=await browser.newContext({viewport:{width:414,height:890},isMobile:name!=='firefox',hasTouch:true,
      serviceWorkers:'block',extraHTTPHeaders:{DNT:'1'}})
    const page=await context.newPage()
    page.setDefaultTimeout(10000)
    page.on('pageerror',e=>errors.push(e.message))
    const roads=[],coverage=[],tiles=[]
    context.on('request',req=>{
      const url=new URL(req.url())
      if(url.pathname.startsWith('/map-roads/'))roads.push(url.pathname)
      if(url.pathname.startsWith('/map-urban/')&&!url.pathname.endsWith('coverage.json'))tiles.push(url.pathname)
    })
    let release,seen
    const gate=new Promise(resolve=>{release=resolve})
    // A worker can start just after the independently animated road.
    const started=new Promise(resolve=>{seen=resolve})
    await context.route(/coverage\.json$/,async route=>{
      coverage.push(route.request().url())
      seen()
      if(mode==='unavailable')return route.fulfill({status:503,body:'Unavailable'})
      await gate
      return route.continue()
    })
    await page.goto(host+'/map',{waitUntil:'domcontentloaded'})
    await page.locator('#globeCanvas').waitFor({state:'attached'})
    await page.waitForTimeout(500)
    assert.equal(coverage.length+tiles.length+roads.length,0,'The hero requested local commute detail')
    await page.goto(host+'/map#explore?country=US&city=5391959&drive=30&view=jobs',{waitUntil:'domcontentloaded'})
    await page.waitForFunction(()=>typeof last!=='undefined'&&last?.vicinity?.minutes===30)
    await page.evaluate(()=>setSheet('map'))
    await page.locator('.roadTrace').waitFor({state:'visible'})
    await Promise.race([started,new Promise((_,reject)=>{
      setTimeout(()=>reject(Error('Missing coverage request')),8000).unref()
    })])
    assert.equal(coverage.length,1)
    assert.equal(tiles.length,0)
    await page.locator('.areaOption[data-minutes="45"]').tap()
    await page.waitForFunction(()=>last?.vicinity?.minutes===45)
    release()
    if(mode==='slow')await page.locator('.urbanScale').waitFor({state:'visible'})
    await page.locator('.areaOption[data-minutes="60"]').tap()
    await page.waitForFunction(()=>last?.vicinity?.minutes===60)
    await page.locator('.roadTrace').waitFor({state:'visible'})
    assert.equal(coverage.length,1)
    assert.equal(roads.length,1)
    assert.equal(tiles.length>0,mode==='slow')
    assert.deepEqual(errors,[])
    console.log(name,mode,'coverage OK, hero requested no route or coverage data')
    await context.close()
  }
  // Simulate a complete atlas even when the local trial only has a
  // handful of cities. An empty overview is a deliberate no-fetch state.
  // The very same worker should render real streets after zooming in.
  const context=await browser.newContext({viewport:{width:1850,height:1050},
    reducedMotion:'reduce',serviceWorkers:'block',extraHTTPHeaders:{DNT:'1'}})
  const page=await context.newPage()
  page.setDefaultTimeout(15000)
  page.on('pageerror',e=>errors.push(e.message))
  await page.addInitScript(()=>{
    const send=Worker.prototype.postMessage
    const listening=new WeakSet()
    Worker.prototype.postMessage=function(data,...options){
      if(data?.path?.startsWith('/map-urban/')&&!listening.has(this)){
        listening.add(this)
        this.addEventListener('message',e=>{if(e.data.empty)window.emptyOverview=true})
      }
      return send.call(this,data,...options)
    }
  })
  const requests=[]
  page.on('request',req=>{
    if(/^\/map-(urban|roads)\//.test(new URL(req.url()).pathname)&&!req.url().endsWith('coverage.json'))requests.push(req.url())
  })
  const US=Object.fromEntries([7,8,9,10].map(z=>[z,[[0,0,2**z-1,2**z-1]]]))
  await page.route(/coverage\.json$/,async route=>{
    // A geographic sheet already has full world coverage.
    if(route.request().url().includes('/map-urban/'))return route.continue()
    // Widen the test bounds without moving retained tiles to a new URL.
    const actual=await route.fetch()
    const {US:original}=await actual.json()
    await route.fulfill({json:{US:{...original,...US}}})
  })
  await page.goto(host+'/map#explore?country=US&view=jobs',{waitUntil:'domcontentloaded'})
  await page.waitForFunction(()=>window.emptyOverview)
  await page.locator('#mapDetail').waitFor({state:'hidden'})
  assert.equal(requests.length,0,'A wide overview requested street data')
  await page.goto(host+'/map#explore?country=US&city=5391959&view=jobs')
  await page.locator('.urbanScale').waitFor({state:'visible'})
  await page.locator('#mapDetail').waitFor({state:'visible'})
  assert(requests.length>0&&requests.length<=40)
  assert.deepEqual(errors,[])
  console.log(name,'US overview made no street requests, San Francisco loaded',requests.length)
  await context.close()
}finally{await browser.close()}
