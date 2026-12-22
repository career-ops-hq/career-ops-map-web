import {test} from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {existsSync,mkdtempSync,readFileSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {compareEditions} from '../intake/compare-editions.mjs'

const places=[[10,'Madrid','ES'],[20,'Porto','PT'],[30,'Lisbon','PT'],[40,'Paris','FR'],[50,'Paris','US']]
const unchanged={lost:0,gained:0,topLost:[],topGained:[]}
const ref=n=>Buffer.from(n.toString(16).padStart(24,'0'),'hex')

// Each row specifies a local rowid, a stable key and zero or more city IDs.
// Loose tables allow corrupt data that the normal writer would reject.
function fixture(t,rows=[],{cities=places,loose=false,untyped=false,extra=[]}={}){
  const dir=mkdtempSync(join(tmpdir(),'compare #? '))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const files=Object.freeze({catalog:join(dir,'catalog.sqlite'),cities:join(dir,'cities.sqlite')})
  const db=new DatabaseSync(files.catalog,{readBigInts:true}),type=untyped?'':'INTEGER'
  try{
    db.prepare('ATTACH ? AS cities').run(files.cities)
    db.exec(`CREATE TABLE posting(ref BLOB ${loose?'':'NOT NULL'});
      ${loose?'':'CREATE UNIQUE INDEX by_ref ON posting(ref);'}
      CREATE TABLE card(company,url);
      CREATE TABLE cities.places(id INTEGER PRIMARY KEY,name TEXT,country TEXT);
      CREATE TABLE cities.links(card ${type},city ${type}${loose?')':',PRIMARY KEY(card,city)) WITHOUT ROWID'};
      CREATE INDEX cities.by_city ON links(city,card);
      BEGIN`)
    const place=db.prepare('INSERT INTO cities.places VALUES(?,?,?)')
    const posting=db.prepare('INSERT INTO posting(rowid,ref) VALUES(?,?)')
    const card=db.prepare("INSERT INTO card(rowid,company,url) VALUES(?,'Private employer','https://example.test/hidden')")
    const link=db.prepare('INSERT INTO cities.links VALUES(?,?)')
    for(const city of cities)place.run(...city)
    for(const [id,key,links=[]] of rows){
      posting.run(id,typeof key==='number'?ref(key):key)
      card.run(id)
      for(const city of links)link.run(id,city)
    }
    for(const pair of extra)link.run(...pair)
    db.exec('COMMIT')
  }finally{db.close()}
  return files
}

test('renumbering and relabeling preserve coverage, even for sparse 64-bit local IDs',t=>{
  const large=9007199254740993n
  const before=fixture(t,[[1,10,[10,20]],[large,20,[30]],[8,30]])
  const after=fixture(t,[[large,10,[20,10]],[8,20,[30]],[1,30]],{
    cities:[[30,'Lisboa','PT'],[20,'Oporto','PT'],[10,'Madrid','ES']],untyped:true
  })
  const bytes=()=>[before,after].flatMap(e=>[readFileSync(e.catalog),readFileSync(e.cities)])
  const original=bytes()
  const expected={before:3,after:3,same:3,added:0,removed:0,coverage:unchanged}
  assert.deepEqual(compareEditions(before,after),expected)
  assert.deepEqual(compareEditions(before,before),expected)
  assert.deepEqual(bytes(),original)
})

test('a net gain hides losses, even within a city, and turnover stays out of coverage',t=>{
  const before=fixture(t,[[9,1,[10,20,30]],[2,2,[10,30]],[17,3],[1,4,[40]],[7,5,[20,30]],[4,6]])
  const after=fixture(t,[[2,1,[20,40,50]],[9,2,[20,30,40]],[1,3,[10,50]],[7,4],[4,7,[30]]],{
    cities:[[10,'Madrid','ES'],[20,'Oporto','PT'],[30,'Lisboa','PT'],[40,'Paris','FR'],[50,'Paris','US']]
  })
  const losses=[{city:10,name:'Madrid',country:'ES',count:2},{city:30,name:'Lisbon',country:'PT',count:1},
    {city:40,name:'Paris',country:'FR',count:1}]
  const gains=[{city:40,name:'Paris',country:'FR',count:2},{city:50,name:'Paris',country:'US',count:2},
    {city:10,name:'Madrid',country:'ES',count:1},{city:20,name:'Oporto',country:'PT',count:1}]
  assert.deepEqual(compareEditions(before,after),{before:6,after:5,same:4,added:1,removed:2,
    coverage:{lost:4,gained:6,topLost:losses,topGained:gains}})
  assert.deepEqual(compareEditions(after,before),{before:5,after:6,same:4,added:2,removed:1,
    coverage:{lost:6,gained:4,topLost:gains,topGained:losses}})
  for(const limit of [0,1,2])
    assert.deepEqual(compareEditions(before,after,{limit}).coverage,
      {lost:4,gained:6,topLost:losses.slice(0,limit),topGained:gains.slice(0,limit)})
})

test('empty catalogs and unrelated postings sharing a rowid have no coverage delta',t=>{
  const empty=fixture(t),a=fixture(t,[[1,1,[10]]]),b=fixture(t,[[1,2,[20,30]]])
  for(const [before,after,removed,added] of [[empty,empty,0,0],[a,empty,1,0],[empty,b,0,1],[a,b,1,1]])
    assert.deepEqual(compareEditions(before,after),{before:removed,after:added,same:0,removed,added,coverage:unchanged})
})

test('the default top 20 breaks ties by numeric city ID and preserves distinct pair totals',t=>{
  const ids=Array.from({length:24},(_,i)=>24-i)
  const cities=ids.map(id=>[id,'Town','ES'])
  const before=fixture(t,[[1,1,[...ids,1,1]],[2,2]],{cities,loose:true})
  const after=fixture(t,[[1,2,ids],[2,1]],{cities})
  const top=ids.toReversed().map(city=>({city,name:'Town',country:'ES',count:1}))
  assert.deepEqual(compareEditions(before,after).coverage,
    {lost:24,gained:24,topLost:top.slice(0,20),topGained:top.slice(0,20)})
  assert.deepEqual(compareEditions(before,after,{limit:30}).coverage,
    {lost:24,gained:24,topLost:top,topGained:top})
  for(const limit of [-1,0.5,NaN,Infinity,'2',null,Number.MAX_SAFE_INTEGER+1])
    assert.throws(()=>compareEditions(before,after,{limit}),/limit/)
})

test('invalid or ambiguous references fail on either side, including unlinked postings',t=>{
  const good=fixture(t,[[1,1]])
  for(const key of [null,Buffer.alloc(11),Buffer.alloc(13),'abcdefghijkl',2]){
    const bad=fixture(t,[[1,2],[2,key]],{loose:true})
    assert.throws(()=>compareEditions(bad,good),/reference/)
    assert.throws(()=>compareEditions(good,bad),/reference/)
  }
})

test('links must resolve within their own edition even on added or removed postings',t=>{
  const good=fixture(t,[[2,2,[20]]])
  for(const link of [[2,10],[1,20],[null,10],[1,null],['1',10],[1,'10']]){
    const bad=fixture(t,[[1,1]],{cities:[places[0]],loose:true,untyped:true,extra:[link]})
    assert.throws(()=>compareEditions(bad,good),/orphan/)
    assert.throws(()=>compareEditions(good,bad),/orphan/)
  }
})

test('a popular city on untyped links does not cause a scan per matching posting',t=>{
  const cases=[128,1024].map(size=>{
    const rows=Array.from({length:size},(_,i)=>[i+1,i+1,[10]])
    const flipped=rows.map(([id,key,links])=>[size+1-id,key,links])
    return [fixture(t,rows),fixture(t,flipped,{untyped:true})]
  })
  const {prepare,close}=DatabaseSync.prototype,statements=[],steps=[]
  t.mock.method(DatabaseSync.prototype,'prepare',function(sql){
    const statement=prepare.call(this,sql)
    statements.push(statement)
    return statement
  })
  t.mock.method(DatabaseSync.prototype,'close',function(){
    try{
      steps.push(statements.splice(0).reduce((total,stmt)=>total+stmt.stat('vmStep'),0))
    }finally{close.call(this)}
  })
  for(const [before,after] of cases)assert.deepEqual(compareEditions(before,after).coverage,unchanged)
  // Eight times as many matches should be well below quadratic growth.
  assert.ok(steps[0]>0 && steps[1]<16*steps[0])
})

test('all four inputs are opened read-only at the file level',t=>{
  const before=fixture(t,[[1,1,[10]]]),after=fixture(t,[[2,1,[20]]])
  const {close}=DatabaseSync.prototype,checked=new Set()
  t.mock.method(DatabaseSync.prototype,'close',function(){
    try{
      // Even with the connection guard disabled, a zero-row write must fail.
      this.exec('PRAGMA query_only=OFF')
      for(const {name,file} of this.prepare('PRAGMA database_list').all()){
        if(name==='temp')continue
        const table=file.endsWith('cities.sqlite')?'links':'posting'
        assert.throws(()=>this.exec(`DELETE FROM ${name}.${table} WHERE 0`),/readonly/i)
        checked.add(file)
      }
    }finally{close.call(this)}
  })
  compareEditions(before,after)
  assert.equal(checked.size,4)
})

test('failed opens never create an input or disclose its path',t=>{
  const good=fixture(t,[[1,1,[10]]])
  const missing=good.cities+'-private'
  for(const field of ['catalog','cities']){
    const bad={...good,[field]:missing}
    for(const args of [[good,bad],[bad,good]]){
      assert.throws(()=>compareEditions(...args),error=>{
        assert.equal(error.stack,'Error: Unable to compare editions')
        return true
      })
      assert.equal(existsSync(missing),false)
    }
  }
})
