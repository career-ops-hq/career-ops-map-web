import assert from 'node:assert/strict'
import {DatabaseSync,constants} from 'node:sqlite'
import {test} from 'node:test'
import {rangeProof,validRangeProof} from '../intake/range-proof.mjs'

const version='a1'.repeat(32),previous='b2'.repeat(32)
const base=Object.freeze({after:10,first:15,end:50014,ceiling:60000,version})

function fixture(t){
  const db=new DatabaseSync(':memory:')
  t.after(()=>db.close())
  db.exec(`
    PRAGMA temp_store=MEMORY;
    CREATE TABLE postings(seq INTEGER PRIMARY KEY, source_key TEXT, listed INTEGER);
    CREATE TABLE sources(version TEXT, source_key TEXT);
    CREATE INDEX sources_key ON sources(version,source_key);
  `)
  const insert=db.prepare('INSERT INTO sources VALUES (?,?)')
  for(const key of ['both','both','current'])insert.run(version,key)
  for(const key of ['both','previous'])insert.run(previous,key)
  return db
}

// Compare the original two reads and both parameter transports on the very
// same snapshot. A failed seek never starts a second read in the reference.
function compare(db,range,expected){
  const {after,first,end,ceiling,version}=range
  db.exec('BEGIN')
  try{
    const seek=db.prepare(`
      SELECT seq FROM postings WHERE seq > CAST(? AS INTEGER) AND seq <= CAST(? AS INTEGER)
      ORDER BY seq LIMIT 1
    `)
    const seq=seek.get(after,ceiling)?.seq??null
    let n=null,referenceSteps=seek.stat('vmStep')
    if(seq===first){
      const count=db.prepare(`
        SELECT count(*) AS n FROM postings AS p
        WHERE p.seq > CAST(? AS INTEGER) AND p.seq <= CAST(? AS INTEGER)
          AND p.listed=1 AND EXISTS (
            SELECT 1 FROM sources AS src INDEXED BY sources_key
            WHERE src.version=? AND src.source_key=p.source_key
          )
      `)
      n=count.get(first-1,end,version).n
      referenceSteps+=count.stat('vmStep')
    }
    assert.deepEqual({seq,n},expected)
    const {sql,params}=rangeProof(range)
    const statement=db.prepare(sql)
    let proofSteps
    for(const args of [params,params.map(String)]){
      statement.resetStats()
      const rows=statement.all(...args)
      assert.equal(statement.stat('run'),1)
      if(args===params)proofSteps=statement.stat('vmStep')
      assert.equal(rows.length,1)
      assert.deepEqual({...rows[0]},expected)
      assert.equal(validRangeProof(rows[0],range),n)
    }
    return {referenceSteps,proofSteps}
  }finally{
    db.exec('ROLLBACK')
  }
}

test('gaps, inclusive end, duplicate keys and changing source versions agree with two reads',t=>{
  const db=fixture(t)
  db.exec(`
    INSERT INTO postings VALUES
      (10,'both',1),(15,'both',0),(17,'both',1),(19,'absent',1),
      (21,'previous',1),(35,'both',2),(37,NULL,1),(40,'both',NULL),
      (50013,'current',1),(50014,'current',1),(50015,'both',1),
      (60000,'current',1),(60001,'current',1)
  `)
  compare(db,base,{seq:15,n:3})
  compare(db,{...base,version:previous},{seq:15,n:2})
  compare(db,{...base,version:'0'.repeat(64)},{seq:15,n:0})
  compare(db,{...base,after:50015,first:60000,end:60000},{seq:60000,n:1})
  db.prepare("UPDATE sources SET version=? WHERE source_key='current'").run(previous)
  compare(db,base,{seq:15,n:1})
  compare(db,{...base,version:previous},{seq:15,n:4})
})

test('empty tails, earlier and later heads preserve the actual sequence without a count',t=>{
  const db=fixture(t)
  const range={after:0,first:1,end:50000,ceiling:50003,version}
  compare(db,range,{seq:null,n:null})
  db.exec("INSERT INTO postings VALUES (0,'both',1),(50002,'both',0),(50004,'both',1)")
  // The actual head can be beyond the expected count window but below the ceiling.
  compare(db,range,{seq:50002,n:null})
  compare(db,{...range,ceiling:50001},{seq:null,n:null})
  compare(db,{...range,first:50003,end:50003},{seq:50002,n:null})
  compare(db,{...range,first:50002,end:50003},{seq:50002,n:0})
  compare(db,{...range,after:50002,first:50003,end:50003},{seq:null,n:null})
})

