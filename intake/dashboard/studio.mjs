// Private Studio projection. The bridge joins by a digest of the exact
// stored link. The display host must never substitute for that identity.
import {DatabaseSync} from 'node:sqlite'
import {existsSync,statSync} from 'node:fs'
import {join} from 'node:path'
import {pathToFileURL} from 'node:url'
import {digest} from '../bridge/client.mjs'
import address from '../../public/intake.js'

const statesAllowed=new Set(['queued','finding','checking','branding','mapping','indexing',
  'review','excluded','empty','publishing','ready','paused'])

function publicHost(url){
  if(typeof url!=='string'||!/^https?:\/\/[^/?#\\]/i.test(url)||/[\x00-\x20\\\x7f]/.test(url))return null
  let host
  try{host=new URL(url).hostname.replace(/\.$/,'')}catch{return null}
  // A 32-character base64url capability can be embedded in a longer
  // label. Fail closed without fetching tickets or leases to compare.
  if(host.split('.').some(label=>label.length>=32))return null
  // Use the form's public DNS rules on the ASCII host alone. Canonicalizing
  // the original URL could rewrite the ATS host or retain a tenant path.
  return host&&!host.endsWith('.')&&address.boardAddress('https://'+host+'/')?host:null
}

function project(db){
  const tables=new Set(db.prepare("SELECT name FROM sqlite_schema WHERE type='table'").all().map(r=>r.name))
  if(!tables.has('lead'))throw Error('Missing inbox')
  const states={}
  for(const {state,n} of db.prepare('SELECT state,count(*) n FROM lead GROUP BY state').iterate()){
    if(statesAllowed.has(state))states[state]=n
  }
  const links=[]
  const recent=db.prepare('SELECT url,state,created,updated,attempts FROM lead ORDER BY updated DESC,url LIMIT 500')
  for(const {url,state,created,updated,attempts} of recent.iterate()){
    if(!statesAllowed.has(state)||![created,updated,attempts].every(Number.isSafeInteger)||attempts<0)continue
    const host=publicHost(url)
    if(host)links.push({ref:digest(url),host,state,created,updated,attempts})
  }
  // Old inboxes may predate kits. Count all stored assets and reservations
  // independently of the visible window. A reservation is not a payment.
  const count=table=>tables.has(table)?db.prepare('SELECT count(*) n FROM '+table).get().n:0
  const brands={kits:count('kit'),kitReservations:count('kit_spend'),icons:count('mark'),
    iconReservations:count('spend'),pendingKits:count('kit_pending')}
  return {links,brands,states}
}

/**
 * Synchronous, private Studio snapshot. Links keep the original millisecond
 * timestamps and local attempt counts. The window is applied before
 * redaction, while state totals include all leads in known inbox states.
 * Icon counts include archived tiles still served via immutable URLs.
 */
export function studioSummary(directory){
  try{
    if(!directory)throw Error('Missing directory')
    const file=join(directory,'inbox.sqlite')
    const uri=pathToFileURL(file).href+'?mode=ro&'
    // A normal read-only open can create WAL sidecars on an idle database.
    // Immutable mode avoids that, but ignores committed WAL frames. Use a
    // real read transaction with read-only shared memory for a live Studio.
    for(let attempt=0;attempt<2;attempt++){
      const before=statSync(file,{bigint:true})
      const wal=existsSync(file+'-wal')
      if(!before.isFile()||existsSync(file+'-journal'))break
      const db=new DatabaseSync(uri+(wal?'readonly_shm=1':'immutable=1'),{readOnly:true})
      try{
        db.exec('PRAGMA trusted_schema=OFF; PRAGMA temp_store=MEMORY; PRAGMA query_only=ON; BEGIN')
        // BEGIN is deferred. Check both files immediately before SQLite
        // reads the schema, in case the last writer closed during open.
        if(wal&&(!existsSync(file+'-shm')||!existsSync(file+'-wal')))continue
        const result=project(db)
        if(wal)return result
        // Discard an unlocked snapshot if a publisher opened or replaced
        // the idle inbox while we were reading it.
        const after=statSync(file,{bigint:true})
        if(!existsSync(file+'-wal')&&!existsSync(file+'-journal')&&before.ino===after.ino&&
          before.dev===after.dev&&before.ctimeNs===after.ctimeNs)return result
      }finally{db.close()}
    }
  }catch{ /* SQLite and filesystem errors can include private paths. */ }
  const error=Error('Studio summary unavailable')
  error.stack=error.toString()
  throw error
}
