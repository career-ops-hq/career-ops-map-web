import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,mkdir,writeFile,readFile,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createHash} from 'node:crypto'
import {DatabaseSync} from 'node:sqlite'
import {openInbox} from '../intake/store.mjs'
import {importLeads,localSource} from '../intake/import-leads.mjs'
import {createDepot} from '../intake/depot.mjs'

const preview='company-intake-preview',production='company-intake'
const base='a'.repeat(24),otherBase='b'.repeat(24)
const hash=bytes=>createHash('sha256').update(bytes).digest('hex')

async function temporary(t){
  const root=await mkdtemp(join(tmpdir(),'map-recovery-'))
  t.after(()=>rm(root,{recursive:true,force:true}))
  return root
}
async function record(root,prefix,url,status='saved'){
  const dir=join(root,prefix)
  await mkdir(dir,{recursive:true})
  const path=join(dir,hash(url)+'.json')
  await writeFile(path,JSON.stringify({url,status,first_added:'2026-12-19T10:00:00.000Z'}))
}
function inspect(dir){
  const db=new DatabaseSync(join(dir,'inbox.sqlite'),{readOnly:true})
  try{
    return {leads:db.prepare('SELECT url,ticket,state,edition,attempts FROM lead ORDER BY url').all(),
      ledger:db.prepare('SELECT object,etag FROM intake_import ORDER BY object').all()}
  }finally{db.close()}
}

test('lost page replies and a failed ledger commit can replay without replacing a claimed lead',async t=>{
  const root=await temporary(t),sourceDir=join(root,'source'),dir=join(root,'inbox')
  const urls=['https://jobs.lever.co/fixture-board','https://api.lever.co/v0/postings/fixture-board']
  await Promise.all(urls.map(url=>record(sourceDir,preview,url)))
  const options={source:localSource(sourceDir),dir,edition:'first',apply:true,limit:1}
  const first=await importLeads(options)
  assert.equal(first.accepted,1)
  assert.equal(first.hasMore,true)
  // The caller lost the response and did not retain the cursor.
  const resumed=await importLeads({...options,source:localSource(sourceDir)})
  assert.deepEqual(resumed,{...first,accepted:0,skipped:1})
  let now=Date.now()
  let store=openInbox(dir,{now:()=>now})
  const job=store.take()
  assert.equal(job.url,urls[0])
  store.close()
  // Submit and wake succeed, but persisting the second object fails.
  const db=new DatabaseSync(join(dir,'inbox.sqlite'))
  db.exec("CREATE TRIGGER fail_ledger BEFORE INSERT ON intake_import BEGIN SELECT RAISE(FAIL,'ledger unavailable'); END")
  const next={...options,cursor:resumed.cursor,edition:'second'}
  try{await assert.rejects(importLeads(next),/ledger unavailable/)}
  finally{db.exec('DROP TRIGGER fail_ledger');db.close()}
  const interrupted=inspect(dir)
  assert.equal(interrupted.ledger.length,1)
  assert.equal(interrupted.leads.length,1)
  assert.equal(interrupted.leads[0].ticket,job.ticket)
  assert.equal(interrupted.leads[0].state,'finding')
  assert.equal(await readFile(join(dir,'.intake-wake'),'utf8'),'1')
  assert.deepEqual(await importLeads({...next,source:localSource(sourceDir)}),
    {examined:1,skipped:0,accepted:1,rejected:0,hasMore:false,cursor:undefined})
  // An altered source ETag is processed again without duplicating the URL.
  await record(sourceDir,preview,urls[0],'unreadable')
  const replay=await importLeads({...options,limit:2,edition:'third'})
  assert.deepEqual(replay,{examined:2,skipped:1,accepted:1,rejected:0,hasMore:false,cursor:undefined})
  const done=inspect(dir)
  assert.equal(done.ledger.length,2)
  assert.deepEqual(done.leads,interrupted.leads)
  assert.equal(done.leads[0].edition,'first')
  assert.equal(done.leads[0].attempts,1)
  // The restarted worker retains its claim until expiry, then reclaims it.
  now=job.until-1
  store=openInbox(dir,{now:()=>now})
  try{
    assert.equal(store.take(),null)
    now=job.until
    const recovered=store.take()
    assert.equal(recovered.ticket,job.ticket)
    assert.notEqual(recovered.lease,job.lease)
    assert.throws(()=>store.step(job,'review'),/Lost company lease/)
    store.step(recovered,'review')
    assert.equal(store.status(job.ticket).state,'review')
    assert.equal(store.take(),null)
  }finally{store.close()}
})

test('a newly submitted lead survives failure after wake but before the import checkpoint',async t=>{
  const root=await temporary(t),sourceDir=join(root,'source'),dir=join(root,'inbox')
  await record(sourceDir,preview,'https://example.com/careers')
  const options={source:localSource(sourceDir),dir,edition:'test',apply:true}
  openInbox(dir).close()
  const db=new DatabaseSync(join(dir,'inbox.sqlite'))
  db.exec('CREATE TABLE intake_import (object TEXT PRIMARY KEY, etag TEXT NOT NULL)')
  db.exec("CREATE TRIGGER fail_ledger BEFORE INSERT ON intake_import BEGIN SELECT RAISE(FAIL,'ledger unavailable'); END")
  try{await assert.rejects(importLeads(options),/ledger unavailable/)}
  finally{db.exec('DROP TRIGGER fail_ledger');db.close()}
  const before=inspect(dir)
  assert.equal(before.leads.length,1)
  assert.equal(before.leads[0].state,'queued')
  assert.equal(before.ledger.length,0)
  assert.equal(await readFile(join(dir,'.intake-wake'),'utf8'),'1')
  assert.equal((await importLeads({...options,source:localSource(sourceDir)})).accepted,1)
  const after=inspect(dir)
  assert.deepEqual(after.leads,before.leads)
  assert.equal(after.ledger.length,1)
  assert.equal((await importLeads(options)).skipped,1)
})

