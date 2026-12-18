// Optional browser checks for the private preview. Use an isolated browser
// session and a local catalog. Never write to the operator's profile.
import assert from 'node:assert/strict'
import {createRequire} from 'node:module'

const {chromium,webkit,firefox}=createRequire(import.meta.url)('playwright-core')
const host=new URL(process.env.CITY_HOST||'http://127.0.0.1:3323').origin
const [name='chromium',size='desktop']=process.argv.slice(2)
const mobile=size==='mobile'
const driver={chromium,webkit,firefox}[name]
const browser=await driver.launch({headless:true,...(driver===chromium?{channel:process.env.CHROME_CHANNEL||'chrome'}:{})})

try{
  const page=await browser.newPage({
    viewport:mobile?{width:390,height:812}:{width:1400,height:890},
    isMobile:mobile&&driver!==firefox,hasTouch:mobile,deviceScaleFactor:mobile?2:1,
    reducedMotion:'reduce',serviceWorkers:'block',extraHTTPHeaders:{DNT:'1','Sec-GPC':'1'}
  })
  page.setDefaultTimeout(7500)
  const errors=[],requests=[]
  page.on('pageerror',e=>errors.push(e.message))
  page.on('response',response=>{
    if(response.status()===429||response.status()>=500)console.warn('HTTP',response.status(),new URL(response.url()).pathname,
      'Retry-After',response.headers()['retry-after']||'none')
  })
  page.on('request',req=>{
    const url=new URL(req.url())
    if(url.protocol!=='data:'&&url.protocol!=='blob:'&&url.origin!==host)errors.push('External request to '+url.origin)
    if(url.pathname==='/api/map'||url.pathname.startsWith('/map-commute/'))requests.push(url.pathname)
  })
  const press=selector=>mobile?page.locator(selector).tap():page.locator(selector).click()
  const wait=check=>page.waitForFunction(check)
  const settle=async (field,value)=>{
    await page.waitForFunction(([key,n])=>last.vicinity?.[key]===n&&
      !document.querySelector('#explorer').hasAttribute('aria-busy'),[field,value])
    const data=await page.evaluate(()=>({
      city:last.city.name,ids:last.cards.map(c=>c.id),n:last.matches,
      results:[...document.querySelectorAll('#resultPane [id^="posting-"]')].map(b=>b.id.slice(8)),
      minutes:last.vicinity.minutes,km:last.vicinity.radius
    }))
    assert.equal(data.city,'Madrid')
    assert.deepEqual(data.results,data.ids.map(String))
    assert(!data.km||!data.minutes)
    if(mobile)assert.equal(await page.evaluate(()=>sheetState()),'map')
    return data
  }
  const choose=async(field,n)=>{
    await press('.areaOption[data-'+field+'="'+n+'"]')
    return settle(field,n)
  }
  const checkLocation=async()=>{
    assert.equal(page.url(),start)
    assert.equal(await page.evaluate(()=>last.city.name),'Madrid')
  }
  const route=host+'/map#explore?entities='+encodeURIComponent(JSON.stringify([['role','Data engineer']])).replace('%20','+')+'&city=3117735&country=ES&view=jobs'
  await page.goto(route,{waitUntil:'domcontentloaded'})
  await page.locator('.timeToggle').waitFor()
  await wait(()=>!!regional.snapshot()&&!document.querySelector('.areaCard').hidden)
  if(mobile)await press('#fitMap')
  await page.locator('.sampleOpen').waitFor()
  const start=page.url()
  const searchCount=requests.length
  const first=await page.locator('.sampleOpen').getAttribute('title')
  await press('.sampleNext')
  assert.notEqual(await page.locator('.sampleOpen').getAttribute('title'),first)
  await checkLocation()
  const initial=await settle('radius',0)
  const totals=await page.evaluate(()=>last.vicinity.driveTotals)
  await press('.timeToggle')
  const halfHour=await settle('minutes',30)
  const counts=await page.locator('.areaOption small').allTextContents()
  assert.equal(halfHour.n,totals[30])
  assert.deepEqual(counts.slice(2),[45,60].map(n=>{
    const added=totals[n]-halfHour.n
    return added?'+'+added.toLocaleString('en-US'):totals[n]===1?'Same job':totals[n]?'Same jobs':'0 jobs'
  }))
  assert.equal(requests.length,searchCount+1,'Switching units applies exactly one search')
  assert.equal(await page.locator('.areaOption[aria-pressed=true]').getAttribute('data-minutes'),'30')
  assert(page.url().includes('drive=30'))
  await press('.areaHelp')
  assert(await page.locator('.areaNotes').isVisible())
  assert.match(await page.locator('.areaNotes').innerText(),/between town centres/)
  const summary=await page.locator('.areaComparison').innerText()
  assert.match(summary,/km/)
  assert(await page.locator('.distanceToggle').getAttribute('aria-description'))
  assert.equal(await page.locator('.timeToggle').getAttribute('aria-description'),null)
  assert(await page.locator('.areaNotes').evaluate(notes=>{
    const b=notes.getBoundingClientRect()
    // Both the help and the map toolbar can be visible in landscape.
    // Test actual hit targets to catch overlays on top of the text.
    if(b.top<0||b.left<0||b.bottom>innerHeight||b.right>innerWidth)return false
    for(let y=b.top+12;y<b.bottom-12;y+=18){
      for(const x of [b.left+20,b.right-20])
        if(!notes.contains(document.elementFromPoint(x,y)))return false
    }
    return true
  }),'Help is covered by map controls')
  await page.keyboard.press('Escape')
  await page.locator('.areaNotes').waitFor({state:'hidden'})
  for(const time of [60,45]){
    const result=await choose('minutes',time)
    assert.equal(result.n,totals[time])
    assert.equal(result.km,0)
    assert.equal(new URLSearchParams(page.url().split('?')[1]).get('drive'),String(time))
    assert.equal(await page.locator('.areaOption[aria-pressed=true]').getAttribute('data-minutes'),String(time))
  }
  await page.locator('.sampleOpen').waitFor()
  const title=await page.locator('.sampleOpen .sampleTitle').innerText()
  await press('.sampleOpen')
  await page.locator('dialog[open]').waitFor()
  assert((await page.locator('dialog[open]').innerText()).includes(title))
  await press('.addToComparison')
  await wait(()=>shortlist.count===1)
  await press('#dismiss')
  await wait(()=>!document.querySelector('dialog[open]'))
  const drive45=page.url()
  assert(drive45.includes('drive=45'))
  const selected=await settle('minutes',45)
  // A stored area should be distinguishable from the same city and role
  // with a different limit, including on the phone's overflow menu.
  if(mobile){
    await press('#moreMap')
    await press('dialog[open] button:has-text("Save search")')
  }else await press('#bookmark')
  await page.getByText('Search saved',{exact:true}).waitFor()
  assert.match(await page.locator('dialog[open]').innerText(),/Madrid.*45 min by car/)
  await press('#dismiss')
  await press('.distanceToggle')
  const km=await settle('radius',25)
  assert.equal(await page.locator('.areaOption[aria-pressed=true]').getAttribute('data-radius'),'25')
  assert.equal(km.n,await page.evaluate(()=>last.vicinity.totals[25]))
  assert(page.url().includes('radius=25')&&!page.url().includes('drive='))
  assert.equal(km.minutes,0)
  await page.goBack()
  await page.waitForFunction(()=>last.vicinity?.minutes===45)
  if(mobile&&!(await page.evaluate(()=>sheetState()==='map')))await press('#fitMap')
  assert.deepEqual(await settle('minutes',45),selected)
  assert.equal(page.url(),drive45)
  assert.equal(await page.evaluate(()=>shortlist.count),1)
  await press('.distanceToggle')
  await settle('radius',25)
  const wide=await choose('radius',100)
  await press('.timeToggle')
  assert.deepEqual(await settle('minutes',45),selected)
  await press('.distanceToggle')
  assert.deepEqual(await settle('radius',100),wide)
  await press('.timeToggle')
  assert.deepEqual(await settle('minutes',45),selected)
  console.log(name,size,'unit defaults, last limits, results, shortlist and history OK')

  await page.reload({waitUntil:'domcontentloaded'})
  await page.locator('.timeToggle').waitFor()
  if(mobile){
    if(!(await page.evaluate(()=>sheetState()==='map')))await press('#fitMap')
    await settle('minutes',45)
    await press('#fitMap')
    await wait(()=>sheetState()==='split')
    await press('.distanceToggle')
    await wait(()=>last.vicinity?.radius===25)
    assert.equal(await page.evaluate(()=>sheetState()),'split')
    assert(page.url().includes('radius=25'))
    await press('.timeToggle')
    await wait(()=>last.vicinity?.minutes===45)
    assert.equal(page.url(),drive45)
    await press('#fitMap')
  }
  assert.deepEqual(await settle('minutes',45),selected)
  assert.equal(await page.locator('.timeToggle').getAttribute('aria-pressed'),'true')
  assert.equal(await page.locator('.areaOption[aria-pressed=true]').getAttribute('data-minutes'),'45')
  assert.deepEqual(await choose('minutes',0),initial)
  await checkLocation()
  assert.equal(await page.evaluate(()=>shortlist.count),1)
  if(mobile){
    await press('#moreMap')
    await press('dialog[open] button:has-text("Saved searches")')
  }else await press('#library')
  assert.match(await page.locator('.savedRow h3').innerText(),/Madrid.*45 min by car/)
  await press('.savedRow button:has-text("Open")')
  await wait(()=>last.vicinity?.minutes===45)
  if(mobile&&!(await page.evaluate(()=>sheetState()==='map')))await press('#fitMap')
  assert.deepEqual(await settle('minutes',45),selected)
  assert.equal(page.url(),drive45)
  assert.deepEqual(errors,[])
  console.log(name,size,'reload, reset, sheet and saved search OK')

  // A road update can retire an origin. Keep the requested role, remove
  // pagination for the lost area, and avoid retrying a broken link forever.
  // Use a market with no possible pair in this catalog. Large regional
  // capitals can gain coverage as new extracts are added to the pilot.
  const [cc,id,slug,cityName]=(process.env.CITY_UNSERVED||'GE/611717/tbilisi/Tbilisi').split('/')
  assert(/^[A-Z]{2}$/.test(cc)&&/^\d+$/.test(id)&&/^[a-z0-9-]+$/.test(slug)&&cityName)
  const unsupported=route.replace('3117735',id).replace('country=ES','country='+cc)
  const share=host+'/map/all-roles/'+slug+'?entities='+encodeURIComponent(JSON.stringify([['role','Data engineer']]))
  const count=await page.request.post(host+'/api/map',{form:{country:cc,city:id,drive:'45',count:'1'},
    headers:{Origin:host}})
  assert.equal(count.status(),422,'Use CITY_UNSERVED to select a town without a driving table')
  assert.equal(await count.text(),'Driving area unavailable')
  const expected=[]
  for(const path of [unsupported,share]){
    await page.goto('about:blank')
    await page.goto(path+'&drive=45&offset=60',{waitUntil:'domcontentloaded'})
    await wait(()=>document.querySelector('#toast').textContent.includes('Drive time unavailable'))
    await wait(()=>!location.href.includes('drive=')&&!location.href.includes('offset='))
    const restored=await page.evaluate(()=>[last.city.name,state.offset,state.drive,state.radius,state.entities,last.matches])
    assert.deepEqual(restored.slice(0,5),[cityName,0,'','',JSON.stringify([['role','Data engineer']])])
    assert(restored[5]>0)
    expected.push(restored[5])
    assert.equal(await page.locator('.timeToggle').isVisible(),false)
    await page.reload({waitUntil:'domcontentloaded'})
    // On a cold reload the app script can follow DOMContentLoaded.
    await page.locator('.areaOption[aria-pressed=true]').waitFor({state:'attached'})
    await page.waitForFunction(town=>last?.city?.name===town,cityName)
    assert.equal(await page.evaluate(()=>last.matches),restored[5])
    assert.equal(await page.locator('#toast').innerText(),'')
  }
  assert.equal(expected[0],expected[1])
  assert.deepEqual(errors,[])
  console.log(name,size,'unavailable driving coverage OK')

  // During a temporary outage the user must be able to retry the same
  // driving search. A city-only substitution would misrepresent the scope.
  await page.route('**/api/map',handler=>{
    const params=new URLSearchParams(handler.request().postData())
    if(params.get('drive')==='30')return handler.fulfill({status:503,headers:{'Retry-After':'1'}})
    return handler.continue()
  })
  await page.goto('about:blank')
  await page.goto(route+'&drive=30',{waitUntil:'domcontentloaded'})
  const recovery=mobile?'#searchRecovery button':'#found button'
  await page.locator(recovery).waitFor()
  assert(page.url().includes('drive=30'))
  assert(!/Drive time unavailable/.test(await page.locator('#toast').innerText()))
  await page.unroute('**/api/map')
  await press(recovery)
  await wait(()=>last.vicinity?.minutes===30)
  assert.equal(await page.evaluate(()=>last.matches),totals[30])
  assert.deepEqual(errors,[])
  console.log(name,size,'temporary failure and retry OK')
}finally{
  await browser.close()
}
