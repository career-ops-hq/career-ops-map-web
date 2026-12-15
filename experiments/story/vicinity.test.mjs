// Use the actual city index and pagination as an independent check on the compact
// radius masks. Requires an installed edition with the sample markets.
import assert from 'node:assert/strict'
import {search,cityDB,meta} from '../../catalog.mjs'
import links from '../../public/links.js'
import {resolveMap} from '../../sharing.mjs'

const read=f=>search(new URLSearchParams(f))
// Collect distinct jobs page by page. A duplicate can keep a headline count looking
// correct while displacing a valid job on the next page.
function all(filters){
  const first=read(filters)
  const ids=new Set(first.cards.map(c=>c.id))
  for(let offset=10;offset<first.matches;offset+=10){
    const page=read({...filters,offset})
    assert.equal(page.matches,first.matches)
    page.cards.forEach(c=>ids.add(c.id))
  }
  assert.equal(ids.size,first.matches,'pagination must return distinct cards')
  return ids
}
let duplicates=0
for(const [slug,flags] of [['helsinki',{}],['madrid',{}],['new-york-city',{}],['london',{remote:'1'}],['paris',{week:'1'}]]){
  const city=cityDB.slug(slug)
  const filters={q:'Data engineer',scope:'title',country:city.country,city:city.id,...flags}
  const base=read({...filters,radius:0})
  assert.equal(base.matches,read(filters).matches)
  const nearby=base.vicinity
  const expected=all(filters)
  let raw=expected.size
  const seen=new Set([city.id])
  // Walk towns in the displayed order and add one set of postings at a time. This
  // also checks the incremental counts shown beside radius controls.
  for(const radius of [25,50,100]){
    const query={...filters,radius}
    for(const town of nearby.towns){
      if(seen.has(town.id)||town.km>radius)continue
      assert.equal(cityDB.place(town.id).country,city.country)
      const before=expected.size
      const cards=all({...filters,city:town.id})
      raw+=cards.size
      cards.forEach(id=>expected.add(id))
      assert.equal(expected.size-before,town.extra)
      seen.add(town.id)
    }
    const result=read(query)
    assert.deepEqual(all(query),expected)
    assert.equal(nearby.totals[radius],expected.size)
    assert.equal(read({...query,count:1}).matches,expected.size)
    assert.equal(read({...query,insights:1}).matches,expected.size)
    assert(result.vicinity.employers.every(c=>expected.has(c.id)))
    // Round-trip the radius through the public URL so sharing preserves the same
    // market, scope and number of postings.
    const url=new URL(links.mapPath(query,result,'jobs'),'https://preview.example')
    const restored=resolveMap(url,cityDB,meta).filters
    assert.equal(links.mapKey(restored),links.mapKey({...query,q:query.q.toLowerCase()}))
    assert.equal(read(restored).matches,expected.size)
    assert.notEqual(links.mapKey(query),links.mapKey(filters))
  }
  duplicates+=raw-expected.size
  console.log(slug,nearby.totals,raw-expected.size,'duplicates excluded')
  assert.throws(()=>read({...filters,radius:'26'}),/radius/)
  assert.throws(()=>read({...filters,radius:'50',compare:'42'}),/radius/)
}
assert(duplicates>0)
