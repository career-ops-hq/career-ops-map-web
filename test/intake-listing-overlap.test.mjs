import {test} from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {copyFileSync,existsSync,mkdirSync,mkdtempSync,readFileSync,readdirSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {dirname,join,relative} from 'node:path'
import {listedCards,sha} from '../catalog-source.mjs'
import {indexCards} from '../catalog-rows.mjs'
import {listingOverlap} from '../intake/listing-overlap.mjs'

const schema='CREATE TABLE card(title,company,location,url,posted); CREATE TABLE metadata(json)'
const base='https://jobs.example.test/opening'
const zero={listed:0,missing:0,unique:0,shared:0,extra:0,max:0}

function fixture(t,setup){
  const dir=mkdtempSync(join(tmpdir(),"overlap #?' "))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const file=join(dir,'catalog.sqlite')
  const db=new DatabaseSync(file)
  try{setup(db,dir)}finally{db.close()}
  return file
}

function catalog(t,urls,{indexed=true,edit=()=>{}}={}){
  return fixture(t,db=>{
    db.exec(schema+'; BEGIN')
    const insert=db.prepare('INSERT INTO card(url) VALUES(?)')
    for(const url of urls)insert.run(url)
    if(indexed)db.exec('CREATE INDEX by_url ON card(url)')
    // finalize.mjs counts an empty string as a distinct non-NULL value.
    db.exec(`INSERT INTO metadata SELECT json_object('total',count(*),'unique',count(DISTINCT url)) FROM card;
      COMMIT`)
    edit(db)
  })
}

function rejects(file){
  assert.throws(()=>listingOverlap(file),error=>{
    assert.equal(error.message,'Unable to audit listing overlap')
    assert.equal(error.stack,'Error: '+error.message)
    assert.equal(error.cause,undefined)
    assert.deepEqual(Object.keys(error),[])
    return true
  })
}

test('empty catalogs and missing URLs never contribute to a multiplicity',t=>{
  assert.deepEqual(listingOverlap(catalog(t,[])),zero)
  assert.deepEqual(listingOverlap(catalog(t,[null,null,'','',''])),{...zero,listed:5,missing:5})
  assert.deepEqual(listingOverlap(catalog(t,[base])),{...zero,listed:1,unique:1,max:1})
})

test('exact URL groups count shared keys separately from additional occurrences',t=>{
  const urls=[base,base,base,base+'?a=1&b=2',base+'?a=1&b=2',base+'?b=2&a=1',
    base+'?a=%31&b=2',base+'#apply',base+'/',base.toUpperCase(),null,'',null,'']
  for(const indexed of [true,false]){
    const result=listingOverlap(catalog(t,urls,{indexed}))
    assert.deepEqual(result,{listed:14,missing:4,unique:7,shared:2,extra:3,max:3})
    assert.equal(result.listed,result.missing+result.unique+result.extra)
    assert.ok(Object.values(result).every(Number.isSafeInteger))
  }
})

test('the Map builder drops withdrawals before assigning one row per listed card',t=>{
  const file=fixture(t,(db,dir)=>{
    const meta={built:'2026-01-02T00:00:00Z',total:0,mapped:0,remote:0,dated:0,recent:0}
    const rows=[['listed',base],['not_listed',base],['listed',base],['not_listed',base+'/old'],['listed',null]]
    const data=rows.map(([state,url],i)=>JSON.stringify({
      title:'Position '+i,employer:{name:'Employer '+i},locations:['London','Madrid'],url,
      listing:{state,first_seen_at:meta.built}
    })).join('\n')+'\n'
    const part={prefix:'01',sha256:sha(data),bytes:Buffer.byteLength(data),cards:rows.length}
    mkdirSync(join(dir,'cards'))
    writeFileSync(join(dir,'cards','01.'+part.sha256+'.ndjson'),data)
    db.exec(schema+`; CREATE TABLE facts(geo TEXT,remote INT,day INT,seen INT);
      CREATE VIRTUAL TABLE words USING fts5(title,company,location,tags,content='');
      CREATE INDEX by_url ON card(url)`)
    const add=indexCards(db,meta)
    for(const card of listedCards(dir,part))add(card)
    db.prepare('INSERT INTO metadata VALUES(?)').run(JSON.stringify(meta))
  })
  assert.deepEqual(listingOverlap(file),{listed:3,missing:1,unique:1,shared:1,extra:1,max:2})
})

test('rejects invalid paths, foreign stores and damaged input without exposing diagnostics',t=>{
  const file=catalog(t,[base]),missing=file+'-missing'
  for(const path of [null,undefined,':memory:',relative(process.cwd(),file),file+'\0suffix',dirname(file),missing])
    rejects(path)
  assert.equal(existsSync(missing),false)
  rejects(fixture(t,db=>db.exec('CREATE TABLE postings(id,listed,card)')))
  rejects(fixture(t,db=>db.exec('CREATE TABLE card(url)')))
  const damaged=file+'-broken'
  writeFileSync(damaged,'private-marker'.repeat(20))
  rejects(damaged)
  for(const url of [Buffer.from('private-marker'),123])rejects(catalog(t,[base,url]))
})

test('requires a single consistent Map header and a physical listed-only projection',t=>{
  for(const sql of [
    'DELETE FROM metadata',
    'INSERT INTO metadata SELECT json FROM metadata',
    "UPDATE metadata SET json='{private-marker'",
    "UPDATE metadata SET json='{}'",
    "UPDATE metadata SET json=json_set(json,'$.total','2')",
    "UPDATE metadata SET json=json_set(json,'$.unique',2)",
    'DELETE FROM card WHERE rowid=1',
    'ALTER TABLE card ADD COLUMN listed INTEGER DEFAULT 0',
    'ALTER TABLE card RENAME TO original; CREATE VIEW card AS SELECT * FROM original'
  ])rejects(catalog(t,[base,base],{edit:db=>db.exec(sql)}))
})

test('a readable covering index cannot mask a damaged card page',t=>{
  let offset
  const file=catalog(t,[base,base],{edit(db){
    const {rootpage}=db.prepare("SELECT rootpage FROM sqlite_schema WHERE name='card'").get()
    offset=(rootpage-1)*db.prepare('PRAGMA page_size').get().page_size
  }})
  const bytes=readFileSync(file)
  // Damage only the synthetic table root, leaving its URL index intact.
  bytes[offset]=0
  writeFileSync(file,bytes)
  rejects(file)
  assert.deepEqual(readFileSync(file),bytes)
})

test('literal grouping agrees with a separate frequency map, even with a case-insensitive column',t=>{
  const suffixes=['?q=1','?Q=1','?q=1 ','?q=01','?q=é','?q=e\u0301','?q=+','?q=%20']
  const urls=suffixes.flatMap((suffix,i)=>Array(i+1).fill(base+suffix))
  urls.push(...Array(40).fill(''),...Array(20).fill(null))
  const counts=new Map()
  for(const url of urls)if(url)counts.set(url,(counts.get(url)??0)+1)
  const sizes=[...counts.values()]
  const file=fixture(t,db=>{
    db.exec(schema.replace(',url,',',url TEXT COLLATE NOCASE,')+'; CREATE INDEX by_url ON card(url); BEGIN')
    const insert=db.prepare('INSERT INTO card(url) VALUES(?)')
    for(const url of urls)insert.run(url)
    db.prepare('INSERT INTO metadata VALUES(?)').run(JSON.stringify({total:urls.length}))
    db.exec('COMMIT')
  })
  assert.deepEqual(listingOverlap(file),{
    listed:urls.length,missing:60,unique:counts.size,shared:sizes.filter(n=>n>1).length,
    extra:sizes.reduce((sum,n)=>sum+n-1,0),max:Math.max(...sizes)
  })
})

test('a closed WAL catalog stays byte-identical and read-only without any new files',t=>{
  const file=catalog(t,[base,base],{edit:db=>db.exec('PRAGMA journal_mode=WAL')})
  const bytes=readFileSync(file),files=readdirSync(dirname(file))
  const {close}=DatabaseSync.prototype
  let checked=false
  t.mock.method(DatabaseSync.prototype,'close',function(){
    try{
      assert.equal(this.prepare('PRAGMA query_only').get().query_only,1)
      this.exec('PRAGMA query_only=OFF')
      assert.throws(()=>this.exec('DELETE FROM main.card WHERE 0'),/readonly/i)
      checked=true
    }finally{close.call(this)}
  })
  assert.deepEqual(listingOverlap(file),{listed:2,missing:0,unique:1,shared:1,extra:1,max:2})
  assert.equal(checked,true)
  assert.deepEqual(readFileSync(file),bytes)
  assert.deepEqual(readdirSync(dirname(file)),files)
})

test('a detached WAL containing a withdrawal cannot be silently ignored',t=>{
  const file=catalog(t,[base,base]),copy=file+'-copy'
  const writer=new DatabaseSync(file)
  try{
    writer.exec(`PRAGMA journal_mode=WAL; BEGIN; DELETE FROM card WHERE rowid=1;
      UPDATE metadata SET json=json_set(json,'$.total',1); COMMIT`)
    for(const suffix of ['','-wal'])copyFileSync(file+suffix,copy+suffix)
  }finally{writer.close()}
  const snapshot=()=>[copy,copy+'-wal'].map(path=>readFileSync(path))
  const original=snapshot()
  rejects(copy)
  assert.deepEqual(snapshot(),original)
  assert.equal(existsSync(copy+'-shm'),false)
})

test('the actual aggregation streams the covering index once without sorting',t=>{
  const n=32768
  const file=fixture(t,db=>db.exec(schema+`;
    WITH RECURSIVE seq(i) AS (VALUES(0) UNION ALL SELECT i+1 FROM seq WHERE i<${n-1})
    INSERT INTO card(url) SELECT CASE WHEN i%4<>0 THEN
      printf('https://jobs.example.test/%d?q=%d',i/4,i%4=3) END FROM seq;
    INSERT INTO metadata VALUES(json_object('total',${n},'unique',${n/2}));
    CREATE INDEX by_url ON card(url)`))
  const {prepare,close}=DatabaseSync.prototype,statements=[],stats=[]
  t.mock.method(DatabaseSync.prototype,'prepare',function(sql){
    const stmt=prepare.call(this,sql)
    if(/GROUP BY/i.test(sql))statements.push(stmt)
    return stmt
  })
  t.mock.method(DatabaseSync.prototype,'close',function(){
    // Measure the executed SQL before close finalizes its statements.
    try{
      for(const stmt of statements)stats.push({
        plan:prepare.call(this,'EXPLAIN QUERY PLAN '+stmt.sourceSQL).all().map(row=>row.detail).join(' '),
        runs:stmt.stat('run'),scans:stmt.stat('fullscanStep'),sorts:stmt.stat('sort'),indexes:stmt.stat('autoindex')
      })
    }finally{close.call(this)}
  })
  assert.deepEqual(listingOverlap(file),{listed:n,missing:n/4,unique:n/2,shared:n/4,extra:n/4,max:2})
  assert.equal(stats.length,1)
  const [{plan,...work}]=stats
  assert.match(plan,/USING COVERING INDEX by_url/)
  assert.deepEqual(work,{runs:1,scans:n-1,sorts:0,indexes:0})
})
