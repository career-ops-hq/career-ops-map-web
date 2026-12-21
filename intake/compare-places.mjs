import {realpathSync,statSync} from 'node:fs'
import {isAbsolute} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {pathToFileURL} from 'node:url'
import {placeCoverage} from './place-coverage.mjs'

function checkRecord(value){
  if(!value||typeof value!=='object'||Array.isArray(value))throw Error()
}

function field(record,key){
  const entry=Object.getOwnPropertyDescriptor(record,key)
  if(!entry||!Object.hasOwn(entry,'value'))throw Error()
  return entry.value
}

function closed(path){
  if(typeof path!=='string'||!isAbsolute(path)||path.includes('\0'))throw Error()
  const file=realpathSync(path),stat=statSync(file)
  // Immutable reads leave no sidecars, but would ignore pending WAL frames.
  if(!stat.isFile()||!stat.size||['-wal','-journal'].some(s=>statSync(file+s,{throwIfNoEntry:false})?.size))
    throw Error()
  return {uri:pathToFileURL(file).href+'?mode=ro&immutable=1',size:stat.size}
}

function edition(input){
  checkRecord(input)
  const seal=field(input,'seal'),providers=field(input,'providers')
  if(typeof seal!=='string'||!/^[a-f0-9]{64}$/.test(seal)||!Array.isArray(providers))throw Error()
  return {seal,providers,catalog:closed(field(input,'catalog')),cities:closed(field(input,'cities'))}
}

function checkSize(db,schema,file){
  const {page_count}=db.prepare(`PRAGMA ${schema}.page_count`).get()
  const {page_size}=db.prepare(`PRAGMA ${schema}.page_size`).get()
  if(page_count*page_size!==file.size)throw Error()
}

function checkCatalog(db,schema,source){
  checkSize(db,schema,source.catalog)
  const table=db.prepare(`PRAGMA ${schema}.table_list(posting)`).get()
  const columns=db.prepare(`PRAGMA ${schema}.table_xinfo(posting)`).all()
  const ref=columns.find(c=>c.name.toLowerCase()==='ref')
  if(table?.type!=='table'||table.wr||columns.some(c=>c.name.toLowerCase()==='rowid')||
     ref?.type.toUpperCase()!=='BLOB'||!ref.notnull||ref.hidden)throw Error()
  // One binary key per edition makes the two non-null ordinals below unique.
  const index=db.prepare(`PRAGMA ${schema}.index_list(posting)`).all().find(i=>i.name.toLowerCase()==='by_ref')
  const keys=db.prepare(`PRAGMA ${schema}.index_xinfo(by_ref)`).all().filter(c=>c.key)
  if(!index?.unique||index.partial||keys.length!==1||keys[0].cid!==ref.cid||keys[0].coll.toUpperCase()!=='BINARY')
    throw Error()
  if(db.prepare(`PRAGMA ${schema}.table_list(metadata)`).get()?.type!=='table')throw Error()
  const [row,extra]=db.prepare(`SELECT json FROM ${schema}.metadata LIMIT 2`).all()
  if(extra||typeof row?.json!=='string')throw Error()
  const meta=JSON.parse(row.json)
  if(meta?.seal!==source.seal||meta.total!==source.providers.length||
     db.prepare(`SELECT count(*) AS n FROM ${schema}.posting NOT INDEXED`).get().n!==meta.total)
    throw Error()
}

function cityMask(db,schema,source){
  checkSize(db,schema,source.cities)
  const table=db.prepare(`PRAGMA ${schema}.table_list(links)`).get()
  const keys=db.prepare(`PRAGMA ${schema}.table_xinfo(links)`).all().filter(c=>c.pk)
  if(table?.type!=='table'||!table.wr||keys.length!==2||keys.some(c=>!/^INT(?:EGER)?$/i.test(c.type))||
     !keys.some(c=>c.name.toLowerCase()==='card'&&c.pk===1)||
     !keys.some(c=>c.name.toLowerCase()==='city'&&c.pk===2))throw Error()
  // A posting has coverage if any city remains. Scan every link, including
  // those on additions and withdrawals, before trusting the ordinal mask.
  const total=source.providers.length,bits=new Uint8Array(Math.ceil(total/8))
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

// SQLite merges both covering indexes in key order. Adjacent equal keys
// form one group without sorting or retaining a posting dictionary. MAX
// selects the sole ordinal on each side, or NULL for an absent posting.
// Both projections use the index collation so GROUP BY can reuse the merge.
const pairs=`SELECT max(oldCard),max(newCard),typeof(ref)='blob' AND length(ref)=12
  FROM (
    SELECT ref COLLATE BINARY AS ref,rowid AS oldCard,NULL AS newCard FROM main.posting INDEXED BY by_ref
    UNION ALL
    SELECT ref COLLATE BINARY AS ref,NULL,rowid FROM later.posting INDEXED BY by_ref
    ORDER BY ref
  )
  GROUP BY ref`

function provider(providers,card){
  if(card===null)return null
  if(!Number.isSafeInteger(card)||card<1||card>providers.length)throw Error()
  const ats=field(providers,card-1)
  if(typeof ats!=='string')throw Error()
  return ats
}

const linked=(bits,i)=>(bits[i>>>3]>>>(i&7))&1

function compare(db,before,after){
  checkCatalog(db,'main',before)
  checkCatalog(db,'later',after)
  const oldMask=cityMask(db,'oldCities',before),newMask=cityMask(db,'newCities',after)
  const groups=new Map(),rows=db.prepare(pairs)
  rows.setReturnArrays(true)
  let previous=0,current=0
  for(const [oldCard,newCard,valid] of rows.iterate()){
    if(!valid)throw Error()
    const a=provider(before.providers,oldCard),b=provider(after.providers,newCard)
    if(a!==null&&b!==null&&a!==b)throw Error()
    const ats=a??b
    let group=groups.get(ats)
    if(!group){
      group={ats,before:0,after:0,both:0,lost:0,gained:0}
      groups.set(ats,group)
    }
    if(a!==null){group.before++;previous++}
    if(b!==null){group.after++;current++}
    if(a===null||b===null)continue
    group.both++
    const change=linked(newMask,newCard-1)-linked(oldMask,oldCard-1)
    if(change<0)group.lost++
    if(change>0)group.gained++
  }
  // Distinct rowids in [1,total] and a complete count prove dense ordinals.
  if(previous!==before.providers.length||current!==after.providers.length)throw Error()
  return placeCoverage(groups.values())
}

// The caller binds each city file and dense provider array to its own
// sealed catalog. A local row number has no meaning in the other edition.
export function comparePlaces(options){
  try{
    checkRecord(options)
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
    // Filesystem, SQLite and JSON diagnostics can contain private details.
    const failure=Error('Unable to compare places')
    failure.stack=failure.toString()
    throw failure
  }
}
