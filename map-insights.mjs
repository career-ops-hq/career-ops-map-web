// Write-only demand counters for the long-lived search origin. The public
// repository contains the protocol and reader. Only the operator's offline
// machine holds the decryption key. Never send a request object to this module.
import {createPublicKey,createHash} from 'node:crypto'
import {constants as fs,lstatSync,realpathSync} from 'node:fs'
import {open} from 'node:fs/promises'
import {join} from 'node:path'
import {safeLabel} from './search-demand.mjs'

export const groupSize=5
export const demandType='map-demand-v2'
export const axes=['total','role','country','market','city','employer','skill','mode','coverage','latency']
const fixed={
  total:['all'],mode:['any','remote','hybrid','both'],coverage:['other'],
  latency:['<100','100–299','300–999','1000+']
}
const measure=ms=>fixed.latency[ms<100?0:ms<300?1:ms<1000?2:3]
const validCategory=(axis,label)=>axes.includes(axis)&&safeLabel(label)&&
  (!fixed[axis]||fixed[axis].includes(label))&&
  (axis!=='country'||/^[A-Z]{2}$/.test(label))
const grouped=n=>Number.isSafeInteger(n)&&n>=0&&n%groupSize===0
// One private object can carry many labels, without a write per search.
// Bound both encryption work and the maximum size accepted by the reader.
const maxRows=1024

// Weeks start on Monday in UTC. Neither an exact time nor a visit order is
// part of the stored data. The reader rejects unexpected or partial groups.
export function weekOf(ms){
  const date=new Date(ms)
  date.setUTCDate(date.getUTCDate()-(date.getUTCDay()+6)%7)
  return date.toISOString().slice(0,10)
}
export function validBlock(block){
  const {week,rows}=block||{}
  return block?.version===2&&typeof week==='string'&&/^\d{4}-\d\d-\d\d$/.test(week)&&
    Number.isFinite(Date.parse(week))&&weekOf(week)===week&&
    Array.isArray(rows)&&rows.length>0&&rows.length<=maxRows&&rows.every(row=>{
      if(!Array.isArray(row)||row.length!==4)return false
      const [axis,label,found,empty]=row
      return validCategory(axis,label)&&grouped(found)&&grouped(empty)&&found+empty>0
    })
}

// Only the origin calls observe(), after a successful response. Canonical
// labels come from searchDimensions(). Different axes are separate counters,
// so a role and an employer cannot turn into a record of someone's query.
// A success and a zero must *each* reach the threshold, even for the totals.
export function usageCounters({emit,interval=60000,now=Date.now,limit=32768}={}){
  if(typeof emit!=='function')throw Error('Provide an explicit destination for counts')
  const counts=new Map()
  let week,timer,ready=false,writing=Promise.resolve(),warned=false
  function increment(axis,label,column){
    if(!validCategory(axis,label))return
    const id=axis+'\n'+label
    let row=counts.get(id)
    if(!row){
      // Bound the cardinality cost of a long tail, keeping headroom for
      // the finite total, result time, coverage and mode buckets.
      if(counts.size>=limit&&!fixed[axis])return
      counts.set(id,row=[axis,label,0,0])
    }
    if(++row[column]%groupSize===0)ready=true
  }
  function observe(labels,matches,elapsed){
    if(!Number.isSafeInteger(matches)||matches<0||!Number.isFinite(elapsed)||elapsed<0)return
    const today=weekOf(now())
    if(week!==today){
      // Take completed groups before resetting. Small remainders stay in RAM
      // only and must not carry over to another week.
      if(week)flush()
      counts.clear()
      week=today
    }
    const column=matches===0?3:2
    increment('total','all',column)
    increment('latency',measure(elapsed),column)
    for(const [axis,label] of labels){
      if(axis!=='total'&&axis!=='latency')increment(axis,label,column)
    }
    if(ready&&interval>0&&!timer){
      timer=setTimeout(flush,interval)
      timer.unref?.()
    }
  }

  function flush(){
    clearTimeout(timer)
    timer=undefined
    if(!ready)return writing
    ready=false
    const rows=[],period=week
    for(const row of counts.values()){
      const found=row[2]-row[2]%groupSize,empty=row[3]-row[3]%groupSize
      if(!found&&!empty)continue
      rows.push([row[0],row[1],found,empty])
      row[2]-=found
      row[3]-=empty
    }
    // Snapshot synchronously, then encrypt and write off the request path.
    // Sorting removes insertion order. A failed sink never falls back to
    // plaintext, includes a label in an error or delays the next search.
    rows.sort(([a,b],[c,d])=>a.localeCompare(c)||b.localeCompare(d))
    writing=writing.then(async()=>{
      for(let i=0;i<rows.length;i+=maxRows){
        const block={version:2,week:period,rows:rows.slice(i,i+maxRows)}
        try{await emit(block)}catch{
          if(!warned)console.warn('Private search counts could not be saved. Check the encrypted destination.')
          warned=true
        }
      }
    })
    return writing
  }
  return {observe,flush}
}

