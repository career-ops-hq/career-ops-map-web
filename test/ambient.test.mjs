// Use a controllable media element to exercise the exact user-activation
// boundary. The release delivery test covers real byte ranges for both files.
import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync as read} from 'node:fs'
import {setImmediate as flush} from 'node:timers/promises'
import {JSDOM} from 'jsdom'
const script=read('public/ambient.js','utf8')

function fixture(t,play,{opus=true,web=true,sound}={}){
  const dom=new JSDOM('<button id="sound"><span></span></button><div class="exploreActions"></div>',
    {pretendToBeVisual:true,runScripts:'outside-only'})
  const w=dom.window,calls=[],players=[],gains=[]
  t.after(()=>w.close())
  w.fetch=()=>assert.fail('Streaming must not wait for a whole-file fetch')
  w.Audio=class{
    constructor(){players.push(this)}
    canPlayType(){return opus?'probably':''}
    play(){calls.push(this.src);return play?.(this)}
    pause(){this.paused=true}
    removeAttribute(){delete this.src}
    load(){this.released=true}
  }
  if(web)w.AudioContext=class{
    currentTime=2
    createGain(){
      return {gain:{cancelScheduledValues(){},setValueAtTime(){},linearRampToValueAtTime(v,t){gains.push([v,t])}},connect(){},disconnect(){}}
    }
    createMediaElementSource(audio){assert.equal(audio,players.at(-1));return {connect(){},disconnect(){}}}
    async resume(){calls.push('resume')}
    async suspend(){calls.push('suspend')}
    async close(){calls.push('close')}
  }
  if(sound!==undefined)w.mapConfig={sound}
  w.eval(script)
  const $=id=>w.document.getElementById(id)
  const state=s=>{for(const id of ['sound','soundMini'])assert.equal($(id).dataset.state,s)}
  return {w,calls,players,gains,state,click:(id='sound')=>$(id).click()}
}

test('a checkout without the soundtrack hides both controls and makes no media requests',t=>{
  const {w,calls,players,click}=fixture(t,null,{sound:false})
  for(const id of ['sound','soundMini']){
    assert(w.document.getElementById(id).hidden)
    click(id)
  }
  assert.deepEqual(calls,[])
  assert.deepEqual(players,[])
})

test('audio is opt-in and both streaming and gain start on the gesture',async t=>{
  const {w,calls,players,gains,state,click}=fixture(t)
  state('off')
  assert.equal(players.length,0)
  click()
  assert.deepEqual(calls,['resume','/audio/map-ambient-loop.webm'])
  state('loading')
  assert(players[0].loop&&players[0].preload==='none')
  await flush()
  state('on')
  assert.deepEqual(gains,[[.35,3.5]])
  click('soundMini')
  state('off')
  assert.deepEqual(gains.at(-1),[0,2.4])
  click()
  await flush()
  state('on')
  assert.equal(players.length,1)
  w.dispatchEvent(new w.Event('pagehide'))
  assert(players[0].released&&players[0].paused)
  state('off')
})

test('fallback uses the other container, cancellation never revives a late start',async t=>{
  let finish
  const {click,players,calls,state,gains}=fixture(t,({src})=>{
    if(src.endsWith('.webm'))throw Object.assign(Error(),{name:'NotSupportedError'})
    return new Promise(resolve=>{finish=resolve})
  })
  click('soundMini')
  await flush()
  state('loading')
  assert.deepEqual(calls.slice(1),['/audio/map-ambient-loop.webm','/audio/map-ambient-loop.m4a'])
  click()
  finish()
  await flush()
  assert(players[0].released)
  state('off')
  assert.deepEqual(gains,[])
})

test('a gesture rejection does not load a second codec or set sound on',async t=>{
  const {click,calls,state}=fixture(t,()=>{throw Object.assign(Error(),{name:'NotAllowedError'})},{opus:false})
  click()
  await flush()
  state('off')
  assert.deepEqual(calls,['resume','/audio/map-ambient-loop.m4a','close'])
})

test('without Web Audio the element still streams at the controlled volume',async t=>{
  const {click,state,players}=fixture(t,undefined,{web:false,opus:false})
  click()
  await flush()
  state('on')
  assert.equal(players[0].src,'/audio/map-ambient-loop.m4a')
  assert(players[0].volume<=.35)
})
