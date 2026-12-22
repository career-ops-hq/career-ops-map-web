// A bounded, operator-initiated read. The manifest comes from private triage,
// never from a browser. Receiving a link cannot authorize a fetch, a new
// registry board or a deployment. See ARCHITECTURE.md for both write paths.
import {createHash} from 'node:crypto'
import {join} from 'node:path'
import {lstatSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs'
import {DatabaseSync} from 'node:sqlite'
import {setTimeout as wait} from 'node:timers/promises'
import {planProposalTurn} from './proposal-turn.mjs'
import {collectRound} from './provider-round.mjs'
import {openBoardPolicy} from './registry-snapshot.mjs'

const sha=bytes=>createHash('sha256').update(bytes).digest('hex')
const digest=s=>typeof s==='string'&&/^[a-f0-9]{64}$/.test(s)
const requireValue=ok=>{if(!ok)throw Error('Invalid or stale collection input')}
const maxAge=2*60*60*1000
const json=value=>JSON.stringify(value)+'\n'
// Optional limits belong to the serialized approval, even when the current
// set of boards is small enough that the cap does not affect the selection.
function providerCap(input){
  const field=Object.getOwnPropertyDescriptor(input,'maxPerProvider')
  if(!field)return
  requireValue(field.enumerable&&Number.isInteger(field.value)&&field.value>=1&&field.value<=30)
  return field.value
}
function store(path,value){
  const bytes=json(value)
  writeFileSync(path,bytes,{mode:0o600,flag:'wx',flush:true})
  return bytes
}

// Pin *all* decisions, including vetoes that would otherwise disappear if the
// approved boards alone were passed back to the reader. Sort local history so
// a query plan change cannot create a different permission to run.
export async function planTurn({input,policy,journal,existing,signal}){
  signal?.throwIfAborted()
  const {id,issuedAt,base,limit,maxRequests,rows,present}=input
  const maxPerProvider=providerCap(input)
  requireValue(typeof id==='string'&&/^[a-z][a-z0-9-]{0,47}$/.test(id)&&digest(base)&&
    Number.isInteger(limit)&&limit>=1&&limit<=30&&Number.isInteger(maxRequests)&&maxRequests>=1&&
    maxRequests<=144&&Array.isArray(rows)&&rows.length<=5000&&
    Array.isArray(present)&&present.length<=12500)
  const issued=Date.parse(issuedAt)
  const fresh=()=>requireValue(Number.isFinite(issued)&&new Date(issued).toISOString()===issuedAt&&
    issued<=Date.now()&&Date.now()<issued+maxAge)
  fresh()
  policy.assertCurrent()
  // The trusted directory also checks URL variants and the edition digest.
  const already=existing(base,rows)
  const {attempted,stoppedOrigins,stoppedProviders}=journal.history()
  const history={attempted:attempted.toSorted(),stoppedOrigins:stoppedOrigins.toSorted(),
    stoppedProviders:stoppedProviders.toSorted(),present:[...new Set([...already,...present])].sort()}
  const plan=planProposalTurn(rows,{limit,maxPerProvider,...history})
  if(plan.sources.length)await policy.requireCandidates(plan.sources,signal)
  signal?.throwIfAborted()
  fresh()
  policy.assertCurrent()
  requireValue(providerCap(input)===maxPerProvider)
  const signature=sha(json(['map-read-v1',input,policy.snapshot,history,plan]))
  return {plan,signature,expiry:issued+maxAge}
}

// Keep the approval in memory and repeat planning in the execution process.
// A changed policy, prior attempt, deadline or plan invalidates the run.
export async function performTurn({input,policy,journal,existing,registryRoot,signal,approval,
                                   output,collect=collectRound}){
  const {plan,signature,expiry}=await planTurn({input,policy,journal,existing,signal})
  const {waves,sources}=plan
  const {id,base,maxRequests}=input
  const summary={id,base,signature,selected:sources.length,turns:waves.length,maxRequests,
    deferred:plan.deferred.length,review:plan.review.length,excluded:plan.excluded.length}
  const maxPerProvider=providerCap(input)
  if(maxPerProvider!==undefined)summary.maxPerProvider=maxPerProvider
  if(approval===undefined)return {...summary,state:'planned'}
  requireValue(approval===signature&&typeof output==='string'&&output.length>0&&sources.length>0)
  const dir=join(output,id)
  // Never reuse a previous destination. On a crash, incomplete readings are
  // useful to the operator, but only a final review.json admits a review.
  mkdirSync(dir,{mode:0o700})
  const rows=new Map(sources.map(s=>[s.key,s])),seen=new Set(),review=[]
  const run=journal.begin({id,digest:signature,sources})
  try{
    const timeout=Math.min(15*60*1000,expiry-Date.now())
    requireValue(timeout>0)
    const stop=AbortSignal.timeout(timeout)
    const lease=signal?AbortSignal.any([signal,stop]):stop
    const planDigest=sha(store(join(dir,'plan.json'),{...summary,snapshot:policy.snapshot,sources,waves}))
    // A previous bounded run may have just finished a request. Preserve the
    // per-provider floor at the process boundary as well as within a wave.
    if(collect===collectRound)await wait(3000,undefined,{signal:lease})
    lease.throwIfAborted()
    const {summary:cost,results}=await collect({
      registryRoot,policy,waves,sources,maxRequests,signal:lease,
      allowed:run.allowed,onBegin:run.onBegin,onStop:run.onStop,
      onResult(event,reading){
        const {key,reason,started,finished}=event
        const src=rows.get(key)
        requireValue(src&&!seen.has(key)&&(reason==='complete')===!!reading)
        seen.add(key)
        const entry={key,reason,started,finished,channels:src.channels}
        if(reading){
          requireValue(reading.url===src.url&&reading.key===key&&reading.cards.length>0)
          const data={...reading,linked:false}
          entry.jobs=reading.cards.length
          entry.sha256=sha(json(data))
          store(join(dir,entry.sha256+'.json'),data)
        }
        review.push(entry)
      }
    })
    lease.throwIfAborted()
    policy.assertCurrent()
    requireValue(seen.size===sources.length&&results.length===sources.length&&
      results.every((r,i)=>r.key===review[i].key&&r.reason===review[i].reason)&&
      Number.isInteger(cost.sent)&&cost.sent>=0&&cost.sent<=maxRequests)
    const report={...summary,state:'awaiting-review',sent:cost.sent,
      read:review.filter(r=>r.jobs).length,jobs:review.reduce((n,r)=>n+(r.jobs??0),0)}
    run.finish()
    // A review can be attempted only after all callbacks finished, the
    // final policy check passed and the journal committed the whole turn.
    // Bind the exact saved plan. The entry list occupies the summary's
    // "review" field on disk, so retain the original count separately.
    store(join(dir,'review.json'),{...report,planDigest,reviewCount:summary.review,review})
    return report
  }catch{
    try{run.interrupt()}catch{ /* An unfinished journal stays blocked for reconciliation. */ }
    throw Error('Collection interrupted. Reconcile the private journal before a new turn')
  }
}


// The Map directory stores [ATS, account, region] as JSON. Registry proposals
// use a newline-delimited key with region first and ASCII-folded accounts.
// Comparing only the serialized values misses a match after a URL migration.
function directoryKey(key){
  if(typeof key!=='string'||!key.startsWith('['))return key
  let tuple
  try{tuple=JSON.parse(key)}catch{requireValue(false)}
  const part=value=>typeof value==='string'&&value.length>0&&!/[\r\n]/.test(value)
  requireValue(Array.isArray(tuple)&&tuple.length===3&&part(tuple[0])&&part(tuple[1])&&
    (tuple[2]==null||tuple[2]===''||part(tuple[2])))
  const [ats,account,region]=tuple
  return ['board',ats,region??'',account.replace(/[A-Z]/g,c=>c.toLowerCase())].join('\n')
}

// The sources database belongs to the validated full edition. Its key is
// authoritative. URL comparisons deliberately over-exclude ambiguous aliases.
export function readPresent(file,base,rows){
  const db=new DatabaseSync(file,{readOnly:true})
  try{
    db.exec('PRAGMA trusted_schema=OFF; PRAGMA query_only=ON; BEGIN')
    const editions=db.prepare('SELECT digest FROM edition').all()
    requireValue(editions.length===1&&editions[0].digest===base)
    const keys=new Set(),urls=new Set()
    // Older, already sealed directories only have the searchable table.
    const complete=db.prepare("SELECT 1 FROM sqlite_schema WHERE name='source_exclusion' AND type='table'").get()
    const sql='SELECT key,url FROM source'+(complete?' UNION ALL SELECT key,NULL FROM source_exclusion':'')
    for(const {key,url} of db.prepare(sql).iterate()){
      keys.add(directoryKey(key))
      if(url)urls.add(url.toLowerCase())
    }
    const blocked=new Set()
    for(const {key,url} of rows)if(key&&(keys.has(key)||url&&urls.has(url.toLowerCase())))blocked.add(key)
    return [...blocked]
  }finally{db.close()}
}

async function main(){
  const [action,file,baseFile,output,approval,...extra]=process.argv.slice(2)
  requireValue(!extra.length&&((action==='plan'&&approval===undefined)||(action==='run'&&digest(approval))))
  const folder=lstatSync(output),source=lstatSync(file)
  requireValue(folder.isDirectory()&&!(folder.mode&0o077)&&source.isFile()&&
    source.size<=8*1024*1024&&!(source.mode&0o077))
  const input=JSON.parse(readFileSync(file,'utf8'))
  const signal=AbortSignal.timeout(16*60*1000)
  const policy=await openBoardPolicy(process.env,{signal})
  const {openProviderJournal}=await import('./provider-journal.mjs')
  const journal=openProviderJournal(join(output,'provider.sqlite'))
  try{
    // One long-lived directory per operator, not a fresh one per turn.
    const result=await performTurn({input,policy,journal,registryRoot:process.env.MAP_REGISTRY_ROOT,
      existing:(base,rows)=>readPresent(baseFile,base,rows),signal,approval,output})
    console.log(JSON.stringify(result))
  }finally{journal.close()}
}

if(import.meta.main){
  process.umask(0o077)
  main().catch(()=>{
    console.error('Collection stopped. Check local files, registry policy, journal and plan approval.')
    process.exitCode=1
  })
}
