import {realpathSync,statSync} from 'node:fs'
import {isAbsolute} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {pathToFileURL} from 'node:url'

function field(row,key){
  const entry=Object.getOwnPropertyDescriptor(row,key)
  if(!entry||!Object.hasOwn(entry,'value'))throw Error()
  return entry.value
}

function closed(path){
  if(typeof path!=='string'||!isAbsolute(path)||path.includes('\0'))throw Error()
  const file=realpathSync(path),stat=statSync(file)
  // Immutable mode avoids sidecars, but ignores committed frames in a WAL.
  if(!stat.isFile()||!stat.size||['-wal','-journal'].some(s=>statSync(file+s,{throwIfNoEntry:false})?.size))
    throw Error()
  return {uri:pathToFileURL(file).href+'?mode=ro&immutable=1',size:stat.size}
}

function edition(input){
  if(!input||typeof input!=='object'||Array.isArray(input))throw Error()
  const seal=field(input,'seal'),providers=field(input,'providers')
  if(typeof seal!=='string'||!/^[a-f0-9]{64}$/.test(seal)||!Array.isArray(providers))throw Error()
  return {seal,providers,catalog:closed(field(input,'catalog')),cities:closed(field(input,'cities'))}
}

function checkSize(db,schema,file){
  const {page_count}=db.prepare(`PRAGMA ${schema}.page_count`).get()
  const {page_size}=db.prepare(`PRAGMA ${schema}.page_size`).get()
  if(page_count*page_size!==file.size)throw Error()
}

function columns(db,schema,name,withoutRowid=false){
  const table=db.prepare(`PRAGMA ${schema}.table_list(${name})`).get()
  if(table?.type!=='table'||Boolean(table.wr)!==withoutRowid)throw Error()
  const fields=db.prepare(`PRAGMA ${schema}.table_xinfo(${name})`).all()
  // An INTEGER PRIMARY KEY aliases the physical rowid unless SQLite built
  // a separate primary index (for example, INTEGER PRIMARY KEY DESC).
  const alias=fields.find(c=>c.name.toLowerCase()==='rowid')
  if(alias&&(withoutRowid||alias.pk!==1||alias.type.toUpperCase()!=='INTEGER'||
     db.prepare(`PRAGMA ${schema}.index_list(${name})`).all().some(i=>i.origin==='pk')))throw Error()
  return fields
}

// Check every ordinal, even when the posting was removed or its coverage
// never changed. Only counts and type checks leave the full-table scans.
function checkRows(db,schema,name,total,invalid){
  columns(db,schema,name)
  const {n,bad}=db.prepare(`SELECT count(*) AS n,
    count(*) FILTER (WHERE rowid NOT BETWEEN 1 AND ? OR ${invalid}) AS bad
    FROM ${schema}.${name} NOT INDEXED`).get(total)
  if(n!==total||bad)throw Error()
}

function checkCatalog(db,schema,cities,source){
  checkSize(db,schema,source.catalog)
  checkSize(db,cities,source.cities)
  columns(db,schema,'metadata')
  const [row,extra]=db.prepare(`SELECT json FROM ${schema}.metadata LIMIT 2`).all()
  if(extra||typeof row?.json!=='string')throw Error()
  const meta=JSON.parse(row.json),total=source.providers.length
  if(meta?.seal!==source.seal||meta.total!==total)throw Error()
  // Full Map builds also stamp the city layer. Minimal sealed projections
  // have just links and rely on the caller's binding of the two files.
  if(db.prepare(`PRAGMA ${cities}.table_list(info)`).get()){
    columns(db,cities,'info')
    const [stamp,duplicate]=db.prepare(`SELECT built FROM ${cities}.info LIMIT 2`).all()
    if(duplicate||typeof meta.built!=='string'||!meta.built||stamp?.built!==meta.built)throw Error()
  }
  const ref=columns(db,schema,'posting').find(c=>c.name.toLowerCase()==='ref')
  const index=db.prepare(`PRAGMA ${schema}.index_list(posting)`).all().find(i=>i.name.toLowerCase()==='by_ref')
  const keys=db.prepare(`PRAGMA ${schema}.index_xinfo(by_ref)`).all().filter(c=>c.key)
  if(ref?.type.toUpperCase()!=='BLOB'||!ref.notnull||ref.hidden||!index?.unique||index.partial||
     keys.length!==1||keys[0].cid!==ref.cid||keys[0].coll.toUpperCase()!=='BINARY'||
     db.prepare(`SELECT count(*) AS n FROM ${schema}.posting NOT INDEXED`).get().n!==total)throw Error()
  checkRows(db,schema,'card',total,"typeof(location)<>'text'")
  checkRows(db,schema,'facts',total,`typeof(geo)<>'text' OR typeof(remote) NOT IN ('integer','real')
    OR remote NOT IN (0,1)`)
}

