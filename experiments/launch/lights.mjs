// Compare every role offered in the story with a normal catalog search.
// No network, visitor records or saved job titles enter the report.
import assert from 'node:assert/strict'
import {gzipSync} from 'node:zlib'
import {meta,search,withPostingFacts} from '../../catalog.mjs'
import {loadSite} from '../../map-bundle.mjs'
import {site as origin} from '../../site.mjs'
import {professionGroups} from '../../orbit-deck.mjs'
import links from '../../public/links.js'

assert(process.env.MAP_BUNDLE_FILE,'Build the story and set MAP_BUNDLE_FILE first.')
// A hosted bundle and the offline story have different configuration hashes.
const site=loadSite({trial:!origin})
const roles=professionGroups().flatMap(g=>g.roles)
const bytes=data=>gzipSync(JSON.stringify(data)).length
let fullBytes=0,pulseBytes=0
for(const {title:q,total} of roles){
  const filters={q,scope:'title'}
  const key=links.mapKey(filters)
  const expected=site.logos.decorate(withPostingFacts(search(new URLSearchParams(key))))
  const prepared=site.initial[key]||JSON.parse(site.examples.get(key)())
  // Static pages can bundle their own logo URLs. Compare the posting data
  // and ordering that the search engine controls.
  assert.equal(prepared.matches,total)
  assert.deepEqual(prepared.countries,expected.countries)
  assert.deepEqual(prepared.cards.map(c=>c.id),expected.cards.map(c=>c.id))
  const cities={...filters,cities:'world'}
  const pulseKey=links.mapKey({...cities,pulses:1})
  assert.notEqual(pulseKey,links.mapKey(cities))
  const all=search(new URLSearchParams(cities))
  const expectedLights=all.places.slice(0,40).map(({id,lat,lon,n})=>({id,lat,lon,n}))
  const lights=search(new URLSearchParams(pulseKey))
  assert.deepEqual(lights.places,expectedLights)
  assert.deepEqual(JSON.parse(site.examples.get(pulseKey)('1')),lights)
  fullBytes+=bytes(all)
  pulseBytes+=bytes(lights)
}
console.log(JSON.stringify({version:meta.version,roles:roles.length,fullBytes,pulseBytes}))
