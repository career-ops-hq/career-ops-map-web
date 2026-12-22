// Private company inbox. Its SQLite file belongs to the publisher, never to
// an immutable map edition or an ephemeral function. Only public link data
// and publication evidence are retained. Receipts contain no person or session.
import {DatabaseSync} from 'node:sqlite'
import {randomBytes} from 'node:crypto'
import {mkdirSync} from 'node:fs'
import {join} from 'node:path'
import {digest} from '../artifacts.mjs'
import {sha} from '../catalog-source.mjs'
import intake from '../public/intake.js'
import {brandWriter} from './brand-identity.mjs'
import {validImpact} from './impact.mjs'

// A tenant URL may later change hands. The first promoted reading binds
// this receipt to one verified identity even after a worker recomputes
// its display name, posting reference, count and version. Keep it private.
export function admissionIdentity({url,key,brandKey,name,domain,linked}){
  return sha(JSON.stringify([url,key,brandKey,name,domain??null,linked]))
}

const token=()=>randomBytes(24).toString('base64url')
export const receiptPattern=/^[\w-]{32}$/
const working=['queued','finding','checking','branding','mapping','indexing']
const settled=['review','excluded','empty','publishing','ready','paused']
const states=new Set([...working,...settled])
const pending=working.map(s=>"'"+s+"'").join(',')

// Only an operator may revisit a batch after a new reader is installed.
// A preview is read-only. Group website and ATS aliases by board, ignore
// in-flight checks and keep the original ticket and discovery evidence.
// Never mark links as manually approved or promote other review reasons.
export function revisitUnsupported(dir,{ats,accept,limit}){
  if(!Number.isSafeInteger(limit)||limit<0||limit>25)throw Error('Use a batch of at most 25 boards')
  const db=new DatabaseSync(join(dir,'inbox.sqlite'),{readOnly:!limit,timeout:3000})
  try{
    const active=new Set()
    for(const row of db.prepare("SELECT url,json_extract(data,'$.careers') AS board FROM lead WHERE state IN ("+pending+")").iterate()){
      active.add(row.url)
      if(row.board)active.add(row.board)
    }
    const leads=db.prepare("SELECT url,data FROM lead WHERE state='review' AND json_extract(data,'$.reason')='unsupported' "+
      "AND json_extract(data,'$.ats')=? ORDER BY created,url")
    const eligible=new Set(),batch=[]
    for(const {url,data} of leads.iterate(ats)){
      const {careers}=JSON.parse(data)
      if(!careers||active.has(careers)||eligible.has(careers)||!accept(url,careers))continue
      eligible.add(careers)
      if(batch.length<limit)batch.push({url,data})
    }
    let queued=0
    if(batch.length){
      // A receipt can change after the preview. Require the exact evidence
      // just inspected and update the bounded batch as a single transaction.
      const requeue=db.prepare("UPDATE lead SET state='queued',updated=?,data=json_remove(data,'$.reason'),"+
        "attempts=0,lease=NULL,until=0 WHERE state='review' AND url=? AND data=?")
      db.exec('BEGIN IMMEDIATE')
      for(const {url,data} of batch)queued+=requeue.run(Date.now(),url,data).changes
      db.exec('COMMIT')
    }
    return {ats,eligible:eligible.size,queued}
  }finally{db.close()}
}

