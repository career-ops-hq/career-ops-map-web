import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {mkdtempSync,readFileSync,readdirSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {dirname,join,relative} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {test} from 'node:test'
import {comparePlaces} from '../intake/compare-places.mjs'
import {placeDrift} from '../intake/place-drift.mjs'

const empty={total:0,same:0,location:0,geo:0,both:0,remoteChanged:0}
const seal='a'.repeat(64)
const ref=n=>Buffer.from(n.toString(16).padStart(24,'0'),'hex')

// Only the geocoder input columns are available. An inherited NOCASE
// collation must not obscure a literal change in either input string.
function edition(t,rows=[],edit=()=>{},digest=seal){
  const dir=mkdtempSync(join(tmpdir(),"drift #?' "))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const catalog=join(dir,'catalog.sqlite'),cities=join(dir,'cities.sqlite'),providers=[]
  const db=new DatabaseSync(catalog)
  try{
    db.prepare('ATTACH ? AS cities').run(cities)
    db.exec(`BEGIN;
      CREATE TABLE metadata(json);
      CREATE TABLE posting(ref BLOB NOT NULL);
      CREATE UNIQUE INDEX by_ref ON posting(ref);
      CREATE TABLE card(location TEXT COLLATE NOCASE);
      CREATE TABLE facts(geo TEXT COLLATE NOCASE,remote INT);
      CREATE TABLE cities.links(card INTEGER,city INTEGER,PRIMARY KEY(card,city)) WITHOUT ROWID`)
    const posting=db.prepare('INSERT INTO posting VALUES(?)')
    const card=db.prepare('INSERT INTO card VALUES(?)')
    const facts=db.prepare('INSERT INTO facts VALUES(?,?)')
    const link=db.prepare('INSERT INTO cities.links VALUES(?,?)')
    for(const [key,towns,location='Example',geo='DE',remote=0,ats='sample'] of rows){
      providers.push(ats)
      posting.run(ref(key))
      card.run(location)
      facts.run(geo,remote)
      for(const town of towns)link.run(providers.length,town)
    }
    db.prepare('INSERT INTO metadata VALUES(?)').run(JSON.stringify({seal:digest,total:providers.length}))
    edit(db)
    db.exec('COMMIT')
  }finally{db.close()}
  return Object.freeze({catalog,cities,seal:digest,providers:Object.freeze(providers)})
}

function* spread(later){
  for(let i=0;i<12000;i++){
    const key=later?11999-i:i
    const n=key%6000,ats=key<6000?'alpha':'beta'
    const linked=later?n>=250:n<250||n>=600
    yield [key,linked?[1]:[],'Example','DE',0,ats]
  }
}

test('two watches conceal 500 losses across ATSs despite even larger gains',t=>{
  const before=edition(t,spread(false)),after=edition(t,spread(true),undefined,'b'.repeat(64))
  const groups=comparePlaces({before,after})
  assert.deepEqual(groups,['alpha','beta'].map(ats=>({
    ats,before:6000,after:6000,both:6000,lost:250,gained:350,state:'watch'
  })))
  assert.deepEqual(placeDrift({before,after}),{
    lost:{...empty,total:500,same:500},gained:{...empty,total:700,same:700}
  })
})

test('literal input changes partition both directions and remote changes overlap the partition',t=>{
  const high=1n<<95n
  const before=edition(t,[
    [1,[10,20],'Town','DE'],[2,[10],'Town','DE'],[3,[10],'Town','DE',1],
    [4,[10],'Town','DE'],[5,[10],'Town','DE'],[6,[],'','',1],[7,[],'Town','DE'],
    [8,[],'Town','DE'],[9,[],'Town','DE'],[high,[10,20]],[11,[]],[12,[30]],[13,[40]]
  ])
  const after=edition(t,[
    [high,[20]],[13,[50]],[11,[],'Other','US',1],[14,[30]],[1,[],'Town','DE',1],
    [6,[20],'',''],[7,[20],'Town ','DE'],[8,[10,20],'Town','FR',1],[9,[10],'Other','FR'],
    [5,[],'Town','DE'],[4,[],'Other','GB',1],[2,[],'town','DE'],[3,[],'Town','de',1]
  ])
  const lost={total:5,same:2,location:1,geo:1,both:1,remoteChanged:2}
  const gained={total:4,same:1,location:1,geo:1,both:1,remoteChanged:2}
  assert.deepEqual(placeDrift({before,after}),{lost,gained})
  assert.deepEqual(placeDrift({before:after,after:before}),{lost:gained,gained:lost})
  assert.deepEqual(placeDrift({before,after:before}),{lost:empty,gained:empty})
})

test('empty catalogs, disjoint references and remaining cities do not count as drift',t=>{
  const blank=edition(t),before=edition(t,[[1,[1,2]],[2,[]],[3,[3]]])
  const after=edition(t,[[3,[4]],[1,[2]],[4,[5]]])
  for(const [a,b] of [[blank,blank],[blank,after],[before,blank],[before,after]])
    assert.deepEqual(placeDrift({before:a,after:b}),{lost:empty,gained:empty})
})

test('a remote change can coincide with either unchanged or edited geocoder inputs',t=>{
  const before=edition(t,[[1,[1],'Remote, Berlin','DE'],[2,[2],'Essen','BE DE']])
  const expected={lost:{...empty,total:2,same:1,location:1,remoteChanged:1},gained:empty}
  // Both reports have the same margins. Only the second example has a loss
  // with all three fields unchanged, so subtracting the margins is invalid.
  for(const flag of [1,0]){
    const after=edition(t,[[2,[],'Essen, Germany','BE DE',1-flag],[1,[],'Remote, Berlin','DE',flag]])
    assert.deepEqual(placeDrift({before,after}),expected)
  }
})

test('a declared integer rowid alias is valid, but an independent column cannot redirect a join',t=>{
  const before=edition(t,[[1,[1]],[2,[]]])
  const projected=type=>edition(t,[[2,[]],[1,[]]],db=>db.exec(`
    ALTER TABLE card RENAME TO original;
    CREATE TABLE card(rowid ${type},location TEXT);
    INSERT INTO card SELECT rowid,location FROM original`))
  assert.deepEqual(placeDrift({before,after:projected('INTEGER PRIMARY KEY')}),{
    lost:{...empty,total:1,same:1},gained:empty
  })
  rejects({before,after:projected('INTEGER')})
})

function rejects(input){
  assert.throws(()=>placeDrift(input),error=>{
    assert.equal(error.message,'Unable to compare place drift')
    assert.equal(error.stack,error.toString())
    assert.equal(error.cause,undefined)
    assert.deepEqual(Object.keys(error),[])
    return true
  })
}

test('damaged projections fail even on unchanged, added or removed postings',t=>{
  const before=edition(t,[[1,[1]],[2,[]]])
  for(const sql of [
    'DELETE FROM card WHERE rowid=1','DELETE FROM facts WHERE rowid=2',
    'UPDATE card SET rowid=5 WHERE rowid=3','UPDATE facts SET rowid=0 WHERE rowid=3',
    'UPDATE card SET location=NULL WHERE rowid=2','UPDATE card SET location=zeroblob(8) WHERE rowid=3',
    'UPDATE facts SET geo=NULL WHERE rowid=1','UPDATE facts SET geo=zeroblob(8) WHERE rowid=2',
    'UPDATE facts SET remote=NULL WHERE rowid=3','UPDATE facts SET remote=2 WHERE rowid=1',
    "UPDATE facts SET remote='private value' WHERE rowid=2",
    'INSERT INTO cities.links VALUES(4,1)','INSERT INTO cities.links VALUES(1,0)',
    'INSERT INTO cities.links VALUES(2,1.5)','INSERT INTO cities.links VALUES(1.5,2)',
    'UPDATE posting SET rowid=4 WHERE rowid=3','UPDATE posting SET ref=zeroblob(11) WHERE rowid=3',
    "UPDATE posting SET ref='private note' WHERE rowid=2",
    'DELETE FROM posting WHERE rowid=1','DROP INDEX by_ref',
    'DROP INDEX by_ref; UPDATE posting SET ref=zeroblob(12); CREATE INDEX by_ref ON posting(ref)',
    'DROP TABLE card; CREATE VIEW card AS SELECT rowid,geo AS location FROM facts'
  ]){
    const after=edition(t,[[1,[]],[2,[]],[3,[3]]],db=>db.exec(sql))
    rejects({before,after})
    rejects({before:after,after:before})
  }
})

test('a late conflict or invalid attribution cannot yield a partial diagnosis',t=>{
  const before=edition(t,[[1,[8]],[2,[]],[3,[7]]])
  const after=edition(t,[[1,[]],[2,[]],[3,[7]]])
  let calls=0
  const getter={get(){calls++;return 'sample'}}
  for(const providers of [undefined,[],Array(3),['sample','sample','other'],['sample','sample','INVALID'],
    Object.defineProperty([...after.providers],2,getter)]){
    rejects({before,after:{...after,providers}})
  }
  rejects({before,after:Object.defineProperty({...after},'catalog',getter)})
  rejects(Object.defineProperty({after},'before',getter))
  for(const bad of [null,undefined,{},[],{before},Object.create({before,after})])rejects(bad)
  assert.equal(calls,0)
  assert.deepEqual(placeDrift({before,after}),{lost:{...empty,total:1,same:1},gained:empty})
})

test('each seal, total and available city stamp must describe its own closed edition',t=>{
  const before=edition(t,[[1,[]]])
  for(const digest of [null,'','x'.repeat(64),seal+'0','b'.repeat(64)])
    rejects({before,after:{...before,seal:digest}})
  for(const sql of [
    'DELETE FROM metadata','INSERT INTO metadata SELECT json FROM metadata',
    "UPDATE metadata SET json='{private note'","UPDATE metadata SET json=json_set(json,'$.total',2)",
    "UPDATE metadata SET json=json_set(json,'$.seal','private note')"
  ])rejects({before,after:edition(t,[[1,[1]]],db=>db.exec(sql))})
  const stamped=built=>edition(t,[[1,[1]]],db=>{
    db.exec("CREATE TABLE cities.info(built TEXT); UPDATE metadata SET json=json_set(json,'$.built','2026-03-01')")
    db.prepare('INSERT INTO cities.info VALUES(?)').run(built)
  })
  rejects({before,after:stamped('2026-03-02')})
  assert.deepEqual(placeDrift({before,after:stamped('2026-03-01')}),{
    lost:empty,gained:{...empty,total:1,same:1}
  })
})

test('bad paths, truncation and pending journals never create or repair inputs',t=>{
  const before=edition(t,[])
  for(const field of ['catalog','cities']){
    const path=before[field],dir=dirname(path),files=readdirSync(dir)
    for(const value of [null,'',':memory:',relative(process.cwd(),path),dir,path+'\0',path+'-missing'])
      rejects({before,after:{...before,[field]:value}})
    assert.deepEqual(readdirSync(dir),files)
    for(const suffix of ['-wal','-journal']){
      const after=edition(t,[])
      writeFileSync(after[field]+suffix,'pending')
      rejects({before,after})
    }
    const after=edition(t,[])
    writeFileSync(after[field],readFileSync(after[field]).subarray(0,512))
    rejects({before,after})
  }
})

test('a process without write access returns only counts and leaves closed WAL files untouched',t=>{
  const before=edition(t,[[1,[8],'Private input','DE',0,'private-ats']])
  const after=edition(t,[[1,[],'Private input','DE',1,'private-ats']])
  const files=[before.catalog,before.cities,after.catalog,after.cities]
  for(const path of files){
    const db=new DatabaseSync(path)
    try{db.exec('PRAGMA journal_mode=WAL')}finally{db.close()}
  }
  const snapshot=()=>files.map(path=>[readdirSync(dirname(path)).sort(),readFileSync(path)])
  const original=snapshot(),module=new URL('../intake/place-drift.mjs',import.meta.url)
  const result=execFileSync(process.execPath,['--permission','--allow-fs-read=*','--input-type=module','-e',`
    import {readFileSync} from 'node:fs'
    import {placeDrift} from ${JSON.stringify(module.href)}
    console.log(JSON.stringify(placeDrift(JSON.parse(readFileSync(0)))))
  `],{env:{},input:JSON.stringify({before,after})})
  assert.deepEqual(JSON.parse(result),{lost:{...empty,total:1,same:1,remoteChanged:1},gained:empty})
  assert.deepEqual(snapshot(),original)
})

test('the comparison streams both indexes and runs a bounded number of read-only statements',t=>{
  const before=edition(t,spread(false)),after=edition(t,spread(true))
  const {prepare,close}=DatabaseSync.prototype,statements=[],stats=[],plan=[]
  let queryOnly
  t.mock.method(DatabaseSync.prototype,'prepare',function(sql){
    const statement=prepare.call(this,sql)
    statements.push(statement)
    if(sql.includes('UNION ALL'))
      plan.push(...prepare.call(this,'EXPLAIN QUERY PLAN '+sql).all().map(row=>row.detail))
    return statement
  })
  t.mock.method(DatabaseSync.prototype,'close',function(){
    try{
      queryOnly=prepare.call(this,'PRAGMA query_only').get().query_only
      for(const stmt of statements)stats.push({
        runs:stmt.stat('run'),sorts:stmt.stat('sort'),indexes:stmt.stat('autoindex')
      })
    }finally{close.call(this)}
  })
  assert.equal(placeDrift({before,after}).lost.total,500)
  assert.equal(queryOnly,1)
  assert.equal(plan.filter(line=>line.includes('USING COVERING INDEX by_ref')).length,2)
  assert.equal(plan.filter(line=>line.includes('USING INTEGER PRIMARY KEY (rowid=?)')).length,4)
  assert.ok(stats.length>0&&stats.length<60&&stats.every(s=>s.runs<=1&&!s.sorts&&!s.indexes))
})
