import {test} from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {copyFileSync,existsSync,mkdtempSync,readFileSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join,relative} from 'node:path'
import {verifyCompanyBindings} from '../intake/company-bindings.mjs'

const ref=n=>'jc_'+n.toString(16).padStart(24,'0')
const binary=value=>Buffer.from(value.slice(3),'hex')

// These approved companies intentionally share a display name.
function company(n){
  const suffix=n.toString(16).padStart(8,'0')
  return {id:suffix+'123456abcdef',name:'Ámbar Labs',slug:'ambar-'+n,oldSlug:'ambar-labs-'+suffix,
    board:'lever:Ambar-'+n,domain:'ambar-'+n+'.test',refs:[ref(2*n),ref(2*n-1)]}
}

function record({id,name,slug,oldSlug,board,domain}){
  return {id,name,slug,domain,domains:[domain],aliases:[],boards:[board],oldSlugs:[oldSlug],
    provider:'board:'+id,reviewedAt:'2026-10-01',banner:false,bio:true,status:'verified'}
}

test('preserve the site and tenant on approved Workday and Oracle accounts',t=>{
  const expected=[
    {...company(1),board:'workday:amber/wd5/Open_Roles'},
    {...company(2),board:'oraclecloud:amber.fa.ocs.oraclecloud.com/SITE_1'}
  ]
  const files=fixture(t,expected)
  assert.deepEqual(verifyCompanyBindings({...files,expected}),{companies:2,postings:4})
  const [a,b]=expected
  for(const board of ['workday:amber/wd5/open_roles','workday:amber/wd6/Open_Roles',
      'oraclecloud:amber.fa.ocs.oraclecloud.com/SITE_2','lever:amber/other'])
    rejects({...files,expected:board.startsWith('oraclecloud:')?[a,{...b,board}]:[{...a,board},b]})
})

function fixture(t,companies,edit=()=>{}){
  const dir=mkdtempSync(join(tmpdir(),"bindings #?' "))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const catalog=join(dir,'catalog.sqlite'),brands=join(dir,'brands.sqlite')
  const db=new DatabaseSync(catalog)
  try{
    db.prepare('ATTACH ? AS brands').run(brands)
    db.exec(`CREATE TABLE posting(ref BLOB NOT NULL);
      CREATE UNIQUE INDEX by_ref ON posting(ref);
      CREATE TABLE card(title,company,location,url,posted);
      CREATE TABLE brands.companies(id TEXT PRIMARY KEY,slug TEXT UNIQUE,record TEXT);
      CREATE TABLE brands.logos(card INTEGER PRIMARY KEY,domain TEXT,board TEXT,label TEXT,identity TEXT);
      CREATE INDEX brands.by_identity ON logos(identity) WHERE identity IS NOT NULL;
      BEGIN`)
    const profile=db.prepare('INSERT INTO brands.companies VALUES(?,?,?)')
    const posting=db.prepare('INSERT INTO posting(rowid,ref) VALUES(?,?)')
    const card=db.prepare('INSERT INTO card(rowid,company) VALUES(?,?)')
    const logo=db.prepare('INSERT INTO brands.logos VALUES(?,?,?,?,?)')
    let row=0
    for(const c of companies){
      profile.run(c.id,c.slug,JSON.stringify(record(c)))
      for(const key of c.refs.toReversed()){
        posting.run(++row,binary(key))
        card.run(row,c.name)
        logo.run(row,c.domain,c.board,c.name,c.id)
      }
    }
    edit(db)
    db.exec('COMMIT')
  }finally{db.close()}
  return {catalog,brands}
}

function rejects(options){
  assert.throws(()=>verifyCompanyBindings(options),error=>{
    assert.equal(error.message,'Unable to verify company bindings')
    assert.equal(error.stack,'Error: '+error.message)
    assert.equal(error.cause,undefined)
    assert.deepEqual(Object.keys(error),[])
    return true
  })
}

test('matches only selected identities across reordered references and unrelated namesakes',t=>{
  const first=company(1),second=company(2)
  first.refs.push(ref(1n<<95n),ref(0))
  const files=fixture(t,[second,company(3),first])
  const expected=[first,second],original=structuredClone(expected)
  assert.deepEqual(verifyCompanyBindings({...files,expected}),{companies:2,postings:6})
  assert.deepEqual(verifyCompanyBindings({...files,expected:[second]}),{companies:1,postings:2})
  assert.deepEqual(expected,original)
})

