// A single, manually selected rehearsal. No crawling, registry writes or
// network-based brand lookups. The host supplies the exact reviewed archive,
// an isolated publisher (or the protected pilot), and the readers to check.
import {DatabaseSync} from 'node:sqlite'
import {readFileSync} from 'node:fs'
import {digest} from '../bridge/client.mjs'
import {routeBatch} from '../bridge/studio.mjs'
import {publishNext,checkRelease} from '../bridge/operate.mjs'
import {execute} from '../bridge/worker.mjs'
import {activeDelivery} from '../consolidate.mjs'
import {openInbox} from '../store.mjs'
import {queueVersion} from '../queue-version.mjs'
import {setTimeout as delay} from 'node:timers/promises'

const fail=()=>{throw Error('The rehearsal does not match the reviewed edition')}

// Run the very same operations as the Worker against a disposable SQLite
// database. A batch executes in a transaction, including reads after writes.
export function temporaryBridge(){
  const local=new DatabaseSync(':memory:')
  local.exec(readFileSync(new URL('../bridge/schema.sql',import.meta.url),'utf8'))
  const db={
    prepare(text){
      const stmt=local.prepare(text)
      let values=[]
      return {bind(...args){values=args;return this},first(){return stmt.get(...values)},
        all(){return {results:stmt.all(...values)}},run(){return {meta:stmt.run(...values)}},
        exec(){return stmt.columns().length?this.all():this.run()}}
    },
    batch(rows){
      local.exec('BEGIN')
      try{const values=rows.map(s=>s.exec());local.exec('COMMIT');return values}
      catch(e){local.exec('ROLLBACK');throw e}
    }
  }
  return {close:()=>local.close(),async cloud(op,data,signal){
    signal?.throwIfAborted()
    const result=await execute(db,op,data)
    if(!result.ok)fail()
    return result.json()
  }}
}

// A snapshot in a candidate queue cannot grant permission. The caller must
// have checked all of these approvals with the owner before constructing
// this set. Every reader is independently checked again by the publisher.
export async function exerciseBoard({
  row,approvedRows,primary,directory,registryRoot,eligibility,search,geocode,
  reviewed,service,stage,release,openReaders,signal,isolated=false
}){
  if(typeof service!=='function'||typeof stage!=='function'||!row?.cards?.length||
    !approvedRows.includes(row)||approvedRows.length>25||
    new Set(approvedRows.map(r=>r.key)).size!==approvedRows.length)fail()
  const opts={directory,registryRoot,primary,signal}
  const {url,key}=row,ref=digest(url),target=digest(key)
  const approved=new Map(approvedRows.map(r=>[r.key,{url:r.url,board:r.url}]))
  let fetched=false,uploading=false
  const observe=async(op,body,s)=>{
    const value=await service(op,body,s)
    if(op==='claim'&&value.job?.target===target)stage('finding')
    if(op==='advance'&&value?.ok&&body.target===target&&!uploading&&
      ['checking','branding','mapping','indexing'].includes(body.state))stage(body.state)
    return value
  }
  signal.throwIfAborted()
  await eligibility.requireCandidates(approvedRows,signal)
  if(isolated){
    const ack=await observe('receive',{ref,digest:digest('rehearsal'),channel:'web'},signal)
    if(!ack.ok)fail()
    const inbox=openInbox(directory)
    try{inbox.submit(url,queueVersion(primary.manifest.hash,search.version))}
    finally{inbox.close()}
  }
  const plan=await routeBatch({cloud:observe,rows:[{id:ref,key,decision:'eligible',channel:'web',
    receivedAt:new Date().toISOString()}],signal})
  const job=(await observe('inspect',{target},signal)).job
  if(job?.state==='excluded')return {state:'excluded'}
  if(!['publishing','ready'].includes(job?.state)){
    const read=async(requested,candidate,{accept,onProfile})=>{
      if(fetched||requested!==url)fail()
      fetched=true
      await eligibility.requireCandidates([row],signal)
      if(!accept(row.profile))fail()
      onProfile(row.profile.name)
      return structuredClone(row)
    }
    const result=await publishNext({...opts,eligibility,search,cloud:observe,reviewed,plan,approved,
      read,geocode,release:async args=>{
        // Renewals during upload still report indexing in the remote queue.
        // Show the real boundary of publication in the local operator trace.
        uploading=true
        stage('publishing')
        return release(args)
      }})
    if(!result||result.state!=='publishing')return {state:result?.state??'paused'}
    if(isolated&&!fetched)fail()
  }
  signal.throwIfAborted()
  const active=await activeDelivery(opts)
  const index=active.readings.findIndex(item=>item.key===key&&item.url===url)
  if(!active.part||index<0||active.readings.length!==approvedRows.length||
     active.readings.some(item=>approved.get(item.key)?.board!==item.url))fail()
  stage('verifying')
  const readers=await openReaders(active.part.id,signal)
  // Reading is harmless while the replicas advance to the signed pointer.
  // Never publish again just because a reader still serves the old version.
  for(let n=0;n<16;n++){
    signal.throwIfAborted()
    const result=await checkRelease({...opts,eligibility,cloud:service,approved,readers})
    if(result.state==='ready'){
      const {proof,confirmation}=result.deliveries[index]
      if(confirmation.map.verified!==row.cards.length||proof.matches!==row.cards.length)fail()
      if(isolated){
        const receipt=await service('progress',{digest:digest('rehearsal')},signal)
        if(receipt.state!=='ready'||receipt.version!==proof.version||receipt.matches!==proof.matches)fail()
      }
      // Capture what was actually searchable before the temporary readers
      // shut down. Missing optional examples cannot erase a verified result.
      let items=[]
      if(isolated){
        try{
          const data=await (await readers[0]('/api/map?org='+proof.org,{signal})).json()
          if(data.meta?.version===proof.version&&data.matches===proof.matches)
            items=data.cards.slice(0,3).filter(c=>c.org===proof.org).map(({title,location})=>({title,location}))
        }catch{}
      }
      return {state:'ready',proof,items,uploaded:uploading}
    }
    if(isolated||result.state!=='publishing')break
    await delay(1200,null,{signal})
  }
  return {state:'paused'}
}
