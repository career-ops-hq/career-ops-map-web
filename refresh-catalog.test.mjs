// Exercise the publication and rollback rules without a real release, installed
// selector or network connection.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {mkdtempSync,mkdirSync,writeFileSync as write,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {closedPublication,latestSummary,sourceKey,sha} from './catalog-source.mjs'
import {edition,pointer} from './map-edition.mjs'
import {marketSlugs} from './locations.mjs'
import {commit,officialCatalogDigest} from './refresh-catalog.mjs'

test('the official check identifies the map refresh without varying the shared status URL',async t=>{
  const digest='a'.repeat(64)
  const timeout=t.mock.method(AbortSignal,'timeout',()=>new AbortController().signal)
  const value=await officialCatalogDigest(async(url,options)=>{
    assert.equal(url,'https://mcp.career-ops.org/status')
    assert.deepEqual(options.headers,{'User-Agent':'career-ops-map/1.0 (+https://career-ops.org/map)'})
    assert.equal(options.redirect,'error')
    assert.equal(options.signal,timeout.mock.calls[0].result)
    return Response.json({catalog:{digest}})
  })
  assert.equal(timeout.mock.calls[0].arguments[0],12000)
  assert.equal(value,digest)
})

test('an unavailable status cannot confirm a new edition',async()=>{
  await assert.rejects(officialCatalogDigest(async()=>new Response('',{status:503})),/confirmar la edición/)
  await assert.rejects(officialCatalogDigest(async()=>{throw Error('timeout')}),/conserva la selección local/)
})

function scratch(t){
  const dir=mkdtempSync(join(tmpdir(),'map-edition-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  return dir
}

// Start with a matching destination pair and break one precondition at a time. An
// incomplete receipt can exist while a newer publication is being copied.
test('only a joined, completed, matching publication can be imported',t=>{
  const root=scratch(t)
  const id='12345678-4321-1234-1234-123456789012'
  const dir=join(root,id),file=join(root,'rollout.json')
  mkdirSync(dir)
  write(join(dir,'index.json'),'{}')
  const published={outcome:'published',candidate:sha('{}'),actual:sha('{}')}
  const receipt={id,complete:true,publication_out:dir,join:{outcome:'joined'},destinations:{kv:published,search:published}}
  function check(change){
    write(file,JSON.stringify({...receipt,...change}))
    closedPublication(file,root)
  }
  assert.throws(()=>check({complete:false}),/cerrado/)
  assert.throws(()=>check({join:{outcome:'partial'}}),/cerrado/)
  assert.throws(()=>check({destinations:{kv:published,search:{outcome:'pending'}}}),/search/)
  assert.throws(()=>check({publication_out:root}),/Ruta/)
  write(join(root,'resumen-2026-12-14T1122Z.json'),JSON.stringify(receipt))
  write(join(root,'resumen-2026-12-14T1900Z.json'),'')
  assert.throws(()=>latestSummary('1'.repeat(64),root,root),/kv/)
  assert.throws(()=>latestSummary(undefined,root,root),/digest/)
  write(join(dir,'index.json'),'{"changed":true}')
  assert.throws(()=>check({}),/kv/)
})
// Simulate an operator trying to promote a second candidate using an old pointer. A
// failed operation must leave the previous edition recoverable.
test('promotion and rollback are atomic and reject a stale writer',t=>{
  const root=scratch(t)+'/'
  const old=pointer(root)
  const next='b'.repeat(24)
  commit(old,next,root)
  assert.deepEqual(pointer(root),{current:next,previous:'base'})
  assert.throws(()=>commit(old,'c'.repeat(24),root),/cambió/)
  commit(pointer(root),pointer(root).previous,root)
  assert.equal(pointer(root).current,'base')
  assert.throws(()=>edition('../catalog',root),/revision/)
  assert.throws(()=>edition(next,root),/ENOENT/)
})
test('a truncated index or modified city paths cannot be selected',t=>{
  const root=scratch(t)+'/',id='c'.repeat(24),dir=root+id+'/'
  mkdirSync(dir)
  write(dir+'manifest.json',JSON.stringify({id,schema:1,slugs:sha('[]'),files:{catalog:{bytes:512}}}))
  write(dir+'slugs.json','[]')
  write(dir+'catalog.sqlite','short')
  assert.throws(()=>edition(id,root),/Incomplete/)
  write(dir+'slugs.json','{}')
  assert.throws(()=>edition(id,root),/city paths/)
})
// Collisions are tested with a busier town sharing the legacy slug. New traffic must
// never silently change the target of an existing shared link.
test('keep legacy links, reserve employer slugs and distinguish regional boards',()=>{
  const db=new DatabaseSync(':memory:')
  db.exec("create table places(id int,name text);create table links(city int);insert into places values(1,'York'),(2,'York'),(3,'DuPont');insert into links values(2),(2),(1),(3)")
  const names=marketSlugs(db,[[1,'york']],['dupont'])
  assert.equal(names.get(1),'york')
  assert.equal(names.get(2),'york-2')
  assert.equal(names.get(3),'dupont-3')
  db.close()
  const board={ats:'greenhouse',board:'groww'}
  assert.notEqual(sourceKey({...board,region:'us'}),sourceKey({...board,region:'eu'}))
})
