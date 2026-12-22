import {test} from 'node:test'
import assert from 'node:assert/strict'
import {execFileSync,spawnSync} from 'node:child_process'
import {createHash} from 'node:crypto'
import {registerHooks} from 'node:module'
import {fileURLToPath,pathToFileURL} from 'node:url'
import {chmodSync,existsSync,mkdirSync,mkdtempSync,readFileSync,rmSync,symlinkSync,writeFileSync} from 'node:fs'
import {DatabaseSync} from 'node:sqlite'
import {dirname,join} from 'node:path'
import {tmpdir} from 'node:os'
import {supportedBoards} from '../intake/board-work.mjs'
import {planTurn} from '../intake/operator-turn.mjs'
import {openBoardPolicy,readCoreBoards,readInboxCoordinates} from '../intake/registry-snapshot.mjs'
import {runReferral} from '../intake/run-referral.mjs'
import {openProviderJournal} from '../intake/provider-journal.mjs'
import {openRegistryLedger} from '../intake/registry-ledger.mjs'

const url=board=>'https://jobs.ashbyhq.com/'+board
const source=board=>({url:url(board)})
const row=(board,retired=false)=>({ats:'ashby',board,careers_url:url(board),retired})

// The local Git repository, registry modules and retirement are synthetic.
// Never use the developer's checkout, working copy, credentials or identity.
function fixture(t,syntheticPin){
  const dir=mkdtempSync(join(tmpdir(),'map policy #'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const repo=join(dir,'core'),root=join(dir,'registry'),catalog=join(root,'catalog')
  const env={MAP_REGISTRY_ROOT:root,MAP_EMPLOYER_REPO:repo}
  const put=(file,data)=>{
    mkdirSync(dirname(file),{recursive:true})
    writeFileSync(file,typeof data==='string'?data:JSON.stringify(data))
  }
  const git=(...args)=>execFileSync('git',['-C',repo,...args],{encoding:'utf8',stdio:['ignore','pipe','pipe'],
    env:{PATH:process.env.PATH,GIT_CONFIG_GLOBAL:'/dev/null',GIT_CONFIG_NOSYSTEM:'1',HOME:dir}}).trim()
  const file=join(repo,'employers/boards/ashby/a #1.json')
  put(file,[row('archived',true),row('current')])
  if(!syntheticPin)git('init','-q','--object-format=sha1')
  const commit=()=>{
    git('add','--','employers')
    git('-c','user.name=Local test','-c','user.email=test@example.invalid','commit','-qm','fixture')
    const id=git('rev-parse','HEAD')
    put(join(catalog,'registry-pin.json'),{commit:id})
    return id
  }
  const pinned=syntheticPin??commit()
  if(syntheticPin)put(join(catalog,'registry-pin.json'),{commit:pinned})
  const stops=join(catalog,'stop-list.json')
  put(stops,[])
  put(join(catalog,'reader.json'),{commit:'1'.repeat(40)})
  put(join(catalog,'validator.json'),{commit:'2'.repeat(40)})
  put(join(catalog,'round-inputs.mjs'),`
    import {readFileSync} from 'node:fs'
    import {createHash} from 'node:crypto'
    import {join} from 'node:path'
    export const READERS_PIN_FILE=new URL('./reader.json',import.meta.url)
    export const SEED_PIN_FILE=new URL('./validator.json',import.meta.url)
    export const pinCommit=file=>JSON.parse(readFileSync(file))
    export function registryPin(){return JSON.parse(readFileSync(new URL('./registry-pin.json',import.meta.url)))}
    export const checks={calls:[],result:value=>value}
    export function startChecks({registry,registryCommit,stopListPath,systems}){
      if(registryCommit!==registryPin().commit)throw Error('wrong inputs')
      checks.calls.push(systems)
      const rows=JSON.parse(readFileSync(join(registry,'boards/ashby/a #1.json')))
      const checked=rows.filter(r=>systems.includes(r.ats))
      const bytes=readFileSync(stopListPath)
      const inputs={registry_commit:registryCommit,readers_commit:pinCommit(READERS_PIN_FILE).commit,
        validator_commit:pinCommit(SEED_PIN_FILE).commit,registry_rows_checked:checked.length,
        registry_rows_not_valid:checked.filter(r=>r.bad).length,
        stop_list_sha256:createHash('sha256').update(bytes).digest('hex')}
      return checks.result({registryPin:registryPin(),rows,stopList:JSON.parse(bytes),inputs,refused:!rows.length})
    }`)
  put(join(catalog,'registry-seed/identity.mjs'),
    'export const identityOf=r=>r.ats+"-"+r.board.toLowerCase(),identityOfRow=identityOf')
  put(join(catalog,'registry-seed/vendor/career-ops/seeds/employers-validate.mjs'),
    'export const loadAggregatorDomains=()=>new Set()')
  put(join(root,'intake/address.mjs'),`
    import {identityOf} from '../catalog/registry-seed/identity.mjs'
    export function readAddress(url){
      const page=new URL(url)
      const coords={ats:page.hostname.endsWith('.myworkdayjobs.com')?'workday':'ashby',board:page.pathname.slice(1)}
      return {url,coords,ok:true,identity:identityOf(coords)}
    }`)
  put(join(catalog,'registry-seed/candidates.mjs'),`
    export function importCandidates(csv){
      const url=csv.split('"')[1],ats=url.includes('.myworkdayjobs.com/')?'workday':'ashby'
      return {candidates:[{ats,board:url.split('/').pop()}],rejected:[]}
    }`)
  return {env,repo,root,file,commit,put,pinned,stops,git}
}

// Exercise the real CLI boundary with synthetic, pinned Git snapshots and
// private, on-disk databases. No connection to a remote or a provider.
function commandFixture(t){
  const {repo,root,env,pinned,put,stops}=fixture(t)
  const dir=dirname(repo),catalog=join(root,'catalog')
  const git=(path,...args)=>execFileSync('git',['-C',path,...args],{encoding:'utf8',stdio:['ignore','pipe','pipe'],
    env:{PATH:process.env.PATH,GIT_CONFIG_GLOBAL:'/dev/null',GIT_CONFIG_NOSYSTEM:'1',HOME:dir}}).trim()
  put(join(catalog,'read-list.mjs'),
    'export const registryBoardKey=r=>["board",r.ats,r.region??"",r.board.toLowerCase()].join("\\n")')
  put(join(catalog,'registry-seed/vendor/career-ops/seeds/employers-inbox.mjs'),
    'export const inboxCareersUrl=r=>"https://jobs.ashbyhq.com/"+r.board')
  git(root,'init','-q','--object-format=sha1')
  git(root,'add','--','catalog','intake')
  git(root,'-c','user.name=Local test','-c','user.email=test@example.invalid','commit','-qm','registry')
  git(repo,'update-ref','refs/remotes/origin/main',pinned)
  const directory=join(dir,'private'),manifest=join(directory,'review.json'),sources=join(directory,'sources.sqlite')
  mkdirSync(join(directory,'turns'),{recursive:true,mode:0o700})
  mkdirSync(join(directory,'outbox'),{mode:0o700})
  const journal=join(directory,'turns/provider.sqlite'),ledger=join(directory,'referrals.sqlite')
  openProviderJournal(journal).close()
  chmodSync(journal,0o600)
  writeFileSync(ledger,'',{mode:0o600})
  openRegistryLedger(ledger,{initialize:true}).close()
  const base='a'.repeat(64),db=new DatabaseSync(sources)
  db.exec('CREATE TABLE edition(digest); CREATE TABLE source(key,url)')
  db.prepare('INSERT INTO edition VALUES(?)').run(base)
  db.close()
  chmodSync(sources,0o600)
  const issuedAt=new Date().toISOString(),day=issuedAt.slice(0,10)
  const entry={key:'board\nashby\n\nsynthetic',origin:'inbox',url:url('synthetic'),rank:0,name:''}
  const input={issuedAt,day,entries:[entry],core:pinned,registry:git(root,'rev-parse','HEAD'),
    systems:['ashby'],covered:[],manual:[],base,evidence:'e'.repeat(64)}
  const save=(patch={})=>writeFileSync(manifest,JSON.stringify({...input,...patch}),{mode:0o600})
  save()
  const run=(action,...args)=>runReferral([action,directory,...args],{env})
  const plan=()=>run('plan',manifest,sources)
  const reserve=digest=>run('reserve',manifest,sources,digest)
  const status=()=>run('status',day)
  return {env,manifest,directory,sources,journal,ledger,stops,save,plan,reserve,status,run,day,input}
}

test('operator rejects ambiguous mixes of frozen inbox and reviewed entries',async t=>{
  const {plan,save,status}=commandFixture(t)
  for(const patch of [{urls:[]},{community:[]},{mode:'inbox',urls:[],community:[]}]){
    save(patch)
    await assert.rejects(plan(),/Referral unavailable/)
    assert.equal((await status()).state,'unused')
  }
})

test('operator can recover only identical files from a reserved, unacknowledged handoff',async t=>{
  const {directory,env,manifest,sources,day,run,plan,reserve,status}=commandFixture(t)
  const review=await plan()
  assert.equal(review.state,'planned')
  assert.equal(review.summary.selected,1)
  assert.equal(JSON.stringify(review).includes('synthetic'),false)
  assert.equal((await status()).state,'unused')
  const {digest}=review
  const out=join(directory,'outbox',digest,'inbox.tsv')
  assert.equal(existsSync(out),false)
  const result=spawnSync(process.execPath,['intake/run-referral.mjs','plan',directory,manifest,sources],{
    cwd:fileURLToPath(new URL('../',import.meta.url)),env:{PATH:process.env.PATH,...env},encoding:'utf8'
  })
  assert.equal(result.status,0)
  assert.deepEqual(JSON.parse(result.stdout),review)
  assert.equal((await reserve(digest)).state,'reserved')
  const bytes=readFileSync(out)
  rmSync(out)
  await assert.rejects(reserve(digest))
  assert.equal((await run('recover',day,digest)).state,'reserved')
  assert.deepEqual(readFileSync(out),bytes)
  assert.equal((await run('ack',day,digest,'4'.repeat(64))).state,'acknowledged')
  await assert.rejects(run('recover',day,digest))
  await assert.rejects(run('ack',day,digest,'5'.repeat(64)))
  await assert.rejects(plan())
})

test('an offline handoff rechecks the full evidence and refuses to initialize missing history',async t=>{
  const {plan,reserve,save,day,input,journal,ledger,status,manifest,directory,run}=commandFixture(t)
  const {digest}=await plan()
  for(const edit of [{base:'6'.repeat(64)},{core:'f'.repeat(40)},{registry:'4'.repeat(40)},
    {issuedAt:new Date(Date.now()-7200001).toISOString()},{issuedAt:new Date(Date.now()+3600000).toISOString()},
    {manual:[input.entries[0].key]},{covered:[input.entries[0].key]},{evidence:'7'.repeat(64)}]){
    save(edit)
    await assert.rejects(reserve(digest),/Referral unavailable/)
  }
  save()
  chmodSync(manifest,0o644)
  await assert.rejects(plan())
  chmodSync(manifest,0o600)
  assert.equal((await status()).state,'unused')
  assert.equal(existsSync(join(directory,'outbox',digest)),false)
  await assert.rejects(run('recover',day,digest))
  await assert.rejects(run('ack',day,digest,'6'.repeat(64)))
  rmSync(journal)
  await assert.rejects(plan())
  assert.equal(existsSync(journal),false)
  rmSync(ledger)
  await assert.rejects(status())
  assert.equal(existsSync(ledger),false)
})

test('editing the reader in place or leaving a turn in progress blocks a stale referral',async t=>{
  const {env,plan,reserve,status,journal,input}=commandFixture(t)
  const {digest}=await plan()
  const reader=join(env.MAP_REGISTRY_ROOT,'catalog/read-list.mjs')
  const bytes=readFileSync(reader)
  writeFileSync(reader,Buffer.concat([bytes,Buffer.from('\n// pending registry edit')]))
  await assert.rejects(reserve(digest))
  writeFileSync(reader,bytes)
  assert.equal((await plan()).digest,digest)
  const history=openProviderJournal(journal)
  try{
    const [{key,url}]=input.entries
    const turn=history.begin({id:'busy',digest,sources:[{key,url}]})
    await assert.rejects(reserve(digest))
    turn.onBegin({key,provider:'ashby',index:0,started:1})
    turn.finish()
    await assert.rejects(reserve(digest))
    const {state,summary}=await plan()
    assert.equal(state,'empty')
    assert.equal(summary.known,1)
    assert.equal((await status()).state,'unused')
  }finally{history.close()}
})

test('the pinned commit wins over a later reactivation, even with no stops',async t=>{
  const {env,put,file,commit,pinned}=fixture(t)
  put(file,[row('archived')])
  commit()
  put(file,[])
  put(join(env.MAP_REGISTRY_ROOT,'catalog/registry-pin.json'),{commit:pinned})
  const policy=await openBoardPolicy(env)
  assert.equal(policy.snapshot.commit,pinned)
  assert.equal(policy.snapshot.checked,2)
  assert.equal(await policy.status(url('Archived')),'retired')
  assert.equal(await policy.status(url('current')),'registered')
  assert.equal(await policy.status(url('new')),'candidate')
  assert.equal(await policy.status(url('reset')),'review')
  await policy.requireCandidates([source('new')])
  for(const name of ['archived','current','reset','new']){
    await assert.rejects(policy.requireCandidates([source('new'),source(name)]),/registry review/)
  }
  const {boards,review}=await policy.audit([url('new'),url('NEW')])
  assert.equal(boards.length,0)
  assert.equal(review,2)
})

test('a change to either decision invalidates a warm worker before its next operation',async t=>{
  const {env,put,file,commit,stops,root}=fixture(t)
  const policy=await openBoardPolicy(env)
  put(stops,[{kind:'system',ats:'ashby'}])
  assert.throws(policy.assertCurrent,/policy changed/)
  await assert.rejects(policy.status(url('new')),/policy changed/)
  const current=await openBoardPolicy(env)
  assert.equal(await current.status(url('new')),'stopped')
  put(file,[row('new',true)])
  commit()
  await assert.rejects(current.requireCandidates([]),/policy changed/)
  for(const name of ['reader','validator']){
    const next=await openBoardPolicy(env)
    put(join(root,'catalog',name+'.json'),{commit:'3'.repeat(40)})
    assert.throws(next.assertCurrent,/policy changed/)
  }
})

test('missing pins, unusable inputs and omitted registry rows never produce a partial decision',async t=>{
  const {env,file,commit,put}=fixture(t)
  const message=/Cannot verify the pinned employer registry/
  for(const bad of [{},{...env,MAP_EMPLOYER_REPO:'relative'}])
    await assert.rejects(openBoardPolicy(bad),message)
  for(const rows of [[],[row('abc'),{...row('other'),bad:true}]]){
    put(file,rows)
    commit()
    await assert.rejects(openBoardPolicy(env),message)
  }
  for(const id of ['HEAD','f'.repeat(40)]){
    put(join(env.MAP_REGISTRY_ROOT,'catalog/registry-pin.json'),{commit:id})
    await assert.rejects(openBoardPolicy(env),message)
  }
  await assert.rejects(openBoardPolicy(env,{signal:AbortSignal.abort('private')}),{name:'AbortError'})
})

test('a non-regular entry is not materialized or followed',async t=>{
  const {repo,env,commit}=fixture(t)
  symlinkSync('boards',join(repo,'employers/redirect'))
  commit()
  await assert.rejects(openBoardPolicy(env),/Cannot verify/)
})

test('screen proposed boards without reading a Map edition, advertising jobs or submitting anything',t=>{
  const {env}=fixture(t)
  const entry=fileURLToPath(new URL('../intake/triage.mjs',import.meta.url))
  const run=(boards,settings={})=>spawnSync(process.execPath,[entry,'--boards'],{
    encoding:'utf8',env:{...env,PATH:process.env.PATH,...settings},input:JSON.stringify({boards})})
  const result=run(['new','archived','new','current','NEWER'].map(url))
  assert.equal(result.status,2,result.stderr)
  assert.equal(result.stderr,'')
  assert.doesNotMatch(result.stdout,/ashby|https|newer|current|archived/i)
  const {stage,sources,duplicates,received,requiresReview}=JSON.parse(result.stdout)
  assert.equal(stage,'proposals')
  assert.equal(requiresReview,true)
  assert.equal(received,5)
  assert.equal(duplicates,1)
  assert.deepEqual(sources,{candidate:2,registered:1,retired:1,stopped:0,review:0})
  assert.equal(run([url('new'),url('new')]).status,0)
  assert.equal(run([url('new')],{VERCEL:'1'}).status,1)
  assert.equal(run([url('new')],{MAP_BUNDLE_FILE:'example'}).status,1)
})

test('malformed, extra or oversized proposal fields cannot produce a report on a valid registry',t=>{
  const {env}=fixture(t)
  const entry=fileURLToPath(new URL('../intake/triage.mjs',import.meta.url))
  const marker='private-marker'
  const invalid=['{}',marker,JSON.stringify({boards:[]}),JSON.stringify({boards:[],extra:marker}),JSON.stringify({boards:[marker],extra:true}),
    JSON.stringify({boards:[null]}),JSON.stringify({boards:[marker.repeat(30)]}),
    JSON.stringify({boards:Array(201).fill(marker)}),JSON.stringify({boards:[marker]})+' '.repeat(65536),
    Buffer.concat([Buffer.from('{"boards":["'),Buffer.from([255]),Buffer.from('"]}')])]
  for(const input of invalid){
    const result=spawnSync(process.execPath,[entry,'--boards'],{input,encoding:'utf8',env:{...env,PATH:process.env.PATH}})
    assert.equal(result.status,1)
    assert.equal(result.stdout,'')
    assert.match(result.stderr,/^Unable to verify private intake and pinned registry\s*$/)
  }
})

const workday=board=>'https://example.wd1.myworkdayjobs.com/'+board
const external=(board,retired=false)=>({ats:'workday',board,careers_url:workday(board),retired})
const sample=[row('current'),row('archived',true),external('Current'),external('Old',true)]
let nextFixture=0

// Scope the Git double to one fresh import. Other readers and the fixture's
// own repository operations still use their original child process module.
async function snapshotWithGit(run,module='registry-snapshot'){
  const entry=new URL('../intake/'+module+'.mjs?review='+String(++nextFixture),import.meta.url).href
  const bridge='data:text/javascript,'+encodeURIComponent(
    'export const git={},execFileSync=(...args)=>git.run(...args)')+'#'+nextFixture
  const {git}=await import(bridge)
  git.run=run
  const hooks=registerHooks({resolve(name,context,next){
    if(module==='employer-tree'&&context.parentURL===entry)assert.ok(name.startsWith('node:'))
    if(name!=='node:child_process'||context.parentURL!==entry)return next(name,context)
    return {shortCircuit:true,url:bridge}
  }})
  try{return await import(entry)}finally{hooks.deregister()}
}

function frame(id,bytes,kind='blob'){
  return Buffer.concat([Buffer.from(id+' '+kind+' '+bytes.length+'\n'),bytes,Buffer.from('\n')])
}

function objectId(bytes,kind='blob'){
  const header=Buffer.from(kind+' '+bytes.length+'\0')
  return createHash('sha1').update(Buffer.concat([header,bytes])).digest('hex')
}

// Exercise the real materializer, registry checks, import and classification.
// Only the two Git read responses are provided by this in-memory repository.
async function reviewFixture(t,rows=sample){
  const f=fixture(t,'a'.repeat(40))
  const payload=Buffer.from(JSON.stringify(rows)),id=objectId(payload)
  const policies=await snapshotWithGit((command,args,options)=>{
    if(command!=='git'||!args.includes('--no-lazy-fetch'))throw Error()
    if(args.includes('ls-tree')&&args.includes(f.pinned))
      return Buffer.from('100644 blob '+id+'\temployers/boards/ashby/a #1.json\0')
    if(args.includes('cat-file')&&options.input===id+'\n')return frame(id,payload)
    throw Error('Unexpected Git operation')
  })
  const {checks}=await import(pathToFileURL(join(f.root,'catalog/round-inputs.mjs')))
  return {...f,...policies,checks}
}

async function decision(policy,url){
  const {boards}=await policy.audit([url])
  assert.equal(boards.length,1)
  return boards[0].status
}

test('registry review can propose Workday without enabling it for the Map reader',async t=>{
  const {env,checks,openBoardPolicy,openRegistryReviewPolicy}=await reviewFixture(t)
  const reader=await openBoardPolicy(env,{systems:['workday']})
  assert.equal(checks.calls[0],supportedBoards)
  assert(!supportedBoards.includes('workday'))
  assert.deepEqual(Object.keys(reader.snapshot),['commit','readers','validator','stopHash','rows','checked'])
  assert.equal(reader.snapshot.checked,2)
  assert.equal(await reader.status(workday('Fresh')),'review')
  await assert.rejects(reader.requireCandidates([{url:workday('Fresh')}]),/registry review/)
  await reader.requireCandidates([source('fresh')])

  const policy=await openRegistryReviewPolicy(env,{systems:['workday']})
  assert.deepEqual(Object.keys(policy).sort(),['assertCurrent','audit','snapshot'])
  assert(Object.isFrozen(policy))
  assert(!('status' in policy))
  assert(!('requireCandidates' in policy))
  assert.deepEqual(policy.snapshot,{...reader.snapshot,systems:['workday']})
  assert.equal(await decision(policy,workday('Fresh')),'candidate')
  assert.equal(await decision(policy,url('fresh')),'review')
  assert.equal(await decision(policy,workday('Current')),'registered')
  assert.equal(await decision(policy,workday('Old')),'retired')
  assert.equal(await decision(policy,url('archived')),'retired')
  assert.equal(await reader.status(workday('Fresh')),'review')
  assert.equal(await reader.status(url('fresh')),'candidate')
})

test('registry review cannot authorize even a proposal supported by both policies',async t=>{
  const {env,openBoardPolicy,openRegistryReviewPolicy}=await reviewFixture(t)
  const review=await openRegistryReviewPolicy(env,{systems:['ashby','workday']})
  const reader=await openBoardPolicy(env)
  const issuedAt=new Date().toISOString()
  const input={id:'review',issuedAt,base:'f'.repeat(64),limit:1,maxRequests:1,present:[],
    rows:[{id:'sample',decision:'eligible',key:'board\nashby\n\nfresh',url:url('fresh'),
      channel:'web',receivedAt:issuedAt}]}
  const journal={history:()=>({attempted:[],stoppedProviders:[],stoppedOrigins:[]})}
  const plan=policy=>planTurn({input,policy,journal,existing:()=>[]})
  assert.equal(await decision(review,url('fresh')),'candidate')
  await assert.rejects(plan(review),TypeError)
  assert.equal((await plan(reader)).plan.sources.length,1)
})

test('registry review preserves system and board vetoes, aliases, duplicates and retirements',async t=>{
  const {env,put,stops,openRegistryReviewPolicy}=await reviewFixture(t)
  put(stops,[{kind:'employer_board',coords:{ats:'workday',board:'Denied'}}])
  const open=()=>openRegistryReviewPolicy(env,{systems:['ashby','workday']})
  const policy=await open()
  assert.equal(await decision(policy,workday('DENIED')),'stopped')
  assert.equal(await decision(policy,workday('Old')),'retired')
  const fresh=workday('Fresh')
  const result=await policy.audit([fresh,fresh,workday('Alias'),workday('ALIAS'),url('current')])
  assert.equal(result.duplicates,1)
  assert.equal(result.review,2)
  assert.deepEqual(result.boards.map(b=>b.status),['registered','candidate'])
  put(stops,[{kind:'system',ats:'workday'}])
  assert.throws(policy.assertCurrent,/policy changed/)
  await assert.rejects(policy.audit([fresh]),/policy changed/)
  const stopped=await open()
  for(const name of ['Old','Fresh','Current'])assert.equal(await decision(stopped,workday(name)),'stopped')
  assert.equal(await decision(stopped,url('fresh')),'candidate')
})

const invalidOptions={name:'TypeError',message:'Invalid registry review options'}
const cannotVerify=/Cannot verify the pinned employer registry/

test('registry review captures a frozen, sorted list before the first await and ignores array overrides',async t=>{
  const {env,checks,openRegistryReviewPolicy}=await reviewFixture(t)
  const list=['workday','ashby']
  let accessed=0
  const get=()=>{accessed++;throw Error('private-marker')}
  Object.defineProperty(list,Symbol.iterator,{get})
  const options={systems:new Proxy(list,{get})}
  const pending=openRegistryReviewPolicy(env,options)
  list[0]='rippling'
  list.length=1
  options.systems=['icims']
  const policy=await pending
  assert.equal(accessed,0)
  assert.equal(checks.calls.length,1)
  assert.equal(checks.calls[0],policy.snapshot.systems)
  assert.notEqual(policy.snapshot.systems,list)
  assert.deepEqual(policy.snapshot.systems,['ashby','workday'])
  assert(Object.isFrozen(policy.snapshot))
  assert(Object.isFrozen(policy.snapshot.systems))
  assert.throws(()=>policy.snapshot.systems.push('other'),TypeError)
  assert.equal(await decision(policy,workday('Fresh')),'candidate')
  assert.equal(await decision(policy,url('fresh')),'candidate')
  const reversed=await openRegistryReviewPolicy(env,{systems:Object.freeze(['ashby','workday'])})
  assert.deepEqual(reversed.snapshot,policy.snapshot)
})

test('registry review refuses missing, inherited, accessor, duplicate and forbidden systems before validation',async t=>{
  const {env,checks,openRegistryReviewPolicy}=await reviewFixture(t)
  let calls=0
  const getter={get(){calls++;throw Error('private-marker')}}
  const inherited=Array(1)
  Object.setPrototypeOf(inherited,['workday'])
  const valid={systems:['workday']}
  const invalid=[null,undefined,{},'workday',new Set(['workday']),[],Array(1),inherited,
    Object.defineProperty(['workday'],0,getter),['workday','workday'],
    new Proxy(['workday'],{getOwnPropertyDescriptor(){throw Error('private-marker')}}),
    Array.from({length:65},(_,i)=>'ats-'+i)]
  for(const name of [undefined,null,3,{},false,new String('ashby'),'','Workday','workday ',' ashby',
    'workday\n','a\tb','áshby','-workday','workday-','no--double','no_under','x.y','aa/bb','a\0b',
    'icims','rippling','iCIMS','Rippling'])invalid.push(['ashby',name])
  for(const options of [null,undefined,{},Object.create(valid),Object.assign([],valid),
    Object.defineProperty({},'systems',getter),Object.defineProperty({...valid},'signal',getter),
    {...valid,signal:{}},...invalid.map(systems=>({systems}))])
    await assert.rejects(openRegistryReviewPolicy(env,options),invalidOptions)
  assert.equal(calls,0)
  assert.deepEqual(checks.calls,[])
})

test('registry review accepts 64 distinct canonical families, and refuses an unchecked family or row',async t=>{
  const systems=['workday','ashby',...Array.from({length:62},(_,i)=>'family-'+i+'-test')]
  const rows=[...sample,...systems.slice(2).map(ats=>({...row('current'),ats}))]
  const {env,checks,openRegistryReviewPolicy}=await reviewFixture(t,rows)
  const policy=await openRegistryReviewPolicy(env,{systems})
  assert.deepEqual(policy.snapshot.systems,systems.toSorted())
  assert.equal(policy.snapshot.checked,rows.length)
  assert.equal(await decision(policy,workday('Fresh')),'candidate')
  await assert.rejects(openRegistryReviewPolicy(env,{systems:['workday','missing']}),cannotVerify)
  const open=()=>openRegistryReviewPolicy(env,{systems:['workday','ashby']})
  for(const checked of [undefined,0,1,3,5,'4',4.5,rows.length+1]){
    checks.result=data=>({...data,inputs:{...data.inputs,registry_rows_checked:checked}})
    await assert.rejects(open(),cannotVerify)
  }
  checks.result=data=>({...data,inputs:{...data.inputs,registry_rows_checked:data.rows.length}})
  const complete=await open()
  assert.deepEqual(complete.snapshot.systems,['ashby','workday'])
})

test('registry review refuses a partial snapshot even when one requested system passes',async t=>{
  const {env,checks,openRegistryReviewPolicy}=await reviewFixture(t)
  const open=()=>openRegistryReviewPolicy(env,{systems:['workday','ashby']})
  for(const change of [
    data=>({...data,refused:true}),
    data=>({...data,registryPin:{commit:'9'.repeat(40)}}),
    data=>({...data,rows:data.rows.filter(r=>r.ats!=='workday')}),
    data=>({...data,rows:[...data.rows,{bad:true}]}),
    data=>({...data,stopList:[{kind:'unknown'}]}),
    ()=>{throw Error('private-marker')},
    ...[{registry_rows_not_valid:1},{registry_commit:'3'.repeat(40)},
      {readers_commit:'bad'},{validator_commit:'bad'},{stop_list_sha256:'a'.repeat(64)}]
      .map(update=>data=>({...data,inputs:{...data.inputs,...update}}))
  ]){
    checks.result=change
    await assert.rejects(open(),error=>cannotVerify.test(error.message)&&!error.message.includes('private-marker'))
  }
})

test('registry review checks each pin both before and after the proposal import',async t=>{
  const {env,root,put,pinned,openRegistryReviewPolicy}=await reviewFixture(t)
  const policy=await openRegistryReviewPolicy(env,{systems:['workday']})
  const urls=[workday('Fresh')]
  for(const [name,original] of [['registry-pin',{commit:pinned}],['reader',{commit:'1'.repeat(40)}],
    ['validator',{commit:'2'.repeat(40)}],['stop-list',[]]]){
    const path=join(root,'catalog',name+'.json')
    const pending=policy.audit(urls)
    put(path,name==='stop-list'?'[]\n':{commit:'3'.repeat(40)})
    await assert.rejects(pending,/policy changed/)
    assert.throws(policy.assertCurrent,/policy changed/)
    await assert.rejects(policy.audit(urls),/policy changed/)
    put(path,original)
    policy.assertCurrent()
  }
  assert.equal(await decision(policy,urls[0]),'candidate')
})

test('registry review supports cancellation without returning an obsolete policy or private diagnostics',async t=>{
  const {env,checks,openRegistryReviewPolicy}=await reviewFixture(t)
  const reason=Error('private-marker'),options={systems:['workday']}
  const cancelled=error=>error.name==='AbortError'&&!error.message.includes(reason.message)
  await assert.rejects(openRegistryReviewPolicy(env,{...options,signal:AbortSignal.abort(reason)}),cancelled)
  const controller=new AbortController()
  const pending=openRegistryReviewPolicy(env,{...options,signal:controller.signal})
  controller.abort(reason)
  await assert.rejects(pending,cancelled)
  assert.deepEqual(checks.calls,[])
  const policy=await openRegistryReviewPolicy(env,options)
  await assert.rejects(policy.audit([workday('Fresh')],controller.signal),cancelled)
  const signal=new Proxy(new AbortController().signal,{get(){throw reason}})
  await assert.rejects(openRegistryReviewPolicy(env,{...options,signal}),error=>!error.message.includes(reason.message))
})

const ndjson=rows=>rows.map(record=>JSON.stringify(record)).join('\n')+'\n'
const boardFile=(repo,ats='ashby',part='a')=>join(repo,'employers/boards',ats,part+'.ndjson')

function unavailable(read,message='Unable to read core boards'){
  assert.throws(read,error=>{
    assert.equal(error.message,message)
    assert.equal(error.stack,error.toString())
    assert.equal(error.cause,undefined)
    assert.deepEqual(Object.keys(error),[])
    return true
  })
}

const inboxFile=(repo,part='part')=>join(repo,'employers/inbox',part+'.ndjson')
const inboxUnavailable=read=>unavailable(read,'Unable to read inbox coordinates')

test('merged inbox coordinates follow the core commit independently of the checkout and index',t=>{
  const {repo,pinned,put,commit,file,git}=fixture(t)
  assert.deepEqual(readInboxCoordinates(repo,pinned),[])
  rmSync(file)
  put(boardFile(repo),ndjson([row('Official')]))
  const first={ats:'Workday',board:'Tenant/Site'}
  const second={ats:'lever',board:'MiXeD',region:'EU'}
  const third={ats:'ashby',board:'Proposed'}
  put(inboxFile(repo,'a #1'),ndjson([
    {...first,workday_host:'private.example',name:'Private name'},
    {...second,website:'https://private.example',meta:{region:'other'}},second
  ]).replaceAll('\n','\r\n'))
  put(inboxFile(repo,'b'),JSON.stringify({...third,retired:false}))
  put(join(repo,'employers/inbox-old/bad.ndjson'),'unrelated')
  const merged=commit()
  put(inboxFile(repo,'b'),ndjson([{...third,board:'Later'}]))
  const latest=commit()
  put(inboxFile(repo,'b'),'invalid staged data')
  git('add','--','employers')
  put(inboxFile(repo,'b'),'invalid unstaged data')
  const rows=readInboxCoordinates(repo,merged)
  assert.deepEqual(rows,[first,second,second,third])
  rows[0].board='changed'
  assert.equal(readInboxCoordinates(repo,latest).at(-1).board,'Later')
  assert.deepEqual(readInboxCoordinates(repo,merged),[first,second,second,third])
  assert.deepEqual(readCoreBoards(repo,merged),[row('Official')])
  assert.equal(git('rev-parse','HEAD'),latest)
  assert.equal(readFileSync(inboxFile(repo,'b'),'utf8'),'invalid unstaged data')
})

test('the standalone inbox reader cannot grant admission or undo a withdrawal at the same pin',async t=>{
  const tree=await import('../intake/employer-tree.mjs')
  assert.equal(tree.readInboxCoordinates,readInboxCoordinates)
  assert.equal(typeof tree.readPinnedEmployers,'function')
  const {env,repo,pinned,commit,put}=fixture(t)
  const source=readFileSync(new URL('../intake/employer-tree.mjs',import.meta.url),'utf8')
  const standalone=await import('data:text/javascript,'+encodeURIComponent(source))
  assert.deepEqual(standalone.readInboxCoordinates(repo,pinned),[])
  assert.equal(standalone.readPinnedEmployers(repo,pinned,{boardsOnly:true}).length,1)
  put(inboxFile(repo),ndjson([row('Proposed'),row('Archived')]))
  const merged=commit()
  const policy=await openBoardPolicy(env)
  assert.equal(policy.snapshot.commit,merged)
  assert.deepEqual(standalone.readInboxCoordinates(repo,policy.snapshot.commit),[
    {ats:'ashby',board:'Proposed'},{ats:'ashby',board:'Archived'}
  ])
  assert.equal(await policy.status(url('Proposed')),'candidate')
  assert.equal(await policy.status(url('Archived')),'retired')
})

test('the inbox reader distinguishes an absent inbox from invalid Git objects and links',t=>{
  const {repo,pinned,commit,put,git}=fixture(t)
  for(const id of ['HEAD',pinned.slice(0,12),pinned+'\n',git('rev-parse','HEAD^{tree}'),'0'.repeat(40)])
    inboxUnavailable(()=>readInboxCoordinates(repo,id))
  inboxUnavailable(()=>readInboxCoordinates('relative',pinned))
  const dir=join(repo,'employers/inbox')
  const reject=()=>{
    const id=commit()
    inboxUnavailable(()=>readInboxCoordinates(repo,id))
    rmSync(dir,{recursive:true,force:true})
  }
  put(dir,'not a tree')
  reject()
  symlinkSync('boards',dir)
  reject()
  put(inboxFile(repo),ndjson([{ats:'ashby',board:'Earlier'}]))
  symlinkSync('part.ndjson',inboxFile(repo,'link'))
  reject()
  put(inboxFile(repo,'nested/a'),'{}')
  reject()
  put(join(dir,'wrong.json'),'[]')
  reject()
  rmSync(join(repo,'employers'),{recursive:true})
  put(join(repo,'outside'),'missing root')
  git('add','--','outside')
  const missing=commit()
  inboxUnavailable(()=>readInboxCoordinates(repo,missing))
})

test('core boards read the requested commit independently of the policy, checkout and index',async t=>{
  const {env,repo,put,commit,file,pinned,git}=fixture(t)
  const policy=await openBoardPolicy(env)
  const merged={...row('Incoming'),name:'Málaga 🌱',domain:'later.example',region:'EU',
    metadata:{source:'one',tags:['a','b']}}
  const former={...merged,board:'Former',retired:true,name:'Prior owner',domain:'earlier.example',
    metadata:{source:'another'}}
  const other={ats:'family-with-dashes',board:'Tenant/Site',careers_url:'https://synthetic.example/Jobs',
    region:'wd3',extra:'embedded\nline'}
  const excluded={...row('OutOfScope',true),ats:'icims'}
  const last={...external('Old',true),region:null}
  const expected=[former,merged,merged,other,excluded,last]
  rmSync(file)
  put(boardFile(repo),ndjson(expected.slice(0,3)).replaceAll('\n','\r\n'))
  put(boardFile(repo,other.ats,'0-9'),JSON.stringify(other))
  put(boardFile(repo,excluded.ats),ndjson([excluded]))
  put(boardFile(repo,'workday','_'),ndjson([last]))
  put(join(repo,'employers/portals/notes.ndjson'),'unrelated content')
  const core=commit()
  const changed=[{...former,retired:false},row('Later')]
  put(boardFile(repo),ndjson(changed))
  const latest=commit()
  put(boardFile(repo),'uncommitted and invalid\n')
  put(join(env.MAP_REGISTRY_ROOT,'catalog/registry-pin.json'),{commit:pinned})

  assert.equal(await policy.status(merged.careers_url),'candidate')
  const rows=readCoreBoards(repo,core)
  assert.ok(Array.isArray(rows))
  assert.deepEqual(rows,expected)
  rows[1].metadata.tags.pop()
  assert.deepEqual(readCoreBoards(repo,latest),[...changed,other,excluded,last])
  assert.deepEqual(readCoreBoards(repo,core),expected)
  assert.equal(git('rev-parse','HEAD'),latest)
  assert.equal(readFileSync(boardFile(repo),'utf8'),'uncommitted and invalid\n')
  assert.equal(await policy.status(merged.careers_url),'candidate')
  const tree=git('rev-parse','HEAD^{tree}')
  unavailable(()=>readCoreBoards(repo,tree))
})

test('core boards, the inbox and both policy readers enumerate once and extract once for 649 parts',async t=>{
  const {repo,env,put,commit,file}=fixture(t)
  const expected=[]
  for(let i=0;i<649;i++){
    const ats=i<200?'ashby':i<420?'family-2-test':'workday'
    // The same blob can occur at two paths. Preserve both physical rows.
    const record={...row('Synthetic'+(i===1?0:i),i%7===0||i===1),ats}
    expected.push(record)
    put(boardFile(repo,ats,String(i).padStart(3,'0')),ndjson([record]))
  }
  const calls=[]
  const run=(command,args,options)=>{
    const operation=args.slice(args.indexOf('-C')+2)
    calls.push({command,args,operation,options})
    return execFileSync(command,args,options)
  }
  const api=await snapshotWithGit(run)
  const inbox=await snapshotWithGit(run,'employer-tree')
  function verify(pin,blobs,scope){
    assert.equal(calls.length,2)
    const [tree,batch]=calls.splice(0)
    for(const {command,args,options} of [tree,batch]){
      assert.equal(command,'git')
      assert.equal(args[args.indexOf('-C')+1],repo)
      assert.ok(args.includes('--no-lazy-fetch'))
      assert.equal(options.stdio[2],'ignore')
      assert.equal(options.env.GIT_NO_LAZY_FETCH,'1')
      assert.equal(options.env.GIT_NO_REPLACE_OBJECTS,'1')
      assert.equal(options.env.GIT_TERMINAL_PROMPT,'0')
      assert.equal(options.env.GIT_CONFIG_NOSYSTEM,'1')
      assert.equal(options.env.GIT_CONFIG_GLOBAL,'/dev/null')
      assert.equal(options.env.GIT_ALLOW_PROTOCOL,'')
    }
    if(scope)assert.deepEqual(tree.operation,['ls-tree','-rz','-t',pin,'--',scope])
    else assert.deepEqual(tree.operation.slice(0,4),['ls-tree','-rz',pin,'--'])
    assert.deepEqual(batch.operation,['cat-file','--batch'])
    const ids=batch.options.input.trimEnd().split('\n')
    assert.ok(ids.every(id=>/^[a-f0-9]{40}$/.test(id)))
    if(scope)assert.equal(ids[0],pin)
    assert.equal(ids.filter(id=>id!==pin).length,blobs)
  }
  const original=commit()
  const reader=await api.openBoardPolicy(env)
  assert.equal(await reader.status(url('archived')),'retired')
  verify(original,650)
  const review=await api.openRegistryReviewPolicy(env,{systems:['ashby']})
  assert.equal(await decision(review,url('current')),'registered')
  verify(original,650)
  rmSync(file)
  const core=commit()
  assert.deepEqual(api.readCoreBoards(repo,core),expected)
  verify(core,649)
  assert.deepEqual(inbox.readInboxCoordinates(repo,core),[])
  verify(core,0,'employers/inbox')
  for(const [i,record] of expected.entries())put(inboxFile(repo,String(i).padStart(3,'0')),ndjson([record]))
  const merged=commit()
  assert.deepEqual(inbox.readInboxCoordinates(repo,merged),expected.map(({ats,board})=>({ats,board})))
  verify(merged,649,'employers/inbox')
})

test('core boards reject missing or malformed inputs, foreign files and links without disclosing paths',t=>{
  const {repo,pinned,commit,file,put}=fixture(t)
  for(const path of [undefined,null,'','relative',new URL('file:///private'),join(repo,'absent')])
    unavailable(()=>readCoreBoards(path,pinned))
  for(const pin of [null,undefined,'','HEAD',pinned.slice(0,12),pinned+'\n',pinned+'^{tree}',
    'A'.repeat(40),'f'.repeat(40),[pinned],{toString(){return pinned}}])
    unavailable(()=>readCoreBoards(repo,pin))
  // The policy's synthetic .json file is not part of the core format.
  put(boardFile(repo),ndjson([row('Valid')]))
  const mixed=commit()
  unavailable(()=>readCoreBoards(repo,mixed))
  rmSync(file)
  symlinkSync('a.ndjson',boardFile(repo,'ashby','linked'))
  const linked=commit()
  unavailable(()=>readCoreBoards(repo,linked))
  rmSync(join(repo,'employers/boards'),{recursive:true})
  put(join(repo,'employers/metadata.json'),{})
  const empty=commit()
  unavailable(()=>readCoreBoards(repo,empty))
})

// Vary raw Git records independently of the files a normal checkout can
// represent. Always put a valid, retired account before the disputed part.
async function pinnedBatch(inbox=false){
  const repo=fileURLToPath(new URL('../.qa/private%20fixture/',import.meta.url))
  const retired=row('Earlier',true),active=row('Later')
  const revision=Buffer.from('tree '+'d'.repeat(40)+'\n\nexample\n'),pin=objectId(revision,'commit')
  const before=Buffer.from(ndjson([retired])),first=objectId(before)
  const payload=Buffer.from(ndjson([active])),last=objectId(payload)
  const dir=inbox?'employers/inbox':'employers/boards/ashby'
  function ancestors(id){
    if(!inbox)return ''
    const bytes=Buffer.concat([
      Buffer.from('100644 part-1.ndjson\0'),Buffer.from(first,'hex'),
      Buffer.from('100755 part-2.ndjson\0'),Buffer.from(id,'hex')
    ])
    return '040000 tree '+'b'.repeat(40)+'\temployers\0'+'040000 tree '+objectId(bytes,'tree')+'\temployers/inbox\0'
  }
  const parents=ancestors(last)
  const path=dir+'/part-2.ndjson'
  const initial='100644 blob '+first+'\t'+dir+'/part-1.ndjson\0'
  const start=parents+initial
  const end='100755 blob '+last+'\t'+path+'\0'
  const tree=Buffer.from(start+end)
  const prefix=Buffer.concat([frame(pin,revision,'commit'),frame(first,before)])
  const tail=frame(last,payload)
  const batch=Buffer.concat([prefix,tail])
  const reply={tree,batch}
  function part(bytes,id=objectId(bytes)){
    reply.tree=Buffer.from(ancestors(id)+initial+end.replace(last,id))
    reply.batch=Buffer.concat([prefix,frame(id,bytes)])
  }
  const api=await snapshotWithGit((command,args)=>{
    if(command!=='git')throw Error()
    if(args.includes('ls-tree'))return reply.tree
    if(args.includes('cat-file'))return reply.batch
    throw Error('private Git diagnostic '+repo)
  },inbox?'employer-tree':'registry-snapshot')
  const read=()=>inbox?api.readInboxCoordinates(repo,pin):api.readCoreBoards(repo,pin)
  const expected=[retired,active]
  assert.deepEqual(read(),inbox?expected.map(({ats,board})=>({ats,board})):expected)
  return {read,reply,part,tree,batch,path,start,end,prefix,tail,payload,first,last,active,parents}
}

test('the inbox rejects ambiguous trees and missing, truncated or substituted objects without a partial result',async()=>{
  const {read,reply,tree,parents,start,end,path,batch,prefix,tail,payload,part}=await pinnedBatch(true)
  // Both streams can agree on a valid prefix while omitting a merged file.
  reply.tree=Buffer.from(start)
  reply.batch=prefix
  inboxUnavailable(read)
  reply.batch=batch
  for(const entry of [
    '',start.slice(parents.length)+end,parents+start+end,start+end+end,
    start+end.replace('100755 blob','160000 commit'),start+end.replace('100755 blob','120000 blob'),
    start+end.replace('100755 blob','040000 tree'),tree.subarray(0,-1),
    ...['.ndjson','...ndjson','part.ndjson.bak','space .ndjson','a\tb.ndjson','a\\b.ndjson',
      'nested/a.ndjson','../a.ndjson'].map(file=>start+end.replace(path,'employers/inbox/'+file))
  ]){
    reply.tree=Buffer.from(entry)
    inboxUnavailable(read)
  }
  reply.tree=tree
  for(const data of [
    prefix,batch.subarray(0,-1),Buffer.concat([batch,tail]),Buffer.from(batch.toString().replace(' commit ',' tag ')),
    Buffer.from(batch.toString().replace('example','altered')),Buffer.concat([prefix,Buffer.from('missing\n')])
  ]){
    reply.batch=data
    inboxUnavailable(read)
  }
  const full=Buffer.concat([payload,Buffer.from(ndjson([row('Lost')]))])
  part(payload,objectId(full))
  inboxUnavailable(read)
  Object.defineProperty(reply,'batch',{get(){throw Error('private Git diagnostic')}})
  inboxUnavailable(read)
})

test('every inbox row needs unambiguous text coordinates and valid NDJSON, even after a valid prefix',async()=>{
  const {read,part}=await pinnedBatch(true)
  const valid={ats:'ATS',board:'Tenant/Site',region:'Europe'}
  const line=ndjson([valid])
  const invalid=[null,[],true,42,'private',{},...['ats','board'].map(key=>({...valid,[key]:undefined}))]
  for(const key of Object.keys(valid)){
    for(const value of [null,false,1,{},[],'','  ','\ud800','a\nb','x\0y'])invalid.push({...valid,[key]:value})
  }
  for(const bytes of [
    '','\n','\ufeff'+line,line+'\n',line+'\r\n',line+line.slice(0,-3),line.replace('{','{\r'),
    Buffer.concat([Buffer.from(line+'{"private":"'),Buffer.from([255]),Buffer.from('",'+line.slice(1))]),
    ...invalid.map(value=>ndjson([valid,value,valid])),
    '{"ats":"ashby","board":"Earlier","\\u0062oard":"Later"}'
  ]){
    part(Buffer.from(bytes))
    inboxUnavailable(read)
  }
  part(Buffer.from(ndjson([{...valid,info:[{name:'": { }',board:'nested'}],website:'https://private.example'}])))
  assert.deepEqual(read().at(-1),valid)
})

test('core batch rejects foreign, duplicate, non-regular or malformed tree paths',async()=>{
  const {read,reply,start,end,tree,path}=await pinnedBatch()
  const wrong=[
    'employers/boards/ashby/part-1.ndjson','employers/boards/part.ndjson',
    'employers/boards/ashby/nested/a.ndjson','employers/boards/ashby/.ndjson',
    'employers/boards/ashby/...ndjson','employers/boards/ashby/part.json',
    'employers/boards/ashby/unreadable','employers/boards/ashby/part.ndjson.bak',
    'employers/boards/ashby/../part.ndjson','employers/boards/ashby/./part.ndjson',
    'employers/boards/ashby//part.ndjson','employers/boards/ashby/other\\part.ndjson',
    'employers/boards/ashby/a\tb.ndjson','employers/boards/ashby/  .ndjson','employers/boards/ashby/ a.ndjson',
    'employers/boards/ashby/a\rb.ndjson','employers/boards/ashby/a\ufffdb.ndjson',
    'employers/boards//part.ndjson','employers/boards/AsHby/part.ndjson',
    'employers/boards/family--2/part.ndjson','employers/boards/other/part.ndjson',
    'employers/boards-extra/ashby/part.ndjson','outside/ashby/part.ndjson'
  ]
  for(const name of wrong){
    reply.tree=Buffer.from(start+end.replace(path,name))
    unavailable(read)
  }
  for(const mode of ['120000 blob','160000 commit','040000 tree','100644 tree','100600 blob']){
    reply.tree=Buffer.from(start+end.replace('100755 blob',mode))
    unavailable(read)
  }
  for(const data of [Buffer.alloc(0),tree.subarray(0,-1),Buffer.concat([tree,Buffer.from([0])]),
    Buffer.concat([tree.subarray(0,-9),Buffer.from([255]),tree.subarray(-9)])]){
    reply.tree=data
    unavailable(read)
  }
  reply.tree=tree
  assert.equal(read().length,2)
})

test('core batch verifies every header, byte count and separator and never returns a prefix',async()=>{
  const {read,reply,batch,prefix,tail,payload,first,last}=await pinnedBatch()
  const highBit=Buffer.from(batch)
  highBit[prefix.length]|=0x80
  for(const data of [
    Buffer.alloc(0),prefix,batch.subarray(0,-1),batch.subarray(0,-3),
    Buffer.concat([batch,tail]),Buffer.concat([batch,Buffer.from('\n')]),highBit,
    Buffer.from(batch.toString().replace(' commit ',' tag ')),
    Buffer.concat([prefix,frame(first,payload)]),Buffer.concat([prefix,frame(last,payload,'tree')]),
    Buffer.concat([prefix,Buffer.from(last+' missing\n')]),Buffer.concat([prefix,Buffer.from(last+' blob 10')])
  ]){
    reply.batch=data
    unavailable(read)
  }
  for(const length of ['-1','1.2','0'+payload.length,'999999999999999999999',payload.length+' trailing',
    String(payload.length-1),String(payload.length+1)]){
    reply.batch=Buffer.concat([prefix,Buffer.from(last+' blob '+length+'\n'),payload,Buffer.from('\n')])
    unavailable(read)
  }
  Object.defineProperty(reply,'batch',{get(){throw Error('private diagnostic '+payload)}})
  unavailable(read)
})

test('core batch rejects a well-framed prefix missing a withdrawal under the expected object ID',async()=>{
  const {read,part,payload,active}=await pinnedBatch()
  const full=Buffer.from(ndjson([active,row('Withdrawn',true)]))
  part(full)
  assert.equal(read().at(-1).retired,true)
  part(payload,objectId(full))
  unavailable(read)
})

test('core batch requires every physical NDJSON row, nonempty coordinates and an actual retirement flag',async()=>{
  const {read,part,active}=await pinnedBatch()
  const invalid=[null,false,42,[],{},'private content',{...active,ats:'other'},{...active,ats:'ASHBY'}]
  for(const key of ['ats','board','careers_url']){
    for(const value of [undefined,null,42,[],{},false,'','\t  \u00a0','\ud800'])invalid.push({...active,[key]:value})
  }
  for(const retired of [null,0,1,'true','false',{},[]])invalid.push({...active,retired})
  const valid=ndjson([active])
  const malformed=Buffer.concat([Buffer.from(valid+'{"private":"'),Buffer.from([0xff]),
    Buffer.from('",'+valid.slice(1))])
  for(const bytes of [
    '', '\n',' \t\r\n',valid+'\n',valid+'   \n',valid+'\r\n'+valid,'\n'+valid,
    '\ufeff'+valid,valid+valid.slice(0,-3),valid+'{}\n'+valid,valid.trim()+valid,
    valid+'{"private":"content"',malformed,valid.replace('{','{\r'),valid.replace('\n','\r\r\n'),
    ...invalid.map(value=>ndjson([active,value,active]))
  ]){
    part(Buffer.from(bytes))
    unavailable(read)
  }
})

test('a malformed batch or incomplete board stops both pinned policies before registry validation',async t=>{
  const {env,root}=fixture(t,'a'.repeat(40))
  const {checks}=await import(pathToFileURL(join(root,'catalog/round-inputs.mjs')))
  const payload=Buffer.from(JSON.stringify(sample)),first=objectId(payload),last=objectId(Buffer.from('x'))
  const tree=Buffer.from('100644 blob '+first+'\temployers/boards/ashby/a #1.json\0'+
    '100644 blob '+last+'\temployers/notes.txt\0')
  let boards=frame(first,payload),tail
  const api=await snapshotWithGit((command,args)=>{
    if(command!=='git')throw Error()
    if(args.includes('ls-tree'))return tree
    if(args.includes('cat-file'))return Buffer.concat([boards,tail])
    throw Error()
  })
  for(const record of ['',last+' missing\n',last+' blob 1 extra\nx\n',last+' blob 2\nx\n']){
    tail=Buffer.from(record)
    await assert.rejects(api.openBoardPolicy(env),cannotVerify)
    await assert.rejects(api.openRegistryReviewPolicy(env,{systems:['ashby']}),cannotVerify)
  }
  tail=frame(last,Buffer.from('x'))
  boards=frame(first,Buffer.from(JSON.stringify(sample.filter(row=>!row.retired))))
  await assert.rejects(api.openBoardPolicy(env),cannotVerify)
  await assert.rejects(api.openRegistryReviewPolicy(env,{systems:['ashby']}),cannotVerify)
  assert.equal(checks.calls.length,0)
  boards=frame(first,payload)
  assert.equal((await api.openBoardPolicy(env)).snapshot.rows,sample.length)
})

// An admission may land before the next reader pin. Model that difference
// with two commits in an ephemeral local core, while preserving the previous
// pinned fixture and an independent projection of pending proposals.
function poolFixture(t){
  const cmd=commandFixture(t)
  const {env,input}=cmd
  const root=env.MAP_REGISTRY_ROOT,repo=env.MAP_EMPLOYER_REPO
  const git=(path,...args)=>execFileSync('git',['-C',path,...args],{encoding:'utf8',stdio:['ignore','pipe','pipe'],
    env:{PATH:process.env.PATH,GIT_CONFIG_GLOBAL:'/dev/null',GIT_CONFIG_NOSYSTEM:'1',HOME:dirname(root)}}).trim()
  const commit=(path,name)=>{
    git(path,'add','--all')
    git(path,'-c','user.name=Synthetic','-c','user.email=test@example.invalid','commit','-qm',name)
    return git(path,'rev-parse','HEAD')
  }
  const put=(path,text)=>{
    const file=join(root,'catalog',path)
    mkdirSync(dirname(file),{recursive:true})
    writeFileSync(file,text)
  }
  put('registry-seed/vendor/career-ops/seeds/employers-import.mjs',`
    export function parseBoardUrl(url){return {ats:'ashby',board:url.split('/').pop(),careers_url:url}}
    export function importList(line){
      const row=parseBoardUrl(line.trim())
      if(row.board==='mismatch')row.board='different'
      return {lines:[row],rejected:[]}
    }`)
  put('registry-seed/vendor/career-ops/lib/ats-board-url.mjs',
    'export const buildBoardUrl=r=>"https://jobs.ashbyhq.com/"+r.board')
  put('adp/source-key.mjs','export const cardAtsByRegistryAts={}')
  put('registry-seed/systems.mjs',
    'export const CHECKED_SYSTEMS={ashby:{}},mayAsk=row=>row.board!=="declined"')
  put('registry-seed/candidates.mjs',`
    export function importCandidates(csv){
      const lines=csv.trim().split('\\n').slice(1)
      return {candidates:lines.map(row=>({ats:'ashby',board:row.split('"')[1].split('/').pop()})),rejected:[]}
    }`)
  const registry=commit(root,'registry')
  const boardDir=join(repo,'employers/boards/ashby')
  rmSync(join(boardDir,'a #1.json'))
  const merged=[row('current'),row('archived',true),row('merge'),row('quiet',true),
    {...row('earlier'),careers_url:url('alias')}]
  writeFileSync(join(boardDir,'m.ndjson'),merged.map(x=>JSON.stringify(x)+'\n').join(''))
  const core=commit(repo,'merge')
  git(repo,'update-ref','refs/remotes/origin/main',core)
  const urls=['current','archived','merge','quiet','alias','pending','mismatch','declined','staffing',
    'checkme','synthetic','actual'].map(url)
  const {entries,...rest}=input
  const review={...rest,mode:'inbox',urls,core,registry,community:[{ats:'ashby',board:'pending'}],
    manual:['board\nashby\n\ncheckme']}
  const write=patch=>writeFileSync(cmd.manifest,JSON.stringify({...review,...patch}))
  write()
  const mergeMore=rows=>{
    writeFileSync(join(boardDir,'m.ndjson'),[...merged,...rows].map(x=>JSON.stringify(x)+'\n').join(''))
    const after=commit(repo,'add employers')
    git(repo,'update-ref','refs/remotes/origin/main',after)
    return after
  }
  return {...cmd,write,review,mergeMore,advance:()=>git(repo,'update-ref','refs/remotes/origin/main',input.core)}
}

test('rebuild the frozen inbox before approval and keep merged boards out even before the next reader pin',async t=>{
  const {plan,reserve,review,directory,day,write,status}=poolFixture(t)
  const result=await plan()
  assert.deepEqual(result.screening,{received:12,registered:1,retired:1,stopped:0,review:3,merged:2,pending:1,screened:4})
  assert.deepEqual(result.summary,{day,known:0,paused:0,review:2,selected:2,deferred:0})
  assert(!/ashby|https|pending"|synthetic/.test(JSON.stringify(result.summary)))
  const {digest}=result
  write({community:[...review.community,{ats:'ashby',board:'actual'}]})
  await assert.rejects(reserve(digest))
  assert.equal((await plan()).summary.selected,1)
  assert.equal((await status()).state,'unused')
  write({})
  assert.equal((await reserve(digest)).state,'reserved')
  const tsv=readFileSync(join(directory,'outbox',digest,'inbox.tsv'),'utf8')
  assert.deepEqual(tsv.trimEnd().split('\n').map(l=>l.split('\t')[0]).sort(),[url('actual'),url('synthetic')])
})

test('inbox planning never falls back to supplied entries, stale branches or partial community input',async t=>{
  const {write,plan,reserve,review,advance,status}=poolFixture(t)
  const {digest}=await plan()
  for(const patch of [{community:undefined},{community:[{}]},{mode:'other'},{entries:[]},
    {urls:['private-value','private-value']},{manual:[...review.manual,...review.manual]}]){
    write(patch)
    await assert.rejects(plan(),e=>e.message.startsWith('Referral unavailable')&&!e.message.includes('private-value'))
  }
  write({})
  advance()
  await assert.rejects(reserve(digest))
  assert.equal((await status()).state,'unused')
})

test('trace separates exact admissions from adjacent merges without exporting another handoff',async t=>{
  const {plan,reserve,review,directory,day,run,mergeMore,advance,status}=poolFixture(t)
  const {digest}=await plan()
  await reserve(digest)
  const previous=review.core
  const after=mergeMore([{...row('actual'),name:'One match'},{...row('unrelated'),name:'Another company'}])
  const range=previous+'..'+after
  const trace=(revisions=range,id=digest)=>run('trace',day,id,revisions)
  await assert.rejects(trace(),/Referral unavailable/)
  const receipt=await run('ack',day,digest,'7'.repeat(64))
  const tsv=join(directory,'outbox',digest,'inbox.tsv')
  rmSync(tsv)
  const none={added:0,existing:0,retired:0,absent:0,review:0,total:0}
  const observation=await trace()
  assert.deepEqual(observation,{day,state:'acknowledged',before:previous,after,reader:review.registry,
    admission:{inbox:{...none,total:2,added:1,absent:1},public:none}})
  assert(!JSON.stringify(observation).includes('One match'))
  assert.equal(existsSync(tsv),false)
  for(const wrong of [previous+'..'+previous,after+'..'+previous,'HEAD..main',range+'x']){
    await assert.rejects(trace(wrong),/Referral unavailable/)
  }
  await assert.rejects(trace(range,'f'.repeat(64)),/Referral unavailable/)
  advance()
  await assert.rejects(trace(),/Referral unavailable/)
  assert.deepEqual(await status(),receipt)
  assert.equal(existsSync(tsv),false)
})
