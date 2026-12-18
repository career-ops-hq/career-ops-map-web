import test from 'node:test'
import assert from 'node:assert/strict'
import {changes} from './build/changes.mjs'

function trial(a,b){
  return {schema:1,country:'ES',asOf:'2026-12-16',rows:[
    [1,37,-4,[[2,a],[3,b]]],[2,37.2,-4,[[1,15]]],[3,37.3,-4,[]]
  ]}
}
test('a corrected label can preserve all search budgets',()=>{
  const delta=changes(trial(5,35),trial(10,45))
  assert.equal(delta.stable,true)
  assert.equal(delta.origins,1)
  assert.equal(delta.pairs,2)
  assert.deepEqual(delta.examples[0],{id:1,target:2,from:5,to:10})
})
test('swapping towns can change two budgets with identical totals',()=>{
  const delta=changes(trial(30,50),trial(50,30))
  assert.equal(delta.stable,false)
  for(const n of [30,45])assert.deepEqual(delta.limits[n],{added:1,removed:1})
  assert.deepEqual(delta.limits[60],{added:0,removed:0})
})
test('missing links, moved centres and incompatible comparisons are detected',()=>{
  const a=trial(25,60),b=trial(25,60)
  b.rows[0][3].pop()
  assert.deepEqual(changes(a,b).limits[60],{added:0,removed:1})
  assert.equal(changes(b,a).limits[60].added,1)
  b.rows[1][1]=38
  assert.equal(changes(a,b).towns.moved,1)
  b.rows.pop()
  assert.equal(changes(a,b).towns.removed,1)
  assert.throws(()=>changes(a,{...b,country:'US'}))
  assert.throws(()=>changes(a,trial(23,60)))
})
