import test from 'node:test'
import assert from 'node:assert/strict'
import {availability} from './build/availability.mjs'
import {drivingIndex,drivingLibrary} from './files.mjs'

test('actual coverage counts a job once and excludes jobs already at every incoming origin',()=>{
  const rows1=[[1,51,0,[[2,25]]],[2,51.1,0,[[1,30],[3,40]]],[3,51.3,0,[]]]
  const rows2=[[4,38,-3,[[5,15]]],[5,38.1,-3,[]]]
  const table=(country,rows)=>drivingIndex({schema:1,country,asOf:'2026-12-16',rows})
  const library=drivingLibrary([table('GB',rows1),table('ES',rows2)])
  const towns=[...rows1,...rows2].map(([id,lat,lon])=>({id,country:id<=3?'GB':'ES',lat,lon}))
  // 1 at both GB origins, 2 only at a reachable destination, 3 in two
  // markets, 4 remote, 5 without a place, 6 only at a one-way origin.
  const columns={cityIds:[1,2,3,4,5],city:[0,1,2,0,3,4,4,3],
    start:[0,0,2,3,6,7,7,8],remote:[0,0,0,0,1,0,0]}
  assert.deepEqual(availability(columns,towns,library),{
    mapped:4,origins:3,pairs:4,atOrigins:3,additional:2,countries:[
      {country:'ES',origins:1,pairs:1,atOrigins:2,additional:0},
      {country:'GB',origins:2,pairs:3,atOrigins:2,additional:2}
    ]})
})
