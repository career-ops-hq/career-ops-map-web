// File boundary for a single operator. Only the ledger can commit a delivery.
// A private archive makes a crash after the reservation recoverable. There
// is no send routine here. A missing receipt is an instruction to reconcile.
import {join,isAbsolute} from 'node:path'
import {closeSync,fsyncSync,lstatSync,mkdirSync,openSync,readdirSync,readFileSync,writeFileSync} from 'node:fs'
import {registryDeliveryDigest} from './registry-ledger.mjs'

const requireValue=ok=>{if(!ok)throw Error('Unavailable referral package')}
const checkDigest=s=>requireValue(typeof s==='string'&&/^[a-f0-9]{64}$/.test(s))
function folder(path){
  const f=lstatSync(path)
  requireValue(isAbsolute(path)&&f.isDirectory()&&!(f.mode&0o077))
}
function syncDirectory(path){
  const fd=openSync(path,'r')
  try{fsyncSync(fd)}finally{closeSync(fd)}
}
function file(path,bytes=null){
  if(bytes!==null)writeFileSync(path,bytes,{flag:'wx',mode:0o600,flush:true})
  const f=lstatSync(path)
  requireValue(f.isFile()&&f.nlink===1&&!(f.mode&0o077)&&f.size<=12*1024*1024)
  return readFileSync(path)
}
function project(delivery){
  // The exact approved rows and the version that guarded them. Never copy
  // account metadata, provider logs, form tokens or the rest of the queue.
  const entries=delivery.entries.map(({key,url,origin,name,evidence})=>
    ({key,url,origin,name,...(origin==='public'?{evidence}:{})}))
  const {day,count,inbox,public:external}=delivery.batch
  return {batch:{day,count,inbox,public:external},entries,policy:delivery.policy}
}

const reviewBytes=delivery=>Buffer.from(JSON.stringify(delivery)+'\n')
function verify(directory,digest,{canonical=false}={}){
  checkDigest(digest)
  folder(directory)
  const staged=join(directory,digest)
  folder(staged)
  const bytes=file(join(staged,'review.json'))
  const delivery=project(JSON.parse(bytes))
  requireValue(registryDeliveryDigest(delivery)===digest)
  // The digest covers the delivery. Also reject extra fields or damaged
  // encoding before returning individual records from the private archive.
  if(canonical)requireValue(bytes.equals(reviewBytes(delivery)))
  return {delivery,staged}
}

// Idempotent only for exactly the same bytes. Refuse an interrupted or
// modified export rather than replacing evidence that might have been sent.
function exportFiles(staged,batch){
  const files=[]
  for(const name of ['inbox','public']){
    if(!batch[name])continue
    const path=join(staged,name+'.tsv')
    const bytes=Buffer.from(batch[name])
    const present=lstatSync(path,{throwIfNoEntry:false})
    requireValue(file(path,present?null:bytes).equals(bytes))
    files.push(name+'.tsv')
  }
  syncDirectory(staged)
  return files
}

/** Use this adapter as operatorReferral's ledger. directory is a dedicated
 * private folder. The caller retains responsibility for closing ledger. */
export function referralPackages({directory,ledger}){
  function recover(day,digest){
    try{
      const current=ledger.status(day)
      requireValue(current?.state==='reserved'&&current.digest===digest)
      const {staged,delivery}=verify(directory,digest)
      requireValue(delivery.batch.day===day)
      return exportFiles(staged,delivery.batch)
    }catch{throw Error('Cannot recover referral. Reconcile with the recipient before another handoff')}
  }
  return {
    status:day=>ledger.status(day),
    known:entry=>ledger.known(entry),
    reserve(input,approval){
      try{
        const delivery=project(input)
        const digest=registryDeliveryDigest(delivery)
        requireValue(approval===digest)
        const day=delivery.batch.day
        requireValue(day===new Date().toISOString().slice(0,10)&&!ledger.status(day))
        folder(directory)
        const staged=join(directory,digest)
        // A crash before the database commit may leave a complete review
        // with no claim. Reuse it only after another full approval and a
        // byte-for-byte match. Never overwrite an earlier export.
        const path=join(staged,'review.json')
        const bytes=reviewBytes(delivery)
        if(lstatSync(staged,{throwIfNoEntry:false})){
          folder(staged)
          const names=readdirSync(staged)
          requireValue(names.length===1&&names[0]==='review.json'&&file(path).equals(bytes))
        }else{
          mkdirSync(staged,{mode:0o700})
          file(path,bytes)
        }
        syncDirectory(staged)
        syncDirectory(directory)
        const verified=verify(directory,digest)
        requireValue(ledger.reserve(verified.delivery,digest)===digest)
        recover(day,digest)
        return digest
      }catch{throw Error('Referral export incomplete. Inspect the ledger before continuing')}
    },
    recover,
    // Internal comparison only. An acknowledgement closes recovery, and
    // the operator may already have removed both temporary exports.
    acknowledged(day,digest){
      try{
        function confirmed(){
          const current=ledger.status(day)
          requireValue(current?.state==='acknowledged'&&current.day===day&&current.digest===digest)
          return current
        }
        const {acknowledgement,inbox,discovery}=confirmed()
        checkDigest(acknowledgement)
        const {delivery}=verify(directory,digest,{canonical:true})
        const {batch,entries}=delivery
        const inboxCount=entries.filter(entry=>entry.origin==='inbox').length
        requireValue(batch.day===day&&inbox===inboxCount&&discovery===entries.length-inboxCount)
        for(const {key,url} of entries)requireValue(ledger.known({key,url})===true)
        // The receipt belongs to the ledger and is separate from the
        // approval digest. It must still match after the membership checks.
        const after=confirmed()
        requireValue(after.acknowledgement===acknowledgement&&after.inbox===inbox&&after.discovery===discovery)
        return entries
      }catch{
        const error=Error('Cannot read acknowledged referral')
        error.stack=error.toString()
        throw error
      }
    }
  }
}
