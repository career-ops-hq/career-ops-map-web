// Exercise the private importer, queue, map probe and production guard.
// The Blob store, ATS readings and search responses are entirely local.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {sha} from '../catalog-source.mjs'
import {boardId} from '../search-parts.mjs'
import {assertProductionIntake,blobSource,importPages} from '../intake/import-leads.mjs'
import {companyProcess,mapProbe} from '../intake/process.mjs'
import {makeSnapshot} from '../intake/snapshot.mjs'
import {openInbox} from '../intake/store.mjs'

const built='2026-12-18T10:00:00Z',later='2026-12-19T10:00:00Z'
const website='https://studio.example.com/'
function reading(board,roles){
  const url='https://jobs.ashbyhq.com/'+board
  const profile={name:board,domain:board.toLowerCase()+'.example.com'}
  const cards=roles.map(([posting_id,title,first_seen_at=built])=>({
    id:'jc_'+sha(url+'/'+posting_id).slice(0,24),url:url+'/'+posting_id,title,employer:{name:profile.name},
    source:{kind:'employer_board',ats:'ashby',board,posting_id},locations:[],
    listing:{state:'listed',first_seen_at}
  }))
  return {url,key:'board\nashby\n\n'+board.toLowerCase(),profile,cards}
}
const original=reading('Studio',[['first','Designer'],['second','Engineer']])
// The survivor keeps its age. New cards follow in stable reference order.
const refresh=reading('Studio',[['second','Senior engineer'],['fourth','Editor',later],['third','Analyst',later]])
const other=reading('Observatory',[['only','Researcher']])

async function ingest(dir,url,preview=false){
  const prefix=preview?'company-intake-preview':'company-intake'
  const body=JSON.stringify({url,status:'saved',first_added:'2026-12-18T10:00:00.000Z'})
  const blob={pathname:prefix+'/'+sha(url)+'.json',size:Buffer.byteLength(body),etag:'immutable'}
  const source=blobSource({
    list(options){
      assert.equal(options.prefix,prefix+'/')
      return {blobs:[blob],hasMore:false}
    },
    get(path,{access}){
      assert.equal(path,blob.pathname)
      assert.equal(access,'private')
      return {statusCode:200,blob,stream:new Blob([body]).stream()}
    }
  },'synthetic-receipt-store')
  const result=await importPages({dir,source,prefix,production:!preview,apply:true,edition:'initial'})
  assert.equal(result.accepted,1)
}

// Empty closed base for two independent, complete supplement projections.
// The worker must derive the employer from the sealed reference in SQLite.
function closed(dir){
  const hash=sha('closed'),id=hash.slice(0,24)
  const base={id,built,version:'closed',manifest:{hash,built,listed:0},catalog:join(dir,'catalog.sqlite'),
    cities:join(dir,'cities.sqlite'),brands:join(dir,'brands.sqlite'),slugs:join(dir,'slugs.json')}
  const db=new DatabaseSync(base.catalog)
  try{
    db.prepare('attach ? as brands').run(base.brands)
    db.prepare('attach ? as cities').run(base.cities)
    db.exec('create table metadata(json);create table card(title,company,location,url);create table posting(ref blob);'+
      "create virtual table words using fts5(tags,content='');create table cities.places(id);"+
      'create table brands.edition(id);create table brands.logos(card,domain,identity);create table brands.companies(slug)')
    db.prepare('insert into metadata values(?)').run(JSON.stringify({
      built,seal:hash,total:0,unique:0,boards:0,remote:0,mapped:0,recent:0,dated:0
    }))
    db.prepare('insert into brands.edition values(?)').run(id)
  }finally{db.close()}
  writeFileSync(base.slugs,'[]')
  return base
}