export function openInbox(dir,{now=Date.now}={}){
  if(!dir)throw Error('Missing private company directory')
  mkdirSync(dir,{recursive:true,mode:0o700})
  const db=new DatabaseSync(join(dir,'inbox.sqlite'),{timeout:3000})
  db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON')
  db.exec(
    'CREATE TABLE IF NOT EXISTS lead ('+
    'url TEXT PRIMARY KEY, ticket TEXT UNIQUE NOT NULL, created INTEGER NOT NULL, updated INTEGER NOT NULL,'+
    'state TEXT NOT NULL, edition TEXT NOT NULL, data TEXT NOT NULL, lease TEXT, until INTEGER NOT NULL DEFAULT 0,'+
    'attempts INTEGER NOT NULL DEFAULT 0);'+
    'CREATE INDEX IF NOT EXISTS by_state ON lead(state,until);'+
    "CREATE INDEX IF NOT EXISTS by_artwork ON lead(updated) WHERE state='ready' AND json_extract(data,'$.background')=1;"+
    'CREATE TABLE IF NOT EXISTS impact (event TEXT PRIMARY KEY, total INTEGER NOT NULL);'+
    'CREATE TABLE IF NOT EXISTS provider_pause (host_key TEXT PRIMARY KEY, until INTEGER NOT NULL);'+
    'CREATE TABLE IF NOT EXISTS mark (domain TEXT PRIMARY KEY, id TEXT UNIQUE, bytes BLOB NOT NULL, origin TEXT NOT NULL);'+
    'CREATE TABLE IF NOT EXISTS spend (domain TEXT PRIMARY KEY, month TEXT NOT NULL, reserved INTEGER NOT NULL);'+
    // A Brand lookup includes its images. Keep a separate, non-renewing
    // ledger, even when the response is partial or a request times out.
    'CREATE TABLE IF NOT EXISTS board_site (board TEXT PRIMARY KEY,domain TEXT NOT NULL,name TEXT NOT NULL,bio TEXT,linkedin TEXT);'+
    'CREATE TABLE IF NOT EXISTS board_intro (board TEXT PRIMARY KEY,name TEXT NOT NULL,bio TEXT NOT NULL);'+
    'CREATE TABLE IF NOT EXISTS board_mark (board TEXT PRIMARY KEY,name TEXT NOT NULL,wordmark BLOB NOT NULL);'+
    'CREATE TABLE IF NOT EXISTS brand_search (board TEXT PRIMARY KEY,reserved INTEGER NOT NULL);'+
    'CREATE TABLE IF NOT EXISTS kit_spend (domain TEXT PRIMARY KEY,reserved INTEGER NOT NULL);'+
    'CREATE TABLE IF NOT EXISTS kit_pending (domain TEXT PRIMARY KEY REFERENCES kit_spend(domain),'+
    'board TEXT NOT NULL,name TEXT NOT NULL,due INTEGER NOT NULL,round INTEGER NOT NULL);'+
    'CREATE TABLE IF NOT EXISTS kit (board TEXT PRIMARY KEY,domain TEXT NOT NULL UNIQUE,name TEXT NOT NULL,'+
    'metadata TEXT NOT NULL,wordmark BLOB,banner BLOB);')
  const bump=db.prepare('INSERT INTO impact VALUES(?,1) ON CONFLICT(event) DO UPDATE SET total=total+1')
  const insert=db.prepare("INSERT INTO lead (url,ticket,created,updated,state,edition,data) VALUES(?,?,?,?,'queued',?,'{}') ON CONFLICT(url) DO NOTHING")
  const find=db.prepare('SELECT * FROM lead WHERE ticket=?')
  const byURL=db.prepare('SELECT * FROM lead WHERE url=?')
  const taking="UPDATE lead SET state='finding',updated=?,lease=?,until=?,attempts=attempts+1 "
  const claim=db.prepare(taking+
    'WHERE ticket=(SELECT ticket FROM lead WHERE state IN ('+pending+') AND until<=? ORDER BY updated LIMIT 1) RETURNING *')
  // The Studio already chose a URL. Check its edition, retry deadline and
  // ownership in the write itself, never by peeking at the FIFO head.
  const claimLead=db.prepare(taking+
    'WHERE url=? AND edition=? AND state IN ('+pending+') AND until<=? RETURNING *')
  const ownsLead=db.prepare('SELECT 1 FROM lead WHERE url=? AND edition=? AND lease=? AND until>?')
  function take(statement,...keys){
    const when=now()
    const row=statement.get(when,token(),when+60_000,...keys,when)
    return row?{...row,data:JSON.parse(row.data)}:null
  }
  const next=db.prepare('SELECT MIN(until) due FROM lead WHERE state IN ('+pending+')')
  const transition='UPDATE lead SET state=?,data=?,updated=?,lease=?,until=? WHERE ticket=? AND lease=?'
  const advance=db.prepare(transition)
  const advanceLead=db.prepare(transition+' AND edition=? AND until>?')
  const artworkTasks=db.prepare("SELECT ticket,json_extract(data,'$.imported') board,json_extract(data,'$.name') name "+
    "FROM lead WHERE state='ready' AND json_extract(data,'$.background')=1 ORDER BY updated")
  const finish=db.prepare("UPDATE lead SET data=json_remove(data,'$.background') "+
    "WHERE ticket=? AND state='ready' AND json_extract(data,'$.imported')=?")
  const readIcon=db.prepare('SELECT id,bytes,origin FROM mark WHERE domain=?')
  const readPublic=db.prepare('SELECT bytes FROM mark WHERE id=?')
  const persist=db.prepare('INSERT OR IGNORE INTO mark VALUES(?,?,?,?)')
  // Charge against the bound before any I/O. A crash or uncertain provider
  // response must never repeat an external charge on restart.
  const reserve=db.prepare('INSERT OR IGNORE INTO spend SELECT ?,?,? WHERE '+
    '(SELECT count(*) FROM spend)<? AND NOT EXISTS(SELECT 1 FROM mark WHERE domain=?) '+
    'AND NOT EXISTS(SELECT 1 FROM kit_spend WHERE domain=?)')
  // A separate allowance caps optional name searches. Charge once per
  // verified board, even across a rename, crash or ambiguous response.
  // Stop proposing domains once the kit allowance is exhausted.
  const reserveSearch=db.prepare('INSERT OR IGNORE INTO brand_search SELECT ?,? WHERE '+
    '(SELECT count(*) FROM brand_search)<? AND (SELECT count(*) FROM kit_spend)<?')
  // A failed logo lookup may still have cost credits. Check its reservation
  // in the insert so another connection cannot claim the domain in between.
  const reserveKit=db.prepare('INSERT OR IGNORE INTO kit_spend SELECT ?,? WHERE '+
    '(SELECT count(*) FROM kit_spend)<? AND NOT EXISTS(SELECT 1 FROM kit WHERE domain=?) '+
    'AND NOT EXISTS(SELECT 1 FROM spend WHERE domain=?)')
  // Only an explicit non-billable "indexing" response releases one
  // follow-up. Consume it before making a request. Never assume a process
  // that died in flight failed to reach the provider.
  const postpone=db.prepare('INSERT OR IGNORE INTO kit_pending SELECT domain,?,?,?,? FROM kit_spend '+
    'WHERE domain=? AND reserved>=? AND NOT EXISTS(SELECT 1 FROM kit WHERE domain=kit_spend.domain)')
  const pendingKits=db.prepare('SELECT * FROM kit_pending p JOIN kit_spend s USING(domain) '+
    'WHERE s.reserved>=? AND NOT EXISTS(SELECT 1 FROM kit WHERE domain=p.domain) ORDER BY due')
  const claimKit=db.prepare('DELETE FROM kit_pending WHERE board=? AND domain=? AND name=? AND round=? AND due<=? '+
    'AND EXISTS(SELECT 1 FROM kit_spend WHERE domain=kit_pending.domain AND reserved>=?) '+
    'AND NOT EXISTS(SELECT 1 FROM kit WHERE domain=kit_pending.domain)')
  const putKit=db.prepare('INSERT OR IGNORE INTO kit VALUES(?,?,?,?,?,?)')
  const hasKit=db.prepare('SELECT 1 FROM kit WHERE board=? AND domain=? AND name=?')
  const hasSite=db.prepare('SELECT 1 FROM board_site WHERE board=? AND domain=? AND name=?')
  const intro=db.prepare('INSERT OR IGNORE INTO board_intro VALUES(?,?,?)')
  const insertSite=db.prepare('INSERT OR IGNORE INTO board_site VALUES(?,?,?,?,?)')
  const hasWordmark=db.prepare('SELECT 1 FROM board_mark WHERE board=? AND name=? '+
    'UNION ALL SELECT 1 FROM kit WHERE board=? AND name=? AND wordmark IS NOT NULL')
  const insertWordmark=db.prepare('INSERT OR IGNORE INTO board_mark VALUES(?,?,?)')
  function status(row){
    if(!row)return null
    const {state,ticket,url}=row
    const data=JSON.parse(row.data)
    // An explicit response allowlist keeps board paths, aliases, evidence,
    // error details, timestamps and payment metadata out of the web API.
    const view={ticket,state,host:new URL(url).hostname,found:!!data.careers}
    if((state==='checking'||state==='review')&&intake.providerName(data.ats))view.ats=data.ats
    if(data.name)view.name=data.name
    if(data.careers)view.boardHost=new URL(data.careers).hostname
    // A provider can finish after the map. A repaired thumbnail must be
    // visible on an already issued receipt without re-importing its jobs.
    const brandKey=data.careers&&'board:'+sha(data.careers)
    const icon=data.added&&brandKey?readIcon.get(brandKey)?.id:data.icon
    if(icon&&(!brandKey||!brands.brandSource({brandKey,url:data.careers,name:data.name}).brandConflict))view.icon=icon
    if(data.foundJobs>0)view.foundJobs=data.foundJobs
    if((state==='mapping'||state==='indexing')&&Array.isArray(data.titles))
      view.titles=data.titles.slice(0,2).filter(t=>typeof t==='string').map(t=>t.slice(0,128))
    if(state==='ready'){
      view.matches=data.matches
      view.countries=data.countries
      if(data.org)view.org=data.org
      if(data.country)view.country=data.country
      if(data.added){
        view.added=true
        view.imported=!!data.careers&&data.imported==='board:'+sha(data.careers)
        if(view.imported&&data.background)view.preparingProfile=true
      }
      if(Array.isArray(data.examples))view.examples=data.examples.slice(0,2)
        .filter(row=>typeof row?.title==='string'&&row.title.trim())
        .map(row=>({title:row.title.slice(0,128),location:typeof row.location==='string'?row.location.slice(0,96):''}))
      if(data.country&&Number.isSafeInteger(data.city?.id)&&data.city.id>0&&typeof data.city.name==='string')
        view.city={id:data.city.id,name:data.city.name.slice(0,100)}
      view.version=data.version
    }
    return view
  }
  const brands=brandWriter(db)
  const archive=db.prepare("UPDATE mark SET domain='archive:'||id WHERE domain=?")
  return {
    ...brands,
    close:()=>db.close(),
    // Workers roll over with the catalog. A host's Retry-After must survive
    // that handoff. No URL, tenant name or response body is needed here.
    cooldowns:{
      get:host=>db.prepare('SELECT until FROM provider_pause WHERE host_key=?').get(sha(host))?.until,
      hold(host,until){
        db.prepare('DELETE FROM provider_pause WHERE until<=?').run(now())
        db.prepare('INSERT INTO provider_pause VALUES(?,?) ON CONFLICT(host_key) DO UPDATE SET until=max(until,excluded.until)')
          .run(sha(host),until)
      }
    },
    count(event){
      if(!validImpact(event))throw Error('Unknown company action')
      bump.run(event)
    },
    submit(url,edition,{markFresh=false}={}){
      if(!url||intake.boardAddress(url)!==url)throw Error('Invalid company address')
      const when=now()
      const fresh=insert.run(url,token(),when,when,edition).changes===1
      const view=status(byURL.get(url))
      // Only the request that won the insert can claim a new contribution.
      // Polling and resubmitting the address do not grant this distinction.
      if(markFresh)view.fresh=fresh
      return view
    },
    status:ticket=>receiptPattern.test(ticket)?status(find.get(ticket)):null,
    // A previous map's successful receipt cannot be used to open a different
    // set of jobs. Recheck against the new edition, retaining the ticket.
    reconcile(edition,added=[],activeEdition=null){
      // A new local edition can resolve a previous lead via the exact
      // board it cited or a now verified two-way domain. Leave every
      // unrelated review alone, even if a different company was added.
      const boards=added.map(s=>s.url)
      const homes=added.filter(s=>s.linked&&s.domain).flatMap(s=>['https://'+s.domain+'/','https://www.'+s.domain+'/'])
      // Record the causal import on the staging receipt alone. The parent
      // process grants ownership only after the new catalog wins promotion.
      // An alias that also leads to this employer still resolves normally.
      const evidence=added.map(s=>({url:s.url,key:s.key,ref:s.ref,brandKey:s.brandKey,admission:admissionIdentity(s)}))
      return db.prepare("UPDATE lead SET edition=?,state='queued',updated=?,lease=NULL,until=0,attempts=0,"+
        "data=json_remove(CASE WHEN state='indexing' AND json_extract(data,'$.next')=? THEN "+
          "json_set(data,'$.imported',(SELECT json_extract(s.value,'$.brandKey') FROM json_each(?) s "+
          "WHERE json_extract(s.value,'$.url')=json_extract(data,'$.careers') "+
          "AND json_extract(s.value,'$.ref')=json_extract(data,'$.ref') "+
          "AND json_extract(s.value,'$.admission')=json_extract(data,'$.admission') "+
          "AND json_extract(s.value,'$.key')=json_extract(data,'$.source') LIMIT 1)) ELSE data END,"+
        "'$.icon','$.name','$.matches','$.org','$.version','$.ref','$.countries','$.country','$.added','$.foundJobs','$.next','$.titles','$.examples','$.city') "+
        "WHERE edition<>? AND state NOT IN ('excluded','paused') "+
        "AND (state NOT IN ('review','empty','publishing') OR substr(edition,1,64)<>substr(?,1,64) "+
        "OR (state='review' AND (json_extract(data,'$.careers') IN (SELECT value FROM json_each(?)) "+
        "OR (url IN (SELECT value FROM json_each(?)) AND json_extract(data,'$.reviewed') IS NULL))))")
        .run(edition,now(),activeEdition,JSON.stringify(evidence),edition,edition,JSON.stringify(boards),JSON.stringify(homes)).changes
    },
    due:()=>next.get().due,
    take:()=>take(claim),
    takeLead(url,edition){
      if(typeof url!=='string'||!url||typeof edition!=='string'||!edition)return null
      const job=take(claimLead,url,edition)
      if(job)job.scoped=true
      return job
    },
    ownsLead(job){
      return !!job.lease&&!!ownsLead.get(job.url,job.edition,job.lease,now())
    },
    step(job,state,details={},delay=0){
      if(!states.has(state))throw Error('Invalid progress state')
      const end=settled.includes(state)||state==='queued'
      const data={...job.data,...details}
      const when=now()
      // Publication means a successful search, not just a built index.
      // Retain the first latency across later catalog or artwork refreshes.
      if(state==='ready'&&data.added&&data.careers&&data.imported==='board:'+sha(data.careers))
        data.publishedAt??=when
      const args=[state,JSON.stringify(data),when,end?null:job.lease,
        when+(end?delay:state==='indexing'?210_000:60_000),job.ticket,job.lease]
      // An expired Studio lease cannot be renewed by a late callback, even
      // when no other reader has claimed it yet.
      const result=job.scoped?advanceLead.run(...args,job.edition,when):advance.run(...args)
      if(result.changes!==1)throw Error('Lost company lease')
      job.state=state
      job.data=data
      if(end)job.lease=null
    },
    // A temporary interruption is retried on the worker, even with no open
    // browser. A permanent failure remains visible and available for review.
    failed(job){
      if(!job.lease)return
      if(job.attempts>=3)this.step(job,'paused',{reason:'incomplete'})
      else this.step(job,'queued',{},job.attempts*5000)
    },
    retry(ticket){
      return db.prepare("UPDATE lead SET state='queued',updated=?,attempts=0,until=0 WHERE ticket=? AND state='paused'").run(now(),ticket).changes
    },
    // An operator may supply new evidence or request fresh discovery.
    // Keep the original URL and ticket. This is a queued check, never
    // authority to activate a board or override the registry's decisions.
    revisit(url,board=null){
      if(!url||intake.boardAddress(url)!==url||board!==null&&(!board||intake.boardAddress(board)!==board))
        throw Error('Expected a clean website and board')
      const data=board?{careers:board,reviewed:true}:{}
      const requeue=db.prepare("UPDATE lead SET state='queued',updated=?,data=?,attempts=0,lease=NULL,until=0 "+
        "WHERE url=? AND state IN ('review','paused')")
      return requeue.run(now(),JSON.stringify(data),url).changes===1
    },
    review:()=>db.prepare("SELECT url,json_extract(data,'$.careers') AS careers FROM lead WHERE state='review' ORDER BY url").all(),
    nextArtwork(active){
      for(const row of artworkTasks.iterate()){
        const source=active.find(s=>s.brandKey===row.board&&s.name===row.name)
        if(source)return {source,ticket:row.ticket}
      }
      return null
    },
    finishArtwork({ticket,source}){
      return finish.run(ticket,source.brandKey).changes===1
    },
    hasIntro({brandKey,name}){
      return !!db.prepare('SELECT 1 FROM board_intro WHERE board=? AND name=?').get(brandKey,name)
    },
    reserve(domain,limit){
      if(!Number.isSafeInteger(limit)||limit<1)return false
      const time=now(),month=new Date(time).toISOString().slice(0,7)
      // A new calendar month, process or map edition cannot renew a one-off allowance.
      return reserve.run(domain,month,time,limit,domain,domain).changes===1
    },
    reserveBrandSearch({url,brandKey},limit,kitLimit){
      return brandKey==='board:'+sha(url)&&Number.isSafeInteger(limit)&&limit>0&&
        Number.isSafeInteger(kitLimit)&&kitLimit>0&&reserveSearch.run(brandKey,now(),limit,kitLimit).changes===1
    },
    reserveKit(domain,limit){
      return Number.isSafeInteger(limit)&&limit>0&&reserveKit.run(domain,now(),limit,domain,domain).changes===1
    },
    deferKit({brandKey,domain,name,url},delay,round){
      if(!domain||!name||brandKey!=='board:'+sha(url)||!Number.isSafeInteger(delay)||delay<5000||
        delay>=86_400_000||![1,2].includes(round))return false
      const due=now()+delay
      return postpone.run(brandKey,name,due,round,domain,due-86_400_000).changes===1
    },
    nextKit(active){
      // Only the live edition can authorize completion for this exact
      // tenant. An abandoned candidate or a namesake grants no rights.
      const when=now()
      for(const row of pendingKits.iterate(when-86_400_000)){
        const live=active.find(s=>s.brandKey===row.board&&s.name===row.name)
        const source=live&&brands.brandSource(live)
        if(source?.domain===row.domain)return {source,round:row.round,wait:Math.max(0,row.due-when)}
      }
      return null
    },
    claimKit({brandKey,domain,name},round){
      const when=now()
      return claimKit.run(brandKey,domain,name,round,when,when-86_400_000).changes===1
    },
    hasKit(source){
      const {brandKey,domain,name,kitOwner}=brands.brandSource(source)
      return !!kitOwner||!!hasKit.get(brandKey,domain,name)
    },
    // Copy only the square tile for a second verified tenant. The full
    // profile is read from the original kit, so both pages use one palette,
    // bio and banner. A board-only placeholder never crosses tenants.
    reuseKit(source){
      const {brandKey,kitOwner}=brands.brandSource(source)
      if(!kitOwner||kitOwner===brandKey)return false
      const icon=readIcon.get(kitOwner)
      if(icon&&['logo.dev','cache'].includes(icon.origin))
        this.replaceBrand(brandKey,{bytes:Buffer.from(icon.bytes),source:icon.origin})
      return true
    },
    hasSite(source){
      const {brandKey,name,domain}=brands.brandSource(source)
      return !!hasSite.get(brandKey,domain,name)
    },
    saveSite({brandKey,name,domain,url},{bio,linkedin}){
      if(!domain||!name||brandKey!=='board:'+sha(url)||!bio&&!linkedin)throw Error('Missing company site evidence')
      return insertSite.run(brandKey,domain,name,bio||null,linkedin||null).changes===1
    },
    saveIntro({brandKey,name,url},bio){
      if(!name||brandKey!=='board:'+sha(url)||!bio||bio.length>400)throw Error('Missing board evidence')
      return intro.run(brandKey,name,bio).changes===1
    },
    hasWordmark(source){
      const {brandKey,name,kitOwner,kitName}=brands.brandSource(source)
      return !!hasWordmark.get(brandKey,name,kitOwner||brandKey,kitName||name)
    },
    saveWordmark({brandKey,name,url},bytes){
      if(!name||brandKey!=='board:'+sha(url)||!Buffer.isBuffer(bytes))throw Error('Missing board evidence')
      return insertWordmark.run(brandKey,name,bytes).changes===1
    },
    saveKit(source,kit){
      const {brandKey,domain,name,url}=source
      if(!domain||!name||brandKey!=='board:'+sha(url))throw Error('Missing company evidence')
      // Deliberately omit the raw response, sealed CDN URLs and provider
      // account metadata. The square icon already has its own route.
      const {colors,bio,linkedin,indexed,mark,banner,icon}=kit
      if(!bio&&!colors?.length&&!linkedin&&!mark&&!banner&&!icon)return false
      db.exec('BEGIN IMMEDIATE')
      try{
        const added=putKit.run(brandKey,domain,name,JSON.stringify({colors,bio,linkedin,indexed}),mark||null,banner||null)
        if(added.changes){
          db.prepare('DELETE FROM kit_pending WHERE domain=?').run(domain)
          if(icon){
            this.replaceBrand(brandKey,icon)
            // Two independently verified tenants can be waiting on the
            // same delayed response. Publish its icon for both atomically.
            const employer=brands.brandSource(source).brandName||name
            const others=db.prepare('SELECT board FROM brand_binding WHERE board<>? AND domain=? AND employer=?')
            for(const other of others.all(brandKey,domain,employer))this.replaceBrand(other.board,icon)
          }
        }
        db.exec('COMMIT')
        return added.changes===1
      }catch(error){db.exec('ROLLBACK');throw error}
    },
    brand(domain){
      const item=readIcon.get(domain)
      return item?{...item,bytes:Buffer.from(item.bytes),mime:'image/webp'}:null
    },
    replaceBrand(domain,icon){
      // Never invalidate a URL that a visitor has already opened.
      db.exec('SAVEPOINT replace_brand')
      try{
        const old=readIcon.get(domain)
        if(old&&Buffer.from(old.bytes).equals(icon.bytes)){
          // The API and the board may happen to supply identical pixels.
          db.prepare('UPDATE mark SET origin=? WHERE domain=?').run(icon.source,domain)
          db.exec('RELEASE replace_brand')
          return old.id
        }
        if(old)archive.run(domain)
        // Restoring an earlier image must also restore its stable URL.
        const prior=digest(domain+'\0'+digest(icon.bytes))
        db.prepare('UPDATE mark SET domain=?,origin=? WHERE domain=? AND id=?').run(domain,icon.source,'archive:'+prior,prior)
        const id=this.saveBrand(domain,icon)
        db.exec('RELEASE replace_brand')
        return id
      }catch(error){db.exec('ROLLBACK TO replace_brand; RELEASE replace_brand');throw error}
    },
    saveBrand(domain,{bytes,source}){
      // Include the domain so two companies using identical artwork can
      // still be cached independently. Never expose a filesystem pathname.
      const id=digest(domain+'\0'+digest(bytes))
      persist.run(domain,id,bytes,source)
      return readIcon.get(domain).id
    },
    icons:()=>db.prepare("SELECT domain,id FROM mark WHERE domain NOT LIKE 'archive:%'").all(),
    image(id){
      const row=readPublic.get(id)
      return row?Buffer.from(row.bytes):null
    }
  }
}
