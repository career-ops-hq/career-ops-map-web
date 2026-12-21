// Read the private MAPD ledger without opening its reservation API. A
// receipt confirms a handoff, independently of admission or publication.
import {DatabaseSync} from 'node:sqlite'
import {closeSync,constants,lstatSync,openSync,readSync,realpathSync} from 'node:fs'
import {isAbsolute} from 'node:path'
import {pathToFileURL} from 'node:url'

const check=ok=>{if(!ok)throw Error()}

function snapshot(file){
  const stat=lstatSync(file,{bigint:true})
  check(stat.isFile()&&stat.nlink===1n&&!(stat.mode&0o077n)&&stat.size>=100n)
  for(const suffix of ['-journal','-wal','-shm'])
    check(!lstatSync(file+suffix,{throwIfNoEntry:false}))
  return stat
}

// The ledger normally uses rollback journaling. Keep SQLite's shared lock
// there, so an exclusive writer blocks the read. Even a read-only open of a
// closed WAL database can create sidecars. Inspect only the two file format
// bytes and use immutable mode solely for a quiescent, checkpointed WAL.
function source(file){
  const fd=openSync(file,constants.O_RDONLY|constants.O_NOFOLLOW)
  const version=Buffer.alloc(2)
  try{check(readSync(fd,version,0,2,18)===2)}finally{closeSync(fd)}
  check(version[0]===version[1]&&(version[0]===1||version[0]===2))
  const path=realpathSync.native(file)
  return version[0]===1?path:pathToFileURL(path).href+'?mode=ro&immutable=1'
}

function verifySchema(db,size){
  check(db.prepare('PRAGMA application_id').get().application_id===0x4d415044&&
    db.prepare('PRAGMA user_version').get().user_version===1&&
    db.prepare('PRAGMA encoding').get().encoding==='UTF-8')
  const {page_count}=db.prepare('PRAGMA page_count').get()
  const {page_size}=db.prepare('PRAGMA page_size').get()
  check(BigInt(page_count)*BigInt(page_size)===size)
  // Integrity and foreign_key_check can only enforce declared constraints.
  // Reject lookalike tables missing either of the independent unique keys.
  const unique=db.prepare(`SELECT 1 FROM pragma_index_list(?) i JOIN pragma_index_info(i.name) c
    WHERE i."unique"=1 AND i.partial=0 GROUP BY i.name HAVING count(*)=1 AND min(c.name)=?`)
  check(db.prepare(`SELECT count(*) n FROM pragma_table_list WHERE schema='main' AND type='table'
    AND strict=1 AND ((name='delivery' AND ncol=5) OR (name='sent' AND ncol=3))`).get().n===2&&
    unique.get('delivery','day')&&unique.get('delivery','digest')&&
    unique.get('sent','board')&&unique.get('sent','address')&&
    db.prepare(`SELECT 1 FROM pragma_foreign_key_list('sent')
      WHERE "from"='day' AND "table"='delivery' AND "to"='day'`).get()&&
    db.prepare('PRAGMA integrity_check(1)').get().integrity_check==='ok'&&
    !db.prepare('PRAGMA foreign_key_check').get())
}

// Check both byte and character lengths. SQLite's text length and GLOB
// stop at an embedded NUL. Only fixed column names enter these expressions.
const digest=field=>`(typeof(${field})='text' AND octet_length(${field})=64 AND length(${field})=64
  AND ${field} NOT GLOB '*[^0-9a-f]*')`

function verifyRows(db,through){
  check(!db.prepare(`SELECT 1 FROM sent WHERE day IS NULL
    OR NOT ${digest('board')} OR NOT ${digest('address')} LIMIT 1`).get())
  check(!db.prepare(`SELECT 1 FROM delivery d WHERE
    typeof(day)<>'text' OR octet_length(day)<>10 OR date(day,'+0 days') IS NOT day OR day>?
    OR NOT ${digest('digest')} OR (acknowledgement IS NOT NULL AND NOT ${digest('acknowledgement')})
    OR typeof(inbox)<>'integer' OR typeof(discovery)<>'integer' OR inbox<0 OR discovery<0
    OR inbox+discovery NOT BETWEEN 1 AND 200
    OR inbox+discovery<>(SELECT count(*) FROM sent s INDEXED BY sent_day WHERE s.day=d.day)
    LIMIT 1`).get(through))
}

function project(db){
  const latest=db.prepare(`SELECT day,
    CASE WHEN acknowledgement IS NULL THEN 'reserved' ELSE 'acknowledged' END AS state,
    inbox,discovery AS public FROM delivery ORDER BY day DESC LIMIT 1`).get()
  if(!latest)return
  const totals=db.prepare(`SELECT count(acknowledgement) AS days,
    coalesce(sum(inbox) FILTER (WHERE acknowledgement IS NOT NULL),0) AS inbox,
    coalesce(sum(discovery) FILTER (WHERE acknowledgement IS NOT NULL),0) AS public,
    count(*) FILTER (WHERE acknowledgement IS NULL) AS pendingDays,
    coalesce(sum(inbox+discovery) FILTER (WHERE acknowledgement IS NULL),0) AS pending
    FROM delivery`).get()
  check(Object.values(totals).every(n=>Number.isSafeInteger(n)&&n>=0))
  return {...totals,latest:{...latest}}
}

/** Read one snapshot through an inclusive UTC day. A future record invalidates
 * the entire observation. Only a verified empty ledger yields undefined. */
export function registryTotals(file,through){
  try{
    check(typeof file==='string'&&file.isWellFormed()&&isAbsolute(file)&&!file.startsWith('//'))
    check(typeof through==='string'&&/^\d{4}-\d\d-\d\d$/.test(through)&&
      new Date(through+'T00:00:00Z').toISOString().slice(0,10)===through)
    const before=snapshot(file)
    const db=new DatabaseSync(source(file),{readOnly:true,timeout:0})
    try{
      db.exec('PRAGMA trusted_schema=OFF; PRAGMA temp_store=MEMORY; PRAGMA query_only=ON; BEGIN')
      verifySchema(db,before.size)
      verifyRows(db,through)
      const result=project(db)
      const after=snapshot(file)
      check(before.dev===after.dev&&before.ino===after.ino&&before.ctimeNs===after.ctimeNs)
      return result
    }finally{db.close()}
  }catch{
    const error=Error('Registry totals unavailable')
    error.stack=error.toString()
    throw error
  }
}
