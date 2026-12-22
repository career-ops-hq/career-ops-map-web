import {test} from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {execFileSync} from 'node:child_process'
import {existsSync,mkdirSync,mkdtempSync,readFileSync,rmSync,statSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {sha} from '../catalog-source.mjs'
import {indexCards} from '../catalog-rows.mjs'
import {edition,joinEdition} from '../map-edition.mjs'
import {makeSnapshot} from '../intake/snapshot.mjs'
import {checkAddedPlaces} from '../intake/check-added-places.mjs'

const first='2026-03-01T10:00:00Z',later='2026-03-10T10:00:00Z'
const ref=n=>'jc_'+n.toString(16).padStart(24,'0')
const job=(n,locations=[],name='Example Labs')=>({
  id:ref(n),title:'Engineer',url:'https://example.test/jobs/'+n,employer:{name},locations,
  listing:{state:'listed',first_seen_at:later}
})
const madrid=[10,'ES','Madrid','29',40.4165,-3.70256]
const porto=[20,'PT','Porto','17',41.15,-8.61]
const lisbon=[30,'PT','Lisbon','14',38.725,-9.15]
const old={...job(90,['Madrid, Spain'],'Existing employer'),listing:{state:'listed',first_seen_at:first}}
const multi=job(1,['Madrid, Spain','Porto, Portugal','Lisbon, Portugal'])
const mixed=job(2,['Madrid, Spain','Remote, Portugal'])
const remote=job(3,['Remote, Spain'])
const national=job(4,['France'])
const unknown=job(5)
const cards=[multi,mixed,remote,national,unknown]
const empty={listed:0,withCity:0,withoutCity:0,remote:0,cities:0,countries:0}
const totals={listed:5,withCity:2,withoutCity:3,remote:2,cities:3,countries:2}

function directory(t){
  const dir=mkdtempSync(join(tmpdir(),'added-places-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  return dir
}

function edit(path,sql){
  const db=new DatabaseSync(path)
  try{db.exec(sql)}finally{db.close()}
}

// Use the closed edition reader and the actual projection writer. Only
// the synthetic city assignments stand in for the offline gazetteer.
function closed(t,rows=[],built=first){
  const root=directory(t),hash=sha(JSON.stringify([built,rows])),id=hash.slice(0,24)
  const dir=join(root,id)
  mkdirSync(dir)
  const db=new DatabaseSync(join(dir,'catalog.sqlite'))
  try{
    db.prepare('ATTACH ? AS cities').run(join(dir,'cities.sqlite'))
    db.prepare('ATTACH ? AS brands').run(join(dir,'brands.sqlite'))
    db.exec(`CREATE TABLE metadata(json);
      CREATE TABLE card(title,company,location,url,posted);
      CREATE TABLE facts(geo TEXT,remote INT,day INT,seen INT);
      CREATE VIRTUAL TABLE words USING fts5(title,company,location,tags,content='');
      CREATE TABLE posting(ref BLOB NOT NULL);
      CREATE UNIQUE INDEX by_ref ON posting(ref);
      CREATE TABLE cities.info(built);
      CREATE TABLE cities.places(id INTEGER PRIMARY KEY,country,name,region,lat,lon);
      CREATE TABLE cities.links(card,city,PRIMARY KEY(card,city)) WITHOUT ROWID;
      CREATE INDEX cities.by_city ON links(city,card);
      CREATE TABLE brands.companies(slug);
      BEGIN`)
    const meta={built,seal:hash,total:0,unique:rows.length,boards:0,mapped:0,remote:0,recent:0,dated:0}
    const add=indexCards(db,meta)
    const posting=db.prepare('INSERT INTO posting(rowid,ref) VALUES(?,?)')
    const place=db.prepare('INSERT OR IGNORE INTO cities.places VALUES(?,?,?,?,?,?)')
    const link=db.prepare('INSERT INTO cities.links VALUES(?,?)')
    for(const [card,points=[]] of rows){
      const row=add(card)
      posting.run(row,Buffer.from(card.id.slice(3),'hex'))
      for(const point of points){
        place.run(...point)
        link.run(row,point[0])
      }
    }
    db.prepare('INSERT INTO metadata VALUES(?)').run(JSON.stringify(meta))
    db.prepare('INSERT INTO cities.info VALUES(?)').run(built)
    db.exec('COMMIT')
  }finally{db.close()}
  const files={}
  for(const name of ['catalog','cities','brands'])files[name]={bytes:statSync(join(dir,name+'.sqlite')).size}
  writeFileSync(join(dir,'slugs.json'),'[]')
  writeFileSync(join(dir,'manifest.json'),JSON.stringify({
    schema:1,id,built,hash,listed:rows.length,files,slugs:sha('[]')
  }))
  return edition(id,root+'/')
}

test('a complete rebuild resolves only the new references, regardless of row order or prior centres',t=>{
  const primary=closed(t,[[old,[[...madrid.slice(0,4),41,-4]]]])
  const edition=closed(t,[[remote],[unknown],[old,[madrid]],[mixed,[madrid]],[national],
    [multi,[porto,lisbon,madrid]]],later)
  const original=structuredClone(cards)
  assert.deepEqual(checkAddedPlaces({primary,edition,cards}),totals)
  assert.deepEqual(checkAddedPlaces({primary,edition,cards:[]}),empty)
  assert.deepEqual(checkAddedPlaces({primary,edition,cards:[mixed]}),
    {listed:1,withCity:1,withoutCity:0,remote:1,cities:1,countries:1})
  assert.deepEqual(cards,original)
})

async function joined(t){
  const primary=closed(t,[[old,[madrid]]])
  const reading={url:'https://example.test/board',key:'example',profile:{name:'Example Labs'},cards}
  const part=await makeSnapshot({root:directory(t),base:primary,reading,geocode:async rows=>{
    assert.deepEqual(rows.map(([id,,geo])=>[id,geo]),[[2,'ES PT'],[3,'ES'],[4,''],[5,'FR'],[6,'']])
    return [[2,...madrid],[2,...porto],[2,...lisbon],[3,...madrid]]
  }})
  return {primary,edition:joinEdition(primary,part),cards:cards.toReversed()}
}

test('a real supplement uses its own indexes and the original city for a shared centre',async t=>{
  const options=await joined(t)
  assert.equal(options.edition.catalog,options.primary.catalog)
  assert.deepEqual(checkAddedPlaces(options),totals)
  edit(options.edition.supplement.cities,'UPDATE places SET lat=lat+1 WHERE id=10')
  assert.throws(()=>checkAddedPlaces(options))
})

test('a shared build date cannot substitute the original city file for the supplement',async t=>{
  const {primary,edition,cards}=await joined(t)
  const part=edition.supplement
  assert.equal(primary.built,part.built)
  const crossed=joinEdition(primary,{...part,cities:primary.cities})
  assert.throws(()=>checkAddedPlaces({primary,edition:crossed,cards}),/geographic edition/)
  assert.deepEqual(checkAddedPlaces({primary,edition,cards}),totals)
})

test('a cumulative supplement checks only the requested batch, even across versions',async t=>{
  const {primary,edition:previous}=await joined(t)
  const added=job(7,['Lisbon, Portugal'],'Second employer')
  const reading={url:'https://example.test/second',key:'second',profile:added.employer,cards:[added]}
  const part=await makeSnapshot({root:directory(t),base:previous,reading,
    geocode:async rows=>[[rows[0][0],...lisbon]]})
  const edition=joinEdition(primary,part)
  assert.throws(()=>checkAddedPlaces({primary,edition:previous,cards:[added]}),/Missing/)
  assert.deepEqual(checkAddedPlaces({primary,edition,cards:[added]}),
    {listed:1,withCity:1,withoutCity:0,remote:0,cities:1,countries:1})
  assert.deepEqual(checkAddedPlaces({primary,edition,cards:[...cards,added]}),
    {...totals,listed:6,withCity:3})
  assert.deepEqual(checkAddedPlaces({primary,edition:previous,cards}),totals)
})

test('workplace remote, remote eligibility, and a country without a city remain independent',t=>{
  const primary=closed(t)
  const home={...job(6),workplace:'remote'}
  const local={...job(7,['Madrid']),countries:['ES'],workplace:'remote'}
  const edition=closed(t,[[local,[madrid]],[home],[national],[unknown]],later)
  assert.deepEqual(checkAddedPlaces({primary,edition,cards:[national,unknown,home,local]}),
    {listed:4,withCity:1,withoutCity:3,remote:2,cities:1,countries:1})
  const wrong=closed(t,[[mixed,[porto]],[remote,[madrid]]],later)
  for(const card of [mixed,remote])
    assert.throws(()=>checkAddedPlaces({primary,edition:wrong,cards:[card]}),/workplace/)
})

test('missing, old, ambiguous or orphaned references cannot be counted as additions',t=>{
  const primary=closed(t,[[old]])
  const edition=closed(t,[[mixed,[madrid]],[old],[remote]],later)
  const check=(...cards)=>checkAddedPlaces({primary,edition,cards})
  assert.throws(()=>check(mixed,unknown),/Missing/)
  assert.throws(()=>check(mixed,old),/already present/)
  edit(edition.catalog,`DROP INDEX by_ref;
    CREATE INDEX by_ref ON posting(ref);
    INSERT INTO posting SELECT ref FROM posting WHERE rowid=1;
    DELETE FROM card WHERE rowid=3`)
  assert.throws(()=>check(mixed),/ambiguous/)
  assert.throws(()=>check(remote),/projection/)
})

test('the card and search geography must match the canonical listing even with no city links',t=>{
  const primary=closed(t)
  const edition=closed(t,[[mixed]],later)
  const check=patch=>checkAddedPlaces({primary,edition,cards:[{...mixed,...patch}]})
  assert.deepEqual(check({}),{...empty,listed:1,withoutCity:1,remote:1})
  for(const patch of [{locations:mixed.locations.toReversed()},{countries:['PT']},
    {url:'https://example.test/other'},{title:'Other'},{employer:{name:'Different'}},{posted_on:'2026-03-08'}])
    assert.throws(()=>check(patch),/projection/)
  for(const sql of ["UPDATE facts SET geo='ES PT'","UPDATE facts SET geo='ES',remote=0",
    'UPDATE facts SET remote=2','DELETE FROM facts']){
    edit(edition.catalog,sql)
    assert.throws(()=>check({}),/projection/)
  }
})

test('every workplace needs a distinct positive key, a real place and a valid centre',t=>{
  const primary=closed(t)
  const check=points=>checkAddedPlaces({primary,edition:closed(t,[[multi,points]],later),cards:[multi]})
  const point=changes=>Object.assign([...madrid],changes)
  assert.deepEqual(check([point({4:-90,5:180}),[...porto.slice(0,4),90,-180]]),
    {listed:1,withCity:1,withoutCity:0,remote:0,cities:2,countries:2})
  for(const changes of [{0:0},{0:-1},{1:'es'},{1:'FR'},{2:'   '},{3:null},{4:null},
    {4:90.01},{4:-90.01},{5:-180.01},{5:180.01},{5:Infinity},{5:'-3'}])
    assert.throws(()=>check([porto,point(changes)]),/workplace/)
  const edition=closed(t,[[multi,[madrid,porto]]],later)
  const run=()=>checkAddedPlaces({primary,edition,cards:[multi]})
  edit(edition.cities,`ALTER TABLE links RENAME TO originals;
    CREATE TABLE links AS SELECT * FROM originals;
    CREATE INDEX by_card ON links(card);
    INSERT INTO links VALUES(1,10)`)
  assert.throws(run,/workplace/)
  edit(edition.cities,'DELETE FROM links WHERE rowid=3; DELETE FROM places WHERE id=20')
  assert.throws(run,/workplace/)
})

test('rejects stale stamps, a loose supplement and an inconsistent joined edition',async t=>{
  const options=await joined(t),{primary,edition}=options
  const other=closed(t,[[multi,[madrid]]],later)
  for(const patch of [
    {primary:other},{primary:edition},{edition:edition.supplement},
    {edition:{...edition,version:'other'}},{edition:{...edition,primary:other}},
    {edition:{...other,cities:primary.cities}},{edition:{...other,built:first}},
    {edition:{...other,manifest:{...other.manifest,hash:'invalid'}}}
  ])assert.throws(()=>checkAddedPlaces({...options,cards:[multi],...patch}))
  edit(other.cities,"UPDATE info SET built='2026-03-01T10:00:00Z'")
  assert.throws(()=>checkAddedPlaces({primary,edition:other,cards:[multi]}),/geographic edition/)
  const part=edition.supplement
  // The added row cannot alias an earlier posting in the global search index.
  edit(part.catalog,`UPDATE posting SET rowid=1 WHERE rowid=2;
    UPDATE card SET rowid=1 WHERE rowid=2;
    UPDATE facts SET rowid=1 WHERE rowid=2`)
  assert.throws(()=>checkAddedPlaces(options),/ambiguous/)
})

test('invalid input and unreadable files never leak a reference, path or SQLite diagnostic',t=>{
  const primary=closed(t),edition=closed(t,[[mixed,[madrid]]],later)
  const missing=join(directory(t),'private-marker.sqlite')
  function safe(options,pattern){
    assert.throws(()=>checkAddedPlaces(options),error=>{
      assert.match(error.message,pattern)
      assert.equal(error.stack,String(error))
      assert.equal(error.cause,undefined)
      assert.doesNotMatch(error.stack,/private-marker|jc_|example\.test|sqlite|\/|\\/i)
      return true
    })
  }
  for(const cards of [null,{},Array(1),[null],[mixed,mixed],[{...mixed,id:'private-marker'}],
    [{...mixed,id:ref(12).toUpperCase()}],[{...mixed,id:ref(1)+'0'}],[{...mixed,listing:{state:'removed'}}],
    [{...mixed,locations:Array(1)}],[{...mixed,locations:'private-marker'}],[{...mixed,countries:['XX']}]])
    safe({primary,edition:{catalog:missing},cards},/listed|reference/)
  for(const patch of [{catalog:missing},{cities:missing}])
    safe({primary,edition:{...edition,...patch},cards:[mixed]},/verify/)
  assert.equal(existsSync(missing),false)
  edit(edition.catalog,"UPDATE metadata SET json='private-marker'")
  safe({primary,edition,cards:[mixed]},/verify/)
})

test('a missing index or a text reference key fails before any batch lookup',t=>{
  for(const [owner,file,sql] of [
    ['primary','catalog','DROP INDEX by_ref'],
    ['edition','catalog','DROP INDEX by_ref; CREATE INDEX by_hex ON posting(hex(ref))'],
    ['primary','catalog','DROP TABLE posting; CREATE TABLE posting(ref TEXT UNIQUE)'],
    ['edition','cities','DROP TABLE links; CREATE TABLE links(card,city); CREATE INDEX by_city ON links(city,card)'],
    // With statistics SQLite can report SEARCH while probing every
    // distinct city for each card through the reverse index.
    ['edition','cities',`DROP TABLE links; CREATE TABLE links(card,city);
      CREATE INDEX by_city ON links(city,card);
      WITH RECURSIVE seq(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM seq WHERE i<8192)
        INSERT INTO links SELECT i,i%25 FROM seq;
      ANALYZE links`],
    ['edition','cities','DROP TABLE places; CREATE TABLE places(id,country,name,region,lat,lon)']
  ]){
    const options={primary:closed(t),edition:closed(t,[[mixed,[madrid]]],later),cards:[unknown]}
    edit(options[owner][file],sql)
    assert.throws(()=>checkAddedPlaces(options),/unindexed/)
  }
})

test('production statements use indexed seeks on hits and misses and close both read snapshots',t=>{
  const primary=closed(t),edition=closed(t,[[mixed,[madrid]],[remote]],later)
  // Populate unrelated rows in bulk. A candidate may have an untyped
  // links.card column while the supplement declares INTEGER.
  const series='WITH RECURSIVE seq(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM seq WHERE i<8192) '
  for(const layer of [primary,edition]){
    const offset=layer.manifest.listed
    edit(layer.catalog,series+`INSERT INTO posting(rowid,ref)
      SELECT i+${offset},unhex(printf('%024x',i+1000)) FROM seq;
      INSERT INTO card(rowid,title,company,location,url)
        SELECT rowid,'Engineer','Example Labs','Madrid, Spain','https://example.test/jobs/'||(rowid+1000-${offset})
        FROM posting WHERE rowid>${offset};
      INSERT INTO facts(rowid,geo,remote) SELECT rowid,'ES',0 FROM posting WHERE rowid>${offset};
      UPDATE metadata SET json=json_set(json,'$.total',${8192+offset})`)
    edit(layer.cities,series+`INSERT INTO places SELECT i+1000,'ES','Town','29',40,-3 FROM seq;
      INSERT INTO links SELECT id-1000+${offset},id FROM places WHERE id>1000`)
    layer.manifest.listed+=8192
  }
  const {prepare,close}=DatabaseSync.prototype,statements=new Map(),stats=[]
  t.mock.method(DatabaseSync.prototype,'prepare',function(sql){
    const stmt=prepare.call(this,sql)
    if(/^\s*SELECT\b/i.test(sql)){
      if(!statements.has(this))statements.set(this,[])
      statements.get(this).push(stmt)
    }
    return stmt
  })
  t.mock.method(DatabaseSync.prototype,'close',function(){
    try{
      assert.equal(this.isTransaction,true)
      assert.equal(prepare.call(this,'PRAGMA query_only').get().query_only,1)
      for(const stmt of statements.get(this))
        stats.push({sql:stmt.sourceSQL,steps:stmt.stat('fullscanStep'),runs:stmt.stat('run')})
    }finally{close.call(this)}
  })
  const check=(...cards)=>checkAddedPlaces({primary,edition,cards})
  assert.deepEqual(check(mixed,remote),{listed:2,withCity:1,withoutCity:1,remote:2,cities:1,countries:1})
  assert.throws(()=>check(unknown),/Missing/)
  assert.throws(()=>check(job(9192,['Madrid, Spain'])),/already present/)
  assert.equal(statements.size,6)
  for(const db of statements.keys())assert.equal(db.isOpen,false)
  assert.ok(stats.every(row=>row.steps===0))
  const runs=table=>stats.filter(row=>row.sql.includes(table)).reduce((n,row)=>n+row.runs,0)
  assert.equal(runs('main.posting'),7)
  assert.equal(runs('cities.links'),2)
})

test('the offline API returns only counters with no write or network permission',async t=>{
  const options=await joined(t)
  const files=[options.primary,options.edition.supplement].flatMap(layer=>[layer.catalog,layer.cities])
  const bytes=()=>files.map(file=>readFileSync(file))
  const before=bytes(),module=new URL('../intake/check-added-places.mjs',import.meta.url)
  const output=execFileSync(process.execPath,['--permission','--allow-fs-read=*','--input-type=module','-e',`
    import {readFileSync} from 'node:fs'
    import {checkAddedPlaces} from ${JSON.stringify(module.href)}
    console.log(JSON.stringify(checkAddedPlaces(JSON.parse(readFileSync(0)))))
  `],{env:{},input:JSON.stringify(options),encoding:'utf8'})
  assert.deepEqual(JSON.parse(output),totals)
  assert.deepEqual(bytes(),before)
})
