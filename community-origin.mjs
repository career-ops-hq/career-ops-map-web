// Optional entry point for public containers. The ordinary origin keeps
// its exact launch path when no community channel is configured. A replica
// never needs the publisher's inbox, registry checkout or signing key.
import cluster from 'node:cluster'
import {DatabaseSync} from 'node:sqlite'
import {mkdtempSync,readFileSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {edition,pinCommunity} from './map-edition.mjs'
import {releaseKey,releaseStore,inspectHead,namespace,transferSignal,unpack} from './community-release.mjs'

const env=process.env
function context(){
  if(!process.argv.includes('--public-container')||env.MAP_PUBLIC_CONTAINER!=='1'||!env.MAP_BUNDLE_FILE||
     env.MAP_COMMUNITY_SIGNING_FILE||env.MAP_COMMUNITY_PUBLISHER||env.MAP_INTAKE_DIR||
     env.MAP_INTAKE_SOURCE_TOKEN||env.MAP_PRIVATE_EDITION_ROOT)
    throw Error('Use an isolated, read-only community origin')
  const db=new DatabaseSync(env.MAP_BUNDLE_FILE,{readOnly:true})
  try{
    const {build}=db.prepare("select json_extract(payload,'$.key') build from info").get()
    const value={channel:env.MAP_COMMUNITY_CHANNEL,base:env.MAP_EDITION,build}
    namespace(value)
    return value
  }finally{db.close()}
}

async function serve({head,bytes,root},checkOnly=false){
  if(head){
    const data=unpack(bytes,head,edition(env.MAP_EDITION),root)
    pinCommunity(data)
  }
  process.argv.push('--in-process')
  const {createMapServer,verifyCommunitySearch}=await import('./server.mjs')
  if(head)await verifyCommunitySearch()
  if(checkOnly)return
  const server=createMapServer()
  let last=Date.now()
  // One metadata read per active replica per interval at most, regardless
  // of the number of users, asset downloads or typed search characters.
  // An idle container has no polling loop. The serving worker does no I/O
  // for this check beyond a small IPC message, after the response.
  const loopback=process.argv.includes('--loopback')
  const interval=loopback&&env.MAP_COMMUNITY_CHANNEL==='local'?1200:
    loopback&&env.MAP_COMMUNITY_CHANNEL==='preview'?8000:120000
  server.on('request',(req,res)=>{
    const now=Date.now()
    // A publisher probes this fixed URL for a few seconds after a write.
    // Throttle even that path per replica, with the same last-read clock.
    // Regular visits and autocomplete keep the two-minute budget.
    const live=env.MAP_COMMUNITY_CHANNEL==='production'&&env.MAP_INTAKE_RECEIPTS==='1'
    const probe=live&&req.method==='GET'&&req.url==='/map-version.json?sync=1'
    const query=live&&/^\/api\/map(?:[?]|$)/.test(req.url)
    if(now-last<(probe||query?8000:interval))return
    const relevant=req.method==='POST'?['/api/map','/api/places'].includes(req.url):
      req.method==='GET'&&/^\/(?:api\/(?:map|places)(?:[?]|$)|map(?:[/#?]|-version\.json|$))/.test(req.url)
    if(!relevant)return
    // Reserve the interval on completion. An abandoned request must not
    // suppress later traffic, nor can two slow replies spend it twice.
    res.once('finish',()=>{
      const finished=Date.now()
      // A newly published snapshot may reach the client before this
      // replica. Only a version mismatch shares the publisher's shorter
      // cooldown. Successful searches keep the regular read budget.
      const spacing=probe||(query&&res.statusCode===410)?8000:interval
      if(!process.connected||finished-last<spacing)return
      last=finished
      process.send({check:true})
    })
  })
  server.listen(Number(env.PORT||80),loopback?'127.0.0.1':'0.0.0.0')
  process.once('disconnect',()=>server.close(async()=>{
    try{await server.flushCounts?.()}finally{process.exit(0)}
  }))
}

async function supervise(){
  const target=context(),key=releaseKey(env.MAP_COMMUNITY_PUBLIC_KEY),store=releaseStore(env)
  // cluster.fork inherits the current environment. Only this small
  // supervisor contacts storage. Never pass the transport token to workers.
  delete env.MAP_COMMUNITY_TOKEN
  delete env.MAP_COMMUNITY_DIR
  cluster.setupPrimary({serialization:'advanced'})
  let current,warming,stopped=false,reading=false
  function retire(item){
    if(!item||item.worker.isDead())return
    if(item.worker.isConnected())item.worker.disconnect()
    setTimeout(()=>{if(!item.worker.isDead())item.worker.kill('SIGKILL')},15000).unref()
  }
  function stop(){
    stopped=true
    retire(warming)
    retire(current)
  }
  process.once('SIGINT',stop)
  process.once('SIGTERM',stop)
  function prepare(head,bytes){
    // The pinned catalog stays usable even if no extraction directory
    // can be created for incoming releases.
    const root=head?mkdtempSync(join(tmpdir(),'map-reader-')):null
    const worker=cluster.fork()
    const item={head,worker}
    warming=item
    const timeout=setTimeout(()=>worker.kill('SIGTERM'),60000).unref()
    worker.once('online',()=>{if(!stopped)worker.send({head,bytes,root})})
    worker.once('listening',()=>{
      clearTimeout(timeout)
      if(stopped)return retire(item)
      const previous=current
      current=item
      warming=null
      console.log('Map container ready',head?'community revision '+head.sequence:'closed edition')
      retire(previous)
    })
    worker.on('message',message=>{
      if(!stopped&&current===item&&message?.check)void refresh()
    })
    worker.once('exit',()=>{
      clearTimeout(timeout)
      if(root)rmSync(root,{force:true,recursive:true})
      if(stopped)return
      if(warming===item){
        warming=null
        if(current)return
        if(head)return prepare(null)
      }
      if(current===item&&warming){current=null;return}
      if(current===item||!current){
        // A broken baseline must not create a fork loop. Let the platform
        // restart the container according to its own lifecycle policy.
        process.exitCode=1
        stop()
      }
    })
  }
  async function refresh(){
    if(reading||warming||stopped)return
    reading=true
    try{
      const signal=transferSignal(undefined,!current)
      const latest=await inspectHead({store,context:target,key,signal,previous:current?.head})
      if(stopped)return
      if(!latest){if(!current)prepare(null);return}
      const {head}=latest
      if(current?.head?.digest===head.digest){
        // Reverting an artwork change may reuse previous bytes. Keep the
        // newest sequence even though the worker need not restart.
        const old=current.head
        if(old.id!==head.id||old.listed!==head.listed||old.sources!==head.sources||old.size!==head.size)
          throw Error('Inconsistent release metadata')
        current.head=head
        return
      }
      const bytes=await store.load(head.namespace,head.digest,{signal})
      signal.throwIfAborted()
      if(!stopped)prepare(head,bytes)
    }catch{
      console.error('Community update unavailable. Keeping the last verified edition.')
      if(!current&&!stopped)prepare(null)
    }finally{reading=false}
  }
  await refresh()
}

if(!env.MAP_COMMUNITY_CHANNEL){
  await import('./server.mjs')
}else if(process.argv.includes('--verify-release')&&cluster.isPrimary){
  // Run a fresh worker and real searches before the publisher activates a
  // pointer. This local command has no server socket or access to a depot.
  const root=mkdtempSync(join(tmpdir(),'map-verify-'))
  let ok=false
  try{
    const target=context(),file=process.argv.at(-1)
    const head=JSON.parse(readFileSync(file+'.json'))
    if(head.namespace!==namespace(target))throw Error('Incorrect release target')
    await serve({head,root,bytes:readFileSync(file)},true)
    ok=true
  }catch(error){console.error(error.message)}
  finally{rmSync(root,{recursive:true,force:true})}
  process.exit(ok?0:1)
}else if(cluster.isPrimary){
  process.umask(0o077)
  await supervise()
}else{
  process.once('message',packet=>serve(packet).catch(error=>{
    console.error('Map reader rejected edition',error.message)
    process.exit(1)
  }))
}
