// Package a verified offline edition next to its .json and .routes/.
// Check every directed row before making the smaller index available.
import {readFileSync,writeFileSync} from 'node:fs'
import {basename} from 'node:path'
import {deferRoads,compactRoads} from './defer-roads.mjs'
import assert from 'node:assert/strict'
import {drivingIndex,packDriving} from '../driving-table.mjs'

const inputs=process.argv.slice(2)
const options=new Set()
while(['--compact','--defer'].includes(inputs[0]))options.add(inputs.shift())
assert(inputs.length,'Usage: node pack-drive.mjs [--defer] [--compact] region.json [region.json ...]')
for(const file of inputs){
  assert(file.endsWith('.json'))
  const out=file.slice(0,-5)+'.drive'
  const raw=readFileSync(file)
  const source=JSON.parse(raw)
  if(options.size&&source.routes){
    const folder=file.slice(0,-5)+'.routes'
    if(options.has('--defer'))source.routes=source.routes.map(row=>deferRoads(folder,row))
    if(options.has('--compact'))source.routes=source.routes.map(row=>compactRoads(folder,row))
  }
  const packed=packDriving(source)
  const index=drivingIndex(packed,out)
  const towns=new Map(source.rows.map(([id,lat,lon])=>[id,{id,lat,lon,country:index.country}]))
  const lookup=id=>towns.get(id)
  const routes=new Map(source.routes?.map(row=>[row[0],row]))
  let pairs=0
  for(const [origin,,,times] of source.rows){
    const place=lookup(origin)
    assert.deepEqual(Array.from(index.from(place,lookup)||[]),times)
    assert.equal(index.route(place),routes.get(origin)?.[1])
    assert.equal(index.paths.get(origin)?.more?.key,routes.get(origin)?.[2])
    pairs+=times.length
  }
  writeFileSync(out,packed,{flag:'wx'})
  console.log(JSON.stringify({name:basename(out),origins:index.origins.length,pairs,
    jsonBytes:raw.length,packedBytes:packed.length}))
}
