import {test} from 'node:test'
import assert from 'node:assert/strict'
import {backup,DatabaseSync} from 'node:sqlite'
import {registerHooks} from 'node:module'
import {pathToFileURL} from 'node:url'
import {mkdtempSync,readFileSync,rmSync,writeFileSync,existsSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {readBinding,rehearseStore} from '../intake/rehearse-store.mjs'
import {confirmedCatalog} from '../intake/mcp-status.mjs'
import {sha} from '../catalog-source.mjs'

const pin='7'.repeat(64)

function fixture(t,state='ready'){
  const dir=mkdtempSync(join(tmpdir(),'candidate-store-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const path=join(dir,'search.sqlite')
  const db=new DatabaseSync(path)
  db.exec('CREATE TABLE store_state(phase TEXT,catalog_version TEXT,cards INTEGER,listed INTEGER,built_at TEXT)')
  const add=()=>db.prepare('INSERT INTO store_state VALUES(?,?,?,?,?)').run(state,pin,4,3,'2026-01-01T00:00:00Z')
  add()
  if(state==='duplicate')add()
  db.close()
  return {dir,path}
}

test('rehearsal binds a single immutable ready store, keeps bound arguments separate and refuses writes',async t=>{
  const {path}=fixture(t)
  const before=sha(readFileSync(path))
  const {binding,close,state}=readBinding(path,pin)
  assert.equal(state.listed,3)
  const reader=binding.withSession('first-unconstrained')
  try{
    const query=reader.prepare('SELECT cards FROM store_state WHERE phase=?')
    const [missing,found,all]=await reader.batch([query.bind('other'),query.bind('ready'),reader.prepare('SELECT listed FROM store_state')])
    assert.equal(missing.results.length,0)
    assert.equal(found.results[0].cards,4)
    assert.equal(all.results[0].listed,3)
    assert.equal(all.meta.rows_written,0)
    assert(!Object.hasOwn(all.meta,'rows_read'))
    await assert.rejects(reader.batch([reader.prepare('DELETE FROM store_state')]))
    await assert.rejects(reader.batch([binding.withSession('first-unconstrained').prepare('SELECT 1')]))
    assert.throws(()=>binding.withSession('bookmark'))
  }finally{close()}
  assert.equal(sha(readFileSync(path)),before)
  await assert.rejects(reader.batch([reader.prepare('SELECT 1')]))
})

test('incomplete or differently pinned stores never become queryable',t=>{
  for(const name of ['loading','settling','duplicate']){
    assert.throws(()=>readBinding(fixture(t,name).path,pin))
  }
  const {dir,path}=fixture(t)
  assert.throws(()=>readBinding(path,'a'.repeat(64)))
  assert.throws(()=>readBinding(path,pin.slice(0,63)))
  const absent=join(dir,'absent.sqlite')
  assert.throws(()=>readBinding(absent,pin))
  assert(!existsSync(absent))
})

test('check the exact catalog bytes and cancellation before loading the operator checkout',async t=>{
  const {dir}=fixture(t)
  writeFileSync(join(dir,'index.json'),'{}\n')
  await assert.rejects(rehearseStore({catalog:dir,digest:pin}),/Mismatched/)
  await assert.rejects(rehearseStore({signal:AbortSignal.abort()}),{name:'AbortError'})
})

const header='{}\n',digest=sha(header),built_at='2026-01-01T00:00:00Z'
function readyStatus(){
  return {available:true,catalog:{digest,built_at},cards:{listed:3,not_listed:1,other_states:0},
    store:{phase:'ready',generation:7,failed:{unreachable:0,rows_missing:0,query_failed:0},
      skipped:{card_not_json:0,id_not_the_cards:0,future:0}}}
}

test('confirmedCatalog preserves the complete catalog and rejects with a fixed, private error',()=>{
  const status=readyStatus()
  status.catalog.contracts={index:'2.0',job_card:'1.0'}
  Object.freeze(status.catalog)
  assert.equal(confirmedCatalog(status),status.catalog)
  const inherited=readyStatus()
  inherited.store.failed=Object.create(inherited.store.failed)
  const hidden=readyStatus()
  Object.defineProperty(hidden.store.failed,'query_failed',{value:1,enumerable:false})
  const marker='SYNTHETIC_PRIVATE_DETAIL'
  for(const body of [null,inherited,hidden,{...status,catalog:{digest:marker}},
    {get store(){throw Error(marker)}}]){
    assert.throws(()=>confirmedCatalog(body),error=>
      error instanceof Error&&error.message==='Unconfirmed MCP catalog'&&error.cause===undefined)
  }
})

// Only the synthetic import uses these stand-ins. Keep the actual status
// check, read binding and cleanup path, without requiring a registry checkout.
let reply,closed=0
class Rows{
  constructor(path,options){assert.equal(options.readOnly,true)}
  exec(){}
  prepare(){return {all:()=>[{phase:'ready',catalog_version:digest,built_at,cards:4,listed:3}]}}
  close(){closed++}
}
const readHeader=()=>header
export {Rows as DatabaseSync,readHeader as readFileSync}
export const EDITIONS=[],lazyEditions=()=>[],createFsStore=()=>({})
export const createApp=()=>({fetch:async()=>reply})

test('opening the rehearsal requires a confirmed matching status and closes every rejected binding',async t=>{
  const unit=new URL('../intake/rehearse-store.mjs?status',import.meta.url)
  const root='/synthetic/registry',server=pathToFileURL(join(root,'server')+'/').href
  const hooks=registerHooks({resolve(name,context,next){
    if(context.parentURL===unit.href&&(name==='node:fs'||name==='node:sqlite'||name.startsWith(server)))
      return {url:import.meta.url,shortCircuit:true}
    return next(name,context)
  }})
  t.after(()=>hooks.deregister())
  const {rehearseStore}=await import(unit)
  const open=signal=>rehearseStore({registryRoot:root,catalog:'/synthetic/catalog',database:'rows',digest,signal})
  reply=Response.json(readyStatus())
  const app=await open()
  try{
    assert.deepEqual(app.status,readyStatus())
    assert.equal(closed,0)
  }finally{app.close()}
  assert.equal(closed,1)
  async function reject(response){
    const before=closed
    reply=response
    await assert.rejects(open(),{message:'Mismatched or unavailable rehearsal store'})
    assert.equal(closed,before+1)
  }
  for(const change of [
    s=>delete s.store.failed.rows_missing,
    s=>delete s.store.skipped,
    s=>s.store.failed.query_failed=1,
    s=>s.store.skipped.future=1,
    s=>s.store.phase='adding',
    s=>s.store.phase='settling',
    s=>s.available=false,
    s=>s.catalog.digest=pin,
    s=>s.catalog.built_at='2026-01-02T00:00:00Z',
    s=>delete s.cards,
    s=>s.cards={listed:2,not_listed:2,other_states:0},
    s=>s.cards.other_states=1
  ]){
    const status=readyStatus()
    change(status)
    await reject(Response.json(status))
  }
  const unavailable=Response.json(readyStatus(),{status:503})
  await reject(unavailable)
  assert.equal(unavailable.bodyUsed,false)
  await reject(new Response('SYNTHETIC_PRIVATE_DETAIL'))
  const controller=new AbortController(),before=closed
  reply={ok:true,async json(){controller.abort();return readyStatus()}}
  await assert.rejects(open(controller.signal),{name:'AbortError'})
  assert.equal(closed,before+1)
})

const registryRoot=process.env.MAP_TEST_REGISTRY_ROOT
test('registry store 0.4 runs real MCP search, cursors and details on fictional cards without network access',
  {skip:!registryRoot&&'Set MAP_TEST_REGISTRY_ROOT for the registry server integration'},async t=>{
  const helper=name=>import(pathToFileURL(join(registryRoot,'server/test/helpers',name+'.mjs')))
  const [{CARDS},{createFakeD1}]=await Promise.all([helper('srv22-store'),helper('fake-d1')])
  const catalog=mkdtempSync(join(tmpdir(),'candidate-mcp-'))
  t.after(()=>rmSync(catalog,{recursive:true,force:true}))
  // This sentinel pins the fixture. The store reader must never fall back to
  // the filesystem catalog. A filesystem read of cards would necessarily fail.
  const header='{}\n',digest=sha(header),database=join(catalog,'store.sqlite')
  writeFileSync(join(catalog,'index.json'),header)
  const fake=createFakeD1({target:digest,store04:true})
  try{
    const builtAt=new Date(Date.now()-180000).toISOString().replace(/\.\d{3}Z$/,'Z')
    fake.publish(CARDS,{version:digest,builtAt})
    await backup(fake.db,database)
  }finally{fake.db.close()}
  const app=await rehearseStore({registryRoot,catalog,database,digest})
  try{
    assert.equal(app.status.available,true)
    assert.equal(app.status.cards.listed,CARDS.length)
    let id=0
    async function call(name,args){
      const request=new Request('http://localhost/mcp',{method:'POST',
        headers:{'content-type':'application/json','mcp-protocol-version':'2025-06-18'},
        body:JSON.stringify({jsonrpc:'2.0',id:++id,method:'tools/call',params:{name,arguments:args}})})
      const response=await app.fetch(request)
      assert.equal(response.status,200)
      const reply=await response.json()
      assert.equal(reply.id,id)
      assert(!reply.error&&!reply.result.isError)
      return reply.result.structuredContent
    }
    const args={query:'Barista',limit:8}
    const first=await call('search_postings',args)
    assert.equal(first.total,10)
    assert(first.next_cursor)
    const second=await call('search_postings',{...args,cursor:first.next_cursor})
    const ids=[...first.results,...second.results].map(c=>c.id)
    assert.equal(ids.length,first.total)
    assert.equal(new Set(ids).size,first.total)
    const detail=await call('get_postings',{ids})
    assert.deepEqual(new Set(detail.results.map(c=>c.id)),new Set(ids))
  }finally{app.close()}
})