test('integer and decimal-string bindings retain exact boundaries near MAX_SAFE_INTEGER',t=>{
  const db=fixture(t)
  const ceiling=Number.MAX_SAFE_INTEGER
  const insert=db.prepare("INSERT INTO postings VALUES (?,'both',1)")
  for(const distance of [50000,49999,5,0])insert.run(ceiling-distance)
  for(const [distance,count] of [[50000,3],[49999,3],[5,2],[0,1]]){
    const first=ceiling-distance,end=distance===50000?ceiling-1:ceiling
    compare(db,{after:first-1,first,end,ceiling,version},{seq:first,n:count})
  }
})

test('one static read binds every value and only accesses the two fixed tables',t=>{
  const db=fixture(t)
  const proof=rangeProof(base)
  assert.deepEqual(Object.keys(proof).sort(),['params','sql'])
  const {sql,params}=proof
  assert.deepEqual(params,[10,60000,15,14,50014,version])
  assert.equal(sql.match(/CAST\(\? AS INTEGER\)/g).length,5)
  assert.equal(sql.match(/\?/g).length,6)
  assert.ok(!sql.includes(version))
  assert.doesNotMatch(sql,/;/)
  assert.equal(rangeProof({after:0,first:1,end:3,ceiling:3,version:previous}).sql,sql)
  db.exec("INSERT INTO postings VALUES (15,'current',1); PRAGMA query_only=ON")
  db.setAuthorizer((action,table,name)=>{
    const allowed=action===constants.SQLITE_SELECT||
      (action===constants.SQLITE_READ&&['postings','sources'].includes(table))||
      (action===constants.SQLITE_FUNCTION&&name==='count')
    return allowed?constants.SQLITE_OK:constants.SQLITE_DENY
  })
  const stmt=db.prepare(sql)
  assert.deepEqual({...stmt.get(...params)},{seq:15,n:1})
  assert.equal(stmt.stat('run'),1)
  params[0]=50000
  assert.equal(rangeProof(base).params[0],10)
})

function assertBoundedPlan(db,{sql,params}){
  const plan=db.prepare('EXPLAIN QUERY PLAN '+sql).all(...params).map(row=>row.detail).join('\n')
  assert.match(plan,/SEARCH postings USING INTEGER PRIMARY KEY \(rowid>\? AND rowid<\?\)/)
  assert.match(plan,/SEARCH p USING INTEGER PRIMARY KEY \(rowid>\? AND rowid<\?\)/)
  assert.match(plan,/SEARCH src\b.*INDEX sources_key \(version=\? AND source_key=\?\)/)
  assert.doesNotMatch(plan,/SCAN (?:postings|p|sources|src)\b|USE TEMP B-TREE|AUTOMATIC/)
}

test('secondary indexes cannot divert either bounded rowid range',t=>{
  const db=fixture(t)
  const range={after:10,first:11,end:50010,ceiling:150000,version}
  function measure(label,n){
    assertBoundedPlan(db,rangeProof(range))
    const {referenceSteps,proofSteps}=compare(db,range,{seq:11,n})
    // Record the tradeoff without assuming that fewer trips mean less SQL work.
    t.diagnostic(label+' VM steps, two reads '+referenceSteps+', one read '+proofSteps)
  }
  db.exec(`
    WITH RECURSIVE ids(x) AS (VALUES(1) UNION ALL SELECT x+1 FROM ids WHERE x<150000)
    INSERT INTO postings SELECT x,'current',1 FROM ids;
  `)
  measure('Primary key',50000)
  db.exec(`
    CREATE INDEX postings_seq ON postings(seq);
    CREATE INDEX postings_listed ON postings(listed,source_key);
  `)
  measure('Listed and source key',50000)
  db.exec(`
    UPDATE postings SET listed=(seq%3=0);
    CREATE INDEX postings_selective ON postings(listed,seq,source_key);
  `)
  measure('Listed, sequence and source key, one in three listed',16667)
})