function cityMask(db,schema,total){
  const keys=columns(db,schema,'links',true).filter(c=>c.pk)
  if(keys.length!==2||keys.some(c=>!/^INT(?:EGER)?$/i.test(c.type))||
     !keys.some(c=>c.name.toLowerCase()==='card'&&c.pk===1)||
     !keys.some(c=>c.name.toLowerCase()==='city'&&c.pk===2))throw Error()
  const bits=new Uint8Array(Math.ceil(total/8))
  const rows=db.prepare(`SELECT CASE WHEN typeof(card)='integer' AND typeof(city)='integer'
    AND city BETWEEN 1 AND ${Number.MAX_SAFE_INTEGER} THEN card END FROM ${schema}.links ORDER BY card`)
  rows.setReturnArrays(true)
  for(const [card] of rows.iterate()){
    if(!Number.isSafeInteger(card)||card<1||card>total)throw Error()
    const i=card-1
    bits[i>>>3]|=1<<(i&7)
  }
  return bits
}

function provider(labels,id){
  if(id===null)return null
  if(!Number.isSafeInteger(id)||id<1||id>labels.length)throw Error()
  const ats=field(labels,id-1)
  if(typeof ats!=='string'||!/^[a-z][a-z0-9-]{0,47}$/.test(ats))throw Error()
  return ats
}

// Merge by binary ref as in comparePlaces. Each group has at most one
// ordinal per edition. HAVING discards churn and stable coverage before the
// four rowid lookups. Neither references nor location text cross into JS.
const changes=`WITH changed AS (
  SELECT max(oldCard) AS previous,max(newCard) AS current
  FROM (
    SELECT ref COLLATE BINARY AS ref,rowid AS oldCard,NULL AS newCard FROM main.posting INDEXED BY by_ref
    UNION ALL
    SELECT ref COLLATE BINARY AS ref,NULL,rowid FROM later.posting INDEXED BY by_ref
    ORDER BY ref
  )
  GROUP BY ref
  HAVING coverage_changed(max(oldCard),max(newCard),typeof(ref)='blob' AND length(ref)=12)
)
SELECT p.previous,b.location COLLATE BINARY<>a.location,x.geo COLLATE BINARY<>y.geo,x.remote<>y.remote
FROM changed p
LEFT JOIN main.card b ON b.rowid=p.previous
LEFT JOIN later.card a ON a.rowid=p.current
LEFT JOIN main.facts x ON x.rowid=p.previous
LEFT JOIN later.facts y ON y.rowid=p.current`

const linked=(mask,i)=>(mask[i>>>3]>>>(i&7))&1
const counts=()=>({total:0,same:0,location:0,geo:0,both:0,remoteChanged:0})
const categories=['same','location','geo','both']

function compare(db,before,after){
  checkCatalog(db,'main','oldCities',before)
  checkCatalog(db,'later','newCities',after)
  const oldMask=cityMask(db,'oldCities',before.providers.length)
  const newMask=cityMask(db,'newCities',after.providers.length)
  let oldCount=0,newCount=0
  db.function('coverage_changed',{directOnly:true},(previous,current,valid)=>{
    if(!valid)throw Error()
    const a=provider(before.providers,previous),b=provider(after.providers,current)
    if(a!==null)oldCount++
    if(b!==null)newCount++
    if(a===null||b===null)return 0
    if(a!==b)throw Error()
    return linked(oldMask,previous-1)^linked(newMask,current-1)
  })
  const lost=counts(),gained=counts(),rows=db.prepare(changes)
  rows.setReturnArrays(true)
  for(const [previous,location,geo,remote] of rows.iterate()){
    if(location===null||geo===null||remote===null)throw Error()
    const group=linked(oldMask,previous-1)?lost:gained
    group.total++
    group[categories[location+2*geo]]++
    // Remote eligibility can change independently of either geocoder input.
    group.remoteChanged+=remote
  }
  // The merged indexes must account for the entire inventory, including
  // groups that HAVING excluded from the result.
  if(oldCount!==before.providers.length||newCount!==after.providers.length)throw Error()
  return {lost,gained}
}

export function placeDrift(options){
  try{
    if(!options||typeof options!=='object'||Array.isArray(options))throw Error()
    const before=edition(field(options,'before')),after=edition(field(options,'after'))
    const db=new DatabaseSync(before.catalog.uri,{readOnly:true})
    try{
      db.exec('PRAGMA trusted_schema=OFF; PRAGMA query_only=ON; PRAGMA automatic_index=OFF; PRAGMA temp_store=MEMORY')
      db.prepare('ATTACH ? AS later').run(after.catalog.uri)
      db.prepare('ATTACH ? AS oldCities').run(before.cities.uri)
      db.prepare('ATTACH ? AS newCities').run(after.cities.uri)
      db.exec('BEGIN')
      return compare(db,before,after)
    }finally{db.close()}
  }catch{
    // Do not surface SQLite, JSON or filesystem diagnostics from private inputs.
    const failure=Error('Unable to compare place drift')
    failure.stack=failure.toString()
    throw failure
  }
}
