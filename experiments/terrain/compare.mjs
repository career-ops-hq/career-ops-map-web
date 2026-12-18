// Run offline against the same operator catalog and road tables as the preview.
// Compare sets of posting IDs because a faster route may add jobs in one town
// and lose some in another. No user locations or search history are needed.
import assert from 'node:assert/strict'
import {cityDB,meta,search,searchIndex} from '../../catalog.mjs'
import {drives} from './files.mjs'

const origins=process.argv.slice(2)
assert(origins.length,'Provide one or more city IDs, e.g. 3117735 5391959')
assert(!process.env.MAP_SITE_ORIGIN&&drives,'Enable the private road tables')
const index=searchIndex(),all=index.select('',0,null)
for(const city of origins){
  const origin=cityDB.place(city)
  assert(origin,'Unknown city '+city)
  const times=drives.from(origin,cityDB.place)
  assert(times,'No driving table for '+origin.name)
  const p=new URLSearchParams({country:origin.country,city,radius:'0'})
  const {vicinity}=search(p,times)
  const km=new Set(),car=new Set()
  for(const town of vicinity.towns){
    const place=cityDB.place(town.id)
    const byDistance=town.km<=25
    const byCar=town.id===origin.id||times.get(town.id)<=30
    if(!byDistance&&!byCar)continue
    for(const id of index.selectedCity(all,place)){
      if(byDistance)km.add(id)
      if(byCar)car.add(id)
    }
  }
  assert.equal(km.size,vicinity.totals[25])
  assert.equal(car.size,vicinity.driveTotals[30])
  let both=0
  for(const id of km)if(car.has(id))both++
  console.log(JSON.stringify({built:meta.built,country:origin.country,city:origin.name,
    km:vicinity.totals,minutes:vicinity.driveTotals,
    both,only25km:km.size-both,only30min:car.size-both}))
}
