// Run the installed Blob SDK up to its HTTP boundary, with all connections
// disabled. Our storage doubles cannot catch a change to the SDK's actual
// conditional-write headers, private download paths or object metadata.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {Socket} from 'node:net'
import {createDepot} from '../intake/depot.mjs'
import {blobSource} from '../intake/import-leads.mjs'

test('the installed SDK separates the private inbox from release writes and preserves exact ETags',async t=>{
  // Use the same HTTP implementation as the pinned SDK, including on an
  // installation where this transitive dependency is not hoisted.
  const {MockAgent,getGlobalDispatcher,setGlobalDispatcher}=
    createRequire(import.meta.resolve('@vercel/blob'))('undici')
  // Initialize Node's lazy web APIs before installing the SDK dispatcher.
  // A second guard keeps any future alternative transport offline as well.
  const NativeResponse=globalThis.Response
  t.mock.method(Socket.prototype,'connect',()=>{throw Error('Network disabled for the Blob SDK test')})
  const old=getGlobalDispatcher(),previous=process.env.VERCEL_BLOB_API_URL
  const mock=new MockAgent()
  mock.disableNetConnect()
  setGlobalDispatcher(mock)
  process.env.VERCEL_BLOB_API_URL='https://map-api.invalid'
  t.after(async()=>{
    setGlobalDispatcher(old)
    if(previous===undefined)delete process.env.VERCEL_BLOB_API_URL
    else process.env.VERCEL_BLOB_API_URL=previous
    await mock.close()
  })

  const sdk=await import('@vercel/blob')
  const box=blobSource(sdk,'test_only_store_inbox_unused')
  const storage=createDepot({token:'test_only_store_readers_unused'})
  const prefix='company-intake/',item=prefix+'f'.repeat(64)+'.json',space='a'.repeat(24)
  const object=Buffer.from('test body'),version=Buffer.from('pointer')
  const file='map-supplements/v1/'+space+'/',etag='"test-etag"'
  const metadata={pathname:item,etag,size:object.length,uploadedAt:'2026-01-01T00:00:00.000Z'}
  const requests=[]
  const api=mock.get(/.*/)
  for(const method of ['GET','PUT']){
    api.intercept({path:/.*/,method}).reply(req=>{
      const url=new URL(req.path,req.origin)
      requests.push({url,method,headers:new Headers(req.headers)})
      if(method==='PUT')return {statusCode:200,data:{...metadata,pathname:url.searchParams.get('pathname')}}
      if(url.searchParams.has('prefix'))return {statusCode:200,data:{blobs:[metadata],hasMore:false}}
      const data=url.pathname.endsWith('/current')?version:object
      return {statusCode:200,data,responseOptions:{headers:{etag,'content-length':String(data.length)}}}
    }).persist()
  }
  const signal=AbortSignal.timeout(5000)
  const page=await box.list({prefix,limit:25,abortSignal:signal})
  assert.equal(page.hasMore,false)
  assert.equal(page.blobs[0].pathname,item)
  const source=await box.get(item,{access:'private',abortSignal:signal})
  assert.equal(source.blob.etag,page.blobs[0].etag)
  assert.equal(await new NativeResponse(source.stream).text(),object.toString())
  const digest=await storage.save(space,object,{signal})
  assert.deepEqual(await storage.load(space,digest,{signal}),object)
  await storage.activate(space,version,null,{signal})
  const read=await storage.latest(space,{signal})
  assert.equal(read.etag,etag)
  assert.deepEqual(read.bytes,version)
  await storage.activate(space,version,read.etag,{signal})
  assert.equal(requests.length,7)
  const [list,suggestion,put,download,create,pointer,swap]=requests
  assert.equal(list.url.searchParams.get('prefix'),prefix)
  assert.equal(suggestion.url.hostname,'inbox.private.blob.vercel-storage.com')
  assert.equal(suggestion.url.pathname,'/'+item)
  for(const r of [download,pointer]){
    assert.equal(r.url.hostname,'readers.private.blob.vercel-storage.com')
    assert.equal(r.url.searchParams.get('cache'),'0')
  }
  assert.equal(download.url.pathname,'/'+file+'objects/'+digest)
  assert.equal(pointer.url.pathname,'/'+file+'current')
  for(const r of [put,create,swap]){
    assert.equal(r.method,'PUT')
    assert.equal(r.headers.get('x-vercel-blob-access'),'private')
    assert.equal(r.headers.get('x-add-random-suffix'),'0')
    assert.equal(r.url.searchParams.get('pathname'),file+(r===put?'objects/'+digest:'current'))
  }
  for(const r of [put,create]){
    assert.equal(r.headers.get('x-allow-overwrite'),'0')
    assert(!r.headers.has('x-if-match'))
  }
  assert.equal(swap.headers.get('x-allow-overwrite'),'1')
  assert.equal(swap.headers.get('x-if-match'),etag)
  for(const r of [create,swap])assert.equal(r.headers.get('x-cache-control-max-age'),'0')
})