test('public and preview imports isolate receipts and ledgers when their directories are separate',async t=>{
  const root=await temporary(t),sourceDir=join(root,'source'),url='https://example.com/careers'
  await record(sourceDir,preview,url)
  await record(sourceDir,production,url)
  await record(sourceDir,production,'https://example.org/careers')
  const source=localSource(sourceDir),privateDir=join(root,'preview'),publicDir=join(root,'public')
  const options={source,edition:'test',apply:true}
  assert.equal((await importLeads({...options,dir:privateDir})).accepted,1)
  const before=inspect(privateDir)
  await assert.rejects(importLeads({...options,dir:publicDir,prefix:production}),/explicit confirmation/)
  assert.equal((await importLeads({...options,dir:publicDir,prefix:production,production:true})).accepted,2)
  const published=inspect(publicDir)
  assert.equal(published.leads.length,2)
  assert.equal(published.ledger.length,2)
  assert.notEqual(published.leads[0].ticket,before.leads[0].ticket)
  assert.deepEqual(inspect(privateDir),before)
  assert.equal((await importLeads({...options,dir:privateDir})).skipped,1)
  assert.equal((await importLeads({...options,dir:publicDir,prefix:production,production:true})).skipped,2)
  const wrongPage={
    list:()=>source.list({prefix:production+'/',limit:25}),
    get(){assert.fail('Public objects must not be downloaded by a preview import')}
  }
  const rejected=await importLeads({...options,source:wrongPage,dir:privateDir})
  assert.equal(rejected.rejected,2)
  assert.deepEqual(inspect(privateDir),before)
  const store=openInbox(publicDir)
  try{assert.equal(store.status(before.leads[0].ticket),null)}finally{store.close()}
  // Even an operator who confirms the wrong directory cannot cross the
  // boundary. A preview receipt must never become a public contribution.
  await assert.rejects(importLeads({...options,dir:privateDir,prefix:production,production:true}),/another environment/)
  await assert.rejects(importLeads({...options,dir:publicDir}),/another environment/)
  assert.deepEqual(inspect(privateDir),before)
  assert.deepEqual(inspect(publicDir),published)
})

test('depot restart preserves the committed pointer, rejects stale writers and isolates bases',async t=>{
  const root=await temporary(t),directory=join(root,'preview')
  let depot=createDepot({directory})
  const initial=Buffer.from('initial'),next=Buffer.from('next'),partial=Buffer.from('partial')
  const first=await depot.save(base,initial)
  await depot.activate(base,Buffer.from(first),null)
  const old=await depot.latest(base)
  const candidate=await depot.save(base,next)
  // Saving the first object of another generation cannot publish it.
  await depot.save(base,partial)
  depot=createDepot({directory})
  assert.deepEqual(await depot.latest(base),old)
  assert.deepEqual(await depot.load(base,candidate),next)
  assert.equal(await depot.save(base,next),candidate)
  await depot.activate(base,Buffer.from(candidate),old.etag)
  // The activation committed, but its response was lost to the caller.
  depot=createDepot({directory})
  const committed=await depot.latest(base)
  assert.deepEqual(committed.bytes,Buffer.from(candidate))
  await assert.rejects(depot.activate(base,Buffer.from(first),old.etag),{code:'PRECONDITION_FAILED'})
  assert.deepEqual(await depot.latest(base),committed)
  assert.deepEqual(await depot.load(base,first),initial)
  assert.equal(await depot.latest(otherBase),null)
  await assert.rejects(depot.load(otherBase,candidate),/Object not found/)
  assert.equal(await depot.save(otherBase,next),candidate)
  await depot.activate(otherBase,Buffer.from(candidate),null)
  assert.deepEqual(await depot.latest(base),committed)
  const publicDepot=createDepot({directory:join(root,'public')})
  assert.equal(await publicDepot.latest(base),null)
  await assert.rejects(publicDepot.load(base,candidate),/Object not found/)
  await publicDepot.save(base,initial)
  await publicDepot.activate(base,Buffer.from(first),null)
  assert.deepEqual(await depot.latest(base),committed)
})

test('depot CAS does not itself enforce completeness or generation order',async t=>{
  const directory=await temporary(t),depot=createDepot({directory})
  const old=await depot.save(base,Buffer.from('old'))
  const current=await depot.save(base,Buffer.from('current'))
  await depot.activate(base,Buffer.from(old),null)
  await depot.activate(base,Buffer.from(current),(await depot.latest(base)).etag)
  // A raw digest is sufficient to illustrate the storage contract. No
  // manifest schema or generation validation exists at this layer.
  await depot.activate(base,Buffer.from(old),(await depot.latest(base)).etag)
  assert.deepEqual((await depot.latest(base)).bytes,Buffer.from(old))
  const absent=hash('unwritten')
  await assert.rejects(depot.load(base,absent),/Object not found/)
  await depot.activate(base,Buffer.from(absent),(await depot.latest(base)).etag)
  assert.deepEqual((await depot.latest(base)).bytes,Buffer.from(absent))
  await assert.rejects(depot.load(base,absent),/Object not found/)
})
