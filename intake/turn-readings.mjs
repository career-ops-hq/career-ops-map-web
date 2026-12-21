// Private, offline replay of performTurn evidence. Only the operator supplies
// the directory, external review digest and explicit key/digest pairs. This
// does not open the journal, authorize a fetch or admit a board for publication.
import {createHash} from 'node:crypto'
import {constants,lstatSync,realpathSync} from 'node:fs'
import {open} from 'node:fs/promises'
import {join,resolve} from 'node:path'
import {isDeepStrictEqual} from 'node:util'
import address from '../public/intake.js'
import {planProviderWaves} from './provider-waves.mjs'

// The plan shares the operator's 8 MiB input budget. Bound decoded work
// both per board and across all selected boards, even on a 30-board plan.
const MiB=1024*1024
const limits={review:MiB,plan:8*MiB,board:16*MiB,total:64*MiB}
const decoder=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true})
const digest=s=>typeof s==='string'&&/^[a-f0-9]{64}$/.test(s)
const text=s=>typeof s==='string'&&s.trim().length>0&&s.isWellFormed()
const object=v=>v!==null&&typeof v==='object'&&!Array.isArray(v)
const count=(n,min,max)=>Number.isSafeInteger(n)&&n>=min&&n<=max
const check=ok=>{if(!ok)throw Error()}
const channels=new Set(['web','cli','community','scanner','discovery','control'])
const holds=new Set(['blocked','suspended','unavailable','limit','incomplete','unverified','empty','timeout','review'])
const common=['id','base','signature','selected','turns','maxRequests','deferred','excluded','review']

function fields(row,names){
  return object(row)&&Object.keys(row).length===names.length&&names.every(name=>Object.hasOwn(row,name))
}

// Capture approval before any asynchronous work. A pair cannot override the
// approved URL, supply a path or change another key's choice during a read.
function selection(selected){
  check(Array.isArray(selected))
  const length=Object.getOwnPropertyDescriptor(selected,'length').value
  check(count(length,1,30))
  const keys=new Set(),hashes=new Set(),pairs=[]
  for(let i=0;i<length;i++){
    const pair=Object.getOwnPropertyDescriptor(selected,i)?.value
    check(object(pair)&&Reflect.ownKeys(pair).length===2)
    const key=Object.getOwnPropertyDescriptor(pair,'key')?.value
    const sha256=Object.getOwnPropertyDescriptor(pair,'sha256')?.value
    check(text(key)&&key.length<=1024&&digest(sha256)&&!keys.has(key)&&!hashes.has(sha256))
    keys.add(key)
    hashes.add(sha256)
    pairs.push({key,sha256})
  }
  return pairs.sort((a,b)=>a.key<b.key?-1:a.key>b.key?1:0)
}

const stat=path=>lstatSync(path,{bigint:true})
function privateEntry(info,dir){
  check(!(info.mode&0o077n)&&(dir?info.isDirectory():info.isFile()&&info.nlink===1n))
}
function unchanged(a,b){
  privateEntry(b,a.isDirectory())
  check(a.dev===b.dev&&a.ino===b.ino)
  if(a.isFile())check(a.size===b.size&&a.mtimeNs===b.mtimeNs&&a.ctimeNs===b.ctimeNs)
}

