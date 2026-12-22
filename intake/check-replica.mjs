// Manual rehearsal. Read a signed LOCAL edition, copy it into a disposable
// depot and exercise the real public container with no external credentials.
// Neither input depot is mutated. This never opens the intake databases.
import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import {once} from 'node:events'
import {mkdtempSync,rmSync} from 'node:fs'
import {request} from 'node:http'
import {createServer} from 'node:net'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {setTimeout as delay} from 'node:timers/promises'
import {fileURLToPath} from 'node:url'
import {createDepot} from './depot.mjs'
import {readHead,namespace,releaseKey} from '../community-release.mjs'

const env=process.env
if(env.MAP_COMMUNITY_CHANNEL!=='local'||env.MAP_COMMUNITY_TOKEN||!env.MAP_COMMUNITY_DIR||
   !env.MAP_SITE_ORIGIN||env.MAP_API_ORIGIN!==env.MAP_SITE_ORIGIN||!env.MAP_BUNDLE_FILE||
   env.MAP_COMMUNITY_SIGNING_FILE||env.MAP_INTAKE_DIR||env.VERCEL||env.AWS_LAMBDA_FUNCTION_NAME)
  throw Error('Use a prepared local replica and its verification key only')
process.umask(0o077)
const db=new DatabaseSync(env.MAP_BUNDLE_FILE,{readOnly:true})
const {key:build,version}=JSON.parse(db.prepare('select payload from info').get().payload)
db.close()
const context={channel:'local',base:env.MAP_EDITION,build}
const space=namespace(context),key=releaseKey(env.MAP_COMMUNITY_PUBLIC_KEY)
const [stamp]=version.split('-')
async function snapshot(directory){
  const store=createDepot({directory})
  const row=await store.latest(space)
  if(!row)throw Error('Missing local publication for this build')
  const pointer=row.bytes
  const head=readHead(pointer,context,key)
  const body=await store.load(space,head.digest)
  return {head,pointer,body,version:stamp+'-r'+head.id}
}
const old=env.MAP_COMMUNITY_PREVIOUS?await snapshot(env.MAP_COMMUNITY_PREVIOUS):null
const latest=await snapshot(env.MAP_COMMUNITY_DIR)
if(old)assert(old.head.sequence<latest.head.sequence&&old.head.id!==latest.head.id)
const root=mkdtempSync(join(tmpdir(),'map-replica-test-'))
const directory=join(root,'objects'),store=createDepot({directory})
async function change(pointer){
  const row=await store.latest(space)
  await store.activate(space,pointer,row?.etag??null)
}
function read(port,path='/map-version.json',expected=200){
  return new Promise((ok,fail)=>{
    const req=request({host:'127.0.0.1',port,path,agent:false,signal:AbortSignal.timeout(6000),
      headers:{host:new URL(env.MAP_SITE_ORIGIN).host,dnt:'1'}},async res=>{
      try{
        const chunks=[]
        for await(const data of res)chunks.push(data)
        assert.equal(res.statusCode,expected,path)
        if(expected!==200)return ok()
        ok(JSON.parse(Buffer.concat(chunks)))
      }catch(error){fail(error)}
    })
    req.on('error',fail).end()
  })
}

