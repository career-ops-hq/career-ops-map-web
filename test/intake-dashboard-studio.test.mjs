// An operator-facing projection of a synthetic inbox. No external
// clients, publication, paid requests or real company records.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {execFileSync} from 'node:child_process'
import {DatabaseSync,constants} from 'node:sqlite'
import {copyFileSync,mkdirSync,mkdtempSync,readdirSync,readFileSync,rmSync,statSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {openInbox} from '../intake/store.mjs'
import {studioSummary} from '../intake/dashboard/studio.mjs'

const sha=value=>createHash('sha256').update(value).digest('hex')
const zero={kits:0,kitReservations:0,icons:0,iconReservations:0,pendingKits:0}
const start=1_800_000_123_456

function folder(t){
  const root=mkdtempSync(join(tmpdir(),'dashboard-studio-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  return root
}

function fixture(t){
  // The filename must not be interpreted as URI parameters.
  const directory=join(folder(t),'private #1 ?scope=%')
  const file=join(directory,'inbox.sqlite')
  const store=openInbox(directory,{now:()=>start})
  const writer=new DatabaseSync(file)
  let closed=false
  function close(){
    if(closed)return
    closed=true
    writer.close()
    store.close()
  }
  t.after(close)
  const insert=writer.prepare('INSERT INTO lead(url,ticket,lease,edition,state,created,updated,attempts,data) '+
    "VALUES(?,?,?,'private-edition',?,?,?,?,?)")
  let seq=0
  function add(url,state='queued',updated=start,attempts=0,created=start){
    insert.run(url,'private-ticket-'+seq++,'private-lease',state,created,updated,attempts,
      '{"careers":"https://hidden.example/secret","name":"Secret Employer"}')
  }
  return {directory,file,store,writer,close,add}
}

function snapshot(dir){
  return readdirSync(dir).sort().map(name=>{
    const file=join(dir,name)
    const {size,mtimeNs,ctimeNs}=statSync(file,{bigint:true})
    return {name,size,mtimeNs,ctimeNs,hash:sha(readFileSync(file))}
  })
}

test('the closed inbox, including a completely empty one, stays byte-for-byte unchanged',t=>{
  const {directory,close}=fixture(t)
  close()
  const before=snapshot(directory)
  const changed=statSync(directory,{bigint:true}).mtimeNs
  assert.deepEqual(studioSummary(directory),{links:[],brands:zero,states:{}})
  assert.deepEqual(snapshot(directory),before)
  assert.equal(statSync(directory,{bigint:true}).mtimeNs,changed)
})

test('links contain only the exact UTF-8 digest, ASCII host, real state, original dates and attempts',t=>{
  const {directory,add}=fixture(t)
  const one='https://Jobs.AshbyHQ.com/Private-Tenant/?credential=hidden#receipt'
  const two='https://name:password@MÜNCHEN.example:8443/über-secret?key=private'
  const three='http://jobs.ashbyhq.com/Private-Tenant'
  add(one,'review',start+4,2)
  add(two,'indexing',start+5,3)
  add(three,'ready',start+3,1)
  const result=studioSummary(directory)
  assert.deepEqual(result,{
    links:[
      {ref:sha(two),host:'xn--mnchen-3ya.example',state:'indexing',created:start,updated:start+5,attempts:3},
      {ref:sha(one),host:'jobs.ashbyhq.com',state:'review',created:start,updated:start+4,attempts:2},
      {ref:sha(three),host:'jobs.ashbyhq.com',state:'ready',created:start,updated:start+3,attempts:1}
    ],
    brands:zero,states:{review:1,ready:1,indexing:1}
  })
  assert.doesNotMatch(JSON.stringify(result),/ticket|lease|credential|private|hidden|secret|password|receipt|https?:|[/?#@]/i)
})

test('the latest 500 links have a stable tie break while states and brands cover all rows',t=>{
  const {directory,add,writer,close}=fixture(t)
  const urls=Array.from({length:509},(_,i)=>'https://work.example/board-'+String(i).padStart(3,'0'))
  writer.exec('BEGIN')
  for(let i=urls.length-1;i>=0;i--)add(urls[i],i<9?'paused':'ready',start+Math.floor(i/4),i%4)
  writer.exec(`
    INSERT INTO kit VALUES('board:old','old.example','Old','{}',NULL,NULL);
    INSERT INTO kit_spend VALUES('old.example',1),('pending.example',2),('failed.example',3);
    INSERT INTO kit_pending VALUES('pending.example','board:pending','Pending',4,1);
    INSERT INTO mark VALUES('old.example','a',x'01','cache'),('board:old','b',x'02','board');
    INSERT INTO spend VALUES('failed.example','2024-01',5);
    INSERT INTO brand_search VALUES('board:suggestion',6);
    COMMIT
  `)
  close()
  const before=snapshot(directory)
  const result=studioSummary(directory)
  assert.equal(result.links.length,500)
  const ordered=urls.map((url,i)=>({url,i})).sort((a,b)=>Math.floor(b.i/4)-Math.floor(a.i/4)||a.i-b.i)
  assert.deepEqual(result.links.map(l=>l.ref),ordered.slice(0,500).map(r=>sha(r.url)))
  assert.deepEqual(result.states,{paused:9,ready:500})
  assert.deepEqual(result.brands,{kits:1,kitReservations:3,icons:2,iconReservations:1,pendingKits:1})
  assert.deepEqual(studioSummary(directory),result)
  assert.deepEqual(snapshot(directory),before)
})

test('missing files and malformed databases fail opaquely without creating or migrating anything',t=>{
  const root=folder(t)
  const path=join(root,'secret-directory')
  const failed=dir=>assert.throws(()=>studioSummary(dir),error=>{
    assert.equal(error.message,'Studio summary unavailable')
    assert.equal(error.cause,undefined)
    assert.equal(error.path,undefined)
    assert.doesNotMatch(error.stack,/file:|private-ticket|secret-directory|\.mjs/)
    return true
  })
  failed(undefined)
  failed('')
  failed(path)
  assert.deepEqual(readdirSync(root),[])
  mkdirSync(path)
  failed(path)
  assert.deepEqual(readdirSync(path),[])
  writeFileSync(join(path,'inbox.sqlite'),'private-ticket-and-path')
  const before=snapshot(path)
  failed(path)
  assert.deepEqual(snapshot(path),before)
})

test('untrusted schemes, local hosts and malformed fields never become dashboard labels',t=>{
  const {directory,add}=fixture(t)
  const unsafe=['http://127.1/','http://[::1]/','http://0x7f000001/','https://localhost/',
    'https://service.internal/','https://dev.local/','https://site.onion/','http://office.lan/',
    'https://bad_label.example/','https://-bad.example/','https://label-.example/','https://a..example/',
    'https://'+'a'.repeat(64)+'.example/','file:///private/hidden','https:///hidden.example/path',
    'mailto:private@hidden.example','https://private.example\\@host.example/',
    'https://bad.example\u0000/private','not a URL','/private/hidden.example','']
  for(const url of unsafe)add(url,'review')
  add('https://visible.example./private?remember=secret','checking')
  add('https://hidden.example/unknown','private-ticket')
  add('https://hidden.example/prototype','__proto__')
  add('https://hidden.example/date','empty',start,0,'/private/created')
  add('https://hidden.example/updated','paused','private-lease')
  add('https://hidden.example/attempts','ready',start,'/private/attempts')
  const result=studioSummary(directory)
  assert.deepEqual(result.links.map(x=>x.host),['visible.example'])
  assert.deepEqual(result.states,{review:unsafe.length,checking:1,empty:1,paused:1,ready:1})
  assert.doesNotMatch(JSON.stringify(result),/hidden|private|secret|__proto__|localhost|ticket|lease/)
})

test('SQLite never reads private evidence or image contents and releases its read transaction',t=>{
  const {directory,store,close}=fixture(t)
  store.submit('https://jobs.ashbyhq.com/Private','private-edition')
  store.reserve('example.org',1)
  store.saveBrand('example.org',{source:'cache',bytes:Buffer.from('internal image')})
  close()
  const {exec,prepare}=DatabaseSync.prototype
  const actions=new Set(),columns=new Set(),connections=new Set()
  t.mock.method(DatabaseSync.prototype,'exec',function(sql){
    if(!connections.has(this)){
      connections.add(this)
      this.setAuthorizer((action,table,column)=>{
        actions.add(action)
        if(action===constants.SQLITE_READ&&table!=='sqlite_master'&&column)columns.add(table+'.'+column)
        return constants.SQLITE_OK
      })
    }
    return exec.call(this,sql)
  })
  let checked=0
  t.mock.method(DatabaseSync.prototype,'prepare',function(sql){
    assert.equal(this.isTransaction,true)
    assert.equal(prepare.call(this,'PRAGMA query_only').get().query_only,1)
    checked++
    return prepare.call(this,sql)
  })
  const {links,brands}=studioSummary(directory)
  assert.equal(links.length,1)
  assert.deepEqual(brands,{...zero,icons:1,iconReservations:1})
  assert.deepEqual([...columns].sort(),['attempts','created','state','updated','url'].map(name=>'lead.'+name))
  const allowed=['PRAGMA','SELECT','TRANSACTION','READ','FUNCTION'].map(name=>constants['SQLITE_'+name])
  assert.ok([...actions].every(code=>allowed.includes(code)))
  assert.ok(checked>0)
  assert.equal(connections.size,1)
  assert.equal([...connections][0].isOpen,false)
})

test('a concurrent commit cannot mix link, state and reservation counts from different snapshots',t=>{
  const {directory,writer,add}=fixture(t)
  add('https://first.example/','ready')
  const {prepare}=DatabaseSync.prototype
  let committed=false
  t.mock.method(DatabaseSync.prototype,'prepare',function(sql){
    if(!committed&&sql.includes('ORDER BY updated')){
      committed=true
      writer.exec('BEGIN')
      add('https://second.example/','mapping',start+1)
      writer.exec("INSERT INTO kit_spend VALUES('second.example',1); COMMIT")
    }
    return prepare.call(this,sql)
  })
  const first=studioSummary(directory)
  assert.equal(committed,true)
  assert.deepEqual(first.states,{ready:1})
  assert.deepEqual(first.links.map(l=>l.host),['first.example'])
  assert.deepEqual(first.brands,zero)
  const second=studioSummary(directory)
  assert.deepEqual(second.states,{ready:1,mapping:1})
  assert.deepEqual(second.links.map(l=>l.host),['second.example','first.example'])
  assert.deepEqual(second.brands,{...zero,kitReservations:1})
})

test('an isolated read-only process sees committed WAL frames without changing any file',t=>{
  const {directory,writer,add}=fixture(t)
  add('https://first.example/','review')
  writer.exec('PRAGMA wal_checkpoint(TRUNCATE)')
  add('https://second.example/','checking',start+1)
  writer.exec("BEGIN; UPDATE lead SET state='ready'; INSERT INTO kit_spend VALUES('hidden.example',3)")
  const before=snapshot(directory)
  const root=fileURLToPath(new URL('../',import.meta.url))
  const source=`
    import {studioSummary} from './intake/dashboard/studio.mjs'
    if(process.permission.has('fs.write')||process.permission.has('net'))throw Error('Expected read-only permissions')
    process.stdout.write(JSON.stringify(studioSummary(process.argv[1])))
  `
  const output=execFileSync(process.execPath,['--permission','--allow-fs-read='+root,'--allow-fs-read='+directory,
    '--input-type=module','-e',source,directory],{env:{},cwd:root,encoding:'utf8'})
  assert.deepEqual(snapshot(directory),before)
  writer.exec('ROLLBACK')
  const summary=JSON.parse(output)
  assert.deepEqual(summary.links.map(l=>l.host),['second.example','first.example'])
  assert.deepEqual(summary.states,{review:1,checking:1})
  assert.deepEqual(summary.brands,zero)
})

test('receipt-shaped labels are never displayed even when pasted into the hostname',t=>{
  const {directory,writer,add}=fixture(t)
  const ticket='a'.repeat(32),lease='b'.repeat(32)
  writer.prepare(`INSERT INTO lead(url,ticket,lease,edition,state,created,updated,data)
    VALUES(?,?,?,'v','checking',1,2,'{}'),(?,?,?,'v','paused',3,4,'{}')`)
    .run('https://'+ticket+'.example/',ticket,'other-lease','https://jobs.'+lease+'.example/','other-ticket',lease)
  add('https://jobs-'+ticket+'.example/','checking')
  add('https://'+lease+'-company.example/','paused')
  const safeLabel='a'.repeat(31)+'.example'
  add('https://'+safeLabel+'/','review')
  const result=studioSummary(directory)
  assert.deepEqual(result.states,{checking:2,paused:2,review:1})
  assert.deepEqual(result.links.map(link=>link.host),[safeLabel])
})

test('an inbox opened by a publisher mid-read is retried against the newly live WAL',t=>{
  const {directory,add,close}=fixture(t)
  add('https://old.example/','empty')
  close()
  const {prepare}=DatabaseSync.prototype
  let reopened
  t.after(()=>reopened?.close())
  t.mock.method(DatabaseSync.prototype,'prepare',function(sql){
    if(!reopened&&sql.includes('FROM lead ORDER BY updated')){
      reopened=openInbox(directory,{now:()=>start+10})
      reopened.submit('https://new.example/','new-edition')
    }
    return prepare.call(this,sql)
  })
  const summary=studioSummary(directory)
  assert.ok(reopened)
  assert.deepEqual(summary.states,{empty:1,queued:1})
  assert.deepEqual(summary.links.map(l=>l.host),['new.example','old.example'])
})

test('a publisher closing before the first read does not leave a new WAL behind',t=>{
  const {directory,close,add}=fixture(t)
  add('https://recent.example/','mapping')
  const {exec}=DatabaseSync.prototype
  let before
  t.mock.method(DatabaseSync.prototype,'exec',function(sql){
    if(!before){
      close()
      before=snapshot(directory)
    }
    return exec.call(this,sql)
  })
  assert.deepEqual(studioSummary(directory).states,{mapping:1})
  assert.deepEqual(snapshot(directory),before)
})

test('an old inbox can be inspected without installing missing artwork tables',t=>{
  const directory=folder(t)
  const db=new DatabaseSync(join(directory,'inbox.sqlite'))
  try{
    db.exec(`CREATE TABLE lead(url TEXT,created INTEGER,updated INTEGER,state TEXT,attempts INTEGER);
      INSERT INTO lead VALUES('https://legacy.example/careers',0,1,'queued',0);
      CREATE TABLE spend(domain TEXT); INSERT INTO spend VALUES('legacy.example')`)
  }finally{db.close()}
  const before=snapshot(directory)
  const result=studioSummary(directory)
  assert.deepEqual(result.brands,{...zero,iconReservations:1})
  assert.equal(result.links[0].created,0)
  assert.equal(result.links[0].host,'legacy.example')
  assert.deepEqual(snapshot(directory),before)
})

test('stored icons include historical tiles while a reservation adds no saved artwork',t=>{
  const {directory,store}=fixture(t)
  store.saveBrand('brand.example',{bytes:Buffer.from('first image'),source:'board'})
  store.replaceBrand('brand.example',{bytes:Buffer.from('replacement image'),source:'cache'})
  assert.equal(store.reserveKit('future.example',1),true)
  assert.deepEqual(studioSummary(directory),{links:[],states:{},brands:{...zero,icons:2,kitReservations:1}})
  assert.equal(store.reserveKit('future.example',1),false)
})

test('a detached WAL cannot be silently ignored or repaired by the dashboard',t=>{
  const {file,add,writer}=fixture(t)
  const directory=folder(t)
  writer.exec('PRAGMA wal_checkpoint(TRUNCATE)')
  add('https://recent.example/','review')
  for(const suffix of ['','-wal'])copyFileSync(file+suffix,join(directory,'inbox.sqlite'+suffix))
  const before=snapshot(directory)
  assert.throws(()=>studioSummary(directory),/Studio summary unavailable/)
  assert.deepEqual(snapshot(directory),before)
})

test('all local inbox states keep their original names and attempt counts',t=>{
  const {store,directory}=fixture(t)
  const states=['queued','finding','checking','branding','mapping','indexing',
    'review','excluded','empty','publishing','ready','paused']
  for(const state of states){
    const url='https://'+state+'.example/'
    store.submit(url,'local')
    if(state!=='queued')store.step(store.takeLead(url,'local'),state)
  }
  const summary=studioSummary(directory)
  assert.deepEqual(summary.states,Object.fromEntries(states.map(state=>[state,1])))
  assert.equal(summary.links.length,states.length)
  for(const link of summary.links){
    assert.equal(link.host,link.state+'.example')
    assert.equal(link.attempts,link.state==='queued'?0:1)
  }
})
