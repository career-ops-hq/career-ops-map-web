import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync as read} from 'node:fs'
import {runInNewContext} from 'node:vm'

const src=read('public/story.js','utf8')
const {shareAt,rest,first,peak,coast,end}=runInNewContext(
  src.slice(src.indexOf('const sharingSettleMs'),src.indexOf('let sparkStart'))+
  '\n;({shareAt,rest:sharingSettleMs,first:sharingFirstMs,peak:sharingFirstMs+sharingRampMs,coast:shareCoastMs,end:sharingDurationMs})')

// Only the clock should change. Use the actual arrival phases of the four
// company logos as landmarks, including across long or skipped frames.
function timeOf(spark){
  let a=0,b=end
  for(let i=0;i<32;i++){
    const t=(a+b)/2
    if(shareAt(t-rest)<spark)a=t
    else b=t
  }
  return b
}
test('The first connection stays readable and subsequent hand-offs get faster',()=>{
  const [a,b,c,d]=[.265,.515,.755,.995].map(k=>timeOf(1.08+1.04*k))
  assert.equal(shareAt(-rest),1)
  assert(Math.abs(a-(1050+(.08+1.04*.265)*6800/1.12))<1)
  assert(b-a>c-b&&c-b>d-c&&d-c>360)
  assert(end<8000&&end>7000)
})
test('Passing from neighbourhood to orbit has continuous position and velocity',()=>{
  let last=1
  for(let t=0;t<=end;t++){
    const current=shareAt(t)
    assert(current>=last&&current-last<.001)
    last=current
  }
  for(const t of [first,peak,coast]){
    assert(Math.abs(shareAt(t-1)-2*shareAt(t)+shareAt(t+1))<.000001)
  }
  assert.equal(last,2.8)
})
test('The horizon and release run at their original speed, even when frames are missed',()=>{
  for(const phase of [2.54,2.64,2.72,2.78]){
    assert(Math.abs(end-timeOf(phase)-(2.8-phase)*2600/.68)<.01)
  }
  assert.equal(shareAt(end-rest),2.8)
})
