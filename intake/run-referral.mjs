// Trusted Studio operator only. This command can review or reserve one batch.
// It never contacts an ATS, sends a message or writes to a registry checkout.
import {execFileSync} from 'node:child_process'
import {lstatSync,readFileSync} from 'node:fs'
import {isAbsolute,join,resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import {DatabaseSync} from 'node:sqlite'
import {sha} from '../catalog-source.mjs'
import {readPresent} from './operator-turn.mjs'
import {openRegistryReviewPolicy,readCoreBoards} from './registry-snapshot.mjs'
import {operatorReferral} from './operator-referral.mjs'
import {openProviderJournal} from './provider-journal.mjs'
import {openRegistryLedger} from './registry-ledger.mjs'
import {referralPackages} from './referral-package.mjs'

const check=ok=>{if(!ok)throw Error('Invalid referral operation')}
const digest=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value)
function day(value){
  check(typeof value==='string'&&/^\d\d\d\d-\d\d-\d\d$/.test(value)&&
    new Date(value+'T00:00:00Z').toISOString().slice(0,10)===value)
  return value
}
function privateFile(path){
  const stat=lstatSync(path)
  check(stat.isFile()&&stat.nlink===1&&!(stat.mode&0o077)&&stat.size>0)
  return stat
}
function read(path){
  check(privateFile(path).size<=32*1024*1024)
  return readFileSync(path)
}
function git(root,...args){
  return execFileSync('git',['--no-lazy-fetch','--no-optional-locks','-C',root,...args],{
    stdio:['ignore','pipe','ignore'],encoding:'utf8',timeout:10000,
    env:{PATH:process.env.PATH,GIT_NO_REPLACE_OBJECTS:'1',GIT_NO_LAZY_FETCH:'1',
      GIT_TERMINAL_PROMPT:'0',GIT_ALLOW_PROTOCOL:'',GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null'}
  }).trim()
}
const revision=(root,ref)=>git(root,'rev-parse','--verify',ref)

// Trace only a confirmed handoff through a pair of immutable core revisions.
// The merge may include unrelated boards or miss a previously sent one. A
// match cannot establish who caused it, a successful reading or publication.
async function trace({ledger,day,digest,range,env,signal}){
  const {MAP_EMPLOYER_REPO:core,MAP_REGISTRY_ROOT:registry}=env
  const [,before,after]=/^([a-f0-9]{40})\.\.([a-f0-9]{40})$/.exec(range)??[]
  check(before&&after&&before!==after&&isAbsolute(core)&&isAbsolute(registry))
  const entries=ledger.acknowledged(day,digest)
  const reader=revision(registry,'HEAD')
  const confirm=()=>{
    signal.throwIfAborted()
    git(core,'merge-base','--is-ancestor',after,'refs/remotes/origin/main')
    check(revision(registry,'HEAD')===reader)
    git(registry,'diff','--quiet','--no-ext-diff',reader,'--','catalog','contracts','intake')
  }
  git(core,'merge-base','--is-ancestor',before,after)
  confirm()
  const {registryBoardKey}=await import(pathToFileURL(join(registry,'catalog/read-list.mjs')))
  const {compareRegistryAdmission}=await import('./registry-admission.mjs')
  const admission=compareRegistryAdmission({entries,registryBoardKey,
    before:readCoreBoards(core,before),after:readCoreBoards(core,after)})
  confirm()
  return {day,state:'acknowledged',before,after,reader,admission}
}

// Require the old journal and an idle operator. The collection path can
// initialize a new file, but losing history must never clear a referral hold.
function idle(path){
  privateFile(path)
  const db=new DatabaseSync(path,{readOnly:true})
  try{
    db.exec('PRAGMA trusted_schema=OFF; PRAGMA query_only=ON')
    check(db.prepare('PRAGMA application_id').get().application_id===0x4d41504a)
    check(!db.prepare("SELECT 1 FROM turns WHERE state='active' LIMIT 1").get())
  }finally{db.close()}
}

async function prepare({manifest,directory,sources,ledger,env,approval,signal}){
  check(isAbsolute(env.MAP_EMPLOYER_REPO)&&isAbsolute(env.MAP_REGISTRY_ROOT))
  const bytes=read(manifest)
  const review=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes))
  // An incomplete inbox manifest must never fall back to the mixed-origin
  // path. That path trusts a separately verified list of employer boards.
  const inbox=review.mode==='inbox'
  if(inbox)check(!Object.hasOwn(review,'entries'))
  else check(review.mode===undefined&&Array.isArray(review.entries)&&
    !Object.hasOwn(review,'urls')&&!Object.hasOwn(review,'community'))
  const {core,registry,issuedAt,systems,entries,base,covered,manual,evidence,limit,maxPerProvider}=review
  check(digest(evidence)&&Array.isArray(covered)&&covered.length<=12500&&
    covered.every(k=>typeof k==='string'&&k.length>0&&k.length<=1024))
  const issued=Date.parse(issuedAt)
  const input={base,revision:sha(bytes),day:day(review.day),entries,manual,limit,maxPerProvider}
  const journalFile=join(directory,'turns','provider.sqlite')
  // Only an offline, reviewed manifest is accepted. A changed pin, PR
  // projection, local source directory or provider policy invalidates it.
  function current(){
    check(new Date(issued).toISOString()===issuedAt&&issued<=Date.now()&&Date.now()-issued<2*60*60*1000)
    check(sha(read(manifest))===input.revision)
    check(core===revision(env.MAP_EMPLOYER_REPO,'refs/remotes/origin/main')&&
      registry===revision(env.MAP_REGISTRY_ROOT,'HEAD'))
    // The operator imports the checkout's adapters. HEAD alone would miss
    // an uncommitted local edit. Ignore unrelated notes and service state.
    git(env.MAP_REGISTRY_ROOT,'diff','--quiet','--no-ext-diff',registry,'--','catalog','contracts','intake')
    idle(journalFile)
    privateFile(sources)
  }
  current()
  const policy=await openRegistryReviewPolicy(env,{systems,signal})
  let screening
  if(inbox){
    // Rebuild the same pool on approval. The input digest covers the
    // entire ordered inbox and pending proposals, including rejected links.
    const {inboxReferralPool}=await import('./registry-pool.mjs')
    const pool=await inboxReferralPool({env,review,policy,signal})
    screening=pool.screening
    input.entries=pool.entries
    input.manual=pool.manual
    current()
  }
  const existing=(version,rows)=>{
    const present=readPresent(sources,version,rows)
    current()
    return {present:[...new Set([...covered,...present])],version:input.revision}
  }
  const journal=openProviderJournal(journalFile)
  try{
    const result=await operatorReferral({registryRoot:env.MAP_REGISTRY_ROOT,policy,ledger,
      input,journal,existing,signal,approval})
    // Only totals and the digest needed for the operator decision leave
    // this process. The reviewed source rows and TSV files remain private.
    return {state:result.state,summary:result.summary,digest:result.digest,...(inbox?{screening}:{})}
  }finally{journal.close()}
}

