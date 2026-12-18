// No catalog, native graph, service or network is needed for these fixtures.
import assert from 'node:assert/strict'
import {test} from 'node:test'
import {join} from 'node:path'
import {drivingIndex,packDriving} from './driving-table.mjs'

const key='decaf000decaf000decaf000'
const data={schema:1,country:'GB',asOf:'2026-12-16',routes:[[89,key]],
  rows:[[90,54,-3,[]],[89,54,-3.04,[[90,5],[42,60]]],[42,54,-3.4,[[89,55]]]]}
const catalog=new Map(data.rows.map(([id,lat,lon])=>[id,{id,country:data.country,lat,lon}]))
const get=id=>catalog.get(id)

test('a packed edition stores directions, row boundaries, and just the public key',()=>{
  const bytes=packDriving(data)
  const graph=drivingIndex(bytes,join('assets','gb.drive'))
  assert.deepEqual(graph.origins,[89,42])
  assert.equal(graph.from(get(90),get),undefined)
  assert.deepEqual([...graph.from(get(89),get)],[[90,5],[42,60]])
  assert.deepEqual([...graph.from(get(42),get)],[[89,55]])
  assert.equal(graph.route(get(89)),key)
  assert.equal(graph.paths.get(89).file,join('assets','gb.routes',key))
  assert.equal(graph.route({...get(89),lon:-2}),undefined)
  assert.deepEqual([...graph.from(get(89),id=>id===42?{...get(id),lat:51}:get(id))],[[90,5]])
  // A digest is never allowed to break out of a directory.
  assert(!drivingIndex(packDriving({...data,routes:[[89,'../file']]}),'gb.drive').route(get(89)))
})

test('incomplete and corrupted releases are detected before any result is served',()=>{
  const ok=packDriving(data)
  for(const n of [0,5,20,45,ok.length-1]){
    assert.throws(()=>drivingIndex(ok.subarray(0,n)))
    const changed=Buffer.from(ok)
    changed[n]^=1
    assert.throws(()=>drivingIndex(changed))
  }
})

test('destination indices above 16 bits and every five-minute band survive packing',()=>{
  const rows=Array.from({length:65555},(_,n)=>[n+1,36,-4,[]])
  rows[0][3]=Array.from({length:12},(_,i)=>[65540+i,5*(i+1)])
  const graph=drivingIndex(packDriving({...data,rows,routes:[]}))
  const place=id=>({id,country:'GB',lat:36,lon:-4})
  assert.deepEqual([...graph.from(place(1),place)],rows[0][3])
})

test('a distance-only road can be looked up without enabling a time filter',()=>{
  const dataOnly={...data,distanceOnly:[90],routes:[[90,key]],rows:data.rows.map(([id,x,y])=>[id,x,y,[]])}
  const index=drivingIndex(packDriving(dataOnly),join('assets','gb.drive'))
  assert.deepEqual(index.origins,[90])
  assert.equal(index.route(get(90)),key)
  assert.equal(index.from(get(90),get),undefined)
  assert.equal(index.route({...get(90),lat:56}),undefined)
  assert.equal(index.route(get(89)),undefined)
  assert.equal(index.from(get(89),get),undefined)
  for(const distanceOnly of [[89],[90,90],[0],true])assert.throws(()=>packDriving({...dataOnly,distanceOnly}))
  assert.throws(()=>packDriving({...data,distanceOnly:[89]}))
})
