import {test} from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {copyFileSync,existsSync,mkdtempSync,readFileSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join,relative} from 'node:path'
import {compareReturningPostings} from '../intake/returning-postings.mjs'

const editions=['before','gap','after']
const ref=n=>Buffer.from(n.toString(16).padStart(24,'0'),'hex')
const empty={beforeOnly:0,gapOnly:0,afterOnly:0,beforeGap:0,gapAfter:0,returned:0,allThree:0}

function catalog(t,rows=[],schema='CREATE TABLE posting(ref BLOB NOT NULL); CREATE UNIQUE INDEX by_ref ON posting(ref)'){
  const dir=mkdtempSync(join(tmpdir(),"returning #?' "))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const path=join(dir,'catalog.sqlite')
  const db=new DatabaseSync(path)
  try{
    db.exec(schema+'; BEGIN')
    if(rows.length){
      const insert=db.prepare('INSERT INTO posting(ref) VALUES(?)')
      for(const row of rows)insert.run(row)
    }
    db.exec('COMMIT')
  }finally{db.close()}
  return path
}

// Classify each member of the union directly, independently of SQL joins.
function classify(before,gap,after){
  const sets=[before,gap,after].map(ids=>new Set(ids))
  const classes={'100':'beforeOnly','010':'gapOnly','001':'afterOnly','110':'beforeGap',
    '011':'gapAfter','101':'returned','111':'allThree'}
  const result={...empty}
  for(const id of new Set([...before,...gap,...after])){
    const membership=sets.map(set=>Number(set.has(id))).join('')
    result[classes[membership]]++
  }
  return result
}

test('all seven classes are exclusive, even when local row numbers change',t=>{
  const before=[1,4,5,7,8,11,13,14,15,16,17,18,19,20,21,22,23,24]
  const gap=[2,3,4,5,7,8,9,10,12,25,26,18,19,20,21,22,23,24].reverse()
  const after=[6,27,28,9,10,12,25,26,11,13,14,15,16,17,18,19,20,21,22,23,24]
  const expected=classify(before,gap,after)
  assert.deepEqual(expected,{beforeOnly:1,gapOnly:2,afterOnly:3,beforeGap:4,gapAfter:5,returned:6,allThree:7})
  const files=Object.freeze({before:catalog(t,before.map(ref)),gap:catalog(t,gap.map(ref)),after:catalog(t,after.map(ref))})
  assert.deepEqual(compareReturningPostings(files),expected)
})

test('empty catalogs and identical snapshots preserve all seven integer counts',t=>{
  const paths=[catalog(t),catalog(t,[ref(0),ref(1),Buffer.alloc(12,255)])]
  for(const before of [0,1])for(const gap of [0,1])for(const after of [0,1]){
    const expected=classify(...[before,gap,after].map(full=>full?[0,1,2]:[]))
    assert.deepEqual(compareReturningPostings({before:paths[before],gap:paths[gap],after:paths[after]}),expected)
  }
})

test('matches all twelve bytes across different index layouts without relying on rowid',t=>{
  const keys=Array.from({length:12},(_,i)=>{
    const key=Buffer.alloc(12)
    key[i]=255
    return key
  })
  const before=catalog(t,keys.slice(0,8),'CREATE TABLE posting(ref BLOB PRIMARY KEY) WITHOUT ROWID')
  const gap=catalog(t,keys.slice(4,12),'CREATE TABLE posting(ref BLOB UNIQUE)')
  const after=catalog(t,keys.filter((_,i)=>i%2===0),'CREATE TABLE posting(ref BLOB)')
  assert.deepEqual(compareReturningPostings({before,gap,after}),
    {beforeOnly:2,gapOnly:2,afterOnly:0,beforeGap:2,gapAfter:2,returned:2,allThree:2})
})

test('rejects duplicate, null, non-blob and wrong-length references in any input',t=>{
  const good=catalog(t,[ref(1)])
  for(const bad of [ref(2),null,'private-text',123,Buffer.alloc(11),Buffer.alloc(13)]){
    const corrupt=catalog(t,[ref(1),ref(2),bad],'CREATE TABLE posting(ref BLOB)')
    const original=readFileSync(corrupt)
    for(const edition of editions){
      const paths={before:good,gap:good,after:good,[edition]:corrupt}
      assert.throws(()=>compareReturningPostings(paths),{stack:'Error: Invalid or duplicate posting reference'})
    }
    assert.deepEqual(readFileSync(corrupt),original)
  }
})

test('requires absolute paths, never creates missing files and keeps diagnostics private',t=>{
  const good=catalog(t),missing=good+'-missing'
  for(const edition of editions){
    const compare=path=>compareReturningPostings({before:good,gap:good,after:good,[edition]:path})
    for(const path of [undefined,null,relative(process.cwd(),good),good+'\0suffix',':memory:']){
      assert.throws(()=>compare(path),{stack:'Error: Expected absolute catalog paths'})
    }
    assert.throws(()=>compare(missing),{stack:'Error: Unable to compare posting catalogs'})
    assert.equal(existsSync(missing),false)
  }
})

