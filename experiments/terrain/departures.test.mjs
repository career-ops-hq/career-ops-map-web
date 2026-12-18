import test from 'node:test'
import assert from 'node:assert/strict'
import {makeMenu,departureIndex} from './departures.mjs'
import {distanceKm} from '../../search-geography.mjs'

const city=(id,lat,country='ES')=>({id,name:'Town '+id,lat,lon:-3,region:'29',country})
const places=[city(1,40),city(2,40.5),city(3,41,'PT')]
const cities={place:id=>places.find(p=>p.id===id),slug:key=>key==='first'?places[0]:undefined}
const drives={asOf:'2026-10-10',from:p=>p.id===1?new Map([[2,45]]):undefined}
const times=new Map([[4,30],[5,35],[6,55]])
const extra={asOf:drives.asOf,from:p=>times.has(p.id)?new Map([[1,times.get(p.id)]]):undefined}
const rows=[city(4,40.3),city(5,40.2),city(6,40.45),city(7,40.1),city(8,41.2),city(9,43),city(1,40)]
const config={version:'v',cities,drives,extra}
const make=()=>makeMenu({...config,places,rows,distanceKm})

test('only an available budget is offered, without creating a local count or mixing countries',()=>{
  const menu=make()
  assert.deepEqual(menu.commute,[1])
  assert.deepEqual(menu.origins.map(p=>[p.id,p.drive||p.radius]),[[4,'30'],[5,'45'],[6,'60'],[7,'25'],[8,'100']])
  const index=departureIndex(menu,config)
  assert.equal(index.place('4').slug,'from-4')
  assert.equal(index.place('4').originOnly,true)
  assert.equal(index.place(1),undefined)
  assert.equal(index.place(9),undefined)
  assert.equal(index.slug('first'),places[0])
  assert.equal(index.slug('from-4'),index.place(4))
  assert.equal(index.slug('from-1'),places[0])
  assert.equal(index.slug('from-4x'),undefined)
  assert.equal(index.entries[0].commute,true)
  assert.equal(index.entries.at(-1).commute,undefined)
  for(const entry of index.entries){
    assert.equal(entry.originOnly,true)
    for(const k of ['lat','lon','population','n'])assert.equal(k in entry,false)
  }
})

test('a stale menu, colliding slug or ambiguous budget cannot silently select another route',()=>{
  for(const invalid of [{version:'stale'},{extraAsOf:'unknown'},{asOf:''},{schema:2},{commute:[-1]}])
    assert.throws(()=>departureIndex({...make(),...invalid},config))
  for(const bad of [{drive:'35'},{drive:'030'},{radius:'25'}]){
    const menu=make()
    Object.assign(menu.origins[0],bad)
    assert.throws(()=>departureIndex(menu,config))
  }
  assert.throws(()=>departureIndex(make(),{...config,cities:{...cities,slug:()=>places[0]}}))
  const updated=departureIndex(make(),{...config,cities:{...cities,place:id=>id===4?rows[0]:cities.place(id)}})
  assert.equal(updated.place(4),undefined)
  assert.equal(updated.slug('from-4'),rows[0])
  assert(!updated.entries.some(e=>e.value==='4'))
})