function fixture(t){
  const dir=mkdtempSync(join(tmpdir(),'refresh-receipt-'))
  const base=closed(dir)
  const store=openInbox(dir)
  const db=new DatabaseSync(join(dir,'inbox.sqlite'),{readOnly:true})
  t.after(()=>{db.close();store.close();rmSync(dir,{recursive:true,force:true})})
  const directory={digest:base.manifest.hash,lookup:()=>null}
  const core={aggregatorDomains:new Set(),
    recognize:url=>[original.url,other.url].includes(url)?url:null,
    candidate:url=>({ats:'ashby',board:new URL(url).pathname.slice(1)})}
  const append=(prior,row)=>makeSnapshot({root:join(dir,'editions'),base:prior,reading:row,geocode:async()=>[]})
  const denied=sources=>assert.throws(()=>assertProductionIntake(dir,sources),{message:'Production intake verification failed'})
  const accepted=sources=>assert.equal(assertProductionIntake(dir,sources),undefined)
  const receipt=ticket=>JSON.parse(db.prepare('select data from lead where ticket=?').get(ticket).data)
  const evidence=()=>db.prepare('select object,etag,link,receipt from intake_blob order by object').all()

  async function run(part,{trial,activeEdition=part.id,onStart,search}={}){
    const added=part.manifest.intake?.sources||[]
    const catalog=new DatabaseSync(part.catalog,{readOnly:true})
    const map=mapProbe(part,part.version,input=>{
      const {employer,org,exact}=Object.fromEntries(new URLSearchParams(input))
      const source=added.find(s=>s.name===employer&&boardId(s)===org)
      if(!source||exact!=='1')return {}
      const cards=catalog.prepare('select rowid id,title,location from card where company=? order by rowid').all(employer)
      const result={meta:{version:part.version},matches:cards.length,cards,countries:[]}
      return search?.(source,result)??result
    })
    // Each successor gets a fresh connection. The observer below only sees
    // committed queue transitions, including those before search completes.
    const inbox=openInbox(dir)
    const worker=companyProcess({store:inbox,directory,core,map,added,activeEdition,trial,
      network:true,discover:async url=>url===website?{board:original.url}:{},
      artwork:async()=>null,brand:{allowPaid:false}})
    try{
      worker.start()
      onStart?.()
      await worker.idle()
    }finally{await worker.close();inbox.close();map.close();catalog.close()}
  }

  async function admit(row,{prior=base,url=row.url,preview=false,manual=false,promote=true}={}){
    if(manual)store.submit(url,'initial')
    else await ingest(dir,url,preview)
    const {ticket}=db.prepare('select ticket from lead where url=?').get(url)
    let part,activated
    const trial={
      async read(target,candidate,{accept,onProfile}){
        if(target!==row.url||candidate.board!==row.cards[0].source.board||!accept(row.profile))return null
        onProfile(row.profile.name)
        return row
      },
      async stage(verified){part=await append(prior,verified);return part.id},
      async activate(id){activated=id}
    }
    await run(prior,{trial})
    assert.equal(store.status(ticket).state,'indexing')
    assert.equal(activated,part.id)
    const sources=part.manifest.intake.sources
    denied(sources)
    await run(part,{activeEdition:promote?part.id:prior.id})
    const view=store.status(ticket)
    assert.equal(view.state,'ready')
    assert.equal(view.imported,promote)
    if(!manual&&!preview&&promote)accepted(sources)
    else denied(sources)
    return {part,ticket,source:sources.at(-1)}
  }
  return {dir,base,store,db,admit,append,run,denied,accepted,receipt,evidence}
}

async function verifyRefresh(t,url,profile,linked){
  const f=fixture(t)
  const a=await f.admit({...original,profile},{url})
  const b=await f.admit(other,{prior:a.part})
  const before=f.receipt(a.ticket),unchanged=f.receipt(b.ticket),proof=f.evidence()
  assert.equal(proof.length,2)
  assert.ok(proof.every(row=>row.receipt))
  assert.equal(a.source.linked,linked)
  const part=await f.append(await f.append(f.base,{...refresh,profile,linked}),other)
  const sources=part.manifest.intake.sources
  const [next,same]=sources
  assert.notEqual(part.id,b.part.id)
  assert.notEqual(next.ref,a.source.ref)
  assert.notEqual(next.n,a.source.n)
  assert.deepEqual(next,{...a.source,ref:refresh.cards[0].id,n:refresh.cards.length})
  assert.deepEqual(same,b.source)
  f.accepted([same])
  f.denied([{...a.source,ref:next.ref}])
  f.denied([{...a.source,n:next.n}])
  f.denied(sources)
  const lookups=[]
  let pending,searchError
  await f.run(part,{
    onStart(){
      assert.equal(f.store.status(a.ticket).state,'queued')
      f.denied(sources)
    },
    search(source){
      lookups.push(source.key)
      if(source.key===next.key){
        pending=f.store.status(a.ticket).state
        // The worker catches search exceptions for retry. Keep an assertion
        // failure visible to the test even if the worker handles it.
        try{f.denied([next])}catch(error){searchError=error}
      }
    }
  })
  assert.ifError(searchError)
  assert.equal(pending,'mapping')
  assert.deepEqual(lookups.sort(),sources.map(s=>s.key).sort())
  f.accepted(sources)
  f.denied(b.part.manifest.intake.sources)
  assert.deepEqual(f.evidence(),proof)
  for(const [ticket,prior,source] of [[a.ticket,before,next],[b.ticket,unchanged,same]]){
    const view=f.store.status(ticket),row=f.receipt(ticket)
    assert.equal(view.state,'ready')
    assert.equal(view.imported,true)
    assert.equal(view.version,part.version)
    assert.equal(view.org,boardId(source))
    assert.equal(view.foundJobs,source.n)
    assert.equal(view.matches,source.n)
    assert.equal(row.ref,source.ref)
    assert.equal(row.imported,prior.imported)
    assert.equal(row.publishedAt,prior.publishedAt)
  }
  assert.equal(f.store.status(a.ticket).examples[0].title,refresh.cards[0].title)
  assert.deepEqual(f.store.status(b.ticket).examples,unchanged.examples)
}