function evidence(directory,id,signal){
  check(text(directory)&&!/^([a-z][\w+.-]*:|\/\/)/i.test(directory))
  const parent=resolve(directory),dir=join(parent,id)
  const root=stat(parent)
  privateEntry(root,true)
  const turn=stat(dir)
  privateEntry(turn,true)
  check(realpathSync.native(dir)===join(realpathSync.native(parent),id))
  const files=new Map()
  function verify(){
    unchanged(root,stat(parent))
    unchanged(turn,stat(dir))
    for(const [path,info] of files)unchanged(info,stat(path))
  }

  // Read only a bounded regular file through the checked descriptor. Never
  // follow a link or let concurrent growth turn a size check into an unbounded
  // allocation. Recheck identities after awaiting the eligibility decision.
  async function load(name,expected,limit){
    signal?.throwIfAborted()
    const path=join(dir,name),info=stat(path)
    privateEntry(info,false)
    check(info.size>0n&&info.size<=limit)
    const file=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK)
    let bytes
    try{
      unchanged(info,await file.stat({bigint:true}))
      unchanged(root,stat(parent))
      unchanged(turn,stat(dir))
      signal?.throwIfAborted()
      bytes=Buffer.alloc(Number(info.size))
      for(let offset=0;offset<bytes.length;){
        signal?.throwIfAborted()
        const {bytesRead}=await file.read(bytes,offset,bytes.length-offset,offset)
        check(bytesRead>0)
        offset+=bytesRead
      }
      unchanged(info,await file.stat({bigint:true}))
    }finally{await file.close()}
    signal?.throwIfAborted()
    check(createHash('sha256').update(bytes).digest('hex')===expected)
    const source=decoder.decode(bytes),value=JSON.parse(source)
    // The writer uses a single JSON record with a final LF. Round-tripping
    // also rejects duplicate names that JSON.parse would silently discard.
    check(object(value)&&JSON.stringify(value)+'\n'===source)
    files.set(path,info)
    return {value,size:bytes.length}
  }
  return {load,verify}
}

function sourcesOf(plan){
  const {sources,waves,selected,turns}=plan
  check(count(selected,1,30)&&Array.isArray(sources)&&sources.length===selected&&
    count(turns,1,selected)&&Array.isArray(waves)&&waves.length===turns&&
    waves.every(wave=>Array.isArray(wave)&&count(wave.length,1,2)))
  const work=waves.flat()
  // The scheduler checks exact board keys, receipt identities and distinct
  // providers per wave without consulting the ledger or any transport.
  check(work.length===selected&&isDeepStrictEqual(planProviderWaves(work).waves,waves))
  const receipts=work.reduce((n,row)=>n+row.ids.length,0)
  check(count(plan.maxRequests,1,144)&&[plan.deferred,plan.excluded,plan.review].every(n=>count(n,0,5000))&&
    receipts+plan.deferred+plan.excluded+plan.review<=5000)
  const byKey=new Map(),urls=new Set()
  for(const [i,source] of sources.entries()){
    check(fields(source,['key','url','channels'])&&source.key===work[i].key)
    const {key,url,channels:list}=source
    check(Array.isArray(list)&&count(list.length,1,work[i].ids.length)&&
      list.every((channel,j)=>channels.has(channel)&&(!j||list[j-1]<channel)))
    check(text(url)&&url.length<=300&&!urls.has(url))
    const target=new URL(url)
    check(target.protocol==='https:'&&(url===target.origin||url===target.origin+target.pathname)&&
      !/(^|\.)home\.arpa$/.test(target.hostname)&&address.boardAddress(url)===url)
    urls.add(url)
    byKey.set(key,source)
  }
  return byKey
}

function reviewed(plan,report,pairs){
  check(fields(plan,[...common,'snapshot','sources','waves'])&&
    fields(report,[...common,'reviewCount','state','sent','read','jobs','planDigest'])&&
    common.every(name=>plan[name]===(name==='review'?report.reviewCount:report[name])))
  const sources=sourcesOf(plan)
  check(count(report.sent,0,plan.maxRequests)&&Array.isArray(report.review)&&report.review.length===sources.size)
  const seen=new Set(),hashes=new Set(),complete=new Map()
  let jobs=0
  for(const row of report.review){
    const {key,reason,started,finished}=row
    const source=sources.get(key)
    check(source&&!seen.has(key)&&isDeepStrictEqual(source.channels,row.channels))
    seen.add(key)
    const names=['key','reason','channels']
    if(started!==undefined||finished!==undefined){
      check(count(started,0,Number.MAX_SAFE_INTEGER)&&count(finished,started,Number.MAX_SAFE_INTEGER))
      names.push('started','finished')
    }
    if(reason==='complete'){
      check(digest(row.sha256)&&!hashes.has(row.sha256)&&count(row.jobs,1,500))
      hashes.add(row.sha256)
      complete.set(key,row)
      jobs+=row.jobs
      names.push('jobs','sha256')
    }else check(holds.has(reason))
    check(fields(row,names))
  }
  check(report.read===complete.size&&report.jobs===jobs)
  return pairs.map(({key,sha256})=>{
    const row=complete.get(key)
    check(row?.sha256===sha256)
    return {source:sources.get(key),row}
  })
}

