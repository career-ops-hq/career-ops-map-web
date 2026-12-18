// Optional browser regression for short pans on a prepared driving map.
// Observe the text the canvas actually paints. Avoid a dependency on private
// layout objects or on a specific ordering of employers in the catalog.
import assert from 'node:assert/strict'
import {createRequire} from 'node:module'

const drivers=createRequire(import.meta.url)('playwright-core')
const host=new URL(process.env.CITY_HOST||'http://127.0.0.1:3323').origin
const [name='chromium',size='mobile',...args]=process.argv.slice(2)
const places=args.filter(arg=>arg!=='--axes')
const drags=args.includes('--axes')?[[1,.25],[-1,-.25],[.18,-1],[.18,1]]:[[1,.25]]
const mobile=size==='mobile'
const driver=drivers[name]
const browser=await driver.launch({headless:true,...(name==='chromium'?{channel:process.env.CHROME_CHANNEL||'chrome'}:{})})
const errors=[]
try{
  const page=await browser.newPage({viewport:mobile?{width:360,height:720}:{width:1600,height:950},
    deviceScaleFactor:mobile?2:1,isMobile:mobile&&name!=='firefox',hasTouch:mobile,
    reducedMotion:'reduce',serviceWorkers:'block',extraHTTPHeaders:{DNT:'1'}})
  page.setDefaultTimeout(9500)
  page.on('pageerror',e=>errors.push(e.message))
  await page.addInitScript(()=>{
    const proto=CanvasRenderingContext2D.prototype
    const reset=proto.clearRect,fill=proto.fillText
    const labels=new WeakMap()
    proto.clearRect=function(...args){
      // If the last caption disappears, the old text must not make
      // the next assertion pass. Only reset the canvas that painted it.
      if(window.drivingLabels&&labels.get(this)?.tags===window.drivingLabels)window.drivingLabels=[]
      labels.delete(this)
      return reset.apply(this,args)
    }
    proto.fillText=function(text,x,y,...args){
      let batch=labels.get(this)
      if(!batch){batch={tags:[]};labels.set(this,batch)}
      // Hovering a pin also paints a journey on the visible canvas. Only
      // the labelled basemap layer follows a pan. Comparing the hover
      // card with a moving label would report a false position change.
      if(this.canvas.id!=='cityCanvas'&&batch.last&&/^(?:~\d+ min|<?\d+ km) · /.test(text)){
        batch.tags.push(batch.last)
        window.drivingLabels=batch.tags
      }
      batch.last={text,x,y}
      return fill.call(this,text,x,y,...args)
    }
  })
  for(const sample of places.length?places:['US/5391959/45']){
    const [country,city,value]=sample.split('/')
    const driving=['30','45','60'].includes(value)
    assert(driving||['25','50','100'].includes(value),'Choose a valid drive time or distance')
    const target=new URLSearchParams({country,city,[driving?'drive':'radius']:value,view:'jobs'})
    await page.goto(host+'/map#explore?'+target,{waitUntil:'domcontentloaded'})
    await page.locator('.timeToggle').waitFor()
    if(mobile)await page.evaluate(()=>setSheet('map'))
    if(driving)await page.locator('.roadTrace').waitFor()
    await page.evaluate(()=>document.fonts.ready)
    await page.waitForTimeout(500)
    const snapshot=()=>page.evaluate(()=>{
      const camera=regional.snapshot(),b=regional.bounds()
      const origin=globeProjection(camera.x,camera.y,b.radius,b.x,b.y).at(last.city.lon,last.city.lat)
      return {labels:window.drivingLabels,origin:origin.slice(0,2)}
    })
    const url=page.url()
    const before=await snapshot()
    assert(before.labels?.length,'Missing town labels for '+sample)
    const box=await page.locator('#cityCanvas').boundingBox()
    const x=box.x+box.width*.58,y=box.y+box.height*.38
    assert.equal(await page.evaluate(([x,y])=>document.elementFromPoint(x,y)?.id,[x,y]),'cityCanvas')
    await page.mouse.move(x,y)
    let moved=0
    // A small drag should keep the same names. Labels next to the edge
    // can remain clamped while their markers move with the map.
    for(const [dx,dy] of drags){
      await page.mouse.down()
      let lastFrame=await snapshot()
      for(const delta of [9,13,17,13,9,4,0]){
        await page.mouse.move(x+delta*dx,y+delta*dy)
        await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))))
        const next=await snapshot()
        moved=Math.max(moved,Math.hypot(next.origin[0]-before.origin[0],next.origin[1]-before.origin[1]))
        assert.deepEqual(next.labels.map(t=>t.text),before.labels.map(t=>t.text),sample+' changed tags while panning '+dx+','+dy)
        for(const [i,t] of next.labels.entries()){
          const p=lastFrame.labels[i]
          assert(Math.hypot(t.x-p.x,t.y-p.y)<19,sample+' jumped at '+t.text)
        }
        lastFrame=next
      }
      await page.mouse.up()
      if(drags.length>1)await page.waitForTimeout(300)
    }
    assert(moved>7,'Pan did not move the map')
    assert.equal(page.url(),url)
    console.log(name,size,sample,before.labels.length,'stable labels')
  }
  assert.deepEqual(errors,[])
}finally{
  await browser.close()
}
