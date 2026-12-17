// No clipboard, email collection, or live CLI is needed to exercise setup.
import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync as read} from 'node:fs'
import {JSDOM} from 'jsdom'
const source=['public/selection-store.js','experiments/story/setup.js'].map(file=>read(file,'utf8')).join('\n')
function setup(t,phone=false){
  const w=new JSDOM('<dialog open><div><button id="dismiss"></button></div><div id="contents"><h2 id="panelTitle" tabindex="-1"></h2></div></dialog>',
    {url:'https://example.org/map#explore?q=private',runScripts:'outside-only'}).window
  t.after(()=>w.close())
  const $=s=>w.document.querySelector(s)
  const node=(tag,text,className='')=>Object.assign(w.document.createElement(tag),{textContent:text,className})
  const copied=[]
  Object.assign(w,{node,$,github:'https://example.org/guide',contents:$('#contents'),dialog:$('dialog'),
    openingJobs:[],matchMedia:()=>({matches:phone}),panel(){},metric(){},
    external:(text,href,cls)=>Object.assign(node('a',text,cls),{href}),
    action:(text,onclick,cls)=>Object.assign(node('button',text,cls),{onclick}),
    snippet:(label,text)=>node('pre',text),copy:async text=>{copied.push(text);return true}})
  const api=w.eval(source+'\n;({showCareerSetup,waitlistLink})')
  return {w,$,copied,...api}
}

test('setup starts on the appropriate tab, switches by keyboard and only links to a known waitlist',async t=>{
  for(const phone of [true,false]){
    const {w,$,copied,showCareerSetup,waitlistLink}=setup(t,phone)
    assert.equal(waitlistLink(['nl','es-MX']),'https://career-ops.org/es/waitlist?ref=map')
    assert.equal(waitlistLink(['nl']),'https://career-ops.org/waitlist?ref=map')
    showCareerSetup()
    const active=()=>$('[role=tab][aria-selected=true]')
    assert.equal(active().id,phone?'setupWebTab':'setupLocalTab')
    assert($('[role=tabpanel][aria-hidden=true]').inert)
    assert.match($('.waitlistLink').href,/^https:\/\/career-ops\.org\/([a-z]{2}\/)?waitlist\?ref=map$/)
    active().dispatchEvent(new w.KeyboardEvent('keydown',{key:'End'}))
    assert.equal(active().id,'setupWebTab')
    active().dispatchEvent(new w.KeyboardEvent('keydown',{key:'ArrowRight'}))
    assert.equal(active().id,'setupLocalTab')
    assert.equal(active(),w.document.activeElement)
    assert.deepEqual(copied,[])
    $('.setupCommand').click()
    await Promise.resolve()
    assert.deepEqual(copied,['npx @santifer/career-ops init'])
  }
})
test('the preview is short, but the handoff preserves every job and excludes sample scores',t=>{
  const {$,showCareerSetup}=setup(t)
  const saved=Array.from({length:20},(_,i)=>({company:'Sample <script>',title:'Tester',url:'https://firm.example/job/'+i}))
  showCareerSetup({saved})
  assert.equal($('#setupLocalTab').getAttribute('aria-selected'),'true')
  assert.equal($('.setupCaption').textContent,'Pending (20)')
  assert.equal($('.setupScore').textContent,'— / 5')
  assert.match($('.setupPicture').getAttribute('aria-label'),/Awaiting evaluation/)
  assert.equal($('#setupWebPane .setupExamples').children.length,3)
  assert(!$('script'))
  const prompt=$('.setupHandoff pre').textContent
  assert.doesNotMatch(prompt,/Sample|4\.8|4\.2|3\.2|private/)
  assert.deepEqual(JSON.parse(prompt.slice(prompt.indexOf('[\n'))),saved.map(({url})=>({url})))
})
