// Offline check of a closed joined Map and one complete local search store.
import {readFileSync} from 'node:fs'
import {DatabaseSync} from 'node:sqlite'
import {pathToFileURL} from 'node:url'

class VerificationError extends Error{}
const text=value=>typeof value==='string'&&value.trim().length>0
const file=value=>text(value)&&!value.includes('\0')
const postingId=value=>typeof value==='string'&&/^jc_[a-f0-9]{24}$/.test(value)
const record=value=>value!==null&&typeof value==='object'&&!Array.isArray(value)

function timestamp(value){
  if(typeof value!=='string'||!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|\+00:00)$/.test(value))return false
  const date=new Date(value)
  return Number.isFinite(date.getTime())&&date.toISOString().slice(0,19)===value.slice(0,19)
}

function headers(db,digest){
  // Limit both reads even if a damaged header table contains many rows.
  const map=db.prepare('SELECT json FROM main.metadata LIMIT 2').all()
  const store=db.prepare(`SELECT store_contract,job_card_contract,part,parts,phase,
    catalog_version,built_at,cards,listed FROM store.store_state LIMIT 2`).all()
  if(map.length!==1||typeof map[0].json!=='string'||store.length!==1)
    throw new VerificationError('Expected one header per catalog')
  const meta=JSON.parse(map[0].json),state=store[0]
  const {cards,listed,built_at:built}=state
  if(state.store_contract!=='0.4'||state.job_card_contract!=='1.0'||
     state.part!==0||state.parts!==1||state.phase!=='ready')
    throw new VerificationError('Expected a complete ready search store')
  if(meta?.seal!==digest||state.catalog_version!==digest||meta.built!==built||!timestamp(built))
    throw new VerificationError('Mismatched catalog version or build time')
  if(!Number.isSafeInteger(cards)||!Number.isSafeInteger(listed)||listed<0||cards<listed||meta.total!==listed)
    throw new VerificationError('Invalid catalog counts')
  return {digest,built,cards,listed,withdrawn:cards-listed}
}

function checkKeys(db,{cards,listed}){
  const sizes=db.prepare(`SELECT (SELECT count(*) FROM store.postings) AS cards,
    (SELECT count(*) FROM main.posting) AS refs,(SELECT count(*) FROM main.card) AS details,
    (SELECT count(*) FROM main.facts) AS facts`).get()
  if(sizes.cards!==cards||sizes.refs!==listed||sizes.details!==listed||sizes.facts!==listed)
    throw new VerificationError('Incomplete catalog tables')
  // Both key scans use covering indexes in the published schemas. Check the
  // data itself so a missing uniqueness constraint cannot conceal a duplicate.
  if(db.prepare('SELECT 1 FROM store.postings GROUP BY id HAVING count(*)<>1 LIMIT 1').get()||
     db.prepare(`SELECT 1 FROM main.posting GROUP BY ref
       HAVING typeof(ref)<>'blob' OR length(ref)<>12 OR count(*)<>1 LIMIT 1`).get())
    throw new VerificationError('Invalid or duplicate posting key')
}

function locationCorrections(db,{digest,built},review){
  if(review===undefined)return
  const corrections=review?.corrections
  if(!record(review)||review.digest!==digest||review.built!==built||
     !Array.isArray(corrections)||corrections.length>100)
    throw new VerificationError('Invalid or mismatched location review')
  const pending=new Map(),countries=new Map()
  for(const entry of corrections){
    if(!record(entry))throw new VerificationError('Invalid location correction')
    const {id,url,company,name,region,country}=entry
    if(!postingId(id)||![url,company,name,region,country].every(text)||!/^[A-Z]{2}$/.test(country)||
       pending.has(id)||countries.has(url))
      throw new VerificationError('Invalid or duplicate location correction')
    pending.set(id,{url,company,name,target:name+', '+region})
    countries.set(url,country)
  }
  // Match the builder's single active URL rule. One batch uses by_url and
  // the facts rowid index without fetching geography for the entire store.
  if(countries.size){
    const matches=db.prepare(`SELECT c.url,f.geo,f.remote FROM main.card c
      LEFT JOIN main.facts f ON f.rowid=c.rowid
      WHERE c.url IN (SELECT value FROM json_each(?))`)
    for(const {url,geo,remote} of matches.iterate(JSON.stringify([...countries.keys()]))){
      if(!countries.has(url)||countries.get(url)!==geo||remote!==0)
        throw new VerificationError('Ambiguous or mismatched reviewed location')
      countries.delete(url)
    }
    if(countries.size)throw new VerificationError('Missing reviewed location')
  }
  return pending
}

