import {test} from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {copyFileSync,existsSync,mkdtempSync,readFileSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join,relative} from 'node:path'
import {compareObservedPostings} from '../intake/observed-postings.mjs'

const published='CREATE TABLE posting(ref BLOB NOT NULL); CREATE UNIQUE INDEX by_ref ON posting(ref)'
const editions=['before','gap','after']
const empty={beforeOnly:0,gapOnly:0,afterOnly:0,beforeGap:0,gapAfter:0,returned:0,allThree:0,none:0}
const id=n=>'jc_'+n.toString(16).padStart(24,'0')
const binary=ref=>Buffer.from(ref.slice(3),'hex')

function catalog(t,refs=[],schema=published){
  const dir=mkdtempSync(join(tmpdir(),"observed #?' "))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const path=join(dir,'catalog.sqlite')
  const db=new DatabaseSync(path)
  try{
    db.exec(schema+'; BEGIN')
    if(refs.length){
      const insert=db.prepare('INSERT INTO posting(ref) VALUES(?)')
      for(const ref of refs)insert.run(binary(ref))
    }
    db.exec('COMMIT')
  }finally{db.close()}
  return path
}

function rejects(options){
  assert.throws(()=>compareObservedPostings(options),error=>{
    assert.equal(error.message,'Unable to compare observed postings')
    assert.equal(error.stack,'Error: '+error.message)
    assert.equal(error.cause,undefined)
    assert.deepEqual(Object.keys(error),[])
    return true
  })
}

test('all eight classes are exclusive and ignore unobserved catalog entries',t=>{
  // Give each membership pattern a different size so swapped labels fail.
  const groups=Array.from({length:8},(_,mask)=>Array.from({length:mask+1},(_,i)=>id(16*mask+i)))
  const select=bit=>groups.flatMap((group,mask)=>mask&bit?group:[])
  const before=catalog(t,[id(300),...select(1),id(301)])
  const gap=catalog(t,[...select(2).reverse(),id(300)],'CREATE TABLE posting(ref BLOB NOT NULL UNIQUE)')
  const after=catalog(t,[id(302),id(300),...select(4)],'CREATE TABLE posting(ref BLOB PRIMARY KEY) WITHOUT ROWID')
  const refs=Object.freeze(groups.flat().reverse())
  const input=Object.freeze({before,gap,after,refs})
  const result=compareObservedPostings(input)
  assert.deepEqual(result,{beforeOnly:2,gapOnly:3,afterOnly:5,beforeGap:4,gapAfter:7,returned:6,allThree:8,none:1})
  assert.equal(Object.values(result).reduce((a,b)=>a+b),refs.length)
  assert.deepEqual(compareObservedPostings({...input,refs:[]}),empty)
})

test('empty catalogs, repeated snapshots and keys differing at either end keep exact binary identity',t=>{
  const zero=id(0),low=id(1),high=id(1n<<95n),max=id((1n<<96n)-1n)
  const full=catalog(t,[zero,high,max]),blank=catalog(t)
  const refs=[low,max,zero,high]
  assert.deepEqual(compareObservedPostings({before:blank,gap:blank,after:blank,refs}),{...empty,none:4})
  assert.deepEqual(compareObservedPostings({before:full,gap:full,after:full,refs}),{...empty,allThree:3,none:1})
  assert.deepEqual(compareObservedPostings({before:full,gap:blank,after:full,refs}),{...empty,returned:3,none:1})
})

test('index identity comes from its key, regardless of quoting, name or column position',t=>{
  const before=catalog(t,[id(1)],`CREATE TABLE posting(extra,REF BLOB NOT NULL);
    CREATE UNIQUE INDEX "layer's
    key" ON posting(ref DESC)`)
  const gap=catalog(t)
  assert.deepEqual(compareObservedPostings({before,gap,after:before,refs:[id(1)]}),{...empty,returned:1})
})

test('rejects malformed, sparse or repeated observations even when missing from all catalogs',t=>{
  const before=catalog(t),paths={before,gap:before,after:before},key=id(10)
  for(const refs of [undefined,null,{},key,new Set([key]),new Uint8Array(12),Array(1),
    [key,id(9),key],Array(250001)])rejects({...paths,refs})
  for(const value of [null,1,[key],{},'private-marker',key.toUpperCase(),'jc_'+'A'.repeat(24),
    key.slice(1),key.slice(0,-1),key+'0',key+'\n',key.slice(0,-1)+'g',' '+key]){
    rejects({...paths,refs:[id(1),value]})
  }
  rejects(null)
  rejects({...paths,get refs(){throw Error('private-marker')}})
})

test('requires absolute local files and never creates missing inputs, even for an empty cohort',t=>{
  const good=catalog(t),missing=good+'-missing'
  for(const edition of editions){
    for(const path of [undefined,null,relative(process.cwd(),good),good+'\0suffix',':memory:',missing])
      rejects({before:good,gap:good,after:good,[edition]:path,refs:[]})
    assert.equal(existsSync(missing),false)
  }
})

