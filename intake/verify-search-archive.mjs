// Compare a complete joined index with one local MCP search store, including withdrawals.
import {readFileSync} from 'node:fs'
import {join} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {pathToFileURL} from 'node:url'
import {sha,sourceRows} from '../catalog-source.mjs'

const failure='Search archive verification failed'
const check=ok=>{if(!ok)throw Error(failure)}
const count=n=>Number.isSafeInteger(n)&&n>=0
const hash=s=>typeof s==='string'&&/^[a-f0-9]{64}$/.test(s)
const validPath=s=>typeof s==='string'&&s.trim().length>0&&!s.includes('\0')
const decoder=encoding=>new TextDecoder(encoding,{fatal:true,ignoreBOM:true})
const utf8=decoder('utf-8')
// SQLite's JS text conversion can silently replace damaged bytes with U+FFFD.
// Only accept TEXT storage, then decode its original bytes strictly.
const textBytes=column=>`CASE WHEN typeof(${column})='text' THEN CAST(${column} AS BLOB) END`

function parts(files,kind,total){
  check(Array.isArray(files)&&files.length===256)
  let rows=0
  for(const [i,part] of files.entries()){
    check(part.prefix===i.toString(16).padStart(2,'0')&&hash(part.sha256)&&
      count(part.bytes)&&count(part[kind]))
    rows+=part[kind]
  }
  check(rows===total)
}

function archive(directory,digest){
  const bytes=readFileSync(join(directory,'index.json'))
  check(sha(bytes)===digest)
  const index=JSON.parse(utf8.decode(bytes))
  const {contracts,built_at:built,totals}=index
  check(contracts.index==='2.0'&&contracts.job_card==='1.0'&&
    index.shard_prefix_length===2&&index.source_prefix_length===2)
  check(typeof built==='string'&&/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|\+00:00)$/.test(built)&&
    new Date(built).toISOString().slice(0,19)===built.slice(0,19))
  const {sources,listed,not_listed:withdrawn}=totals,cards=listed+withdrawn
  check(count(sources)&&count(listed)&&count(withdrawn)&&count(cards)&&totals.other_states===0&&
    (totals.cards===undefined||totals.cards===cards))
  const {joined}=JSON.parse(utf8.decode(readFileSync(join(directory,'join-summary.json'))))
  check(joined.sources===sources&&joined.cards===cards)
  parts(index.source_files,'sources',sources)
  parts(index.shards,'cards',cards)
  return {index,report:{digest,built,sources,cards,listed,withdrawn}}
}

function header(db,{digest,built,sources,cards,listed}){
  const rows=db.prepare(`SELECT store_contract,index_contract,job_card_contract,part,parts,phase,
    catalog_version,built_at,cards,listed,sources_rows,sources_end FROM store_state LIMIT 2`).all()
  check(rows.length===1)
  const s=rows[0]
  check(s.store_contract==='0.4'&&s.index_contract==='2.0'&&s.job_card_contract==='1.0'&&
    s.part===0&&s.parts===1&&s.phase==='ready'&&s.catalog_version===digest&&s.built_at===built&&
    s.cards===cards&&s.listed===listed&&s.sources_rows===sources&&s.sources_end===sources)
}

function compareSources(db,directory,files,sourceKey,report,text){
  const rows=db.prepare(`SELECT position,${textBytes('source_key')} AS key,${textBytes('record')} AS record
    FROM sources WHERE version=? COLLATE BINARY ORDER BY position`).iterate(report.digest)
  const remaining=new Map()
  let active=0,withdrawn=0
  for(const part of files)for(const source of sourceRows(directory,part)){
    const key=sourceKey(source),{listed,not_listed,other_states}=source
    check(typeof key==='string'&&key.length>0&&!remaining.has(key)&&count(listed)&&
      count(not_listed)&&(other_states===undefined||other_states===0))
    const {value:row}=rows.next()
    check(row?.position===remaining.size&&text.decode(row.key)===key&&text.decode(row.record)===JSON.stringify(source))
    remaining.set(key,{listed,not_listed})
    active+=listed
    withdrawn+=not_listed
  }
  check(rows.next().done&&remaining.size===report.sources&&active===report.listed&&withdrawn===report.withdrawn)
  return remaining
}

