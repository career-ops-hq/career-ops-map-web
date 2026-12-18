// Rotate through tablet, phone and split-view widths without recreating
// the page. The mobile breakpoint is tracked by a media query. Confirm
// that both sides of 1000px still allow the next tap and keep the city.
import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
const browser=process.argv[2]||'webkit'
const b=await createRequire(import.meta.url)('playwright-core')[browser].launch({headless:true,...(browser==='chromium'?{channel:process.env.CHROME_CHANNEL||'chrome'}:{})})
const host=new URL(process.env.CITY_HOST||'http://127.0.0.1:3323').origin,errors=[]
const [country='US',id='5391959']=process.argv.slice(3)
try{
  const c=await b.newContext({hasTouch:true,isMobile:browser!=='firefox',viewport:{width:820,height:1180},deviceScaleFactor:1.75,extraHTTPHeaders:{DNT:'1'}})
  const p=await c.newPage()
  c.on('response',r=>{if(r.status()>=400||new URL(r.url()).origin!==host)errors.push([r.status(),r.url().slice(0,100)])})
  p.on('pageerror',e=>errors.push(String(e)))
  p.setDefaultTimeout(5800)
  await p.goto(host+'/map#explore?country='+country+'&city='+id+'&drive=45&view=jobs',{waitUntil:'domcontentloaded'})
  await p.waitForFunction(()=>typeof last!=='undefined'&&last?.vicinity?.minutes===45)
  await p.evaluate(()=>setSheet('map'))
  await p.locator('.roadTrace').waitFor({state:'visible'})
  // Restoring a hash can measure the split sheet and immediately reopen
  // the full map in one frame. Its bitmap must match the final CSS box
  // even when the observer last reported exactly that same full size.
  await p.setViewportSize({width:390,height:844})
  await p.evaluate(()=>setSheet('map'))
  await p.waitForTimeout(500)
  const race=await p.evaluate(async()=>{
    const frame=()=>new Promise(resolve=>requestAnimationFrame(resolve))
    const c=document.querySelector('#cityCanvas')
    const read=()=>[c.clientWidth,c.clientHeight,c.width,c.height]
    await frame();await frame()
    const start=read()
    setSheet('split');regional.bounds(true)
    const split=read()
    setSheet('map')
    await frame();await frame();await frame()
    return {start,split,last:read()}
  })
  assert.notDeepEqual(race.start,race.split)
  assert.deepEqual(race.last,race.start)
  let n=45
  for(const [width,height]of [[820,1180],[1180,820],[999,762],[1000,762],[1366,800],[430,926],[926,430],[390,844],[1024,768]]){
    await p.setViewportSize({width,height})
    await p.waitForFunction(w=>atlas.flat()===(w<=999),width)
    await p.evaluate(()=>{if(atlas.flat())setSheet('map')})
    await p.waitForTimeout(540)
    n=n===45?60:45
    const option=p.locator('.areaOption[data-minutes="'+n+'"]')
    await option.tap()
    await p.waitForFunction(n=>last.vicinity.minutes===n,n)
    await p.waitForTimeout(750)
    const v=await p.evaluate(()=>({w:innerWidth,flat:atlas.flat(),id:last.city.id,limit:last.vicinity.minutes,overflow:document.documentElement.scrollWidth>innerWidth+2}))
    assert.equal(v.flat,width<1000)
    assert.equal(v.id,+id)
    assert.equal(v.limit,n)
    assert.equal(v.overflow,false)
  }
  // A short split sheet moves the zoom tools alongside the breadcrumb.
  // Exercise both button sets in one layout pass so we also check the
  // extra recenter action without having to drag a specific distance.
  for(const [width,height] of [[320,480],[375,540],[390,844],[412,890]]){
    await p.setViewportSize({width,height})
    await p.waitForFunction(()=>atlas.flat())
    await p.evaluate(()=>setSheet('split'))
    await p.locator('#mapDetail').waitFor({state:'visible'})
    await p.waitForFunction(short=>document.querySelector('.planetTools').classList.contains('shortMap')===short,height<=540)
    const groups=await p.evaluate(()=>{
      const fit=document.querySelector('#regionFit'),hidden=fit.hidden
      try{
        return [true,false].map(show=>{
          fit.hidden=!show
          const buttons=document.querySelectorAll('.planet .trail button,.planet .planetTools button')
          return [...buttons].flatMap(b=>{
            const {left,top,right,bottom,width,height}=b.getBoundingClientRect()
            if(!width||!height||getComputedStyle(b).visibility==='hidden')return []
            return [{id:b.id,left,top,right,bottom,width,height}]
          })
        })
      }finally{fit.hidden=hidden}
    })
    for(const buttons of groups){
      assert(buttons.some(b=>b.id==='mapDetail'))
      assert(buttons.some(b=>b.id==='clearCity'))
      for(const [i,a] of buttons.entries()){
        assert(a.width>=44&&a.height>=44&&a.left>=0&&a.right<=width,width+' hit area '+a.id)
        for(const b of buttons.slice(i+1)){
          assert(a.right<=b.left||b.right<=a.left||a.bottom<=b.top||b.bottom<=a.top,
            width+' overlap between '+a.id+' and '+b.id)
        }
      }
    }
  }
  if(browser==='chromium'){
    // High-contrast themes can suppress gradients. The map must not show
    // through the reader's system colours, even when the pulse is moving.
    await p.emulateMedia({forcedColors:'active'})
    const visible=await p.evaluate(()=>{
      const picker=document.querySelector('.areaPicker')
      const mode=picker.querySelector('.areaModes [aria-pressed=true]')
      const limit=picker.querySelector('.areaOption[aria-pressed=true]')
      return {
        surface:getComputedStyle(picker).backgroundColor,
        outlines:[mode,limit].map(el=>getComputedStyle(el).outlineStyle)
      }
    })
    assert.doesNotMatch(visible.surface,/transparent|rgba\(.+, 0\)$/)
    assert(visible.outlines.every(s=>s!=='none'))
  }
  assert.deepEqual(errors,[])
  console.log(browser,country,id,'rotation, split view, touch targets and city limits OK')
}finally{
  await b.close()
  if(errors.length)console.error(errors.slice(0,5))
}
