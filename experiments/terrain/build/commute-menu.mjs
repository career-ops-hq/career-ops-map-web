// Write a small, edition-specific list of search affordances. Route
// geometry, names of employers and posting IDs stay out of this artifact.
import {readFileSync,writeFileSync} from 'node:fs'
import {cityDB,meta} from '../../../catalog.mjs'
import {distanceKm} from '../../../search-geography.mjs'
import {drives,extraDrives} from '../files.mjs'
import {makeMenu} from '../departures.mjs'

const [out,...files]=process.argv.slice(2)
if(!out||!drives||process.env.MAP_COMMUTE_MENU)
  throw Error('Set the terrain and driving inputs only. Usage: node commute-menu.mjs out.json [names.json ...]')
if(process.env.MAP_ORIGIN_DRIVES&&!extraDrives)throw Error('Missing departure roads')
const rows=files.flatMap(file=>JSON.parse(readFileSync(file,'utf8')))
const menu=makeMenu({version:meta.version,places:cityDB.dictionary(),rows,drives,extra:extraDrives,distanceKm})
writeFileSync(out,JSON.stringify(menu),{flag:'wx'})
const budgets={}
for(const row of menu.origins){
  const key=row.drive?row.drive+' min':row.radius+' km'
  budgets[key]=(budgets[key]||0)+1
}
console.log(JSON.stringify({timedCities:menu.commute.length,candidates:rows.length,departures:menu.origins.length,budgets}))
