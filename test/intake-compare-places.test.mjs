import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {mkdtempSync,readFileSync,readdirSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {dirname,join,relative} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {test} from 'node:test'
import {comparePlaces} from '../intake/compare-places.mjs'
import {placeCoverage} from '../intake/place-coverage.mjs'

const seal='a'.repeat(64)
const binary=n=>Buffer.from(n.toString(16).padStart(24,'0'),'hex')
const posting='CREATE TABLE posting(ref BLOB NOT NULL); CREATE UNIQUE INDEX by_ref ON posting(ref)'
const links='CREATE TABLE cities.links(card INTEGER,city INTEGER,PRIMARY KEY(card,city)) WITHOUT ROWID'

// Each fixture assigns its own dense ordinals in insertion order. No card
// text, city names, coordinates or auxiliary lookup tables are available.
function edition(t,rows=[],options={}){
  const dir=mkdtempSync(join(tmpdir(),"places #?' "))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const catalog=join(dir,'catalog.sqlite'),cities=join(dir,'cities.sqlite')
  const digest=options.seal??seal
  const providers=[]
  const db=new DatabaseSync(catalog)
  try{
    db.prepare('ATTACH ? AS cities').run(cities)
    db.exec(`BEGIN; CREATE TABLE metadata(json); ${options.posting??posting}; ${options.links??links}`)
    const insert=db.prepare('INSERT INTO posting(rowid,ref) VALUES(?,?)')
    const link=db.prepare('INSERT INTO cities.links(card,city) VALUES(?,?)')
    for(const [key,ats,towns=[]] of rows){
      providers.push(ats)
      insert.run(providers.length,binary(key))
      for(const town of towns)link.run(providers.length,town)
    }
    db.prepare('INSERT INTO metadata VALUES(?)').run(JSON.stringify({seal:digest,total:providers.length}))
    options.edit?.(db,providers)
    db.exec('COMMIT')
  }finally{db.close()}
  return Object.freeze({catalog,cities,seal:digest,providers:Object.freeze(providers)})
}

function rejects(input){
  assert.throws(()=>comparePlaces(input),error=>{
    assert.equal(error.message,'Unable to compare places')
    assert.equal(error.stack,error.toString())
    assert.equal(error.cause,undefined)
    assert.deepEqual(Object.keys(error),[])
    return true
  })
}

test('matching uses all twelve bytes and each catalog owns its provider and city ordinals',t=>{
  const high=1n<<95n,last=(1n<<96n)-1n
  const before=edition(t,[
    [0,'shared',[10,20]],[1,'moving',[10]],[last,'shared',[30]],
    [high,'moving',[10,30]],[4,'gone',[40]],[5,'shared'],[6,'churn',[10]]
  ])
  const after=edition(t,[
    [high,'moving',[30]],[last,'shared'],[7,'churn'],[1,'moving',[50]],
    [5,'shared',[30,40]],[0,'shared'],[8,'new',[10]],[9,'new']
  ],{seal:'b'.repeat(64)})
  const counts=[
    {ats:'churn',before:1,after:1,both:0,lost:0,gained:0},
    {ats:'gone',before:1,after:0,both:0,lost:0,gained:0},
    {ats:'moving',before:2,after:2,both:2,lost:0,gained:0},
    {ats:'new',before:0,after:2,both:0,lost:0,gained:0},
    {ats:'shared',before:3,after:3,both:3,lost:2,gained:1}
  ]
  const expected=placeCoverage(counts)
  assert.deepEqual(comparePlaces({before,after}),expected)
  assert.deepEqual(comparePlaces({before:after,after:before}),placeCoverage(counts.map(row=>({
    ...row,before:row.after,after:row.before,lost:row.gained,gained:row.lost
  }))))
  assert.deepEqual(comparePlaces({before,after}),expected)
})

test('empty catalogs, identical editions and changed links under the same seal are distinct',t=>{
  const empty=edition(t)
  const before=edition(t,[[4,'a',[2,3]],[1,'a']])
  const after=edition(t,[[4,'a'],[1,'a']])
  assert.deepEqual(comparePlaces({before:empty,after:empty}),[])
  assert.deepEqual(comparePlaces({before:empty,after}),[
    {ats:'a',before:0,after:2,both:0,lost:0,gained:0,state:'unknown'}
  ])
  assert.deepEqual(comparePlaces({before,after:before}),[
    {ats:'a',before:2,after:2,both:2,lost:0,gained:0,state:'ok'}
  ])
  assert.deepEqual(comparePlaces({before,after}),[
    {ats:'a',before:2,after:2,both:2,lost:1,gained:0,state:'watch'}
  ])
})

test('a provider conflict rejects the whole comparison, even on a posting without a city',t=>{
  const before=edition(t,[[1,'a'],[2,'b'],[3,'c']])
  const after=edition(t,[[3,'a'],[1,'a'],[2,'b']])
  rejects({before,after})
  rejects({before:after,after:before})
})

test('only dense data properties and valid ATS labels can attribute a posting',t=>{
  const after=edition(t),before=edition(t,[[1,'valid']])
  let calls=0
  const getter={get(){calls++;return 'valid'}}
  const inherited=Object.setPrototypeOf(Array(1),['valid'])
  for(const providers of [undefined,null,'valid',[],['a','b'],Array(1),inherited,
    Object.defineProperty([],0,getter),[null],[1],[''],['a\n'],['A'],['a_b'],['x'.repeat(49)]])
    rejects({before:{...before,providers},after})
  for(const key of Object.keys(before))
    rejects({before:Object.defineProperty({...before},key,getter),after})
  rejects(Object.defineProperty({after},'before',getter))
  rejects({before:Object.assign([],before),after})
  for(const value of [null,undefined,{},[],{before},Object.assign([],{before,after}),Object.create({before,after})])
    rejects(value)
  assert.equal(calls,0)
})

test('one metadata row must bind the supplied seal, provider count and actual posting count',t=>{
  const good=edition(t,[[1,'a']])
  for(const bad of [null,'','x'.repeat(64),seal+'0',seal.slice(1),'b'.repeat(64)])
    rejects({before:good,after:{...good,seal:bad}})
  for(const json of ['{private','null','[]','{}',JSON.stringify({total:1}),
    ...[-1,0,2,1.5,'1',Number.MAX_SAFE_INTEGER+1].map(total=>JSON.stringify({seal,total}))]){
    const before=edition(t,[[1,'a']],{edit:db=>db.prepare('UPDATE metadata SET json=?').run(json)})
    rejects({before,after:good})
  }
  for(const sql of ['DELETE FROM metadata','INSERT INTO metadata SELECT json FROM metadata',
    'UPDATE metadata SET json=cast(json AS BLOB)','DELETE FROM posting',
    'INSERT INTO posting VALUES(zeroblob(12))']){
    const after=edition(t,[[1,'a']],{edit:db=>db.exec(sql)})
    rejects({before:good,after})
  }
})

test('invalid keys and sparse ordinals fail on unmatched tails as well as shared postings',t=>{
  const good=edition(t,[[1,'a']])
  for(const value of ['zeroblob(11)','zeroblob(13)',"'private note'","x'ffffffffffffffffffffffffff'"]){
    const invalid=edition(t,[[1,'a'],[2,'b']],{edit:db=>db.exec('UPDATE posting SET ref='+value+' WHERE rowid=2')})
    rejects({before:good,after:invalid})
    rejects({before:invalid,after:good})
  }
  for(const id of ['0','-1','3','9007199254740993']){
    const before=edition(t,[[1,'a'],[2,'b']],{edit:db=>db.exec('UPDATE posting SET rowid='+id+' WHERE rowid=2')})
    rejects({before,after:good})
  }
})

test('the reference index must be unique, complete, binary and exactly keyed on the BLOB',t=>{
  const before=edition(t)
  for(const schema of [
    'CREATE TABLE posting(ref BLOB NOT NULL)',
    posting.replace('UNIQUE ',''),
    posting.replace('BLOB','TEXT'),
    posting.replace('ref BLOB','rowid INTEGER,ref BLOB'),
    posting.replace('ref BLOB','extra,ref BLOB').replace('ON posting(ref)','ON posting(ref,extra)'),
    posting+' WHERE ref IS NOT NULL',
    posting.replace('ON posting(ref)','ON posting(ref COLLATE NOCASE)'),
    posting.replace('ON posting(ref)','ON posting(length(ref))')
  ])rejects({before,after:edition(t,[],{posting:schema})})
  const after=edition(t,[[1,'a'],[1,'a']],{posting:posting.replace('UNIQUE ','')})
  rejects({before,after})
})

test('every link uses a local posting ordinal and an integer city, including withdrawn jobs',t=>{
  const after=edition(t)
  for(const pair of ['0,1','-1,2','2,3','1.5,4',"'bad',1",'1,0','1,-1','1,0.5',"1,'bad'",'1,9007199254740993']){
    const before=edition(t,[[1,'a']],{edit:db=>db.exec('INSERT INTO cities.links VALUES('+pair+')')})
    rejects({before,after})
    rejects({before:after,after:before})
  }
  for(const invalid of [links.replace(' WITHOUT ROWID',''),links.replace('KEY(card,city)','KEY(city,card)'),
    links.replace('card INTEGER','card TEXT'),links.replace('city INTEGER','city REAL')])
    rejects({before:edition(t,[],{links:invalid}),after})
})

test('only closed local files can be compared, including for an empty edition',t=>{
  const after=edition(t)
  for(const field of ['catalog','cities']){
    const path=after[field],dir=dirname(path),files=readdirSync(dir)
    for(const value of [undefined,'',':memory:',relative(process.cwd(),path),dir,path+'\0',path+'-missing'])
      rejects({before:{...after,[field]:value},after})
    assert.deepEqual(readdirSync(dir),files)
    for(const suffix of ['-wal','-journal']){
      const before=edition(t)
      writeFileSync(before[field]+suffix,'pending')
      rejects({before,after})
    }
    const before=edition(t)
    writeFileSync(before[field],readFileSync(before[field]).subarray(0,512))
    rejects({before,after})
  }
})

test('a process without write permission leaves all four files and directories untouched',t=>{
  const before=edition(t,[[1,'a',[2,3]],[2,'b']])
  const after=edition(t,[[2,'b',[4]],[1,'a']])
  const files=[before.catalog,before.cities,after.catalog,after.cities]
  for(const path of files){
    const db=new DatabaseSync(path)
    try{db.exec('PRAGMA journal_mode=WAL')}finally{db.close()}
  }
  const snapshot=()=>files.map(path=>[readdirSync(dirname(path)).sort(),readFileSync(path)])
  const original=snapshot(),module=new URL('../intake/compare-places.mjs',import.meta.url)
  const result=execFileSync(process.execPath,['--permission','--allow-fs-read=*','--input-type=module','-e',`
    import {readFileSync} from 'node:fs'
    import {comparePlaces} from ${JSON.stringify(module.href)}
    console.log(JSON.stringify(comparePlaces(JSON.parse(readFileSync(0)))))
  `],{env:{},input:JSON.stringify({before,after})})
  assert.deepEqual(JSON.parse(result),[
    {ats:'a',before:1,after:1,both:1,lost:1,gained:0,state:'watch'},
    {ats:'b',before:1,after:1,both:1,lost:0,gained:1,state:'ok'}
  ])
  assert.deepEqual(snapshot(),original)
})

test('two index walks and two link scans cover reversed catalogs without per-posting queries or sorts',t=>{
  const total=60017
  function* inventory(later){
    for(let i=0;i<total;i++){
      const key=later?total-1-i:i
      // Exactly five percent, just below it and the absolute override.
      if(key<200)yield [key,'exact',(key<10)!==later?[1]:[]]
      else if(key<401)yield [key,'below',!later&&key<210?[2]:[]]
      else yield [key,'large',(key<901?!later:key%3!==0)?[3]:[]]
    }
  }
  // The key's collation belongs to the index. Inheriting another collation
  // from the column can silently introduce a large temporary sort.
  const alternate='CREATE TABLE posting(ref BLOB NOT NULL COLLATE NOCASE); '+
    'CREATE UNIQUE INDEX by_ref ON posting(ref COLLATE BINARY DESC)'
  const before=edition(t,inventory(false),{posting:alternate}),after=edition(t,inventory(true))
  const {prepare,close}=DatabaseSync.prototype,statements=[],stats=[],plan=[]
  t.mock.method(DatabaseSync.prototype,'prepare',function(sql){
    const stmt=prepare.call(this,sql)
    statements.push(stmt)
    if(sql.includes('UNION ALL'))
      plan.push(...prepare.call(this,'EXPLAIN QUERY PLAN '+sql).all().map(row=>row.detail))
    return stmt
  })
  t.mock.method(DatabaseSync.prototype,'close',function(){
    try{
      for(const stmt of statements)stats.push({
        runs:stmt.stat('run'),sorts:stmt.stat('sort'),indexes:stmt.stat('autoindex')
      })
    }finally{close.call(this)}
  })
  const large=total-401
  assert.deepEqual(comparePlaces({before,after}),[
    {ats:'below',before:201,after:201,both:201,lost:10,gained:0,state:'watch'},
    {ats:'exact',before:200,after:200,both:200,lost:10,gained:190,state:'review'},
    {ats:'large',before:large,after:large,both:large,lost:500,gained:0,state:'review'}
  ])
  assert.equal(plan.filter(detail=>detail.includes('USING COVERING INDEX by_ref')).length,2)
  assert.ok(plan.every(detail=>!detail.includes('SEARCH ')&&!detail.includes('TEMP B-TREE')))
  assert.ok(stats.length<50&&stats.every(s=>s.runs<=1&&!s.sorts&&!s.indexes))
})