test('a subset, a missing key or swapped ownership cannot pass even with equal totals',t=>{
  const first=company(1),second=company(2)
  const files=fixture(t,[first,second])
  for(const refs of [[ref(1)],[ref(1),ref(9)],[ref(1),ref(2),ref(3)],[ref(2),ref(2)]])
    rejects({...files,expected:[{...first,refs}]})
  rejects({...files,expected:[{...first,refs:second.refs},{...second,refs:first.refs}]})
  const orphan=fixture(t,[first],db=>db.exec(`INSERT INTO brands.logos
    SELECT 90,domain,board,label,identity FROM brands.logos WHERE card=1`))
  rejects({...orphan,expected:[first]})
})

test('any broken link, including a duplicate posting or logo, fails the entire batch',t=>{
  const expected=[company(1),company(2)]
  for(const sql of [
    'DELETE FROM posting WHERE rowid=3',
    'DELETE FROM card WHERE rowid=3',
    "UPDATE card SET company='Other' WHERE rowid=3",
    'DELETE FROM brands.logos WHERE card=3',
    "UPDATE brands.logos SET board='lever:Other' WHERE card=3",
    "UPDATE brands.logos SET domain='other.test' WHERE card=3",
    "UPDATE brands.logos SET label='Other' WHERE card=3",
    'UPDATE brands.logos SET identity=NULL WHERE card=3',
    `DROP INDEX by_ref; CREATE INDEX other ON posting(ref);
      INSERT INTO posting SELECT ref FROM posting WHERE rowid=3`,
    `ALTER TABLE brands.logos RENAME TO original;
      CREATE TABLE brands.logos AS SELECT * FROM brands.original;
      CREATE INDEX brands.cards ON logos(card);
      CREATE INDEX brands.identities ON logos(identity);
      INSERT INTO brands.logos SELECT card,domain,board,label,NULL FROM brands.logos WHERE card=3`
  ])rejects({...fixture(t,expected,db=>db.exec(sql)),expected})
})

test('the compiled profile and its historic route must match the one reviewed identity',t=>{
  const c=company(1),expected=[c],other=company(2)
  const replace=raw=>fixture(t,expected,db=>db.prepare('UPDATE brands.companies SET record=?').run(raw))
  for(const patch of [
    {id:other.id},{name:'Another'},{slug:other.slug},{domain:other.domain},{status:'pending'},
    {provider:'board:'+other.id},{oldSlugs:[]},{oldSlugs:[other.oldSlug]},{oldSlugs:[c.oldSlug,other.oldSlug]},
    {aliases:['Another']},{boards:[other.board]},{boards:[c.board,other.board]},
    {domains:[other.domain]},{domains:[c.domain,other.domain]},{reviewedAt:null},{banner:0},{bio:'yes'}
  ])rejects({...replace(JSON.stringify({...record(c),...patch})),expected})
  for(const raw of ['{"private-marker":','null','{}'])rejects({...replace(raw),expected})
  for(const sql of [
    'DELETE FROM brands.companies',
    "UPDATE brands.companies SET slug='another'",
    `ALTER TABLE brands.companies RENAME TO original;
      CREATE TABLE brands.companies AS SELECT * FROM brands.original;
      CREATE INDEX brands.by_id ON companies(id);
      INSERT INTO brands.companies SELECT * FROM brands.original`
  ])rejects({...fixture(t,expected,db=>db.exec(sql)),expected})
})

