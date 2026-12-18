// Calculate the selected map footprint from public city centres. The
// collector can acquire just these windows from one dated XYZ extract.
// No provider calls, job text or visitor location enter this step.
import {pathToFileURL} from 'node:url'

const rad=Math.PI/180
const edge=180-1e-8
export function coveragePlan(towns,base={},km=108){
  if(!(km>0&&km<=300))throw Error('Use a positive buffer up to 300 km')
  const arc=km/6371,dy=arc/rad
  const boxes=structuredClone(base)
  for(const {country,lon,lat} of towns){
    if(!/^[A-Z]{2}$/.test(country)||!Number.isFinite(lon)||!Number.isFinite(lat)||
      Math.abs(lon)>180||Math.abs(lat)>85)throw Error('Invalid map centre or outside the supported Mercator grid')
    // Longitude degrees are narrower near the poles. Split an island
    // across the date line instead of requesting the whole planet.
    const dx=Math.asin(Math.sin(arc)/Math.cos(rad*lat))/rad
    const west=lon-dx,east=lon+dx
    const south=Math.max(-85,lat-dy),north=Math.min(85,lat+dy)
    const group=boxes[country]??=[]
    group.push([Math.max(-180,west),south,Math.min(edge,east),north])
    if(west< -180)group.push([west+360,south,edge,north])
    if(east>180)group.push([-180,south,east-360,north])
  }
  return boxes
}

if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
  const {cityDB}=await import('../../../catalog.mjs')
  const {readFileSync}=await import('node:fs')
  const [base,...markets]=process.argv.slice(2)
  const towns=cityDB.dictionary().filter(p=>!markets.length||markets.includes(p.country))
  if(!towns.length)throw Error('No towns selected')
  process.stdout.write(JSON.stringify(coveragePlan(towns,base&&base!=='-'?JSON.parse(readFileSync(base)):{})))
}
