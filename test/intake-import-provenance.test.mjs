import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {mkdtemp,mkdir,readFile,readdir,rm,writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import * as bridge from '../intake/import-leads.mjs'
import {openInbox} from '../intake/store.mjs'
import {companyProcess} from '../intake/process.mjs'
import {asSource} from '../intake/snapshot.mjs'

const production='company-intake',preview='company-intake-preview'
const hash=value=>createHash('sha256').update(value).digest('hex')
const token='synthetic-inbox-only'
const website='https://studio.example.com/careers'
const board='https://jobs.ashbyhq.com/Studio'
const other='https://jobs.ashbyhq.com/Another'
const digest='f'.repeat(64)

async function setup(t){
  const root=await mkdtemp(join(tmpdir(),'map-import-provenance-'))
  t.after(()=>rm(root,{recursive:true,force:true}))
  const dir=join(root,'private')
  return {root,dir,options:{dir,edition:'initial',apply:true,production:true,prefix:production}}
}

function object(url,status='saved'){
  return {file:hash(url)+'.json',etag:'first',
    body:JSON.stringify({url,status,first_added:'2026-12-19T10:00:00.000Z'})}
}

function sdkFor(rows){
  const reads=rows.map(()=>0)
  const sdk={
    list({prefix,limit,token:credential}){
      assert.equal(credential,token)
      assert.ok(rows.length<=limit)
      const blobs=rows.map(({file,etag,body})=>({pathname:prefix+file,etag,size:Buffer.byteLength(body)}))
      return {blobs,hasMore:false}
    },
    get(pathname,options){
      assert.deepEqual(options,{access:'private',token,headers:{'accept-encoding':'identity'}})
      const i=rows.findIndex(row=>pathname.endsWith('/'+row.file))
      assert.ok(i>=0)
      reads[i]++
      const {body,etag,fail}=rows[i]
      if(fail)throw Error('Interrupted read')
      return {statusCode:200,blob:{etag,pathname},stream:new Blob([body]).stream()}
    }
  }
  return {reads,source:()=>bridge.blobSource(sdk,token)}
}

function update(dir,sql){
  const db=new DatabaseSync(join(dir,'inbox.sqlite'))
  try{db.exec(sql)}finally{db.close()}
}

function denied(dir,sources){
  assert.throws(()=>bridge.assertProductionIntake(dir,sources),error=>{
    assert.equal(error.message,'Production intake verification failed')
    assert.equal(error.cause,undefined)
    return true
  })
}

function reading(url,domain=null){
  const name=url.split('/').at(-1)
  return {url,key:'registry:'+name,profile:{name,domain},cards:[{id:'jc_'+hash(url).slice(0,24),title:'Designer'}]}
}

// Run the real receipt lifecycle. Only the employer, registry and map replies
// are synthetic. The successor grants attribution after the staged edition wins.
async function processLead(dir,{url=board,domain=null,previous=[],promoted=true}={}){
  const store=openInbox(dir)
  const result=reading(url,domain)
  const next=hash(url).slice(0,24)
  const core={aggregatorDomains:new Set(),
    recognize:link=>[board,other].includes(link)?link:null,
    candidate:link=>({ats:'ashby',board:link.split('/').at(-1)})}
  const map={digest,version:'stage-'+next,hasName:()=>false,identify:s=>({domain:s.brandKey}),
    verify:async()=>({matches:1,countries:1,country:'GB',version:'published'})}
  const common={store,core,map,directory:{digest,lookup:()=>null},added:previous,
    network:true,discover:async()=>({board:url}),artwork:async()=>null,brand:{allowPaid:false}}
  let staged,ticket
  const step=store.step.bind(store)
  store.step=(job,state,details)=>{
    if(state==='indexing')ticket=job.ticket
    return step(job,state,details)
  }
  const trial={
    async read(target,_candidate,{accept,onProfile}){
      assert.equal(target,url)
      assert.ok(accept(result.profile))
      onProfile(result.profile.name)
      return result
    },
    async stage(row){staged=asSource(row);return next},
    async activate(){}
  }
  const staging=companyProcess({...common,trial,activeEdition:'base'})
  let serving
  try{
    staging.start()
    await staging.idle()
    await staging.close()
    assert.ok(staged)
    assert.equal(store.status(ticket).state,'indexing')
    denied(dir,[staged])
    serving=companyProcess({...common,added:[...previous,staged],activeEdition:promoted?next:'another',
      map:{...map,version:'serve-'+next}})
    serving.start()
    await serving.idle()
    const receipt=store.status(ticket)
    assert.equal(receipt.state,'ready')
    assert.equal(receipt.added,true)
    assert.equal(receipt.imported,promoted)
    return {source:staged,ticket}
  }finally{await staging.close();await serving?.close();store.close()}
}

test('production Blob links the submitted website to its promoted board, including one-way discovery',async t=>{
  for(const domain of ['studio.example.com',null]){
    const {dir,options}=await setup(t)
    const {source,reads}=sdkFor([object(website,'unreadable')])
    const run=()=>bridge.importPages({...options,source:source()})
    assert.equal((await run()).accepted,1)
    denied(dir,[asSource(reading(board,domain))])
    const {source:published,ticket}=await processLead(dir,{domain})
    assert.equal(published.linked,!!domain)
    assert.equal(bridge.assertProductionIntake(dir,[published]),undefined)
    assert.equal(bridge.assertProductionIntake(dir,[published],'published'),undefined)
    assert.throws(()=>bridge.assertProductionIntake(dir,[published],'stale'),/Production intake verification failed/)
    denied(dir,[{...published,linked:true,domain:'unrelated.example.com'}])
    assert.equal((await run()).skipped,1)
    assert.deepEqual(reads,[1])
    assert.equal(bridge.assertProductionIntake(dir,[published]),undefined)
    const bytes=await readFile(join(dir,'inbox.sqlite'))
    assert.equal(bytes.includes(token),false)
    const db=new DatabaseSync(join(dir,'inbox.sqlite'),{readOnly:true})
    try{
      const evidence=JSON.stringify(db.prepare('SELECT * FROM intake_blob').all())
      for(const value of [ticket,website,board,token])assert.equal(evidence.includes(value),false)
    }finally{db.close()}
  }
})

test('the legacy one-page API supports direct ATS imports but every source needs its own exact receipt',async t=>{
  const {dir,options}=await setup(t)
  const first=sdkFor([object(board)])
  assert.equal((await bridge.importLeads({...options,source:first.source()})).accepted,1)
  const {source}=await processLead(dir)
  assert.equal(bridge.assertProductionIntake(dir,[source]),undefined)
  const foreign=asSource(reading(other))
  denied(dir,[foreign])
  denied(dir,[source,foreign])
  denied(dir,[source,source])
  for(const change of [{key:foreign.key},{ref:foreign.ref},{name:foreign.name},{brandKey:foreign.brandKey},
    {url:other},{n:2}])denied(dir,[{...source,...change}])
  const store=openInbox(dir)
  try{store.submit(other,'manual')}finally{store.close()}
  const manual=await processLead(dir,{url:other,previous:[source]})
  denied(dir,[source,manual.source])
  assert.equal(bridge.assertProductionIntake(dir,[source]),undefined)
})

test('production prefix alone, local imports, preview Blob and hand-built adapters give no public authority',async t=>{
  for(const mode of ['local','wrapped','preview','manual','copied']){
    const {root,dir,options}=await setup(t)
    const row=object(board)
    let source=sdkFor([row]).source()
    if(mode==='local'||mode==='wrapped'){
      const spool=join(root,'spool')
      await mkdir(join(spool,production),{recursive:true})
      await writeFile(join(spool,production,row.file),row.body)
      source=bridge.localSource(spool)
      if(mode==='wrapped')source=bridge.blobSource(source,token)
    }
    if(mode==='preview')Object.assign(options,{prefix:preview,production:false})
    if(mode==='manual')source={list:source.list,get:source.get,transport:'blob'}
    if(mode==='copied')source={...source}
    assert.equal((await bridge.importLeads({...options,source})).accepted,1)
    const result=await processLead(dir)
    denied(dir,[result.source])
    if(mode==='preview'){
      update(dir,"UPDATE intake_origin SET prefix='company-intake'")
      denied(dir,[result.source])
    }
  }
})

test('a production receipt must have won promotion rather than merely matching an already added board',async t=>{
  const {dir,options}=await setup(t)
  const {source}=sdkFor([object(board)])
  await bridge.importPages({...options,source:source()})
  const result=await processLead(dir,{promoted:false})
  denied(dir,[result.source])
})

test('neither a late Blob duplicate nor a dry run can claim a manually staged receipt',async t=>{
  const {dir,options}=await setup(t)
  const store=openInbox(dir)
  try{store.submit(board,'operator')}finally{store.close()}
  const manual=await processLead(dir)
  const {source}=sdkFor([object(board)])
  assert.equal((await bridge.importPages({...options,source:source(),apply:false})).accepted,1)
  denied(dir,[manual.source])
  assert.equal((await bridge.importPages({...options,source:source()})).accepted,1)
  denied(dir,[manual.source])
  assert.equal((await bridge.importPages({...options,source:source()})).skipped,1)
  denied(dir,[manual.source])
})

test('a mid-page read failure preserves completed evidence and resumes without replacing the first ticket',async t=>{
  const {dir,options}=await setup(t)
  const rows=[object(website),{...object(other),fail:true}]
  const {source,reads}=sdkFor(rows)
  const run=()=>bridge.importPages({...options,source:source()})
  await assert.rejects(run(),/Interrupted read/)
  const first=await processLead(dir)
  assert.equal(bridge.assertProductionIntake(dir,[first.source]),undefined)
  denied(dir,[first.source,asSource(reading(other))])
  rows[1].fail=false
  const replay=await run()
  assert.equal(replay.skipped,1)
  assert.equal(replay.accepted,1)
  assert.deepEqual(reads,[1,2])
  const second=await processLead(dir,{url:other,previous:[first.source]})
  assert.equal(bridge.assertProductionIntake(dir,[second.source,first.source]),undefined)
  const store=openInbox(dir)
  try{assert.equal(store.status(first.ticket).imported,true)}finally{store.close()}
})

test('binding, wake and commit failures leave no publishable proof until a successful replay on the same receipt',async t=>{
  for(const failure of ['pin','wake','ledger','proof']){
    const {dir,options}=await setup(t)
    const rows=[],{source,reads}=sdkFor(rows)
    const run=()=>bridge.importPages({...options,source:source()})
    await run()
    rows.push(object(board))
    reads.push(0)
    const wake=join(dir,'.intake-wake')
    if(failure==='wake')await mkdir(wake)
    if(failure==='pin')update(dir,"CREATE TRIGGER blocked BEFORE UPDATE OF receipt ON intake_blob BEGIN SELECT RAISE(FAIL,'blocked'); END")
    if(failure==='ledger')update(dir,'CREATE TRIGGER blocked BEFORE INSERT ON intake_import BEGIN SELECT RAISE(IGNORE); END')
    if(failure==='proof')update(dir,'CREATE TRIGGER blocked BEFORE UPDATE OF etag ON intake_blob BEGIN SELECT RAISE(IGNORE); END')
    await assert.rejects(run())
    const {source:published,ticket}=await processLead(dir)
    denied(dir,[published])
    const db=new DatabaseSync(join(dir,'inbox.sqlite'),{readOnly:true})
    try{assert.equal(db.prepare('SELECT count(*) n FROM intake_import').get().n,0)}finally{db.close()}
    if(failure==='wake')await rm(wake,{recursive:true})
    else update(dir,'DROP TRIGGER blocked')
    assert.equal((await run()).accepted,1)
    assert.equal(bridge.assertProductionIntake(dir,[published]),undefined)
    const store=openInbox(dir)
    try{assert.equal(store.status(ticket).imported,true)}finally{store.close()}
    assert.equal((await run()).skipped,1)
    assert.deepEqual(reads,[2])
  }
})

test('rejected content and detached ledger, store or ticket evidence fail closed',async t=>{
  const {dir,options}=await setup(t)
  const row=object(board),{source}=sdkFor([row])
  const run=()=>bridge.importPages({...options,source:source()})
  await run()
  const published=[(await processLead(dir)).source]
  assert.equal(bridge.assertProductionIntake(dir,published),undefined)
  const valid=row.body
  Object.assign(row,{body:'{}',etag:'second'})
  assert.equal((await run()).rejected,1)
  denied(dir,published)
  assert.equal((await run()).skipped,1)
  Object.assign(row,{body:valid,etag:'third'})
  await run()
  assert.equal(bridge.assertProductionIntake(dir,published),undefined)
  const db=new DatabaseSync(join(dir,'inbox.sqlite'))
  try{
    for(const sql of [
      "UPDATE intake_scan SET source=lower(hex(randomblob(32)))",
      "UPDATE intake_origin SET prefix='company-intake-preview'",
      "UPDATE intake_import SET etag='unrelated'",
      "UPDATE lead SET ticket='another-ticket'",
      "UPDATE lead SET url='https://unrelated.example.com/'",
      "UPDATE lead SET state='review'",
      "UPDATE lead SET data=json_remove(data,'$.added')",
      "UPDATE lead SET data=json_remove(data,'$.imported')",
      "UPDATE lead SET data=json_remove(data,'$.admission')",
      "UPDATE lead SET data=json_remove(data,'$.publishedAt')",
      'DELETE FROM intake_blob','DELETE FROM intake_blob_store','DELETE FROM intake_import',
      'DELETE FROM intake_scan','DELETE FROM intake_origin'
    ]){
      const table=sql.match(/(?:UPDATE|DELETE FROM) (\w+)/)[1]
      db.exec('CREATE TEMP TABLE saved AS SELECT * FROM '+table)
      db.exec(sql)
      denied(dir,published)
      db.exec('DELETE FROM '+table+'; INSERT INTO '+table+' SELECT * FROM saved; DROP TABLE saved')
      assert.equal(bridge.assertProductionIntake(dir,published),undefined)
    }
  }finally{db.close()}
})

test('the synchronous assertion reveals no paths or raw failures and never creates or migrates files',async t=>{
  const {root,dir,options}=await setup(t)
  const expected=[asSource(reading(board))]
  for(const input of [null,undefined,{},[],[null],expected])denied(dir,input)
  assert.deepEqual(await readdir(root),[])
  const {source}=sdkFor([object(board)])
  await bridge.importPages({...options,source:source()})
  const result=await processLead(dir)
  const snapshot=async()=>Promise.all((await readdir(dir)).sort().map(async name=>[name,hash(await readFile(join(dir,name)))]))
  const before=await snapshot()
  assert.equal(bridge.assertProductionIntake(dir,[result.source]),undefined)
  denied(dir,[{...result.source,key:'private material'}])
  assert.deepEqual(await snapshot(),before)
  await writeFile(join(dir,'inbox.sqlite'),'invalid fixture'.repeat(100))
  denied(dir,expected)
})

test('a pending production claim cannot be transferred to a replacement ticket before retry',async t=>{
  const {dir,options}=await setup(t)
  const {source}=sdkFor([object(board)])
  const wake=join(dir,'.intake-wake')
  await mkdir(wake,{recursive:true})
  const run=()=>bridge.importPages({...options,source:source()})
  await assert.rejects(run())
  const {source:published}=await processLead(dir)
  update(dir,"UPDATE lead SET ticket='replacement-receipt'")
  await rm(wake,{recursive:true})
  await run()
  denied(dir,[published])
})

test('replaying a manually loaded production page cannot turn its staged ticket into a Blob contribution',async t=>{
  const {dir,options}=await setup(t)
  const {source}=sdkFor([object(board)])
  const adapter=source()
  await bridge.importLeads({...options,source:{list:adapter.list,get:adapter.get}})
  const {source:published}=await processLead(dir)
  denied(dir,[published])
  await bridge.importPages({...options,source:source()})
  denied(dir,[published])
})

test('only an older ledger already bound to this Blob store can recover on an authenticated replay',async t=>{
  for(const bound of [true,false]){
    const {dir,options}=await setup(t)
    const row=object(board),{source,reads}=sdkFor([row])
    const run=()=>bridge.importPages({...options,source:source()})
    await run()
    const {source:published}=await processLead(dir)
    update(dir,'DROP TABLE intake_blob; DROP TABLE intake_blob_store')
    if(!bound)update(dir,'DROP TABLE intake_scan')
    denied(dir,[published])
    row.fail=true
    await assert.rejects(run(),/Interrupted read/)
    denied(dir,[published])
    row.fail=false
    assert.equal((await run()).accepted,1)
    if(bound)assert.equal(bridge.assertProductionIntake(dir,[published]),undefined)
    else denied(dir,[published])
    assert.equal((await run()).skipped,1)
    assert.equal(reads[0],3)
  }
})

test('canonical ATS aliases share one receipt and keep the original object as evidence',async t=>{
  const {dir,options}=await setup(t)
  const {source}=sdkFor([object(board+'/posting'),object(board)])
  const result=await bridge.importPages({...options,source:source()})
  assert.equal(result.accepted,2)
  const published=await processLead(dir)
  assert.equal(bridge.assertProductionIntake(dir,[published.source]),undefined)
  const db=new DatabaseSync(join(dir,'inbox.sqlite'),{readOnly:true})
  try{
    assert.equal(db.prepare('SELECT count(*) n FROM lead').get().n,1)
    assert.equal(db.prepare('SELECT count(*) n FROM intake_blob WHERE receipt IS NOT NULL').get().n,1)
  }finally{db.close()}
})

test('a concurrent manual insert that wins the unique URL cannot take the reserved Blob attribution',async t=>{
  const {dir,options}=await setup(t)
  const rows=[],{source,reads}=sdkFor(rows)
  const run=()=>bridge.importPages({...options,source:source()})
  await run()
  // Insert between the durable reservation and the real store.submit call.
  update(dir,"CREATE TRIGGER manual_first AFTER INSERT ON intake_blob WHEN NEW.etag IS NULL BEGIN "+
    "INSERT INTO lead(url,ticket,created,updated,state,edition,data) "+
    "VALUES('"+board+"',lower(hex(zeroblob(16))),1,1,'queued','manual','{}'); END")
  rows.push(object(board))
  reads.push(0)
  const wake=join(dir,'.intake-wake')
  await mkdir(wake)
  await assert.rejects(run())
  const published=await processLead(dir)
  await rm(wake,{recursive:true})
  assert.equal((await run()).accepted,1)
  denied(dir,[published.source])
})

test('a later Blob alias cannot borrow the causal receipt of a manually published board',async t=>{
  const {dir,options}=await setup(t)
  const initial=openInbox(dir)
  try{initial.submit(board,'manual')}finally{initial.close()}
  const manual=await processLead(dir)
  const {source}=sdkFor([object(website)])
  await bridge.importPages({...options,source:source()})
  const store=openInbox(dir)
  const alias=store.submit(website,'duplicate',{markFresh:true})
  const worker=companyProcess({
    store,directory:{digest,lookup:()=>null},added:[manual.source],activeEdition:'active',
    core:{aggregatorDomains:new Set(),recognize:url=>url===board?board:null},
    map:{digest,version:'refreshed',identify:s=>({domain:s.brandKey}),
      verify:async()=>({matches:1,countries:1,country:'GB',version:'refreshed'})},
    network:true,discover:async()=>({board}),brand:{allowPaid:false},artwork:async()=>null
  })
  try{
    assert.equal(alias.fresh,false)
    worker.start()
    await worker.idle()
    assert.equal(store.status(manual.ticket).imported,true)
    const result=store.status(alias.ticket)
    assert.equal(result.state,'ready')
    assert.equal(result.added,true)
    assert.equal(result.imported,false)
    denied(dir,[manual.source])
  }finally{await worker.close();store.close()}
})
