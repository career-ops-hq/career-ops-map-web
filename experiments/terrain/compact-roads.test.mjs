import test from 'node:test'
import assert from 'node:assert/strict'
import {packRoadFile} from './build/compact-roads.mjs'
import {readRoadFile,decodeRoads} from './routes.mjs'

// A common stem, a fork in non-sequential order, a disconnected start,
// a crossing of longitude 180 and a return to a previous trip ID.
const row={schema:1,origin:1234567,arcs:[
  [0,0,-120,119,120,-119,2039,-2040],
  [2039,-2040,2040,-2041],
  [2039,-2040,-2040,2041],
  [18000000,4500000,-35999997,12],
  [-17999997,4500012,-3,0]
],trips:[
  [2643743,5,[0,1]],
  [3100000,60,[0,2]],
  [7,null,[3,4],[-179.999987654321,45.00012]]
]}

test('round trip preserves every turn, reference, time and precise town centre',()=>{
  const encoded=packRoadFile(row)
  const padded=Buffer.concat([Buffer.alloc(7),encoded,Buffer.alloc(3)])
  assert.deepEqual(readRoadFile(padded.subarray(7,-3)),row)
  const payload=Uint8Array.from(encoded).buffer
  assert.deepEqual(decodeRoads(payload,row.origin),decodeRoads(row,row.origin))
  assert.throws(()=>decodeRoads(payload,row.origin+1))
  assert.throws(()=>packRoadFile({...row,privateMetadata:'extra field'}))
})

test('incomplete or inconsistent files cannot invent a drive',()=>{
  const encoded=packRoadFile(row)
  for(let n=0;n<encoded.length;n++)assert.throws(()=>readRoadFile(encoded.subarray(0,n)))
  assert.throws(()=>readRoadFile(Buffer.concat([encoded,Buffer.from([0])])))
  const magic=[82,84,69,49]
  for(const sample of [
    [...magic,3,1,1,0,0,0,0],
    [...magic,0,1,1,1,1,0,0,0], // first arc refers to an unavailable junction
    [...magic,0,1,1,0,255,255,255,255,255,255,0,0], // overlong delta
    [...magic,0,1,1,128,128,128,128,63,0,0,0] // enormous line
  ])assert.throws(()=>readRoadFile(Uint8Array.from(sample)))
  // A correct wire representation is still subject to the normal map rules.
  const broken=packRoadFile({...row,trips:[[10,10,[1,3]]]})
  assert.throws(()=>decodeRoads(Uint8Array.from(broken).buffer,row.origin))
})
