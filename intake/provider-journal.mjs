// Private operator state. Only the operator supplies a dedicated local file
// in a private directory. No source path, receipt, channel or response goes
// into SQLite. A stop has no expiry and can only be lifted by manual review.
import {DatabaseSync} from 'node:sqlite'
import address from '../public/intake.js'

const token=/^[a-z0-9][a-z0-9._-]{0,63}$/i
const boardKey=/^board\n([^\s\p{Cc}]+)\n[^\s\p{Cc}]*\n[^\s\p{Cc}]+$/u
const providerOf=value=>typeof value==='string'&&token.test(value)?value.toLowerCase():null

// Compare the same HTTPS pacing keys as providerBudget. A collector API
// need not share the public board's origin, so never infer one from the other.
function originOf(value){
  if(typeof value!=='string'||value.length>512||!/^https:\/\/[^/?#@\\\s\p{Cc}]+\/?$/iu.test(value))return null
  const url=URL.parse(value)
  if(!url?.hostname||url.hostname==='.'||url.hostname.endsWith('..'))return null
  if(url.hostname.endsWith('.'))url.hostname=url.hostname.slice(0,-1)
  return url.origin
}

function field(object,name,optional=false){
  if(!object||typeof object!=='object')throw Error()
  const entry=Object.getOwnPropertyDescriptor(object,name)
  if(optional&&!entry)return undefined
  if(!entry||!Object.hasOwn(entry,'value'))throw Error()
  return entry.value
}

function input(read){
  try{return read()}catch{throw TypeError('Invalid provider journal input')}
}

// Snapshot only the values needed for admission, before acquiring the writer.
// Keep exact board keys (including case, empty region and Unicode tenants).
function plan(options){
  const id=field(options,'id'),digest=field(options,'digest'),sources=field(options,'sources')
  if(typeof id!=='string'||!token.test(id)||typeof digest!=='string'||!/^[a-f0-9]{64}$/i.test(digest)||
    !Array.isArray(sources))throw Error()
  const count=field(sources,'length')
  if(!Number.isSafeInteger(count)||count<1||count>30)throw Error()
  const boards=new Map(),urls=new Set(),providers=new Set()
  for(let i=0;i<count;i++){
    const source=field(sources,i)
    if(Array.isArray(source))throw Error()
    const key=field(source,'key'),url=field(source,'url')
    if(typeof key!=='string'||key.length>1024||!key.isWellFormed()||/[@:/?#\\]/.test(key)||
      boards.has(key)||typeof url!=='string'||url.length>300||urls.has(url))throw Error()
    const provider=providerOf(boardKey.exec(key)?.[1])
    const target=URL.parse(url)
    if(!provider||target?.protocol!=='https:'||url!==target.origin&&url!==target.origin+target.pathname||
      /(^|\.)home\.arpa$/.test(target.hostname)||address.boardAddress(url)!==url)throw Error()
    boards.set(key,{provider,origin:target.origin})
    providers.add(provider)
    urls.add(url)
  }
  return {id,digest:digest.toLowerCase(),boards,providers}
}

const applicationId=0x4d41504a // MAPJ
const schema=`
  CREATE TABLE turns (
    id TEXT PRIMARY KEY, digest TEXT NOT NULL, planned INTEGER NOT NULL CHECK(planned BETWEEN 1 AND 30),
    state TEXT NOT NULL CHECK(state IN ('active','finished','interrupted'))
  ) STRICT;
  CREATE UNIQUE INDEX single_active_turn ON turns(state) WHERE state='active';
  CREATE TABLE attempts (
    key TEXT PRIMARY KEY, turn_id TEXT NOT NULL REFERENCES turns(id)
  ) STRICT;
  CREATE INDEX attempts_by_turn ON attempts(turn_id);
  CREATE TABLE stops (
    kind TEXT NOT NULL CHECK(kind IN ('provider','origin')), value TEXT NOT NULL,
    PRIMARY KEY(kind,value)
  ) STRICT;
  PRAGMA application_id=${applicationId};
  PRAGMA user_version=1;`

function reconciliation(){
  throw Object.assign(Error('Provider turn active or uncertain. Reconciliation required'),{code:'RECONCILIATION_REQUIRED'})
}

/**
 * Pass history() to planProposalTurn, then begin({id,digest,sources}) with its
 * selected sources, an operator-issued id (1-64 ASCII letters, digits, dot,
 * hyphen or underscore, starting with a letter or digit), and a 64-hex plan
 * digest. The operator verifies the digest and the approved source identity.
 * Pass allowed, onBegin and onStop unchanged to collectRound. Await the whole
 * round before finish(), or drain it and interrupt() on error. onBegin counts
 * even if a subsequent check suspends the board. No automatic retry.
 *
 * close() deliberately leaves an unfinished turn active. Its history remains
 * readable, but begin() throws RECONCILIATION_REQUIRED. Confirm that the
 * original writer has stopped before intervening. Take a SQLite backup
 * including committed WAL data. Match the active id and lowercase digest
 * to the approved plan. Keep all marks and reconcile any missing attempts
 * or refusals. If still uncertain, leave the turn active. Otherwise update
 * only that active row to 'interrupted' in an offline transaction and replan
 * from history() with a new id.
 */
export function openProviderJournal(file){
  if(typeof file!=='string'||!file.trim()||!file.isWellFormed()||file.includes('\0')||
    /^(?:[a-z][\w+.-]*:|:memory:|\/\/)/i.test(file))throw TypeError('Invalid provider journal file')
  let db
  // Serialize the entire check and reservation, never a network operation.
  function write(run){
    db.exec('BEGIN IMMEDIATE')
    try{
      const value=run()
      db.exec('COMMIT')
      return value
    }catch(error){
      if(db.isTransaction)db.exec('ROLLBACK')
      throw error
    }
  }
  try{
    db=new DatabaseSync(file,{timeout:0})
    db.exec('PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON')
    const app=db.prepare('PRAGMA application_id'),version=db.prepare('PRAGMA user_version')
    if(!app.get().application_id)write(()=>{
      if(app.get().application_id)return
      if(version.get().user_version||db.prepare('SELECT 1 FROM sqlite_schema LIMIT 1').get())throw Error()
      db.exec(schema)
    })
    if(app.get().application_id!==applicationId||version.get().user_version!==1)throw Error()
    // A concurrent history snapshot must not prevent a refusal from committing.
    if(db.prepare('PRAGMA journal_mode=WAL').get().journal_mode!=='wal')throw Error()
    const active=db.prepare("SELECT id FROM turns WHERE state='active'")
    const used=db.prepare('SELECT 1 FROM turns WHERE id=?')
    const reserve=db.prepare("INSERT INTO turns(id,digest,planned,state) VALUES(?,?,?,'active')")
    const tried=db.prepare('SELECT 1 FROM attempts WHERE key=?')
    const attempt=db.prepare('INSERT INTO attempts(key,turn_id) VALUES(?,?) ON CONFLICT(key) DO NOTHING')
    const complete=db.prepare('SELECT count(*) AS n FROM attempts WHERE turn_id=?')
    const end=db.prepare("UPDATE turns SET state=? WHERE id=? AND state='active'")
    const suspension="FROM stops WHERE (kind='provider' AND value=?) OR (kind='origin' AND value=?)"
    const matches=db.prepare('SELECT count(*) AS n '+suspension)
    const permit=db.prepare("SELECT 1 FROM turns WHERE id=? AND state='active' AND NOT EXISTS (SELECT 1 "+suspension+")")
    const hold=db.prepare("INSERT INTO stops(kind,value) VALUES('provider',?),('origin',?) ON CONFLICT DO NOTHING")
    function persist(pair){
      // Fewer than two inserts is safe only when both marks already exist
      // after the write. Never acknowledge a partial stop.
      if(hold.run(...pair).changes!==2&&matches.get(...pair).n!==2)throw Error('Incomplete provider stop')
    }
    // One SQLite snapshot, even when a second connection is recording a stop.
    const all=db.prepare("SELECT 'key' AS kind,key AS value FROM attempts UNION ALL SELECT kind,value FROM stops ORDER BY 1,2")
    function history(){
      const attempted=[],stoppedProviders=[],stoppedOrigins=[]
      for(const {kind,value} of all.iterate()){
        if(kind==='key')attempted.push(value)
        else if(kind==='provider')stoppedProviders.push(value)
        else stoppedOrigins.push(value)
      }
      return {attempted,stoppedProviders,stoppedOrigins}
    }

    function begin(options){
      const {id,digest,boards,providers}=input(()=>plan(options))
      write(()=>{
        if(active.get())reconciliation()
        if(used.get(id))throw Error('Provider turn id already used')
        for(const [key,{provider,origin}] of boards){
          if(tried.get(key))throw Error('Board already attempted')
          if(matches.get(provider,origin).n)throw Error('Provider or origin suspended')
        }
        if(!reserve.run(id,digest,boards.size).changes)throw Error('Cannot reserve provider turn')
      })

      const pending=[]
      function change(run){
        write(()=>{
          if(active.get()?.id!==id)throw Error('Provider turn closed')
          run()
        })
      }
      function allowed(name,target){
        const provider=providerOf(name),origin=originOf(target)
        return !!(db.isOpen&&!pending.length&&providers.has(provider)&&origin&&permit.get(id,provider,origin))
      }
      function onBegin(event){
        const key=input(()=>{
          const key=field(event,'key'),name=field(event,'provider',true)
          const board=boards.get(key)
          if(!board||name!==undefined&&providerOf(name)!==board.provider)throw Error()
          return key
        })
        change(()=>{
          if(!attempt.run(key,id).changes)throw Error('Board already attempted')
        })
      }
      function onStop(event){
        const pair=input(()=>{
          const provider=providerOf(field(event,'provider')),origin=originOf(field(event,'origin'))
          if(!providers.has(provider)||!origin)throw Error()
          return [provider,origin]
        })
        // A late refusal can add a new origin for an already stopped ATS.
        // On a failed write, veto further sends and retain the pair so that
        // an explicit interrupt can commit it together with the close.
        try{change(()=>persist(pair))}
        catch(error){pending.push(pair);throw error}
      }
      function settle(state){
        change(()=>{
          if(state==='finished'&&(pending.length||complete.get(id).n!==boards.size))
            throw Error('Incomplete provider turn')
          for(const pair of pending)persist(pair)
          if(!end.run(state,id).changes)throw Error('Cannot close provider turn')
        })
      }
      return {allowed,onBegin,onStop,finish:()=>settle('finished'),interrupt:()=>settle('interrupted')}
    }
    return {begin,history,close:()=>{if(db.isOpen)db.close()}}
  }catch{
    if(db?.isOpen)db.close()
    throw Error('Cannot open provider journal')
  }
}
