import test from 'node:test'
import assert from 'node:assert/strict'
import {catalogPlaces,originAccess} from './build/origins.mjs'

const town=(id,ids,extra={})=>({id,country:'ES',lat:40,lon:id/10,ids,...extra})
const row=(id,links=[])=>[id,40,id/10,links]

test('inclusive limits deduplicate postings and towns across links and origins',()=>{
  const places=[town(1,[100,100,101]),town(2,[101,102]),town(3,[102,103]),town(4,[104])]
  const rows=[row(10,[[1,30],[1,25],[2,45],[3,60],[4,65]]),
    row(11,[[2,30],[3,45]]),...places.map(p=>row(p.id))]
  assert.deepEqual(originAccess({country:'ES',rows},places),{
    country:'ES',rows:[
      {id:10,lat:40,lon:1,limits:{30:{jobs:2,towns:1},45:{jobs:3,towns:2},60:{jobs:4,towns:3}}},
      {id:11,lat:40,lon:1.1,limits:{30:{jobs:2,towns:1},45:{jobs:3,towns:2},60:{jobs:3,towns:2}}}
    ],totals:{30:{jobs:3,towns:2,origins:2},45:{jobs:4,towns:3,origins:2},60:{jobs:4,towns:3,origins:2}}
  })
})

test('exclude known origins and stale, foreign, missing or empty destinations',()=>{
  const places=[town(1,[]),town(2,[101],{lat:40.001}),town(3,[102],{country:'PT'}),
    town(4,[103]),town(5,[104],{lon:0.501})]
  const rows=[row(10,[[1,10],[2,10],[3,10],[4,10],[5,10],[99,10]]),row(11),
    row(1),row(2),row(3),row(5)]
  const zero={jobs:0,towns:0}
  assert.deepEqual(originAccess({country:'ES',rows},places),{
    country:'ES',rows:[10,11].map(id=>({id,lat:40,lon:id/10,limits:{30:zero,45:zero,60:zero}})),
    totals:{30:{...zero,origins:0},45:{...zero,origins:0},60:{...zero,origins:0}}
  })
})

test('catalogue columns retain only local non-remote posting IDs and every known centre',()=>{
  const expected=[town(1,[1]),town(2,[1,4]),town(3,[],{country:'PT'}),town(4,[]),town(5,[])]
  const places=expected.map(({id,country,lat,lon})=>({id,country,lat,lon}))
  // Posting 1 spans three cities in two markets, 2 is remote, 3 is
  // foreign, 4 is local and 5 has no location. City 4 has no links.
  const columns={cityIds:[3,1,5,4,2],city:Uint32Array.from([1,4,0,2,1,0,4]),
    start:Uint32Array.from([0,0,3,5,6,7,7]),remote:Uint8Array.from([0,0,1,0,0,0])}
  const converted=catalogPlaces(columns,places,'ES')
  assert.deepEqual(converted,expected)
  const packed={...columns,cityIds:Uint32Array.from(columns.cityIds)}
  assert.deepEqual(catalogPlaces(packed,places,'ES'),expected)
  const edition={country:'ES',rows:[row(10,[[1,30],[2,45],[3,30],[4,30],[5,30]]),
    ...places.map(p=>row(p.id))]}
  const report=originAccess(edition,converted)
  assert.deepEqual(report,originAccess(edition,expected))
  assert.deepEqual(report.rows,[{id:10,lat:40,lon:1,
    limits:{30:{jobs:1,towns:1},45:{jobs:2,towns:2},60:{jobs:2,towns:2}}}])
})
