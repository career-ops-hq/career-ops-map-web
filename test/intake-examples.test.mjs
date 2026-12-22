import test from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {packExamples,restoreExamples,exampleReader} from '../community-examples.mjs'

const rows=Array.from({length:400},(_,i)=>({id:i+1,name:'City '+i,n:4}))
const order=rows.map(p=>p.id)
const changed=[rows[11],...rows.slice(0,11),...rows.slice(12,219),{...rows[219],n:6},
  ...rows.slice(220),{id:401,name:'First job',n:1}]
const original=key=>key==='world'?{places:rows}:key==='region'?{local:{places:rows}}:undefined
const sample={
  cityOrder:changed.map(p=>p.id),
  popular:{world:{places:changed},region:{local:{places:changed}},new:{places:changed},small:{places:rows.slice(2,5)}}
}
const packed=()=>JSON.parse(JSON.stringify(packExamples(sample,order,original)))

test('closed city lists restore exact order, previously unseen places and nested local results',()=>{
  const delta=packed()
  assert.deepEqual(delta.changes,['world','region'])
  assert.ok(JSON.stringify(delta.popular.world).length<JSON.stringify(sample.popular.world).length/10)
  assert.equal(JSON.stringify(restoreExamples(delta,order,original)),JSON.stringify(sample))
  assert.equal(rows[219].n,4)
})

test('incompatible base, bad ranges and changed literals cannot be served',()=>{
  for(const value of [[-1,10],[0,-1],[0,401],[3,200001],[1,1,1],{id:2,n:600}]){
    const bad=packed()
    bad.popular.world.places.chunks[0]=value
    assert.throws(()=>restoreExamples(bad,order,original),/Invalid community/)
  }
  assert.throws(()=>restoreExamples(packed(),[...order].reverse(),original),/Invalid community/)
  assert.throws(()=>restoreExamples(packed(),order,()=>undefined),/Invalid community/)
  const bad=packed()
  bad.changes.push('region')
  assert.throws(()=>restoreExamples(bad,order,original),/Invalid community/)
})

test('only the prepared full example can supply a prior geography',t=>{
  const db=new DatabaseSync(':memory:')
  t.after(()=>db.close())
  db.exec('create table examples(id integer primary key, bytes blob not null)')
  db.prepare('insert into examples values (3,?)').run(Buffer.from(JSON.stringify(original('region'))))
  const read=exampleReader(db,{examples:[['known',{full:3}],['broken',{full:5}]]})
  assert.deepEqual(read('known'),original('region'))
  assert.equal(read('3'),undefined)
  assert.throws(()=>read('broken'),/Invalid community/)
})
