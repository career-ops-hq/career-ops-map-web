// Exercise the publisher and an independent reader against a temporary depot.
// The payload is opaque here. No origin, catalog or persistent key is needed.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {generateKeyPairSync,sign} from 'node:crypto'
import {mkdtempSync,readdirSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {gzipSync} from 'node:zlib'
import {publishBytes} from '../intake/publish.mjs'
import {checksum,inspectHead,namespace,readHead,releaseKey,releaseStore} from '../community-release.mjs'

const context={channel:'local',base:'a'.repeat(24),build:'b'.repeat(64)}
const space=namespace(context)
const first={id:'1'.repeat(24),listed:13,sources:1,history:[],bytes:gzipSync('A')}
const second={id:'2'.repeat(24),listed:15,sources:2,history:[{id:first.id,listed:first.listed}],bytes:gzipSync('A+B')}
const invalid=/Unexpected community release/
const stale=/Unrelated or stale community edition/

function fixture(t){
  const directory=mkdtempSync(join(tmpdir(),'map-publish-test-'))
  t.after(()=>rmSync(directory,{recursive:true,force:true}))
  const env={MAP_COMMUNITY_CHANNEL:context.channel,MAP_COMMUNITY_DIR:directory}
  const {privateKey,publicKey}=generateKeyPairSync('ed25519')
  const key=releaseKey(publicKey.export({type:'spki',format:'der'}).toString('base64'))
  const check=t.mock.fn(async (bytes,head)=>{
    assert.equal(bytes.length,head.size)
    assert.equal(checksum(bytes),head.digest)
  })
  const writer={store:releaseStore(env),context,privateKey,check,apply:true}
  const reader={store:releaseStore(env),context,key}
  return {writer,reader,directory}
}

function header({id,listed,sources,bytes},sequence){
  return {format:1,namespace:space,base:context.base,build:context.build,sequence,id,listed,sources,
    size:bytes.length,digest:checksum(bytes)}
}

async function active(reader,release,sequence,previous){
  const row=await inspectHead({...reader,previous})
  assert.deepEqual(row.head,header(release,sequence))
  assert.deepEqual(await reader.store.load(row.head.namespace,row.head.digest),release.bytes)
  return row
}

test('a dry run checks an append and an artwork refresh rejects it without writing',async t=>{
  const {writer,reader}=fixture(t)
  await publishBytes({...writer,...first})
  const before=await active(reader,first,1)
  const save=t.mock.method(writer.store,'save'),activate=t.mock.method(writer.store,'activate')
  const check=t.mock.fn()
  for(const apply of [false,true]){
    await assert.rejects(publishBytes({...writer,...second,refresh:true,apply,check}),stale)
  }
  const plan=await publishBytes({...writer,...second,apply:false,check})
  assert.deepEqual(plan,{...header(second,2),status:'ready'})
  assert.equal(check.mock.callCount(),1)
  assert.deepEqual(check.mock.calls[0].arguments,[second.bytes,header(second,2)])
  assert.equal(save.mock.callCount(),0)
  assert.equal(activate.mock.callCount(),0)
  assert.deepEqual(await active(reader,first,1),before)
  await assert.rejects(reader.store.load(space,plan.digest),/Object not found/)
})

test('the first dry run and a rejected artwork refresh leave an empty local depot untouched',async t=>{
  const {writer,directory}=fixture(t)
  const before=readdirSync(directory,{recursive:true})
  const save=t.mock.method(writer.store,'save'),activate=t.mock.method(writer.store,'activate')
  for(const apply of [false,true]){
    await assert.rejects(publishBytes({...writer,...first,refresh:true,apply}),stale)
  }
  const plan=await publishBytes({...writer,...first,apply:undefined})
  assert.deepEqual(plan,{...header(first,1),status:'ready'})
  assert.equal(writer.check.mock.callCount(),1)
  assert.equal(save.mock.callCount(),0)
  assert.equal(activate.mock.callCount(),0)
  // Reading a missing head must not bootstrap the writable SQLite store.
  assert.deepEqual(readdirSync(directory,{recursive:true}),before)
})

test('only a verified read-back becomes visible and an identical retry keeps its ETag',async t=>{
  const {writer,reader}=fixture(t)
  const {store}=writer
  const save=t.mock.method(store,'save'),activate=t.mock.method(store,'activate')
  const load=t.mock.method(store,'load')
  const check=t.mock.fn(async (bytes,head)=>{
    assert.equal(save.mock.callCount(),1)
    assert.equal(load.mock.callCount(),1)
    assert.deepEqual(load.mock.calls[0].arguments.slice(0,2),[space,head.digest])
    assert.deepEqual(bytes,first.bytes)
    assert.deepEqual(head,header(first,1))
    assert.equal(activate.mock.callCount(),0)
    assert.equal(await inspectHead(reader),null)
  })
  const published=await publishBytes({...writer,...first,check})
  assert.equal(check.mock.callCount(),1)
  assert.deepEqual(published,{...header(first,1),status:'published'})
  const current=await active(reader,first,1)
  assert.deepEqual(await publishBytes({...writer,...first}),{...current.head,status:'current'})
  assert.deepEqual(await active(reader,first,1,current.head),current)
  assert.equal(save.mock.callCount(),1)
  assert.equal(activate.mock.callCount(),1)
  assert.equal(load.mock.callCount(),2)
  assert.equal(writer.check.mock.callCount(),1)
  for(const refresh of [false,true]){
    await assert.rejects(publishBytes({...writer,...first,listed:first.listed+1,refresh}),/Inconsistent release/)
  }
})

for(const operation of ['save','activate']){
  test('retry after losing the '+operation+' reply recovers exactly one new revision',async t=>{
    const {writer,reader}=fixture(t)
    await publishBytes({...writer,...first})
    const old=await active(reader,first,1)
    const {store}=writer
    const activate=t.mock.method(store,'activate')
    const interrupted={...store,async [operation](...args){
      await store[operation](...args)
      throw Error('Reply lost after commit')
    }}
    await assert.rejects(publishBytes({...writer,...second,store:interrupted}),/Reply lost after commit/)
    const committed=operation==='activate'
    const observed=committed?await active(reader,second,2,old.head):await active(reader,first,1)
    if(!committed)assert.deepEqual(observed,old)
    const retry=await publishBytes({...writer,...second})
    assert.deepEqual(retry,{...header(second,2),status:committed?'current':'published'})
    const current=await active(reader,second,2,old.head)
    if(committed)assert.deepEqual(current,observed)
    assert.equal(activate.mock.callCount(),1)
    assert.deepEqual(await reader.store.load(space,old.head.digest),first.bytes)
  })
}

test('two publishers starting from one ETag cannot both activate a successor',async t=>{
  const {writer,reader}=fixture(t)
  await publishBytes({...writer,...first})
  const old=await active(reader,first,1)
  const sibling={...second,id:'3'.repeat(24),bytes:gzipSync('A+C')}
  // Commit a competing upload in the gap between validation and activation.
  // Both writers have now read the same parent, without relying on timers.
  let losingPointer
  const paused={...writer.store,async activate(name,bytes,expected,options){
    assert.equal(expected,old.etag)
    losingPointer=bytes
    assert.equal((await publishBytes({...writer,...second})).status,'published')
    return writer.store.activate(name,bytes,expected,options)
  }}
  await assert.rejects(publishBytes({...writer,...sibling,store:paused}),{code:'PRECONDITION_FAILED'})
  const winner=await active(reader,second,2,old.head)
  await assert.rejects(publishBytes({...writer,...sibling}),stale)
  assert.deepEqual(await active(reader,second,2),winner)
  // Even a validly signed sibling at the same sequence is not an update.
  const rival=readHead(losingPointer,context,reader.key)
  assert.deepEqual(rival,header(sibling,2))
  await assert.rejects(inspectHead({...reader,previous:rival}),invalid)
})

test('corrupt transport bytes and failed candidate checks leave the last release readable',async t=>{
  const {writer,reader}=fixture(t)
  await publishBytes({...writer,...first})
  const old=await active(reader,first,1)
  const activate=t.mock.method(writer.store,'activate')
  const wrongDigest={...writer.store,save:async()=>old.head.digest}
  await assert.rejects(publishBytes({...writer,...second,store:wrongDigest}),/Release write mismatch/)
  const corrupt={...writer.store,async load(...args){
    const bytes=await writer.store.load(...args)
    bytes[0]^=1
    return bytes
  }}
  await assert.rejects(publishBytes({...writer,...second,store:corrupt}),/Release read-back mismatch/)
  await assert.rejects(publishBytes({...writer,...first,store:corrupt}),/Invalid active release/)
  assert.equal(writer.check.mock.callCount(),1)
  await assert.rejects(publishBytes({...writer,...second,check:async()=>{throw Error('Candidate failed')}}),
    /Candidate failed/)
  assert.equal(activate.mock.callCount(),0)
  assert.deepEqual(await active(reader,first,1),old)
  assert.equal((await publishBytes({...writer,...second})).status,'published')
  await active(reader,second,2,old.head)
})

test('signed heads bind the release to the publisher, channel, base and site build',async t=>{
  const {writer,reader}=fixture(t)
  await publishBytes({...writer,...first})
  const {bytes}=await reader.store.latest(space)
  const {body,signature}=JSON.parse(bytes)
  assert.deepEqual(readHead(bytes,context,reader.key),header(first,1))
  const unrelated=generateKeyPairSync('ed25519')
  assert.throws(()=>readHead(bytes,context,unrelated.publicKey),invalid)
  await assert.rejects(publishBytes({...writer,...second,privateKey:unrelated.privateKey}),invalid)
  const changed=JSON.stringify({...JSON.parse(body),sequence:2})
  assert.throws(()=>readHead(Buffer.from(JSON.stringify({body:changed,signature})),context,reader.key),invalid)
  for(const other of [{channel:'preview'},{channel:'production'},{base:'c'.repeat(24)},{build:'d'.repeat(64)}]){
    const target={...context,...other}
    assert.equal(await inspectHead({...reader,context:target}),null)
    assert.throws(()=>readHead(bytes,target,reader.key),invalid)
  }
  await active(reader,first,1)
})

test('even correctly signed malformed headers are rejected before object access',t=>{
  const {writer,reader}=fixture(t)
  for(const change of [{format:2},{base:'c'.repeat(24)},{build:'d'.repeat(64)},{id:context.base},
    {sequence:0},{size:0},{size:32*1024*1024+1},
    {digest:'broken'},{listed:-1},{sources:0},{namespace:'e'.repeat(24)}]){
    const body=JSON.stringify({...header(first,1),...change})
    const signature=sign(null,Buffer.from(body),writer.privateKey).toString('base64')
    assert.throws(()=>readHead(Buffer.from(JSON.stringify({body,signature})),context,reader.key),invalid)
  }
})

test('a replica rejects a missing or rolled-back head, and the publisher requires exact ancestry',async t=>{
  const {writer,reader}=fixture(t)
  await publishBytes({...writer,...first})
  const previous=await reader.store.latest(space)
  for(const history of [[],[{id:first.id,listed:first.listed-1}],[{id:'4'.repeat(24),listed:first.listed}]]){
    await assert.rejects(publishBytes({...writer,...second,history}),stale)
  }
  await publishBytes({...writer,...second})
  const current=await active(reader,second,2)
  await assert.rejects(publishBytes({...writer,...first,refresh:true}),stale)
  for(const row of [previous,null]){
    const store={latest:async()=>row}
    await assert.rejects(inspectHead({...reader,store,previous:current.head}),invalid)
  }
  assert.deepEqual(await active(reader,second,2),current)
})

test('replacing artwork requires explicit refresh and keeps the edition and counts fixed',async t=>{
  const {writer,reader}=fixture(t)
  await publishBytes({...writer,...first})
  const before=await active(reader,first,1)
  const artwork={...first,bytes:gzipSync('A with new artwork')}
  await assert.rejects(publishBytes({...writer,...artwork}),stale)
  for(const change of [{listed:first.listed+1},{sources:2},{id:second.id}]){
    await assert.rejects(publishBytes({...writer,...artwork,...change,refresh:true}),stale)
  }
  assert.deepEqual(await active(reader,first,1),before)
  const update={...writer,...artwork,refresh:true}
  assert.deepEqual(await publishBytes({...update,apply:false}),{...header(artwork,2),status:'ready'})
  assert.deepEqual(await publishBytes(update),{...header(artwork,2),status:'published'})
  const refreshed=await active(reader,artwork,2,before.head)
  assert.notEqual(refreshed.etag,before.etag)
  assert.deepEqual(await publishBytes(update),{...refreshed.head,status:'current'})
  assert.deepEqual(await active(reader,artwork,2),refreshed)
  assert.deepEqual(await reader.store.load(space,before.head.digest),first.bytes)
})

test('a transfer that exceeds the warm replica budget never replaces the current edition',async t=>{
  const {writer,reader}=fixture(t)
  await publishBytes({...writer,...first})
  const before=await active(reader,first,1)
  const controller=new AbortController()
  const timer=t.mock.method(AbortSignal,'timeout',ms=>{
    assert.equal(ms,15000)
    return controller.signal
  })
  const slow={...writer.store,async load(...args){
    const value=await writer.store.load(...args)
    // An SDK may fulfill even after cancellation. Check time again
    // after the full read to avoid activating an unusable object.
    controller.abort(Error('Replica read exceeded budget'))
    return value
  }}
  await assert.rejects(publishBytes({...writer,...second,store:slow}),/Replica read exceeded budget/)
  assert(timer.mock.callCount()>0)
  assert.deepEqual(await active(reader,first,1),before)
})

test('a reviewed change may reduce the count only with a verified link history to the active head',async t=>{
  const {writer,reader}=fixture(t)
  const change={...first,id:'3'.repeat(24),bytes:gzipSync('updated'),listed:12,
    links:[{id:first.id,listed:first.listed,targets:[0,11,12]}]}
  await assert.rejects(publishBytes({...writer,...change,replace:first.id}),/Expected the published/)
  await publishBytes({...writer,...first})
  await assert.rejects(publishBytes({...writer,...change}),stale)
  await assert.rejects(publishBytes({...writer,...change,replace:second.id}),stale)
  await assert.rejects(publishBytes({...writer,...change,links:[],replace:first.id}),stale)
  await assert.rejects(publishBytes({...writer,...change,replace:first.id,refresh:true}),/Expected the published/)
  const selected={...writer,...change,replace:first.id}
  assert.equal((await publishBytes({...selected,apply:false})).status,'ready')
  await active(reader,first,1)
  assert.equal((await publishBytes(selected)).status,'published')
  assert.equal((await publishBytes(selected)).status,'current')
  await assert.rejects(publishBytes({...writer,...second}),stale)
  await active(reader,change,2)
})

test('a late Studio withdrawal leaves the last signed pointer intact after a cold verification',async t=>{
  const {writer,reader}=fixture(t)
  await publishBytes({...writer,...first})
  const before=await active(reader,first,1)
  const activate=t.mock.method(writer.store,'activate')
  const beforeActivate=t.mock.fn(async id=>{
    assert.equal(id,second.id)
    assert.equal(writer.check.mock.callCount(),2)
    throw Error('Reservation expired')
  })
  await assert.rejects(publishBytes({...writer,...second,beforeActivate}),/Reservation expired/)
  assert.equal(activate.mock.callCount(),0)
  assert.equal(beforeActivate.mock.callCount(),1)
  assert.equal((await active(reader,first,1)).etag,before.etag)
  await publishBytes({...writer,...second})
  await active(reader,second,2)
})
