import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync as read} from 'node:fs'
import {runInNewContext} from 'node:vm'

const source=read(new URL('./closing.js',import.meta.url),'utf8').split('// Keep the incoming globe')[0]
const words=runInNewContext(source+'\nclosingWords',{ease:x=>{
  const t=Math.max(0,Math.min(1,x))
  return t*t*(3-2*t)
}})
test('a fast swipe leaves a full second to read before the invitation and actions',()=>{
  assert.equal(words(1,1050).title,0)
  assert(words(1,1200).title>0)
  assert.equal(words(1,1430).action,0)
  assert.equal(words(1,1590).links,0)
  assert.equal(words(1,1860).links,1)
  for(let age=0;age<=2000;age+=16){
    const {title,us,action,links}=words(1,age)
    assert(title>=us&&us>=action&&action>=links)
  }
})
test('scroll position remains the ceiling on slow scroll and reversal',()=>{
  assert.equal(words(.5,60000).title,0)
  assert.equal(words(.75,60000).action,0)
  assert.equal(words(.9,60000).action,1)
  assert.equal(words(.5,60000).links,0)
  for(let p=0;p<=1;p+=.01){
    const {title,us,action,links}=words(p,60000)
    assert(title>=us&&us>=action&&action>=links)
  }
})
