// Shared geography for the map, URL resolver and poster renderer. A place id refers
// to GeoNames. Only job rowids are edition-local.
import {partsOf,byCard} from './search-parts.mjs'
import {mapEdition} from './map-edition.mjs'
import {readFileSync as read} from 'node:fs'
import links from './public/links.js'
import {gzipSync} from 'node:zlib'

// Quantize the Natural Earth 1:50m coastlines once. Avoid a tile provider and
// keep all map gestures local, even on a very close view.
export function landRings(){
  const rings=[]
  for(const feature of JSON.parse(read('data/geo/world.geojson')).features){
    const cc=feature.properties.ISO_A2_EH
    const polys=feature.geometry.type==='Polygon'?[feature.geometry.coordinates]:feature.geometry.coordinates
    for(const [outline] of polys){
      const xy=outline.flatMap(([x,y])=>[Math.round(x*1000),Math.round(y*1000)])
      rings.push([cc,xy])
    }
  }
  return rings
}

export function borders(){
  return gzipSync(JSON.stringify(landRings()))
}

// Once a readable URL has been assigned it must not move to a different
// market as job counts change. Reserve company URLs before naming new cities.
export function marketSlugs(db,previous=[],reserved=[]){
  const names=new Map(previous)
  const used=new Set([...reserved,...names.values()])
  for(const {city,name} of db.prepare('select city,name from links join places on id=city group by city order by count(*) desc,city').iterate()){
    if(names.has(city))continue
    let slug=links.placeSlug(name)||'city'
    if(/^(remote$|world$|country-)/.test(slug))slug+='-'+city
    while(used.has(slug))slug+='-'+city
    names.set(city,slug)
    used.add(slug)
  }
  return names
}

// Attach the matching read-only city index to the catalog connection. The attached
// schema supplies both display records and the city-to-card index.
export function cityIndex(db,meta,selected=meta.version&&mapEdition()){
  const parts=partsOf(db)
  for(const part of parts){
    const files=part===db?selected:selected.supplement
    part.prepare('attach ? as cities').run('file:'+(files?files.cities:'data/cities.sqlite')+'?mode=ro')
    if(part.prepare('select built from cities.info').get().built!==meta.built)
      throw Error('Run python3 cities.py for this catalog')
  }
  // Use one stable object shape for place records in both the HTTP thread
  // and the search reader. The catalog order in the URL file is historical,
  // so it must not determine today's autocomplete ranking.
  const places=new Map()
  const names=selected?.manifest?new Map(JSON.parse(read(selected.slugs))):marketSlugs(db)
  if(selected?.supplement)for(const [id,slug] of JSON.parse(read(selected.supplement.slugs))){
    if(names.has(id))throw Error('Attempted city URL replacement')
    names.set(id,slug)
  }
  for(const part of parts){
    const rows=part.prepare('select id,country,name,region,lat,lon from cities.places')
    rows.setReturnArrays(true)
    for(const [id,country,name,region,lat,lon] of rows.iterate()){
      if(!places.has(id))places.set(id,{id,country,name,region,lat,lon,slug:names.get(id)})
    }
  }
  // Compute this once at build time. Prepared origins and worker threads
  // reuse the ordered ids instead of grouping millions of links on startup.
  let ordered,slugs,buckets
  function installOrder(ids){
    if(ordered)return
    slugs=new Map()
    ordered=ids.map(id=>{
      const place=places.get(id)
      if(!place?.slug||slugs.has(place.slug))throw Error('Missing or duplicate city slug '+id)
      slugs.set(place.slug,place)
      return place
    })
  }
  function rank(){
    if(!ordered&&parts.length>1){
      const counts=new Map()
      for(const part of parts)for(const {city,n} of part.prepare('select city,count(*) n from cities.links group by city').iterate())
        counts.set(city,(counts.get(city)??0)+n)
      installOrder([...counts.keys()].sort((a,b)=>counts.get(b)-counts.get(a)||a-b))
    }
    if(!ordered)installOrder(db.prepare('select city from cities.links group by city order by count(*) desc,city')
      .all().map(row=>row.city))
    return ordered
  }
  // Restrict long prefixes to a two-character bucket. The bucket preserves global
  // popularity order so at most one exact slug must move ahead of the other matches.
  function find(q){
    const key=links.placeSlug(q)
    let candidates=rank()
    if(key.length>=2){
      if(!buckets){
        buckets=new Map()
        for(const place of ordered){
          const prefix=place.slug.slice(0,2)
          if(!buckets.has(prefix))buckets.set(prefix,[])
          buckets.get(prefix).push(place)
        }
      }
      candidates=buckets.get(key.slice(0,2))||[]
    }
    // An exact slug wins even if a more popular prefix filled the list.
    const exact=slugs.get(key)
    const hits=exact?[exact]:[]
    for(const place of candidates){
      if(place!==exact&&place.slug.startsWith(key))hits.push(place)
      if(hits.length===12)break
    }
    return hits
  }
  const byID=byCard(db,'select city from cities.links where card=?')
  return {
    installOrder,find,
    dictionary:()=>rank().slice(),
    slug(key){rank();return slugs.get(key)},
    place:id=>places.get(Number(id)),
    locations:card=>byID.all(card).map(r=>places.get(r.city)),
    get:(city,cc)=>{
      if(!city)return null
      const value=places.get(Number(city))
      if(!value||value.country!==cc)throw Error('City outside country')
      return value
    }
  }
}