test('a stale or absent head skips the entire indexed 50,000-position count',t=>{
  const db=fixture(t)
  // Instrument the column used only by the count. The virtual column keeps
  // seq an INTEGER PRIMARY KEY. Discard any work done while loading the fixture.
  let visits=0,outside=0
  db.function('read_flag',{deterministic:true},(seq,flag)=>{
    visits++
    if(seq<101||seq>50100)outside++
    return flag
  })
  db.exec(`
    ALTER TABLE postings RENAME COLUMN listed TO flag;
    ALTER TABLE postings ADD COLUMN listed INTEGER AS (read_flag(seq,flag)) VIRTUAL;
    WITH RECURSIVE ids(x) AS (VALUES(1) UNION ALL SELECT x+1 FROM ids WHERE x<60001)
    INSERT INTO postings(seq,source_key,flag) SELECT x,'both',1 FROM ids WHERE x<>100;
    PRAGMA query_only=ON;
  `)
  const match={after:99,first:101,end:50100,ceiling:60001,version}
  const proof=rangeProof(match)
  assertBoundedPlan(db,proof)
  const stmt=db.prepare(proof.sql)
  function read(range,expected,expectedVisits){
    visits=outside=0
    stmt.resetStats()
    const rows=stmt.all(...rangeProof(range).params)
    assert.equal(rows.length,1)
    assert.deepEqual({...rows[0]},expected)
    assert.equal(visits,expectedVisits)
    assert.equal(outside,0)
    assert.equal(stmt.stat('run'),1)
    for(const counter of ['fullscanStep','sort','autoindex'])assert.equal(stmt.stat(counter),0)
    return stmt.stat('vmStep')
  }
  const work=read(match,{seq:101,n:50000},50000)
  // Compare VM work on the same connection, independent of host timing.
  for(const [first,end,ceiling,seq] of [[100,50099,60001,101],[102,50101,60001,101],[100,100,100,null]]){
    const steps=read({...match,first,end,ceiling},{seq,n:null},0)
    assert.ok(steps<work/100)
  }
})

test('the required source index is checked at prepare time, even on an empty tail',t=>{
  const db=new DatabaseSync(':memory:')
  t.after(()=>db.close())
  db.exec(`
    CREATE TABLE postings(seq INTEGER PRIMARY KEY, source_key TEXT, listed INTEGER);
    CREATE TABLE sources(version TEXT, source_key TEXT);
  `)
  assert.equal(db.prepare('SELECT seq FROM postings ORDER BY seq LIMIT 1').get(),undefined)
  assert.throws(()=>db.prepare(rangeProof(base).sql),/no such index: sources_key/)
})

function reject(range,seq=base.first){
  assert.throws(()=>rangeProof(range),{name:'TypeError',message:'Invalid range proof window'})
  assert.equal(validRangeProof({seq,n:0},range),null)
}

test('both APIs require the exact clipped 50,000-position window and a lowercase digest',()=>{
  for(const request of [null,undefined,[],{},true,2,'private',Object.create(base)])reject(request)
  for(const key of Object.keys(base)){
    const range={...base}
    delete range[key]
    reject(range)
  }
  for(const change of [
    {after:-1},{after:15},{after:16},{first:0},{first:10},{end:14},{end:50013},{end:50015},
    {ceiling:50013},{ceiling:10},{ceiling:25,end:24},{ceiling:25,end:26}
  ]){
    const range={...base,...change}
    reject(range,range.first)
  }
  for(const key of ['after','first','end','ceiling']){
    for(const value of [null,undefined,'10',true,1.5,NaN,Infinity,-Infinity,1n,Number.MAX_SAFE_INTEGER+1]){
      const range={...base,[key]:value}
      reject(range,range.first)
    }
  }
  for(const invalid of [null,1,[version],version.toUpperCase(),version.slice(1),version+'0',
    version+'\n','g'.repeat(64),"x' OR 1=1 --"])reject({...base,version:invalid})
  const clipped={...base,ceiling:25,end:25}
  assert.equal(validRangeProof({seq:15,n:11},clipped),11)
  assert.equal(validRangeProof({seq:15,n:12},clipped),null)
})

test('only a numeric count within the inclusive window can confirm, including zero',()=>{
  const seq=base.first
  for(const n of [0,1,49999,50000]){
    const row=Object.freeze(Object.assign(Object.create(null),{seq,n}))
    assert.equal(validRangeProof(row,base),n)
  }
  for(const n of [undefined,null,true,false,'0','1',0n,[],{},NaN,Infinity,-1,0.5,50001,2**53]){
    assert.equal(validRangeProof({seq,n},base),null)
  }
  for(const wrong of [null,undefined,14,16,15.5,'15',15n,[15],false,NaN,Infinity]){
    assert.equal(validRangeProof({seq:wrong,n:0},base),null)
  }
  for(const row of [null,undefined,0,false,[],[seq,0],{},{seq},{n:0},{seq,n:0,extra:true},
    {seq,n:0,[Symbol()]:true},Object.create({seq,n:0})])assert.equal(validRangeProof(row,base),null)
})

test('invalid projections and results do not invoke accessors or coerce private data',()=>{
  let reads=0
  function fail(){reads++;throw Error('private-detail')}
  const traps={get:fail,getOwnPropertyDescriptor:fail,ownKeys:fail}
  reject({...base,get first(){return fail()}})
  reject({...base,version:{toString:fail}})
  reject(new Proxy(base,traps))
  const row={seq:base.first,n:0}
  for(const value of [new Proxy(row,traps),{...row,get seq(){return fail()}},
    {...row,get n(){return fail()}},{...row,n:{valueOf:fail}}]){
    assert.equal(validRangeProof(value,base),null)
  }
  assert.equal(reads,0)
})
