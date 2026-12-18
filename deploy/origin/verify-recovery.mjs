// Run on a staged deployment with the Madrid travel table. Intercept
// requests only in this throwaway browser. This exercise cannot measure
// HTTP caching because Playwright routing disables the browser cache.
import assert from 'node:assert/strict'
import {createRequire} from 'node:module'

const [site,base,engine='chromium']=process.argv.slice(2)
assert(site&&base,'Usage: node deploy/origin/verify-recovery.mjs https://map.example.org https://files.example.org/<id>/ [chromium|webkit|firefox]')
assert(['chromium','webkit','firefox'].includes(engine))
const cdn=new URL(base).origin
assert(site.startsWith('https://')&&new URL(site).origin===site&&cdn.startsWith('https://')&&site!==cdn)
assert(base===cdn+new URL(base).pathname&&/^\/[a-f0-9]{24}\/$/.test(new URL(base).pathname))
const drivers=createRequire(import.meta.url)('playwright-core')
const browser=await drivers[engine].launch({headless:true,
  ...(engine==='chromium'&&process.env.CHROME_CHANNEL?{channel:process.env.CHROME_CHANNEL}:{})})
try{
  const context=await browser.newContext({viewport:{width:390,height:844},hasTouch:true,
    isMobile:engine!=='firefox',serviceWorkers:'block'})
  await context.addInitScript(()=>Object.defineProperty(navigator,'globalPrivacyControl',{value:true}))
  const page=await context.newPage()
  const errors=[],failed=[],restored=[]
  let offline=true,searches=0
  page.on('pageerror',e=>errors.push(e.message))
  await context.route('**/*',async route=>{
    const req=route.request(),u=new URL(req.url())
    if(['data:','blob:'].includes(u.protocol))return route.continue()
    if(u.origin===cdn&&u.href.startsWith(base)&&!u.search&&!u.hash&&req.method()==='GET'){
      const name=u.pathname.split('/').pop()
      if(offline){failed.push(name);return route.abort()}
      return route.continue()
    }
    const search=req.method()==='POST'&&u.pathname==='/api/map'&&
      !new URLSearchParams(req.postData()||'').has('action')
    if(u.origin!==site||(!search&&req.method()!=='GET')||
        /^\/(?:_vercel|map-urban|map-roads|api\/v1)\//.test(u.pathname)){
      errors.push('Unexpected request to '+u.origin+u.pathname)
      return route.abort()
    }
    if(search)searches++
    return route.continue({headers:{...req.headers(),dnt:'1'}})
  })
  page.on('response',response=>{
    if(response.url().startsWith(base)&&response.ok())restored.push(new URL(response.url()).pathname.split('/').pop())
  })
  page.setDefaultTimeout(20000)
  const params=new URLSearchParams({country:'ES',city:'3117735',drive:'45',view:'jobs',
    entities:JSON.stringify([['role','Data engineer']])})
  const loaded=page.waitForResponse(r=>r.url()===site+'/api/map'&&r.request().method()==='POST'&&r.ok())
  await page.goto(site+'/map#explore?'+params,{waitUntil:'domcontentloaded'})
  const result=await (await loaded).json()
  assert.equal(result.vicinity?.minutes,45)
  assert(result.matches>0&&result.vicinity.routes)
  const active=page.locator('.areaOption[data-minutes="45"][aria-pressed=true]')
  await active.waitFor()
  const label=await active.getAttribute('aria-label')
  const retry=page.locator('#mapDetail[title*="unavailable"]')
  await retry.waitFor()
  // The renderer creates a fallback layer once the failed request has
  // settled. Avoid racing that request when switching the fixture online.
  await page.locator('.roadTrace').waitFor({state:'attached'})
  assert(failed.some(n=>n.startsWith('r-')))
  assert(failed.some(n=>n.startsWith('g-')))
  const before=searches
  offline=false
  await retry.click()
  for(const selector of ['.roadTrace','.urbanScale','.osmAttribution'])await page.locator(selector).waitFor()
  assert.equal(await active.getAttribute('aria-label'),label)
  assert.equal(await page.locator('.areaOption[aria-pressed=true]').count(),1)
  assert.equal(searches,before,'Restoring a drawing repeated the job search')
  assert.equal(restored.filter(n=>n.startsWith('r-')).length,1)
  for(const kind of ['g-','t-'])assert(restored.some(n=>n.startsWith(kind)))
  assert.deepEqual(errors,[])
  console.log(JSON.stringify({engine,matches:result.matches,minutes:45,searches,failed,restored}))
}finally{await browser.close()}
