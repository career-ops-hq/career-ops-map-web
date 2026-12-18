// Integration check with the local catalog. A cached PNG could conceal a
// worker bug, so start with an empty worker and render two different markets.
import assert from 'node:assert/strict'
import {landRings} from '../../locations.mjs'
import {cityDB,search} from '../../catalog.mjs'
import {posterService} from '../../poster-service.mjs'
import {drives,urbanEdition} from './files.mjs'
import {cityPoster} from './poster.mjs'
import links from '../../public/links.js'
import {mapHead,resolveMap} from '../../sharing.mjs'

assert(!process.env.MAP_SITE_ORIGIN&&urbanEdition,'Use a private Madrid edition')
const fallback=cityDB.dictionary().find(p=>!urbanEdition.countries.includes(p.country))
// A worldwide edition has no uncovered catalog town. A country search
// exercises the same generic poster after the detailed city in that case.
const generic=fallback?[fallback.country,String(fallback.id),'',false]:['GB','','',false]
let transfers=0
const render=posterService(()=>{
  transfers++
  return Buffer.from(JSON.stringify(landRings()))
})
const cases=[['ES','3117735','45',true],generic]
if(urbanEdition.countries.includes('US'))cases.push(['US','5391959','',true])
for(const [country,city,drive,detailed] of cases){
  const times=drive?drives?.from(cityDB.place(city),cityDB.place):undefined
  const filters={q:'',city,country,drive}
  const data=search(new URLSearchParams(filters),times)
  const origin='https://example.test'
  const url=new URL(links.mapPath(filters,data,'jobs'),origin)
  const {filters:parsed}=resolveMap(url,cityDB,data.meta)
  assert.equal(links.mapKey(parsed),links.mapKey(filters))
  if(drive)assert.match(mapHead(url,origin,data,parsed),/45 min by car/)
  for(const [format,w,h] of [['preview',1200,630],['story',1080,1920]]){
    const detail=await cityPoster(data,filters,format)
    assert.equal(!!detail,detailed)
    const bytes=await render(data,filters,format)
    assert.equal(bytes.toString('ascii',1,4),'PNG')
    assert.equal(bytes.readUInt32BE(16),w)
    assert.equal(bytes.readUInt32BE(20),h)
  }
}
assert.equal(transfers,1,'The first city may leave the supplied land geometry unread')
console.log('Madrid driving and '+(fallback?.name||'United Kingdom')+' fallback shared one renderer in both formats')
