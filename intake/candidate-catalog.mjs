// Append-only dress rehearsal. This produces the file index read by the
// *real* MCP server and Map, never a production receipt. Only the canonical
// registry can admit a board or publish a new official edition.
import assert from 'node:assert/strict'
import {chmodSync,closeSync,constants,copyFileSync,fstatSync,lstatSync,mkdirSync,mkdtempSync,openSync,
  readFileSync,realpathSync,renameSync,rmSync,writeFileSync} from 'node:fs'
import {basename,dirname,join,relative,sep} from 'node:path'
import {pathToFileURL} from 'node:url'
import {isDeepStrictEqual} from 'node:util'
import {isPromise,isProxy} from 'node:util/types'
import {publication,sha,sourceKey as boardKey,sourceRows} from '../catalog-source.mjs'
import {batchWriter} from './mcp.mjs'
import {registry} from './registry.mjs'

const order=(a,b)=>a<b?-1:a>b?1:0
const check=(condition)=>assert(condition,'Invalid or overlapping candidate data')
const file=(dir,part)=>join(dir,'cards',part.prefix+'.'+part.sha256+'.ndjson')
const utf8=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true})
const isDigest=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value)

// Only the coordinator can bind the prior decision and index. Snapshot
// their distinct roles before giving control to either policy check.
function carryProof(value,digest){
  check(value!==null&&typeof value==='object'&&!isProxy(value)&&
    [Object.prototype,null].includes(Object.getPrototypeOf(value))&&Reflect.ownKeys(value).length===3)
  const proof={}
  for(const key of ['decision','prior','summary']){
    const field=Object.getOwnPropertyDescriptor(value,key)
    check(field?.enumerable&&isDigest(field.value))
    proof[key]=field.value
  }
  check(new Set([digest,...Object.values(proof)]).size===4)
  return proof
}

function readingHours(primary,summary){
  const fd=openSync(join(primary,'join-summary.json'),constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK)
  try{
    check(fstatSync(fd).isFile())
    const bytes=readFileSync(fd)
    check(sha(bytes)===summary)
    let data
    try{data=JSON.parse(utf8.decode(bytes))}
    catch{throw new SyntaxError('Invalid parent summary')}
    const hours=data?.max_reading_age_hours
    check(Number.isInteger(hours)&&Object.hasOwn(data,'max_reading_age_hours')&&hours>0&&hours<=168)
    return hours
  }finally{closeSync(fd)}
}

// The registry validates the card schema. Bind every observation to its
// exact JSON path so serialization cannot drop, move or replace a date.
function observations(card){
  const dates=new Map()
  function visit(record,path){
    for(const [key,value] of Object.entries(record)){
      if(key==='first_seen_at'){
        check(typeof value==='string')
        dates.set(JSON.stringify(path),value)
      }else if(value&&typeof value==='object')visit(value,[...path,key])
    }
  }
  visit(card,[])
  check(dates.size>0)
  return dates
}

function prepareCarry(value,digest,primary,readings){
  const proof=carryProof(value,digest),hours=readingHours(primary,proof.summary)
  const times=new Map()
  // Pin any cards already available before approval. The writer supplies
  // the complete set of observations checked against the parent.
  for(const {cards} of readings){
    if(!Array.isArray(cards))continue
    for(const card of cards){
      check(!times.has(card.id))
      times.set(card.id,observations(card))
    }
  }
  return {proof,hours,times}
}

