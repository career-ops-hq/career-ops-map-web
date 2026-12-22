// Private timings for operator-initiated runs. No addresses, receipts, tokens,
// identities, descriptions or query strings go into this file. Its lifetime
// is independent of the cloud receipt TTL. A rerun gets a new id.
import {DatabaseSync} from 'node:sqlite'
import {join} from 'node:path'
import {randomUUID} from 'node:crypto'
import {validProof} from '../bridge/worker.mjs'

const running=new Set(['received','queued','finding','checking','branding','mapping','indexing','publishing','verifying'])
const terminal=new Set(['known','ready','review','paused','excluded','failed','empty','pending'])
const reasons=new Set(['known','existing','published','replayed','review','waiting','rejected','empty',
  'offline','error','interrupted','retry','unconfirmed','invalid','changed','expired','capacity'])
const idPattern=/^[a-f0-9]{32}$/
const samplePattern=/^[a-z0-9][a-z0-9-]{0,62}$/
const int=n=>Number.isSafeInteger(n)&&n>=0
const validDate=t=>int(t)&&t<8640000000000000
const validLabel=n=>typeof n==='string'&&n.trim().length>0&&n.length<=150&&!/[<>@?#\\/\u0000-\u001f]/.test(n)
const invalid=()=>{throw Error('Invalid run transition')}

export function projectProof(proof,items=[]){
  if(!validProof(proof))return null
  const clean=(v,n)=>typeof v==='string'&&!/[<>@\\\u0000-\u001f]|:\/\//.test(v)?v.trim().slice(0,n):''
  // Only short excerpts from the public card projection, with no posting
  // identifiers, external links, descriptions or employer-supplied markup.
  const examples=Array.isArray(items)?items.slice(0,3).map(r=>({
    title:clean(r?.title,115),location:clean(r?.location,82)
  })).filter(r=>r.title):[]
  return {name:proof.name,matches:proof.matches,countries:proof.countries,path:proof.profile.path,
    ...(proof.profile.logo?{logo:proof.profile.logo}:{}),version:proof.version,examples}
}

// Compute elapsed time from observed wall times only. The caller deliberately
// excludes existing employers and interrupted runs from speed comparisons.
export function distribution(values){
  const n=values.length
  if(!n)return {n:0,mean:null,median:null,p95:null}
  const a=values.slice().sort((x,y)=>x-y)
  const median=Math.round((a[(n-1)>>1]+a[n>>1])/2)
  return {n,mean:Math.round(a.reduce((sum,t)=>sum+t,0)/n),median,p95:a[Math.ceil(.95*n)-1]}
}

export function openJournal(directory,{clock=Date.now}={}){
  const db=new DatabaseSync(join(directory,'operator-history.sqlite'),{timeout:2500})
  db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON;
    CREATE TABLE IF NOT EXISTS trials (
      id TEXT PRIMARY KEY, request_key TEXT NOT NULL UNIQUE,
      kind TEXT NOT NULL CHECK(kind IN ('test','pilot')),
      sample TEXT, host TEXT NOT NULL, label TEXT NOT NULL,
      started INTEGER NOT NULL, updated INTEGER NOT NULL,
      state TEXT NOT NULL, reason TEXT, result TEXT, completed INTEGER,
      CHECK (updated >= started), CHECK(completed IS NULL OR completed >= started)
    );
    CREATE UNIQUE INDEX IF NOT EXISTS trial_writer ON trials((1)) WHERE completed IS NULL;
    CREATE INDEX IF NOT EXISTS trial_recent ON trials(started DESC);
    CREATE TABLE IF NOT EXISTS stages (
      seq INTEGER PRIMARY KEY, trial TEXT NOT NULL REFERENCES trials(id), state TEXT NOT NULL, at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS trial_stages ON stages(trial,seq);
    CREATE TABLE IF NOT EXISTS boards (
      trial TEXT PRIMARY KEY REFERENCES trials(id), ref TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS trial_refs ON boards(ref);
    CREATE TABLE IF NOT EXISTS flow (
      day TEXT PRIMARY KEY, web INTEGER NOT NULL, cli INTEGER NOT NULL
    )`)
  const put=db.prepare(`INSERT INTO trials(id,request_key,kind,sample,host,label,started,updated,state)
    VALUES(?,?,?,?,?,?,?,?,'received')`)
  const add=db.prepare('INSERT INTO stages(trial,state,at) VALUES(?,?,?)')
  const byKey=db.prepare('SELECT id FROM trials WHERE request_key=?')
  const current=db.prepare('SELECT id,state,updated FROM trials WHERE completed IS NULL')
  const mutate=db.prepare('UPDATE trials SET state=?,updated=?,completed=?,reason=?,result=?,'+
    'label=CASE WHEN sample IS NULL THEN coalesce(?,label) ELSE label END WHERE id=? AND completed IS NULL')
  const attach=db.prepare(`INSERT INTO boards(trial,ref)
    SELECT id,? FROM trials WHERE id=? AND kind='pilot' AND completed IS NULL ON CONFLICT DO NOTHING`)
  const attached=db.prepare(`SELECT t.id,t.host,b.ref FROM trials t JOIN boards b ON t.id=b.trial
    WHERE b.ref IN (SELECT value FROM json_each(?)) ORDER BY t.started DESC,t.rowid DESC LIMIT 300`)
  const changes=db.prepare('SELECT state,at FROM stages WHERE trial=? ORDER BY seq')
  const sum=db.prepare(`INSERT INTO flow VALUES(?,?,?) ON CONFLICT(day) DO UPDATE SET
    web=max(web,excluded.web),cli=max(cli,excluded.cli) WHERE excluded.web>web OR excluded.cli>cli`)
  const rollup=db.prepare('SELECT day,web,cli FROM flow ORDER BY day')
  const columns='id,kind,sample,host,label,started,updated,state,reason,result,completed'
  const items=db.prepare('SELECT '+columns+' FROM trials ORDER BY started DESC,rowid DESC LIMIT ? OFFSET ?')
  const one=db.prepare('SELECT '+columns+' FROM trials WHERE id=?')
  const tally=db.prepare('SELECT count(*) n FROM trials')
  const byState=db.prepare('SELECT kind,state,count(*) n FROM trials GROUP BY kind,state')
  const speeds=db.prepare(`SELECT kind,completed-started ms FROM trials
    WHERE state='ready' AND reason IN ('published','replayed')`)
  // Sum repeated phases per run before comparing their average durations.
  // Only fully verified new deliveries can contribute to these aggregates.
  const stages=db.prepare(`WITH intervals AS (
      SELECT t.kind,s.trial,s.state,lead(s.at) OVER(PARTITION BY s.trial ORDER BY s.seq)-s.at ms
      FROM stages s JOIN trials t ON t.id=s.trial
      WHERE t.state='ready' AND t.reason IN ('published','replayed')
    ), spent AS (
      SELECT kind,trial,state,sum(ms) ms FROM intervals WHERE ms IS NOT NULL GROUP BY kind,trial,state
    ) SELECT kind,state,count(*) n,sum(ms) ms FROM spent GROUP BY kind,state ORDER BY ms DESC,state`)
  let summaryCache=null
  const atom=fn=>{
    db.exec('BEGIN IMMEDIATE')
    try{const value=fn();db.exec('COMMIT');return value}
    catch(e){db.exec('ROLLBACK');throw e}
  }
  function display(row){
    if(!row)return null
    return {...row,result:row.result?JSON.parse(row.result):null,events:changes.all(row.id)}
  }
  function start({key,kind,sample=null,host,label},received){
    if(typeof key!=='string'||!idPattern.test(key)||!['test','pilot'].includes(kind)||
      sample!==null&&(typeof sample!=='string'||!samplePattern.test(sample))||kind==='test'&&!sample||
      typeof host!=='string'||host.length>253||!/^([a-z0-9-]+\.)+[a-z]{2,}$/.test(host)||!validLabel(label))invalid()
    return atom(()=>{
      const previous=byKey.get(key)
      if(previous)return {id:previous.id,status:'repeat'}
      const active=current.get()
      if(active)return {id:active.id,status:'busy'}
      const id=randomUUID(),stamp=clock()
      if(!validDate(stamp))invalid()
      // Only a trusted form adapter can supply this observation. Reject
      // clock skew and stale timestamps rather than attributing idle time.
      const now=validDate(received)&&received<=stamp&&stamp-received<=30000?received:stamp
      put.run(id,key,kind,sample,host,label,now,now)
      add.run(id,'received',now)
      summaryCache=null
      return {id,status:'new'}
    })
  }
  function record(id,state,{reason=null,proof=null,at=clock(),items,label}={}){
    const done=terminal.has(state)
    if((!done&&!running.has(state))||!validDate(at)||!(done?reasons.has(reason):reason===null)||
      (state==='ready'?!validProof(proof):proof!==null))invalid()
    return atom(()=>{
      const row=current.get()
      if(!row||row.id!==id)return false
      if(row.state===state)return false
      at=Math.max(row.updated,at)
      const result=proof?JSON.stringify(projectProof(proof,items)):null
      const name=state==='known'?label:proof?.name
      const displayName=validLabel(name)?name.trim():null
      if(!mutate.run(state,at,done?at:null,reason,result,displayName,id).changes)return false
      add.run(id,state,at)
      summaryCache=null
      return true
    })
  }
  // Recover once, only after the owner has acquired its exclusive listener.
  // Time when the process was down cannot be attributed to an ingestion stage.
  function recover(){
    const row=current.get()
    return !!row&&record(row.id,'paused',{reason:'interrupted',at:row.updated})
  }
  function observe(days){
    // A receipt expires after 30 days. Keep only the largest *observed* daily
    // total, never sum repeated polls. Never invent days missed while offline.
    if(!Array.isArray(days)||days.length>32)invalid()
    atom(()=>{
      for(const row of days){
        if(!row||typeof row.day!=='string'||!/^\d{4}-\d\d-\d\d$/.test(row.day)||!int(row.web)||!int(row.cli))invalid()
        if(sum.run(row.day,row.web,row.cli).changes)summaryCache=null
      }
    })
  }
  // This private join survives a Studio restart without storing a receipt
  // or an address. Never include a board reference in a browser projection.
  function associate(id,ref){
    if(typeof ref!=='string'||!/^[a-f0-9]{64}$/.test(ref))invalid()
    return attach.run(ref,id).changes===1
  }
  function links(refs){
    if(!Array.isArray(refs)||refs.length>100)invalid()
    const groups=new Map()
    for(const {ref,id,host} of attached.iterate(JSON.stringify(refs))){
      if(!groups.has(ref))groups.set(ref,{host,ids:[]})
      groups.get(ref).ids.push(id)
    }
    return groups
  }
  function page(limit=30,offset=0){
    if(!int(offset)||!int(limit)||limit<1||limit>100)invalid()
    return {total:tally.get().n,items:items.all(limit,offset).map(display)}
  }
  function summary(){
    // The operator owns the only writer. A fresh reader probe or another
    // browser tab should not rescan the entire run history.
    if(summaryCache)return summaryCache
    const values={test:[],pilot:[]}
    for(const {kind,ms} of speeds.iterate())values[kind].push(ms)
    return summaryCache={days:rollup.all(),groups:byState.all(),stages:stages.all(),
      speed:{test:distribution(values.test),pilot:distribution(values.pilot)}}
  }
  return {start,record,recover,observe,associate,links,page,summary,run:id=>display(one.get(id)),active:()=>current.get()?.id??null,
    close:()=>db.close()}
}
