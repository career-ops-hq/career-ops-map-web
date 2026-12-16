// Run against the local demo or a local candidate. Each case starts with a
// clean browser context. Nothing is submitted to a deployment or translator.
// See BROWSER-TESTS.md for setup and what the device profiles actually test.
import {strict as assert} from 'node:assert'
import {mkdir} from 'node:fs/promises'
import {chromium,firefox,webkit} from 'playwright-core'

const port=Number(process.argv[2]||3211)
assert(Number.isInteger(port)&&port>0&&port<=65535,'Pass a local port')
const url='http://127.0.0.1:'+port+'/map'
const out=process.env.MAP_SCREENSHOTS
if(out)await mkdir(out,{recursive:true})
const profiles=[
  [320,568],[360,780],[369,668],[384,824],[412,892],[430,765],
  [956,440],[768,1024],[1194,760],[1440,900]
]

// Chrome Translate can insert inline elements, lengthen labels and replace
// placeholders. These are deterministic stress fixtures, not a translation
// service or a promise to reproduce a particular browser's Spanish wording.
function translateSheet(){
  const names={
    'Search the map':'Buscar en el mapa','Start exploring':'Empezar a explorar',
    'Data engineer':'Ingeniero de datos','Remote':'Remoto','Posted 7d':'Publicado hace 7 días',
    'Product manager':'Gerente de producto','Show jobs →':'Mostrar empleos →',
    'Job title':'Título del trabajo','Work mode':'Modo de trabajo',
    'Date posted':'Fecha de publicación','Skill in job title':'Habilidad en el título del trabajo'
  }
  document.documentElement.lang='es'
  const tree=document.createTreeWalker(document.querySelector('#contents'),NodeFilter.SHOW_TEXT)
  const texts=[]
  while(tree.nextNode())texts.push(tree.currentNode)
  for(const node of texts){
    const text=node.textContent.trim()
    if(!text)continue
    const outer=document.createElement('font')
    outer.style.verticalAlign='inherit'
    const inner=outer.cloneNode()
    inner.textContent=names[text]||(text.startsWith('Try ')?'Prueba con “Ingeniero de datos en Madrid” o “Santander”.':text)
    outer.append(inner)
    node.replaceWith(outer)
  }
  document.querySelector('.entityInput').placeholder='Escribe un puesto de trabajo o palabras clave.'
}

// Read the position relative to what is actually on screen. Checking only
// document.scrollWidth misses an offscreen fixed dialog after a horizontal pan.
function geometry(){
  const v=window.visualViewport
  const w=v.width,h=v.height,x=v.offsetLeft,y=v.offsetTop
  const problems=[]
  const rect=selector=>document.querySelector(selector)?.getBoundingClientRect()
  const check=(name,b,vertical=true)=>{
    if(!b?.width||b.left<x-1||b.right>x+w+1||
      (vertical&&(b.top<y-1||b.bottom>y+h+1)))problems.push([name,b?.x,b?.y,b?.width,b?.height])
  }
  for(const sel of ['#panel','#dismiss','.entityBar','.entityInput','.entityList','.entitySubmit']){
    check(sel,rect(sel))
  }
  for(const sel of ['#panelTitle','.entityOption','.entityMark','.entityAdd','.entityStatus','.keepKeywords']){
    const b=rect(sel)
    if(b?.width>1)check(sel,b,false)
  }
  const bar=rect('.entityBar'),close=rect('#dismiss')
  if(bar.top<close.bottom-1&&bar.bottom>close.top+1&&bar.right>close.left+1&&bar.left<close.right-1)
    problems.push('input overlaps close')
  if(rect('.entityList').bottom>rect('.entityFoot').top+1)problems.push('results overlap footer')
  if(rect('.entityInput').width<60)problems.push('input too narrow')
  return {w,h,x,y,problems}
}
async function inspect(page,tag){
  // Let both the viewport listener and the layout it schedules complete.
  await page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done()))))
  const result=await page.evaluate(geometry)
  if(out)await page.screenshot({path:out+'/'+tag+'.png',scale:'css'})
  assert.deepEqual(result.problems,[],tag+' '+JSON.stringify(result))
  return result
}

