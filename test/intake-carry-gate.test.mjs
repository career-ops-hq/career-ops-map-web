import test from 'node:test'
import assert from 'node:assert/strict'
import {checkCarriedCut} from '../intake/carry-gate.mjs'

const pin=n=>String(n).repeat(64)
function example(){
  const time='2026-07-07T06:00:00Z'
  const catalog=(hash,sources,listed)=>({hash,index:{built_at:time,
    totals:{listed,not_listed:3,other_states:0,sources}}})
  const base=catalog(pin(1),5,8),next=catalog(pin(2),7,12)
  const carry={prior:pin(3),summary:pin(4),decision:pin(5)}
  const report={kind:'map-local-carry-v1',base:base.hash,candidate:next.hash,carry,
    joined:{sources:7,cards:15,new_sources:2,new_cards:4}}
  return [base,next,report,{...carry,digest:next.hash,replay:next.hash}]
}
test('a verified private carry keeps the original observation clock',()=>{
  const args=example(),before=structuredClone(args)
  checkCarriedCut(...args)
  assert.deepEqual(args,before)
})
test('bind decision, previous supplement and cut, even if the counts agree',()=>{
  for(const key of ['prior','decision','summary','digest','replay']){
    for(const value of [pin(9),pin(1),null,undefined]){
      const args=example()
      args[3][key]=value
      assert.throws(()=>checkCarriedCut(...args))
    }
  }
  for(const key of ['prior','decision','summary']){
    const args=example()
    args[2].carry[key]=args[3][key]=args[1].hash
    assert.throws(()=>checkCarriedCut(...args))
  }
})
test('reject loss, count drift, false freshness and mismatched kinds',()=>{
  for(const mutate of [
    (b,n)=>{n.index.built_at='2026-07-07T06:01:00Z'},
    (b,n)=>n.index.totals.not_listed++,
    (b,n)=>n.index.totals.listed--,
    (b,n)=>n.index.totals.other_states++,
    b=>b.index.totals.sources++,
    (b,n,r)=>{r.kind='map-local-candidate-v1'},
    (b,n,r)=>{r.candidate=pin(8)},
    (b,n,r)=>{r.base=pin(7)},
    (b,n,r)=>{r.joined.new_cards=4.5},
    (b,n,r)=>{r.joined.cards=12},
    (b,n,r)=>{r.joined.sources=1},
    (b,n,r)=>{r.joined.new_sources=31},
    (b,n,r)=>{r.joined.new_sources=0},
    (b,n,r)=>{r.carry.extra=true},
    (b,n,r)=>{r.joined.new_sources=3;r.joined.new_cards=2}
  ]){
    const args=example()
    mutate(...args)
    assert.throws(()=>checkCarriedCut(...args))
  }
})
