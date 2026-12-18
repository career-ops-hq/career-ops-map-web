// Compare the complete result and the smaller follow-up response with
// the actual browser decoder. No HTTP, disk writes or browser required.
import assert from 'node:assert/strict'
import {readFileSync as read} from 'node:fs'
import {runInNewContext} from 'node:vm'
import {gzipSync} from 'node:zlib'
import {cityDB,meta} from '../../catalog.mjs'
import {compactFor,execute} from '../../search-service.mjs'
import {drives} from './files.mjs'

const origins=process.argv.slice(2)
assert(!process.env.MAP_SITE_ORIGIN&&drives&&origins.length,'Provide local origin IDs with verified tables')
const decode=runInNewContext(read(new URL('../../public/data.js',import.meta.url),'utf8')+'\n;restoreArea',
  {document:{getElementById:()=>null}})
const reuse=runInNewContext(read(new URL('travel.js',import.meta.url),'utf8')+'\n;equivalentCommute')
const size=data=>gzipSync(JSON.stringify(data)).length
for(const key of origins){
  const origin=cityDB.place(key)
  const times=drives.from(origin,cityDB.place)
  assert(times,'Uncovered city '+key)
  let checks=0,repeated=0,compact=0,commute=0,verifiedHits=0
  for(const query of [{},{q:'engineer'},{scope:'title',q:'data'},{remote:'1'},{week:'1'},{q:'unsearchabletermxyz'}]){
    let base
    const history=[]
    for(const filter of [{radius:0},{drive:30},{drive:45},{drive:60},{radius:25},{radius:50},{radius:100},{drive:45,offset:10}]){
      const params=new URLSearchParams({country:origin.country,city:key,snapshot:meta.version,...query,...filter})
      const full=execute({kind:'search',input:params.toString(),times})
      assert(!full.sameArea)
      // Test every earlier result of the same search. Equal totals across
      // units may hide different jobs, particularly across a bay or river.
      for(const page of history){
        const hit=reuse(page,params)
        if(!hit)continue
        assert.deepEqual(JSON.parse(JSON.stringify(hit)),JSON.parse(JSON.stringify(full)))
        verifiedHits++
      }
      history.push(full)
      if(!base){base=full;continue}
      params.set('compact','known')
      const previous=compactFor(params,full)
      params.set('compact','area')
      const smaller=execute({kind:'search',input:params.toString(),times})
      assert(smaller.sameArea&&!smaller.countries&&!smaller.local&&!smaller.vicinity.towns)
      const restored=decode(JSON.parse(JSON.stringify(smaller)),base)
      // Compare the wire value. Missing optional properties and undefined
      // have the same representation after JSON serialization.
      assert.deepEqual(JSON.parse(JSON.stringify(restored)),JSON.parse(JSON.stringify(full)))
      params.set('compact','commute')
      const next=execute({kind:'search',input:params.toString(),times})
      assert(next.sameArea.included&&!next.vicinity.examples&&!next.vicinity.drive)
      const switched=decode(JSON.parse(JSON.stringify(next)),base)
      assert.deepEqual(JSON.parse(JSON.stringify(switched)),JSON.parse(JSON.stringify(full)))
      commute+=size(next)
      params.set('snapshot','expired')
      assert.equal(compactFor(params,full),full)
      repeated+=size(previous)
      compact+=size(smaller)
      checks++
    }
  }
  assert(compact<repeated)
  console.log(JSON.stringify({country:origin.country,id:origin.id,checks,repeated,compact,commute,verifiedHits}))
}
