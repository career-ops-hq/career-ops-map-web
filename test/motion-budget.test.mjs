import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync as read} from 'node:fs'
import {runInNewContext} from 'node:vm'

// Run the actual policy with a deterministic clock. No device APIs, timers,
// browser storage or background animation loop are needed to make a decision.
const create=runInNewContext(read('public/earth.js','utf8')+'\n;createFramePacer')
function display(){
  const pacer=create()
  let now=0
  pacer.sample(now)
  function frames(hz,count){
    for(let i=0;i<count;i++){
      now+=1000/hz
      pacer.sample(now)
      // Atlas, region and story can all run in one display frame.
      pacer.sample(now)
      pacer.sample(now)
    }
    return pacer.level
  }
  return {frames,pacer}
}
for(const hz of [60,90,120]){
  test('steady '+hz+' Hz preserves full detail, including duplicate callbacks',()=>{
    const {frames,pacer}=display()
    assert.equal(frames(hz,hz*2),0)
    assert.equal(pacer.report().hz,hz)
    assert.equal(frames(15,1),0)
    assert.equal(frames(hz,hz),0)
    assert.equal(frames(60,120),0,'refresh rate change')
  })
}
test('sustained misses shed detail promptly, recovery is deliberately slower',()=>{
  const {frames,pacer}=display()
  frames(60,60)
  assert.equal(frames(30,11),1)
  assert.equal(frames(20,14),2)
  assert.equal(frames(60,70),2)
  pacer.sample(NaN)
  pacer.sample(0)
  assert.equal(frames(.02,1),2,'a hidden tab is not 50 seconds of healthy frames')
  assert.equal(frames(60,125),2)
  assert.equal(frames(60,75),1)
  assert.equal(frames(60,200),0)
})
test('one stalled response or sparse redraws do not penalise the next gesture',()=>{
  const {pacer,frames}=display()
  assert.equal(frames(.3,8),0)
  assert.equal(frames(60,38),0)
  assert.equal(frames(8,1),0)
  assert.equal(frames(60,60),0)
  assert.deepEqual(Object.keys(pacer.report()),['level','hz'])
})
