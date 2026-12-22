// Manual, bounded intake bridge. Source objects are immutable and never changed.
import {createHash} from 'node:crypto'
import {DatabaseSync} from 'node:sqlite'
import {basename,dirname,join,resolve,sep} from 'node:path'
import {constants,lstatSync,mkdirSync,realpathSync} from 'node:fs'
import {opendir,open,lstat,writeFile} from 'node:fs/promises'
import {pathToFileURL} from 'node:url'
import {openInbox,admissionIdentity} from './store.mjs'
import intake from '../public/intake.js'

const hash=s=>createHash('sha256').update(s).digest('hex')
const key=/^[a-f0-9]{64}\.json$/
const maxBytes=4096
const identity=Symbol('source identity')
const preview='company-intake-preview',productionPrefix='company-intake'
const blobAdapters=new WeakMap()

// Never allow the SDK to fall back to its ambient read-write token.
export function blobSource(sdk,token){
  if(typeof token!=='string'||!token.trim())throw Error('Missing source token')
  const source={
    // The SDK exposes no store identity on a list page. Fail closed on a
    // credential change instead of sending a saved cursor to another store.
    [identity]:()=>hash('blob\0'+token),
    list:options=>sdk.list({...options,token}),
    // Compare the same representation as list(), even when the CDN
    // would otherwise negotiate Brotli and omit Content-Length.
    get:(path,options)=>sdk.get(path,{...options,token,headers:{'accept-encoding':'identity'}})
  }
  // Copying a source or substituting a local reader must not carry the
  // transport designation with it. The SDK itself is supplied by the operator.
  if(!sdk?.[identity])blobAdapters.set(source,{list:source.list,get:source.get})
  return source
}

function canonical(dir){
  // Resolve aliases even when the last components of a new inbox are absent.
  try{return realpathSync(dir)}catch(error){
    if(error.code!=='ENOENT'||dirname(dir)===dir)throw error
    return join(canonical(dirname(dir)),basename(dir))
  }
}

const localTag=s=>`${s.size}:${s.mtimeMs}`

export function localSource(dir){
  if(!dir)throw Error('Missing local source')
  dir=resolve(dir)
  return {
    [identity](inbox,prefix){
      const root=realpathSync(dir),target=canonical(inbox)
      if((target+sep).startsWith(root+sep)||(root+sep).startsWith(target+sep)||
        !lstatSync(join(root,prefix)).isDirectory())throw Error('Separate local directories required')
      return hash('local\0'+root)
    },
    async list({prefix,limit,cursor}){
      if(cursor!=null&&!key.test(cursor))throw Error('Invalid local cursor')
      // Directory enumeration is unordered. Keep only the next page and
      // one lookahead, even if the private spool has many thousands of files.
      const names=[]
      for await(const {name} of await opendir(join(dir,prefix))){
        if(!key.test(name)||cursor!=null&&name<=cursor)continue
        if(names.length>limit&&name>=names.at(-1))continue
        names.push(name)
        names.sort()
        if(names.length>limit+1)names.pop()
      }
      const hasMore=names.length>limit
      if(hasMore)names.pop()
      const blobs=await Promise.all(names.map(async name=>{
        const s=await lstat(join(dir,prefix,name))
        return {pathname:prefix+name,size:s.size,etag:localTag(s),regular:s.isFile()&&s.nlink===1}
      }))
      return {blobs,hasMore,cursor:names.at(-1)}
    },
    async get(pathname){
      // Recheck the opened file: it may have changed since lstat.
      const file=await open(join(dir,pathname),constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK)
      try{
        const s=await file.stat()
        if(!s.isFile()||s.nlink!==1||s.size>maxBytes)throw Error('Source changed')
        const bytes=Buffer.alloc(maxBytes+1)
        const {bytesRead}=await file.read(bytes)
        if(bytesRead!==s.size||localTag(await file.stat())!==localTag(s))throw Error('Source changed')
        return {statusCode:200,blob:{size:s.size,etag:localTag(s)},stream:new Blob([bytes.subarray(0,bytesRead)]).stream()}
      }finally{await file.close()}
    }
  }
}

