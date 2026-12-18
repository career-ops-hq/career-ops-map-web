// Exercise the browser's prefetch boundary with a synthetic dictionary.
import test from 'node:test'
import assert from 'node:assert/strict'
import model from './model.js'

const {index,partsFor,norm,shard,interpretations,merge,filters,submission}=model
const city=(name,value,props={})=>index({type:'city',cc:'ES',name,value,...props})
const madrid=city('Madrid','1',{commute:true})
const origin=city('Valdemoro','2',{originOnly:true,drive:'45',aliases:['Valde']})
const radial=city('Alcorcón','3',{originOnly:true,radius:'50'})
const other=city('Sevilla','4')
const rows=[madrid,origin,radial,other,index({type:'country',name:'Spain',cc:'ES',value:'ES',aliases:['España']}),
  index({type:'role',name:'Nurse'}),index({type:'role',name:'Data engineer'})]
function read(q,dict=rows){
  const keys=new Set([q,...partsFor(q)].map(t=>shard(norm(t))))
  const lookup=s=>keys.has(shard(s))?dict.filter(e=>e.terms.some(t=>shard(t)===shard(s))):[]
  return interpretations(q,lookup,dict)
}
const plans=(q,dict)=>read(q,dict).map(filters)
const data={entities:'[["role","Data engineer"]]'}
const nurse={entities:'[["role","Nurse"]]'}

test('driving clauses give a single editable city and require confirmation',()=>{
  for(const [q,city,drive,role] of [
    ['ingeniero de datos a 45 minutos en coche desde Valdemoro','2','45',data],
    ['trabajos a 30 min de Valdemoro','2','30'],
    ['data engineer within a 45 minute drive of Madrid','1','45',data],
    ['nurse within 30 min of Madrid','1','30',nurse],
    ['Enfermera a 60min en coche de Madrid, España','1','60',nurse],
    ['within a 60-minute drive from Madrid','1','60'],
    ['a 45 minutos de Madrid en coche','1','45'],
    ['nurse within 30 minutes of Madrid by car','1','30',nurse],
    ['jobs within 45 minutes by car of Madrid','1','45'],
    ['30 minutos desde Valdemoro','2','30']
  ]){
    const options=read(q)
    assert.deepEqual(options.map(filters),[{country:'ES',city,drive,...role}],q)
    assert.equal(submission(0,options.map(entries=>({entries,count:4}))),'choose')
  }
})

test('unsupported journeys and durations never default to a driving filter',()=>{
  for(const q of ['a 30 min de Sevilla','a 30 min de Alcorcón','within 45 minutes of Spain',
    'a 20 min desde Valdemoro','within 90 mins from Valdemoro','a 30 min en tren desde Valdemoro',
    'within 60 minutes by bus from Valdemoro','jornada de 30 minutos en Valdemoro',
    'nurse 30 minute shift in Valdemoro','turno de 45 minutos desde Madrid',
    'a 30 min de Madrid a 25 km','within 60 minutes of nowhere','desde Madrid',
    'within 60 minutes of Madrid by train','30 min a 45 min de Madrid']){
    assert.deepEqual(plans(q),[],q)
  }
  assert.deepEqual(plans('remote from Spain'),[{from:'ES'}])
  assert.deepEqual(plans('en remoto desde Valdemoro'),[{from:'ES'}])
  assert.deepEqual(plans('a 45 min de Madrid',[{...madrid,commute:false,drive:'20'}]),[])
})

test('supplemental origins always have a budget, with explicit distance or time taking priority',()=>{
  const around={country:'ES',city:'2',drive:'45'}
  assert.deepEqual(plans('data engineer en Valdemoro'),[{...around,...data}])
  for(const q of ['Valdemoro','desde Valdemoro','jobs from Valdemoro'])assert.deepEqual(plans(q),[around])
  assert.deepEqual(plans('Alcorcon'),[{country:'ES',city:'3',radius:'50'}])
  assert.deepEqual(plans('a 25 km de Valdemoro'),[{country:'ES',city:'2',radius:'25'}])
  assert.deepEqual(plans('a 60 min de Alcorcón',[{...radial,commute:true}]),[{country:'ES',city:'3',drive:'60'}])
  assert.deepEqual(plans('data engineer en Valdemoro',rows.map(e=>e===origin?{...e,drive:'0'}:e)),[])
  assert.deepEqual(plans('Valdemoro'),[around])
})

test('only an unambiguous full origin name gets a standalone proposal',()=>{
  for(const q of ['Madrid','Valde','Valdemor','Nurse'])assert.deepEqual(plans(q),[])
  for(const e of [city('Valdemoro','5',{n:2}),index({type:'company',name:'Valdemoro'})])
    assert.deepEqual(plans('Valdemoro',[...rows,e]),[])
  assert.deepEqual(plans('data engineer en Madrid'),[{country:'ES',city:'1',...data}])
})

test('a journey replaces a place in either order, ordinary cities still combine',()=>{
  const [[trip]]=read('a 30 min de Madrid')
  for(const [a,b] of [[origin,madrid],[other,origin],[radial,origin],[trip,other],[other,trip]]){
    assert.deepEqual(merge([a],b),[b])
    assert.deepEqual(filters([a,b]),filters([b]))
    assert.equal(model.refine([a],[b]),undefined)
  }
  assert.deepEqual(filters(merge([madrid],other)),{country:'ES',entities:'[["city","1"],["city","4"]]'})
})
