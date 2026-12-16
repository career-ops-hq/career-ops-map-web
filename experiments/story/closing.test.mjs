import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync as read} from 'node:fs'
import {runInNewContext} from 'node:vm'

const source=read(new URL('./closing.js',import.meta.url),'utf8').split('// Keep the incoming globe')[0]
const words=runInNewContext(source+'\nclosingWords',{ease:x=>{
  const t=Math.max(0,Math.min(1,x))
  return t*t*(3-2*t)
}})
test('a fast swipe leaves separate reading beats for the two sentences',()=>{
  assert.equal(words(1,1650).title,0)
  assert(words(1,1950).title>0&&words(1,1950).title<1)
  assert.equal(words(1,2250).title,1)
  assert.equal(words(1,3450).action,0)
  assert.equal(words(1,3610).links,0)
  assert.equal(words(1,4150).links,1)
  for(let age=0;age<=4500;age+=16){
    const {title,action,links}=words(1,age)
    assert(title>=action&&action>=links)
  }
})
test('the second hold starts after the heading is readable, even after a slow scroll',()=>{
  assert.equal(words(.72,60000,0).action,0)
  assert.equal(words(.9,60000,1200).action,0)
  assert.equal(words(1,60000,1800).action,1)
  assert.equal(words(1,60000,1900).links,1)
})
test('stopping at the readable headline reveals all actions without another scroll',()=>{
  for(const p of [.72,.79,.8,.83,.91,.998]){
    assert.equal(words(p,1450).links,0)
    assert.equal(words(p,4160).title,1)
    assert.equal(words(p,4160).action,1)
    assert.equal(words(p,4160).links,1)
  }
})
test('scroll position remains the ceiling on reversal',()=>{
  assert.equal(words(.5,60000).title,0)
  assert.equal(words(.64,60000).action,0)
  assert.equal(words(.9,60000).action,1)
  assert.equal(words(.5,60000).links,0)
  for(let p=0;p<=1;p+=.01){
    const {title,action,links}=words(p,60000)
    assert(title>=action&&action>=links)
  }
})
