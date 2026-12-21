import {test} from 'node:test'
import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {mkdirSync,mkdtempSync,readdirSync,readFileSync,rmSync,statSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {dirname,join} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {fileURLToPath} from 'node:url'
import {sha} from '../catalog-source.mjs'
import {edition} from '../map-edition.mjs'
import {activeDelivery,stageReadings} from '../intake/consolidate.mjs'
import {pendingCorrections} from '../intake/corrections.mjs'
import {deliverPart} from '../intake/handoff.mjs'
import {makeSnapshot} from '../intake/snapshot.mjs'

const built='2026-03-01T10:00:00Z'
const ref=n=>'jc_'+n.toString(16).padStart(24,'0')
const json=path=>JSON.parse(readFileSync(path))
function write(path,value){
  mkdirSync(dirname(path),{recursive:true})
  writeFileSync(path,typeof value==='string'?value:JSON.stringify(value))
}

function board(tenant,...ids){
  const url='https://jobs.ashbyhq.com/'+tenant
  const name=tenant+' Labs'
  const cards=ids.map(n=>({
    id:ref(n),url:url+'/role-'+n,title:'Analyst '+n,employer:{name},locations:['Madrid · Spain'],
    source:{kind:'employer_board',ats:'ashby',board:tenant,posting_id:'role-'+n},
    listing:{state:'listed',first_seen_at:built}
  }))
  return {key:'board\nashby\n\n'+tenant,url,profile:{name,domain:tenant+'.example'},linked:true,cards}
}

// Keep both the registry and its MCP application local. The application
// must answer from the supplied index bytes, including on later read-back.
function registry(root){
  const file=(path,body)=>write(join(root,path),body)
  file('contracts/03-index/rules.mjs',String.raw`
    export const sourceKey=({ats,board})=>['board',ats,'',board].join('\n')
    export const canonicalJson=JSON.stringify
  `)
  file('catalog/contract-check.mjs',`export const checkCard=c=>c.id&&c.title?[]:['invalid']`)
  file('catalog/index-writer.mjs',`
    export const prepareIndex=({cards})=>({headerBytes:Buffer.from(JSON.stringify(cards)),sourceFiles:[],shardFiles:[]})
  `)
  file('server/app.mjs',`
    export function createApp({store}){
      return {async fetch(request){
        const {id,params}=await request.json()
        const cards=JSON.parse(await store.get('index.json'))
        const {ids,employers}=params.arguments
        const results=cards.filter(c=>ids?ids.includes(c.id):!employers||employers.includes(c.employer.name))
        return Response.json({id,result:{structuredContent:{total:results.length,results}}})
      }}
    }
  `)
  file('catalog/registry-seed/vendor/career-ops/seeds/employers-import.mjs',String.raw`
    export function importList(csv){
      const lines=csv.split('\n').slice(1).map(line=>{
        const [url,name]=JSON.parse('['+line+']')
        return {ats:'ashby',board:new URL(url).pathname.slice(1),name}
      })
      return {lines,rejected:[]}
    }
  `)
  file('catalog/stop-list.json',[])
  file('catalog/read-list.mjs',`
    import {sourceKey} from '../contracts/03-index/rules.mjs'
    export const checkStopList=list=>Array.isArray(list)?[]:['invalid']
    export const buildReadList=({rows,readSystems,stopList})=>rows
      .filter(r=>readSystems.includes(r.ats)&&!stopList.some(s=>s.board===r.board)).map(r=>({key:sourceKey(r)}))
  `)
  file('catalog/registry-seed/gate.mjs',`
    export const leftByOwner=(row,owner,leaving)=>leaving.some(e=>e.domain===owner.board_website)
  `)
}

function closed(root){
  const hash=sha(built),id=hash.slice(0,24),dir=join(root,id)
  mkdirSync(dir)
  const db=new DatabaseSync(join(dir,'catalog.sqlite'))
  try{
    db.prepare('attach ? as brands').run(join(dir,'brands.sqlite'))
    db.prepare('attach ? as cities').run(join(dir,'cities.sqlite'))
    db.exec(`
      create table metadata(json);
      create table card(title,company,location,url,posted);
      create table posting(ref blob not null unique);
      create virtual table words using fts5(title,company,location,tags,content='');
      create table cities.places(id integer primary key,country,name,region,lat,lon);
      create table brands.companies(slug);
    `)
    db.prepare('insert into metadata values(?)').run(JSON.stringify({
      built,seal:hash,total:0,unique:0,boards:0,remote:0,mapped:0,recent:0,dated:0
    }))
  }finally{db.close()}
  write(join(dir,'slugs.json'),[])
  const files={}
  for(const name of ['catalog','cities','brands'])files[name]={bytes:statSync(join(dir,name+'.sqlite')).size}
  write(join(dir,'manifest.json'),{schema:1,id,hash,built,listed:0,slugs:sha('[]'),files})
  return edition(id,root+'/')
}

function fixture(t){
  const directory=mkdtempSync(join(tmpdir(),'map-corrections-'))
  t.after(()=>rmSync(directory,{recursive:true,force:true}))
  const registryRoot=join(directory,'registry')
  registry(registryRoot)
  const primary=closed(directory)
  const options={directory,registryRoot,primary}
  const geocode=async()=>[]
  const stageFrom=async(replaces,...readings)=>{
    const pointer=await stageReadings({...options,readings,geocode,replaces})
    write(join(directory,'trial.json'),pointer)
    return pointer.id
  }
  const stage=(...readings)=>stageFrom(undefined,...readings)
  // Extend the actual serving edition. Rebuilding the same readings from
  // the closed base would lose the replacement in the logical history.
  const append=async reading=>{
    const {joined}=await activeDelivery(options)
    const part=await makeSnapshot({root:join(directory,'editions'),base:joined,reading,geocode})
    await deliverPart({...options,part})
    write(join(directory,'trial.json'),{base:primary.id,id:part.id})
    return part.id
  }
  const query=(after,overrides)=>pendingCorrections({...options,after,...overrides})
  return {...options,stage,replace:stageFrom,append,query}
}

function inventory(directory){
  return readdirSync(directory,{recursive:true}).sort().map(path=>{
    const stat=statSync(join(directory,path),{bigint:true})
    return [path,stat.size,stat.mtimeNs]
  })
}

const moduleURL=name=>new URL('../'+name+'.mjs',import.meta.url).href
const sourceURL=source=>'data:text/javascript,'+encodeURIComponent(source)

// Inject only the location of the closed catalog unless a test explicitly
// supplies logical parents. Snapshots, handoffs, receipts, policy checks
// and comparisons still use the real files.
function loader(directory,parents){
  const suffix=parents?'?fixture='+sha(JSON.stringify([directory,parents])):''
  const targets=['corrections','consumer'].map(name=>moduleURL('intake/'+name)+suffix)
  const actual=JSON.stringify(moduleURL('map-edition'))
  const proxy=sourceURL(`
    import * as real from ${actual}
    export * from ${actual}
    export const edition=(id,root=${JSON.stringify(directory+'/')})=>real.edition(id,root)
    ${parents?.length?`export const priorAdditions=({primary},root)=>[
      ...${JSON.stringify(parents)}.map(id=>real.joinEdition(primary,edition(id,root+'/'))),primary
    ]`:''}
  `)
  const preload=sourceURL(`
    import {registerHooks} from 'node:module'
    export const hooks=registerHooks({resolve(name,context,next){
      if(name==='../map-edition.mjs'&&${JSON.stringify(targets)}.includes(context.parentURL))
        return {url:${JSON.stringify(proxy)},shortCircuit:true}
      return next(name,context)
    }})
  `)
  return {preload,targets}
}

async function resolved({directory},...parents){
  const {preload,targets}=loader(directory,parents)
  const {hooks}=await import(preload)
  try{
    const {pendingCorrections}=await import(targets[0])
    const {pendingAdditions}=await import(targets[1])
    return {pendingCorrections,pendingAdditions}
  }finally{hooks.deregister()}
}

test('a withdrawal and identical return block both an empty export and later additions until reconciled',async t=>{
  const f=fixture(t)
  const {pendingAdditions}=await resolved(f)
  const additions=after=>pendingAdditions({...f,after})
  const alpha=board('alpha',1,2)
  const first=await f.stage(alpha)
  const gap=await f.replace(first,board('alpha',1))
  const restored=await f.replace(gap,alpha)
  const receipt=id=>json(join(f.directory,'outbox',id+'.ready.json'))
  assert.notEqual(first,restored)
  assert.equal(receipt(first).batch,receipt(restored).batch)
  const before=inventory(f.directory)
  await assert.rejects(f.query(first),/Discontinuous posting/)
  await assert.rejects(additions(first),/reconciliation/)
  assert.deepEqual(inventory(f.directory),before)

  const beta=board('beta',4,3)
  const current=await f.append(beta)
  const prior=inventory(f.directory)
  await assert.rejects(additions(first),/reconciliation/)
  await assert.rejects(additions(gap),/reconciliation/)
  assert.deepEqual(inventory(f.directory),prior)

  const stop=join(f.registryRoot,'catalog','stop-list.json')
  write(stop,[{board:'beta'}])
  await assert.rejects(additions(restored),/registry review/)
  write(stop,[])
  const {batch,...changes}=await additions(restored)
  assert.match(batch,/^[a-f0-9]{64}$/)
  assert.deepEqual(changes,{base:f.primary.id,after:restored,edition:current,sources:1,postings:2})
  assert.deepEqual(json(join(f.directory,'outbox','changes',batch,'index.json')),beta.cards.toReversed())

  // Neither the latest edition nor its immediate parent is a replacement.
  await f.append(board('gamma',5))
  const later=inventory(f.directory)
  await assert.rejects(additions(first),/reconciliation/)
  assert.deepEqual(inventory(f.directory),later)
})

test('a direct replacement blocks an older cursor but permits replay and a full initial delivery',async t=>{
  const f=fixture(t)
  const {pendingAdditions}=await resolved(f)
  const additions=after=>pendingAdditions({...f,after})
  const base=f.primary.id
  const sibling=await f.stage(board('beta',2))
  const alpha=board('alpha',1)
  const first=await f.stage(alpha)
  const current=await f.replace(first,alpha)
  const before=inventory(f.directory)
  await assert.rejects(additions(sibling),/Unrelated or expired checkpoint/)
  await assert.rejects(additions(first),/reconciliation/)
  assert.deepEqual(await additions(current),{base,after:current,edition:current,sources:0,postings:0})
  assert.deepEqual(inventory(f.directory),before)

  const {batch}=json(join(f.directory,'outbox',current+'.ready.json'))
  for(const after of [undefined,base]){
    assert.deepEqual(await additions(after),{base,after:base,edition:current,batch,sources:1,postings:1})
    assert.deepEqual(json(join(f.directory,'outbox','changes',batch,'index.json')),alpha.cards)
  }
})

test('reads verified checkpoints and sealed prefixes without writing or relying on row order',async t=>{
  const {directory,stage,query,primary}=fixture(t)
  const first=board('alpha',8,3)
  const after=await stage(first)
  const current=await stage(first,board('beta',5,4),board('gamma',2))
  const before=inventory(directory)
  const empty={base:primary.id,after:current,edition:current,added:[],updated:[],removed:[]}
  assert.deepEqual(await query(current),empty)
  assert.deepEqual(await query(after),{...empty,after,added:[2,4,5].map(ref)})
  assert.deepEqual(inventory(directory),before)
})

test('net corrections ignore clocks, row moves, reverted edits and transient jobs and keep additions separate',async t=>{
  const f=fixture(t)
  const after=await f.stage(board('alpha',8,6,2,4),board('beta',5,9))
  const interim=board('alpha',2,3,8,7)
  interim.cards[0].title='Temporary edit'
  const middle=await f.stage(interim,board('beta',5,9),board('gamma',12))
  const alpha=board('alpha',3,2,8)
  alpha.cards[2].locations=['Barcelona · Spain']
  for(const card of alpha.cards)card.listing.first_seen_at='2026-03-02T10:00:00Z'
  const beta=board('beta',1,5)
  beta.cards[1].title='Designer'
  const current=await f.stage(beta,board('gamma',12,10),alpha)
  const api=await resolved(f,middle,after)
  const before=inventory(f.directory)
  assert.deepEqual(await api.pendingCorrections({...f,after}),{
    base:f.primary.id,after,edition:current,added:[1,3,10,12].map(ref),updated:[5,8].map(ref),removed:[4,6,9].map(ref)
  })
  await assert.rejects(api.pendingAdditions({...f,after}),/reconciliation/)
  assert.deepEqual(inventory(f.directory),before)
})

test('requires a valid accepted supplement in the active lineage, including on a rollback',async t=>{
  const f=fixture(t)
  const first=board('alpha',1)
  const sibling=await f.stage(first,board('beta',2))
  const current=await f.stage(first,board('gamma',3))
  for(const after of [f.primary.id,undefined,'','../trial.json','A'.repeat(24),[current]])
    await assert.rejects(f.query(after),/accepted supplement/)
  for(const after of [sibling,'d'.repeat(24)])
    await assert.rejects(f.query(after),/checkpoint/)
  await assert.rejects(f.query(current,{primary:{...f.primary,id:'e'.repeat(24)}}),/closed edition/)
  const foreign={...f.primary,manifest:{...f.primary.manifest,hash:sha('another catalog')}}
  await assert.rejects(f.query(current,{primary:foreign}),/original closed edition/)
  const signal=AbortSignal.abort()
  await assert.rejects(f.query(current,{signal}),{name:'AbortError'})
  await f.stage(first)
  await assert.rejects(f.query(current),/checkpoint/)
  await f.stage()
  await assert.rejects(f.query(current),/active supplement/)
})

test('a concurrent switch of the active pointer invalidates the plan',async t=>{
  const f=fixture(t)
  const first=board('alpha',1)
  const after=await f.stage(first)
  await f.stage(first,board('beta',2))
  // activeDelivery captures the pointer synchronously before hashing files.
  const pending=f.query(after)
  write(join(f.directory,'trial.json'),{base:f.primary.id,id:after})
  await assert.rejects(pending,/Active delivery changed/)
})

test('rechecks policies for accepted, new and unchanged employers',async t=>{
  const f=fixture(t)
  const first=board('alpha',1)
  const after=await f.stage(first)
  const current=await f.stage(first,board('beta',2))
  const stop=join(f.registryRoot,'catalog','stop-list.json')
  write(stop,[{kind:'employer',domain:'alpha.example'}])
  await assert.rejects(f.query(after),/registry review/)
  await assert.rejects(f.query(current),/registry review/)
  write(stop,[{board:'beta'}])
  await assert.rejects(f.query(after),/registry review/)
  write(stop,{})
  await assert.rejects(f.query(current),/stop list/)
})

test('requires both ready receipts, the referenced batches and intact sealed bytes on the whole path',async t=>{
  const f=fixture(t)
  const first=board('alpha',1),second=board('beta',2)
  const after=await f.stage(first)
  const middle=await f.stage(first,second)
  const current=await f.stage(first,second,board('gamma',3))
  for(const id of [after,current]){
    const receipt=join(f.directory,'outbox',id+'.ready.json')
    const data=json(receipt)
    write(receipt,{...data,postings:0})
    await assert.rejects(f.query(after),{code:'ERR_ASSERTION'})
    write(receipt,data)
    const index=join(f.directory,'outbox',data.batch,'index.json')
    const original=readFileSync(index)
    write(index,[])
    await assert.rejects(f.query(after),/checksum/)
    if(id===current)await assert.rejects(f.query(current),/checksum/)
    writeFileSync(index,original)
  }
  for(const id of [after,middle,current]){
    const path=join(f.directory,'editions',id,'catalog.sqlite')
    const bytes=readFileSync(path)
    bytes[0]^=1
    writeFileSync(path,bytes)
    await assert.rejects(f.query(after),/Damaged supplement/)
    bytes[0]^=1
    writeFileSync(path,bytes)
  }
  rmSync(join(f.directory,'outbox',after+'.ready.json'))
  await assert.rejects(f.query(after),{code:'ENOENT'})
})

test('a withdrawn reference cannot come back as the same job, even at the same URL',async t=>{
  const f=fixture(t)
  const after=await f.stage(board('alpha',1,2))
  const middle=await f.stage(board('alpha',1))
  const final=board('alpha',1,2)
  final.cards[1].title='Designer'
  await f.stage(final)
  const api=await resolved(f,middle,after)
  await assert.rejects(api.pendingCorrections({...f,after}),/Discontinuous posting/)
})

test('checks new references and URL ownership even when absent from the accepted edition',async t=>{
  const f=fixture(t)
  const after=await f.stage(board('alpha',1))
  const added=await f.stage(board('alpha',1,2))
  const gap=await f.stage(board('alpha',1,3))
  const api=await resolved(f,gap,added,after)
  await f.stage(board('alpha',1,3,2))
  await assert.rejects(api.pendingCorrections({...f,after}),/Discontinuous posting/)
  const collision=board('alpha',1,3,2)
  collision.cards[2].id=ref(4)
  collision.cards[2].source.posting_id='role-4'
  await f.stage(collision)
  await assert.rejects(api.pendingCorrections({...f,after}),/Conflicting posting identity/)
  const reused=board('alpha',1,3,4)
  reused.cards[2].source.posting_id='role-2'
  await f.stage(reused)
  await assert.rejects(api.pendingCorrections({...f,after}),/Conflicting posting identity/)
})

test('rejects disappearing employers, ownership transfers and ambiguous reassignment of jobs',async t=>{
  const f=fixture(t)
  const after=await f.stage(board('alpha',1,2),board('beta',3))
  const api=await resolved(f,after)
  const check=async (rows,pattern)=>{
    await f.stage(...rows)
    await assert.rejects(api.pendingCorrections({...f,after}),pattern)
  }
  const alpha=board('alpha',1,2),beta=board('beta',3)
  await check([alpha],/Missing employer/)
  await check([{...alpha,linked:false},beta],/employer reading/)
  await check([{...alpha,profile:{...alpha.profile,domain:'other.example'}},beta],/employer reading/)
  await check([board('alpha',1),board('beta',3,2)],/Discontinuous posting/)
  const reused=board('alpha',1,4)
  reused.cards[1].id=ref(2)
  await check([reused,beta],/employer reading/)
  const renamed=board('alpha',1,2)
  renamed.cards[1].id=ref(4)
  await check([renamed,beta],/employer reading/)
})

test('CLI runs with filesystem writes and network disabled, and reports no private paths on failure',async t=>{
  const f=fixture(t)
  const first=board('alpha',1)
  const after=await f.stage(first)
  const current=await f.stage(first,board('beta',3,2))
  const {preload,targets}=loader(f.directory)
  const run=(args,extra)=>spawnSync(process.execPath,[
    '--permission','--allow-fs-read=*','--import',preload,fileURLToPath(targets[0]),...args
  ],{encoding:'utf8',env:{MAP_INTAKE_DIR:f.directory,MAP_REGISTRY_ROOT:f.registryRoot,MAP_EDITION:f.primary.id,...extra}})
  const before=inventory(f.directory)
  const ok=run([after])
  assert.equal(ok.status,0,ok.stderr)
  assert.equal(ok.stderr,'')
  assert.deepEqual(JSON.parse(ok.stdout),{
    base:f.primary.id,after,edition:current,added:[2,3].map(ref),updated:[],removed:[]
  })
  for(const result of [run([]),run([after,after]),run([after],{MAP_SITE_ORIGIN:'https://public.example'}),
    run([after],{MAP_INTAKE_DIR:join(f.directory,'missing')})]){
    assert.equal(result.status,1)
    assert.equal(result.stdout,'')
    assert.equal(result.stderr.trim(),'Unable to verify private corrections')
  }
  assert.deepEqual(inventory(f.directory),before)
})

test('an accepted prefix is rechecked even when the downstream consumer is current',async t=>{
  const f=fixture(t)
  const {pendingAdditions}=await resolved(f)
  const a=board('alpha',1)
  const first=await f.stage(a)
  const b=board('beta',2)
  const current=await f.append(b)
  const observed=inventory(f.directory)
  for(const after of [first,current]){
    const eligibility={
      requireCandidates(rows){
        assert.deepEqual(rows.map(r=>r.key).sort(),[a.key,b.key])
        throw Error('A source now requires registry review')
      }
    }
    await assert.rejects(pendingAdditions({...f,after,eligibility}),/registry review/)
  }
  assert.deepEqual(inventory(f.directory),observed)
  const stop=join(f.registryRoot,'catalog','stop-list.json')
  write(stop,[{board:'alpha'}])
  for(const after of [first,current])
    await assert.rejects(pendingAdditions({...f,after}),/registry review/)
})

test('an addition receipt cannot be issued if the edition changed during policy verification',async t=>{
  const f=fixture(t)
  const {pendingAdditions}=await resolved(f)
  const after=await f.stage(board('alpha',1))
  const eligibility={
    requireCandidates(){write(join(f.directory,'trial.json'),{base:f.primary.id,id:f.primary.id})},
    assertCurrent(){}
  }
  await assert.rejects(pendingAdditions({...f,after,eligibility}),/Active edition changed/)
})
