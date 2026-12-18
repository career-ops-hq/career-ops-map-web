import test from 'node:test'
import assert from 'node:assert/strict'
import {fixture} from '../../test/catalog-fixture.mjs'
import {geography} from '../../search-geography.mjs'
import {resultsIndex} from '../../search-results.mjs'

const center={id:999,country:'ES',name:'Origin',region:'29',lat:0,lon:0,originOnly:true}
const times=new Map([[1,45],[2,55],[3,15],[5,10],[999,5]])
const totals={0:0,25:3,50:4,100:5}
const driveTotals={0:0,30:2,45:4,60:4}

test('an origin outside the catalog has no jobs, even at shared coordinates',t=>{
  const {index,columns,cityDB}=fixture(t)
  assert(!columns.cityIds.includes(center.id))
  const region=index.region(index.select('',0),'ES')
  const geo=geography(columns,cityDB,{})
  const area=geo.neighborhood(region.ids,center,region.local,true,times)
  assert.deepEqual(area.towns.map(({id,extra})=>[id,extra]),[[999,0],[1,2],[2,1],[3,1],[4,1]])
  assert.equal(area.towns[1].km,0)
  assert.deepEqual(area.totals,totals)
  assert.deepEqual([...area.cards],[1,2,3,4,7])
  assert.deepEqual([...area.bands],[25,25,50,100,25])
  assert.deepEqual([...area.journeys],[45,15,15,255,45])
  assert.deepEqual(area.drive,[[1,45,2],[2,55,0],[3,15,2]])
  assert.deepEqual(area.driveTotals,driveTotals)
  assert.deepEqual(area.driveOverlap,{25:{30:1,45:3,60:3},50:{30:2,45:4,60:4}})
  assert.deepEqual([...area.samples],[0,7,2,3,4])
  assert.deepEqual([...area.sampleBands],[0,25,25,50,100])
  assert.deepEqual([...area.sampleTimes],[0,45,15,15,255])
  const without=geo.neighborhood(region.ids,center,region.local,true)
  assert.deepEqual(without.totals,totals)
  assert.equal(without.drive,null)
  assert.equal(without.journeys,null)
  assert.equal(without.sampleTimes,null)
  const unrouted=geo.neighborhood(region.ids,center,region.local,true,new Map())
  assert.deepEqual(unrouted.driveTotals,{0:0,30:0,45:0,60:0})
  assert.deepEqual([...unrouted.journeys],[255,255,255,255,255])
  for(const [km,ids] of [[0,[]],[25,[1,2,7]],[50,[1,2,3,7]],[100,[1,2,3,4,7]]]){
    const result=index.nearby(region,center,km)
    assert.deepEqual([...result.ids],ids)
    assert.deepEqual(result.totals,totals)
  }
  for(const [minutes,ids] of [[30,[2,3]],[45,[1,2,3,7]],[60,[1,2,3,7]]]){
    const result=index.nearby(region,center,0,times,minutes)
    assert.deepEqual([...result.ids],ids)
    assert.deepEqual(result.driveTotals,driveTotals)
    assert.deepEqual(result.sampleLimits(4),[100,255])
    assert.equal(result.sampleLimits(5),undefined)
  }
  const empty=index.region(index.select('NoSuchPosting',0),'ES')
  const result=index.nearby(empty,center,0,times,30)
  assert.deepEqual([...result.ids],[])
  assert.deepEqual(result.towns,[{id:999,km:0,extra:0}])
  assert.deepEqual(result.totals,{0:0,25:0,50:0,100:0})
  assert.deepEqual(result.driveTotals,{0:0,30:0,45:0,60:0})
  assert.deepEqual(result.drive,[])
  const noRoute=index.nearby({...region,key:'no-route'},center,0,new Map(),60)
  assert.deepEqual([...noRoute.ids],[])
  assert.deepEqual(noRoute.totals,totals)
  assert.deepEqual(noRoute.driveTotals,{0:0,30:0,45:0,60:0})
})

test('an origin-only catchment has identical results on the large-market index and scan paths',t=>{
  const rows=[
    ['Engineer','North','ES PT',0,9,10,[1,2,5]],
    ['Engineer','North','ES',0,2,3,[2,3]],
    ['Engineer','North','ES',0,1,1,[3,4]],
    ['Engineer','North','ES',0,0,0,[4]],
    ['Engineer','North','PT',0,0,0,[5]],
    ['Engineer','North','ES',0,0,0,[1]]
  ]
  while(rows.length<32769)rows.push(['Analyst','North','ES',0,0,0,[]])
  const {db,columns,cityDB,meta}=fixture(t,rows)
  let lookups=0,miss=false
  const tracked={prepare(sql){
    if(!sql.includes('select card from cities.links where city in'))return db.prepare(sql)
    const stmt=db.prepare(sql)
    return {get(...args){
      lookups++
      return miss?{ids:'[]'}:stmt.get(...args)
    }}
  }}
  const index=resultsIndex(tracked,columns,cityDB,{ES:[0,0],PT:[0,.1]},meta)
  const region=index.region(index.select('',0),'ES')
  assert.equal(region.ids.length,32768)
  assert(region.wholeMarket)
  const scan={...region,key:'scan',wholeMarket:false}
  const fallback={...region,key:'fallback'}
  function read(region){
    const result=index.nearby(region,center,0,times,60)
    const {sampleLimits,...data}=result
    const distances=[0,25,50,100].map(km=>index.nearby(region,center,km,times).ids)
    return {...data,distances,limits:[1,2,3,4,5,6].map(sampleLimits)}
  }
  const expected=read(scan)
  assert.equal(lookups,0)
  assert.deepEqual(read(region),expected)
  assert.equal(lookups,1)
  miss=true
  assert.deepEqual(read(fallback),expected)
  assert.equal(lookups,2)
  assert.deepEqual([...expected.ids],[1,2,3,6])
  assert.deepEqual(expected.distances.map(ids=>[...ids]),[[],[1,2,6],[1,2,3,6],[1,2,3,4,6]])
  assert.deepEqual(expected.totals,totals)
  assert.deepEqual(expected.driveTotals,driveTotals)
})