async function start({noScratch=false}={}){
  const probe=createServer().listen(0,'127.0.0.1')
  await once(probe,'listening')
  const {port}=probe.address()
  probe.close()
  await once(probe,'close')
  const config={PORT:String(port),PATH:env.PATH,MAP_COMMUNITY_CHANNEL:'local',MAP_COMMUNITY_DIR:directory,
    MAP_PUBLIC_CONTAINER:'1',MAP_SEARCH_WORKERS:'1',MAP_LOGO_LIMIT:'0',MAP_CACHE_DIR:join(root,'cache')}
  for(const name of ['MAP_SITE_ORIGIN','MAP_API_ORIGIN','MAP_EDITION','MAP_BUNDLE_FILE',
    'MAP_COMMUNITY_PUBLIC_KEY','MAP_ATLAS_DIR','MAP_ATLAS_ORIGIN']){
    if(env[name])config[name]=env[name]
  }
  // A read-only base does not need scratch space for an absent release.
  if(noScratch)config.TMPDIR=join(root,'unavailable','scratch')
  const child=spawn(process.execPath,[fileURLToPath(new URL('../community-origin.mjs',import.meta.url)),
    '--public-container','--loopback'],{env:config,stdio:['ignore','pipe','pipe']})
  let log=''
  for(const stream of [child.stdout,child.stderr])stream.on('data',data=>{log=(log+data).slice(-4096)})
  const exited=once(child,'exit')
  async function stop(){
    if(child.exitCode!==null||child.signalCode)return
    child.kill('SIGTERM')
    const timer=setTimeout(()=>child.kill('SIGKILL'),20000).unref()
    try{await exited}finally{clearTimeout(timer)}
  }
  async function waitFor(test,check){
    const until=Date.now()+65000
    while(Date.now()<until&&child.exitCode===null&&!child.signalCode){
      if(test(log))return
      if(check)await check()
      await delay(120)
    }
    throw Error('Replica did not become ready. '+log.slice(-300))
  }
  try{await waitFor(text=>text.includes('Map container ready'))}
  catch(error){await stop();throw error}
  const current=async()=> (await read(port)).version
  const confirm=async expected=>{
    const v=await read(port)
    assert.equal(v.version,expected)
    assert.deepEqual(Object.keys(v).sort(),['community','companies','entities','version'])
    if(expected===version)assert.equal(v.community,null)
    else{
      // The public receipt needs only an edition-specific directory, not
      // the private inbox. Confirm the search path another visitor uses.
      const published=expected===latest.version?latest:old
      assert.match(v.community,/^\/map-assets\/[a-f0-9]{24}-community\.json$/)
      const directory=await read(port,v.community)
      assert.deepEqual(Object.keys(directory).sort(),['companies','version'])
      assert.equal(directory.version,expected)
      assert.equal(directory.companies.length,published.head.sources)
      const {org,matches}=directory.companies[0]
      assert.match(org,/^[a-f0-9]{20}$/)
      const actual=await read(port,'/api/map?org='+org)
      assert.equal(actual.meta.version,expected)
      assert.equal(actual.matches,matches)
    }
    for(const path of ['/map-supplements/v1/current','/intake/publish.mjs','/api/v1/companies']){
      await read(port,path,404)
    }
    for(const name of ['entities','companies']){
      assert.match(v[name],/^\/map-assets\/[a-f0-9]{24}-[\w-]+\.json$/)
      await read(port,v[name])
    }
    const result=await read(port,'/api/map?q=engineer')
    assert.equal(result.meta.version,expected)
    if(expected===latest.version)assert.equal(result.meta.total,latest.head.listed)
  }
  async function reject(pointer,expected){
    log=''
    await change(pointer)
    await waitFor(text=>text.includes('Community update unavailable'),async()=>{
      assert.equal(await current(),expected)
    })
    await confirm(expected)
  }
  async function advance(from){
    await change(latest.pointer)
    const start=Date.now()
    const seen=new Set()
    await waitFor(()=>seen.has(latest.version),async()=>{
      const active=await current()
      // Only a complete snapshot may enter service during the handover.
      assert([from,latest.version].includes(active))
      seen.add(active)
    })
    await confirm(latest.version)
    return Date.now()-start
  }
  return {stop,confirm,reject,advance}
}

let reader
try{
  if(old){
    await store.save(space,old.body)
    await change(old.pointer)
  }
  reader=await start()
  const first=old?.version||version
  await reader.confirm(first)
  // Simulate an interrupted write. A signed pointer by itself is insufficient.
  await reader.reject(latest.pointer,first)
  await reader.stop()
  // An isolated cold start has no previous worker. It serves the closed
  // catalog until the object can be read and verified in a new worker.
  reader=await start()
  await reader.confirm(version)
  await reader.stop()
  reader=await start({noScratch:true})
  await reader.confirm(version)
  await reader.stop()
  reader=await start()
  await reader.confirm(version)
  await store.save(space,latest.body)
  const recoveryMs=await reader.advance(version)
  await reader.reject(Buffer.from('{}'),latest.version)
  if(old)await reader.reject(old.pointer,latest.version)
  await reader.stop()
  await change(latest.pointer)
  reader=await start()
  await reader.confirm(latest.version)
  console.log(JSON.stringify({ok:true,missingObject:true,coldFallback:true,noScratch:true,recoveryMs,
    invalidPointer:true,replayChecked:!!old,restarted:true,listed:latest.head.listed}))
}finally{
  await reader?.stop()
  rmSync(root,{force:true,recursive:true})
}
