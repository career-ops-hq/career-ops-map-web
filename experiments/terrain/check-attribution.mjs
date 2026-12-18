import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {createRequire} from 'node:module'
const {chromium}=createRequire(import.meta.url)('playwright-core')
const browser=await chromium.launch({headless:true,channel:process.env.CHROME_CHANNEL||'chrome'})
try {
  for(const width of [320,414,1280]) {
    const page=await browser.newPage({viewport:{width,height:800}})
    page.setDefaultTimeout(3000)
    const css=await readFile('public/style.css','utf8')+await readFile('experiments/terrain/layer.css','utf8')
    await page.setContent(`<style>${css}</style><body class="exploring hasVicinity"><div class="regional" style="--detail:1"><div class="trail"></div><canvas id="map"></canvas><div class="credits"><span id="coverage">Coverage text</span></div></div>`)
    await page.addScriptTag({content:'function urbanLabels(){return ()=>{}}\n'+await readFile('experiments/terrain/control.js','utf8')+'\ncityDetail(document.querySelector("canvas"),{maps:[]},()=>{})'})
    const link=page.getByRole('link',{name:'© OpenStreetMap contributors'})
    assert.equal(await link.getAttribute('href'),'https://www.openstreetmap.org/copyright')
    assert.equal(await link.isVisible(),true)
    assert.equal(await link.locator('span').innerText(),'© OpenStreetMap')
    await link.evaluate(el=>el.querySelector('span').getAnimations().forEach(a=>a.finish()))
    assert((await link.boundingBox()).width>=24)
    await link.focus()
    assert.equal(await link.evaluate(el=>document.activeElement===el),true)
    const box=await link.boundingBox()
    assert.ok(box.x>=0&&box.x+box.width<=width)
    await page.close()
  }
  console.log('Attribution visible, in viewport and keyboard focusable at 320, 414 and 1280px')
} finally { await browser.close() }
