// Compare real directed links with the planning estimate in priorities.mjs.
// Use the same non-remote posting population. Counts describe the catalog,
// never where visitors live, what they searched for, or potential demand.
import {pathToFileURL} from 'node:url'

export function availability({cityIds,city,start,remote},places,library){
  const towns=new Map(places.map(p=>[p.id,p]))
  const lookup=id=>towns.get(id)
  const summary=()=>({origins:0,pairs:0,atOrigins:0,additional:0})
  const countries=new Map(),origins=new Set(),incoming=new Map()
  const all=summary()
  for(const id of cityIds){
    const from=lookup(id)
    const row=library?.from(from,lookup)
    if(!row?.size)continue
    origins.add(id)
    if(!countries.has(from.country))countries.set(from.country,summary())
    const stat=countries.get(from.country)
    stat.origins++
    all.origins++
    stat.pairs+=row.size
    all.pairs+=row.size
    for(const to of row.keys()){
      if(!incoming.has(to))incoming.set(to,[])
      incoming.get(to).push(id)
    }
  }
  // An additional job is reachable in <=60 min from at least one other
  // mapped origin where the same posting ID is *not* already listed.
  // Keep each ID once globally and once within each relevant country,
  // even when a job lists several offices on both sides of a border.
  const at=new Set(),extra=new Set(),offices=new Set()
  let mapped=0
  for(let id=1;id<=start.length-2;id++){
    if(remote[id]||start[id]===start[id+1])continue
    mapped++
    offices.clear()
    at.clear()
    extra.clear()
    for(let i=start[id];i<start[id+1];i++)offices.add(cityIds[city[i]])
    for(const town of offices){
      const country=lookup(town).country
      if(origins.has(town))at.add(country)
      if(!extra.has(country)&&incoming.get(town)?.some(from=>!offices.has(from)))extra.add(country)
    }
    if(at.size)all.atOrigins++
    if(extra.size)all.additional++
    for(const country of at)countries.get(country).atOrigins++
    for(const country of extra)countries.get(country).additional++
  }
  return {mapped,...all,countries:[...countries].map(([country,s])=>({country,...s}))
    .sort((a,b)=>b.atOrigins-a.atOrigins||a.country.localeCompare(b.country))}
}

if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
  const {drives}=await import('../files.mjs')
  if(!drives)throw Error('Configure a private drive-time edition before measuring coverage')
  const {cityDB,searchColumns,meta}=await import('../../../catalog.mjs')
  const report=availability(searchColumns(),cityDB.dictionary(),drives)
  console.log(JSON.stringify({built:meta.built,roads:drives.asOf,...report},null,2))
}
