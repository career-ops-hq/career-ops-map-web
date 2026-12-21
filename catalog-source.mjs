// Read the joined publication on this Mac, never the partial ATS round.
import {readFileSync as read, readdirSync, constants, copyFileSync, mkdirSync, statSync} from 'node:fs'
import {createHash} from 'node:crypto'
import {join,dirname,basename} from 'node:path'
import assert from 'node:assert/strict'

export const sha=data=>createHash('sha256').update(data).digest('hex')
export const sourceKey=({ats,board,region})=>JSON.stringify([ats,board,region])
// Replacement characters could hide malformed bytes inside an otherwise valid field.
const utf8=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true})

// The Map build, brand index and board lookup all read the same physical
// records. Validate the empty fragments too, before interpreting their bytes.
function* records(dir,kind,part){
  const {prefix,sha256,bytes}=part,expected=part[kind]
  const label=kind==='cards'?'card':'source'
  if(typeof prefix!=='string'||!/^[a-f0-9]{2}$/.test(prefix)||
     typeof sha256!=='string'||!/^[a-f0-9]{64}$/.test(sha256)||
     !Number.isSafeInteger(expected)||expected<0)throw Error('Invalid '+label+' shard metadata')
  const block=read(join(dir,kind,prefix+'.'+sha256+'.ndjson'))
  if(block.length!==bytes||sha(block)!==sha256)throw Error('Invalid '+label+' shard '+prefix)
  // Drop only the empty suffix after a final LF (also the sole split item
  // for zero bytes). Blank records still count and must pass JSON parsing.
  const lines=utf8.decode(block).split('\n')
  if(lines.at(-1)==='')lines.pop()
  if(lines.length!==expected)throw Error('Partial shard '+prefix)
  for(const line of lines){
    // The parser's default error can quote the offending record in build logs.
    let row
    try{row=JSON.parse(line)}catch{throw new SyntaxError('Invalid JSON in '+label+' shard '+prefix)}
    yield row
  }
}

export function sourceRows(dir,part){
  return records(dir,'sources',part)
}

export function* cardRows(dir,part){
  for(const card of records(dir,'cards',part)){
    const state=card?.listing?.state
    if(state!=='listed'&&state!=='not_listed')throw Error('Invalid card state in shard '+part.prefix)
    yield card
  }
}

// Row numbers must agree even when a file contains only withdrawn postings.
export function* listedCards(dir,part){
  for(const card of cardRows(dir,part))if(card.listing.state==='listed')yield card
}

const receipt=process.env.MAP_CATALOG_RECEIPT||'data/prepared/rollout.json'
const publications=process.env.MAP_CATALOG_PUBLICATIONS||'data/publications'
const rounds=process.env.MAP_CATALOG_SUMMARIES||'data/summaries'
// A finished round can precede the auditor's copy. In this case require
// independent confirmation of the live MCP digest in addition to both receipts.
export function latestSummary(liveHash,folder=rounds,root=publications){
  assert(/^[a-f0-9]{64}$/.test(liveHash),'Falta catalog.digest del MCP oficial')
  const file=readdirSync(folder).filter(f=>/^resumen-\d{4}-\d\d-\d\dT\d{4}Z\.json$/.test(f))
    .sort().reverse().find(f=>statSync(join(folder,f)).size>0)
  assert(file,'No hay un recibo de cierre')
  const r=JSON.parse(read(join(folder,file)))
  assert.equal(r.join?.outcome,'joined')
  const dir=r.publication_out
  assert(dirname(dir)===root&&/^[a-f0-9-]{36}$/.test(basename(dir)))
  for(const name of ['kv','search']){
    const d=r.destinations[name]
    assert(d.outcome==='published'&&d.actual===liveHash&&d.candidate===liveHash,'Falta confirmar '+name)
  }
  const {index,hash}=publication(dir)
  assert.equal(hash,liveHash,'La publicación local no coincide con el MCP')
  const summary=read(join(dir,'join-summary.json'))
  assert.deepEqual(JSON.parse(summary).joined,r.join.joined)
  return {dir,index,hash,summary:sha(summary)}
}
// The receipt must identify a closed join and agree with both serving destinations.
// Reject partial rollouts even if one of the hashes matches.
export function closedPublication(file=receipt,root=publications){
  const r=JSON.parse(read(file))
  assert(r.complete===true&&r.join?.outcome==='joined','La publicación unida aún no se ha cerrado')
  const dir=r.publication_out
  assert(dirname(dir)===root&&basename(dir)===r.id&&/^[a-f0-9-]{36}$/.test(r.id),'Ruta de publicación inesperada')
  const hash=sha(read(join(dir,'index.json')))
  for(const name of ['kv','search']){
    const d=r.destinations[name]
    assert(d.outcome==='published'&&d.actual===hash&&d.candidate===hash,'Falta confirmar '+name)
  }
  assert.equal(sha(read(join(dir,'join-summary.json'))),r.join.summary_sha256)
  const {index,hash:verified}=publication(dir)
  assert.equal(hash,verified)
  assert.equal(index.built_at,r.built_at)
  assert(Number.isFinite(Date.parse(r.built_at)))
  return {dir,index,hash,summary:r.join.summary_sha256}
}