// Local and self-hosted origins may append ciphertext to a protected spool.
// Reject symlinks, shared permissions and non-regular files. Open append-only
// so concurrent origins can share a directory without rewriting each other.
export function privateSpool(directory){
  const owner=info=>!(info.mode&0o077)&&(!process.getuid||info.uid===process.getuid())
  const info=lstatSync(directory)
  if(!info.isDirectory()||!owner(info))throw Error('Use an owner-only spool directory (0700)')
  const dir=realpathSync(directory)
  return async(line,week)=>{
    if(!/^\d{4}-\d\d-\d\d$/.test(week))throw Error('Invalid period')
    const file=await open(join(dir,week+'.ndjson'),fs.O_CREAT|fs.O_WRONLY|fs.O_APPEND|fs.O_NOFOLLOW|fs.O_NONBLOCK,0o600)
    try{
      const info=await file.stat()
      if(!info.isFile()||info.nlink!==1||!owner(info))throw Error('Use a private spool file (0600)')
      await file.writeFile(line+'\n')
    }finally{await file.close()}
  }
}

// A key change starts a separate prefix. The offline reader uses the same
// address, avoiding retries against batches encrypted for another key.
export const checksum=bytes=>createHash('sha256').update(bytes).digest('hex')
export const demandPrefix=recipient=>'demand/v2/'+checksum(recipient).slice(0,24)+'/'
export const retentionDays=90

// The storage token belongs to the project. Even a storage administrator
// can only download ciphertext. A deterministic path makes a retry of the
// same sealed bytes idempotent. No overwrite of earlier batches.
export function privateBlob(recipient,token){
  if(!token)throw Error('Missing private storage credentials')
  const prefix=demandPrefix(recipient)
  return async(line,week)=>{
    const {put}=await import('@vercel/blob')
    const path=prefix+week+'/'+checksum(line)+'.jwe'
    await put(path,line,{access:'private',token,contentType:'application/octet-stream',
      addRandomSuffix:false,allowOverwrite:false,ttlDays:retentionDays,abortSignal:AbortSignal.timeout(10000)})
  }
}

// Import a canonical public P-256 SPKI. A missing key or destination disables
// collection. Never downgrade to writing metrics to standard output.
export function encryptedCounters({recipient,directory,write,interval,now,storage,token}={}){
  if(typeof recipient!=='string'||!recipient||recipient.length>256)return null
  let key,sink
  try{
    key=createPublicKey({type:'spki',format:'der',key:Buffer.from(recipient,'base64url')})
    if(key.asymmetricKeyType!=='ec'||key.asymmetricKeyDetails.namedCurve!=='prime256v1'||
      key.export({type:'spki',format:'der'}).toString('base64url')!==recipient)return null
    if(write)sink=write // injected destination for isolated protocol checks
    else if(storage==='blob'&&!directory)sink=privateBlob(recipient,token)
    else if(!storage&&directory)sink=privateSpool(directory)
    else return null
  }catch{return null}
  async function emit(block){
    if(!validBlock(block))throw Error('Invalid group')
    const {CompactEncrypt}=await import('jose')
    const serialized=Buffer.from(JSON.stringify(block))
    // Pad the encrypted payload so the log size doesn't disclose the exact
    // length of a profession, city or company in a one-category batch.
    const padded=Buffer.alloc(Math.ceil(serialized.length/512)*512,0x20)
    serialized.copy(padded)
    const jwe=await new CompactEncrypt(padded)
      .setProtectedHeader({alg:'ECDH-ES',enc:'A256GCM',typ:demandType}).encrypt(key)
    await sink(JSON.stringify({mapDemandSealed:2,jwe}),block.week)
  }
  return usageCounters({emit,interval:interval??(storage==='blob'?300000:60000),now})
}