// Keyboard height and toolbar offsets vary independently of layout dimensions.
// Replay those events on the browser's own EventTarget in a disposable page.
async function keyboard(page,tag,width,height){
  await page.evaluate(({width,height})=>{
    const v=window.visualViewport
    for(const [key,value] of Object.entries({width:width-24,height,offsetLeft:20,offsetTop:19}))
      Object.defineProperty(v,key,{value,configurable:true})
    v.dispatchEvent(new Event('resize'))
    v.dispatchEvent(new Event('scroll'))
  },{width,height})
  await inspect(page,tag+'-keyboard')
  await page.evaluate(()=>{
    const v=window.visualViewport
    for(const key of ['width','height','offsetLeft','offsetTop'])delete v[key]
    v.dispatchEvent(new Event('resize'))
  })
  await inspect(page,tag+'-restored')
}

// In Chromium test the compositor's real (fractional) zoom and offset too.
// Pan a full-layout-width probe, independent of how wide the fixed dialog is.
async function pan(page,tag){
  const cdp=await page.context().newCDPSession(page)
  await cdp.send('Emulation.setPageScaleFactor',{pageScaleFactor:1.25})
  await page.evaluate(()=>{
    const edge=document.createElement('span')
    edge.style.cssText='position:fixed;inset:0 auto auto 0;width:100vw;height:20px;pointer-events:none'
    document.body.append(edge)
    edge.scrollIntoView({block:'nearest',inline:'end'})
    edge.remove()
  })
  await page.waitForFunction(()=>visualViewport.offsetLeft>80)
  await inspect(page,tag+'-panned')
  await cdp.send('Emulation.setPageScaleFactor',{pageScaleFactor:1})
  await page.waitForFunction(()=>visualViewport.offsetLeft===0)
  await cdp.detach()
}
// Test the shared orange action at the start of the transition. A screenshot
// after hover settles misses a frame with no gradient and a transparent fill.
async function checkHover(page){
  const button=page.locator('#heroForm .primary')
  const paint=()=>button.evaluate(el=>{
    const {backgroundColor,backgroundImage}=getComputedStyle(el)
    return {fill:backgroundColor,image:backgroundImage}
  })
  const before=await paint()
  assert.match(before.fill,/^rgb\(/,'The resting action needs an opaque fill')
  await button.hover()
  const during=await paint()
  assert.match(during.fill,/^rgb\(/,'The hover cannot expose the dark canvas')
  assert.equal(during.image,before.image,'Keep the gradient when the pointer enters')
  await page.mouse.move(2,2)
  assert.equal((await paint()).image,before.image)
}

// Type after the opening gesture, before any screenshot or fill() can
// change focus. Every keystroke must leave the underlying country intact.
async function checkCountry(page,tap,tag){
  const current=page.locator('#countryChoice')
  await page.evaluate(()=>document.querySelector('#city').scrollIntoView({block:'center',behavior:'instant'}))
  const sheet=await page.locator('.countryTrigger').isVisible()
  const trigger=sheet?'.countryTrigger':'#countryInput'
  const field=page.locator(sheet?'#panel .countryField':'#countryInput')
  const list=page.locator('#countryResults')
  const previous=await current.inputValue()
  await tap(trigger)
  await list.waitFor()
  assert(await field.evaluate(e=>document.activeElement===e),tag+' country focus')
  await page.keyboard.type('reino un')
  assert.equal(await field.inputValue(),'reino un')
  assert.equal(await field.getAttribute('aria-activedescendant'),'market-GB')
  assert.equal(await current.inputValue(),previous)
  const bounds=await list.evaluate(el=>{
    const r=el.getBoundingClientRect()
    return [r.left>=-1,r.right<=innerWidth+1,r.top>=-1,r.bottom<=innerHeight+1,r.height>=40,el.scrollWidth<=el.clientWidth+1]
  })
  assert(bounds.every(Boolean),tag+' country list '+bounds)
  await field.press('Escape')
  await list.waitFor({state:'detached'})
  assert.equal(await current.inputValue(),previous)
  await tap(trigger)
  await field.fill('xyzxyz')
  await field.press('Enter')
  assert.equal(await field.getAttribute('aria-activedescendant'),null)
  assert.equal(await current.inputValue(),previous)
  await field.fill('un')
  await field.press('ArrowDown')
  const id=await field.getAttribute('aria-activedescendant')
  assert(id?.startsWith('market-'))
  await field.press('Enter')
  await list.waitFor({state:'detached'})
  assert.equal(await current.inputValue(),id.slice(7))
  await tap(trigger)
  await field.fill('España')
  await tap('#market-ES')
  await list.waitFor({state:'detached'})
  assert.equal(await current.inputValue(),'ES')
  assert.equal(await page.locator('#panel.countryPanel').count(),0)
}

// Select two local examples without writing to the system clipboard. Opening
// the instructions used to put the last row in front of the copy button.
async function checkShortlist(page,tap,tag,width){
  await page.addInitScript(()=>{
    if(location.pathname!=='/map')return
    const jobs=['Data Scientist','Staff Product Manager (Customer Agent Team)'].map((title,i)=>({
      title,url:'https://example.org/jobs/'+i,company:'Demo '+(i+1),location:'London',geo:'GB',
      locations:[{id:2643743,name:'London',country:'GB',lat:51.51,lon:-.13}]
    }))
    localStorage.setItem('career-ops.map.selection.v1',JSON.stringify({version:1,jobs}))
    Object.defineProperty(navigator,'clipboard',{value:{writeText:async text=>{window.copiedBrief=text}}})
  })
  // Make a new document rather than navigating within the current story.
  await page.goto('about:blank')
  await page.goto(url+'#explore?view=jobs')
  await page.locator('body.exploring').waitFor({state:'attached'})
  if(width<1000){
    await tap('#moreMap')
    const bounds=await page.locator('#panel:has(.mapChoices)').evaluate(el=>{
      const buttons=[...el.querySelectorAll('.mapChoices button')]
      return [el.scrollWidth<=el.clientWidth+1,buttons.every(b=>b.getBoundingClientRect().height>=44),
        el.querySelector('.hasJobs small')?.textContent==='2']
    })
    assert(bounds.every(Boolean),tag+' map options '+bounds)
    await tap('.mapChoices .hasJobs')
  }else await tap('#selectionButton')
  await page.locator('.chosenJobs li').nth(1).waitFor({state:'attached'})
  await tap('.comparisonText summary')
  await tap('.copyComparison')
  await page.waitForFunction(()=>window.copiedBrief?.includes('https://example.org/jobs/1'))
  const bounds=await page.locator('.shortlistPanel').evaluate(el=>{
    const rect=name=>el.querySelector(name).getBoundingClientRect()
    return [rect('.chosenJobs').bottom<=rect('.takeToCareer').top+1,
      rect('.takeToCareer').bottom<=rect('.comparisonText').top+1,
      el.scrollWidth<=el.clientWidth+1]
  })
  assert(bounds.every(Boolean),tag+' shortlist overlap '+bounds)
  // Closing the brief can leave the composited globe at its former size
  // on iOS. Force the old height and check that the caption owns the hit.
  await tap('.comparisonText summary')
  const caption=page.locator('.selectedPlaces')
  await caption.evaluate(el=>el.scrollIntoView({block:'center',behavior:'instant'}))
  const clear=await caption.evaluate(async el=>{
    const canvas=el.parentElement.querySelector('.selectedGlobe')
    canvas.style.cssText='height:calc(100% + 32px);transform:translateZ(0)'
    await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))
    const {left,width,top}=el.getBoundingClientRect()
    const hit=[.2,.5,.8].every(x=>el.contains(document.elementFromPoint(left+width*x,top+9)))
    canvas.style.cssText=''
    return hit
  })
  assert(clear,tag+' globe overlaps the location caption')
  await tap('#dismiss')
}

