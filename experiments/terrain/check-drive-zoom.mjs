// The local preview loads geometry from the application. An operator can
// point CITY_HOST at a staged release and MAP_CHECK_BASE at its exact atlas.
import assert from 'node:assert/strict'
import {createRequire} from 'node:module'

const {chromium}=createRequire(import.meta.url)('playwright-core')
const host=new URL(process.env.CITY_HOST||'http://127.0.0.1:3323').origin
const atlas=process.env.MAP_CHECK_BASE
if(atlas){
  const origin=new URL(atlas).origin
  assert(host.startsWith('https://')&&origin.startsWith('https://')&&origin!==host)
  assert(atlas===origin+new URL(atlas).pathname&&/^\/[a-f0-9]{24}\/$/.test(new URL(atlas).pathname))
}
const browser=await chromium.launch({headless:true,channel:process.env.CHROME_CHANNEL||'chrome'})
try {
  const page=await browser.newPage({viewport:{width:1700,height:1110},serviceWorkers:'block',reducedMotion:'no-preference'})
  page.setDefaultTimeout(9000)
  const searches=[], roads=[], errors=[]
  await page.route('**/*',route=>{
    const url=new URL(route.request().url())
    if(['data:','blob:'].includes(url.protocol))return route.continue()
    // Add privacy headers to first-party calls only. Custom headers on
    // immutable files would turn a simple GET into a CORS preflight.
    if(atlas&&url.href.startsWith(atlas)&&!url.search&&route.request().method()==='GET')return route.continue()
    if(url.origin!==host||atlas&&/^\/map-(urban|roads)\//.test(url.pathname)){
      errors.push('Unexpected request: '+url.origin+url.pathname)
      return route.abort()
    }
    return route.continue({headers:{...route.request().headers(),dnt:'1','sec-gpc':'1'}})
  })
  page.on('request',req=>{
    const {pathname}=new URL(req.url())
    if(pathname==='/api/map')searches.push(req.url())
    if(atlas?req.url().startsWith(atlas)&&/\/r-\d+\.bin$/.test(pathname):pathname.startsWith('/map-roads/'))roads.push(pathname)
  })
  page.on('pageerror',err=>errors.push(err.message))
  await page.addInitScript(()=>{
    Object.defineProperty(navigator,'globalPrivacyControl',{value:true})
    const proto=CanvasRenderingContext2D.prototype, clear=proto.clearRect, fill=proto.fillText, stroke=proto.stroke
    const batches=new WeakMap()
    window.zoomProbe={labels:[],pulses:0}
    proto.clearRect=function(...args){
      if(batches.get(this)===window.zoomProbe.labels)window.zoomProbe.labels=[]
      batches.delete(this)
      return clear.apply(this,args)
    }
    proto.fillText=function(text,...args){
      let batch=batches.get(this)
      if(!batch){batch=[];batches.set(this,batch)}
      if(this.canvas.id!=='cityCanvas'&&/^(?:~\d+ min|<?\d+ km) · /.test(text)){
        batch.push(batch.last);window.zoomProbe.labels=batch
      }
      batch.last=text
      return fill.call(this,text,...args)
    }
    proto.stroke=function(...args){
      if(this.canvas.className==='roadTrace'&&!this.getLineDash().length&&!args.length)window.zoomProbe.pulses++
      return stroke.apply(this,args)
    }
  })
  await page.goto(host+'/map#explore?country=US&city=5391959&drive=45&view=jobs&entities=%5B%5B%22role%22%2C%22Data+engineer%22%5D%5D')
  await page.waitForFunction(()=>last?.vicinity?.minutes===45&&!document.querySelector('#explorer').hasAttribute('aria-busy'))
  await page.locator('.roadTrace').waitFor()
  await page.waitForTimeout(800)
  const state=()=>page.evaluate(()=>({url:location.href,matches:last.matches,minutes:last.vicinity.minutes,totals:last.vicinity.driveTotals,labels:zoomProbe.labels,pulses:zoomProbe.pulses,camera:regional.snapshot()}))
  const before=await state(), count=searches.length
  assert(before.labels.length,'Expected travel labels before zoom')
  const target=await page.evaluate(()=>{
    const c=regional.snapshot(),b=regional.bounds(),p=last.local.places.find(p=>p.name==='Palo Alto')
    return globeProjection(c.x,c.y,b.radius,b.x,b.y).at(p.lon,p.lat)
  })
  await page.mouse.move(target[0],target[1])
  await page.mouse.wheel(0,-1200)
  await page.waitForTimeout(1000)
  const box=await page.locator('#cityCanvas').boundingBox()
  // Target a map position instead of a fixed drag. The origin may
  // start at another location after a change to the camera fit.
  const projected=await page.evaluate(()=>{
    const c=regional.snapshot(),b=regional.bounds()
    return globeProjection(c.x,c.y,b.radius,b.x,b.y).at(last.city.lon,last.city.lat)
  })
  const dx=box.x+box.width*.35-projected[0],dy=box.y+box.height*.105-projected[1]
  const x0=box.x+box.width*.62,y0=box.y+box.height*.5
  await page.mouse.move(x0,y0)
  await page.mouse.down()
  await page.mouse.move(x0+dx,y0+dy,{steps:20})
  await page.mouse.up()
  await page.waitForTimeout(700)
  const geometry=await page.evaluate(()=>{
    const c=regional.snapshot(),b=regional.bounds(),projection=globeProjection(c.x,c.y,b.radius,b.x,b.y)
    const origin=projection.at(last.city.lon,last.city.lat)
    const canvas=document.querySelector('#cityCanvas').getBoundingClientRect()
    const visible=last.local.places.filter(p=>{
      const [x,y,z]=projection.at(p.lon,p.lat)
      return z>0&&x>=canvas.left&&x<=canvas.right&&y>=canvas.top&&y<=canvas.bottom
    }).map(p=>p.name)
    return {origin,canvas:{top:canvas.top,height:canvas.height},visible}
  })
  assert(geometry.origin[1]>=geometry.canvas.top && geometry.origin[1]<geometry.canvas.top+geometry.canvas.height*.12,'Origin must be visible near the top edge')
  assert(before.labels.some(name=>geometry.visible.includes(name)),'No previously labelled accessible destination remains visible')
  const zoomed=await state()
  assert.deepEqual([zoomed.url,zoomed.matches,zoomed.minutes,zoomed.totals],[before.url,before.matches,before.minutes,before.totals])
  assert.equal(searches.length,count,'Zoom issued a new search')
  assert(zoomed.labels.length,'Travel labels disappeared after zoom')
  assert(await page.locator('.roadTrace').isVisible(),'Route disappeared after zoom')
  await page.waitForTimeout(800)
  assert((await state()).pulses>zoomed.pulses,'Route animation stopped after zoom')
  const active=page.locator('.areaOption[data-minutes="45"][aria-pressed=true]')
  await active.waitFor()
  // Move the origin just past the top. Panning is allowed to hide
  // its job card, but the road near the other endpoint still matters.
  await page.mouse.move(x0,y0)
  await page.mouse.down()
  await page.mouse.move(x0,y0-box.height*.16,{steps:14})
  await page.mouse.up()
  await page.mouse.move(14,32)
  await page.waitForTimeout(540)
  assert(await page.evaluate(()=>{
    const c=regional.snapshot(),b=regional.bounds()
    return globeProjection(c.x,c.y,b.radius,b.x,b.y).at(last.city.lon,last.city.lat)[1]<
      document.querySelector('#cityCanvas').getBoundingClientRect().top
  }),'Origin did not leave the visible map')
  assert((await state()).labels.length,'Travel labels disappeared past the origin')
  assert(await page.locator('.roadTrace').isVisible(),'No road past the edge')
  assert.equal(roads.length,1,'Zoom downloaded geometry again')
  await active.click()
  await page.waitForTimeout(800)
  const recentered=await state()
  assert.notDeepEqual(recentered.camera,zoomed.camera,'Selecting the active interval did not recenter')
  assert.deepEqual([recentered.url,recentered.matches,recentered.minutes,recentered.totals],[before.url,before.matches,before.minutes,before.totals])
  assert.equal(searches.length,count,'Recentering issued a new search')
  assert.deepEqual(errors,[])
  console.log('Zoom, route animation, labels and active interval recentering passed')
} finally { await browser.close() }