for(const [kind,url,profile,linked] of [
  ['two-way website',website,original.profile,true],
  ['one-way website',website,{...original.profile,domain:null},false],
  ['direct board',original.url,original.profile,false]
]){
  test('only an exact search revalidates a '+kind+' receipt after the first posting and total change',
    t=>verifyRefresh(t,url,profile,linked))
}

for(const mismatch of ['version','count']){
  test('a stale search '+mismatch+' cannot certify the replacement',async t=>{
    const f=fixture(t)
    const a=await f.admit(original)
    const part=await f.append(f.base,refresh)
    await f.run(part,{search:(_,result)=>mismatch==='version'?
      {...result,meta:{version:a.part.version}}:{...result,matches:a.source.n,cards:result.cards.slice(0,a.source.n)}})
    assert.equal(f.store.status(a.ticket).state,'publishing')
    f.denied(part.manifest.intake.sources)
  })
}

for(const mode of ['preview','unpromoted']){
  test('a refreshed '+mode+' receipt can find jobs without authorizing production',async t=>{
    const f=fixture(t)
    const a=await f.admit(original,{preview:mode==='preview',promote:mode!=='unpromoted'})
    const part=await f.append(f.base,refresh)
    await f.run(part)
    const view=f.store.status(a.ticket)
    assert.equal(view.state,'ready')
    assert.equal(view.matches,refresh.cards.length)
    assert.equal(view.imported,mode==='preview')
    f.denied(part.manifest.intake.sources)
  })
}

test('a later Blob website alias cannot take credit for a manually admitted board on refresh',async t=>{
  const f=fixture(t)
  const a=await f.admit(original,{manual:true})
  await ingest(f.dir,website)
  assert.equal(f.evidence().length,1)
  assert.ok(f.evidence()[0].receipt)
  const {ticket}=f.db.prepare('select ticket from lead where url=?').get(website)
  assert.notEqual(ticket,a.ticket)
  for(const part of [a.part,await f.append(f.base,refresh)]){
    await f.run(part)
    const alias=f.store.status(ticket)
    assert.equal(alias.state,'ready')
    assert.equal(alias.matches,part.manifest.intake.sources[0].n)
    assert.equal(alias.imported,false)
    assert.equal(f.store.status(a.ticket).imported,true)
    f.denied(part.manifest.intake.sources)
  }
})

// The board key follows the tenant URL. A search for a new employer on the
// same tenant does not establish continuity with the originally admitted one.
const newOwner={name:'New Company',domain:'new-company.example.com'}
for(const [change,linked,profile] of [
  ['website submission, new employer and domain',true,newOwner],
  ['direct submission, new employer and domain',false,newOwner],
  ['website submission, new employer at the same domain',true,{...original.profile,name:newOwner.name}]
]){
  test('a new owner cannot inherit the original receipt ('+change+')',async t=>{
    const f=fixture(t)
    const a=await f.admit(original,{url:linked?website:original.url})
    const cards=refresh.cards.map(card=>({...card,employer:{name:profile.name}}))
    const part=await f.append(f.base,{...refresh,profile,cards,linked})
    const sources=part.manifest.intake.sources
    assert.equal(sources[0].brandKey,a.source.brandKey)
    assert.equal(sources[0].key,a.source.key)
    f.denied(sources)
    await f.run(part)
    f.denied(sources)
  })
}

test('a direct submission cannot certify a changed employer domain with unchanged references and totals',async t=>{
  const f=fixture(t)
  const a=await f.admit(original)
  const profile={...original.profile,domain:newOwner.domain}
  const part=await f.append(f.base,{...original,profile})
  const sources=part.manifest.intake.sources
  assert.notEqual(part.id,a.part.id)
  assert.deepEqual(sources,[{...a.source,domain:profile.domain}])
  f.denied(sources)
})
