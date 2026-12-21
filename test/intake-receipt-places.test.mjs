import {test} from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {execFileSync} from 'node:child_process'
import {existsSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {indexCards} from '../catalog-rows.mjs'
import {joinEdition} from '../map-edition.mjs'
import {makeSnapshot} from '../intake/snapshot.mjs'
import {compareReceiptPlaces} from '../intake/receipt-places.mjs'

const ref=n=>'jc_'+n.toString(16).padStart(24,'0')
const binary=n=>Buffer.from(ref(n).slice(3),'hex')
const built='2026-03-01T10:00:00Z',later='2026-04-01T10:00:00Z'
const town=(id,name='Town '+id)=>[id,'ES',name,'01',40+id/100,-3]
const a=town(1),b=town(2),c=[3,'PT','Town 3','02',39,-8],d=town(4)
const card=(n,locations=[])=>({id:ref(n),title:'Engineer',employer:{name:'Example Labs'},
  url:'https://example.test/jobs/'+n,locations,listing:{state:'listed',first_seen_at:built}})
const empty={same:0,unmapped:0,changed:0,missing:0,ambiguous:0,blockers:[],recommendations:[]}
const issue=(index,reason)=>({index,reason})
const compare=(before,after,...ids)=>compareReceiptPlaces({before,after,refs:ids.map(ref)})

function directory(t){
  const dir=mkdtempSync(join(tmpdir(),'receipt-places-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  return dir
}

function edit(file,sql){
  const db=new DatabaseSync(file)
  try{db.exec(sql)}finally{db.close()}
}

// Each edition has its own posting row numbers. Only the binary reference
// is shared with the other edition. No road or geocoder files are installed.
function closed(t,rows=[],date=built){
  const dir=directory(t),key=date===built?'a':'b'
  const manifest={id:key.repeat(24),built:date,hash:key.repeat(64),listed:rows.length}
  const layer={id:manifest.id,manifest,built:date,catalog:join(dir,'catalog.sqlite'),cities:join(dir,'cities.sqlite'),
    brands:join(dir,'brands.sqlite'),slugs:join(dir,'slugs.json')}
  const db=new DatabaseSync(layer.catalog)
  try{
    db.prepare('ATTACH ? AS cities').run(layer.cities)
    db.prepare('ATTACH ? AS brands').run(layer.brands)
    db.exec(`CREATE TABLE metadata(json);
      CREATE TABLE card(title,company,location,url,posted);
      CREATE TABLE facts(geo,remote,day,seen);
      CREATE VIRTUAL TABLE words USING fts5(title,company,location,tags,content='');
      CREATE TABLE posting(ref BLOB NOT NULL);
      CREATE UNIQUE INDEX by_ref ON posting(ref);
      CREATE TABLE cities.info(built);
      CREATE TABLE cities.places(id INTEGER PRIMARY KEY,country,name,region,lat,lon);
      CREATE TABLE cities.links(card INTEGER,city INTEGER,PRIMARY KEY(card,city)) WITHOUT ROWID;
      CREATE INDEX cities.by_city ON links(city,card);
      CREATE TABLE brands.companies(slug)`)
    const meta={built:date,seal:manifest.hash,total:0,unique:rows.length,boards:0,mapped:0,remote:0,dated:0,recent:0}
    const add=indexCards(db,meta)
    const put=db.prepare('INSERT INTO posting(rowid,ref) VALUES(?,?)')
    const place=db.prepare('INSERT OR IGNORE INTO cities.places VALUES(?,?,?,?,?,?)')
    const link=db.prepare('INSERT INTO cities.links VALUES(?,?)')
    for(const [id,points,posting=card(id)] of rows){
      const row=add(posting)
      put.run(row,binary(id))
      for(const point of points){
        place.run(...point)
        link.run(row,point[0])
      }
    }
    db.prepare('INSERT INTO metadata VALUES(?)').run(JSON.stringify(meta))
    db.prepare('INSERT INTO cities.info VALUES(?)').run(date)
  }finally{db.close()}
  writeFileSync(layer.slugs,'[]')
  return layer
}

test('real supplement to closed base preserves multiple workplaces, a remote job and a renamed city',async t=>{
  const base=closed(t,[[91,[],{...card(91),employer:{name:'Existing employer'}}]])
  const cards=[card(1,['Town 1, Spain','Town 2, Spain','Town 3, Portugal']),
    card(2,['Remote, Spain']),card(3,['Town 4, Spain'])]
  const reading={url:'https://example.test/board',key:'example',profile:{name:'Example Labs'},cards}
  const before=await makeSnapshot({root:directory(t),base,reading,geocode:async rows=>{
    assert.deepEqual(rows.map(([row,,geo])=>[row,geo]),[[2,'ES PT'],[3,''],[4,'ES']])
    return [[2,...a],[2,...b],[2,...c],[4,...d]]
  }})
  const after=closed(t,[[2,[],cards[1]],[3,[town(4,'New label')],{...cards[2],title:'New role'}],
    [1,[c,b,a],{...cards[0],locations:cards[0].locations.toReversed()}]],later)
  const refs=[ref(3),ref(1),ref(2)],original=refs.slice()
  const expected={...empty,same:2,unmapped:1,recommendations:[issue(0,'renamed-city')]}
  for(const previous of [before,joinEdition(base,before)]){
    assert.deepEqual(compareReceiptPlaces({before:previous,after,refs}),expected)
  }
  assert.deepEqual(refs,original)
  assert.deepEqual(compare(before,before,1,2,3),{...empty,same:2,unmapped:1})
  assert.deepEqual(compare({catalog:before.catalog},{catalog:after.catalog},2),{...empty,unmapped:1})
})

test('equal totals and equal names cannot hide swapped cities, losses or a new mapping',t=>{
  const other=town(5,a[2])
  const before=closed(t,[[1,[a,b,c]],[2,[a]],[3,[]],[4,[b]],[5,[a]],[6,[other]]])
  const after=closed(t,[[1,[a,b]],[2,[]],[3,[c]],[4,[b,c]],[5,[other]],[6,[a]]],later)
  assert.deepEqual(compare(before,after,1,2,3,4,5,6),{...empty,changed:6,
    blockers:[issue(0,'lost-city'),issue(1,'lost-all'),issue(4,'lost-city'),issue(5,'lost-city')],
    recommendations:[issue(2,'newly-mapped'),issue(3,'added-city'),issue(4,'added-city'),issue(5,'added-city')]})
})

test('a moved centre is advisory and a different country loses the original workplace',t=>{
  const before=closed(t,[[1,[a,b]],[2,[c]]])
  const after=closed(t,[[2,[[3,'ES',...c.slice(2)]]],[1,[[...a.slice(0,5),0],[...b.slice(0,4),40,-3]]]],later)
  assert.deepEqual(compare(before,after,1,2),{...empty,changed:2,blockers:[issue(1,'lost-city')],
    recommendations:[issue(0,'moved-centre'),issue(1,'added-city')]})
})

test('absence on either side differs from two empty location sets and a duplicate posting',t=>{
  const before=closed(t,[[1,[]],[2,[a]],[4,[c]]])
  const after=closed(t,[[1,[]],[3,[b]],[4,[c]]],later)
  edit(after.catalog,`DROP INDEX by_ref; CREATE INDEX by_ref ON posting(ref);
    INSERT INTO posting(rowid,ref) SELECT 9000001,ref FROM posting WHERE rowid=3;
    INSERT INTO card(rowid,title) VALUES(9000001,'Other')`)
  assert.deepEqual(compare(before,after,1,2,3,4,5),{...empty,unmapped:1,missing:3,ambiguous:1,
    blockers:[issue(1,'missing-after'),issue(2,'missing-before'),issue(3,'ambiguous-after'),
      issue(4,'missing-before'),issue(4,'missing-after')]})
  assert.deepEqual(compare(after,before,4),{...empty,ambiguous:1,blockers:[issue(0,'ambiguous-before')]})
  const missing=closed(t)
  assert.deepEqual(compare(missing,after,4),{...empty,ambiguous:1,
    blockers:[issue(0,'missing-before'),issue(0,'ambiguous-after')]})
})

test('a joined edition cannot credit a reference to the wrong owner or silently pick one owner',t=>{
  const primary=closed(t,[[1,[a]],[2,[b]]]),supplement=closed(t,[[2,[b]],[3,[c]]])
  const joined={...primary,primary,supplement}
  assert.deepEqual(compare(joined,joined,1,2,3),{...empty,missing:2,ambiguous:1,
    blockers:[issue(0,'missing-before'),issue(1,'ambiguous-before'),issue(1,'ambiguous-after'),
      issue(2,'missing-after')]})
})

test('dangling links, duplicate links, orphan postings and invalid centres never count as a remote job',t=>{
  const rows=[[1,[a,b]],[2,[c]],[3,[]],[4,[d]],[5,[]]]
  const before=closed(t,rows),after=closed(t,rows,later)
  edit(after.catalog,'DELETE FROM card WHERE rowid=3')
  edit(after.cities,`DELETE FROM places WHERE id=2;
    ALTER TABLE links RENAME TO original;
    CREATE TABLE links AS SELECT * FROM original;
    CREATE INDEX by_card ON links(card);
    INSERT INTO links VALUES(2,3);
    UPDATE places SET lat=NULL WHERE id=4`)
  assert.deepEqual(compare(before,after,1,2,3,4,5),{...empty,ambiguous:4,unmapped:1,
    blockers:[0,1,2,3].map(i=>issue(i,'ambiguous-after'))})
})

test('rejects invalid and duplicate input before touching the files and never discloses a path or reference',t=>{
  const before=closed(t,[[1,[a]]]),after=closed(t,[[1,[a]]],later)
  const bad=join(directory(t),'private-marker.sqlite')
  const safe=(run,pattern)=>assert.throws(run,error=>{
    assert.match(error.message,pattern)
    assert.equal(error.stack,String(error))
    assert.equal(error.cause,undefined)
    assert.doesNotMatch(error.stack,/private-marker|jc_|sqlite|\/|\\/)
    return true
  })
  for(const refs of [null,ref(1),[null],Array(1),[ref(1),ref(1)],[ref(10).toUpperCase()],
    [ref(10).replace('a','A')],[ref(1)+'0'],[ref(1).slice(1)],[ref(1)+'\n'],['private-marker']])
    safe(()=>compareReceiptPlaces({before,after:{catalog:bad},refs}),/Invalid or repeated/)
  for(const layer of [{catalog:bad},{...after,cities:bad},{...after,cities:before.cities},
    {...after,built},{...after,manifest:{...after.manifest,hash:'private-marker'}}])
    safe(()=>compare(before,layer,1),/receipt/)
  assert.equal(existsSync(bad),false)
  assert.deepEqual(compare(before,after),empty)
  writeFileSync(bad,'private-marker')
  safe(()=>compare(before,{catalog:bad},1),/receipt/)
})

test('catalog-only paths use the adjacent city file and cannot bypass conflicting or partial stamps',t=>{
  const {catalog,cities}=closed(t,[[7,[a]]]),after=closed(t,[[7,[a]]],later)
  const before={catalog}
  assert.throws(()=>compare({...before,cities:after.cities},after,7),/Mismatched receipt edition/)
  edit(catalog,'DROP TABLE metadata')
  assert.throws(()=>compare(before,after,7),/Unable to verify/)
  edit(cities,'DROP TABLE info')
  assert.deepEqual(compare(before,after,7),{...empty,same:1})
  assert.throws(()=>compare({...before,built},after,7),/Unable to verify/)
})

test('only indexed binary references and indexed card-to-city lookups are allowed, even on a miss',t=>{
  const before=closed(t,[[1,[a]]])
  for(const [file,sql] of [
    ['catalog','DROP INDEX by_ref; CREATE INDEX by_text ON posting(hex(ref))'],
    ['catalog','DROP TABLE posting; CREATE TABLE posting(ref TEXT UNIQUE)'],
    ['cities','DROP TABLE links; CREATE TABLE links(card,city); CREATE INDEX by_city ON links(city,card)'],
    ['cities','DROP TABLE places; CREATE TABLE places(id,country,name,region,lat,lon)']
  ]){
    const after=closed(t,[[1,[a]]],later)
    edit(after[file],sql)
    assert.throws(()=>compare(before,after,42),/Incompatible or unindexed/)
  }
})

test('indexed lookups take no sequential steps on hits or misses with or without integer affinity',t=>{
  const before=closed(t),after=closed(t,[],later)
  // An untyped card key has a different SQLite affinity than rowid. Even
  // with an index, a direct join can scan every link for each posting.
  edit(after.cities,'DROP TABLE links; CREATE TABLE links(card,city); CREATE INDEX by_card ON links(card)')
  const series='WITH RECURSIVE seq(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM seq WHERE i<8192) '
  for(const layer of [before,after]){
    edit(layer.catalog,series+`INSERT INTO posting(rowid,ref) SELECT i,unhex(printf('%024x',i)) FROM seq;
      INSERT INTO card(rowid,title) SELECT rowid,'Engineer' FROM posting`)
    edit(layer.cities,series+`INSERT INTO places SELECT i,'ES','Town','01',40,-3 FROM seq;
      INSERT INTO links SELECT id,id FROM places`)
  }
  const {prepare,close}=DatabaseSync.prototype,statements=new Map(),stats=[]
  t.mock.method(DatabaseSync.prototype,'prepare',function(sql){
    const stmt=prepare.call(this,sql)
    if(/^SELECT /i.test(sql)){
      if(!statements.has(this))statements.set(this,[])
      statements.get(this).push(stmt)
    }
    return stmt
  })
  t.mock.method(DatabaseSync.prototype,'close',function(){
    try{
      assert.equal(this.isTransaction,true)
      assert.equal(prepare.call(this,'PRAGMA query_only').get().query_only,1)
      for(const stmt of statements.get(this)){
        stats.push({sql:stmt.sourceSQL,runs:stmt.stat('run'),steps:stmt.stat('fullscanStep')})
      }
    }finally{close.call(this)}
  })
  assert.deepEqual(compare(before,after,8192,9000,7000),{...empty,same:2,missing:1,
    blockers:[issue(1,'missing-before'),issue(1,'missing-after')]})
  assert.equal(statements.size,2)
  for(const db of statements.keys())assert.equal(db.isOpen,false)
  assert.ok(stats.every(row=>row.steps===0))
  assert.deepEqual(stats.filter(row=>row.sql.includes('main.posting')).map(row=>row.runs),[3,3])
  assert.deepEqual(stats.filter(row=>row.sql.includes('cities.links')).map(row=>row.runs),[2,2])
})

test('Studio can run the exact API offline with no write permission or reporting of private values',t=>{
  const before=closed(t,[[7,[town(1,'Private marker')]]]),after=closed(t,[[7,[a]]],later)
  const files=[before.catalog,before.cities,after.catalog,after.cities]
  const snapshot=()=>files.map(file=>readFileSync(file))
  const saved=snapshot(),module=new URL('../intake/receipt-places.mjs',import.meta.url)
  const output=execFileSync(process.execPath,['--permission','--allow-fs-read=*','--input-type=module','-e',`
    import {readFileSync} from 'node:fs'
    import {compareReceiptPlaces} from ${JSON.stringify(module.href)}
    console.log(JSON.stringify(compareReceiptPlaces(JSON.parse(readFileSync(0)))))
  `],{input:JSON.stringify({before,after,refs:[ref(7)]}),encoding:'utf8',env:{}})
  assert.deepEqual(JSON.parse(output),{...empty,same:1,recommendations:[issue(0,'renamed-city')]})
  assert.deepEqual(snapshot(),saved)
})
