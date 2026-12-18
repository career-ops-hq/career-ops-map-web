// Offline only. Compact the actual geometry, never instructions for the
// routing engine. Both representations must reconstruct the same network.
import assert from 'node:assert/strict'
import {readRoadFile} from '../routes.mjs'

// RTE1 followed by 0 (standalone), 1 (has a supplement) or 2 (supplement).
// All identifiers and counts are unsigned base-128 integers. Differences
// are zigzag encoded. See readRoadFile for the short coordinate encoding.
export function packRoadFile(row){
  const out=[82,84,69,49,row.more?1:row.offset!==undefined?2:0]
  function put(n){
    assert(Number.isSafeInteger(n)&&n>=0&&n<2**35)
    while(n>=128){
      out.push((n&127)|128)
      n=Math.floor(n/128)
    }
    out.push(n)
  }
  const zig=n=>n<0?-2*n-1:2*n
  function delta(n){
    const value=zig(n)
    if(value<240)out.push(value)
    else if(value<4080)out.push(240+((value-240)>>8),(value-240)&255)
    else{out.push(255);put(value-4080)}
  }
  put(row.origin)
  if(row.more)out.push(...Buffer.from(row.more,'hex'))
  if(row.offset!==undefined)put(row.offset)
  // Arcs are in first-use order. Most start at the preceding end. At
  // a fork use an earlier end by index, or fall back to a relative start.
  // Never infer that two coincident positions share a road. Each trip's
  // ordered list of arc IDs below retains the original topology.
  const ends=new Map()
  let x=0,y=0
  put(row.arcs.length)
  for(const [i,path] of row.arcs.entries()){
    const moved=path[0]!==x||path[1]!==y
    put(path.length-4+Number(moved))
    if(moved){
      const ref=ends.get(path[0]*2e7+path[1])??0
      put(ref)
      if(!ref){put(zig(path[0]-x));put(zig(path[1]-y))}
      x=path[0];y=path[1]
    }
    for(let j=2;j<path.length;j+=2){
      delta(path[j]);delta(path[j+1])
      x+=path[j];y+=path[j+1]
    }
    // Encoded longitude and latitude are integers in 1e-5 degrees.
    // The stride exceeds the entire latitude range. Even the largest
    // key is below 2^53 and can be compared without loss of precision.
    ends.set(x*2e7+y,i+1)
  }
  put(row.trips.length)
  let last=0
  for(const [to,minutes,ids,centre] of row.trips){
    put(zig(to-last))
    last=to
    put((minutes??0)/5)
    if(!minutes){
      // A stale long drive is detected by exact centre equality. These
      // coordinates must never be rounded to the arc grid.
      const pair=Buffer.alloc(16)
      pair.writeDoubleLE(centre[0],0)
      pair.writeDoubleLE(centre[1],8)
      out.push(...pair)
    }
    put(ids.length)
    let prev=0
    for(const id of ids){put(zig(id-prev));prev=id}
  }
  const raw=Buffer.from(out)
  assert.deepEqual(readRoadFile(raw),row)
  return raw
}
