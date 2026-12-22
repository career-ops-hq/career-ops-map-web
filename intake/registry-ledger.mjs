// Private, single-owner register of referrals. An uncertain handoff must be
// reconciled with the recipient. Restarting cannot make it eligible to resend.
// This database never grants reading, admission, or publication authority.
import {DatabaseSync} from 'node:sqlite'
import {createHash} from 'node:crypto'
import {lstatSync} from 'node:fs'
import {isAbsolute} from 'node:path'

const application=0x4d415044 // MAPD
const hash=value=>createHash('sha256').update(value).digest('hex')
const isDigest=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value)
const check=ok=>{if(!ok)throw Error('Invalid registry referral')}
const schema=`
  CREATE TABLE delivery (
    day TEXT PRIMARY KEY, digest TEXT NOT NULL UNIQUE,
    inbox INTEGER NOT NULL CHECK(inbox>=0), discovery INTEGER NOT NULL CHECK(discovery>=0),
    acknowledgement TEXT, CHECK(inbox+discovery BETWEEN 1 AND 200)
  ) STRICT;
  CREATE TABLE sent (
    board TEXT PRIMARY KEY, address TEXT NOT NULL UNIQUE, day TEXT NOT NULL REFERENCES delivery(day)
  ) STRICT;
  CREATE INDEX sent_day ON sent(day);
  PRAGMA application_id=`+application+'; PRAGMA user_version=1;'

// Only the board and its public URL need deduplication. Never store the
// raw TSV or a submission receipt in this ledger. Digests are private too.
function pair({key,url}){
  check(typeof key==='string'&&/^board\n[^\s\p{Cc}]+\n[^\s\p{Cc}]*\n[^\s\p{Cc}]+$/u.test(key))
  const parsed=typeof url==='string'&&URL.parse(url)
  check(parsed?.protocol==='https:'&&(url===parsed.origin||url===parsed.origin+parsed.pathname))
  return [hash(key.toLowerCase()),hash(url.toLowerCase())]
}

// Bind the exact TSV bytes, decisions and registry policy into one receipt.
// Caller supplies the successful result of prepareRegistryBatch, not an
// arbitrary file from the inbox. This check also catches a swapped attachment.
function describe({batch,entries,policy}){
  const {day,count,inbox,public:discovery}=batch
  check(isDigest(policy)&&Array.isArray(entries)&&entries.length===count&&count>=1&&count<=200)
  check(typeof day==='string'&&/^\d{4}-\d\d-\d\d$/.test(day)&&
    new Date(day+'T00:00:00Z').toISOString().slice(0,10)===day)
  const lines={inbox:[],public:[]},keys=new Set(),urls=new Set(),rows=[]
  const ordered=entries.toSorted((a,b)=>a.key<b.key?-1:a.key>b.key?1:0)
  for(const entry of ordered){
    const [board,address]=pair(entry)
    check(!keys.has(board)&&!urls.has(address))
    keys.add(board)
    urls.add(address)
    rows.push([board,address])
    const {name,origin,evidence,url}=entry
    check(origin==='inbox'||origin==='public')
    const source=origin==='inbox'?'buzón web o CLI de career-ops':evidence
    check([url,name,source].every(v=>typeof v==='string'&&!/[\t\r\n]/.test(v)))
    lines[origin].push([url,name,source].join('\t')+'\n')
  }
  check(inbox===lines.inbox.join('')&&discovery===lines.public.join(''))
  const digest=hash(JSON.stringify(['registry-delivery-v1',day,policy,rows,inbox,discovery]))
  return {day,digest,inbox:lines.inbox.length,discovery:lines.public.length,rows}
}

export function registryDeliveryDigest(input){
  try{return describe(input).digest}catch{throw Error('Invalid registry referral')}
}

// This is an operator-owned file inside a private directory. Create it
// explicitly with mode 0600 once. Losing it must never initialize a new day.
export function openRegistryLedger(file,{initialize=false}={}){
  let db
  function write(run){
    db.exec('BEGIN IMMEDIATE')
    try{
      const result=run()
      db.exec('COMMIT')
      return result
    }catch(error){
      db.exec('ROLLBACK')
      throw error
    }
  }
  try{
    check(isAbsolute(file))
    const stats=lstatSync(file)
    check(stats.isFile()&&stats.nlink===1&&!(stats.mode&0o077))
    db=new DatabaseSync(file)
    db.exec('PRAGMA trusted_schema=OFF; PRAGMA busy_timeout=2500; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON')
    if(initialize)write(()=>{
      check(!stats.size&&!db.prepare('SELECT 1 FROM sqlite_schema LIMIT 1').get())
      db.exec(schema)
    })
    check(db.prepare('PRAGMA application_id').get().application_id===application&&
      db.prepare('PRAGMA user_version').get().user_version===1&&
      db.prepare('PRAGMA integrity_check(1)').get().integrity_check==='ok'&&
      !db.prepare('PRAGMA foreign_key_check').get()&&
      !db.prepare('SELECT 1 FROM delivery d WHERE inbox+discovery<>(SELECT count(*) FROM sent s WHERE s.day=d.day)').get())
    const wasSent=db.prepare('SELECT 1 FROM sent WHERE board=? OR address=?')
    const today=db.prepare('SELECT * FROM delivery WHERE day=?')
    const claim=db.prepare('INSERT INTO delivery(day,digest,inbox,discovery) VALUES(?,?,?,?)')
    const reserve=db.prepare('INSERT INTO sent VALUES(?,?,?)')
    const acknowledge=db.prepare('UPDATE delivery SET acknowledgement=? WHERE digest=? AND (acknowledgement IS NULL OR acknowledgement=?)')
    return {
      known(entry){return !!wasSent.get(...pair(entry))},
      status(day){
        const row=today.get(day)
        return row?{...row,state:row.acknowledgement?'acknowledged':'reserved'}:null
      },
      reserve(input,approval){
        try{
          const {day,digest,inbox,discovery,rows}=describe(input)
          check(digest===approval&&day===new Date().toISOString().slice(0,10))
          // Both groups share the one UTC-day slot. A failure at the last
          // row rolls back the entire claim, including the calendar slot.
          write(()=>{
            claim.run(day,digest,inbox,discovery)
            for(const [board,address] of rows)reserve.run(board,address,day)
          })
          return digest
        }catch{throw Error('Registry referral not reserved. Check review, day and previous deliveries')}
      },
      acknowledge(id,receipt){
        check(isDigest(id)&&isDigest(receipt))
        write(()=>check(acknowledge.run(receipt,id,receipt).changes===1))
      },
      close(){db.close()}
    }
  }catch{
    db?.close()
    throw Error('Cannot open registry ledger. Check the original private database')
  }
}