test('requires a stored posting table with a reference column in every catalog',t=>{
  const good=catalog(t)
  for(const schema of ['CREATE TABLE other(ref BLOB)','CREATE TABLE posting(other)',
    'CREATE VIEW posting AS SELECT zeroblob(12) AS ref']){
    const wrong=catalog(t,[],schema)
    for(const edition of editions)
      assert.throws(()=>compareReturningPostings({before:good,gap:good,after:good,[edition]:wrong}),
        {stack:'Error: Unable to compare posting catalogs'})
  }
})

test('opens every file read-only and leaves its contents intact',t=>{
  const files={before:catalog(t,[ref(1)]),gap:catalog(t,[ref(2)]),after:catalog(t,[ref(1)])}
  const bytes=()=>Object.values(files).map(path=>readFileSync(path))
  const original=bytes(),checked=new Set()
  const {close}=DatabaseSync.prototype
  t.mock.method(DatabaseSync.prototype,'close',function(){
    try{
      assert.equal(this.prepare('PRAGMA query_only').get().query_only,1)
      // Check the file handles independently of the connection guard.
      this.exec('PRAGMA query_only=OFF')
      for(const {name,file} of this.prepare('PRAGMA database_list').all()){
        if(name==='temp')continue
        assert.throws(()=>this.exec(`DELETE FROM ${name}.posting WHERE 0`),/readonly/i)
        checked.add(file)
      }
    }finally{close.call(this)}
  })
  assert.deepEqual(compareReturningPostings(files),{...empty,gapOnly:1,returned:1})
  assert.equal(checked.size,3)
  assert.deepEqual(bytes(),original)
})

test('closed WAL catalogs leave no sidecars and committed frames are never silently skipped',t=>{
  const idle=catalog(t,[ref(1)],'PRAGMA journal_mode=WAL; CREATE TABLE posting(ref BLOB UNIQUE)')
  const paths={before:idle,gap:idle,after:idle}
  assert.deepEqual(compareReturningPostings(paths),{...empty,allThree:1})
  for(const suffix of ['-wal','-shm'])assert.equal(existsSync(idle+suffix),false)

  // Freeze one snapshot with committed frames, and another without its WAL index.
  const source=idle+'-source',complete=idle+'-complete',detached=idle+'-detached'
  copyFileSync(idle,source)
  const db=new DatabaseSync(source)
  try{
    db.prepare('INSERT INTO posting VALUES(?)').run(ref(2))
    for(const suffix of ['','-wal','-shm'])copyFileSync(source+suffix,complete+suffix)
    for(const suffix of ['','-wal'])copyFileSync(source+suffix,detached+suffix)
  }finally{db.close()}
  const bytes=()=>[complete,complete+'-wal',complete+'-shm',detached,detached+'-wal'].map(path=>readFileSync(path))
  const original=bytes()
  for(const edition of editions){
    assert.deepEqual(compareReturningPostings({...paths,[edition]:complete}),
      {...empty,allThree:1,[edition+'Only']:1})
    assert.throws(()=>compareReturningPostings({...paths,[edition]:detached}),/Unable to compare posting catalogs/)
  }
  assert.equal(existsSync(detached+'-shm'),false)
  assert.deepEqual(bytes(),original)
})

test('indexed catalogs need at most one full pass per edition, with no sort or automatic index',t=>{
  const ids=Array.from({length:8192},(_,i)=>(i*713)%8192)
  const before=ids.filter(i=>i%3!==0),gap=ids.filter(i=>i%5!==0).reverse(),after=ids.filter(i=>i%7!==0)
  const files={before:catalog(t,before.map(ref)),gap:catalog(t,gap.map(ref)),after:catalog(t,after.map(ref))}
  const {prepare,close}=DatabaseSync.prototype,statements=[],stats=[]
  t.mock.method(DatabaseSync.prototype,'prepare',function(sql){
    const stmt=prepare.call(this,sql)
    statements.push(stmt)
    return stmt
  })
  t.mock.method(DatabaseSync.prototype,'close',function(){
    // Sample the executed statements before close finalizes them.
    try{
      for(const stmt of statements)stats.push({
        scans:stmt.stat('fullscanStep'),runs:stmt.stat('run'),
        sorts:stmt.stat('sort'),indexes:stmt.stat('autoindex')
      })
    }finally{close.call(this)}
  })
  assert.deepEqual(compareReturningPostings(files),classify(before,gap,after))
  const scans=stats.reduce((sum,row)=>sum+row.scans,0)
  const total=before.length+gap.length+after.length
  assert.ok(scans>=total-3&&scans<=total)
  assert.ok(stats.length<12&&stats.every(row=>row.runs===1&&row.sorts===0&&row.indexes===0))
})
