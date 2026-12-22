import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {chmodSync,linkSync,mkdirSync,mkdtempSync,readFileSync,readdirSync,renameSync,
  rmSync,symlinkSync,truncateSync,unlinkSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {registerHooks} from 'node:module'
import {pathToFileURL} from 'node:url'
import {performTurn} from '../intake/operator-turn.mjs'
import {openProviderJournal} from '../intake/provider-journal.mjs'
import {readTurnSelection} from '../intake/turn-readings.mjs'

const sha=bytes=>createHash('sha256').update(bytes).digest('hex')
const json=value=>JSON.stringify(value)+'\n'
const read=path=>JSON.parse(readFileSync(path,'utf8'))
function write(path,value){
  const bytes=json(value)
  writeFileSync(path,bytes,{mode:0o600})
  return sha(bytes)
}
const other='9'.repeat(64)
const invalid={message:'Invalid or stale turn selection'}
const cancelled={name:'AbortError',message:'Turn selection cancelled'}
const byKey=(a,b)=>a.key<b.key?-1:a.key>b.key?1:0
const pair=({key,sha256})=>({key,sha256})
const snapshot=()=>Object.freeze({commit:'a'.repeat(40),readers:'b'.repeat(40),validator:'c'.repeat(40),
  stopHash:'d'.repeat(64),rows:7,checked:7})

function board(ats,host,tenant,channel,region=''){
  return {key:['board',ats,region,tenant].join('\n'),url:'https://'+host+'/'+tenant,channel}
}
const boards=[
  board('lever','jobs.lever.co','orchid','web','us'),
  board('greenhouse','job-boards.greenhouse.io','iris','cli','us'),
  board('ashby','jobs.ashbyhq.com','rose','community'),
  board('workable','apply.workable.com','daisy','scanner')
]

function reading({key,url},index){
  const [,ats,region,board]=key.split('\n'),name='Synthetic '+board
  const cards=[2,1].map(n=>({
    id:'jc_'+String(index*10+n).padStart(24,'0'),url:url+'/jobs/'+n,title:'Synthetic role '+n,
    source:{kind:'employer_board',ats,board,region:region||null,posting_id:String(n)},
    listing:{state:'listed'},employer:{name},locations:['London']
  }))
  return {key,url,cards,profile:{name,domain:null,intro:'A synthetic profile.'},linked:true}
}

// Produce artifacts only through the real private operator and journal.
// The local collection double returns synthetic cards and one refused board.
async function fixture(t,sources=boards,pin=snapshot()){
  const root=mkdtempSync(join(tmpdir(),'map-turn-readings-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const directory=join(root,'turns'),id='closed-turn',base=sha('synthetic base')
  mkdirSync(directory,{mode:0o700})
  const dir=join(directory,id),planFile=join(dir,'plan.json'),reviewFile=join(dir,'review.json')
  const journalFile=join(root,'journal.sqlite'),journal=openProviderJournal(journalFile)
  const issuedAt=new Date().toISOString()
  const rows=[...sources,{...sources[0],channel:'control'},
    {key:null,channel:'scanner',decision:'review'},{key:null,channel:'cli',decision:'excluded'}]
    .map((row,i)=>({id:'private-receipt-'+i,receivedAt:issuedAt,decision:'eligible',...row}))
  const input={id,base,issuedAt,rows,limit:30,maxRequests:90,present:[]}
  const producer={snapshot:pin,assertCurrent(){},async requireCandidates(){}}
  const requests=[],originals=new Map()
  async function collect({sources,onBegin,onStop,allowed,onResult}){
    const results=[]
    for(const [index,source] of sources.entries()){
      const {key,url}=source,provider=key.split('\n')[1],origin=new URL(url).origin
      onBegin({key,provider})
      assert.equal(allowed(provider,origin),true)
      requests.push(key)
      const held=provider==='workable'
      const event={key,provider,index,started:1,finished:2,reason:held?'blocked':'complete'}
      const data=held?null:reading(source,index)
      if(held)onStop({provider,origin,at:2,status:403,notBefore:null})
      else originals.set(key,{...structuredClone(data),linked:false})
      onResult(event,data)
      results.push(event)
    }
    return {results,summary:{sent:requests.length}}
  }
  let report
  try{
    const options={input,journal,policy:producer,existing:()=>[],collect,output:directory}
    const {signature:approval}=await performTurn(options)
    report=await performTurn({...options,approval})
  }finally{journal.close()}
  const plan=read(planFile),review=read(reviewFile),calls=[]
  const policy={snapshot:structuredClone(pin),assertCurrent(){calls.push('current')},
    async requireCandidates(sources,signal){calls.push({sources,signal})}}
  const selected=review.review.filter(row=>row.reason==='complete').map(pair)
  const options={directory,id,base,signature:report.signature,reviewDigest:sha(readFileSync(reviewFile)),
    selected,policy,signal:new AbortController().signal}
  const load=changes=>readTurnSelection({...options,...changes})
  const blob=entry=>join(dir,entry.sha256+'.json')
  return {root,dir,directory,planFile,reviewFile,journalFile,plan,review,report,options,originals,calls,requests,load,blob}
}

test('replays only explicitly approved readings in exact key order with a current policy and no fresh transport',async t=>{
  const f=await fixture(t)
  const {plan,report,review,options}=f
  assert.deepEqual(Object.keys(report),['id','base','signature','selected','turns','maxRequests',
    'deferred','review','excluded','state','sent','read','jobs'])
  assert.equal(report.review,1)
  assert.equal(review.reviewCount,report.review)
  assert.equal(review.planDigest,sha(readFileSync(f.planFile)))
  assert.equal(report.state,'awaiting-review')
  assert.equal(report.read,3)
  assert.equal(report.jobs,6)
  const [first,omitted,last]=options.selected
  const selected=Object.freeze([first,last].map(Object.freeze))
  unlinkSync(f.blob(omitted))
  const before=readFileSync(f.journalFile),files=readdirSync(f.dir)
  const result=await f.load({selected})
  const expected=selected.map(row=>f.originals.get(row.key)).sort(byKey)
  assert.deepEqual(result,expected)
  const checked=expected.map(({key})=>plan.sources.find(s=>s.key===key))
  assert.deepEqual(f.calls,['current',{sources:checked,signal:options.signal},'current'])
  assert.equal(f.requests.length,4)
  assert.deepEqual(readFileSync(f.journalFile),before)
  assert.deepEqual(readdirSync(f.dir),files)
  result[0].cards.length=0
  assert.deepEqual(await f.load({selected:selected.toReversed()}),expected)
})

test('the full 30-board plan fits and keeps exact key and per-board card order',async t=>{
  const sources=Array.from({length:30},(_,i)=>board('lever','jobs.lever.co','board-'+i,'web','us'))
  const f=await fixture(t,sources)
  assert.equal(f.plan.turns,30)
  assert.deepEqual(await f.load(),[...f.originals.values()].sort(byKey))
})

test('rejects empty, repeated, foreign, incomplete and mismatched approvals as one unit',async t=>{
  const f=await fixture(t)
  const [a,b]=f.options.selected
  const held=f.review.review.find(row=>row.reason==='blocked')
  for(const selected of [null,{},[],Array(1),[null],[a,a],[a,{...b,sha256:a.sha256}],
    [a,{...a,sha256:other}],[a,{...b,sha256:other}],[a,{...b,key:'board\nother\n\nprivate'}],
    [a,{...b,key:held.key}],[{...a,sha256:b.sha256},{...b,sha256:a.sha256}],
    [a,{key:b.key,sha256:'../review'}],[a,{...b,sha256:b.sha256.toUpperCase()}],
    [a,{...b,filename:'private.json'}],Array(31).fill(a)])await assert.rejects(f.load({selected}),invalid)
  assert.equal(f.calls.some(row=>typeof row==='object'),false)
})

test('binds external evidence and both JSON files to the exact bytes written by the operator',async t=>{
  const f=await fixture(t)
  for(const change of [{base:other},{signature:other},{reviewDigest:other},{reviewDigest:null},
    {id:'../closed-turn'},{id:'closed-turn/'},{id:'deleted'},{directory:''},{directory:'https://boards.example'}])
    await assert.rejects(f.load(change),invalid)
  for(const path of [f.reviewFile,f.planFile,f.blob(f.options.selected[0])]){
    const bytes=readFileSync(path)
    writeFileSync(path,Buffer.concat([bytes,Buffer.from('\n')]))
    await assert.rejects(f.load(),invalid)
    writeFileSync(path,bytes.subarray(0,-1))
    await assert.rejects(f.load(),invalid)
    writeFileSync(path,bytes)
  }
  assert.equal(f.calls.some(row=>typeof row==='object'),false)
})

// Pin the modified files as if supplied by a fresh review. Internal
// inconsistencies must fail independently of the outer byte checks.
function reseal(f,change){
  const plan=structuredClone(f.plan),report=structuredClone(f.review)
  const selected=structuredClone(f.options.selected)
  change(plan,report,selected)
  report.planDigest=write(f.planFile,plan)
  return {reviewDigest:write(f.reviewFile,report),selected}
}

test('rejects unfinished turns and inconsistent totals even with a newly pinned private review',async t=>{
  const f=await fixture(t)
  for(const key of ['id','signature','base','selected','turns','maxRequests','deferred','excluded','reviewCount',
    'read','sent','jobs','state','planDigest','review']){
    const report={...f.review}
    delete report[key]
    await assert.rejects(f.load({reviewDigest:write(f.reviewFile,report)}),invalid)
  }
  for(const [key,value] of Object.entries({id:'another-turn',signature:other,base:other,
    selected:3,turns:9,maxRequests:30,deferred:2,excluded:2,reviewCount:0,read:4,sent:91,jobs:1,
    state:'planned',planDigest:other})){
    await assert.rejects(f.load({reviewDigest:write(f.reviewFile,{...f.review,[key]:value})}),invalid)
  }
  for(const [key,value] of [['selected',0],['selected',31],['turns',1],['maxRequests',145],
    ['maxRequests',0],['deferred',-1],['deferred',4999],['excluded',0.5],['review','1']]){
    const approval=reseal(f,(plan,report)=>{
      plan[key]=report[key==='review'?'reviewCount':key]=value
    })
    await assert.rejects(f.load(approval),invalid)
  }
  assert.ok(f.calls.every(call=>call==='current'))
})

test('waves must cover every source once with valid provider, receipt and channel membership',async t=>{
  const f=await fixture(t)
  for(const change of [
    p=>p.sources.pop(),
    p=>p.sources.reverse(),
    p=>p.sources[1].key=p.sources[0].key,
    p=>p.sources[1].url=p.sources[0].url,
    p=>p.sources[3].url='https://user:private-marker@boards.example/jobs',
    p=>p.sources[3].url='https://boards.example/jobs?',
    p=>p.sources[3].url='https://boards.example/token/private-marker',
    p=>p.sources[3].url='https://tenant.home.arpa/jobs',
    p=>p.sources[0].channels=[],
    p=>p.sources[0].channels.reverse(),
    p=>p.sources[0].channels=['private-marker'],
    p=>p.sources[0].channels=['web','web'],
    p=>p.sources[0].channels=['web'],
    p=>p.waves[0][0].ids=[],
    p=>p.waves[1][0].ids=p.waves[0][0].ids,
    p=>p.waves[1][0].key=p.waves[0][0].key,
    p=>p.waves[1][0].key='not-a-board',
    p=>p.waves[0].push(p.waves[1].pop()),
    p=>p.waves[1].splice(0),
    p=>p.waves[0][0].provider='different',
    (p,r)=>{
      // Even if all three representations agree, one wave cannot double
      // dispatch a provider across regions or case variants.
      const key='board\nLEVER\neu\ndifferent'
      p.waves[0][1].key=p.sources[1].key=r.review[1].key=key
    }
  ])await assert.rejects(f.load(reseal(f,(plan,report,selected)=>{
    selected.length=1
    change(plan,report)
  })),invalid)
  assert.ok(f.calls.every(call=>call==='current'))
})

test('unselected metadata cannot hide a missing result, a forged success or duplicate evidence',async t=>{
  const f=await fixture(t)
  for(const change of [
    (rows)=>rows.pop(),
    (rows)=>rows[1].key=rows[0].key,
    (rows)=>rows[1].key='board\nbeta\n\nunknown',
    (rows)=>rows[1].sha256=rows[0].sha256,
    (rows)=>rows[1].sha256='../../private-marker',
    (rows)=>rows[1].channels=['discovery'],
    (rows)=>rows[1].finished=0,
    (rows)=>rows[1].reason='incomplete',
    (rows)=>rows[1].provider='different',
    (rows)=>rows[3].reason='complete',
    (rows)=>rows[3].reason='',
    (rows)=>rows[3].jobs=0,
    (rows)=>rows[3].sha256=other,
    (rows,r)=>{r.jobs-=rows[1].jobs;rows[1].jobs=0},
    (rows,r)=>{r.jobs+=501-rows[1].jobs;rows[1].jobs=501}
  ]){
    const approval=reseal(f,(_,report,selected)=>{
      selected.length=1
      change(report.review,report)
    })
    await assert.rejects(f.load(approval),invalid)
  }
  assert.ok(f.calls.every(call=>call==='current'))
})

test('re-pinned blobs still require the exact board, linkage, nonempty counts and distinct job identities',async t=>{
  const f=await fixture(t)
  const [a,b]=f.options.selected
  const original=read(f.blob(b)),earlier=read(f.blob(a))
  for(const change of [
    r=>r.key=a.key,r=>r.url=earlier.url,r=>r.linked=true,r=>delete r.linked,
    r=>r.complete=false,r=>r.cut=true,r=>r.partial=true,r=>r.error='private-marker',
    r=>r.cards=[],r=>r.cards.pop(),r=>r.cards={length:2},r=>r.cards[1]=null,
    r=>r.cards[1].id='',r=>r.cards[1].id=r.cards[0].id,r=>r.cards[1].id=earlier.cards[0].id,
    r=>r.profile.name=' ',r=>r.cards[0].listing.state='not_listed',r=>r.cards[0].employer.name='Another',
    r=>r.cards[0].source.ats='other',r=>r.cards[0].source.board='other',r=>r.cards[0].source.region='eu'
  ]){
    const data=structuredClone(original)
    change(data)
    const sha256=sha(json(data))
    write(f.blob({sha256}),data)
    const approval=reseal(f,(_,report,selected)=>{
      report.review[1].sha256=selected[1].sha256=sha256
    })
    await assert.rejects(f.load(approval),invalid)
  }
  assert.ok(f.calls.every(call=>call==='current'))
})

test('a different card id cannot disguise a repeated posting, an invalid link or an unrelated source kind',async t=>{
  const f=await fixture(t)
  const original=read(f.blob(f.options.selected[0]))
  for(const change of [
    cards=>cards[1].source.posting_id=cards[0].source.posting_id,
    cards=>cards[1].url=cards[0].url,
    cards=>cards[1].url='https://private-marker@jobs.lever.co/other',
    cards=>cards[1].source.kind='unrelated'
  ]){
    const data=structuredClone(original)
    change(data.cards)
    const sha256=sha(json(data))
    write(f.blob({sha256}),data)
    const approval=reseal(f,(_,report,selected)=>{
      report.review[0].sha256=selected[0].sha256=sha256
    })
    await assert.rejects(f.load(approval),invalid)
  }
})

test('malformed, duplicated or truncated JSON cannot leak its contents or be repaired on decoding',async t=>{
  const f=await fixture(t)
  const bytes=readFileSync(f.reviewFile)
  const malformed=Buffer.concat([Buffer.from('{"private-marker":"'),Buffer.from([0xff]),Buffer.from('"}\n')])
  const duplicate=Buffer.from('{"state":"private-marker",'+bytes.toString('utf8').slice(1))
  for(const value of [Buffer.alloc(0),Buffer.from('{"private-marker":'),malformed,duplicate,bytes.subarray(0,-1)]){
    writeFileSync(f.reviewFile,value)
    await assert.rejects(f.load({reviewDigest:sha(value)}),invalid)
  }
})

test('rechecks the complete policy snapshot, eligibility and current pins without exposing policy diagnostics',async t=>{
  const f=await fixture(t)
  const policy=f.options.policy
  const fail=()=>{throw Error('private-marker')}
  for(const name of Object.keys(policy.snapshot)){
    const original=policy.snapshot[name]
    const changed=typeof original==='string'?'1'.repeat(original.length):original+1
    await assert.rejects(f.load({policy:{...policy,snapshot:{...snapshot(),[name]:changed}}}),invalid)
  }
  for(const replacement of [null,{}, {...policy,snapshot:undefined},{...policy,assertCurrent:fail},
    {...policy,requireCandidates:undefined},{...policy,requireCandidates:async()=>fail()},
    {...policy,requireCandidates:async()=>false}])await assert.rejects(f.load({policy:replacement}),invalid)
  let changed=false
  await assert.rejects(f.load({policy:{...policy,assertCurrent(){if(changed)fail()},
    async requireCandidates(){changed=true}}}),invalid)
  assert.equal(changed,true)
  const moving={...policy,async requireCandidates(){this.snapshot={...snapshot(),checked:1}}}
  await assert.rejects(f.load({policy:moving}),invalid)
})

test('cancellation before and during revalidation never returns data or the caller’s private reason',async t=>{
  const f=await fixture(t)
  await assert.rejects(f.load({signal:AbortSignal.abort(Error('private-marker'))}),cancelled)
  assert.deepEqual(f.calls,[])
  const control=new AbortController()
  let received
  await assert.rejects(f.load({signal:control.signal,policy:{...f.options.policy,
    async requireCandidates(sources,signal){
      received=signal
      control.abort('private-marker')
      signal.throwIfAborted()
    }}}),cancelled)
  assert.equal(received,control.signal)
})

test('approval is a value snapshot even if the caller changes it during a policy check',async t=>{
  const f=await fixture(t)
  const [a,b]=f.options.selected
  const selected=[{...a}]
  const policy={...f.options.policy,assertCurrent(){Object.assign(selected[0],b)}}
  assert.deepEqual(await f.load({selected,policy}),[f.originals.get(a.key)])
  let calls=0
  const accessor={get(){calls++;throw Error('private-marker')}}
  for(const value of [Object.defineProperty([],0,accessor),[Object.create(a)],
    [Object.defineProperty({...a},'key',accessor)],[Object.defineProperty({...a},'sha256',accessor)]])
    await assert.rejects(f.load({selected:value}),invalid)
  assert.equal(calls,0)
})

test('rejects symlinks, hard links and non-files even if the bytes and digests are correct',async t=>{
  const f=await fixture(t)
  const moved=join(f.root,'outside')
  for(const path of [f.reviewFile,f.planFile,f.blob(f.options.selected[0])]){
    renameSync(path,moved)
    await assert.rejects(f.load(),invalid)
    symlinkSync(moved,path)
    await assert.rejects(f.load(),invalid)
    unlinkSync(path)
    linkSync(moved,path)
    await assert.rejects(f.load(),invalid)
    unlinkSync(path)
    mkdirSync(path,{mode:0o700})
    await assert.rejects(f.load(),invalid)
    rmSync(path,{recursive:true})
    renameSync(moved,path)
  }
  for(const dir of [f.dir,f.directory]){
    renameSync(dir,moved)
    symlinkSync(moved,dir)
    await assert.rejects(f.load(),invalid)
    unlinkSync(dir)
    renameSync(moved,dir)
  }
  assert.equal((await f.load()).length,f.options.selected.length)
})

test('rejects exposed evidence and oversized files before admitting a selection',async t=>{
  const f=await fixture(t)
  for(const folder of [f.directory,f.dir]){
    chmodSync(folder,0o750)
    await assert.rejects(f.load(),invalid)
    chmodSync(folder,0o700)
  }
  for(const path of [f.reviewFile,f.planFile,f.blob(f.options.selected.at(-1))]){
    chmodSync(path,0o640)
    await assert.rejects(f.load(),invalid)
    chmodSync(path,0o600)
    const saved=readFileSync(path)
    truncateSync(path,32*1024*1024)
    await assert.rejects(f.load(),invalid)
    writeFileSync(path,saved)
  }
  assert.ok(f.calls.every(call=>call==='current'))
})

test('a replaced file or turn during asynchronous eligibility invalidates the whole selection',async t=>{
  const f=await fixture(t)
  const moved=join(f.root,'elsewhere')
  for(const path of [f.reviewFile,f.planFile,f.blob(f.options.selected[1]),f.dir]){
    let swapped=false
    const policy={...f.options.policy,async requireCandidates(){
      renameSync(path,moved)
      symlinkSync(moved,path)
      swapped=true
    }}
    await assert.rejects(f.load({policy}),invalid)
    assert.equal(swapped,true)
    unlinkSync(path)
    renameSync(moved,path)
  }
})

test('openBoardPolicy reclassifies the selected URLs, rejects a retirement and notices a changed stop list',async t=>{
  // Exercise the real snapshot, proposals and eligibility code. Only Git's
  // two read responses and the registry inputs are synthetic, in memory.
  const pin={...snapshot(),stopHash:sha(json([])),rows:1,checked:1}
  const boardAt=tenant=>board('ashby','jobs.ashbyhq.com',tenant,'web')
  const live=boardAt('fresh'),retired=boardAt('retired')
  const f=await fixture(t,[live,retired],pin)
  const root=join(f.root,'mock-registry')
  mkdirSync(join(root,'catalog'),{recursive:true,mode:0o700})
  const stops=join(root,'catalog','stop-list.json')
  write(stops,[])
  const policyURL=new URL('../intake/registry-snapshot.mjs?turn-readings',import.meta.url).href
  const prefix=pathToFileURL(root).href+'/'
  const modules=new Map([
    ['node:child_process',`export function execFileSync(command,args){
      const oid='e'.repeat(40)
      if(command==='git'&&args.includes('ls-tree'))
        return Buffer.from('100644 blob '+oid+'\\temployers/synthetic.json\\0')
      if(command==='git'&&args.includes('cat-file'))return Buffer.from(oid+' blob 2\\n[]\\n')
      throw Error('Unexpected command')
    }`],
    ['catalog/round-inputs.mjs',`
      const pin=`+JSON.stringify(pin)+`
      export const READERS_PIN_FILE='readers',SEED_PIN_FILE='validator'
      export const pinCommit=name=>({commit:pin[name]}),registryPin=()=>pinCommit('commit')
      export function startChecks(){
        return {refused:false,registryPin:registryPin(),stopList:[],
          rows:[{ats:'ashby',board:'retired',careers_url:'https://jobs.ashbyhq.com/retired',retired:true}],
          inputs:{registry_commit:pin.commit,readers_commit:pin.readers,validator_commit:pin.validator,
            registry_rows_checked:1,registry_rows_not_valid:0,stop_list_sha256:pin.stopHash}}
      }`],
    ['catalog/registry-seed/identity.mjs','export const identityOf=r=>r.board,identityOfRow=identityOf'],
    ['catalog/registry-seed/vendor/career-ops/seeds/employers-validate.mjs',
      'export const loadAggregatorDomains=()=>new Set()'],
    ['intake/address.mjs',`export function readAddress(url){
      const board=new URL(url).pathname.slice(1)
      return {ok:true,url,coords:{ats:'ashby',board},identity:board}
    }`],
    ['catalog/registry-seed/candidates.mjs',`export const importCandidates=csv=>({
      candidates:[{ats:'ashby',board:new URL(csv.split('"')[1]).pathname.slice(1)}],rejected:[]})`]
  ])
  const hooks=registerHooks({resolve(name,context,next){
    const key=name.startsWith(prefix)?name.slice(prefix.length):context.parentURL===policyURL?name:null
    if(!modules.has(key))return next(name,context)
    return {shortCircuit:true,url:'data:text/javascript,'+encodeURIComponent(modules.get(key))}
  }})
  try{
    const {openBoardPolicy}=await import(policyURL)
    const policy=await openBoardPolicy({MAP_REGISTRY_ROOT:root,MAP_EMPLOYER_REPO:join(root,'unused')})
    assert.deepEqual(policy.snapshot,pin)
    const selected=f.options.selected.filter(row=>row.key===live.key)
    assert.deepEqual(await f.load({policy,selected}),[f.originals.get(live.key)])
    await assert.rejects(f.load({policy}),invalid)
    write(stops,[{kind:'system',ats:'ashby'}])
    await assert.rejects(f.load({policy,selected}),invalid)
  }finally{hooks.deregister()}
})

test('a changing array length cannot turn an explicit approval into an empty selection',async t=>{
  const f=await fixture(t)
  const [approved]=f.options.selected
  let calls=0
  const selected=new Proxy([approved],{get(target,key,receiver){
    if(key==='length')return ++calls===1?1:0
    return Reflect.get(target,key,receiver)
  }})
  assert.deepEqual(await f.load({selected}),[f.originals.get(approved.key)])
  assert.equal(calls,0)
})

test('an invalid signal cannot reveal private diagnostics while classifying a failure',async t=>{
  const f=await fixture(t)
  const signal=new Proxy(new AbortController().signal,{get(){throw Error('private-marker')}})
  await assert.rejects(f.load({signal}),invalid)
  await assert.rejects(f.load({signal:{}}),invalid)
})