/** All actions are explicit, single-run operations. Never initialize on open. */
export async function runReferral(args,{env=process.env,signal=AbortSignal.timeout(240000)}={}){
  let db
  try{
    signal.throwIfAborted()
    const [action,folder,first,second,third,...extra]=args
    check(isAbsolute(folder))
    const directory=resolve(folder),stat=lstatSync(directory)
    check(stat.isDirectory()&&!(stat.mode&0o077)&&extra.length===0)
    const file=join(directory,'referrals.sqlite')
    privateFile(file)
    db=openRegistryLedger(file)
    const ledger=referralPackages({directory:join(directory,'outbox'),ledger:db})
    if(action==='plan'||action==='reserve'){
      check(isAbsolute(first)&&isAbsolute(second))
      check(action==='plan'?third===undefined:digest(third))
      return await prepare({directory,manifest:resolve(first),sources:resolve(second),
        ledger,env,approval:third,signal})
    }
    const current=db.status(day(first))
    if(action==='status'){
      check(second===undefined&&third===undefined)
      return current??{day:first,state:'unused'}
    }
    check(current&&digest(second)&&current.digest===second)
    if(action==='trace'){
      check(typeof third==='string')
      return await trace({ledger,day:first,digest:second,range:third,env,signal})
    }
    if(action==='recover'){
      check(third===undefined)
      return {day:first,state:current.state,files:ledger.recover(first,second)}
    }
    check(action==='ack'&&digest(third))
    db.acknowledge(second,third)
    return db.status(first)
  }catch{
    throw Error('Referral unavailable. Check current evidence, private files and the existing reservation.')
  }finally{db?.close()}
}

if(import.meta.main){
  process.umask(0o077)
  runReferral(process.argv.slice(2)).then(result=>console.log(JSON.stringify(result)),e=>{
    console.error(e.message)
    process.exitCode=1
  })
}