const readingFields=new Set(['key','url','profile','linked','cards','complete'])
function checkReading(data,source,jobs,ids){
  check(Object.keys(data).every(name=>readingFields.has(name))&&data.linked===false&&
    data.key===source.key&&data.url===source.url&&(data.complete===undefined||data.complete===true)&&
    Array.isArray(data.cards)&&data.cards.length===jobs)
  if(data.profile!==undefined)check(text(data.profile?.name))
  const [,provider,region,tenant]=source.key.split('\n')
  // Posting ids are local to a board. Card ids identify the posting across
  // the entire selection. Keep the original card order and spelling.
  const postings=new Set(),urls=new Set()
  for(const card of data.cards){
    check(object(card)&&text(card.id)&&!ids.has(card.id))
    ids.add(card.id)
    if(card.url!==undefined){
      check(text(card.url))
      const url=new URL(card.url)
      check(url.protocol==='https:'&&!url.username&&!url.password&&url.href===card.url&&!urls.has(card.url))
      urls.add(card.url)
    }
    if(card.listing!==undefined)check(card.listing?.state==='listed')
    if(card.employer!==undefined&&data.profile)check(card.employer?.name===data.profile.name)
    if(card.source!==undefined){
      const ref=card.source
      check(ref?.ats===provider&&(ref.region??'')===region&&text(ref.board)&&
        (ref.board===tenant||ref.board.toLowerCase()===tenant)&&
        (ref.kind===undefined||ref.kind==='employer_board'))
      if(ref.posting_id!==undefined){
        check(text(ref.posting_id)&&!postings.has(ref.posting_id))
        postings.add(ref.posting_id)
      }
    }
  }
}

/**
 * Supply the private parent directory, id, base and signature from performTurn.
 * The operator must independently retain reviewDigest and the approved
 * {key,sha256} pairs. Older reviews without a pinned plan cannot be replayed.
 * Recheck only selected sources with openBoardPolicy. The official writer
 * still owns full registry identity and card validation before staging.
 */
export async function readTurnSelection(options){
  let signal
  try{
    const {directory,id,base,signature,reviewDigest,selected,policy}=options
    signal=options.signal
    check(signal==null||signal instanceof AbortSignal)
    signal?.throwIfAborted()
    check(typeof id==='string'&&/^[a-z][a-z0-9-]{0,47}$/.test(id)&&[base,signature,reviewDigest].every(digest))
    const pairs=selection(selected)
    check(await policy.assertCurrent()!==false)
    signal?.throwIfAborted()
    const {load,verify}=evidence(directory,id,signal)
    const {value:report}=await load('review.json',reviewDigest,limits.review)
    check(report.id===id&&report.base===base&&report.signature===signature&&
      report.state==='awaiting-review'&&digest(report.planDigest))
    const {value:plan}=await load('plan.json',report.planDigest,limits.plan)
    check(object(plan.snapshot)&&isDeepStrictEqual(plan.snapshot,policy.snapshot))
    const picks=reviewed(plan,report,pairs)
    let remaining=limits.total
    const readings=[],ids=new Set()
    for(const {source,row} of picks){
      const {value,size}=await load(row.sha256+'.json',row.sha256,Math.min(limits.board,remaining))
      remaining-=size
      checkReading(value,source,row.jobs,ids)
      readings.push(value)
    }
    signal?.throwIfAborted()
    check(await policy.requireCandidates(picks.map(item=>item.source),signal)!==false)
    signal?.throwIfAborted()
    check(await policy.assertCurrent()!==false&&isDeepStrictEqual(plan.snapshot,policy.snapshot))
    signal?.throwIfAborted()
    verify()
    return readings
  }catch{
    let aborted=false
    try{aborted=signal instanceof AbortSignal&&signal.aborted}catch{ /* Invalid signal. */ }
    if(aborted)throw new DOMException('Turn selection cancelled','AbortError')
    throw Error('Invalid or stale turn selection')
  }
}