async function readBounded(stream,expected){
  const reader=stream.getReader(), chunks=[]
  let size=0
  try{
    for(;;){
      const {value,done}=await reader.read()
      if(done)break
      if(!(value instanceof Uint8Array))throw Error('Invalid source stream')
      size+=value.length
      if(size>maxBytes)throw Error('Oversized object')
      if(value.length)chunks.push(value)
    }
  }finally{await reader.cancel()}
  if(expected!==undefined&&size!==expected)throw Error('Incomplete object')
  return Buffer.concat(chunks).toString('utf8')
}

function validRecord(record,name){
  if(!record||typeof record!=='object'||Array.isArray(record))return false
  const {url,status,first_added:added}=record
  if(typeof url!=='string'||hash(url)!==name.slice(0,64)||
    !['saved','unreadable'].includes(status)||typeof added!=='string'||!Number.isFinite(Date.parse(added))||
    !/^\d{4}-\d\d-\d\dT\d\d:00:00\.000Z$/.test(added)||
    Object.keys(record).sort().join(',')!=='first_added,status,url'||/[?#]/.test(url))return false
  const clean=intake.boardAddress(url)
  if(!clean||!url.startsWith('https://')||url.length>300)return false
  return !new URL(url).pathname.split('/').some(s=>s.length>40||/^[a-f0-9]{24,}$/i.test(s))
}

function regular(path){
  const info=lstatSync(path,{throwIfNoEntry:false})
  if(info&&(!info.isFile()||info.nlink!==1))throw Error('Invalid private file')
  return info
}

function previewInbox(path){
  if(!regular(path))return
  // Even a read-only connection can create -wal and -shm on a closed WAL
  // database. Only use immutable mode when there is no live WAL to consult.
  const url=pathToFileURL(path)
  if(regular(path+'-wal')?.size){
    if(!regular(path+'-shm'))throw Error('Inbox needs recovery')
  }else url.searchParams.set('immutable','1')
  return new DatabaseSync(url,{readOnly:true,timeout:3000})
}

function ledgerFor(db,prefix,origin,productionBlob){
  if(!db)return {}
  const table=db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?")
  const environment=table.get('intake_origin')&&db.prepare('SELECT prefix FROM intake_origin WHERE id=1').get()
  const state=table.get('intake_scan')&&db.prepare('SELECT source,cursor FROM intake_scan WHERE id=1').get()
  if((environment||state)&&environment?.prefix!==prefix)
    throw Error('This queue is already bound to another environment')
  if(state&&origin&&state.source!==origin)throw Error('This queue is already bound to another store')
  const seen=table.get('intake_import')&&db.prepare('SELECT etag,rowid AS position FROM intake_import WHERE object=?')
  if(state&&!seen||!environment&&seen&&db.prepare('SELECT 1 FROM intake_import LIMIT 1').get())
    throw Error('Incomplete import ledger')
  const proof=productionBlob&&table.get('intake_blob')?
    db.prepare('SELECT etag,link,receipt FROM intake_blob WHERE object=?'):null
  return {seen,environment,state,proof}
}

// Keep the receipt and the submitted address private. The binding is to the
// canonical lead (possibly a website), the actual object and this Blob store.
function receiptProof(origin,object,url,ticket){
  return hash(JSON.stringify(['blob',productionPrefix,origin,object,url,ticket]))
}

function productionReceipts(db,sources,version){
  // Read the origin, the object ledger and the worker's receipts from one
  // snapshot. Only the promoted receipt acquires the imported brand key.
  // A later alias can also reach ready, but cannot take that attribution.
  db.exec('BEGIN')
  const origin=db.prepare('SELECT source FROM intake_scan JOIN intake_blob_store USING(id,source) '+
    'JOIN intake_origin USING(id) WHERE id=1 AND prefix=?').get(productionPrefix)?.source
  if(typeof origin!=='string'||!/^[a-f0-9]{64}$/.test(origin))return false
  const pending=new Map(),keys=new Set()
  for(const source of sources){
    const {url,brandKey,key,ref,name,n}=source
    if(typeof url!=='string'||!url||intake.boardAddress(url)!==url||brandKey!=='board:'+hash(url)||
      typeof key!=='string'||!key.trim()||typeof name!=='string'||!name.trim()||typeof ref!=='string'||
      !/^jc_[a-f0-9]{24}$/.test(ref)||!Number.isSafeInteger(n)||n<1||
      pending.has(brandKey)||keys.has(key))return false
    pending.set(brandKey,source)
    keys.add(key)
  }
  const leads=db.prepare("SELECT url,ticket,data FROM lead WHERE state='ready' AND "+
    "json_extract(data,'$.imported') IN (SELECT value FROM json_each(?))")
  const links=db.prepare('SELECT object,receipt FROM intake_blob JOIN intake_import USING(object,etag) WHERE link=?')
  for(const {url,ticket,data} of leads.iterate(JSON.stringify([...pending.keys()]))){
    const row=JSON.parse(data),source=pending.get(row.imported)
    if(!source||row.admission!==admissionIdentity(source)||version!==undefined&&row.version!==version||
      row.added!==true||row.careers!==source.url||row.source!==source.key||
      row.ref!==source.ref||row.name!==source.name||row.foundJobs!==source.n||row.matches!==source.n||
      !Number.isSafeInteger(row.publishedAt)||url!==source.url&&row.linked!==true)continue
    // A one-way discovery can admit the board without granting the
    // website an employer identity. A two-way claim must match the lead.
    if(source.linked&&(url===source.url||source.domain!==new URL(url).hostname.replace(/^www\./,'')))continue
    for(const {object,receipt} of links.iterate(hash(url))){
      if(receipt!==receiptProof(origin,object,url,ticket))continue
      pending.delete(source.brandKey)
      break
    }
    if(!pending.size)return true
  }
  return false
}

// Operator guard for the private publisher. The trusted signer still verifies
// the sealed supplement. Never surface SQLite paths or receipt contents.
export function assertProductionIntake(directory,sources,version){
  try{
    if(!directory||!Array.isArray(sources)||!sources.length)throw Error()
    const db=previewInbox(join(resolve(directory),'inbox.sqlite'))
    try{if(db&&productionReceipts(db,sources,version))return}
    finally{db?.close()}
  }catch{ /* Missing or unreadable evidence has the same private failure. */ }
  throw Error('Production intake verification failed')
}

function bindBlobStore(db,origin){
  // Freeze the legacy boundary before creating a new scan binding. A failed
  // first read or another page must never upgrade a prefix-only import.
  db.exec('CREATE TABLE IF NOT EXISTS intake_blob_store ('+
    'id INTEGER PRIMARY KEY CHECK(id=1), source TEXT NOT NULL, legacy_through INTEGER NOT NULL)')
  db.prepare('INSERT OR IGNORE INTO intake_blob_store SELECT 1,?,CASE WHEN '+
    'EXISTS(SELECT 1 FROM intake_scan WHERE id=1 AND source=?) THEN '+
    'coalesce((SELECT max(rowid) FROM intake_import),0) ELSE 0 END').run(origin,origin)
  const row=db.prepare('SELECT legacy_through FROM intake_blob_store WHERE id=1 AND source=?').get(origin)
  if(!row)throw Error('Blob store binding failed')
  return row.legacy_through
}

function productionLedger(db,ledger,productionBlob){
  if(productionBlob){
    // Reserve before submit, then pin the actual ticket before waking a
    // worker. A NULL etag cannot join the ledger until both writes commit.
    ledger.reserve=db.prepare('INSERT INTO intake_blob(object,link) SELECT ?,? '+
      'WHERE NOT EXISTS (SELECT 1 FROM lead WHERE url=?) ON CONFLICT(object) DO UPDATE SET '+
      'link=excluded.link,receipt=NULL,etag=NULL')
    ledger.pin=db.prepare('UPDATE intake_blob SET link=?,receipt=? WHERE object=? AND link=? AND etag IS NULL AND receipt IS NULL')
  }
  // Record negative results too. Otherwise a rejected or manual import could
  // look like a legacy entry on the next pass with production credentials.
  const record=db.prepare('INSERT INTO intake_blob(object,etag,link,receipt) VALUES(?,?,?,?) '+
    'ON CONFLICT(object) DO UPDATE SET etag=excluded.etag,link=excluded.link,'+
    'receipt=coalesce(excluded.receipt,intake_blob.receipt)')
  ledger.commit=(object,etag,{link=null,receipt=null}={})=>{
    db.exec('BEGIN IMMEDIATE')
    try{
      if(ledger.mark.run(object,etag).changes!==1||record.run(object,etag,link,receipt).changes!==1)
        throw Error('Ledger write failed')
      db.exec('COMMIT')
    }catch(error){db.exec('ROLLBACK');throw error}
  }
}

function submitLead(store,ledger,{url,edition,object,prior,legacy}){
  const link=ledger.reserve?hash(url):null
  const reserved=ledger.reserve?.run(object,link,url).changes
  const submitted=store.submit(url,edition,{markFresh:true})
  if(!submitted)throw Error('Inbox write failed')
  if(!ledger.reserve)return
  const receipt=receiptProof(ledger.state.source,object,url,submitted.ticket)
  // The actual insert decides a race with a manual submission. A previous
  // crash between that insert and pinning the ticket leaves a reservation.
  const pending=reserved||prior?.etag===null&&prior.link===link&&prior.receipt===null
  if(pending){
    // Persist a lost race as well, so a failed wake cannot grant it on retry.
    const won=!reserved||submitted.fresh
    if(ledger.pin.run(won?link:null,won?receipt:null,object,link).changes!==1)throw Error('Receipt binding failed')
    if(!won)return
  }
  if(pending||prior?.receipt===receipt||legacy)return {link,receipt}
}

function bind(db,prefix,origin,productionBlob){
  // Only bind after a valid first list. A typo in the first credential must
  // not reserve a fresh queue. Recheck both bindings under the write lock.
  db.exec('BEGIN IMMEDIATE')
  try{
    db.exec('CREATE TABLE IF NOT EXISTS intake_import (object TEXT PRIMARY KEY, etag TEXT NOT NULL);'+
      'CREATE TABLE IF NOT EXISTS intake_origin (id INTEGER PRIMARY KEY CHECK(id=1), prefix TEXT NOT NULL)')
    db.prepare('INSERT OR IGNORE INTO intake_origin VALUES(1,?)').run(prefix)
    let legacyThrough=0
    if(origin){
      db.exec('CREATE TABLE IF NOT EXISTS intake_scan (id INTEGER PRIMARY KEY CHECK(id=1), source TEXT NOT NULL, cursor TEXT)')
      if(productionBlob)legacyThrough=bindBlobStore(db,origin)
      db.prepare('INSERT OR IGNORE INTO intake_scan VALUES(1,?,NULL)').run(origin)
    }
    if(prefix===productionPrefix)db.exec('CREATE TABLE IF NOT EXISTS intake_blob ('+
      'object TEXT PRIMARY KEY, etag TEXT, link TEXT, receipt TEXT);'+
      'CREATE INDEX IF NOT EXISTS by_blob_link ON intake_blob(link)')
    const ledger=ledgerFor(db,prefix,origin,productionBlob)
    if(!ledger.environment||origin&&!ledger.state)throw Error('Source binding failed')
    ledger.legacyThrough=legacyThrough
    ledger.mark=db.prepare('INSERT INTO intake_import VALUES(?,?) '+
      'ON CONFLICT(object) DO UPDATE SET etag=excluded.etag')
    if(origin)ledger.save=db.prepare('UPDATE intake_scan SET cursor=? WHERE id=1 AND source=?')
    if(prefix===productionPrefix)productionLedger(db,ledger,productionBlob)
    db.exec('COMMIT')
    return ledger
  }catch(error){db.exec('ROLLBACK');throw error}
}

function validCursor(value){
  return typeof value==='string'&&value.trim()&&!value.includes('\0')&&value.isWellFormed()&&Buffer.byteLength(value)<=4096
}

async function listPage(source,options,visited,scan){
  const {blobs,hasMore,cursor}=await source.list(options)??{}
  if(!Array.isArray(blobs)||blobs.length>options.limit||
    hasMore&&(!validCursor(cursor)||visited.has(cursor)))throw Error('Invalid source page')
  // The legacy API counts foreign objects as rejected. An automatic scan
  // must never persist a continuation from a different environment.
  if(scan&&(typeof hasMore!=='boolean'||hasMore&&!blobs.length||blobs.some(item=>
    typeof item?.pathname!=='string'||!item.pathname.startsWith(options.prefix))))throw Error('Invalid source page')
  return {blobs,next:hasMore?cursor:undefined}
}

async function download(source,item){
  const result=await source.get(item.pathname,{access:'private'})
  const {blob,stream}=result||{}
  if(result?.statusCode!==200||!stream||
    blob?.pathname!==undefined&&blob.pathname!==item.pathname||
    item.etag&&blob?.etag&&item.etag!==blob.etag||
    blob?.size!==undefined&&item.size!==undefined&&blob.size!==item.size){
    await stream?.cancel?.()
    throw Error('Source read failed or changed')
  }
  // Stream errors and truncation must abort without recording the object.
  return readBounded(stream,item.size??blob?.size)
}

async function collect(items,{root,source,dir,edition,store,ledger,trial,counts,productionBlob}){
  for(const item of items){
    counts.examined++
    const name=item.pathname?.slice(root.length)
    if(!item.pathname?.startsWith(root)||!key.test(name)||item.regular===false){counts.rejected++;continue}
    if(item.size!==undefined&&(!Number.isSafeInteger(item.size)||item.size<0||item.size>maxBytes)){
      counts.rejected++;continue
    }
    const object=hash(item.pathname), etag=item.etag||'immutable'
    const seen=ledger.seen?.get(object),prior=ledger.proof?.get(object)
    // Older ledgers have no per-object transport evidence. Require one
    // actual successful Blob read before trusting an old matching entry.
    const saved=productionBlob&&prior?.etag!==seen?.etag?undefined:seen?.etag
    if((trial?.get(object)??saved)===etag){
      counts.skipped++
      continue
    }
    const body=await download(source,item)
    let record,evidence
    try{record=JSON.parse(body)}catch{}
    if(!validRecord(record,name))counts.rejected++
    else{
      counts.accepted++
      if(store){
        // Retry remains safe if either the wake signal or ledger write fails.
        evidence=submitLead(store,ledger,{url:intake.boardAddress(record.url),edition,object,prior,
          legacy:!prior&&seen?.etag===etag&&seen.position<=ledger.legacyThrough})
        const wake=join(dir,'.intake-wake')
        regular(wake)
        await writeFile(wake,'1',{mode:0o600,flag:constants.O_CREAT|constants.O_WRONLY|constants.O_TRUNC|constants.O_NOFOLLOW})
      }
    }
    if(trial)trial.set(object,etag)
    else if(ledger.commit)ledger.commit(object,etag,evidence)
    else if(ledger.mark.run(object,etag).changes!==1)throw Error('Ledger write failed')
  }
}

async function run({source,dir,edition,prefix=preview,limit=25,cursor,apply=false,production=false},scan){
  if(typeof source?.list!=='function'||typeof source.get!=='function'||!dir||!edition||
    ![productionPrefix,preview].includes(prefix)||typeof apply!=='boolean'||typeof production!=='boolean'||
    !Number.isSafeInteger(limit)||limit<1||limit>25)throw Error('Invalid import configuration')
  if(apply&&prefix===productionPrefix&&!production)throw Error('Production requires explicit confirmation')
  dir=resolve(dir)
  const origin=source[identity]?.(dir,prefix)
  if(scan&&!origin)throw Error('Use an explicit local or SDK source')
  const adapter=blobAdapters.get(source)
  const productionBlob=prefix===productionPrefix&&adapter?.list===source.list&&adapter.get===source.get
  if(productionBlob)source=adapter
  const root=prefix+'/',path=join(dir,'inbox.sqlite')
  const counts={examined:0,skipped:0,accepted:0,rejected:0}
  // Model the same per-object commits in memory for overlapping dry-run pages.
  const trial=apply?null:new Map()
  let db,store,lock
  try{
    if(apply){
      mkdirSync(dir,{recursive:true,mode:0o700})
      // An OS lock dies with the importer. Keep it off the live inbox so
      // receipt updates and worker claims can proceed during source reads.
      const mutex=join(dir,'import-lock.sqlite')
      regular(mutex)
      lock=new DatabaseSync(mutex,{timeout:0})
      lock.exec('BEGIN IMMEDIATE')
      if(regular(path))db=new DatabaseSync(path,{timeout:3000})
    }else db=previewInbox(path)
    let ledger=ledgerFor(db,prefix,origin,productionBlob)
    if(scan&&!scan.restart)cursor=ledger.state?.cursor??undefined
    const visited=new Set()
    if(cursor!=null){
      if(!validCursor(cursor))throw Error('Invalid import cursor')
      visited.add(cursor)
    }
    for(let pages=1;pages<=(scan?.maxPages??1);pages++){
      const {blobs,next}=await listPage(source,{prefix:root,limit,cursor},visited,scan)
      if(!origin&&ledger.state&&blobs.some(item=>item.pathname?.startsWith(root)))
        throw Error('This queue requires a bound source')
      if(apply&&!store){
        store=openInbox(dir)
        db??=new DatabaseSync(path,{timeout:3000})
        ledger=bind(db,prefix,origin,productionBlob)
      }
      await collect(blobs,{root,source,dir,edition,store,ledger,trial,counts,productionBlob})
      const hasMore=next!==undefined
      cursor=next
      if(!scan)return {...counts,hasMore,cursor}
      // A failure anywhere before this commit replays the same page. Its
      // completed objects already have durable ledger rows. NULL closes the
      // pass so the next invocation can discover keys inserted before it.
      if(apply&&ledger.save.run(cursor??null,origin).changes!==1)throw Error('Checkpoint failed')
      if(!hasMore||pages===scan.maxPages)return {...counts,pages,hasMore,applied:apply}
      visited.add(cursor)
    }
  }finally{db?.close();store?.close();lock?.close()}
}

// Legacy callers own their single-page cursor and never move the saved scan.
export async function importLeads(options={}){
  return run(options)
}

export async function importPages({maxPages=1,restart=false,...options}={}){
  if(!Number.isSafeInteger(maxPages)||maxPages<1||maxPages>10||
    typeof restart!=='boolean'||options.cursor!==undefined)throw Error('Invalid scan configuration')
  // Scans require agreement even for a dry run, before the first list call.
  if((options.production??false)!==(options.prefix===productionPrefix))throw Error('Production requires explicit confirmation')
  return run(options,{maxPages,restart})
}

if(import.meta.main){
  try{
    process.umask(0o077)
    const args=process.argv.slice(2),env=process.env
    const allowed=['--apply','--dry-run','--production','--local','--restart']
    if(args.some(a=>!allowed.includes(a))||new Set(args).size!==args.length||
      args.includes('--apply')&&args.includes('--dry-run')||env.MAP_IMPORT_CURSOR!==undefined||
      args.includes('--local')!==!!env.MAP_IMPORT_LOCAL_DIR)throw Error('Invalid options')
    if(env.MAP_SITE_ORIGIN||env.MAP_API_ORIGIN||env.MAP_BUNDLE_FILE||env.VERCEL||
      env.AWS_LAMBDA_FUNCTION_NAME)throw Error('Private publisher required')
    const source=args.includes('--local')?localSource(env.MAP_IMPORT_LOCAL_DIR):
      blobSource(await import('@vercel/blob'),env.MAP_INTAKE_SOURCE_TOKEN)
    // A prepared worker is authoritative. A standalone local fixture can
    // supply a test label when no installed catalog is available.
    const edition=env.MAP_EDITION?(await import('./queue-version.mjs')).importEdition(env.MAP_INTAKE_DIR,env.MAP_EDITION):
      args.includes('--local')?env.MAP_IMPORT_EDITION:undefined
    const result=await importPages({source,dir:env.MAP_INTAKE_DIR,edition,
      prefix:env.MAP_IMPORT_PREFIX??preview,limit:Number(env.MAP_IMPORT_LIMIT??25),
      maxPages:Number(env.MAP_IMPORT_PAGES??1),restart:args.includes('--restart'),
      apply:args.includes('--apply'),production:args.includes('--production')})
    console.log(JSON.stringify(result))
  }catch{console.error('Import failed');process.exitCode=1}
}
