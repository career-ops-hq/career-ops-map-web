// Offline report of estimated driving times between town centres.
// Input: raw drive.py edition {country, rows: [[id, lat, lon, [[targetId, minutes], ...]], ...]}
// and catalogue places {id, country, lat, lon, ids: [non-remote posting ID, ...]}.
// Output: one row per edition centre absent from the catalogue. Each limit
// counts distinct reachable postings and towns with postings, inclusively.
// Totals count distinct postings and towns across all candidates, and the
// number of candidates with at least one reachable posting at each limit.
// Empty edition rows (including destination-only centres) remain candidates.
import {readFileSync} from 'node:fs'
import {pathToFileURL} from 'node:url'

const limits=[30,45,60]
const counts=()=>limits.map(()=>({jobs:new Set(),towns:new Set()}))
const report=bands=>Object.fromEntries(bands.map(({jobs,towns},i)=>[
  limits[i],{jobs:jobs.size,towns:towns.size}]))

export function originAccess({country,rows},places){
  const known=new Map(places.map(p=>[p.id,p]))
  const destinations=new Map()
  for(const [id,lat,lon] of rows){
    const p=known.get(id)
    if(p?.country===country&&p.lat===lat&&p.lon===lon&&p.ids.length)
      destinations.set(id,p.ids)
  }
  const results=[],all=counts(),origins=limits.map(()=>0)
  for(const [id,lat,lon,links] of rows){
    if(known.has(id))continue
    const bands=counts()
    for(const [target,minutes] of links){
      const ids=destinations.get(target)
      if(!ids||!Number.isFinite(minutes)||minutes<=0)continue
      for(const [i,limit] of limits.entries()){
        if(minutes>limit||bands[i].towns.has(target))continue
        bands[i].towns.add(target)
        all[i].towns.add(target)
        for(const posting of ids){
          bands[i].jobs.add(posting)
          all[i].jobs.add(posting)
        }
      }
    }
    for(const [i,band] of bands.entries())if(band.jobs.size)origins[i]++
    results.push({id,lat,lon,limits:report(bands)})
  }
  const totals=report(all)
  for(const [i,limit] of limits.entries())totals[limit].origins=origins[i]
  return {country,rows:results,totals}
}

// Keep all known centres, even when their postings are remote or outside
// this market. Retain posting IDs only for cities in the requested country.
export function catalogPlaces({cityIds,city,start,remote},places,country){
  const towns=places.map(({id,country,lat,lon})=>({id,country,lat,lon,ids:[]}))
  const known=new Map(towns.map(p=>[p.id,p]))
  // Packed ID columns must produce lists, not coerced numeric elements.
  const eligible=Array.from(cityIds,id=>{
    const p=known.get(id)
    return p?.country===country?p.ids:undefined
  })
  for(let id=1;id<=start.length-2;id++){
    if(remote[id])continue
    for(let i=start[id];i<start[id+1];i++)eligible[city[i]]?.push(id)
  }
  return towns
}

// Usage: node origins.mjs road-edition.json catalogue.json | --catalog
// The JSON file contains {towns: places}; --catalog reads the configured
// local catalogue directly. Only counts and centres are emitted.
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
  const [roads,catalogue]=process.argv.slice(2)
  if(!roads||!catalogue)throw Error('Usage: node origins.mjs road-edition.json catalogue.json | --catalog')
  const read=file=>JSON.parse(readFileSync(file,'utf8'))
  const edition=read(roads)
  let places
  if(catalogue==='--catalog'){
    const {cityDB,searchColumns}=await import('../../../catalog.mjs')
    const columns=searchColumns()
    places=catalogPlaces(columns,Array.from(columns.cityIds,id=>cityDB.place(id)),edition.country)
  }else places=read(catalogue).towns
  console.log(JSON.stringify(originAccess(edition,places),null,2))
}
