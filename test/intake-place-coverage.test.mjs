import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {test} from 'node:test'
import {placeCoverage} from '../intake/place-coverage.mjs'

const group=(ats,both,lost=0,gained=0)=>({ats,before:both,after:both,both,lost,gained})
const max=Number.MAX_SAFE_INTEGER

test('only retained postings can lose coverage, even when inventory or gains grow',()=>{
  const churn={ats:'churn',before:90000,after:20,both:10,lost:0,gained:0}
  const offset={ats:'offset',before:5000,after:9000,both:200,lost:10,gained:190}
  const none={ats:'none',before:800,after:800,both:0,lost:0,gained:0}
  const rows=Object.freeze([offset,none,churn].map(Object.freeze))
  assert.deepEqual(placeCoverage(rows),[
    {...churn,state:'ok'},{...none,state:'unknown'},{...offset,state:'review'}
  ])
})

test('the absence of a group differs from an empty intersection or a tiny cohort',()=>{
  assert.deepEqual(placeCoverage([]),[])
  const added={...group('added',0),after:500}
  const removed={...group('removed',0),before:500}
  for(const row of [group('empty',0),added,removed])
    assert.deepEqual(placeCoverage([row]),[{...row,state:'unknown'}])
  for(const [both,lost,gained,state] of [
    [1,0,0,'ok'],[1,0,1,'ok'],[1,1,0,'watch'],[9,9,0,'watch'],[10,10,0,'review']
  ]){
    const row=group('small',both,lost,gained)
    assert.deepEqual(placeCoverage([row]),[{...row,state}])
  }
})

test('loss count, five percent and the absolute override include their boundaries',()=>{
  for(const [both,lost,state] of [
    [180,9,'watch'],[199,10,'review'],[200,10,'review'],[201,10,'watch'],
    [9980,499,'review'],[9981,499,'watch'],[10001,500,'review'],
    [max,499,'watch'],[max,500,'review'],[max,max,'review']
  ]){
    const row=group('threshold',both,lost)
    assert.deepEqual(placeCoverage([row]),[{...row,state}])
  }
})

test('one traversal snapshots reused records and sorts by ASCII without leaking extra fields',()=>{
  let visits=0
  const labels=['z'.repeat(48),'a0','aa','a-','constructor','a']
  const input={
    *[Symbol.iterator](){
      visits++
      const row=Object.create(null)
      row.detail='private note'
      for(const [i,ats] of labels.entries())yield Object.assign(row,group(ats,100,i))
      row.ats='changed'
    }
  }
  const expected=['a','a-','a0','aa','constructor','z'.repeat(48)].map(ats=>{
    const lost=labels.indexOf(ats)
    return {...group(ats,100,lost),state:lost?'watch':'ok'}
  })
  assert.deepEqual(placeCoverage(input),expected)
  assert.equal(visits,1)
  assert.deepEqual(placeCoverage(new Set(labels.map((ats,i)=>group(ats,100,i)))),expected)
})

test('safe counts are independent across groups and opposite transitions are disjoint',()=>{
  const a=group('a',max,0,max),b=group('b',max,max-1,1)
  assert.deepEqual(placeCoverage([b,a]),[{...a,state:'ok'},{...b,state:'review'}])
  for(const row of [
    {...a,before:max-1},{...b,after:max-1},group('a',0,1),group('a',0,0,1),
    group('a',5,4,2),group('a',max,max,1),group('a',max,1,max)
  ])assert.throws(()=>placeCoverage([row]))
})

test('invalid ATS labels, duplicates and incomplete or coercible records fail closed',()=>{
  const row=group('valid',20,3,2)
  for(const input of [null,undefined,0,false,'','text',{},[null],[[]],[true],Array(1),
    [Object.create(row)],[row,group('other',10),group('valid',0)]])
    assert.throws(()=>placeCoverage(input))
  for(const ats of [null,42,'','A','aB','9a','-a','a_b','\u0430ts','a\n',' a','a ','a'.repeat(49),['a']])
    assert.throws(()=>placeCoverage([{...row,ats}]))
  for(const key of Object.keys(row)){
    const partial={...row}
    delete partial[key]
    assert.throws(()=>placeCoverage([partial]))
    if(key!=='ats')for(const bad of [NaN,Infinity,-1,0.5,max+1,'1',true,null,1n,{}])
      assert.throws(()=>placeCoverage([{...row,[key]:bad}]))
  }
})

test('accessor properties are rejected without running getters or setters',()=>{
  let calls=0
  const valid=group('valid',20,3,2)
  for(const name of [...Object.keys(valid),'extra',Symbol('extra')]){
    for(const descriptor of [{get(){calls++;return valid[name]}},{set(value){calls++}}]){
      const row=Object.defineProperty({...valid},name,{...descriptor,enumerable:false})
      assert.throws(()=>placeCoverage([row]))
    }
  }
  assert.equal(calls,0)
})

