// Local ES preview. Run with no arguments for Chromium or with "webkit mobile".
import assert from 'node:assert/strict'
import {createRequire} from 'node:module'

const drivers=createRequire(import.meta.url)('playwright-core')
const [name='chromium',size='desktop']=process.argv.slice(2)
const mobile=size==='mobile'
const host=new URL(process.env.CITY_HOST||'http://127.0.0.1:3323').origin
assert(['127.0.0.1','localhost','[::1]'].includes(new URL(host).hostname),'Use a local preview')
const query='ingeniero de datos a 45 minutos en coche desde Valdemoro'
const role=JSON.stringify([['role','Data engineer']])
const browser=await drivers[name].launch({headless:true,...(name==='chromium'?{channel:process.env.CHROME_CHANNEL||'chrome'}:{})})
try{
  const page=await browser.newPage({viewport:mobile?{width:390,height:844}:{width:1390,height:875},
    isMobile:mobile&&name!=='firefox',hasTouch:mobile,serviceWorkers:'block',reducedMotion:'reduce',
    extraHTTPHeaders:{DNT:'1','Sec-GPC':'1'}})
  page.setDefaultTimeout(10000)
  const errors=[],searches=[]
  page.on('pageerror',err=>errors.push(err.message))
  await page.addInitScript(()=>{
    Object.defineProperty(navigator,'globalPrivacyControl',{value:true})
    Object.defineProperty(navigator,'doNotTrack',{value:'1'})
  })
  await page.context().route('**/*',route=>{
    const request=route.request(),url=new URL(request.url())
    if(url.origin!==host&&!['blob:','data:'].includes(url.protocol)){
      errors.push('External origin '+url.origin)
      return route.abort()
    }
    if(url.pathname==='/api/map'){
      const params=url.searchParams
      for(const [key,value] of new URLSearchParams(request.postData()||''))params.append(key,value)
      if(params.getAll('q').some(Boolean))errors.push('Literal keyword search during origin flow')
      searches.push(params)
    }
    return route.continue()
  })
  const tap=selector=>mobile?page.locator(selector).tap():page.locator(selector).click()
  async function selected(unit,limit,entities){
    await page.waitForFunction(([key,n])=>typeof last!=='undefined'&&last?.vicinity?.[key]===n&&
      !document.querySelector('#panel').open&&!document.querySelector('#explorer').hasAttribute('aria-busy'),[unit,limit])
    if(mobile&&await page.evaluate(()=>sheetState()!=='map'))await tap('#mapView')
    const timed=unit==='minutes'
    const active=page.locator('.areaOption[aria-pressed=true]')
    await active.waitFor()
    assert.equal(await active.getAttribute('data-'+unit),String(limit))
    const choices=await page.locator('.areaOption:visible').evaluateAll((buttons,key)=>buttons.map(b=>+b.dataset[key]),unit)
    assert.deepEqual(choices,timed?[30,45,60]:[25,50,100],'An origin without postings must hide City')
    const help=await page.locator('.areaNotes').textContent()
    assert.match(help,/starting point/)
    assert.doesNotMatch(help,/City clears/)
    const result=await page.evaluate(byTime=>({
      filters:[state.q,state.country,state.city,state.entities,+state.drive,+state.radius],
      origin:[last.city.name,last.city.originOnly],matches:last.matches,cards:last.cards.length,
      totals:byTime?last.vicinity.driveTotals:last.vicinity.totals,
      hasRole:last.cards.some(c=>/\bdata\b/i.test(c.title)&&/engineer/i.test(c.title))
    }),timed)
    assert.deepEqual(result.filters,['','ES','3106868',entities,timed?limit:0,timed?0:limit])
    assert.deepEqual(result.origin,['Valdemoro',true])
    assert.equal(result.matches,result.totals[limit])
    assert(result.matches>0&&result.cards>0)
    if(entities)assert(result.hasRole,'Expected data engineering results')
    assert.match(await active.getAttribute('aria-label'),timed?/minutes by car from Valdemoro/:/km of Valdemoro/)
    return result.matches
  }

  await page.goto(host+'/map',{waitUntil:'domcontentloaded'})
  await page.waitForFunction(()=>typeof full!=='undefined'&&!!full)
  await tap('#heroForm input')
  const field=page.locator('.entityInput')
  // Enter before the preview debounce or any wait for dictionary shards.
  await field.fill(query)
  await field.press('Enter')
  const plan=page.locator('#panel[open] .firstPlan[aria-selected=true]')
  await plan.waitFor()
  assert.match(await plan.innerText(),/Data engineer.*45 min by car from Valdemoro/)
  assert.equal(await field.inputValue(),query)
  assert.equal(searches.length,0,'The first Enter must wait for confirmation')
  await field.press('Enter')
  const count=await selected('minutes',45,role)
  assert(searches.some(p=>p.get('entities')===role&&p.get('city')==='3106868'&&p.get('drive')==='45'))
  // A representative job in another town may not be on page one.
  // Choosing Next uses the examples in the result. Only opening it
  // should read a full posting. Neither action can move the camera.
  const snapshot=()=>page.evaluate(()=>[location.href,last.matches,state.city,state.drive,regional.snapshot()])
  const journey=page.locator('.citySample .sampleJourney')
  await journey.waitFor()
  const initial=await snapshot(),requests=searches.length
  const firstPlace=await journey.locator('bdi').textContent()
  const next=page.locator('.citySample .sampleNext')
  const expected=await next.getAttribute('aria-label')
  await tap('.citySample .sampleNext')
  const place=await journey.locator('bdi').textContent()
  assert(place&&place!==firstPlace,'Expected an offer from another reachable town')
  assert(expected.includes(place),'Next job did not match its accessible label')
  assert.match(await journey.locator('span').textContent(),/^~\d+ min$/)
  assert.equal(searches.length,requests,'Next job repeated the search')
  const employer=await page.locator('.citySample .sampleEmployer').textContent()
  const title=await page.locator('.citySample .sampleTitle').textContent()
  await tap('.citySample .sampleOpen')
  await page.locator('#panel.jobPanel[open]').waitFor()
  const posting=await page.locator('#panel').textContent()
  assert(posting.includes(title)&&posting.includes(employer),'Opened a different posting')
  assert(searches.length<=requests+1,'Unexpected request for a posting')
  await tap('#dismiss')
  await page.locator('#panel[open]').waitFor({state:'hidden'})
  assert.deepEqual(await snapshot(),initial)
  await tap('.distanceToggle')
  await selected('radius',25,role)
  await tap('.areaOption[data-radius="50"]')
  await selected('radius',50,role)
  await tap('.timeToggle')
  assert.equal(await selected('minutes',45,role),count)

  await page.goto(host+'/map/all-roles/from-3106868?drive=45',{waitUntil:'domcontentloaded'})
  const all=await selected('minutes',45,'')
  assert(all>count,'The direct link should show all roles')

  // Throttle just the next interval. The previous map must agree with
  // its list and URL until the user expressly retries the new limit.
  const totals=await page.evaluate(()=>last.vicinity.driveTotals)
  const sample=()=>page.locator('.citySample .sampleOpen').innerText()
  const lead=await sample()
  await tap('.citySample .sampleNext')
  const chosen=await sample()
  assert.notEqual(chosen,lead)
  const priorPose=await page.evaluate(()=>regional.snapshot())
  assert(totals[30]<all,'This fixture needs a smaller 30-minute area')
  let attempts=0
  await page.route('**/api/map',route=>{
    const params=new URLSearchParams(route.request().postData())
    if(params.get('drive')==='30'&&++attempts===1)
      return route.fulfill({status:429,headers:{'Retry-After':'1'}})
    return route.fallback()
  })
  await tap('.areaOption[data-minutes="30"]')
  const retry=page.locator(mobile?'#searchRecovery button.textLink':'#found button')
  await retry.waitFor()
  assert(await retry.isDisabled())
  assert.match(await retry.locator('..').innerText(),/Showing 45 min/)
  assert.equal(await page.locator('#toast').textContent(),'')
  assert.equal(await selected('minutes',45,''),all)
  await page.waitForFunction(()=>document.querySelector('#found button')?.disabled===false)
  assert.equal(attempts,1)
  assert.equal(await sample(),chosen,'An unsuccessful interval change must keep the selected job')
  assert.deepEqual(await page.evaluate(()=>regional.snapshot()),priorPose)
  assert.equal(await retry.innerText(),'Retry 30 min')
  if(mobile){
    const box=await page.locator('#searchRecovery').boundingBox()
    const trail=await page.locator('.regional .trail').boundingBox()
    const limits=await page.locator('.areaPicker').boundingBox()
    assert(box.y>=trail.y+trail.height&&box.y+box.height<=limits.y,'Recovery covers navigation')
    assert(await page.getByRole('button',{name:'Keep 45 min and dismiss'}).isVisible())
  }
  if(mobile)await retry.tap()
  else await retry.click()
  assert.equal(await selected('minutes',30,''),totals[30])
  assert.equal(attempts,2)
  assert(!(await retry.isVisible()))
  assert.deepEqual(errors,[])
  console.log(name,size,'Valdemoro confirmation, drive time, distance and direct link passed')
}finally{await browser.close()}