test('every edition needs a physical BLOB column with a usable single-key unique index',t=>{
  const good=catalog(t)
  for(const schema of [
    'CREATE TABLE other(ref BLOB UNIQUE)',
    'CREATE TABLE posting(other BLOB UNIQUE)',
    'CREATE VIEW posting AS SELECT zeroblob(12) AS ref',
    'CREATE TABLE posting(ref TEXT UNIQUE)',
    'CREATE TABLE posting(ref BLOB)',
    'CREATE TABLE posting(ref BLOB); CREATE INDEX by_ref ON posting(ref)',
    'CREATE TABLE posting(ref BLOB,extra,UNIQUE(ref,extra))',
    'CREATE TABLE posting(ref BLOB); CREATE UNIQUE INDEX by_ref ON posting(ref) WHERE ref IS NOT NULL',
    'CREATE TABLE posting(ref BLOB); CREATE UNIQUE INDEX by_ref ON posting(ref COLLATE NOCASE)'
  ]){
    const invalid=catalog(t,[],schema)
    for(const edition of editions)
      rejects({before:good,gap:good,after:good,[edition]:invalid,refs:[]})
  }
})

test('a duplicate match in any input cannot be counted as one observation',t=>{
  const refs=[id(1)],good=catalog(t,refs)
  const duplicate=catalog(t,[id(1),id(1)],'CREATE TABLE posting(ref BLOB); CREATE INDEX by_ref ON posting(ref)')
  for(const edition of editions)rejects({before:good,gap:good,after:good,[edition]:duplicate,refs})
})

test('all three files are opened read-only, independently of the connection guard',t=>{
  const files={before:catalog(t,[id(1)]),gap:catalog(t,[id(2)]),after:catalog(t,[id(1)])}
  const bytes=()=>Object.values(files).map(file=>readFileSync(file))
  const original=bytes(),checked=new Set()
  const {close}=DatabaseSync.prototype
  t.mock.method(DatabaseSync.prototype,'close',function(){
    try{
      assert.equal(this.prepare('PRAGMA query_only').get().query_only,1)
      this.exec('PRAGMA query_only=OFF')
      for(const {name,file} of this.prepare('PRAGMA database_list').all()){
        if(name==='temp')continue
        assert.throws(()=>this.exec(`DELETE FROM ${name}.posting WHERE 0`),/readonly/i)
        checked.add(file)
      }
    }finally{close.call(this)}
  })
  assert.deepEqual(compareObservedPostings({...files,refs:[id(1),id(2)]}),{...empty,gapOnly:1,returned:1})
  assert.equal(checked.size,3)
  assert.deepEqual(bytes(),original)
})

test('closed WAL files need no new sidecars and committed frames cannot silently disappear',t=>{
  const idle=catalog(t,[id(1)],'PRAGMA journal_mode=WAL; '+published)
  const options={before:idle,gap:idle,after:idle,refs:[id(1),id(2)]}
  assert.deepEqual(compareObservedPostings(options),{...empty,allThree:1,none:1})
  for(const suffix of ['-wal','-shm'])assert.equal(existsSync(idle+suffix),false)

  // Capture the same committed transaction with and without its WAL index.
  const source=idle+'-source',complete=idle+'-complete',detached=idle+'-detached'
  copyFileSync(idle,source)
  const db=new DatabaseSync(source)
  try{
    db.prepare('INSERT INTO posting VALUES(?)').run(binary(id(2)))
    for(const suffix of ['','-wal','-shm'])copyFileSync(source+suffix,complete+suffix)
    for(const suffix of ['','-wal'])copyFileSync(source+suffix,detached+suffix)
  }finally{db.close()}
  const bytes=()=>[complete,complete+'-wal',complete+'-shm',detached,detached+'-wal'].map(file=>readFileSync(file))
  const original=bytes()
  for(const edition of editions){
    assert.deepEqual(compareObservedPostings({...options,[edition]:complete}),{...empty,allThree:1,[edition+'Only']:1})
    rejects({...options,[edition]:detached})
  }
  assert.equal(existsSync(detached+'-shm'),false)
  assert.deepEqual(bytes(),original)
})

test('250000 observations use indexed probes on hits and misses without full scans or temporary indexes',t=>{
  const limit=250000
  const layer=bit=>catalog(t,[],published+`;
    WITH RECURSIVE seq(i) AS (VALUES(0) UNION ALL SELECT i+1 FROM seq WHERE i<${limit+255})
    INSERT INTO posting(ref) SELECT unhex(printf('%024x',i)) FROM seq WHERE (i & ${bit})<>0`)
  const files={before:layer(1),gap:layer(2),after:layer(4)}
  const refs=Object.freeze(Array.from({length:limit},(_,i)=>id((i*97)%limit)))
  rejects({...files,refs:[...refs,id(limit)]})

  const {prepare,close}=DatabaseSync.prototype,statements=[],stats=[]
  t.mock.method(DatabaseSync.prototype,'prepare',function(sql){
    const stmt=prepare.call(this,sql)
    statements.push(stmt)
    return stmt
  })
  t.mock.method(DatabaseSync.prototype,'close',function(){
    // Sample the statements that actually ran before SQLite finalizes them.
    try{
      for(const stmt of statements)stats.push({
        runs:stmt.stat('run'),scans:stmt.stat('fullscanStep'),
        sorts:stmt.stat('sort'),indexes:stmt.stat('autoindex')
      })
    }finally{close.call(this)}
  })
  const result=compareObservedPostings({...files,refs})
  assert.deepEqual(result,Object.fromEntries(Object.keys(empty).map(key=>[key,limit/8])))
  assert.ok(stats.length<24&&stats.every(row=>!row.scans&&!row.sorts&&!row.indexes))
  assert.equal(stats.filter(row=>row.runs===limit).length,1)
})
