// The setup panel can be exercised without running a terminal command,
// calling an AI service or using the system clipboard.
import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync as read} from 'node:fs'
import {JSDOM} from 'jsdom'

const source=read('public/agents.js','utf8')
const url='https://mcp.career-ops.org/mcp'
function setup(t,exploring=true){
  const w=new JSDOM('<button data-agent></button><div id="explorer"></div><dialog><h2 id="panelTitle"></h2><div id="contents"></div></dialog>',
    {url:'https://example.org/map',runScripts:'outside-only'}).window
  t.after(()=>w.close())
  const $=s=>w.document.querySelector(s)
  const copied=[],events=[]
  const node=(tag,text,className='')=>Object.assign(w.document.createElement(tag),{textContent:text,className})
  const action=(text,fn,cls)=>Object.assign(node('button',text,cls),{onclick:fn})
  Object.assign(w,{$,node,action,dialog:$('dialog'),contents:$('#contents'),selected:()=>exploring,
    panel(){w.dialog.open=true;w.contents.replaceChildren()},
    storyModel:null,storyIcons:{openai:'/openai.svg','perplexity-color':'/perplexity.svg'},
    currentSearch:()=> 'Find jobs in Madrid, Spain matching "engineer"',
    async copy(text){copied.push(text);return true},metric:key=>events.push(key)})
  w.eval(source+'\nwindow.openAgent=agentPanel')
  return {w,$,copied,events}
}

test('each satellite has a dedicated setup and switching keeps the same prompt',async t=>{
  const {w,$,copied,events}=setup(t)
  w.openAgent('perplexity')
  assert.equal($('#panelTitle').textContent,'Connect Perplexity')
  assert.equal($('#panelTitle img').getAttribute('src'),'/perplexity.svg')
  assert.equal($('.agentChoice[aria-pressed=true]').dataset.client,'perplexity')
  assert.equal(copied.length,0)
  const prompt=$('.agentRight>.agentClip')
  const clients=[...w.document.querySelectorAll('.agentChoice')]
  assert.equal(clients.length,9)
  for(const button of clients){
    button.click()
    assert.equal(w.document.querySelectorAll('.agentChoice[aria-pressed=true]').length,1)
    assert.equal(button.getAttribute('aria-pressed'),'true')
    assert.equal($('.agentRight>.agentClip'),prompt)
    $('.agentSetup .agentClip').click()
    await new Promise(setImmediate)
    const value=copied.at(-1),key=button.dataset.client
    assert.match($('.agentSetup .agentClip span').textContent,/Copied/)
    assert.equal(events.at(-1),'mcp_config_copied')
    assert.doesNotMatch(value,/Madrid|engineer/)
    if(key==='cursor'||key==='agy'){
      const field=key==='cursor'?'url':'serverUrl'
      assert.deepEqual(JSON.parse(value),{mcpServers:{'career-ops-map':{[field]:url}}})
    }else if(key==='codex'){
      assert.equal(value,'codex mcp add career-ops-map --url '+url)
      $('.agentManual .agentClip').click()
      assert.equal(copied.at(-1),'[mcp_servers.career-ops-map]\nurl = "'+url+'"')
    }else if(['claude','gemini','grok'].includes(key)){
      assert.equal(value,key+' mcp add --transport http career-ops-map '+url)
    }else assert.equal(value,url)
  }
  prompt.click()
  assert.match(copied.at(-1),/Madrid, Spain matching "engineer"/)
  assert.doesNotMatch(copied.at(-1),/https:|mcp add/)
})

test('setup works immediately but never copies the previous search while the map is busy',async t=>{
  const {w,$,copied}=setup(t)
  const busy=$('#explorer')
  busy.setAttribute('aria-busy','true')
  w.openAgent('cursor')
  const prompt=()=>$('.agentRight>.agentClip')
  assert(prompt().disabled)
  prompt().click()
  assert.equal(copied.length,0)
  $('.agentSetup .agentClip').click()
  assert.equal(copied.length,1)
  w.currentSearch=()=> 'Find jobs in Dublin'
  busy.removeAttribute('aria-busy')
  await new Promise(setImmediate)
  assert(!prompt().disabled)
  prompt().click()
  assert.match(copied.at(-1),/Dublin/)
  assert.doesNotMatch(copied.at(-1),/Madrid/)
  w.dialog.open=false
  const old=prompt()
  busy.setAttribute('aria-busy','true')
  await new Promise(setImmediate)
  assert.equal(prompt(),old)
})

test('the first visit includes a concrete example and copying can fail without reporting success',async t=>{
  const {w,$,copied,events}=setup(t,false)
  $('[data-agent]').click()
  assert.equal($('#panelTitle').textContent,'Connect your AI agent')
  $('.agentRight>.agentClip').click()
  assert.match(copied.at(-1),/remote data scientist/)
  w.copy=async()=>false
  $('.agentSetup .agentClip').click()
  await new Promise(setImmediate)
  assert.equal(events.length,0)
  assert.equal($('.agentSetup .agentClip.done'),null)
})
