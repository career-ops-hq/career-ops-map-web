import {test} from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {existsSync,mkdtempSync,readFileSync,readdirSync,renameSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {dirname,join,relative} from 'node:path'
import {listingCoincidence} from '../intake/listing-coincidence.mjs'
import {listingOverlap} from '../intake/listing-overlap.mjs'

const base='https://jobs.example.test/role'
const zero={pairs:0,sameDetails:0,otherPlace:0,otherTitle:0,otherCompany:0,missingDetails:0}
const card=(url,patch={})=>({url,company:'Café Nord',title:'Developer',location:'London · Madrid',posted:null,...patch})

function fixture(t,rows,{indexed=true,nocase=false,edit=()=>{}}={}){
  const dir=mkdtempSync(join(tmpdir(),"coincidence #?' "))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const file=join(dir,'catalog.sqlite')
  const db=new DatabaseSync(file,{readBigInts:true})
  try{
    const type=nocase?' TEXT COLLATE NOCASE':''
    db.exec(`CREATE TABLE card(title${type},company${type},location${type},url${type},posted);
      CREATE TABLE metadata(json); BEGIN`)
    const insert=db.prepare('INSERT INTO card(rowid,title,company,location,url,posted) VALUES(?,?,?,?,?,?)')
    for(const {rowid=null,title,company,location,url,posted} of rows)
      insert.run(rowid,title,company,location,url,posted)
    if(indexed)db.exec('CREATE INDEX by_url ON card(url)')
    db.exec(`INSERT INTO metadata SELECT json_object('total',count(*),'unique',count(DISTINCT url COLLATE BINARY))
      FROM card; COMMIT`)
    edit(db)
  }finally{db.close()}
  return file
}

function rejects(file){
  assert.throws(()=>listingCoincidence(file),error=>{
    assert.equal(error.message,'Unable to audit listing coincidence')
    assert.equal(error.stack,'Error: '+error.message)
    assert.equal(error.cause,undefined)
    assert.deepEqual(Object.keys(error),[])
    return true
  })
}

test('one class per pair in priority order, independent of row order or a URL index',t=>{
  const rows=[]
  const differentPlace={location:'Madrid · London'}
  const differentTitle={...differentPlace,title:'Manager'}
  const differentCompany={...differentTitle,company:'Another employer'}
  const changes=[{posted:'2026-03-01'},differentPlace,differentTitle,differentCompany,{...differentCompany,location:''}]
  for(const [i,change] of changes.entries())for(let j=0;j<=i;j++){
    const url=base+'/'+i+'/'+j
    rows.push(card(url),card(url,change))
  }
  rows.push(card(base),card(null),card(''))
  for(const indexed of [true,false]){
    const file=fixture(t,indexed?rows:rows.toReversed(),{indexed})
    const result=listingCoincidence(file)
    assert.deepEqual(result,{pairs:15,sameDetails:1,otherPlace:2,otherTitle:3,otherCompany:4,missingDetails:5})
    const {pairs,...classes}=result
    assert.equal(pairs,listingOverlap(file).shared)
    assert.equal(pairs,Object.values(classes).reduce((a,b)=>a+b))
    assert.ok(Object.values(result).every(Number.isSafeInteger))
  }
})

test('a null or empty detail on either side takes precedence over every difference',t=>{
  const rows=[]
  for(const field of ['title','company','location'])for(const missing of [null,''])for(const side of [0,1]){
    const url=base+'/'+rows.length
    const pair=[card(url),card(url,{company:'Another',title:'Manager',location:'Lisbon'})]
    pair[side][field]=missing
    rows.push(...pair)
  }
  rows.push(card(base,{location:''}),card(base,{location:''}))
  assert.deepEqual(listingCoincidence(fixture(t,rows)),{...zero,pairs:13,missingDetails:13})
})

test('comparison is literal for all four fields, including query strings and Unicode',t=>{
  const rows=[
    card(base),card(base.toUpperCase()),card(base+'?a=1&b=2'),card(base+'?b=2&a=1'),
    card(base+'?x=+'),card(base+'?x=%20'),card(base+'#apply'),card(base+'/'),
    card(base+'/1'),card(base+'/1',{company:'Cafe\u0301 Nord'}),
    card(base+'/2'),card(base+'/2',{title:'developer'}),
    card(base+'/3'),card(base+'/3',{location:'London · Madrid '})
  ]
  assert.deepEqual(listingCoincidence(fixture(t,rows,{nocase:true})),
    {...zero,pairs:3,otherCompany:1,otherTitle:1,otherPlace:1})
})

test('empty catalogs, singletons and repeated missing URLs have no pairs',t=>{
  for(const rows of [[],[card(base)],Array(6).fill(card(null)),Array(6).fill(card(''))])
    assert.deepEqual(listingCoincidence(fixture(t,rows)),zero)
})

test('adjacent 64-bit row numbers never round to the same card',t=>{
  const rows=[card(base,{rowid:9007199254740992n}),card(base,{rowid:9007199254740993n,title:'Different'})]
  assert.deepEqual(listingCoincidence(fixture(t,rows)),{...zero,pairs:1,otherTitle:1})
})

test('three or more nonempty matches reject the whole catalog, even alongside a valid pair',t=>{
  for(const n of [3,4,8]){
    const rows=[card(base),card(base),...Array(n).fill(card(base+'/private-marker'))]
    rejects(fixture(t,rows))
  }
})

test('verification failures never disclose paths, metadata or card content',t=>{
  const rows=[card(base),card(base,{title:'private-marker'})]
  const file=fixture(t,rows),missing=file+'-missing'
  const wrong=fixture(t,rows,{edit:db=>db.exec("UPDATE metadata SET json=json_set(json,'$.total',3)")})
  const broken=fixture(t,rows,{edit:db=>db.exec("UPDATE metadata SET json='{private-marker'")})
  const invalid=fixture(t,[card(base),card(base,{location:Buffer.from('private-marker')})])
  const logs=['log','warn','error'].map(name=>t.mock.method(console,name,()=>{}))
  for(const path of [null,undefined,':memory:',relative(process.cwd(),file),file+'\0suffix',missing,wrong,broken,invalid])
    rejects(path)
  assert.equal(existsSync(missing),false)
  writeFileSync(file+'-wal','private-marker')
  rejects(file)
  assert.ok(logs.every(log=>log.mock.callCount()===0))
})

test('both reads leave a closed WAL catalog byte-identical and create no sidecars',t=>{
  const file=fixture(t,[card(base),card(base)],{edit:db=>db.exec('PRAGMA journal_mode=WAL')})
  const original=readFileSync(file),files=readdirSync(dirname(file))
  const {close}=DatabaseSync.prototype
  let checked=0
  t.mock.method(DatabaseSync.prototype,'close',function(){
    try{
      assert.equal(this.prepare('PRAGMA query_only').get().query_only,1)
      this.exec('PRAGMA query_only=OFF')
      assert.throws(()=>this.exec('DELETE FROM main.card WHERE 0'),/readonly/i)
      checked++
    }finally{close.call(this)}
  })
  assert.deepEqual(listingCoincidence(file),{...zero,pairs:1,sameDetails:1})
  assert.equal(checked,2)
  assert.deepEqual(readFileSync(file),original)
  assert.deepEqual(readdirSync(dirname(file)),files)
})

for(const step of [1,2]){
  test('a replaced catalog with identical URL counts stops the audit after read '+step,t=>{
    const first=fixture(t,[card(base),card(base)])
    const second=fixture(t,[card(base),card(base,{company:'Another employer'})])
    const {close}=DatabaseSync.prototype
    let reads=0
    t.mock.method(DatabaseSync.prototype,'close',function(){
      close.call(this)
      if(++reads===step)renameSync(second,first)
    })
    rejects(first)
    assert.equal(reads,step)
  })
}

test('one set query uses the URL index and two rowid lookups for each matching pair',t=>{
  const n=32768,pairs=8
  const file=fixture(t,[],{edit:db=>db.exec(`
    WITH RECURSIVE seq(i) AS (VALUES(0) UNION ALL SELECT i+1 FROM seq WHERE i<${n-1})
    INSERT INTO card(title,company,location,url)
      SELECT 'Developer','Employer','London',
        printf('https://jobs.example.test/%d',CASE WHEN i<${2*pairs} THEN i%${pairs} ELSE i END) FROM seq;
    UPDATE metadata SET json=json_object('total',${n},'unique',${n-pairs})`)})
  const {prepare,close}=DatabaseSync.prototype,statements=[],stats=[],plan=[]
  t.mock.method(DatabaseSync.prototype,'prepare',function(sql){
    const stmt=prepare.call(this,sql)
    statements.push(stmt)
    return stmt
  })
  t.mock.method(DatabaseSync.prototype,'close',function(){
    try{
      // Capture the real counters before each connection finalizes its statements.
      for(const stmt of statements.splice(0)){
        stats.push({runs:stmt.stat('run'),scans:stmt.stat('fullscanStep'),
          sorts:stmt.stat('sort'),indexes:stmt.stat('autoindex')})
        if(/JOIN main\.card/i.test(stmt.sourceSQL)){
          const rows=prepare.call(this,'EXPLAIN QUERY PLAN '+stmt.sourceSQL).all(pairs+1)
          plan.push(...rows.map(row=>row.detail))
        }
      }
    }finally{close.call(this)}
  })
  assert.deepEqual(listingCoincidence(file),{...zero,pairs,sameDetails:pairs})
  assert.equal(stats.filter(row=>row.scans===n-1).length,2)
  assert.ok(stats.length<20&&stats.every(row=>row.runs===1&&row.sorts===0&&row.indexes===0))
  assert.ok(plan.some(detail=>detail.includes('USING COVERING INDEX by_url')))
  assert.equal(plan.filter(detail=>detail.includes('USING INTEGER PRIMARY KEY')).length,2)
})
