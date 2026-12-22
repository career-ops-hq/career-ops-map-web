// The closed publication builder and the isolated intake trial must agree on
// FTS terms, geographic scope, age and row numbers. Input is a listed registry
// card. Descriptions and any other non-public fields have no storage here.
import {companyKey} from './filters.mjs'
import {placesOf,placeTerms} from './data/places.mjs'

export function indexCards(db,meta){
  // A supplement starts at the next global id even when its own tables are empty.
  const card=db.prepare('insert into card(rowid,title,company,location,url,posted) values (?,?,?,?,?,?)')
  const facts=db.prepare('insert into facts(rowid,geo,remote,day,seen) values (?,?,?,?,?)')
  const fts=db.prepare('insert into words(rowid,title,company,location,tags) values (?,?,?,?,?)')
  const day=Date.parse(meta.built.slice(0,10))
  return c=>{
    const place=placesOf(c)
    const geo=place.in
    const age=c.posted_on?Math.floor((day-Date.parse(c.posted_on.slice(0,10)))/86400000):null
    const tags=geo.length?geo.map(x=>'c'+x):['unplaced']
    if(place.remote)tags.push('remote')
    if(age!==null&&age>=0&&age<7){tags.push('week');meta.recent++}
    const company=c.employer?.name||'', location=(c.locations||[]).join(' · ')
    if(company)tags.push(companyKey(company))
    tags.push(...placeTerms(place).filter(t=>t.startsWith('remote')&&t!=='remoteunscoped'))
    const seen=Math.floor(Date.parse(c.listing.first_seen_at)/1000)
    card.run(meta.total+1,c.title,company,location,c.url,c.posted_on??null)
    facts.run(meta.total+1,geo.join(' '),Number(place.remote),age,Number.isFinite(seen)?seen:null)
    fts.run(++meta.total,c.title,company,location,tags.join(' '))
    meta.mapped+=Number(geo.length>0)
    meta.remote+=Number(place.remote)
    meta.dated+=Number(!!c.posted_on)
    return meta.total
  }
}
