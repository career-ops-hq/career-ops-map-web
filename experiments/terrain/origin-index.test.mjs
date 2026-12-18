import test from 'node:test'
import assert from 'node:assert/strict'
import {originIndex} from './origin-index.mjs'

const town=(id,name,extra={})=>({id,country:'ES',name,region:'MD',lat:40,lon:-3,...extra})
const ids=places=>places.map(p=>p.id)
const none=()=>undefined

test('search names, aliases and compound words with stable ranking and market filters',()=>{
  const rows=[town(1,'Vitoria-Gasteiz',{aliases:['Gasteiz / Vitoria'],population:250000}),
    town(2,'Alcalá de Henares',{population:200000}),town(3,'Alcalá',{population:100}),
    town(4,'Villanueva de Alcalá',{population:900000}),town(5,'Alcalá de Guadaíra',{population:75000}),
    town(6,'Alcalá',{country:'MX',region:'OA',population:5000}),town(7,'Alcalá',{population:100})]
  const index=originIndex(rows,none)
  assert.equal(index.size,7)
  assert.deepEqual(ids(index.find('  ALCALA  ')),[6,3,7,2,5])
  assert.deepEqual(ids(index.find('alcalá','es',10)),[3,7,2,5,4])
  assert.deepEqual(ids(index.find('Alcala','MX')),[6])
  assert.deepEqual(ids(index.find('alc','ES',2)),[2,5])
  assert.deepEqual(ids(index.find('GASTEIZ / VITORIA')),[1])
  assert.deepEqual(ids(index.find('vitoria gasteiz')),[1])
  assert.deepEqual(ids(index.find('gasteiz')),[1])
  assert.deepEqual(ids(index.find('de hen')),[2])
  for(const query of ['a',' / ','unknown',''])assert.deepEqual(index.find(query),[])
  assert.deepEqual(index.find('alcala','ES',0),[])
  assert.deepEqual(ids(originIndex([...rows].reverse(),none).find('alcala','ES',10)),[3,7,2,5,4])
})

test('only expose public centre fields and exclude catalogue cities when rebuilding',()=>{
  const row=town(9,'Valdemoro',{aliases:['Valdemoro Centro'],population:80000,slug:'valdemoro'})
  const known=new Map()
  const lookup=id=>known.get(id)
  const index=originIndex([row],lookup)
  const publicPlace={id:9,country:'ES',name:'Valdemoro',region:'MD',lat:40,lon:-3,originOnly:true}
  assert.deepEqual(index.place(9),publicPlace)
  assert.deepEqual(index.place('9'),publicPlace)
  assert.deepEqual(index.find('valdemoro centro'),[publicPlace])
  for(const id of ['09','9.0','9e0',' 9',9.5,undefined])assert.equal(index.place(id),undefined)
  // The next catalogue edition includes a posting at this centre.
  known.set(9,{...publicPlace,originOnly:false})
  const rebuilt=originIndex([row],lookup)
  assert.equal(rebuilt.size,0)
  assert.equal(rebuilt.place(9),undefined)
  assert.deepEqual(rebuilt.find('valdemoro'),[])
})

test('reject malformed rows and duplicate IDs even if already in the catalogue',()=>{
  const good=town(1,'Example')
  const invalid=[null,{...good,id:0},{...good,id:'1'},{...good,id:1.5},
    {...good,country:'es'},{...good,country:12},{...good,name:' / '},{...good,region:null},
    {...good,lat:91},{...good,lon:-181},{...good,lat:NaN},{...good,aliases:'Example'},
    {...good,aliases:[null]},{...good,aliases:[' ']},{...good,population:-1},{...good,population:1.5}]
  for(const row of invalid)assert.throws(()=>originIndex([row],none),/Invalid origin row/)
  assert.throws(()=>originIndex([good,{...good,name:'Different'}],()=>good),/Invalid origin row/)
  assert.throws(()=>originIndex(null,none),/Invalid origin edition/)
  assert.throws(()=>originIndex([],null),/Invalid origin edition/)
  assert.equal(originIndex([],none).size,0)
})
