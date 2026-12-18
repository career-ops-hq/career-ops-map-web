// Real browser checks against a loopback candidate. These exercise tap
// recognition and pointer input, not a physical iOS or Android display.
import assert from 'node:assert/strict'
import {chromium,webkit,firefox} from 'playwright-core'

const port=Number(process.env.MAP_TEST_PORT||3292)
assert(Number.isInteger(port)&&port>0&&port<65536)
const home='http://127.0.0.1:'+port+'/map'
const sizes=[
  ['chrome',360,712],['webkit',390,744],['webkit',820,1120],
  ['chrome',320,568],['firefox',1366,820],['chrome',1440,900]
]
// The world layer has a separate placement algorithm for a rotating globe
// and a flat mobile projection. In a short pan the positions should move
// with the map. A switch to the opposite side can move text by over 150px.
async function checkWorldPan(page,home){
  await page.goto(home+'#explore?view=jobs',{waitUntil:'load'})
  await page.waitForFunction(()=>typeof last!=='undefined'&&last?.matches>0&&selected()&&
    !document.querySelector('#explorer').hasAttribute('aria-busy'),null,{timeout:60000})
  await page.evaluate(async()=>{if(atlas.flat())setSheet('map');await document.fonts.ready})
  await page.waitForTimeout(720)
  const rect=await page.locator('#globeCanvas').boundingBox()
  const x=rect.x+rect.width*.51,y=rect.y+rect.height*.46
  const read=()=>page.evaluate(async()=>{
    const g=document.querySelector('#globeCanvas').getContext('2d')
    const names={},fill=g.fillText
    try{
      g.fillText=function(text,x,y,...rest){
        if(/^\p{L}/u.test(text))names[text]=[x,y]
        return fill.call(this,text,x,y,...rest)
      }
      atlas.highlight('')
      await new Promise(requestAnimationFrame)
    }finally{delete g.fillText}
    return {names,lon:atlas.snapshot().x}
  })
  const before=await read()
  let previous=before.names
  await page.mouse.move(x,y)
  await page.mouse.down()
  for(const [dx,dy] of [[6,0],[12,1],[6,0],[0,0],[-6,-1],[0,0]]){
    await page.mouse.move(x+dx,y+dy)
    const {names,lon}=await read()
    if(dx)assert.notEqual(lon,before.lon,'The world did not move')
    const common=Object.keys(names).filter(k=>previous[k])
    assert(common.length>=2,'Expected persistent country names')
    for(const k of common){
      const [a,b]=previous[k],[u,v]=names[k]
      assert(Math.hypot(u-a,v-b)<25,'Country label jumped at '+k)
    }
    previous=names
  }
  await page.mouse.up()
  await page.goto('about:blank')
}

