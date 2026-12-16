// Make a slow first visit deterministic. Hold the main bundle at the browser
// while allowing the small opening script, HTML, and CSS to arrive normally.
// The loopback server can use the fictional catalog or a release candidate.
import assert from 'node:assert/strict'
import {chromium,firefox,webkit} from 'playwright-core'

const port=Number(process.argv[2]||3211)
assert(Number.isInteger(port)&&port>0&&port<=65535,'Pass a local port')
const url='http://127.0.0.1:'+port+'/map'
const engines={chromium,webkit,firefox}

// Change viewport while the script is in flight. A narrow button must not
// permanently replace the desktop label. Each scenario gets fresh storage.
async function visit(browser,id,scenario){
  const mobile=scenario!=='role'&&(id!=='chromium'||scenario==='rotate')
  const page=await browser.newPage({
    viewport:mobile?{width:390,height:780}:{width:1420,height:840},
    locale:'es-ES',hasTouch:mobile,isMobile:mobile&&id!=='firefox',
    extraHTTPHeaders:{DNT:'1'},serviceWorkers:'block'
  })
  page.setDefaultTimeout(7500)
  const errors=[]
  let navigations=0,release
  const gate=new Promise(resolve=>{release=resolve})
  page.on('pageerror',error=>errors.push(error.message))
  page.on('request',req=>{if(req.isNavigationRequest()&&req.frame()===page.mainFrame())navigations++})
  await page.route('**/*-map.js',async route=>{
    await gate
    if(page.isClosed())return
    if(scenario==='offline')await route.abort('failed')
    else await route.continue()
  })
  try{
    await page.goto(url,{waitUntil:'commit'})
    await page.waitForFunction(()=>document.body?.classList.contains('firstVisit'))
    const form=page.locator('#heroForm')
    const input=form.locator('input')
    const submit=form.locator('button')
    const press=el=>mobile?el.tap():el.click()
    if(scenario==='role')await press(page.locator('.tries button').nth(1))
    else if(scenario==='filters')await press(page.locator('#heroOptions'))
    else if(scenario==='rotate')await page.setViewportSize({width:1180,height:760})
    else{
      await input.fill('ingeniero de datos en madrid')
      await input.press('Enter')
      await input.press('Enter')
      assert.equal(await form.getAttribute('aria-busy'),'true')
      if(scenario==='edit')await input.fill('analista')
    }

    release()
    await page.waitForLoadState('domcontentloaded')
    if(scenario==='offline'){
      await submit.filter({hasText:'Reload'}).waitFor()
      assert.equal(await form.getAttribute('aria-busy'),'false')
    }else{
      await page.waitForFunction(()=>!document.body.classList.contains('firstVisit'))
      if(scenario==='enter'){
        // A fast Enter must resolve exactly as it would in the search
        // dialog. The typed words are not the literal job title.
        await page.waitForFunction(()=>document.body.classList.contains('exploring')&&location.hash.includes('city=3117735'))
        const params=new URLSearchParams(new URL(page.url()).hash.split('?')[1])
        assert.equal(params.get('country'),'ES')
        assert.match(params.get('entities')||'',/data engineer/i)
      }
      if(scenario==='filters')await page.locator('dialog[open]').waitFor()
      if(scenario==='role')await page.waitForFunction(()=>/product designer/i.test(document.querySelector('#roleEntry').value))
      if(scenario==='rotate')assert.match(await submit.innerText(),/Explore the map/i)
      if(scenario==='edit'){
        await page.waitForFunction(()=>document.querySelector('#roleText').textContent.trim().length>0)
        assert.equal(await input.inputValue(),'analista')
        assert.equal(new URL(page.url()).hash,'')
      }
      assert.deepEqual(errors,[])
    }
    assert.equal(navigations,1,'Do not submit a native form or reload the page')
  }finally{
    release()
    await page.close()
  }
}

for(const id of process.env.MAP_ENGINES?.split(',')||Object.keys(engines)){
  const channel=id==='chromium'?process.env.MAP_CHROME_CHANNEL:undefined
  const browser=await engines[id].launch({channel})
  try{
    for(const scenario of ['enter','edit','role','filters','rotate','offline']){
      await visit(browser,id,scenario)
      console.log('PASS',id,scenario)
    }
  }finally{await browser.close()}
}
