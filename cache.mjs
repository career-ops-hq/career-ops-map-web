// Separate budgets for compute, persisted public images and private response bytes.
// During a release two origin processes can briefly share the poster directory.
import {lru} from './lru.mjs'
import {mkdirSync,readFileSync,readdirSync,statSync,unlinkSync} from 'node:fs'
import {atomic,digest} from './artifacts.mjs'

// Negotiate compressed bytes for textual responses. Prefer Brotli only
// when the offline bundle has it and the client explicitly accepts it.
// A wildcard alone must not trigger Brotli on older proxy stacks.
export function responseCoding(header='',brotli=false){
  let br=0,gzip=0,identity=0
  for(const token of header.split(',')){
    const [encoding,quality]=token.trim().toLowerCase().split(/\s*;\s*q\s*=\s*/)
    const q=quality===undefined?1:Number(quality)
    if(!(q>=0&&q<=1))continue
    if(encoding==='br'&&brotli)br=q
    if(encoding==='gzip')gzip=q
    if(encoding==='identity')identity=q
  }
  if(identity>Math.max(br,gzip))return ''
  return br&&br>=gzip?'br':gzip?'gzip':''
}

// A token bucket per client. The size cap also covers rotating addresses.
export function quota(capacity,perMinute){
  const clients=new Map()
  return (key,weight=1)=>{
    const now=Date.now()
    const old=clients.get(key)
    const left=old?Math.min(capacity,old.left+Math.max(0,now-old.at)*perMinute/60000):capacity
    // Report the time needed to replenish this request's tokens. A retry
    // still competes with other traffic and isn't a reservation.
    if(left<weight){
      const retryAfter=perMinute?Math.max(1,Math.ceil((weight-left)*60/perMinute)):10
      throw Object.assign(Error('Slow down'),{status:429,retryAfter})
    }
    if(clients.size>=4096&&!old)clients.delete(clients.keys().next().value)
    clients.set(key,{left:left-weight,at:now})
  }
}

// Keep the per-visitor ceiling independent from the total compute budget.
// The latter is local to one origin process. Size it from measured capacity
// and leave headroom for posters, autocomplete and related-job lookups.
export function workBudget(env=process.env){
  const burst=Number(env.MAP_GLOBAL_BURST??150)
  const rate=Number(env.MAP_GLOBAL_PER_MINUTE??180)
  if(!Number.isSafeInteger(burst)||burst<5||!Number.isSafeInteger(rate)||rate<1)
    throw Error('Use an integer MAP_GLOBAL_BURST >= 5 and MAP_GLOBAL_PER_MINUTE >= 1')
  const limit=quota(burst,rate)
  return {visit:quota(40,40),work:weight=>limit('all',weight)}
}

// Shared posters alone are persisted. Rebuild the age-ordered index at startup so
// the disk limit still applies after restarting the origin.
export function posters(dir,revision,limit=128*1024*1024){
  const pending=new Map(),files=new Map()
  const lifetime=7*86400000
  let size=0
  mkdirSync(dir,{recursive:true})
  function reconcile(){
    // Reconcile on writes only. Other revisions use different filenames.
    // Stat only previously unseen images, tolerating concurrent eviction.
    const list=[]
    for(const name of readdirSync(dir)){
      if(!/^[a-f0-9]{24}\.png$/.test(name))continue
      const info=files.get(name)??statSync(dir+'/'+name,{throwIfNoEntry:false})
      if(info)list.push({name,size:info.size,mtimeMs:info.mtimeMs})
    }
    list.sort((a,b)=>a.mtimeMs-b.mtimeMs||a.name.localeCompare(b.name))
    files.clear()
    size=0
    for(const entry of list){files.set(entry.name,entry);size+=entry.size}
  }
  reconcile()
  function trim(){
    for(const [name,entry] of files){
      if(size<=limit&&Date.now()-entry.mtimeMs<lifetime)break
      try{unlinkSync(dir+'/'+name)}catch(e){if(e.code!=='ENOENT')throw e}
      files.delete(name)
      size-=entry.size
    }
  }
  trim()
  // Join an existing render before checking capacity. A burst of crawlers asking for
  // the same image should occupy just one of the four slots.
  return async (key,render)=>{
    const name=digest(revision+'\n'+key)+'.png'
    const path=dir+'/'+name
    trim()
    if(files.has(name)){
      try{return {bytes:readFileSync(path),status:'HIT'}}
      catch(e){
        if(e.code!=='ENOENT')throw e
        size-=files.get(name).size
        files.delete(name)
      }
    }
    if(pending.has(name))return {bytes:await pending.get(name),status:'JOIN'}
    if(pending.size>=4)throw Object.assign(Error('Renderer busy'),{status:429})
    const work=Promise.resolve().then(render).then(bytes=>{
      atomic(path,bytes)
      files.delete(name)
      reconcile()
      trim()
      return bytes
    }).finally(()=>pending.delete(name))
    pending.set(name,work)
    return {bytes:await work,status:'MISS'}
  }
}

// Cache only successful response bytes in RAM. Independent callers can join an
// outstanding read without cancelling it when a single browser navigates away.
export function responseCache(limit,bytes,observe,onEncode){
  const cache=lru(limit,bytes),pending=new Map()
  return async function read(key,res,create){
    const value=cache.get(key)
    if(value){
      observe?.('hit')
      return value
    }
    let task=pending.get(key)
    observe?.(task?'join':'miss')
    if(!task){
      const clients=new Set()
      const cancelled=()=>[...clients].every(client=>client.destroyed)
      const promise=Promise.resolve().then(()=>create(cancelled)).then(result=>{
        const body=Buffer.isBuffer(result)?result:Buffer.from(JSON.stringify(result))
        // A server-side counter can associate the numerical result size with
        // these exact bytes, without reparsing every cache hit or join.
        onEncode?.(body,result)
        return cache.put(key,body,body.byteLength)
      }).finally(()=>pending.delete(key))
      task={clients,promise}
      pending.set(key,task)
    }
    task.clients.add(res)
    return task.promise
  }
}
