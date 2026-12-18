// Synthetic city, company and role shards. No catalogue or network required.
import test from 'node:test'
import assert from 'node:assert/strict'
import model from './model.js'

const {index,phrase,partsFor,norm,shard,interpretations,filters,submission,refine}=model
const rows=[
  {type:'city',name:'London',cc:'GB',value:'1',commute:true},
  {type:'city',name:'London',cc:'CA',value:'2'},
  {type:'city',name:'Madrid',cc:'ES',value:'3',commute:true},
  {type:'city',name:'Valdemoro',cc:'ES',value:'4',originOnly:true,drive:'45'},
  {type:'country',name:'United Kingdom',cc:'GB',value:'GB'},
  {type:'country',name:'Spain',cc:'ES',value:'ES',aliases:['España']},
  {type:'role',name:'Waiter'},{type:'company',name:'Acme'}
].map(index)
function read(q,country){
  const keys=new Set([q,...partsFor(q)].map(t=>shard(norm(t))))
  const lookup=s=>keys.has(shard(s))?rows.filter(e=>e.terms.some(t=>shard(t)===shard(s))):[]
  return interpretations(q,lookup,rows,country)
}
const plans=(q,country)=>read(q,country).map(filters)
const london={country:'GB',city:'1',radius:'25'}
const waiter={entities:'[["role","Waiter"]]'}

test('outskirts and nearby phrases offer a radius for confirmation, including the centre',()=>{
  for(const q of ['camarero en las afueras de Londres','camarero en los alrededores de Londres',
    'camarero cerca de Londres','waiter on the outskirts of London, UK','waiter near London UK']){
    const parsed=phrase(q)
    assert.deepEqual(parsed.review,{nearby:true},q)
    assert.equal(parsed.radius,'25')
    const options=read(q)
    assert.deepEqual(options.map(filters),[{...london,...waiter}],q)
    assert.deepEqual(options[0].find(e=>e.type==='city').review,parsed.review)
    for(const n of [undefined,0,50])assert.equal(submission(n,options.map(entries=>({entries,count:n}))),'choose')
  }
  assert.deepEqual(plans('trabajos en las afueras de Londres'),[london])
  assert.deepEqual(plans('near Valdemoro'),[{country:'ES',city:'4',radius:'25'}])
  assert.deepEqual(plans('desde Valdemoro'),[{country:'ES',city:'4',drive:'45'}])
})

test('keep both Londons, existing locations and literal terms distinct',()=>{
  assert.deepEqual(plans('near London'),[london,{country:'CA',city:'2',radius:'25'}])
  assert.deepEqual(plans('near London','GB'),[london])
  assert.deepEqual(plans('near London, UK','ES'),[])
  assert.equal(refine([rows[2]],read('near Londres')[0]),undefined)
  assert.deepEqual(plans('C++ field specialist near London, UK'),[{...london,q:'C++ field specialist'}])
  for(const q of ['jobs at Acme near London, UK','empleo en Acme cerca de Londres'])
    assert.deepEqual(plans(q),[{...london,employer:'Acme',exact:'1'}],q)
  assert.deepEqual(plans('remote jobs near London, UK'),[{...london,remote:'1'}])
  assert.deepEqual(plans('camarero en remoto cerca de Londres'),[{...london,...waiter,remote:'1'}])
  const [eligible]=read('en remoto desde España cerca de Madrid')
  assert.deepEqual(filters(eligible),{country:'ES',city:'3',radius:'25',from:'ES'})
  assert.equal(eligible.find(e=>e.review).review.nearby,true)
  const [combined]=read('remote from Spain near Valdemoro for European companies')
  assert.deepEqual(filters(combined),{country:'ES',city:'4',radius:'25',from:'ES'})
  assert.equal(combined.find(e=>e.review).review.employers,'Europe')
  assert.deepEqual(plans('trabajo en remoto desde España'),[{from:'ES'}])
  assert.deepEqual(plans('camarero en Londres'),[{country:'GB',city:'1',...waiter}])
})

test('do not infer a trip, choose another place or override an explicit budget',()=>{
  for(const q of ['waiter not near London','camarero no en las afueras de Madrid','near Spain',
    'cerca de Acme','cerca de Londrs','cerca de Madrid en Londres','near London or Madrid',
    'cerca de Londres, España','near Nowhere','20 min near Madrid','15 km cerca de Londres'])
    assert.deepEqual(plans(q),[],q)
  for(const [q,budget] of [
    ['waiter within 50 km of Madrid',{radius:'50'}],['camarero cerca de Madrid a 100 km',{radius:'100'}],
    ['waiter within a 45 minute drive of Madrid',{drive:'45'}],['camarero a 30 min de Madrid',{drive:'30'}]
  ]){
    assert.equal(phrase(q).review,undefined,q)
    assert.deepEqual(plans(q),[{country:'ES',city:'3',...waiter,...budget}],q)
  }
})