// Observe the labels the browser actually paints. Subtract the projected
// city position from each baseline so a normal pan counts as zero drift.
// The French catalog has thousands of towns and used to replace labels
// several times when the pointer moved by as little as fourteen pixels.
async function checkLabelPan(page,home){
  await page.goto(home+'#explore?country=FR&view=jobs',{waitUntil:'load'})
  await page.waitForFunction(()=>{
    if(typeof regional==='undefined'||!regional.snapshot()||document.querySelector('#explorer').hasAttribute('aria-busy'))return false
    const pose=regional.snapshot()
    return state.country==='FR'&&pose.z===pose.base&&last.local?.places?.length
  },null,{timeout:60000})
  await page.evaluate(()=>document.fonts.ready.then(()=>true))
  const rect=await page.locator('#cityCanvas').boundingBox()
  const x=rect.x+rect.width*.5,y=rect.y+rect.height*.44
  const read=()=>page.evaluate(async()=>{
    const canvas=document.querySelector('#cityCanvas'),g=canvas.getContext('2d')
    const names=new Map()
    for(const city of last.local.places){
      // A repeated name does not identify a unique town.
      names.set(city.name,names.has(city.name)?null:city)
    }
    const labels={},fill=g.fillText
    try{
      g.fillText=function(text,x,y,...rest){
        if(names.get(text))labels[text]=[x,y]
        return fill.call(this,text,x,y,...rest)
      }
      regional.highlight(0)
      await new Promise(requestAnimationFrame)
    }finally{delete g.fillText}
    const box=canvas.getBoundingClientRect(),center=regional.bounds(),pose=regional.snapshot()
    const projection=globeProjection(pose.x,pose.y,center.radius,center.x-box.x,center.y-box.y)
    const result={}
    for(const [name,[x,y]] of Object.entries(labels)){
      const city=names.get(name),[px,py]=projection.at(city.lon,city.lat)
      result[city.id]={name,jobs:city.n,dx:x-px,dy:y-py,interior:x>45&&x<box.width-222&&y>110&&y<box.height-112}
    }
    return {lon:pose.x,labels:result}
  })
  const before=await read()
  const fixed=Object.entries(before.labels).filter(([,label])=>label.interior)
  assert(fixed.length>=2,'Expected central city labels in the French catalog')
  const check=(sample,expected=fixed)=>{
    for(const [id,p] of expected){
      const q=sample.labels[id]
      assert(q,'Lost '+p.name+' while panning')
      assert(Math.hypot(q.dx-p.dx,q.dy-p.dy)<.5,'Label changed sides for '+p.name)
    }
  }
  await page.mouse.move(x,y)
  await page.mouse.down()
  for(const [dx,dy] of [[6,0],[14,2],[-8,-5],[2,1]]){
    await page.mouse.move(x+dx,y+dy)
    const sample=await read()
    assert.notEqual(sample.lon,before.lon,'The pan did not reach the canvas')
    check(sample)
  }
  await page.mouse.up()
  await page.waitForTimeout(360)
  check(await read())

  // A larger reversal carries peripheral labels past the edge. Follow the
  // two busiest central cities through that crossing, and check every other
  // name that remains visible on consecutive frames against its own pin.
  const hubs=fixed.toSorted(([,a],[,b])=>b.jobs-a.jobs).slice(0,2)
  const path=[[0,0],[.115,.11],[.039,-.04],[-.032,.04],[.008,.072]]
  let lastSample=await read()
  await page.mouse.move(x,y)
  await page.mouse.down()
  for(let i=1;i<path.length;i++){
    const [sx,sy]=path[i-1],[tx,ty]=path[i]
    const fromLon=lastSample.lon
    for(let n=1;n<=15;n++){
      const u=n/15
      await page.mouse.move(x+(sx+(tx-sx)*u)*rect.width,y+(sy+(ty-sy)*u)*rect.height)
      const sample=await read()
      check(sample,hubs)
      for(const [id,p] of Object.entries(lastSample.labels)){
        const q=sample.labels[id]
        if(q&&p.interior&&q.interior){
          assert(Math.hypot(q.dx-p.dx,q.dy-p.dy)<=8,'Label jumped at '+p.name)
        }
      }
      lastSample=sample
    }
    assert.notEqual(lastSample.lon,fromLon,'The camera stalled on segment '+i)
  }
  await page.mouse.up()
  await page.waitForTimeout(360)
  check(await read(),hubs)
  await page.goto('about:blank')
}

