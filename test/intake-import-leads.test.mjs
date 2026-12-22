import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp, mkdir, writeFile, rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createHash} from 'node:crypto'
import {importLeads,localSource,blobSource} from '../intake/import-leads.mjs'
import {openInbox} from '../intake/store.mjs'

test('preview, bounded pages, rejected records and idempotent application',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'map-import-'))
 try{
  const sourceDir=join(dir,'source'), inbox=join(dir,'inbox'),prefix='company-intake-preview'
  await mkdir(join(sourceDir,prefix),{recursive:true})
  for(const [url,status] of [['https://example.com/careers','unreadable'],['https://example.org/','saved'],['https://example.net/','not_accepted']]){
   const name=createHash('sha256').update(url).digest('hex')+'.json'
   await writeFile(join(sourceDir,prefix,name),JSON.stringify({url,status,first_added:'2026-12-19T10:00:00.000Z'}))
  }
  const source=localSource(sourceDir),options={source,dir:inbox,edition:'test',limit:3}
  assert.deepEqual(await importLeads(options),{examined:3,skipped:0,accepted:2,rejected:1,hasMore:false,cursor:undefined})
  const applied=await importLeads({...options,apply:true});assert.equal(applied.accepted,2)
  const again=await importLeads({...options,apply:true});assert.equal(again.skipped,3)
  const store=openInbox(inbox);assert.equal(store.take().state,'finding');store.close()
  const first=await importLeads({...options,limit:1});assert.equal(first.hasMore,true);assert.ok(first.cursor)
  await assert.rejects(importLeads({...options,prefix:'company-intake',apply:true}))
 }finally{await rm(dir,{recursive:true,force:true})}
})

test('private SDK calls are bounded and unsafe records never reach inbox',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'map-import-'))
 try{
  const urls=['https://example.com/person%40example.com','https://example.org/careers']
  const records=urls.map((url,i)=>({url,status:i?'saved':'unreadable',first_added:'2026-12-19T10:00:00.000Z'}))
  const blobs=records.map(record=>({pathname:'company-intake-preview/'+createHash('sha256').update(record.url).digest('hex')+'.json',size:Buffer.byteLength(JSON.stringify(record)),etag:'one'}))
  let downloads=0
  const source={async list(options){assert.equal(options.limit,2);assert.equal(options.prefix,'company-intake-preview/');return {blobs,hasMore:false}},async get(path,options){assert.deepEqual(options,{access:'private'});downloads++;return {statusCode:200,stream:new Blob([JSON.stringify(records[blobs.findIndex(b=>b.pathname===path)])]).stream()}}}
  const options={source,dir,edition:'test',limit:2,apply:true}
  const first=await importLeads(options);assert.equal(first.accepted,1);assert.equal(first.rejected,1)
  const second=await importLeads(options);assert.equal(second.skipped,2);assert.equal(downloads,2)
 }finally{await rm(dir,{recursive:true,force:true})}
})

test('requires explicit source token and forwards it to both SDK methods',async()=>{
 assert.throws(()=>blobSource({},''))
 const calls=[]
 const sdk={list:async o=>calls.push(o),get:async (p,o)=>calls.push({p,...o})}
 const source=blobSource(sdk,'synthetic-token')
 await source.list({prefix:'test/',limit:1})
 await source.get('test/object',{access:'private'})
 assert.equal(calls[0].token,'synthetic-token')
 assert.equal(calls[1].token,'synthetic-token')
 assert.equal(calls[1].headers['accept-encoding'],'identity')
})

test('truncated and failed streams and changed etags remain retryable without etags in list',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'map-import-'))
 try{
  const url='https://example.com/careers'
  const body=JSON.stringify({url,status:'saved',first_added:'2026-12-19T10:00:00.000Z'})
  const pathname='company-intake-preview/'+createHash('sha256').update(url).digest('hex')+'.json'
  let mode='truncated',downloads=0
  const source={async list(){return {blobs:[{pathname,size:Buffer.byteLength(body)}],hasMore:false}},
   async get(){downloads++
    if(mode==='error')return {statusCode:200,stream:new ReadableStream({start(c){c.error(Error('failed'))}})}
    return {statusCode:200,stream:new Blob([mode==='truncated'?body.slice(0,-1):body]).stream()}
   }}
  const options={source,dir,edition:'test',apply:true}
  await assert.rejects(importLeads(options))
  mode='error';await assert.rejects(importLeads(options))
  mode='ok';assert.equal((await importLeads(options)).accepted,1)
  assert.equal((await importLeads(options)).skipped,1);assert.equal(downloads,3)
  const {readFile}=await import('node:fs/promises')
  assert.equal(await readFile(join(dir,'.intake-wake'),'utf8'),'1')
  const changed={async list(){return {blobs:[{pathname,size:Buffer.byteLength(body),etag:'a'}],hasMore:false}},
   async get(){return {statusCode:200,blob:{etag:'b'},stream:new Blob([body]).stream()}}}
  await assert.rejects(importLeads({...options,source:changed}))
 }finally{await rm(dir,{recursive:true,force:true})}
})

test('failed inbox writes and wake signals can be retried',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'map-import-'))
 try{
  const {DatabaseSync}=await import('node:sqlite')
  const url='https://example.com/careers'
  const body=JSON.stringify({url,status:'saved',first_added:'2026-12-19T10:00:00.000Z'})
  const pathname='company-intake-preview/'+createHash('sha256').update(url).digest('hex')+'.json'
  const source={async list(){return {blobs:[{pathname,size:Buffer.byteLength(body)}],hasMore:false}},
   async get(){return {statusCode:200,stream:new Blob([body]).stream()}}}
  const options={source,dir,edition:'test',apply:true}
  const store=openInbox(dir);store.close()
  const db=new DatabaseSync(join(dir,'inbox.sqlite'))
  db.exec("CREATE TRIGGER full_queue BEFORE INSERT ON lead BEGIN SELECT RAISE(FAIL,'full'); END")
  await assert.rejects(importLeads(options))
  db.exec('DROP TRIGGER full_queue');db.close()
  await mkdir(join(dir,'.intake-wake'))
  await assert.rejects(importLeads(options))
  await rm(join(dir,'.intake-wake'),{recursive:true})
  assert.equal((await importLeads(options)).accepted,1)
  assert.equal((await importLeads(options)).skipped,1)
 }finally{await rm(dir,{recursive:true,force:true})}
})