test('a late stream error cannot return a partial report or expose input details',()=>{
  function* broken(){
    yield group('complete',30)
    throw Error('private note')
  }
  assert.throws(()=>placeCoverage(broken()),error=>{
    assert(error instanceof Error)
    assert.doesNotMatch(error.stack,/private note/)
    assert.equal(error.cause,undefined)
    return true
  })
  let closed=false
  function* duplicate(){
    try{
      yield group('already',0)
      yield group('already',1)
    }finally{closed=true}
  }
  assert.throws(()=>placeCoverage(duplicate()))
  assert.equal(closed,true)
})

// The sealed source must supply a unique ref -> ATS projection. The catalog
// has no ATS column and a brand match is optional. Leave missing labels NULL
// so validation rejects incomplete attribution instead of dropping postings.
// Materialize just labels, local IDs and the change in city presence. This
// evaluates each EXISTS once per retained posting. Unary + keeps the lookup
// indexed even when the link columns have no declared affinity.
const coverageSql=`
  WITH pairs AS MATERIALIZED (
    SELECT r.ats,b.rowid AS oldCard,a.rowid AS newCard,
      CASE WHEN b.rowid IS NOT NULL AND a.rowid IS NOT NULL THEN
        EXISTS(SELECT 1 FROM oldCities.links WHERE card=+b.rowid) -
        EXISTS(SELECT 1 FROM newCities.links WHERE card=+a.rowid)
      END AS delta
    FROM main.posting b FULL JOIN newCatalog.posting a ON a.ref=b.ref
    LEFT JOIN temp.readers r ON r.ref=coalesce(b.ref,a.ref)
  )
  SELECT ats,count(oldCard) AS before,count(newCard) AS after,count(delta) AS both,
    count(*) FILTER(WHERE delta=1) AS lost,count(*) FILTER(WHERE delta=-1) AS gained
  FROM pairs GROUP BY ats`

test('a SQLite cursor counts the last city lost once, independent of order, moves and churn',t=>{
  const db=new DatabaseSync(':memory:')
  t.after(()=>db.close())
  db.exec(`PRAGMA temp_store=MEMORY;
    PRAGMA automatic_index=OFF;
    ATTACH ':memory:' AS newCatalog;
    ATTACH ':memory:' AS oldCities;
    ATTACH ':memory:' AS newCities;
    CREATE TEMP TABLE readers(ref BLOB PRIMARY KEY,ats TEXT NOT NULL) WITHOUT ROWID`)
  const reader=db.prepare('INSERT INTO readers VALUES (?,?)')
  function edition(catalog,cities,type){
    db.exec(`CREATE TABLE ${catalog}.posting(ref BLOB NOT NULL UNIQUE);
      CREATE TABLE ${cities}.links(card ${type},city ${type},PRIMARY KEY(card,city)) WITHOUT ROWID;
      CREATE INDEX ${cities}.by_city ON links(city,card)`)
    const posting=db.prepare(`INSERT INTO ${catalog}.posting(rowid,ref) VALUES (?,?)`)
    const link=db.prepare(`INSERT INTO ${cities}.links VALUES (?,?)`)
    return (id,ref,towns)=>{
      if(towns===null)return
      posting.run(id,ref)
      for(const town of towns)link.run(id,town)
    }
  }
  const before=edition('main','oldCities','INTEGER'),after=edition('newCatalog','newCities','')
  // null means absent from that edition. An empty list means present without a city.
  const postings=[
    ['a',[1,2],[2]],['a',[1],[3]],['a',[],[]],['a',[2,3],[]],['a',[4],[]],['a',[],[1,2]],
    ['a',[1],null],['a',[2],null],['a',null,[2]],['b',[1],null],['b',null,[]],['c',[],[1]]
  ]
  for(const [i,[ats,oldTowns,newTowns]] of postings.entries()){
    const ref=Buffer.alloc(12)
    ref.writeUInt32BE(i+1,8)
    reader.run(ref,ats)
    before(i+1,ref,oldTowns)
    after(postings.length-i,ref,newTowns)
  }
  const plan=db.prepare('EXPLAIN QUERY PLAN '+coverageSql).all()
  for(const name of ['oldCities','newCities']){
    const probes=plan.filter(row=>row.detail.includes(name+'.links'))
    assert.equal(probes.length,1)
    assert.match(probes[0].detail,/^SEARCH .*\(card=\?\)/)
  }
  const query=db.prepare(coverageSql)
  const expected=[
    {ats:'a',before:8,after:7,both:6,lost:2,gained:1,state:'watch'},
    {ats:'b',before:1,after:1,both:0,lost:0,gained:0,state:'unknown'},
    {ats:'c',before:1,after:1,both:1,lost:0,gained:1,state:'ok'}
  ]
  assert.deepEqual(placeCoverage(query.iterate()),expected)
  db.exec("BEGIN; DELETE FROM readers WHERE ats='b'")
  assert.throws(()=>placeCoverage(query.iterate()))
  db.exec('ROLLBACK; PRAGMA query_only=ON')
  assert.deepEqual(placeCoverage(query.iterate()),expected)
})