function readShard(directory,part,sourceKey,remaining){
  const bytes=readFileSync(join(directory,'cards',part.prefix+'.'+part.sha256+'.ndjson'))
  check(bytes.length===part.bytes&&sha(bytes)===part.sha256)
  // Preserve the exact card text, including whitespace and JSON escape spelling.
  const lines=utf8.decode(bytes).split(/\r?\n/)
  if(lines.at(-1)==='')lines.pop()
  check(lines.length===part.cards)
  const pending=new Map()
  for(const line of lines){
    const {id,listing,source}=JSON.parse(line)
    check(typeof id==='string'&&/^jc_[a-f0-9]{24}$/.test(id)&&id.slice(3,5)===part.prefix&&!pending.has(id))
    const key=sourceKey(source),counts=remaining.get(key),state=listing.state
    check(counts&&(state==='listed'||state==='not_listed'))
    check(--counts[state]>=0)
    pending.set(id,{key,listed:Number(state==='listed'),line})
  }
  return pending
}

function compareCards(db,directory,shards,sourceKey,remaining,cards,text){
  // The total also catches rows outside all valid ID ranges. Each valid ID
  // belongs to exactly one shard, regardless of row order or SQL constraints.
  check(db.prepare('SELECT count(*) AS n FROM postings').get().n===cards)
  const scan=db.prepare(`SELECT id,${textBytes('source_key')},listed,${textBytes('card')},card_sha256 FROM postings
    WHERE id BETWEEN ? AND ?`)
  scan.setReturnArrays(true)
  for(const part of shards){
    const pending=readShard(directory,part,sourceKey,remaining)
    const prefix='jc_'+part.prefix
    for(const [id,key,listed,card,digest] of scan.iterate(prefix+'0'.repeat(22),prefix+'f'.repeat(22))){
      const expected=pending.get(id)
      check(expected&&expected.key===text.decode(key)&&expected.listed===listed&&
        expected.line===text.decode(card)&&sha(expected.line)===digest)
      pending.delete(id)
    }
    check(!pending.size)
  }
  for(const row of remaining.values())check(row.listed===0&&row.not_listed===0)
}

export async function verifySearchArchive(options){
  try{
    const {directory,database,digest,registryRoot}=options
    check(validPath(directory)&&validPath(database)&&validPath(registryRoot)&&hash(digest))
    const {index,report}=archive(directory,digest)
    const {sourceKey}=await import(pathToFileURL(join(registryRoot,'contracts/03-index/rules.mjs')))
    check(typeof sourceKey==='function')
    const db=new DatabaseSync(database,{readOnly:true})
    try{
      db.exec('PRAGMA trusted_schema=OFF; PRAGMA temp_store=MEMORY; PRAGMA query_only=ON; BEGIN')
      header(db,report)
      const text=decoder(db.prepare('PRAGMA encoding').get().encoding)
      const remaining=compareSources(db,directory,index.source_files,sourceKey,report,text)
      compareCards(db,directory,index.shards,sourceKey,remaining,report.cards,text)
      return report
    }finally{db.close()}
  }catch{
    // Neither SQLite nor the filesystem, contract or JSON parser may disclose inputs.
    const error=Error(failure)
    error.stack=error.toString()
    throw error
  }
}

if(import.meta.main){
  try{
    check(process.argv.length===5)
    const [directory,database,digest]=process.argv.slice(2)
    console.log(JSON.stringify(await verifySearchArchive({directory,database,digest,registryRoot:process.env.MAP_REGISTRY_ROOT})))
  }catch{
    console.error(failure)
    process.exitCode=1
  }
}
