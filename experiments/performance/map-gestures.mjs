// Reproduce a dense regional pan and pinch without relying on pointer-event
// throughput over the DevTools transport. Run against a full local catalog.
// The separate touch-check.mjs exercises actual browser gesture recognition.
import assert from 'node:assert/strict'
import {chromium,webkit} from 'playwright-core'
import {frameSummary} from './frames.mjs'

const port=Number(process.env.MAP_TEST_PORT||3292)
const rate=Number(process.env.MAP_CPU_RATE||1)
const runs=Number(process.env.MAP_GESTURE_RUNS||1)
const safari=process.argv.includes('--webkit')
assert(Number.isInteger(port)&&port>0&&port<65536)
assert(Number.isFinite(rate)&&rate>=1&&rate<=20)
assert(Number.isInteger(runs)&&runs>=1&&runs<=10)
assert(!safari||rate===1,'CPU throttling is only available for Chromium')
const home='http://127.0.0.1:'+port+'/map'
const browser=safari?await webkit.launch():await chromium.launch({channel:'chrome'})

// This function runs inside the page. A separate blank document checks the
// host scheduler before and after each run. Keep rejected runs in the output.
async function measure({kind,duration,selector}){
  const ticks=[]
  const canvas=selector?document.querySelector(selector):null
  const camera=canvas?visibleMap():null
  const start=camera?.snapshot()
  const box=canvas?.getBoundingClientRect()
  let moved=false
  const send=(type,id,x,y)=>canvas.dispatchEvent(new PointerEvent(type,{
    bubbles:true,pointerType:'touch',pointerId:id,isPrimary:id===1,
    buttons:type==='pointerup'?0:1,button:0,
    clientX:box.left+box.width/2+x,clientY:box.top+box.height/2+y
  }))
  const pinch=kind==='pinch'
  if(canvas){
    // Synthetic events do not own a native pointer. Isolate this one DOM
    // element, only while the deterministic trajectory is playing.
    canvas.setPointerCapture=()=>{}
    send('pointerdown',1,pinch?-36:0,0)
    if(pinch)send('pointerdown',2,36,0)
  }
  try{
    while(true){
      const now=await new Promise(requestAnimationFrame)
      ticks.push(now)
      const t=Math.min(1,(now-ticks[0])/duration)
      if(canvas){
        if(pinch){
          const radius=36+66*Math.sin(t*Math.PI)**2
          send('pointermove',1,-radius,0)
          send('pointermove',2,radius,0)
        }else send('pointermove',1,box.width*.19*Math.sin(t*2*Math.PI),box.height*.08*Math.sin(t*3*Math.PI))
        const p=camera.snapshot()
        moved||=pinch?Math.abs(p.z-start.z)>.001:Math.abs(p.x-start.x)+Math.abs(p.y-start.y)>.001
      }
      if(t===1)break
    }
  }finally{
    if(canvas){
      send('pointerup',1,pinch?-36:0,0)
      if(pinch)send('pointerup',2,36,0)
      delete canvas.setPointerCapture
    }
  }
  return {ticks,moved,budget:typeof mapMotion==='object'?mapMotion.report():null}
}
try{
  for(let run=1;run<=runs;run++){
    const viewport={width:360,height:712}
    const page=await browser.newPage({viewport,isMobile:true,hasTouch:true,deviceScaleFactor:3,
      locale:'en-GB',reducedMotion:'no-preference',extraHTTPHeaders:{DNT:'1','Sec-GPC':'1'}})
    const errors=[]
    page.on('pageerror',err=>errors.push(err.message))
    if(rate!==1){
      const cdp=await page.context().newCDPSession(page)
      await cdp.send('Emulation.setCPUThrottlingRate',{rate})
    }
    const control=async()=>{
      await page.goto('about:blank')
      const sample=await page.evaluate(measure,{duration:900})
      // A suspended or severely throttled host can deliver just a single
      // interval. Keep the failed control visible instead of throwing, or
      // presenting a scheduling pause as the cost of rendering the map.
      return sample.ticks.length<3?null:frameSummary(sample)
    }
    const before=await control()
    const info={run,engine:safari?'webkit':'chrome',version:browser.version(),viewport,rate}
    const healthy=s=>s!=null&&s.meanRAF>=24&&s.p95ms<=1.55*s.p50ms&&s.worstMs<85
    if(!healthy(before)){
      await page.close()
      console.log(JSON.stringify({...info,stable:false,before,after:null,rows:[],reason:'Unstable blank page before gestures'}))
      continue
    }
    const rows=[]
    await page.goto(home+'#explore?view=jobs',{timeout:60000})
    await page.waitForFunction(()=>typeof last!=='undefined'&&last?.matches>0&&selected()&&
      !document.querySelector('#explorer').hasAttribute('aria-busy'))
    await page.evaluate(()=>{if(atlas.flat())setSheet('map')})
    await page.waitForTimeout(1400)
    for(const country of ['','ES','US']){
      if(country){
        await page.evaluate(code=>selectCountry(code),country)
        await page.waitForFunction(code=>state.country===code&&!document.querySelector('.regional').hidden&&
          !document.querySelector('#explorer').hasAttribute('aria-busy'),country)
        // Use the same settling interval for older reference builds
        // without inset maps and for the current candidate.
        await page.waitForTimeout(2100)
      }
      const selector=country?'#cityCanvas':'#globeCanvas'
      for(const kind of ['pan','pinch']){
        const sample=await page.evaluate(measure,{kind,duration:1750,selector})
        assert(sample.moved,kind+' did not move the '+(country||'world')+' camera')
        rows.push({country:country||'world',kind,...frameSummary(sample),budget:sample.budget})
        await page.waitForTimeout(300)
      }
      if(country){
        await page.evaluate(()=>regional.reset())
        await page.waitForTimeout(750)
      }
    }
    const after=await control()
    await page.close()
    // A simulator can lose CPU access mid-run. Compare the cadence of the
    // two controls rather than treating a busy workstation as a phone.
    const stable=healthy(after)&&Math.abs(after.meanRAF-before.meanRAF)<=Math.max(3,.08*before.meanRAF)
    console.log(JSON.stringify({...info,stable,before,after,rows}))
    assert.deepEqual(errors,[])
  }
}finally{await browser.close()}