// Copy exactly the files listed by the signed-off index. APFS shares unchanged blocks.
export function clonePublication({dir,index,hash,summary},to){
  mkdirSync(to)
  const clone=name=>copyFileSync(join(dir,name),join(to,name),constants.COPYFILE_FICLONE|constants.COPYFILE_EXCL)
  clone('index.json')
  clone('join-summary.json')
  assert.equal(sha(read(join(to,'index.json'))),hash)
  assert.equal(sha(read(join(to,'join-summary.json'))),summary)
  for(const [kind,parts] of [['cards',index.shards],['sources',index.source_files]]){
    mkdirSync(join(to,kind))
    for(const s of parts)clone(kind+'/'+s.prefix+'.'+s.sha256+'.ndjson')
  }
}

// Validate schemas, shard ordering and source totals up front. Build consumes the
// returned per-board counters as it streams the card shards.
export function publication(dir){
  const bytes=read(join(dir,'index.json'))
  const index=JSON.parse(bytes)
  const {totals,shards,source_files:sources,contracts}=index
  assert(contracts.index==='2.0'&&contracts.job_card==='1.0','Unsupported MCP schema')
  assert.equal(index.shard_prefix_length,2)
  assert.equal(index.source_prefix_length,2)
  const summary=JSON.parse(read(join(dir,'join-summary.json'))).joined
  assert.equal(summary.sources,totals.sources)
  assert.equal(totals.other_states,0)
  assert.equal(summary.cards,totals.listed+totals.not_listed)
  assert(totals.listed>0&&totals.sources>0)
  const boards=new Map()
  for(const [kind,parts,n] of [['sources',sources,totals.sources],['cards',shards,summary.cards]]){
    assert.equal(parts.length,256)
    let rows=0
    for(const [i,s] of parts.entries()){
      assert.equal(s.prefix,i.toString(16).padStart(2,'0'))
      assert(/^[a-f0-9]{64}$/.test(s.sha256))
      const path=join(dir,kind,s.prefix+'.'+s.sha256+'.ndjson')
      assert.equal(statSync(path).size,s.bytes)
      rows+=s[kind]
      // Cards are hashed by both build.mjs and index-brands.mjs during ingestion.
      if(kind==='cards')continue
      for(const row of sourceRows(dir,s)){
        const key=sourceKey(row)
        assert(row.ats&&row.board&&!boards.has(key),'Missing or duplicate board '+key)
        boards.set(key,row.listed)
      }
    }
    assert.equal(rows,n)
  }
  assert.equal(boards.size,totals.sources)
  return {index,hash:sha(bytes),boards}
}
