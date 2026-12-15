// Compare the public grammar to independent SQL on a full edition.
import test from 'node:test'
import assert from 'node:assert/strict'
import '../../test/model.test.mjs'
import {search,meta} from '../../catalog.mjs'
import {DatabaseSync} from 'node:sqlite'
import {mapEdition} from '../../map-edition.mjs'

test('real edition matches independent counts across dimensions and ignores unrelated posting locations',()=>{
  const db=new DatabaseSync(mapEdition().catalog,{readOnly:true})
  db.prepare('attach ? as cities').run('file:'+mapEdition().cities+'?mode=ro')
  const query=(entities,more={})=>search(new URLSearchParams({entities:JSON.stringify(entities),...more}))
  const check=(entities,sql,cc)=>{
    const start=performance.now()
    const result=query(entities)
    const time=performance.now()-start
    const n=db.prepare('select count(*) n from facts where '+sql).get().n
    console.log(meta.version,JSON.stringify(entities),n,Math.round(time)+' ms')
    assert(n>0)
    assert.equal(result.matches,n)
    assert.equal(n,query(entities,{count:1}).matches)
    assert.equal(result.cards.length,Math.min(10,n))
    if(cc)assert.deepEqual(result.countries.map(p=>p.code).sort(),cc)
  }
  try{
    check([['city','3117735'],['city','3128760'],['role','Data engineer']],
      "rowid in (select card from cities.links where city in (3117735,3128760)) and rowid in (select rowid from words where words match 'title:data AND title:engineer')",['ES'])
    check([['city','3117735'],['city','2643743']], 'rowid in (select card from cities.links where city in (3117735,2643743))',['ES','GB'])
    check([['region','ES.56'],['region','ES.29']],
      "rowid in (select card from cities.links join cities.places on city=id where country='ES' and region in ('56','29'))",['ES'])
    check([['country','ES'],['country','PT'],['age','30']],
      "day between 0 and 29 and (' '||geo||' ' like '% ES %' or ' '||geo||' ' like '% PT %')",['ES','PT'])
    check([['role','Developer'],['role','Engineer'],['skill','Python'],['skill','SQL']],
      "rowid in (select rowid from words where words match 'title:(developer OR engineer) AND title:python AND title:sql')")
    const hybrid=query([['mode','hybrid']])
    assert(hybrid.cards.every(c=>/hybrid|h[ií]brid[oa]/i.test(c.title+' '+c.location)))
    assert(hybrid.matches>0)
  }finally{db.close()}
})
