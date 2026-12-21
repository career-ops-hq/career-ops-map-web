import {test} from 'node:test'
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {existsSync,mkdtempSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {indexCards} from '../catalog-rows.mjs'
import {mapProjection} from '../intake/map-projection.mjs'

const ref=n=>'jc_'+n.toString(16).padStart(24,'0')
const binary=id=>Buffer.from(id.slice(3),'hex')
const empty={same:0,changed:0,missing:0,absent:0,stale:0}
const built='2026-03-10T18:00:00Z'
const job=n=>({
  id:ref(n),title:'Data Engineer',url:'https://example.test/jobs/'+n,
  employer:{name:'Example Labs'},locations:['Madrid · Spain','Bogotá · Colombia'],
  posted_on:'2026-03-08',listing:{state:'listed',first_seen_at:built}
})
const table='CREATE TABLE card(title,company,location,url,posted);'
const base='CREATE TABLE posting(ref BLOB NOT NULL); CREATE UNIQUE INDEX by_ref ON posting(ref);'
const supplement='CREATE TABLE posting(ref BLOB NOT NULL UNIQUE);'

function pathFor(t){
  const dir=mkdtempSync(join(tmpdir(),'map-projection-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  return join(dir,'catalog.sqlite')
}

function create(t,sql,populate){
  const catalog=pathFor(t)
  const db=new DatabaseSync(catalog)
  try{
    db.exec(sql)
    populate?.(db)
  }finally{db.close()}
  return catalog
}

// Use the shared projection writer, with gaps and a different insertion
// order for postings. A raw supplement can start far above local row one.
function fixture(t,schema,rows){
  return create(t,table+schema+`
    CREATE TABLE facts(geo,remote,day,seen);
    CREATE VIRTUAL TABLE words USING fts5(title,company,location,tags,content='');
  `,db=>{
    const meta={built,mapped:0,remote:0,recent:0,dated:0}
    const add=indexCards(db,meta)
    for(const [row,card] of rows){
      meta.total=row-1
      assert.equal(add(card),row)
    }
    const put=db.prepare('INSERT INTO posting(rowid,ref) VALUES(?,?)')
    for(const [row,card] of rows.toReversed())put.run(row,binary(card.id))
  })
}

for(const [kind,schema] of [['base',base],['supplement',supplement]]){
  test(kind+' counts only requested references, regardless of local order or identical content',t=>{
    const catalog=fixture(t,schema,[[9000007,job(1)],[43,job(2)],[302,job(3)],[8,job(4)]])
    const cards=[{...job(2),title:'Staff Data Engineer'},{...job(1),id:ref(5)},job(1)]
    const removed=[ref(6),ref(3)]
    const before=structuredClone({cards,removed})
    const input={catalog,cards,removed}
    const counts={same:1,changed:1,missing:1,absent:1,stale:1}
    assert.deepEqual(mapProjection(input),counts)
    assert.deepEqual(mapProjection(input),counts)
    assert.deepEqual({cards,removed},before)
    assert.deepEqual(mapProjection({catalog,cards:[]}),empty)
    assert.deepEqual(mapProjection({catalog,cards:[],removed:[ref(1)]}),{...empty,stale:1})
  })

  test(kind+' uses indexed binary lookups and takes no sequential steps on hits or misses',t=>{
    const catalog=create(t,table+schema,db=>{
      db.exec(`
        WITH RECURSIVE seq(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM seq WHERE i<8192)
        INSERT INTO posting(rowid,ref) SELECT i,unhex(printf('%024x',i)) FROM seq;
        INSERT INTO card(rowid,title,company,location,url,posted)
          SELECT rowid,'Engineer','','','https://example.test/jobs/'||rowid,NULL FROM posting;
      `)
    })
    // Measure the statements executed by the production function, before
    // closing SQLite finalizes them. An independent example query can drift.
    const {prepare,close}=DatabaseSync.prototype
    const statements=[],stats=[]
    t.mock.method(DatabaseSync.prototype,'prepare',function(sql){
      const stmt=prepare.call(this,sql)
      if(/^\s*SELECT\b/i.test(sql))statements.push(stmt)
      return stmt
    })
    t.mock.method(DatabaseSync.prototype,'close',function(){
      try{
        for(const stmt of statements){
          const plan=prepare.call(this,'EXPLAIN QUERY PLAN '+stmt.sourceSQL).all(Buffer.alloc(12))
          stats.push({plan:plan.map(row=>row.detail).join(' '),scans:stmt.stat('fullscanStep'),runs:stmt.stat('run')})
        }
      }finally{close.call(this)}
    })
    assert.deepEqual(mapProjection({catalog,cards:[job(8192),job(9000)],removed:[ref(7000),ref(9001)]}),
      {...empty,changed:1,missing:1,stale:1,absent:1})
    assert.equal(stats.length,1)
    assert.equal(stats[0].runs,4)
    assert.equal(stats[0].scans,0)
    assert.match(stats[0].plan,/SEARCH p USING (?:COVERING )?INDEX .* \(ref=\?\)/)
    assert.match(stats[0].plan,/SEARCH c USING INTEGER PRIMARY KEY/)
  })
}

test('all five projected fields count, with ordered locations and exact dates but no collection clock',t=>{
  const card=job(12)
  const catalog=fixture(t,base,[[81,card]])
  const check=patch=>mapProjection({catalog,cards:[{...card,...patch}]})
  for(const patch of [{title:'Data engineer'},{employer:{name:'Other Labs'}},{url:card.url+'?lang=en'},
    {locations:card.locations.toReversed()},{locations:[]},{posted_on:'2026-03-09'},{posted_on:null}]){
    assert.deepEqual(check(patch),{...empty,changed:1})
  }
  assert.deepEqual(check({listing:{state:'listed',first_seen_at:'2026-03-11T19:00:00Z'}}),{...empty,same:1})
})

test('missing optional values follow the writer defaults for company, locations and posting date',t=>{
  const {employer,locations,posted_on,...minimal}=job(7)
  const catalog=fixture(t,supplement,[[2000000,minimal]])
  for(const card of [minimal,{...minimal,employer:null,locations:[],posted_on:null}])
    assert.deepEqual(mapProjection({catalog,cards:[card]}),{...empty,same:1})
  assert.deepEqual(mapProjection({catalog,cards:[{...minimal,posted_on}]}),{...empty,changed:1})
})

test('rejects invalid, duplicated and contradictory references, even for missing records',t=>{
  const catalog=fixture(t,base,[[3,job(1)]])
  const invalid=/Invalid or repeated posting reference/
  for(const id of [null,12,[ref(1)],'JC_'+'0'.repeat(24),'jc_'+'A'.repeat(24),ref(1)+'0',ref(1).slice(1),
    ref(1).slice(0,-1)+'g','private-marker']){
    assert.throws(()=>mapProjection({catalog,cards:[{...job(1),id}]}),invalid)
    assert.throws(()=>mapProjection({catalog,cards:[],removed:[id]}),invalid)
  }
  for(const n of [1,2]){
    assert.throws(()=>mapProjection({catalog,cards:[job(n),{...job(n),title:'Other'}]}),invalid)
    assert.throws(()=>mapProjection({catalog,cards:[],removed:[ref(n),ref(n)]}),invalid)
    assert.throws(()=>mapProjection({catalog,cards:[job(n)],removed:[ref(n)]}),invalid)
  }
})

test('malformed inputs and non-listed cards cannot be counted as changes or absences',t=>{
  const catalog=create(t,table+base)
  for(const args of [null,{catalog},{catalog,cards:null},{catalog,cards:job(1)},{catalog,cards:[],removed:ref(1)},
    {catalog,cards:[],removed:null},{catalog:'',cards:[]}]){
    assert.throws(()=>mapProjection(args),/Expected a Map catalog/)
  }
  for(const patch of [{listing:null},{listing:{state:'delisted'}},{title:' '},{url:3},{locations:'Madrid'},
    {locations:[null]},{locations:Array(1)},{employer:'private-marker'},{employer:{name:42}},{posted_on:1}]){
    assert.throws(()=>mapProjection({catalog,cards:[{...job(1),...patch}]}),/Expected a listed public card/)
  }
  assert.throws(()=>mapProjection({catalog,cards:[null]}),/Expected a listed public card/)
})

test('opening failures stay private and missing files are never created',t=>{
  const catalog=pathFor(t)
  const check=()=>assert.throws(()=>mapProjection({catalog,cards:[job(1)]}),error=>{
    assert.equal(error.message,'Unable to read Map projection')
    assert.equal(error.cause,undefined)
    assert.equal(error.stack,String(error))
    return true
  })
  check()
  assert.equal(existsSync(catalog),false)
  writeFileSync(catalog,'private-marker')
  check()
})

test('incompatible and unindexed tables fail before looking up any data',t=>{
  for(const schema of [base,table,base+'CREATE TABLE card(title,company,location,url);',
    table+'CREATE TABLE posting(ref TEXT UNIQUE);',table+'CREATE TABLE posting(ref BLOB);',
    table+'CREATE TABLE posting(ref BLOB); CREATE INDEX by_hex ON posting(hex(ref));']){
    const catalog=create(t,schema)
    assert.throws(()=>mapProjection({catalog,cards:[]}),/Map projection/)
  }
})

test('an orphan, duplicate or invalid projected row fails for both listed and withdrawn references',t=>{
  for(const fault of ['DELETE FROM card','UPDATE card SET title=NULL','UPDATE card SET location=17',
    'UPDATE card SET company=NULL','UPDATE card SET posted=42','UPDATE card SET url=zeroblob(4)',
    'INSERT INTO posting(rowid,ref) SELECT 17,ref FROM posting']){
    const catalog=create(t,table+'CREATE TABLE posting(ref BLOB); CREATE INDEX by_ref ON posting(ref);',db=>{
      db.prepare('INSERT INTO posting(rowid,ref) VALUES(3,?)').run(binary(ref(1)))
      db.exec("INSERT INTO card VALUES('unrelated','','','https://example.test/other',NULL);"+
        "INSERT INTO card(rowid,title,company,location,url,posted) VALUES(3,'private-marker','','','https://example.test',NULL)")
      db.exec(fault)
    })
    assert.throws(()=>mapProjection({catalog,cards:[job(1)]}),/Inconsistent Map posting/)
    assert.throws(()=>mapProjection({catalog,cards:[],removed:[ref(1)]}),/Inconsistent Map posting/)
    assert.deepEqual(mapProjection({catalog,cards:[job(2)]}),{...empty,missing:1})
  }
})

test('cancellation stops before opening and between each kind of lookup, closing the read transaction',t=>{
  const catalog=fixture(t,supplement,[[51,job(1)],[90,job(2)]])
  const cancelled={name:'AbortError',message:'Map projection aborted'}
  const reason=new Error('private-marker '+catalog)
  assert.throws(()=>mapProjection({catalog:pathFor(t),cards:[],signal:AbortSignal.abort(reason)}),cancelled)
  const {prepare}=DatabaseSync.prototype
  let connection,controller,runs
  t.mock.method(DatabaseSync.prototype,'prepare',function(sql){
    const stmt=prepare.call(this,sql)
    if(/^\s*SELECT\b/i.test(sql)){
      connection=this
      const {all}=stmt
      t.mock.method(stmt,'all',function(...args){
        const rows=all.apply(this,args)
        runs++
        controller.abort(reason)
        return rows
      })
    }
    return stmt
  })
  for(const args of [{cards:[job(1),job(2)]},{cards:[job(1)],removed:[ref(2)]},
    {cards:[],removed:[ref(1),ref(2)]},{cards:[],removed:[ref(2)]}]){
    controller=new AbortController()
    runs=0
    assert.throws(()=>mapProjection({catalog,signal:controller.signal,...args}),cancelled)
    assert.equal(runs,1)
    assert.equal(connection.isOpen,false)
  }
})

test('the operator can compare a file with all filesystem writes and network access disabled',t=>{
  const catalog=fixture(t,base,[[100,job(1)]])
  const module=new URL('../intake/map-projection.mjs',import.meta.url)
  const result=execFileSync(process.execPath,['--permission','--allow-fs-read=*','--input-type=module','-e',`
    import {mapProjection} from ${JSON.stringify(module.href)}
    const result=mapProjection({catalog:process.argv[1],cards:[${JSON.stringify(job(1))}]})
    console.log(JSON.stringify(result))
  `,catalog],{encoding:'utf8',env:{}})
  assert.deepEqual(JSON.parse(result),{...empty,same:1})
})
