import test from 'node:test'
import assert from 'node:assert/strict'
import {comparisons,compareLimits} from './build/comparisons.mjs'

test('one multi-office posting can be inside both limits through different towns',()=>{
  const places=[0,.05,.4,.5,.7,.01].map((lon,id)=>({id:id+1,lat:0,lon,country:id===5?'GB':'ES'}))
  const library={from:p=>p.id===1?new Map([[3,30],[4,45],[5,60]]):undefined}
  // One posting in the origin, one local only, one in both via different
  // offices, one per time band and the final one across a national border.
  const data={cityIds:places.map(p=>p.id),start:[0,0,2,3,5,6,7,8,9],city:[0,2,1,1,2,2,3,4,5]}
  const [row]=comparisons(data,places,library)
  assert.equal(row.city,1)
  assert.equal(row.radius,3)
  assert.deepEqual(row.totals,[3,4,5])
  assert.deepEqual(row.common,[2,2,2])
})

test('reset all membership flags after each origin, including at the date line',()=>{
  const places=[179.97,-179.97,-179.4].map((lon,i)=>({id:i+1,lat:5,lon,country:'US'}))
  const data={cityIds:[1,2,3],start:[0,0,1,2,3],city:[0,1,2]}
  const library={from:p=>new Map([[p.id===1?2:1,40]])}
  const rows=comparisons(data,places,library)
  assert.deepEqual(rows.map(x=>x.radius),[2,2,1])
  assert.deepEqual(rows.map(x=>x.common),[[1,2,2],[1,2,2],[1,1,1]])
  assert.deepEqual(comparisons(data,places,null),[])
})

test('equal totals can swap jobs and each origin has at most one first improvement',()=>{
  const rows=[
    {city:2,radius:5,totals:[5,6,6],common:[4,5,5]},
    {city:3,radius:3,totals:[3,3,4],common:[3,3,3]},
    {city:4,radius:7,totals:[4,4,4],common:[4,4,4]},
  ]
  assert.deepEqual(compareLimits(rows),{origins:3,noDriveGain:1,vs25km:[
    {minutes:30,changed:2,exchanged:1,equalButDifferent:1,addsToCity:1,firstGain:1},
    {minutes:45,changed:2,exchanged:0,equalButDifferent:0,addsToCity:1,firstGain:0},
    {minutes:60,changed:3,exchanged:0,equalButDifferent:0,addsToCity:2,firstGain:1},
  ]})
  assert.equal(compareLimits([]).origins,0)
})