// The agent modal can open from the story, mobile menu or job explorer.
// Each device uses the same content and only one scrollable sheet.
async function checkAgent(page,tap,tag){
  await page.evaluate(()=>document.querySelector('.footnote [data-agent]').click())
  const panel=page.locator('#panel.agentPanel')
  await panel.waitFor({state:'visible'})
  const client='.agentChoice[data-client="perplexity"]'
  await page.locator(client).evaluate(el=>el.scrollIntoView({block:'center',behavior:'instant'}))
  await tap(client)
  await page.locator(client+'[aria-pressed=true]').waitFor()
  assert.equal(await panel.locator('.agentChoice[aria-pressed=true]').count(),1)
  assert.match(await panel.locator('.agentSetup code').first().textContent(),/mcp\.career-ops\.org\/mcp/)
  const bounds=await panel.evaluate(el=>{
    const rect=el.getBoundingClientRect()
    const close=el.querySelector('#dismiss')
    const box=close.getBoundingClientRect()
    return [
      rect.top>=-1&&rect.bottom<=innerHeight+1,
      el.scrollWidth<=el.clientWidth+1,
      close.contains(document.elementFromPoint(box.x+box.width/2,box.y+box.height/2)),
      [...el.querySelectorAll('.agentChoice')].every(button=>button.offsetHeight>=44)
    ]
  })
  assert(bounds.every(Boolean),tag+' agent sheet '+bounds)
  await tap('#dismiss')
  await panel.waitFor({state:'hidden'})
}

