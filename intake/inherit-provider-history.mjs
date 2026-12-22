// Offline rotation only. The operator keeps all parents closed and the
// destination directory private and idle until this synchronous call returns.
import {DatabaseSync} from 'node:sqlite'
import {linkSync,lstatSync,mkdtempSync,realpathSync,rmSync,writeFileSync} from 'node:fs'
import {basename,dirname,isAbsolute,join,sep} from 'node:path'
import {pathToFileURL} from 'node:url'
import {isDeepStrictEqual} from 'node:util'
import {openProviderJournal} from './provider-journal.mjs'

const check=ok=>{if(!ok)throw Error()}
const token=/^[a-z0-9][a-z0-9._-]{0,63}$/i
const board=/^board\n([^\s\p{Cc}]+)\n[^\s\p{Cc}]*\n[^\s\p{Cc}]+$/u
const utf8=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true})
const stat=file=>lstatSync(file,{bigint:true,throwIfNoEntry:false})
const regular=s=>s?.isFile()&&s.nlink===1n
const sidecars=['-wal','-shm','-journal']

function field(obj,key){
  const entry=Object.getOwnPropertyDescriptor(obj,key)
  check(entry&&Object.hasOwn(entry,'value'))
  return entry.value
}

function local(file){
  check(typeof file==='string'&&file.isWellFormed()&&!file.includes('\0')&&isAbsolute(file)&&
    !file.startsWith('//')&&!file.endsWith(sep)&&!['.','..'].includes(basename(file)))
  return join(realpathSync.native(dirname(file)),basename(file))
}

function paths(options){
  check(options&&typeof options==='object'&&!Array.isArray(options)&&Reflect.ownKeys(options).length===2)
  const target=field(options,'target'),list=field(options,'parents')
  check(Array.isArray(list))
  const n=field(list,'length')
  check(Number.isInteger(n)&&n>=1&&n<=8&&Reflect.ownKeys(list).length===n+1)
  const parents=Array.from({length:n},(_,i)=>field(list,i))
  return {target:local(target),parents:parents.map(local)}
}

function unused(target){
  check(!stat(target))
  for(const suffix of sidecars){
    check(!stat(target+suffix))
    // The target itself must not become a sidecar of an existing database.
    if(target.toLowerCase().endsWith(suffix))check(!stat(target.slice(0,-suffix.length)))
  }
}

function snapshot(file){
  const main=stat(file),wal=stat(file+'-wal'),shm=stat(file+'-shm')
  // An ordinary read-only inspection can leave an empty WAL and shared
  // memory. Immutable SQLite ignores even committed WAL frames, so never
  // use it with a nonempty log, an orphaned index or a rollback journal.
  check(regular(main)&&main.size>0n&&!stat(file+'-journal')&&
    (!wal||regular(wal)&&wal.size===0n)&&(!shm||wal&&regular(shm)))
  return [main,wal,shm].map(s=>s&&[s.dev,s.ino,s.size,s.mtimeNs,s.ctimeNs])
}

const schema=db=>db.prepare('SELECT type,name,tbl_name,sql FROM sqlite_schema ORDER BY name').all()

function readClosed(file,expected,read){
  const uri=pathToFileURL(file).href+'?mode=ro&immutable=1'
  const db=new DatabaseSync(uri,{readOnly:true})
  try{
    db.exec('PRAGMA trusted_schema=OFF; PRAGMA temp_store=MEMORY; PRAGMA query_only=ON; BEGIN')
    check(db.prepare('PRAGMA application_id').get().application_id===0x4d41504a&&
      db.prepare('PRAGMA user_version').get().user_version===1&&
      db.prepare('PRAGMA encoding').get().encoding==='UTF-8'&&isDeepStrictEqual(schema(db),expected))
    const {page_count}=db.prepare('PRAGMA page_count').get()
    const {page_size}=db.prepare('PRAGMA page_size').get()
    check(BigInt(page_count)*BigInt(page_size)===stat(file).size&&
      db.prepare('PRAGMA integrity_check(1)').get().integrity_check==='ok'&&
      !db.prepare('PRAGMA foreign_key_check').get())
    return read(db)
  }finally{db.close()}
}

