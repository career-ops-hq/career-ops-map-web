// Offline check of a batch of new listings. Only stable posting references
// cross editions. A card number is local to the layer that owns its links.
import {DatabaseSync} from 'node:sqlite'
import {realpathSync} from 'node:fs'
import {dirname} from 'node:path'
import {pathToFileURL} from 'node:url'
import {placesOf,regionsOf} from '../data/places.mjs'
import {joinEdition} from '../map-edition.mjs'

class PlacesError extends Error{}
const text=value=>typeof value==='string'&&value.trim().length>0
const file=value=>text(value)&&!value.includes('\0')
const optionalList=(values,test)=>values==null||Array.isArray(values)&&Array.from(values).every(test)

function validate(cards){
  if(!Array.isArray(cards))throw new PlacesError('Expected listed cards')
  const seen=new Set()
  for(const card of cards){
    const id=card?.id
    if(typeof id!=='string'||!/^jc_[a-f0-9]{24}$/.test(id)||seen.has(id))
      throw new PlacesError('Invalid or repeated posting reference')
    seen.add(id)
    if(card.listing?.state!=='listed'||!text(card.title)||!text(card.url)||
       card.employer!=null&&(typeof card.employer!=='object'||Array.isArray(card.employer))||
       typeof (card.employer?.name??'')!=='string'||card.posted_on!=null&&!text(card.posted_on)||
       !optionalList(card.locations,text)||!optionalList(card.countries,c=>regionsOf(c).length))
      throw new PlacesError('Expected a listed public card')
  }
}

function candidate(primary,edition){
  if(!primary||primary.primary||primary.supplement||primary.manifest?.intake||!edition)
    throw new PlacesError('Expected a closed source and a candidate')
  if(!edition.supplement){
    if(edition.primary||edition.manifest?.intake?.format==='supplement-v1')
      throw new PlacesError('Expected a complete candidate')
    return edition
  }
  // joinEdition exposes the original paths at the top level, even though
  // its id and seal belong to the supplement. Recheck that binding first.
  const joined=joinEdition(primary,edition.supplement)
  if(edition.primary?.id!==primary.id||edition.primary.manifest.hash!==primary.manifest.hash||
     joined.id!==edition.id||joined.built!==edition.built||joined.version!==edition.version||
     joined.manifest.hash!==edition.manifest.hash||joined.manifest.listed!==edition.manifest.listed||
     joined.catalog!==edition.catalog||joined.cities!==edition.cities)
    throw new PlacesError('Mismatched candidate edition')
  return edition.supplement
}

function open(layer,connections){
  if(!file(layer.catalog)||!file(layer.cities))throw new PlacesError('Expected catalog and city indexes')
  // Both layers carry the same build time. Keep each sealed pair in its
  // own edition directory or a crossed file can hide every new city.
  if(dirname(realpathSync.native(layer.catalog))!==dirname(realpathSync.native(layer.cities)))
    throw new PlacesError('Mismatched geographic edition')
  const db=new DatabaseSync(layer.catalog,{readOnly:true})
  connections.push(db)
  db.prepare('ATTACH ? AS cities').run(pathToFileURL(layer.cities).href+'?mode=ro')
  db.exec('PRAGMA trusted_schema=OFF; PRAGMA query_only=ON; PRAGMA automatic_index=OFF; BEGIN')
  const meta=JSON.parse(db.prepare('SELECT json FROM main.metadata WHERE rowid=1').get().json)
  const city=db.prepare('SELECT built FROM cities.info WHERE rowid=1').get()
  const {manifest}=layer
  if(!text(meta.built)||!Number.isFinite(Date.parse(meta.built))||meta.built!==layer.built||meta.built!==city?.built||
     !Number.isSafeInteger(meta.total)||meta.total<0||
     manifest&&(manifest.id!==undefined&&manifest.id!==layer.id||manifest.built!==meta.built||
       !text(manifest.hash)||manifest.hash!==meta.seal||manifest.listed!==meta.total))
    throw new PlacesError('Mismatched geographic edition')
  return {db,total:meta.total}
}