test('validates the whole review before reading SQLite, without invoking field getters',t=>{
  const c=company(1),other=company(2),files=fixture(t,[c,other])
  const prepare=t.mock.method(DatabaseSync.prototype,'prepare')
  let accessed=false
  const accessor={...c,get refs(){accessed=true;return c.refs}}
  for(const expected of [undefined,null,{},[],Array(1),Array(201),[null],[accessor],[c,c],
    [c,{...other,refs:[c.refs[0]]}],[c,{...other,board:c.board}],[c,{...other,domain:c.domain}],
    [c,{...other,slug:c.oldSlug}],[c,{...other,slug:c.slug}]])rejects({...files,expected})
  for(const patch of [
    {id:'a'.repeat(19)},{name:' '},{domain:'https://private.test'},{board:'lever:eu:tenant'},
    {slug:'bad/path'},{oldSlug:other.oldSlug},{refs:[]},{refs:Array(1)},{refs:c.refs[0]},
    {refs:[c.refs[0],c.refs[0]]},{refs:['jc_'+'A'.repeat(24)]},{refs:[ref(1)+'0']},{refs:[ref(1).slice(1)]}
  ])rejects({...files,expected:[{...c,...patch}]})
  assert.equal(accessed,false)
  assert.equal(prepare.mock.callCount(),0)
})

test('one company beyond the 200-company boundary rejects the whole selection',t=>{
  const all=Array.from({length:201},(_,i)=>company(i+1))
  const files=fixture(t,all),expected=all.slice(0,200)
  assert.deepEqual(verifyCompanyBindings({...files,expected}),{companies:200,postings:400})
  rejects({...files,expected:all})
})

test('the previous route preserves the reviewed name, fallback and truncation rules',t=>{
  const expected=[['Å & É','a-e'],['東京','employer'],['A'.repeat(57)+' / B','a'.repeat(57)]]
    .map(([name,stem],i)=>{
      const item=company(i+1)
      return {...item,name,oldSlug:stem+'-'+item.id.slice(0,8)}
    })
  const files=fixture(t,expected)
  assert.deepEqual(verifyCompanyBindings({...files,expected}),{companies:3,postings:6})
  const wrong=[{...company(1),oldSlug:'different-00000001'}]
  rejects({...fixture(t,wrong),expected:wrong})
})

test('a filtered view cannot conceal a surplus binding from the identity count',t=>{
  const expected=[company(1)]
  const files=fixture(t,expected,db=>db.exec(`
    INSERT INTO brands.logos SELECT 90,domain,board,label,identity FROM brands.logos WHERE card=1;
    ALTER TABLE brands.logos RENAME TO original;
    CREATE VIEW brands.logos AS SELECT * FROM original WHERE card<>90`))
  rejects({...files,expected})
})

test('two references cannot reuse one card and hide another behind an equal count',t=>{
  const expected=[company(1)]
  // An imported column named rowid shadows SQLite's unique physical rowid.
  const files=fixture(t,expected,db=>db.exec(`
    ALTER TABLE posting RENAME TO original;
    CREATE TABLE posting(rowid INTEGER,ref BLOB UNIQUE);
    INSERT INTO posting SELECT 1,ref FROM original`))
  rejects({...files,expected})
})

test('distinct 64-bit local card numbers keep their precision',t=>{
  const expected=[company(1)]
  const files=fixture(t,expected,db=>db.exec(`
    UPDATE posting SET rowid=rowid+9007199254740991;
    UPDATE card SET rowid=rowid+9007199254740991;
    UPDATE brands.logos SET card=card+9007199254740991`))
  assert.deepEqual(verifyCompanyBindings({...files,expected}),{companies:1,postings:2})
})

test('missing files and invalid paths fail privately without creating an input',t=>{
  const expected=[company(1)],files=fixture(t,expected)
  const logs=['log','warn','error'].map(name=>t.mock.method(console,name,()=>{}))
  for(const [field,path] of Object.entries(files)){
    const missing=path+'-missing'
    for(const invalid of [undefined,null,':memory:',path+'\0suffix',relative(process.cwd(),path),missing])
      rejects({...files,[field]:invalid,expected})
    assert.equal(existsSync(missing),false)
  }
  rejects({...files,expected:[{...expected[0],refs:[ref(1),ref(900)]}]})
  assert.ok(logs.every(log=>log.mock.callCount()===0))
})

