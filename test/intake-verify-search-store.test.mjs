import {test} from 'node:test'
import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {existsSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {DatabaseSync} from 'node:sqlite'
import {indexCards} from '../catalog-rows.mjs'
import {verifySearchStore} from '../intake/verify-search-store.mjs'

const digest='ab'.repeat(32),built='2026-03-14T20:30:00.123Z'
const module=new URL('../intake/verify-search-store.mjs',import.meta.url)
const expected={digest,built,cards:4,listed:3,withdrawn:1}
const url='https://example.test/private-marker?a=1&b=2'
const first={
  id:'jc_00ff80010203040506070800',title:'Design Engineer',employer:{name:'Café Labs'},
  url,locations:['Madrid · Spain','Bogotá · Colombia'],posted_on:'2026-03-09',
  listing:{state:'listed',first_seen_at:'2026-03-10T12:34:56.999Z'}
}
const retired={...first,id:'jc_'+'fe'.repeat(12),listing:{...first.listing,state:'not_listed'}}
const second={id:'jc_'+'00'.repeat(12),title:'Planner',url,listing:{state:'listed'}}
const third={...first,id:'jc_'+'ff'.repeat(12),title:'QA',employer:null,locations:[],posted_on:null,
  listing:{state:'listed',first_seen_at:'1970-01-01T00:00:00Z'}}

// Keep Map rowids sparse and unrelated to the search sequence. All cards
// share an original URL, including the withdrawal.
function fixture(t,change='',{unique=true,rows=[[89,first],[7,second],[23,third],[0,retired]]}={}){
  const dir=mkdtempSync(join(tmpdir(),'verify-store #? '))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const catalog=join(dir,'map.sqlite'),database=join(dir,'search.sqlite')
  const db=new DatabaseSync(catalog)
  try{
    db.prepare('ATTACH ? AS store').run(database)
    db.exec(`CREATE TABLE metadata(json);
      CREATE TABLE posting(ref BLOB NOT NULL);
      ${unique?'CREATE UNIQUE INDEX by_ref ON posting(ref);':''}
      CREATE TABLE card(title,company,location,url,posted);
      CREATE TABLE facts(geo TEXT,remote INT,day INT,seen INT);
      CREATE VIRTUAL TABLE words USING fts5(title,company,location,tags,content='');
      CREATE TABLE store.store_state(store_contract TEXT,job_card_contract TEXT,part INT,parts INT,
        phase TEXT,catalog_version TEXT,built_at TEXT,cards INT,listed INT);
      CREATE TABLE store.postings(seq INTEGER PRIMARY KEY,id TEXT ${unique?'UNIQUE':''},
        first_seen_at TEXT,posted_on TEXT,listed INTEGER,card TEXT);
      BEGIN`)
    const meta={built,seal:digest,mapped:0,remote:0,dated:0,recent:0,total:0}
    const add=indexCards(db,meta)
    const posting=db.prepare('INSERT INTO posting(rowid,ref) VALUES(?,?)')
    const job=db.prepare('INSERT INTO store.postings VALUES(?,?,?,?,?,?)')
    let listed=0
    for(const [i,[row,card]] of rows.entries()){
      if(row){
        meta.total=row-1
        assert.equal(add(card),row)
        posting.run(row,Buffer.from(card.id.slice(3),'hex'))
        listed++
      }
      job.run(100-i*3,card.id,card.listing.first_seen_at??null,card.posted_on??null,Number(!!row),JSON.stringify(card))
    }
    db.prepare('INSERT INTO metadata VALUES(?)').run(JSON.stringify({...meta,total:listed}))
    db.prepare("INSERT INTO store.store_state VALUES('0.4','1.0',0,1,'ready',?,?,?,?)")
      .run(digest,built,rows.length,listed)
    if(typeof change==='function')change(db)
    else if(change)db.exec(change)
    db.exec('COMMIT')
  }finally{db.close()}
  return Object.freeze({catalog,database,digest})
}

const south=Object.freeze({id:first.id,url,company:first.employer.name,name:'Río Claro',region:'Valle Sur',country:'CL'})
const north=Object.freeze({id:third.id,url:'https://example.test/north',company:'Elm Labs',
  name:'Oak Hill',region:'North',country:'US'})
const review=Object.freeze({digest,built,corrections:Object.freeze([north,south])})

// Keep the original cards on the search side. Only the two reviewed Map
// locations and their country facts change. A withdrawal shares one URL.
function corrected(t,change=''){
  const rows=[
    [89,{...first,locations:[south.name]}],
    [7,{...second,url:'https://example.test/other'}],
    [23,{...third,url:north.url,employer:{name:north.company},locations:[north.name]}],
    [0,retired]
  ]
  return fixture(t,db=>{
    db.exec('CREATE INDEX by_url ON card(url)')
    for(const [row,fix] of [[89,south],[23,north]]){
      db.prepare('UPDATE card SET location=? WHERE rowid=?').run(fix.name+', '+fix.region,row)
      db.prepare('UPDATE facts SET geo=?,remote=0 WHERE rowid=?').run(fix.country,row)
    }
    if(change)db.exec(change)
  },{rows})
}

test('only a pinned review can account for both corrected locations without editing either input',t=>{
  const files=corrected(t)
  const bytes=()=>[readFileSync(files.catalog),readFileSync(files.database)]
  const original=bytes()
  assert.throws(()=>verifySearchStore(files),/projection/)
  const input=Object.freeze({...files,locationReview:review})
  assert.deepEqual(verifySearchStore(input),{...expected,reviewedLocations:2})
  assert.deepEqual(verifySearchStore(input),{...expected,reviewedLocations:2})
  assert.throws(()=>verifySearchStore(files),/projection/)
  assert.deepEqual(bytes(),original)
  const strict=fixture(t)
  assert.deepEqual(verifySearchStore(strict),expected)
  assert.deepEqual(verifySearchStore({...strict,locationReview:{digest,built,corrections:[]}}),
    {...expected,reviewedLocations:0})
})

test('review metadata and every required field must be valid before exceptions can be used',t=>{
  const files=corrected(t)
  const check=locationReview=>verifySearchStore({...files,locationReview})
  for(const input of [null,false,[],{},'private-marker',{...review,digest:'1'.repeat(64)},
    {...review,built:built.replace('Z','+00:00')},{...review,built:null},
    {...review,corrections:{}},{...review,corrections:null}]){
    assert.throws(()=>check(input),/location review/)
  }
  const entry=value=>check({...review,corrections:[north,value]})
  for(const field of Object.keys(south)){
    const {[field]:omitted,...rest}=south
    assert.throws(()=>entry(rest),/location correction/)
    for(const bad of [null,0,[],{},'','  ',[omitted]])
      assert.throws(()=>entry({...south,[field]:bad}),/location correction/)
  }
  for(const value of [null,'private-marker',[],{...south,id:'jc_'+'A'.repeat(24)},
    {...south,id:south.id.slice(1)},{...south,id:south.id+'0'},
    ...['cl','Cl','C','CLL','C1',' CL'].map(country=>({...south,country}))])
    assert.throws(()=>entry(value),/location correction/)
})

test('ambiguous, unused, missing and duplicate corrections fail even if the remaining rows match',t=>{
  const files=corrected(t)
  const check=corrections=>verifySearchStore({...files,locationReview:{...review,corrections}})
  for(const extra of [south,{...south,id:retired.id},{...south,url:'https://example.test/other'}])
    assert.throws(()=>check([north,south,extra]),/duplicate/)
  for(const corrections of [[],[south],[north],[north,{...south,id:retired.id}],
    [north,south,{...south,id:retired.id,url:'https://example.test/removed'}]])
    assert.throws(()=>check(corrections))
  const shared=corrected(t,`
    UPDATE card SET url=(SELECT url FROM card WHERE rowid=89) WHERE rowid=7;
    UPDATE facts SET geo='CL',remote=0 WHERE rowid=7;
    UPDATE store.postings SET card=json_set(card,'$.url',(SELECT url FROM card WHERE rowid=7)) WHERE seq=97`)
  assert.throws(()=>verifySearchStore({...shared,locationReview:review}),/Ambiguous/)
  for(const change of [
    "UPDATE card SET location='Río Claro' WHERE rowid=89",
    "UPDATE store.postings SET card=json_set(card,'$.locations[0]','Río Claro, Valle Sur') WHERE seq=100"
  ])assert.throws(()=>verifySearchStore({...corrected(t,change),locationReview:review}),/Unused/)
})

test('each exception binds the ID, URL, employer, sole source label, exact target and on-site country',t=>{
  const files=corrected(t)
  for(const patch of [{id:second.id},{company:'Cafe Labs'},{name:'Rio Claro'},{name:'Río Claro '},
    {region:'Valle sur'},{country:'US'},{url:south.url+'&extra=1'}]){
    const locationReview={...review,corrections:[north,{...south,...patch}]}
    assert.throws(()=>verifySearchStore({...files,locationReview}))
  }
  // Both URLs have the expected geography, but the IDs cannot trade places.
  const swapped=[{...north,id:south.id},{...south,id:north.id}]
  assert.throws(()=>verifySearchStore({...files,locationReview:{...review,corrections:swapped}}))
  const links=[{...north,url:south.url,country:south.country},{...south,url:north.url,country:north.country}]
  assert.throws(()=>verifySearchStore({...files,locationReview:{...review,corrections:links}}))
  for(const change of [
    ...["location='Río Claro,Valle Sur'","location='Río Claro, Valle Sur '","location='Río Claro, Valle Sur, CL'",
      "company='Cafe Labs'","title='Engineer'","url='https://example.test/wrong'","posted=NULL"]
      .map(set=>'UPDATE card SET '+set+' WHERE rowid=89'),
    ...["geo='US'","geo='CL US'","geo='cl'","geo=NULL",'remote=1','remote=NULL','seen=seen+1']
      .map(set=>'UPDATE facts SET '+set+' WHERE rowid=89'),
    ...["json_array('Río Claro','Elsewhere')","json_array('Rio Claro')","json_array()","'Río Claro'"]
      .map(value=>"UPDATE store.postings SET card=json_set(card,'$.locations',"+value+") WHERE seq=100"),
    "UPDATE store.postings SET card=json_set(card,'$.employer.name','Other') WHERE seq=100",
    "UPDATE store.postings SET card=json_set(card,'$.url','https://example.test/wrong') WHERE seq=100",
    "UPDATE card SET location='Unreviewed' WHERE rowid=7",
    "UPDATE card SET title='Other' WHERE rowid=7"
  ])assert.throws(()=>verifySearchStore({...corrected(t,change),locationReview:review}),change)
})

test('one indexed batch handles 100 corrections and a larger review is rejected up front',t=>{
  const corrections=Array.from({length:100},(_,i)=>({...north,id:'jc_'+i.toString(16).padStart(24,'0'),
    url:'https://example.test/office/'+i}))
  const rows=corrections.map(({id,url,company,name},i)=>[i+1,{...first,id,url,employer:{name:company},locations:[name]}])
  const files=fixture(t,`
    CREATE INDEX by_url ON card(url);
    UPDATE card SET location=location||', North';
    UPDATE facts SET geo='US',remote=0`,{rows})
  const check=corrections=>verifySearchStore({...files,locationReview:{digest,built,corrections}})
  assert.throws(()=>check([...corrections,south]),/location review/)
  const {prepare,close}=DatabaseSync.prototype,statements=[],stats=[]
  t.mock.method(DatabaseSync.prototype,'prepare',function(sql){
    const stmt=prepare.call(this,sql)
    if(/json_each/i.test(sql))statements.push(stmt)
    return stmt
  })
  t.mock.method(DatabaseSync.prototype,'close',function(){
    try{
      for(const stmt of statements)stats.push({runs:stmt.stat('run'),scans:stmt.stat('fullscanStep')})
    }finally{close.call(this)}
  })
  assert.deepEqual(check(corrections),{digest,built,cards:100,listed:100,withdrawn:0,reviewedLocations:100})
  assert.deepEqual(stats,[{runs:1,scans:0}])
})

test('joins by all 12 reference bytes and matches the actual public projection in either order',t=>{
  for(const rows of [undefined,[[511,third],[0,retired],[2,first],[91,second]]]){
    const options=fixture(t,'',{rows})
    const bytes=()=>[readFileSync(options.catalog),readFileSync(options.database)]
    const original=bytes()
    assert.deepEqual(verifySearchStore(options),expected)
    assert.deepEqual(bytes(),original)
  }
  assert.deepEqual(verifySearchStore(fixture(t,'',{rows:[[0,retired]]})),
    {digest,built,cards:1,listed:0,withdrawn:1})
})

test('only the original card, ID and state are required even without declared unique keys',t=>{
  const options=fixture(t,`
    ALTER TABLE store.postings DROP COLUMN first_seen_at;
    ALTER TABLE store.postings DROP COLUMN posted_on;
    UPDATE store.postings SET card=json_set(card,'$.listing.first_seen_at','2026-03-10T12:34:56.001+00:00')
      WHERE seq=100;`,{unique:false})
  // Both observations fall within the same second stored by Map.
  assert.deepEqual(verifySearchStore(options),expected)
})

test('both headers must be unique, complete, aligned, ready and pinned to the supplied digest',t=>{
  const options=fixture(t)
  for(const pin of [null,7,[digest],digest.toUpperCase(),digest.slice(1),digest+'0','x'.repeat(64),'b'.repeat(64)])
    assert.throws(()=>verifySearchStore({...options,digest:pin}))
  for(const change of [
    'DELETE FROM metadata','INSERT INTO metadata SELECT * FROM metadata',
    'DELETE FROM store.store_state','INSERT INTO store.store_state SELECT * FROM store.store_state',
    "UPDATE metadata SET json='{}'","UPDATE metadata SET json='['",
    "UPDATE metadata SET json=json_remove(json,'$.total')",
    "UPDATE metadata SET json=json_set(json,'$.seal','invalid')",
    "UPDATE metadata SET json=json_set(json,'$.total','3')",
    "UPDATE metadata SET json=json_set(json,'$.built','2026-03-15T00:00:00Z')",
    "UPDATE metadata SET json=json_set(json,'$.built','2026-02-30T00:00:00Z');"+
      "UPDATE store.store_state SET built_at='2026-02-30T00:00:00Z'",
    'ALTER TABLE store.store_state DROP COLUMN job_card_contract',
    ...["store_contract='0.3'","job_card_contract='0.9'",'part=1','parts=2','parts=NULL',
      "phase='loading'","catalog_version='invalid'",'built_at=NULL','cards=3','listed=4',
      'cards=2','listed=-1','cards=4.5','cards=NULL'].map(set=>'UPDATE store.store_state SET '+set)
  ])assert.throws(()=>verifySearchStore(fixture(t,change)),change)
})

test('active and withdrawn JSON must agree with the exact ID and the integer state',t=>{
  for(const change of [
    "UPDATE store.postings SET card='{}' WHERE listed=0",
    "UPDATE store.postings SET card='not-json' WHERE listed=1",
    "UPDATE store.postings SET card=CAST(card AS BLOB) WHERE listed=0",
    "UPDATE store.postings SET card=json_set(card,'$.id','jc_000000000000000000000000') WHERE listed=0",
    "UPDATE store.postings SET card=json_set(card,'$.id','jc_000000000000000000000000') WHERE seq=100",
    "UPDATE store.postings SET card=json_set(card,'$.listing.state','withdrawn') WHERE listed=0",
    "UPDATE store.postings SET card=json_set(card,'$.listing.state','not_listed') WHERE seq=100",
    'UPDATE store.postings SET listed=2 WHERE listed=1','UPDATE store.postings SET listed=NULL WHERE listed=0',
    "UPDATE store.postings SET listed=1-listed,card=json_set(card,'$.listing.state',"+
      "CASE listed WHEN 1 THEN 'not_listed' ELSE 'listed' END) WHERE seq IN (91,100)",
    "UPDATE posting SET ref=unhex('"+retired.id.slice(3)+"') WHERE rowid=89"
  ])assert.throws(()=>verifySearchStore(fixture(t,change)),change)
  for(const id of [null,first.id.toUpperCase(),'jc_'+'A'.repeat(24),first.id.slice(0,-1),first.id+'00','jc_'+'g'.repeat(24)]){
    const options=fixture(t,db=>db.prepare("UPDATE store.postings SET id=?,card=json_set(card,'$.id',?) WHERE listed=0").run(id,id))
    assert.throws(()=>verifySearchStore(options))
  }
})

test('malformed binary keys, repeated IDs and missing or displaced rows cannot hide behind totals',t=>{
  for(const change of [
    ...['zeroblob(11)','zeroblob(13)',"'abcdefghijkl'","x'00ff80010203040506070801'",
      '(SELECT ref FROM posting WHERE rowid=7)'].map(value=>'UPDATE posting SET ref='+value+' WHERE rowid=89'),
    "UPDATE store.postings SET id=(SELECT id FROM store.postings WHERE seq=97),"+
      "card=(SELECT card FROM store.postings WHERE seq=97) WHERE seq=100",
    'INSERT INTO store.postings SELECT 101,id,first_seen_at,posted_on,listed,card FROM store.postings WHERE listed=0;'+
      'UPDATE store.store_state SET cards=5',
    'DELETE FROM store.postings WHERE listed=0',
    ...['posting','card','facts'].flatMap(table=>[
      'DELETE FROM '+table+' WHERE rowid=7',
      'INSERT INTO '+table+' SELECT * FROM '+table+' WHERE rowid=7',
      'UPDATE '+table+' SET rowid=999 WHERE rowid=7'
    ])
  ])assert.throws(()=>verifySearchStore(fixture(t,change,{unique:false})),change)
})

test('equal totals cannot mask changes to any public field or to the observation second',t=>{
  for(const change of [
    ...["title='design engineer'","company='Cafe Labs'","location='Bogotá · Colombia · Madrid · Spain'",
      "url='https://example.test/private-marker?b=2&a=1'","posted='2026-03-08'","posted=NULL"]
      .map(set=>'UPDATE card SET '+set+' WHERE rowid=89'),
    'UPDATE facts SET seen=seen+1 WHERE rowid=89','UPDATE facts SET seen=NULL WHERE rowid=23',
    'UPDATE facts SET seen=0 WHERE rowid=7',
    ...["'$.title','Other'","'$.employer.name','Other'","'$.locations',json('[]')","'$.url','Other'",
      "'$.posted_on',NULL","'$.listing.first_seen_at','2026-03-10T12:34:57Z'"]
      .map(pair=>'UPDATE store.postings SET card=json_set(card,'+pair+') WHERE seq=100')
  ])assert.throws(()=>verifySearchStore(fixture(t,change)),change)
})

test('one read snapshot protects both files and closes on success, bad headers, reviews and cards',t=>{
  const good=fixture(t),incomplete=fixture(t,"UPDATE store.store_state SET phase='loading'")
  const broken=fixture(t,"UPDATE store.postings SET card='private-marker' WHERE seq=100")
  const reviewed=corrected(t)
  const {prepare,close}=DatabaseSync.prototype,closed=[],content=[]
  t.mock.method(DatabaseSync.prototype,'prepare',function(sql){
    if(/\bpostings\b/i.test(sql))content.push(sql)
    return prepare.call(this,sql)
  })
  t.mock.method(DatabaseSync.prototype,'close',function(){
    try{
      assert.equal(this.isTransaction,true)
      assert.equal(prepare.call(this,'PRAGMA query_only').get().query_only,1)
      // Check the file opens independently of the connection-level guard.
      this.exec('PRAGMA query_only=OFF')
      for(const table of ['main.card','store.postings'])
        assert.throws(()=>this.exec('DELETE FROM '+table+' WHERE 0'),/readonly/i)
      closed.push(this)
    }finally{close.call(this)}
  })
  assert.throws(()=>verifySearchStore(incomplete))
  assert.equal(content.length,0)
  assert.throws(()=>verifySearchStore({...reviewed,locationReview:{...review,built:'wrong'}}))
  assert.equal(content.length,0)
  assert.deepEqual(verifySearchStore({...reviewed,locationReview:review}),{...expected,reviewedLocations:2})
  assert.throws(()=>verifySearchStore(broken))
  assert.deepEqual(verifySearchStore(good),expected)
  assert.equal(closed.length,5)
  for(const db of closed)assert.equal(db.isOpen,false)
})

test('diagnostics never echo malformed JSON, paths or private details and missing files stay absent',t=>{
  const good=fixture(t),missing=good.catalog+'-private-marker'
  for(const input of [null,{}, {get catalog(){throw Error('private-marker')}},
    {...good,locationReview:{...review,corrections:[{...south,get name(){throw Error('private-marker')}}]}},
    {...good,locationReview:review},
    {...good,catalog:missing},{...good,database:missing},{...good,catalog:''},{...good,database:good.database+'\0'},
    fixture(t,"UPDATE metadata SET json='private-marker'"),
    fixture(t,"UPDATE store.postings SET card='private-marker'"),
    fixture(t,"UPDATE card SET title='private-marker'"),fixture(t,'DROP TABLE facts')]){
    assert.throws(()=>verifySearchStore(input),error=>{
      assert.equal(error.stack,error.toString())
      assert.doesNotMatch(error.stack,/private-marker|https?:|jc_|sqlite|\/|\\/i)
      assert.ok(error.message.length<100)
      return true
    })
  }
  assert.equal(existsSync(missing),false)
})

const run=(...args)=>spawnSync(process.execPath,['--permission','--allow-fs-read=*',...args],{env:{},encoding:'utf8'})
function privateFailure(failure){
  assert.equal(failure.status,1)
  assert.equal(failure.stdout,'')
  assert.match(failure.stderr,/^[^\n]{1,100}\n$/)
  assert.doesNotMatch(failure.stderr,/private-marker|https?:|jc_|Café Labs|Río Claro|\/|\\/)
}

test('the offline CLI is silent on import and only prints the complete JSON report on success',t=>{
  const {catalog,database}=fixture(t),script=fileURLToPath(module)
  const imported=run('--input-type=module','-e','await import('+JSON.stringify(module.href)+')')
  assert.equal(imported.status,0)
  assert.equal(imported.stdout+imported.stderr,'')
  const success=run(script,catalog,database,digest)
  assert.equal(success.status,0)
  assert.equal(success.stderr,'')
  assert.deepEqual(JSON.parse(success.stdout),expected)
  const broken=fixture(t,"UPDATE store.postings SET card='private-marker'")
  for(const args of [[],[catalog,database,digest,'extra'],[catalog,database,'0'.repeat(64)],
    [broken.catalog,broken.database,digest]])privateFailure(run(script,...args))
})

test('the CLI accepts only a final --locations JSON path and never prints review data or paths',t=>{
  const {catalog,database}=corrected(t)
  const path=catalog+'-private-marker.json'
  const invoke=(...args)=>run(fileURLToPath(module),catalog,database,digest,...args)
  for(const args of [[],['--locations'],['--locations',path]])privateFailure(invoke(...args))
  assert.equal(existsSync(path),false)
  writeFileSync(path,JSON.stringify(review))
  const result=invoke('--locations',path)
  assert.equal(result.status,0)
  assert.equal(result.stderr,'')
  assert.deepEqual(JSON.parse(result.stdout),{...expected,reviewedLocations:2})
  assert.deepEqual(JSON.parse(readFileSync(path,'utf8')),review)
  privateFailure(invoke('--location',path))
  privateFailure(invoke('--locations',path,'extra'))
  for(const body of ['{"private-marker":','null',JSON.stringify({...review,built:'private-marker'}),Buffer.from([255])]){
    writeFileSync(path,body)
    privateFailure(invoke('--locations',path))
  }
})

test('real statement counters bound the full scans, including withdrawals and reordered references',t=>{
  const n=8192
  const options=fixture(t,db=>db.exec(`
    WITH RECURSIVE seq(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM seq WHERE i<${n}),
      keys AS (SELECT i,'jc_'||printf('%024x',i) AS id,i%8<>0 AS active FROM seq)
    INSERT INTO store.postings(seq,id,listed,card)
      SELECT i,id,active,json_object('id',id,'title','Planner','url','https://example.test/shared',
        'listing',json_object('state',CASE active WHEN 1 THEN 'listed' ELSE 'not_listed' END))
      FROM keys;
    INSERT INTO posting(rowid,ref)
      SELECT ${n}+1-seq,unhex(substr(id,4)) FROM store.postings WHERE listed=1;
    INSERT INTO card(rowid,title,company,location,url,posted)
      SELECT rowid,'Planner','','','https://example.test/shared',NULL FROM posting;
    INSERT INTO facts(rowid,seen) SELECT rowid,NULL FROM posting;
    UPDATE metadata SET json=json_set(json,'$.total',${n*7/8});
    UPDATE store.store_state SET cards=${n},listed=${n*7/8}`),{rows:[]})
  const {prepare,close}=DatabaseSync.prototype,statements=[],stats=[]
  t.mock.method(DatabaseSync.prototype,'prepare',function(sql){
    const stmt=prepare.call(this,sql)
    statements.push(stmt)
    return stmt
  })
  t.mock.method(DatabaseSync.prototype,'close',function(){
    // Closing SQLite finalizes the statements, so sample the actual work now.
    try{
      for(const stmt of statements)stats.push({
        scans:stmt.stat('fullscanStep'),runs:stmt.stat('run'),sorts:stmt.stat('sort')
      })
    }finally{close.call(this)}
  })
  assert.deepEqual(verifySearchStore(options),{digest,built,cards:n,listed:n*7/8,withdrawn:n/8})
  const scans=stats.reduce((sum,row)=>sum+row.scans,0)
  assert.ok(scans>=n-1&&scans<=3*n)
  assert.ok(stats.length<20&&stats.every(row=>row.runs===1&&row.sorts===0))
})
