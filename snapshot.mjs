// Offline examples, reusable city dictionaries and the compact wire format.
// public/data.js reconstructs the original order in the browser.
import {cachePath} from './map-cache.mjs'
import {atomic,digest} from './artifacts.mjs'
import {existsSync,readFileSync,mkdirSync} from 'node:fs'
import {cityDB,meta,search,popularTitles,coords} from './catalog.mjs'
import {mapEdition} from './map-edition.mjs'
import links from './public/links.js'

// Kept for older build scripts. New callers that only need file utilities
// should import artifacts.mjs directly to avoid opening the private catalog.
export {atomic,digest}

// The static examples are an explicit allow list, never a log of queries.
function generate(){
  const initial={},popular={}
  function save(target,filters){
    const key=links.mapKey(filters)
    return target[key]=search(new URLSearchParams(key))
  }
  const all=save(initial,{})
  const filters={q:'Data scientist',scope:'title'}
  const world=save(initial,filters)
  // The hero can travel to any market with static data. The example alone
  // may widen to all roles, and the story explicitly labels that change.
  const markets={}
  const roles=search(new URLSearchParams({...filters,cities:'world'}))
  const everywhere=save(popular,{cities:'world'})
  const regions=new Intl.DisplayNames('en',{type:'region'})
  for(const [code,[lat,lon]] of Object.entries(coords)){
    const country=all.countries.find(p=>p.code===code)
    const role=world.countries.find(p=>p.code===code)
    const places=(role?roles:everywhere).places.filter(p=>p.country===code)
    const titles=!role&&country?popularTitles(code):[]
    markets[code]={place:country||{code,lat,lon,name:regions.of(code),n:0},places,titles}
  }
  const example=world.countries.find(p=>markets[p.code]?.places.length)||world.countries[0]||all.countries[0]
  const country=example?.code
  // The country payload already carries the cities. Include just the
  // missing fields for the comparison's first page, never a site-wide
  // list of cards. The primary market is already in the landing HTML.
  for(const [code,market] of Object.entries(markets)){
    if(!market.place.n||code===country)continue
    const role=world.countries.some(p=>p.code===code)
    const key=links.mapKey({...(role?filters:{}),country:code})
    const {matches,cards,local}=search(new URLSearchParams(key))
    market.sample={key,version:meta.version,matches,cards,mapped:local.mapped}
  }
  if(country){
    const local=save(initial,{...filters,country})
    const city=local.local.places[0]?.id
    if(city)save(initial,{...filters,country,city})
  }
  // These fixed example searches are public assets. Keep new examples explicit so a
  // visitor’s typed query never becomes part of a build.
  for(const q of ['Data scientist','Product designer','Nurse','Data engineer','Product manager']){
    save(popular,{q})
    save(popular,{q,discover:1})
    save(popular,{entities:JSON.stringify([['role',q]])})
  }
  for(const days of ['1','3','30'])save(popular,{entities:JSON.stringify([['age',days]])})
  save(popular,{week:1})
  save(popular,{remote:1})
  save(popular,{entities:JSON.stringify([['mode','hybrid']])})
  save(popular,{discover:1})
  // Global hiring trends and unplaced jobs are catalog views available
  // directly from the map. Neither depends on a visitor's search history.
  save(popular,{insights:1})
  for(const country of ['US','ES','XX'])save(popular,{country})
  return {initial,popular,markets,country}
}

// Production builds generate this offline. Local previews may build on the
// first start after a catalog or query change. Never rebuild on a page view.
export function snapshot(){
  // Only the presenting worker uses these examples once at launch. A
  // separate multi-megabyte world cache per short-lived addition would
  // cost more disk space than the new employer's actual posting index.
  if(mapEdition().supplement)return generate()
  const code=['search-columns.mjs','search-parts.mjs','search-results.mjs','search-ranking.mjs','search-geography.mjs','search-summary.mjs','entity-filters.mjs','filters.mjs','catalog.mjs','locations.mjs','snapshot.mjs','public/links.js','data/countries.csv']
  if(existsSync('data/prepared/rechecks.json'))code.push('data/prepared/rechecks.json')
  const revision=digest(JSON.stringify([meta,...code.map(file=>digest(readFileSync(file)))]))
  mkdirSync(cachePath('prepared'),{recursive:true})
  const file=cachePath('prepared/'+revision+'.json')
  try{return JSON.parse(readFileSync(file,'utf8'))}
  catch(e){if(e.code!=='ENOENT')throw e}
  const out=generate()
  atomic(file,JSON.stringify(out))
  return out
}

const dictionarySizes=new Map()
// A compressed result replaces place records with ordered id/count pairs. The client
// can resolve each pair from its edition-specific dictionary.
export function compact(data,cc,known=false){
  const local=data.local||data
  if(!local.places||local.places.length<160)return data
  // A sparse first query costs less inline than a whole index download.
  if(!known&&local.places.length<(dictionarySizes.get(cc||'world')||0)*.8)return data
  const {places,...rest}=local
  const reduced={...rest,dictionary:cc||'world',counts:places.map(p=>[p.id,p.n])}
  return data.local?{...data,local:reduced}:reduced
}

export function dictionaries(){
  const groups={world:cityDB.dictionary()}
  for(const place of groups.world)(groups[place.country]??=[]).push(place)
  for(const [cc,places] of Object.entries(groups))dictionarySizes.set(cc,places.length)
  return Object.entries(groups).filter(([,rows])=>rows.length>=160)
}