async function exercise(browser,engine,width,height){
  const mobile=width<1000
  const page=await browser.newPage({viewport:{width,height},isMobile:mobile,
    hasTouch:mobile,deviceScaleFactor:mobile?2:1,locale:'es-ES',
    extraHTTPHeaders:{DNT:'1','Sec-GPC':'1'},serviceWorkers:'block'})
  const errors=[]
  // A cold catalog can take longer to load than an interaction. The
  // performance sweep measures frame times separately from this UI test.
  page.setDefaultNavigationTimeout(60000)
  page.setDefaultTimeout(12000)
  page.on('pageerror',err=>errors.push(err.message))
  page.on('response',resp=>{if(resp.status()>=400)errors.push([new URL(resp.url()).pathname,resp.status()])})
  const one=sel=>page.locator(sel).first()
  const tap=sel=>mobile?one(sel).tap():one(sel).click()
  const result=async()=>page.waitForFunction(()=>!document.querySelector('#panel').open&&!document.querySelector('#explorer').hasAttribute('aria-busy'))
  const checkBoxes=async()=>{
    await one('.islandViews.visible').waitFor()
    await page.waitForTimeout(300)
    const problems=await page.evaluate(()=>{
      const view=document.querySelector('.regional')
      const blocked=[...document.querySelectorAll('.trail,.credits,.planetTools,#neighbors button')].map(e=>e.getBoundingClientRect()).filter(b=>b.width&&b.height)
      const bounds=view.getBoundingClientRect(),problems=[]
      for(const card of view.querySelectorAll('.islandViews.visible .islandCard')){
        const box=card.getBoundingClientRect()
        if(box.left<bounds.left-1||box.right>bounds.right+1||box.top<bounds.top-1||box.bottom>bounds.bottom+1)problems.push('inset outside country')
        for(const other of blocked)if(box.left<other.right&&box.right>other.left&&box.top<other.bottom&&box.bottom>other.top)
          problems.push('inset covered '+card.title)
        const target=document.elementFromPoint(box.x+box.width/2,box.y+box.height/2)
        if(card.matches('button')&&!card.contains(target))problems.push('inset not tappable')
        blocked.push(box)
      }
      return problems
    })
    assert.deepEqual(problems,[])
    const names=await page.locator('.islandViews.visible .islandName').allTextContents()
    assert.deepEqual(names,['Canarias','Ceuta','Melilla'])
  }
  try{
    await checkWorldPan(page,home)
    if(engine==='webkit'&&width===390){
      // Pixel snapping changes which corners can accept a leader. At 1x,
      // South Africa used to move 154 px during this 12 px gesture.
      const narrow=await browser.newPage({viewport:{width,height},isMobile:true,hasTouch:true,deviceScaleFactor:1,
        extraHTTPHeaders:{DNT:'1','Sec-GPC':'1'},serviceWorkers:'block'})
      narrow.on('pageerror',err=>errors.push(err.message))
      try{await checkWorldPan(narrow,home)}finally{await narrow.close()}
    }
    if(!mobile)await checkLabelPan(page,home)
    await page.goto(home+'#explore?country=ES&view=jobs',{waitUntil:'load'})
    await one('.islandViews.visible').waitFor({timeout:60000})
    await checkBoxes()
    // A geographic pan is still a country view. Keep the original DOM
    // targets throughout the gesture, not only after returning to Home.
    const region=await one('#cityCanvas').boundingBox()
    const pose=()=>page.evaluate(()=>regional.snapshot())
    const beforePan=await pose()
    const x=region.x+region.width*.48,y=region.y+region.height*.46
    const pinned=await one('.islandViews.visible .islandCard').elementHandle()
    await page.mouse.move(x,y)
    await page.mouse.down()
    await page.mouse.move(x+region.width*.11,y-13,{steps:8})
    assert.notEqual((await pose()).x,beforePan.x)
    await checkBoxes()
    await page.mouse.up()
    await checkBoxes()
    if(!mobile){
      const pan=await pose()
      await page.mouse.wheel(0,-95)
      await page.waitForFunction(z=>regional.snapshot().z>z*1.03,pan.z)
      await checkBoxes()
    }
    assert(await pinned.evaluate(e=>e.isConnected&&e.closest('.islandViews').classList.contains('visible')))
    if(mobile){
      // A quick pair of taps should reach the map twice. Don't cancel a
      // second click or lock the accessibility zoom through viewport meta.
      assert(await page.evaluate(()=>!/(?:user-scalable\s*=\s*(?:no|0)|maximum-scale)/i.test(document.querySelector('meta[name=viewport]').content)))
      assert.equal(await one('#zoomIn').evaluate(e=>getComputedStyle(e).touchAction),'manipulation')
      const before=await page.evaluate(()=>{
        window.testTaps=0
        document.querySelector('#zoomIn').addEventListener('click',()=>window.testTaps++)
        return [regional.snapshot().z,visualViewport.scale]
      })
      const box=await one('#zoomIn').boundingBox()
      for(let i=0;i<2;i++)await page.touchscreen.tap(box.x+box.width/2,box.y+box.height/2)
      await page.waitForFunction(z=>regional.snapshot().z>z*1.03,before[0])
      assert.deepEqual(await page.evaluate(()=>[window.testTaps,visualViewport.scale]),[2,before[1]])
      await checkBoxes()
      // The four corners expand the map while keeping its current zoom.
      // Recenter is intentionally a separate command inside Map options.
      await tap('#moreMap')
      await tap('.mapChoices button:has-text("Recenter map")')
      await checkBoxes()
      await tap('#fitMap')
      await page.waitForFunction(()=>document.body.classList.contains('mapOnly'))
      await checkBoxes()
      if(engine==='chrome'){
        // Unlike a synthetic click, two independent contacts travel through
        // Chromium's gesture recognizer and pointer-capture machinery.
        const session=await page.context().newCDPSession(page)
        const box=await one('#cityCanvas').boundingBox()
        const x=box.x+box.width*.5,y=box.y+box.height*.44
        const pinch=(type,spread)=>session.send('Input.dispatchTouchEvent',{type,
          touchPoints:spread?[{x:x-spread,y,id:1},{x:x+spread,y,id:2}]:[]})
        const z=await page.evaluate(()=>regional.snapshot().z)
        await pinch('touchStart',22)
        for(const span of [25,29,33,38,44,50])await pinch('touchMove',span)
        await pinch('touchEnd',0)
        await session.detach()
        await page.waitForFunction(z=>regional.snapshot().z>z*1.3,z)
        assert.equal(await page.evaluate(()=>visualViewport.scale),before[1])
        await checkBoxes()
        await tap('#moreMap')
        await tap('.mapChoices button:has-text("Recenter map")')
        await checkBoxes()
      }
    }
    const canarias=one('.islandViews.visible .islandCard')
    if(await canarias.evaluate(e=>e.matches('button'))){
      await tap('.islandViews.visible .islandCard')
      if(await one('.islandCity').isVisible())await tap('.islandCity')
      await page.waitForFunction(()=>state.city&&last.city&&+state.city===+last.city.id)
      assert(await page.evaluate(()=>state.country==='ES'&&last.city.lat>=27&&last.city.lat<=30&&last.matches>0))
      if(mobile)assert(await page.evaluate(()=>document.body.classList.contains('mapOnly')))
      await one('.islandViews.visible').waitFor({state:'detached'})
      // Wait until the camera reaches the island. Clearing the city during
      // the approach could leave us looking at mainland Spain by accident.
      await page.waitForFunction(()=>{
        const p=regional.snapshot(),city=last.city
        return p&&city&&Math.abs(p.y-city.lat)<1&&Math.abs(p.x-city.lon)<1
      })
      const landed=await page.evaluate(async()=>{
        const pose=()=>{const {x,y,z}=regional.snapshot();return [x,y,z]}
        let p=pose(),steady=0
        for(let i=0;i<120&&steady<3;i++){
          await new Promise(requestAnimationFrame)
          const next=pose()
          steady=p.every((v,j)=>v===next[j])?steady+1:0
          p=next
        }
        return p
      })
      // Removing a city expands the list but keeps the local camera and
      // island pins. Only fitting the country should restore the insets.
      await tap('#countryHome')
      await page.waitForFunction(()=>state.country==='ES'&&!state.city&&!last.city)
      await one('#regionFit').waitFor()
      assert.equal(await one('#regionFit').getAttribute('aria-label'),'Fit country')
      assert.equal(await one('.islandViews.visible').count(),0)
      const {x,y,z}=await pose()
      assert.deepEqual([x,y,z],landed,'Leaving the island city moved the map')
      await tap('#regionFit')
      await checkBoxes()
    }

    // Clear intent before typing, even if the previous search contained
    // structured filters. Cancelling a switch must preserve the results.
    const snapshot=()=>page.evaluate(()=>JSON.stringify([location.href,last.matches,device.recent,device.saved]))
    const original=await snapshot()
    await tap('#find input')
    assert.equal(await one('.newQuery').getAttribute('aria-pressed'),'true')
    await one('.entityInput').fill('Nurse')
    await tap('.refineQuery')
    assert.match(await one('.entityRail').innerText(),/Spain/)
    if(mobile&&width<=390){
      // Emulate the visible area above a keyboard, including landscape.
      // Check the tap targets themselves, not just the panel's bounding box.
      for(const [w,h] of [[320,258],[844,215],[width,height]]){
        await page.setViewportSize({width:w,height:h})
        await page.waitForFunction(([w,h])=>{
          if(Math.abs(innerWidth-w)>1||Math.abs(innerHeight-h)>1)return false
          const panel=document.querySelector('#panel')
          if(panel.scrollWidth>panel.clientWidth+1)return false
          return ['#dismiss','.entityInput','.entitySubmit','.newQuery','.refineQuery'].every(sel=>{
            const el=document.querySelector(sel)
            if(!el)return false
            const r=el.getBoundingClientRect()
            return r.width>0&&r.height>0&&r.left>=-1&&r.top>=-1&&r.right<=w+1&&r.bottom<=h+1&&
              el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))
          })
        },[w,h])
      }
    }
    await tap('.newQuery')
    assert.equal(await one('.entityInput').inputValue(),'Nurse')
    await tap('#dismiss')
    await result()
    assert.equal(await snapshot(),original)
    for(const text of ['Data Engineer in Madrid','Nurse','Product Manager']){
      await tap('#find input')
      await one('.entityInput').fill(text)
      await one('.entityInput').press('Enter')
      await result()
      if(text==='Data Engineer in Madrid')assert(await page.evaluate(()=>state.country==='ES'&&state.city&&last.matches>0))
      else assert(await page.evaluate(q=>state.q===q&&!state.city&&!state.country&&!state.entities&&last.matches>0,text))
    }
    if(mobile)await tap('#listView')
    await tap('#items .result')
    await one('#panel.jobPanel .originalPosting').waitFor()
    assert.equal(await one('#panel').evaluate(e=>e.scrollWidth-e.clientWidth),0)
    const title=await one('#panelTitle').innerText()
    for(const control of ['.evaluateJob','.shareJob']){
      await tap(control)
      await one('#panelBack').waitFor()
      assert.equal(await page.locator('dialog[open]').count(),1)
      assert.equal(await page.locator('.shareJob').count(),0)
      await tap('#panelBack')
      assert.equal(await one('#panelTitle').innerText(),title)
      assert.equal(await page.evaluate(sel=>document.activeElement.matches(sel),control),true)
    }
    // A saved job is still the same posting. Compare document positions
    // inside the dialog even if Playwright scrolled the button into view.
    const actionLayout=()=>page.evaluate(()=>{
      const panel=document.querySelector('#panel')
      return [...panel.querySelectorAll('.postingActions > *, .jobAssessment')].map(e=>{
        const {x,y,width,height}=e.getBoundingClientRect()
        return [x,y+panel.scrollTop,width,height,e.scrollWidth-e.clientWidth]
      })
    })
    const initial=await actionLayout()
    assert.equal(initial.length,3)
    await tap('.addToComparison')
    assert.equal(await one('.shortlistCount').innerText(),'1')
    const saved=await actionLayout()
    assert.equal(saved.length,initial.length)
    for(const [i,row] of saved.entries()){
      assert(row[4]<=1)
      for(let j=0;j<4;j++)assert(Math.abs(row[j]-initial[i][j])<=1,JSON.stringify({initial,saved}))
    }
    await tap('.addToComparison.isShortlisted')
    await one('.shortlistPanel .copyComparison').waitFor()
    await tap('#panelBack')
    assert(await one('.addToComparison.isShortlisted').isVisible())
    assert(await page.evaluate(()=>document.activeElement.matches('.addToComparison')))
    await tap('.similarJobs summary')
    await one('.similarJobs[open] .similarJob, .similarJobs[open] .quiet').waitFor()
    assert.equal(await one('#panel').evaluate(e=>e.scrollWidth-e.clientWidth),0)
    // Vary the presentation of this real posting locally. A new catalog
    // should not have to contain a specific employer or location count.
    await page.evaluate(()=>{
      const sample=last.cards[0]
      const locations=Array.from({length:6},(_,i)=>({id:i+1,name:'Test city '+(i+1),lon:i+1,lat:40,country:'ES'}))
      detail({...sample,brand:null,logo:null,locations},undefined,false)
    })
    await one('.jobSource').waitFor()
    await tap('.jobMapPlaces summary')
    assert.equal(await page.locator('.jobMapPlaces[open] .locations button').count(),6)
    for(const control of ['.evaluateJob','.shareJob']){
      await tap(control)
      await tap('#panelBack')
      assert(await one('.jobMapPlaces[open] .locations').isVisible())
      assert.equal(await one('#panel').evaluate(e=>e.scrollWidth-e.clientWidth),0)
    }
    assert.deepEqual(errors,[])
  }finally{await page.close()}
}
let failed=false
for(const [engine,width,height] of sizes){
  if(process.env.ENGINE&&engine!==process.env.ENGINE)continue
  if(process.env.WIDTH&&width!==Number(process.env.WIDTH))continue
  const browser=await ({chrome:chromium,webkit,firefox})[engine].launch(engine==='chrome'?{channel:'chrome'}:{})
  try{await exercise(browser,engine,width,height);console.log(engine,width,height,'passed')}
  catch(err){console.error(engine,width,height,err);failed=true}
  finally{await browser.close()}
}
if(failed)process.exitCode=1