// Parse only whole seconds with Date. Both inclusive bounds have the
// parent's fractional part, which can be more precise than milliseconds.
function utc(value){
  const match=typeof value==='string'&&/^((?!0000)\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(?:\.(\d+))?Z$/.exec(value)
  check(match)
  const ms=Date.parse(match[1]+'Z')
  check(Number.isFinite(ms)&&new Date(ms).toISOString()===match[1]+'.000Z')
  return {ms,fraction:match[2]??''}
}

function checkWindow(built,hours,batch,cards,times){
  const end=utc(built),start=end.ms-hours*3600000
  function within(value){
    const {ms,fraction}=utc(value)
    const width=Math.max(fraction.length,end.fraction.length)
    const cmp=order(fraction.padEnd(width,'0'),end.fraction.padEnd(width,'0'))
    check((ms>start||ms===start&&cmp>=0)&&(ms<end.ms||ms===end.ms&&cmp<=0))
  }
  within(batch)
  for(const card of cards){
    const observed=observations(card)
    for(const time of observed.values())within(time)
    if(times.has(card.id))check(isDeepStrictEqual(times.get(card.id),observed))
    times.set(card.id,observed)
  }
  check(times.size===cards.length)
}

// Match candidate-readings for public links. A legacy link without a
// parseable origin can still collide literally. Never rewrite a stored URL.
function postingPath(value){
  if(typeof value!=='string'||!value)return
  const url=URL.parse(value)
  return url&&url.origin!=='null'?url.origin+url.pathname.replace(/\/$/,''):value
}

function candidatePaths(cards){
  const paths=new Set()
  for(const card of cards){
    const path=postingPath(card.url)
    if(path===undefined)continue
    check(!paths.has(path))
    paths.add(path)
  }
  return paths
}

function readRow(line){
  let row
  // Avoid repairing invalid UTF-8 or quoting a record in a parse error.
  try{row=JSON.parse(utf8.decode(line))}
  catch{throw new SyntaxError('Invalid candidate row')}
  check(typeof row?.id==='string'&&row.id.length>0)
  return row
}

// Inspect every parent row, including withdrawals. Only the new paths
// survive across shards. Copy-only shards need no output buffer.
function scanParent(bytes,paths,visit){
  let offset=0
  while(offset<bytes.length){
    const end=bytes.indexOf(10,offset)
    check(end>offset)
    const row=readRow(bytes.subarray(offset,end))
    if(paths)check(!paths.has(postingPath(row.url)))
    visit?.(row.id,bytes.subarray(offset,end+1))
    offset=end+1
  }
}

// Input cards and sources have already passed the registry's reader. Keep
// exact base bytes (including withdrawn cards). No global row number or date
// is reused as an identity. An existing id blocks the whole batch.
export function insertLines(bytes,items,encode){
  return mergeShard(bytes,items,encode)
}

function mergeShard(bytes,items,encode,paths,times){
  check(bytes instanceof Uint8Array)
  const pending=[...items].sort((a,b)=>order(a.id,b.id))
  const output=[]
  let index=0,prior=''
  function append(){
    const next=pending[index++]
    const {id}=next
    check(typeof id==='string'&&id>prior)
    const text=encode(next)
    check(typeof text==='string'&&!text.includes('\n'))
    const line=Buffer.from(text+'\n')
    const row=readRow(line)
    check(row.id===id)
    if(times){
      check(isDeepStrictEqual(times.get(id),observations(row)))
      times.delete(id)
    }
    output.push(line)
    prior=id
  }
  scanParent(bytes,paths,(id,line)=>{
    while(index<pending.length&&pending[index].id<id)append()
    check(id>prior&&id!==pending[index]?.id)
    output.push(line)
    prior=id
  })
  while(index<pending.length)append()
  return Buffer.concat(output)
}

async function stage({registryRoot,primary,digest,readings,approved,policy,signal,stageDir,carry}){
  const load=path=>import(pathToFileURL(join(registryRoot,path)))
  const [{addSourceFiles},{shardPrefix,canonicalJson,sourceKey},{checkStagedIndex},core]=await Promise.all([
    load('catalog/bridge-index.mjs'),load('contracts/03-index/rules.mjs'),load('catalog/index-writer.mjs'),
    registry(registryRoot)
  ])
  signal?.throwIfAborted()
  const {index,hash}=publication(primary)
  check(hash===digest)
  const {entries,cards,files}=await (await batchWriter(registryRoot))(readings,signal)
  const paths=candidatePaths(cards)
  // Policy checks URLs. Bind each one to the exact ATS, tenant and region
  // in the writer's entries, then consume its source count exactly once.
  check(entries.length===approved.size)
  const expected=new Map()
  for(const entry of entries){
    const {key,url,source}=entry
    check(approved.has(key)&&approved.get(key)===url&&!expected.has(key))
    const board=core.candidate(url)
    check(board&&source.kind==='employer_board'&&boardKey(board)===boardKey(source)&&sourceKey(source)===key)
    expected.set(key,entry.cards.length)
  }
  const delta=JSON.parse(files.get('index.json'))
  if(carry)checkWindow(index.built_at,carry.hours,delta.built_at,cards,carry.times)
  const records=[],keys=new Set()
  for(const part of index.source_files)for(const source of sourceRows(primary,part)){
    const key=sourceKey(source)
    check(key&&!keys.has(key))
    keys.add(key)
    records.push(source)
  }
  for(const part of delta.source_files){
    const bytes=files.get('sources/'+part.prefix+'.'+part.sha256+'.ndjson')
    check(bytes.length===part.bytes&&sha(bytes)===part.sha256)
    const lines=utf8.decode(bytes).split('\n')
    if(lines.at(-1)==='')lines.pop()
    check(lines.length===part.sources)
    for(const text of lines){
      const source=JSON.parse(text),key=sourceKey(source)
      check(key&&!keys.has(key)&&source.listed>0&&expected.get(key)===source.listed)
      expected.delete(key)
      keys.add(key)
      records.push(source)
    }
  }
  check(!expected.size&&records.length===index.totals.sources+entries.length)
  records.sort((a,b)=>order(sourceKey(a),sourceKey(b)))
  const bins=Map.groupBy(cards,c=>shardPrefix(c.id,index.shard_prefix_length))
  mkdirSync(join(stageDir,'cards'),{mode:0o700})
  mkdirSync(join(stageDir,'sources'),{mode:0o700})
  const shards=[]
  for(const part of index.shards){
    signal?.throwIfAborted()
    const rows=bins.get(part.prefix)
    const before=readFileSync(file(primary,part))
    check(before.length===part.bytes&&sha(before)===part.sha256)
    if(!rows){
      scanParent(before,paths)
      const copy=file(stageDir,part)
      copyFileSync(file(primary,part),copy,constants.COPYFILE_FICLONE|constants.COPYFILE_EXCL)
      chmodSync(copy,0o600)
      shards.push(part)
      continue
    }
    const after=mergeShard(before,rows,canonicalJson,paths,carry?.times)
    const next={prefix:part.prefix,cards:part.cards+rows.length,bytes:after.length,sha256:sha(after)}
    writeFileSync(file(stageDir,next),after,{flag:'wx',mode:0o600})
    shards.push(next)
  }
  // Only an ordinary, strictly newer batch advances the time reference.
  if(carry)check(!carry.times.size)
  else check(Date.parse(delta.built_at)>Date.parse(index.built_at))
  const built_at=carry?index.built_at:delta.built_at
  const {header,sourceFiles}=addSourceFiles({...index,shards,built_at},records)
  if(carry)check(header.built_at===built_at)
  check(header.totals.listed===index.totals.listed+cards.length&&
    header.totals.not_listed===index.totals.not_listed&&header.totals.other_states===0)
  for(const {key,bytes} of sourceFiles)writeFileSync(join(stageDir,key),bytes,{flag:'wx',mode:0o600})
  const bytes=Buffer.from(canonicalJson(header)+'\n')
  // Registry checks include all payload hashes, contract versions, IDs,
  // source membership, counts by system and listing state.
  checkStagedIndex(stageDir,bytes)
  signal?.throwIfAborted()
  const allowed=await policy.requireCandidates(entries,signal)
  if(carry)check(allowed!==false)
  signal?.throwIfAborted()
  const candidate=sha(bytes)
  const summary={kind:carry?'map-local-carry-v1':'map-local-candidate-v1',base:digest,candidate,
    joined:{sources:records.length,cards:header.totals.listed+header.totals.not_listed,
      new_cards:cards.length,new_sources:entries.length}}
  if(carry)summary.carry=carry.proof
  writeFileSync(join(stageDir,'join-summary.json'),canonicalJson(summary)+'\n',{mode:0o600,flag:'wx'})
  writeFileSync(join(stageDir,'index.json'),bytes,{mode:0o600,flag:'wx',flush:true})
  check(publication(stageDir).hash===candidate)
  return {...summary,built:header.built_at,listed:header.totals.listed,changedShards:bins.size}
}

/** Directory must not exist. A failed stage cannot alter the base or an
 * earlier candidate. Caller serializes staging and owns the decision log. */
export async function buildCandidate(options){
  return build(options,false)
}

export async function buildCarriedCandidate(options){
  return build(options,true)
}

async function build(options,carried){
  const {registryRoot,primary,digest,readings,policy,signal,out}=options
  signal?.throwIfAborted()
  check(Array.isArray(readings)&&readings.length>0&&readings.length<=30)
  check(isDigest(digest))
  // Resolve the parent before staging. A symlink can lead back into the
  // original, and even a dangling link occupies the destination name.
  const parent=realpathSync.native(dirname(out))
  const target=join(parent,basename(out))
  const fromBase=relative(realpathSync.native(primary),target)
  check(fromBase.startsWith('..'+sep)&&!lstatSync(target,{throwIfNoEntry:false}))
  const approved=new Map(readings.map(({key,url})=>[key,url]))
  check(approved.size===readings.length)
  const carry=carried?prepareCarry(options.carry,digest,primary,readings):undefined
  const allowed=await policy.requireCandidates(readings,signal)
  if(carry)check(allowed!==false)
  signal?.throwIfAborted()
  const stageDir=mkdtempSync(join(parent,'.candidate-'))
  try{
    const result=await stage({registryRoot,primary,digest,readings,approved,policy,signal,stageDir,carry})
    const current=policy.assertCurrent()
    if(carry){
      // The final barrier must be synchronous. Never install on a promise.
      if(isPromise(current))current.catch(()=>{})
      check(current!==false&&typeof current?.then!=='function')
      const latest=carryProof(options.carry,digest)
      check(Object.keys(carry.proof).every(key=>carry.proof[key]===latest[key]))
      check(readingHours(primary,latest.summary)===carry.hours)
    }
    signal?.throwIfAborted()
    check(sha(readFileSync(join(primary,'index.json')))===digest)
    check(!lstatSync(target,{throwIfNoEntry:false}))
    renameSync(stageDir,target)
    return result
  }catch(error){
    rmSync(stageDir,{recursive:true,force:true})
    throw error
  }
}