function keysByTurn(db){
  // Read the original bytes. Replacement decoding could silently merge
  // different tenant keys. A valid MAPJ turn has at most thirty attempts.
  const keys=db.prepare('SELECT CAST(key AS BLOB) AS bytes FROM attempts WHERE turn_id=? ORDER BY key LIMIT 31')
  return id=>keys.all(id).map(({bytes})=>{
    const key=utf8.decode(bytes),match=board.exec(key)
    check(match&&token.test(match[1])&&key.length<=1024&&!/[@:/?#\\]/.test(key))
    return key
  })
}

function validStop(kind,value){
  if(kind==='provider')return token.test(value)&&value===value.toLowerCase()
  // The writer limits input length before IDNA conversion. Its stored
  // HTTPS origin can be longer than the original Unicode spelling.
  const url=URL.parse(value)
  return kind==='origin'&&url?.protocol==='https:'&&url.origin===value&&!url.hostname.endsWith('.')
}

function merge(db,parents,expected){
  const lookup=db.prepare('SELECT id,digest,planned,state FROM turns WHERE id=?')
  const existing=keysByTurn(db)
  const turn=db.prepare('INSERT INTO turns(id,digest,planned,state) VALUES(?,?,?,?)')
  const attempt=db.prepare('INSERT INTO attempts(key,turn_id) VALUES(?,?)')
  const stop=db.prepare('INSERT INTO stops(kind,value) VALUES(?,?) ON CONFLICT(kind,value) DO NOTHING')
  for(const {file,before} of parents){
    check(isDeepStrictEqual(snapshot(file),before))
    readClosed(file,expected,source=>{
      const keys=keysByTurn(source)
      for(const row of source.prepare('SELECT id,digest,planned,state FROM turns').iterate()){
        const {id,digest,planned,state}=row
        check(token.test(id)&&/^[a-f0-9]{64}$/.test(digest)&&state==='finished'&&
          Number.isInteger(planned)&&planned>=1&&planned<=30)
        // Validate each parent independently. The union must never fill a
        // hole in an incomplete turn or conflate two approvals with one id.
        const batch=keys(id)
        check(batch.length===planned)
        const prior=lookup.get(id)
        if(prior){
          check(isDeepStrictEqual(prior,row)&&isDeepStrictEqual(existing(id),batch))
          continue
        }
        turn.run(id,digest,planned,state)
        // The primary key rejects any previous attempt in a different turn.
        for(const key of batch)attempt.run(key,id)
      }
      // Stops are global. The collector's origin can differ from the
      // board's, and several origins can be stopped for a single provider.
      for(const {kind,value} of source.prepare('SELECT kind,value FROM stops').iterate()){
        check(validStop(kind,value))
        stop.run(kind,value)
      }
    })
  }
}

function counts(db){
  return {...db.prepare(`SELECT
    (SELECT count(*) FROM turns) AS turns,
    (SELECT count(*) FROM attempts) AS attempts,
    (SELECT count(*) FROM stops WHERE kind='provider') AS stoppedProviders,
    (SELECT count(*) FROM stops WHERE kind='origin') AS stoppedOrigins`).get()}
}

function build(file,parents){
  // Bootstrap from the actual writer, never copy a parent's schema or replay
  // begin/onBegin. The original turn ids and digests are durable reservations.
  writeFileSync(file,'',{flag:'wx',mode:0o600})
  openProviderJournal(file).close()
  const db=new DatabaseSync(file)
  let expected,merged
  try{
    db.exec(`PRAGMA trusted_schema=OFF; PRAGMA temp_store=MEMORY;
      PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON; BEGIN IMMEDIATE`)
    expected=schema(db)
    merge(db,parents,expected)
    merged=counts(db)
    db.exec('COMMIT')
  }finally{db.close()}

  // Verify the closed file alone. A committed transaction still living in a
  // staging WAL would otherwise disappear when only the main file is linked.
  snapshot(file)
  check(isDeepStrictEqual(readClosed(file,expected,counts),merged))
  return merged
}

/** Merge one to eight operator-closed MAPJ v1 journals into a new local file. */
export function inheritProviderHistory(options){
  let published
  try{
    const {target,parents}=paths(options)
    unused(target)
    const inputs=parents.map(file=>({file,before:snapshot(file)}))
    const scratch=mkdtempSync(join(dirname(target),'.inherit-'))
    try{
      const file=join(scratch,'provider.sqlite')
      const result=build(file,inputs)
      for(const {file,before} of inputs)check(isDeepStrictEqual(snapshot(file),before))
      unused(target)
      // An exclusive hard link publishes a complete file on the same volume.
      // Unlike rename, it cannot replace a target created during the merge.
      linkSync(file,target)
      published=result
    }finally{rmSync(scratch,{recursive:true,force:true,maxRetries:3})}
  }catch{
    // A cleanup error after the exclusive link must not turn a completed
    // handoff into a reported rejection with a visible destination.
    // SQLite and filesystem errors can contain private paths or board keys.
    if(!published)throw Error('Cannot inherit provider history. Check closed MAPJ journals and unused destination')
  }
  return published
}