// Check the actual plan before a miss can scan an entire catalog. Both
// the closed by_ref index and the supplement's UNIQUE index are valid.
// A skip-scan also says SEARCH but visits every distinct leading key.
function indexed(db,sql,key){
  const plan=db.prepare('EXPLAIN QUERY PLAN '+sql).all(key)
  const statement=db.prepare(sql)
  if(!plan.length||plan.some(row=>!row.detail.startsWith('SEARCH ')||row.detail.includes('ANY('))||
     Buffer.isBuffer(key)&&statement.columns()[0].type!=='BLOB')
    throw new PlacesError('Incompatible or unindexed geography lookup')
  return statement
}

function compare(primary,edition,cards,connections){
  const layer=candidate(primary,edition)
  const source=open(primary,connections),target=open(layer,connections)
  const first=edition.supplement?source.total+1:1
  const key=Buffer.alloc(12)
  const existing=indexed(source.db,'SELECT ref FROM main.posting WHERE ref=? LIMIT 1',key)
  const posting=indexed(target.db,`SELECT p.ref,p.rowid id,c.title,c.company,c.location,c.url,c.posted,f.geo,f.remote
    FROM main.posting p LEFT JOIN main.card c ON c.rowid=p.rowid
    LEFT JOIN main.facts f ON f.rowid=p.rowid WHERE p.ref=? LIMIT 2`,key)
  // A separate bound card key keeps the links index usable even when its
  // columns have no declared affinity. Keep dangling links visible.
  const links=indexed(target.db,`SELECT l.city,p.id,p.country,p.name,p.region,p.lat,p.lon
    FROM cities.links l LEFT JOIN cities.places p ON p.id=l.city WHERE l.card=?`,1)
  const known=edition.supplement&&indexed(source.db,
    'SELECT country,name,region,lat,lon FROM cities.places WHERE id=?',1)
  const cities=new Set(),countries=new Set()
  let withCity=0,remote=0
  for(const card of cards){
    const ref=Buffer.from(card.id.slice(3),'hex')
    if(existing.get(ref))throw new PlacesError('Posting already present in the source')
    const [row,duplicate]=posting.all(ref)
    if(!row||duplicate||!ref.equals(row.ref)||!Number.isSafeInteger(row.id)||
       row.id<first||row.id>target.total)
      throw new PlacesError('Missing or ambiguous added posting')
    // Match indexCards literally. Remote eligibility alone is never a
    // workplace country, but a listing may have both a site and remote work.
    const place=placesOf(card)
    if(row.title!==card.title||row.company!==(card.employer?.name??'')||row.url!==card.url||
       row.posted!==(card.posted_on??null)||row.location!==(card.locations??[]).join(' · ')||
       row.geo!==place.in.join(' ')||row.remote!==Number(place.remote))
      throw new PlacesError('Added posting differs from its canonical projection')
    remote+=row.remote
    const linked=new Set()
    for(const {city,id,country,name,region,lat,lon} of links.iterate(row.id)){
      if(!Number.isSafeInteger(city)||city<=0||id!==city||linked.has(city)||!place.in.includes(country)||
         !text(name)||typeof region!=='string'||!Number.isFinite(lat)||Math.abs(lat)>90||
         !Number.isFinite(lon)||Math.abs(lon)>180)
        throw new PlacesError('Invalid workplace or city link')
      // The served dictionary prefers the base centre on a shared id.
      // Only a full rebuild can replace that centre.
      const base=known&&!cities.has(city)&&known.get(city)
      if(base&&(base.country!==country||base.name!==name||base.region!==region||base.lat!==lat||base.lon!==lon))
        throw new PlacesError('Conflicting supplemental centre')
      linked.add(city)
      cities.add(city)
      countries.add(country)
    }
    if(linked.size)withCity++
  }
  return {listed:cards.length,withCity,withoutCity:cards.length-withCity,remote,cities:cities.size,countries:countries.size}
}

export function checkAddedPlaces(options){
  const connections=[]
  try{
    const {primary,edition,cards}=options??{}
    validate(cards)
    return compare(primary,edition,cards,connections)
  }catch(error){
    // Never pass SQLite diagnostics, private paths or card contents to a report.
    const failure=error instanceof PlacesError?error:Error('Unable to verify added places')
    failure.stack=failure.toString()
    throw failure
  }finally{for(const db of connections)db.close()}
}