async function run(browser,id,width,height,tag,zoom){
  const touch=width<1200
  const context=await browser.newContext({
    viewport:{width,height},locale:'es-ES',hasTouch:touch,deviceScaleFactor:touch?2:1,
    // Firefox on desktop supports touch events and narrow viewports but
    // Playwright's isMobile and Chromium's CDP emulation do not apply.
    isMobile:touch&&id!=='firefox',extraHTTPHeaders:{DNT:'1','Sec-GPC':'1'}
  })
  try{
    const page=await context.newPage()
    page.setDefaultTimeout(10000)
    const errors=[]
    page.on('pageerror',err=>errors.push(err.message))
    await page.goto(url)
    await page.waitForFunction(()=>document.querySelector('#heroOptions')?.hidden===false)
    await page.evaluate(()=>document.fonts.ready.then(()=>true))
    // Links inherit text-shadow; native buttons generally do not.
    assert.equal(await page.locator('#shared .primary').evaluate(el=>getComputedStyle(el).textShadow),'none')
    if(!touch)await checkHover(page)
    const tap=selector=>page.locator(selector)[touch?'tap':'click']()
    await tap('#heroForm input')
    await page.locator('.entityOption').first().waitFor({state:'visible'})
    await page.evaluate(()=>Promise.all(document.querySelector('#panel').getAnimations().map(a=>a.finished)))
    await inspect(page,tag)
    await page.evaluate(translateSheet)
    await inspect(page,tag+'-es')
    if(zoom)await pan(page,tag)
    else if(width<1000)await keyboard(page,tag,width,height<500?245:385)
    // Verify a real edit and dismissal after restoring the native viewport.
    const input=page.locator('.entityInput')
    await input.fill('data')
    await page.locator('.keepKeywords').waitFor({state:'visible'})
    await inspect(page,tag+'-typed')
    await tap('#dismiss')
    await page.locator('#panel').waitFor({state:'hidden'})
    await checkCountry(page,tap,tag)
    if(!zoom){
      await checkAgent(page,tap,tag)
      await checkShortlist(page,tap,tag,width)
    }
    assert.deepEqual(errors,[])
  }finally{await context.close()}
}

const engines={chromium,firefox,webkit}
const results=[]
for(const id of process.env.MAP_ENGINES?.split(',')||Object.keys(engines)){
  const engine=engines[id]
  const channel=id==='chromium'?process.env.MAP_CHROME_CHANNEL:undefined
  const browser=await engine.launch({channel})
  try{
    console.log(id,browser.version())
    const sizes=id==='chromium'?[...profiles,[464,835,true]]:profiles
    for(const [w,h,zoom] of sizes){
      const tag=id+'-'+w+'x'+h
      try{
        await run(browser,id,w,h,tag,zoom)
        console.log('PASS',tag)
        results.push(true)
      }catch(err){
        console.error('FAIL',tag,err.message.slice(0,420))
        results.push(false)
      }
    }
  }finally{await browser.close()}
}
console.log(results.filter(Boolean).length+'/'+results.length,'profiles passed')
if(results.includes(false))process.exitCode=1
