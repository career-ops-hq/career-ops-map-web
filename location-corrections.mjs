// Reconcile one reviewed batch against the exact edition that generated it. Only a
// fresh staging copy may be changed. A previously prepared copy is verified.
import {DatabaseSync} from 'node:sqlite'
import {strict as assert} from 'node:assert'
import {companyKey} from './filters.mjs'

export function checkLocations(target,review,{apply,ready}){
  const db=new DatabaseSync(target+'/catalog.sqlite',{readOnly:!!ready||!apply})
  db.prepare('attach ? as cities').run(target+'/cities.sqlite')
  assert.equal(JSON.parse(db.prepare('select json from metadata').get().json).built,review.edition)
  assert.equal(db.prepare('select built from cities.info').get().built,review.edition)
  const match=db.prepare('select c.rowid id,c.company,c.title,c.location,f.geo,f.day,f.remote from card c join facts f on c.rowid=f.rowid where c.url=?')
  // Apply the row filter outside FTS5, which can ignore a floating-point rowid bound.
  const valid=db.prepare('select 1 from words where +rowid=? and words match ?')
  if(apply&&!ready)db.exec('begin immediate')
  // The URL, old city, country and company must still identify the same single
  // on-site posting. Any drift needs a new review.
  for(const row of review.corrections){
    assert(row.confidence==='high'&&row.evidence.includes(row.name+', '+row.region))
    const rows=match.all(row.url)
    assert.equal(rows.length,1)
    const {id,title,company,location,geo,day,remote}=rows[0]
    assert.equal(company,row.company)
    assert.equal(remote,0)
    const corrected=row.name+', '+row.region
    assert.equal(location,ready?corrected:row.name)
    assert.equal(geo,ready?row.country:row.oldCountry)
    assert(valid.get(id,'tags:c'+geo))
    assert.equal(db.prepare('select count(*) n from cities.links where card=?').get(id).n,1)
    assert.equal(db.prepare('select city from cities.links where card=?').get(id).city,ready?row.city:row.oldCity)
    assert(db.prepare('select 1 from cities.places where id=? and name=? and country=? and region=?').get(row.city,row.name,row.country,row.region))
    if(apply&&!ready){
      // Reconstruct the same tags as build.mjs for a single, on-site posting.
      const tags=country=>['c'+country,...(day!=null&&day>=0&&day<7?['week']:[]),companyKey(company)].join(' ')
      db.prepare("insert into words(words,rowid,title,company,location,tags) values('delete',?,?,?,?,?)").run(id,title,company,location,tags(geo))
      db.prepare('insert into words(rowid,title,company,location,tags) values(?,?,?,?,?)').run(id,title,company,corrected,tags(row.country))
      db.prepare('update facts set geo=? where rowid=?').run(row.country,id)
      db.prepare('update card set location=? where rowid=?').run(corrected,id)
      db.prepare('update cities.links set city=? where card=?').run(row.city,id)
    }
    // Read through FTS after the edit to catch records where the label changed but
    // the old country is still searchable.
    if(ready||apply){
      assert(valid.get(id,'tags:c'+row.country+' AND location:'+row.region+' AND tags:'+companyKey(company)))
      assert(!valid.get(id,'tags:c'+row.oldCountry))
    }
    console.log(ready?'Verified':apply?'Prepared':'Proposed',id,row.name,row.oldCountry,'->',row.country,row.region)
  }
  // Check both databases at the stage boundary so no candidate is published with
  // broken city links or search indexes.
  if(apply&&!ready){
    db.exec("insert into words(words) values('integrity-check');commit")
    assert.equal(db.prepare('pragma quick_check').get().quick_check,'ok')
    assert.equal(db.prepare('pragma cities.quick_check').get().quick_check,'ok')
  }
  db.close()
}
