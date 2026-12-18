// Optional, entirely local browser checks. Run with CITY_HOST and a Bay Area
// edition. Count paints in the browser so a still image cannot pass for a
// moving pulse and a pulse cannot accidentally redraw the whole map.
import assert from 'node:assert/strict'
import {createRequire} from 'node:module'

const drivers=createRequire(import.meta.url)('playwright-core')
const host=new URL(process.env.CITY_HOST||'http://127.0.0.1:3323').origin
const [name='chromium',size='desktop']=process.argv.slice(2)
const mobile=size==='mobile',driver=drivers[name]
const browser=await driver.launch({headless:true,...(name==='chromium'?{channel:process.env.CHROME_CHANNEL||'chrome'}:{})})
const route=host+'/map#explore?city=5391959&country=US&drive=30&view=jobs'
const errors=[],searches=[],roads=[],requests=[]
try{
  const page=await browser.newPage({viewport:mobile?{width:412,height:850}:{width:1600,height:950},
    deviceScaleFactor:mobile?2.625:1,isMobile:mobile&&name!=='firefox',hasTouch:mobile,
    serviceWorkers:'block',extraHTTPHeaders:{DNT:'1'}})
  page.setDefaultTimeout(9000)
  page.on('pageerror',err=>errors.push(err.message))
  page.on('request',req=>{
    const url=new URL(req.url())
    if(!['blob:','data:'].includes(url.protocol)&&url.origin!==host)errors.push('External origin '+url.origin)
    if(url.pathname==='/api/map')searches.push(url.pathname)
    if(url.pathname.startsWith('/map-roads/'))roads.push(url.pathname)
    requests.push(url.pathname)
  })
  await page.addInitScript(()=>{
    const counts=window.paintCounts={overlay:0,backdrop:0,dotted:0,crest:0}
    const proto=CanvasRenderingContext2D.prototype
    const clear=proto.clearRect,stroke=proto.stroke
    proto.clearRect=function(...args){
      // Masking a label also calls clearRect, sometimes with a larger
      // rectangle than the road itself. Only count full-surface clears.
      if(this.canvas.className==='roadTrace'&&args[2]===parseFloat(this.canvas.style.width)+2&&
          args[3]===parseFloat(this.canvas.style.height)+2)counts.overlay++
      if(this.canvas.id==='cityCanvas')counts.backdrop++
      return clear.apply(this,args)
    }
    proto.stroke=function(...args){
      if(this.canvas.className==='roadTrace'){
        if(this.getLineDash().length)counts.dotted++
        else if(!args.length)counts.crest++
      }
      return stroke.apply(this,args)
    }
  })
  const tap=selector=>mobile?page.locator(selector).tap():page.locator(selector).click()
  const paint=()=>page.evaluate(()=>paintCounts)
  const trace=page.locator('.roadTrace')
  const target=n=>'.areaOption[data-minutes="'+n+'"]'
  const selected=async(field,n)=>{
    await page.waitForFunction(([key,value])=>last.vicinity?.[key]===value&&
      !document.querySelector('#explorer').hasAttribute('aria-busy'),[field,n])
    await page.locator('.areaOption[data-'+field+'="'+n+'"][aria-pressed=true]').waitFor()
    assert.equal(await page.locator('.areaOption[aria-pressed=true]').count(),1)
    // The filter drawer clones this native control on small screens.
    // Its current option must track travel mode, including a return to City.
    const choice=await page.locator('#where').evaluate(el=>[el.value,el.selectedOptions[0]?.textContent])
    assert.equal(choice[0],'city')
    if(n)assert(choice[1].endsWith(' · '+n+(field==='minutes'?' min by car':' km')),choice[1])
    else assert.doesNotMatch(choice[1],/ · \d+ (?:min by car|km)$/)
    if(mobile)assert.equal(await page.evaluate(()=>sheetState()),'map')
    await page.waitForTimeout(730)
  }
  async function go(to=route){
    await page.goto(to,{waitUntil:'domcontentloaded'})
    await page.locator('.timeToggle').waitFor()
    if(mobile)await page.evaluate(()=>setSheet('map'))
  }
  async function town(label){
    const pin=await page.evaluate(word=>{
      const {x,y}=regional.snapshot(),b=regional.bounds()
      const projection=globeProjection(x,y,b.radius,b.x,b.y)
      const point=last.local.places.find(p=>p.name===word)
      const [u,v,z]=projection.at(point.lon,point.lat)
      return {id:point.id,x:u,y:v,visible:z>0&&document.elementFromPoint(u,v)?.id==='cityCanvas'}
    },label)
    assert(pin.visible,label+' should be inspectable')
    if(mobile&&name==='chromium'){
      const cdp=await page.context().newCDPSession(page)
      await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x:pin.x,y:pin.y}]})
      await page.waitForTimeout(515)
      await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]})
      await cdp.detach()
    }else await page.mouse.move(pin.x,pin.y)
    await page.waitForTimeout(275)
    return pin.id
  }
  // Use the live result page. On touch the job's qualifying town and
  // its distance must fit inside the card without a browser tooltip.
  async function inspectSample(){
    const sample=await page.locator('.citySample').evaluate(strip=>{
      const open=strip.querySelector('.sampleOpen')
      const next=strip.querySelector('.sampleNext')
      const trip=strip.querySelector('.sampleJourney')
      const seen=new Set()
      let visible=0
      // Up to six reachable town examples can supplement page one.
      while(!seen.has(open.title)&&seen.size<=last.cards.length+6){
        seen.add(open.title)
        if(!trip.hidden){
          const box=trip.getBoundingClientRect(),card=strip.getBoundingClientRect()
          const city=trip.firstElementChild.textContent,measure=trip.lastElementChild.textContent
          if(!city||!measure||!open.title.includes(city+' · '+measure)||
             !box.width||box.bottom>card.bottom||box.right>card.right||trip.scrollWidth>trip.clientWidth+1)
            throw Error('Travel estimate out of view or inconsistent with the posting')
          visible++
        }
        if(next.hidden)break
        next.click()
      }
      return visible
    })
    return sample
  }
  async function inspectBridge(byTime){
    await town('Oakland')
    const peek=page.locator('.townPeek')
    await peek.waitFor({state:'visible'})
    const detail=peek.locator('.townJourney')
    await detail.waitFor()
    const minutes='~[0-9]+ min by car',km='[0-9]+ km straight line'
    const pattern=new RegExp((byTime?[minutes,km]:[km,minutes]).join(' · '))
    assert.match(await detail.textContent(),pattern)
    assert.match(await peek.getAttribute('aria-label'),pattern)
    assert(await detail.evaluate(e=>e.scrollWidth<=e.clientWidth+1))
  }
  async function leaveTown(){
    if(mobile&&name==='chromium'){
      const close=page.locator('.townDismiss')
      if(await close.isVisible())await close.tap()
      else await page.evaluate(()=>regional.highlight(''))
    }else await page.mouse.move(15,35)
  }
  async function still(){
    // The animation must stop the overlay loop, not just freeze its phase.
    await page.waitForTimeout(280)
    const start=await paint()
    await page.waitForTimeout(360)
    assert.deepEqual(await paint(),start)
  }

  await go()
  await selected('minutes',30)
  const country=await page.locator('#where option[value="US"]').elementHandle()
  await trace.waitFor()
  // Overlay geometry may be ready while the camera is still flying.
  // Wait for the flight, label layout and local artwork to settle before
  // measuring idle animation. A continuously repainting map times out.
  await page.waitForFunction(()=>{
    const {backdrop,crest}=paintCounts
    if(window.lastBackground?.backdrop!==backdrop)window.lastBackground={backdrop,at:performance.now()}
    return crest>0&&performance.now()-window.lastBackground.at>350
  })
  // A muted speaker must not animate hidden paths. They used to cause a
  // document layout on every frame even when only a road was moving.
  assert.deepEqual(await page.evaluate(()=>document.getAnimations()
    .filter(a=>a.animationName==='soundBeat').map(a=>a.playState)),[])
  const start=await paint(),network=requests.length
  await page.waitForTimeout(890)
  const end=await paint()
  assert(end.crest>start.crest,'Expected a pulse on at least one route')
  assert(end.overlay>start.overlay&&end.overlay-start.overlay<=33,'Unexpected paint count '+(end.overlay-start.overlay))
  assert.equal(end.backdrop,start.backdrop,'Animation repainted the city map')
  assert.equal(requests.length,network,'Animation made a network request')
  assert.equal(roads.length,1)
  assert.match(roads[0],/^\/map-roads\/[a-f0-9]{24}$/)
  // Optional local trace. Wait for the one-time sound invitation to
  // finish. Run long enough to include the rest between two waves.
  if(process.argv.includes('--profile')){
    assert.equal(name,'chromium','The profile requires Chromium DevTools')
    const cdp=await page.context().newCDPSession(page)
    await cdp.send('Performance.enable')
    await page.waitForTimeout(3000)
    const metrics=async()=>{
      const {metrics}=await cdp.send('Performance.getMetrics')
      return Object.fromEntries(metrics.map(({name,value})=>[name,value]))
    }
    const a=await metrics(),from=await paint()
    await page.waitForTimeout(4300)
    const b=await metrics(),to=await paint()
    console.log('Stationary map',{
      seconds:(b.Timestamp-a.Timestamp).toFixed(2),
      layouts:b.LayoutCount-a.LayoutCount,
      taskMs:Math.round((b.TaskDuration-a.TaskDuration)*1000),
      overlayPaints:to.overlay-from.overlay,backdropPaints:to.backdrop-from.backdrop
    })
    assert.equal(to.backdrop,from.backdrop)
    assert(to.overlay>from.overlay)
    await cdp.detach()
  }
  const initialURL=page.url(),total=searches.length
  const box=await trace.boundingBox()
  await inspectBridge(true)
  assert((await trace.boundingBox()).height<box.height,'Inspection did not isolate the bridge')
  assert.equal(page.url(),initialURL)
  await leaveTown()
  await trace.waitFor()
  if(!mobile){
    for(const n of [45,60,0,45]){
      await page.locator(target(n)).hover()
      await page.waitForFunction(n=>document.querySelector('.areaOption[data-inspecting]')?.dataset.minutes===String(n),n)
      const hint=await page.locator('.areaPicker').getAttribute('data-hint')
      const total=await page.evaluate(n=>last.vicinity.driveTotals[n],n)
      const gain=total-await page.evaluate(()=>last.matches)
      assert(hint.startsWith(n?n+' min by car · ':'City only · '),hint)
      if(gain)assert(hint.endsWith('('+(gain>0?'+':'−')+Math.abs(gain).toLocaleString('en-US')+')'),hint)
      else if(total)assert.match(hint,/Same (job|[\d,]+ jobs)$/)
      await trace.waitFor({state:n?'visible':'hidden'})
      assert.equal(page.url(),initialURL)
      assert.equal(await page.locator(target(30)).getAttribute('aria-pressed'),'true')
    }
    await page.mouse.move(20,25)
    await trace.waitFor()
  }
  assert.equal(searches.length,total,'Hover or hold changed the query')
  assert.equal(roads.length,1,'Hover or hold reloaded a road')
  await tap(target(0))
  await selected('minutes',0)
  await trace.waitFor({state:'hidden'})
  if(!mobile){
    const cityOnly=page.url()
    await page.locator(target(30)).hover()
    await trace.waitFor()
    assert.equal(page.url(),cityOnly)
    await page.mouse.move(20,25)
    await trace.waitFor({state:'hidden'})
  }
  await tap(target(45))
  await selected('minutes',45)
  await trace.waitFor()
  const atTime=await inspectSample()
  await tap('.distanceToggle')
  await selected('radius',25)
  const atDistance=await inspectSample()
  console.log(name,size,'off-site job previews checked',{atTime,atDistance})
  const radiusURL=page.url(),radiusSearches=searches.length
  await inspectBridge(false)
  assert.equal(page.url(),radiusURL)
  assert.equal(searches.length,radiusSearches)
  await leaveTown()
  await tap('.timeToggle')
  await selected('minutes',45)
  await trace.waitFor()
  assert.equal(roads.length,1,'A limit change reloaded the road graph')
  assert(await country.evaluate(el=>el.isConnected),'Limit changes rebuilt the country list')
  if(process.argv.includes('--deferred')){
    await tap('.distanceToggle')
    await selected('radius',25)
    await tap('.areaOption[data-radius="100"]')
    await selected('radius',100)
    assert.equal(roads.length,1,'A radius alone should not fetch long drives')
    const before=await paint(),url=page.url(),total=searches.length
    await town('Santa Rosa')
    await page.waitForFunction(n=>paintCounts.crest>n,before.crest)
    assert.equal(roads.length,2,'Inspecting a longer drive should load its geometry once')
    assert.notEqual(roads[0],roads[1])
    await page.mouse.move(15,35)
    await page.evaluate(()=>regional.highlight(''))
    // Leaving the pin may restore the job strip's selected destination.
    // The second inspection must draw the real road from memory.
    await page.waitForTimeout(125)
    const previous=await paint()
    await town('Santa Rosa')
    await trace.waitFor()
    await page.waitForFunction(n=>paintCounts.crest>n,previous.crest)
    assert.equal((await paint()).dotted,previous.dotted,'Cached road fell back to a ruler')
    assert.equal(roads.length,2,'Repeated inspections should reuse the same data')
    assert.equal(searches.length,total)
    assert.equal(page.url(),url)
    await page.mouse.move(15,35)
    await page.evaluate(()=>regional.highlight(''))
    await tap('.timeToggle')
    await selected('minutes',45)
    await trace.waitFor()
    assert.equal(roads.length,2,'Time routes must remain ready after inspecting long drives')
    console.log(name,size,'long drives only fetched on inspection')
  }
  await page.emulateMedia({reducedMotion:'reduce'})
  await still()
  await trace.waitFor()
  assert.deepEqual(errors,[])
  console.log(name,size,'one geometry file for time limits, independent pulses, preview, City, switching and reduced motion OK',
    {overlayPaints:end.overlay-start.overlay,backdropPaints:end.backdrop-start.backdrop})

  if(process.argv.includes('--distance-only')){
    // The pinned catalog has no drive from Albacete inside one hour.
    // Yecla still has a verified road within the 100 km distance view.
    const before=roads.length
    await page.goto('about:blank')
    await page.goto(host+'/map#explore?country=ES&city=2522258&radius=100&view=jobs',{waitUntil:'domcontentloaded'})
    await page.waitForFunction(()=>last?.city?.id===2522258&&last.vicinity?.routes)
    if(mobile)await page.evaluate(()=>setSheet('map'))
    await selected('radius',100)
    assert(!await page.locator('.timeToggle').isVisible())
    assert.equal(await page.evaluate(()=>last.vicinity.driveTotals),undefined)
    const count=searches.length,url=page.url()
    await town('Yecla')
    const peek=page.locator('.townPeek')
    await peek.waitFor()
    await trace.waitFor()
    await page.waitForFunction(()=>document.querySelector('.townPeek .townJourney')?.textContent.includes('>60 min by car'))
    assert.match(await peek.getAttribute('aria-label'),/77 km straight line · >60 min by car/)
    assert(await peek.locator('.townJourney').evaluate(el=>el.scrollWidth<=el.clientWidth+1))
    assert.equal((await paint()).dotted,0)
    assert.equal(roads.length,before+1)
    assert.equal(searches.length,count)
    assert.equal(page.url(),url)
    await still()
    assert.deepEqual(errors,[])
    console.log(name,size,'long drive inspected without adding any time filters')
  }

  // Simulate a town omitted from the bounded preview list. The pin
  // should still explain the trip. Only an explicit click may focus it.
  {
    await page.goto('about:blank')
    const noExamples=async r=>{
      const response=await r.fetch()
      const data=await response.json()
      if(data.vicinity)data.vicinity.examples=[]
      await r.fulfill({response,json:data})
    }
    await page.route('**/api/map',noExamples)
    await go()
    await selected('minutes',30)
    await page.unroute('**/api/map',noExamples)
    const peek=page.locator('.cityOnlyPeek')
    const count=searches.length
    const id=await town('Oakland')
    await peek.waitFor({state:'visible'})
    assert.match(await peek.getAttribute('aria-label'),/^Explore jobs in Oakland · .+ · ~\d+ min by car/)
    assert.equal(searches.length,count)
    await tap('.cityOnlyPeek')
    await page.waitForFunction(id=>last?.city?.id===id&&!document.querySelector('#explorer').hasAttribute('aria-busy'),id)
    assert.equal(await page.evaluate(()=>last.city.name),'Oakland')
    if(mobile)assert.equal(await page.evaluate(()=>sheetState()),'map')
    assert.deepEqual(errors,[])
    console.log(name,size,'one tap focuses a town without a sample')
  }

  // Offline / corrupt geometry must never imply an invented drive. A warm
  // measurement in kilometres is allowed only after inspecting a single pin.
  if(!mobile){
    const successful=roads.length
    await page.route('**/map-roads/*',r=>r.fulfill({status:404}))
    await page.goto('about:blank')
    await go()
    await selected('minutes',30)
    await trace.waitFor({state:'attached'})
    await trace.waitFor({state:'hidden'})
    assert.equal(page.url(),initialURL)
    await tap('.distanceToggle')
    await selected('radius',25)
    await town('Oakland')
    await trace.waitFor()
    assert((await paint()).dotted>0)
    await still()
    assert.equal(roads.length,successful+1,'A failed file should not be retried on each frame')
    assert.deepEqual(errors,[])
    console.log(name,'missing geometry keeps the filters and only a static ruler in Distance')
  }
}finally{await browser.close()}
