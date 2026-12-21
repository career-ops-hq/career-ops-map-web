import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {test} from 'node:test'
import {firstReadReplay} from '../intake/first-read-replay.mjs'

const hex=i=>i.toString(16).padStart(64,'0')
const when=second=>'2026-12-21T07:01:'+String(second).padStart(2,'0')+'Z'
function request(){
  const scope={manifest:hex(1),policy:hex(2),history:hex(3),primary:hex(4),joined:hex(5),auxiliary:hex(6)}
  const observations=[0,1].map(n=>({id:hex(n),completed:when(n),attempt:when(n),due:when(20+n)}))
  const orderedIds=createHash('sha256').update(observations.map(o=>o.id).join('')).digest('hex')
  return {operation:'repeat-first-read',exclusive:true,held:false,pending:false,now:when(5),
    receipt:{...scope,completedAt:when(2),expiresAt:when(30),boards:2,orderedIds},current:{...scope,observations}}
}
function declined(data,reason){
  assert.deepEqual(firstReadReplay(data),{satisfied:false,reason})
}
test('receipts answer a repeat at completion and before every due time without mutations',()=>{
  for(const stamp of [2,3,19]){
    const data={...request(),now:when(stamp)}
    const copy=structuredClone(data)
    assert.deepEqual(firstReadReplay(data),{satisfied:true,reason:'already-read'})
    assert.deepEqual(data,copy)
  }
})
test('never substitutes an idle result for a regular poll, an active hold or a recovery',()=>{
  for(const op of ['poll','publish','resume','recovery',null])declined({...request(),operation:op},'other-operation')
  for(const controls of [{exclusive:false},{pending:true},{held:true},{pending:0},{held:null}]){
    declined({...request(),...controls},'guard')
  }
})
test('all captured inputs and all outputs, including host sidecars, must still match',()=>{
  for(const key of ['manifest','policy','history','primary','joined','auxiliary']){
    for(const field of ['current','receipt']){
      const data=request()
      data[field][key]=hex(777)
      declined(data,'changed')
    }
  }
  const short=request()
  short.current.joined=short.receipt.joined=short.receipt.primary
  declined(short,'invalid')
})
test('expiry and due times are exclusive. Future readings can never complete an older request',()=>{
  for(const t of [0,1,30,31])declined({...request(),now:when(t)},'expired')
  for(const t of [20,21,29])declined({...request(),now:when(t)},'due')
  for(const edit of [{attempt:when(2)},{attempt:when(3),completed:when(3)}]){
    const data=request()
    Object.assign(data.current.observations[0],edit)
    declined(data,'history')
  }
  for(const time of ['2026-02-29T18:00:00Z',when(60),'2026-12-21T07:01:04+00:00',null]){
    declined({...request(),now:time},'invalid')
  }
})
test('a hole, duplicate, added field or missing source cannot satisfy the manifest',()=>{
  for(const change of [
    r=>r.pop(),r=>{delete r[1]},r=>{r[1].id=r[0].id},r=>{r[0].extra=true},
    r=>Object.defineProperty(r[0],'due',{get(){assert.fail('never read getters')}}),
    r=>{r[0]=new Proxy(r[0],{})}
  ]){
    const data=request()
    change(data.current.observations)
    declined(data,'invalid')
  }
  for(const bad of [null,{},[],undefined,()=>{},new Proxy(request(),{})])declined(bad,'invalid')
})

test('an unrelated replacement or a reordered read cannot replay a different manifest',()=>{
  const swapped=request()
  swapped.current.observations.reverse()
  declined(swapped,'membership')
  const replaced=request()
  replaced.current.observations[0].id=hex(808)
  declined(replaced,'membership')
})