function compare(db,expected,pending){
  // Keep the indexed binary key bare. Only Map's own rowids link its three
  // tables. The outer joins preserve withdrawals and incomplete projections.
  const rows=db.prepare(`SELECT s.id,s.listed,s.card,p.rowid IS NOT NULL,
      c.title,c.company,c.location,c.url,c.posted,f.seen,f.rowid IS NOT NULL
    FROM store.postings s
    LEFT JOIN main.posting p ON p.ref=unhex(substr(s.id,4))
    LEFT JOIN main.card c ON c.rowid=p.rowid
    LEFT JOIN main.facts f ON f.rowid=p.rowid`)
  rows.setReturnArrays(true)
  let cards=0,listed=0,reviewedLocations=0
  for(const [id,active,json,present,title,company,location,url,posted,seen,hasFacts] of rows.iterate()){
    if(!postingId(id)||typeof json!=='string'||(active!==0&&active!==1))
      throw new VerificationError('Invalid search posting')
    const card=JSON.parse(json)
    if(card?.id!==id||card.listing?.state!==(active?'listed':'not_listed')||active!==present)
      throw new VerificationError('Mismatched posting identity or state')
    cards++
    if(!active)continue
    // Mirror indexCards exactly, including ordered locations and whole Unix
    // seconds. A missing observation is distinct from the Unix epoch.
    const locations=card.locations??[],first=card.listing.first_seen_at
    const seconds=first==null?null:Math.floor(Date.parse(first)/1000)
    if(!hasFacts||!text(title)||card.title!==title||!text(url)||card.url!==url||
       card.employer!=null&&(typeof card.employer!=='object'||Array.isArray(card.employer))||
       typeof company!=='string'||(card.employer?.name??'')!==company||
       !Array.isArray(locations)||!locations.every(text)||
       posted!==null&&!text(posted)||(card.posted_on??null)!==posted||
       first!=null&&typeof first!=='string'||seconds!==seen)
      throw new VerificationError('Mismatched Map projection')
    // Consume a review only for a real difference, after all other fields
    // have passed. An unchanged card must not silently use up an exception.
    if(locations.join(' · ')!==location){
      const fix=pending?.get(id)
      if(!fix||fix.url!==url||fix.company!==company||locations.length!==1||
         locations[0]!==fix.name||location!==fix.target)
        throw new VerificationError('Mismatched Map projection')
      pending.delete(id)
      reviewedLocations++
    }
    listed++
  }
  // Unique keys plus equal cardinalities exclude extra Map postings too.
  if(cards!==expected.cards||listed!==expected.listed)
    throw new VerificationError('Mismatched posting counts')
  if(pending?.size)throw new VerificationError('Unused location correction')
  return pending?{...expected,reviewedLocations}:expected
}

export function verifySearchStore(options){
  try{
    const {catalog,database,digest,locationReview}=options??{}
    if(!file(catalog)||!file(database)||typeof digest!=='string'||!/^[a-f0-9]{64}$/.test(digest))
      throw new VerificationError('Expected two catalog files and a lowercase SHA-256 digest')
    const db=new DatabaseSync(catalog,{readOnly:true})
    try{
      db.exec('PRAGMA trusted_schema=OFF; PRAGMA temp_store=FILE; PRAGMA query_only=ON')
      db.prepare('ATTACH ? AS store').run(pathToFileURL(database).href+'?mode=ro')
      db.exec('BEGIN')
      const expected=headers(db,digest)
      const pending=locationCorrections(db,expected,locationReview)
      checkKeys(db,expected)
      return compare(db,expected,pending)
    }finally{db.close()}
  }catch(error){
    // SQLite and JSON diagnostics can contain file paths or card contents.
    const failure=error instanceof VerificationError?error:Error('Unable to verify search store')
    failure.stack=failure.toString()
    throw failure
  }
}

if(import.meta.main){
  try{
    const [catalog,database,digest,flag,path]=process.argv.slice(2)
    if(process.argv.length!==5&&(process.argv.length!==7||flag!=='--locations'||!file(path)))
      throw new VerificationError('Expected MAP_SQLITE SEARCH_SQLITE DIGEST [--locations FILE]')
    const locationReview=flag?JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(readFileSync(path))):undefined
    console.log(JSON.stringify(verifySearchStore({catalog,database,digest,locationReview})))
  }catch(error){
    // File and JSON errors from the optional review can contain private data.
    console.error(error instanceof VerificationError?error.message:'Unable to verify search store')
    process.exitCode=1
  }
}
