// Compare the real browser reconstruction to the authoritative country
// search. Do this for every market, including those without the sample
// role. The same posting ids, locations, links and totals must be available.
import {readFileSync as read} from 'node:fs'
import {runInNewContext} from 'node:vm'
import assert from 'node:assert/strict'
import {loadSite} from '../../map-bundle.mjs'
import {site as origin} from '../../site.mjs'
import {meta,search,withPostingFacts} from '../../catalog.mjs'
import links from '../../public/links.js'
import {digest} from '../../artifacts.mjs'

assert(process.env.MAP_BUNDLE_FILE,'Build the story and set MAP_BUNDLE_FILE first.')
// A hosted bundle and the offline story have different configuration hashes.
const site=loadSite({trial:!origin})
const filters={q:'Data scientist',scope:'title'}
const all=site.initial[''],world=site.initial[links.mapKey(filters)]
const config=JSON.stringify({version:meta.version})
const document={getElementById:()=>({textContent:config})}
const source=['links','data'].map(f=>read(new URL('../../public/'+f+'.js',import.meta.url),'utf8')).join('\n;\n')
const client=runInNewContext(source+'\n;({rememberMarket,mapData})',{document,URLSearchParams,AbortController,
  fetch:()=>assert.fail('Expected a local market page')})
const asset=(name,bytes)=>'/map-assets/'+digest(bytes)+'-'+name
let samples=0,widened=0,embedded=0,empty=0
for(const [country,path] of Object.entries(site.hints)){
  const market=JSON.parse(site.assets.get(path))
  assert.equal(country,market.country)
  const role=world.countries.some(p=>p.code===country)
  const scope={...(role?filters:{}),country}
  const key=links.mapKey(scope)
  if(!market.place.n||site.initial[key]){
    assert.equal(market.sample,undefined)
    if(!market.place.n)empty++
    else embedded++
    continue
  }
  const base=role?world:all
  const n=base.countries.find(p=>p.code===country).n
  client.rememberMarket(market,scope,{...base,matches:n,countryCount:n,cards:[],city:null})
  const result=await client.mapData(scope)
  const expected=site.logos.decorate(withPostingFacts(search(new URLSearchParams(key))),asset)
  // Remove VM realm prototypes and undefined properties just as JSON on
  // the wire would. Do not ignore logo, ID, ranking or geography changes.
  assert.deepEqual(JSON.parse(JSON.stringify(result)),JSON.parse(JSON.stringify(expected)),country)
  for(const card of result.cards)if(card.logo?.startsWith('/map-assets/'))assert(site.assets.has(card.logo))
  samples++
  if(!role)widened++
}
assert(samples>0)
console.log(JSON.stringify({version:meta.version,samples,widened,embedded,empty}))
