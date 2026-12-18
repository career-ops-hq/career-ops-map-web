// Static map objects for a single origin. Drive time never displays an
// itinerary beyond one hour. Retain the shared road once in the first
// file. Only a Distance inspection may need the rest of the road network.
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {readFileSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {gunzipSync,gzipSync} from 'node:zlib'
import {decodeRoads} from '../routes.mjs'
import {packRoadFile} from './compact-roads.mjs'

const checksum=raw=>createHash('sha256').update(raw).digest('hex').slice(0,24)
const unpack=body=>gunzipSync(body,{maxOutputLength:8*1024*1024})
function pack(row,compact=false){
  const raw=compact?packRoadFile(row):Buffer.from(JSON.stringify(row))
  return {key:checksum(raw),body:gzipSync(raw)}
}

export function partitionRoads(row){
  // Renumber in first-use order so the optional part can refer to any
  // junction in the common prefix without duplicating a single arc.
  const numbers=new Map()
  function part(extended){
    const arcs=[],trips=[]
    for(const [id,m,path,centre] of row.trips){
      if((m===null)!==extended)continue
      const refs=path.map(old=>{
        if(!numbers.has(old)){
          numbers.set(old,numbers.size)
          arcs.push(row.arcs[old])
        }
        return numbers.get(old)
      })
      trips.push(extended?[id,m,refs,centre]:[id,m,refs])
    }
    return {schema:1,origin:row.origin,arcs,trips}
  }
  const first=part(false),second=part(true)
  assert.equal(numbers.size,row.arcs.length)
  second.offset=first.arcs.length
  return {first,second}
}

function save(folder,{key,body}){
  const file=join(folder,key)
  try{writeFileSync(file,body,{flag:'wx'})}
  catch(err){
    // Retrying an interrupted pack is safe. Never replace different data.
    if(err.code!=='EEXIST')throw err
    assert.equal(checksum(unpack(readFileSync(file))),key)
  }
}

// A second request is only worth the delay if there are enough bytes to
// save. Keep small towns and networks without long drives as single files.
// This pass can also run on an edition that already has supplements.
// Changing a supplement changes the immutable key embedded in its parent.
export function compactRoads(folder,[origin,key,more]){
  function load(name){
    assert.match(name,/^[a-f0-9]{24}$/)
    const raw=unpack(readFileSync(join(folder,name)))
    assert.equal(checksum(raw),name)
    return JSON.parse(raw)
  }
  const main=load(key)
  assert.equal(main.more,more)
  const base=decodeRoads(main,origin)
  if(more){
    const row=load(more)
    decodeRoads(row,origin,base)
    const rest=pack(row,true)
    save(folder,rest)
    main.more=rest.key
  }
  const first=pack(main,true)
  save(folder,first)
  return more?[origin,first.key,main.more]:[origin,first.key]
}

export function deferRoads(folder,[origin,key],minimum=4096){
  assert.match(key,/^[a-f0-9]{24}$/)
  const original=readFileSync(join(folder,key))
  const keep=[origin,key]
  if(original.length<=minimum)return keep
  const raw=unpack(original)
  assert.equal(checksum(raw),key)
  const source=JSON.parse(raw)
  if(!source.trips.some(t=>t[1]===null))return keep
  const {first,second}=partitionRoads(source)
  if(!first.trips.length)return keep
  const rest=pack(second)
  first.more=rest.key
  const main=pack(first)
  if(original.length-main.body.length<minimum)return keep
  const combined=decodeRoads(second,origin,decodeRoads(first,origin))
  assert.equal(combined.trips.size,source.trips.length)
  // Compare every itinerary to the original after remapping. Counts
  // alone would not reveal a turn following the wrong branch.
  const arcs=first.arcs.concat(second.arcs)
  for(const [id,m,path,centre] of source.trips){
    const trip=combined.trips.get(id)
    assert.equal(trip.minutes,m)
    assert.deepEqual(trip.centre,centre)
    assert.equal(path.length,trip.ids.length)
    for(let i=0;i<path.length;i++)assert.equal(arcs[trip.ids[i]],source.arcs[path[i]])
  }
  save(folder,rest)
  save(folder,main)
  return [origin,main.key,rest.key]
}