test('both handles remain read-only on success and failure, without WAL sidecars',t=>{
  const expected=[company(1)],files=fixture(t,expected)
  for(const path of Object.values(files)){
    const db=new DatabaseSync(path)
    try{db.exec('PRAGMA journal_mode=WAL')}finally{db.close()}
  }
  const bytes=()=>Object.values(files).map(path=>readFileSync(path))
  const original=bytes(),checked=[]
  const {close}=DatabaseSync.prototype
  t.mock.method(DatabaseSync.prototype,'close',function(){
    try{
      assert.equal(this.prepare('PRAGMA query_only').get().query_only,1)
      this.exec('PRAGMA query_only=OFF')
      for(const table of ['main.posting','brands.logos']){
        assert.throws(()=>this.exec('DELETE FROM '+table+' WHERE 0'),/readonly/i)
        checked.push(table)
      }
    }finally{close.call(this)}
  })
  assert.deepEqual(verifyCompanyBindings({...files,expected}),{companies:1,postings:2})
  rejects({...files,expected:[{...expected[0],refs:[ref(1),ref(3)]}]})
  assert.equal(checked.length,4)
  assert.deepEqual(bytes(),original)
  for(const path of Object.values(files))for(const suffix of ['-wal','-shm','-journal'])
    assert.equal(existsSync(path+suffix),false)
})

test('immutable reads cannot ignore a committed deletion left in a WAL',t=>{
  const expected=[company(1)],files=fixture(t,expected)
  for(const [field,table] of [['catalog','posting'],['brands','logos']]){
    const source=files[field]+'-source',copy=files[field]+'-copy'
    copyFileSync(files[field],source)
    const writer=new DatabaseSync(source)
    try{
      writer.exec('PRAGMA journal_mode=WAL; DELETE FROM '+table)
      for(const suffix of ['','-wal'])copyFileSync(source+suffix,copy+suffix)
    }finally{writer.close()}
    const bytes=()=>[copy,copy+'-wal'].map(path=>readFileSync(path))
    const original=bytes()
    rejects({...files,[field]:copy,expected})
    assert.deepEqual(bytes(),original)
    assert.equal(existsSync(copy+'-shm'),false)
  }
})

test('a missing lookup index or a text posting key fails before any table scan',t=>{
  const expected=[company(1)]
  for(const sql of [
    'DROP INDEX by_ref',
    'DROP INDEX brands.by_identity',
    `ALTER TABLE brands.companies RENAME TO original;
      CREATE TABLE brands.companies AS SELECT * FROM brands.original`,
    `ALTER TABLE brands.logos RENAME TO original;
      CREATE TABLE brands.logos AS SELECT * FROM brands.original;
      CREATE INDEX brands.by_owner ON logos(identity)`,
    `ALTER TABLE posting RENAME TO original;
      CREATE TABLE posting(ref TEXT UNIQUE);
      INSERT INTO posting SELECT ref FROM original ORDER BY rowid`
  ])rejects({...fixture(t,expected,db=>db.exec(sql)),expected})
})

test('only the selected identity ranges and binary keys are read, including the partial identity index',t=>{
  const expected=[company(1),company(2)]
  const files=fixture(t,expected,db=>db.exec(`
    WITH RECURSIVE seq(i) AS (SELECT 10 UNION ALL SELECT i+1 FROM seq WHERE i<8201)
    INSERT INTO posting(rowid,ref) SELECT i,unhex(printf('%024x',i)) FROM seq;
    INSERT INTO card(rowid,company) SELECT rowid,'Ámbar Labs' FROM posting WHERE rowid>=10;
    INSERT INTO brands.logos(card,label,identity)
      SELECT rowid,company,CASE WHEN rowid%2=0 THEN 'other' END FROM card WHERE rowid>=10`))
  const {prepare,close}=DatabaseSync.prototype,statements=[],stats=[]
  t.mock.method(DatabaseSync.prototype,'prepare',function(sql){
    const stmt=prepare.call(this,sql)
    if(/^SELECT /i.test(sql))statements.push(stmt)
    return stmt
  })
  t.mock.method(DatabaseSync.prototype,'close',function(){
    // Measure the executed statements before close finalizes them.
    try{
      for(const stmt of statements)stats.push({
        runs:stmt.stat('run'),scans:stmt.stat('fullscanStep'),
        sorts:stmt.stat('sort'),indexes:stmt.stat('autoindex')
      })
    }finally{close.call(this)}
  })
  assert.deepEqual(verifyCompanyBindings({...files,expected}),{companies:2,postings:4})
  assert.deepEqual(stats.map(row=>row.runs).sort(),[2,2,4])
  assert.ok(stats.every(row=>row.scans===0&&row.sorts===0&&row.indexes===0))
})
