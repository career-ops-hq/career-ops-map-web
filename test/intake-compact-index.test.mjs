import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {DatabaseSync} from 'node:sqlite'
import {matching} from '../filters.mjs'
import {indexCommunity} from '../intake/compact-index.mjs'

const hash=s=>createHash('sha256').update(s).digest('hex')
const body='UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA'
const logo='/map-assets/'+hash(Buffer.from(body,'base64')).slice(0,24)+'-initials.webp'
const name='Ámbar Labs'
const numbers=[9007199254740992n,9007199254740993n,31n,9223372036854775807n]

function group(region,keys){
  const key=hash('https://'+region+'.example.invalid/jobs'),id=key.slice(0,20)
  const brand={accent:'#123456',inset:false}
  const profile={id,name,slug:'ambar-labs-'+id.slice(0,8),brandKey:'board:'+key,
    card:{org:id,community:true,brand,logo},fields:{logo,colors:[],...brand,bio:''},assets:[{path:logo,body}]}
  const postings=keys.map(n=>({id:'jc_'+n.toString(16).padStart(24,'0'),title:'Engineer '+n,
    url:'https://jobs.example.invalid/role/'+n+'?lang=es&team=a%2Bb#apply'}))
  return {profile,postings}
}

function big(db,sql){
  const stmt=db.prepare(sql)
  stmt.setReadBigInts(true)
  return stmt
}

// Equal names, board labels and counts cannot disambiguate these regional
// tenants. Interleave their rowids independently of input and reference order.
function fixture(t,setup=()=>{},location=':memory:'){
  const brands=new DatabaseSync(location),catalog=new DatabaseSync(':memory:')
  t.after(()=>{catalog.close();brands.close()})
  const groups=[group('west',[0,2]),group('east',[1,3])]
  catalog.exec(`CREATE TABLE posting(ref BLOB NOT NULL);
    CREATE UNIQUE INDEX by_ref ON posting(ref);
    CREATE TABLE card(title,company,location,url,posted);
    CREATE INDEX by_url ON card(url)`)
  brands.exec(`CREATE TABLE logos(card INTEGER PRIMARY KEY,domain TEXT,board TEXT,label TEXT,identity TEXT);
    CREATE INDEX by_identity ON logos(identity) WHERE identity IS NOT NULL;
    CREATE TABLE companies(id TEXT PRIMARY KEY,slug TEXT UNIQUE,record TEXT);
    INSERT INTO companies VALUES('control','reviewed','{"domain":"reviewed.invalid","oldSlugs":["former"]}');
    INSERT INTO logos VALUES(7,'reviewed.invalid','ats:owner','Reviewed','control');
    INSERT INTO logos VALUES(8,'other.invalid','ats:shared','Ámbar Labs',NULL)`)
  const ref=big(catalog,'INSERT INTO posting(rowid,ref) VALUES(?,?)')
  const card=big(catalog,'INSERT INTO card(rowid,title,company,url) VALUES(?,?,?,?)')
  const mark=big(brands,'INSERT INTO logos VALUES(?,?,?,?,NULL)')
  for(const {postings} of groups)for(const p of postings){
    const row=numbers[Number.parseInt(p.id.slice(3),16)]
    ref.run(row,Buffer.from(p.id.slice(3),'hex'))
    card.run(row,p.title,name,p.url)
    mark.run(row,'unverified.invalid','ats:shared',name)
  }
  setup(brands,catalog,groups)
  catalog.exec('PRAGMA query_only=ON')
  return {brands,catalog,groups}
}

function state(brands){
  return {
    companies:brands.prepare('SELECT * FROM companies ORDER BY id').all(),
    logos:big(brands,'SELECT * FROM logos ORDER BY card').all(),
    schema:brands.prepare('SELECT name,sql FROM sqlite_schema ORDER BY name').all()
  }
}

function rejects({brands,catalog,groups},error){
  const initial=state(brands),outer=brands.isTransaction
  assert.throws(()=>indexCommunity(brands,catalog,groups),error)
  assert.deepEqual(state(brands),initial)
  assert.equal(brands.isTransaction,outer)
  assert.equal(catalog.isTransaction,false)
}

test('only binary references assign two homonymous portals, even after reordering',t=>{
  for(const reverse of [false,true]){
    const {brands,catalog,groups}=fixture(t)
    if(reverse){
      groups.reverse()
      for(const group of groups)group.postings.reverse()
    }
    const before=state(brands),input=structuredClone(groups)
    assert.deepEqual(indexCommunity(brands,catalog,groups),{companies:2,postings:4})
    assert.deepEqual(groups,input)
    assert.equal(brands.isTransaction,false)
    assert.equal(catalog.isTransaction,false)
    const profiles=brands.prepare('SELECT * FROM community ORDER BY id').all()
    assert.equal(profiles.length,2)
    for(const {profile,postings} of groups){
      const {id,slug,brandKey}=profile
      assert.deepEqual({...profiles.find(p=>p.id===id)},{id,slug,record:JSON.stringify(profile)})
      for(const posting of postings){
        const row=numbers[Number.parseInt(posting.id.slice(3),16)]
        const expected=before.logos.find(b=>b.card===row)
        expected.domain=brandKey
        expected.identity=id
      }
    }
    const after=state(brands)
    assert.deepEqual(after.logos,before.logos)
    assert.deepEqual(after.companies,before.companies)
    rejects({brands,catalog,groups},/already exists/)
    assert.deepEqual(brands.prepare('SELECT * FROM community ORDER BY id').all(),profiles)
  }
})

test('one indexed posting survives ANALYZE and both transactions stay with the caller',t=>{
  const {brands,catalog,groups}=fixture(t,(db,source,groups)=>{
    groups.length=1
    groups[0].postings.shift()
    db.exec('DELETE FROM logos WHERE card>31')
    source.exec('DELETE FROM posting WHERE rowid<>31; DELETE FROM card WHERE rowid<>31; ANALYZE')
  })
  const before=state(brands)
  catalog.exec('BEGIN')
  brands.exec('BEGIN')
  assert.deepEqual(indexCommunity(brands,catalog,groups),{companies:1,postings:1})
  assert.equal(brands.prepare('SELECT identity FROM logos WHERE card=31').get().identity,groups[0].profile.id)
  assert.equal(brands.isTransaction,true)
  assert.equal(catalog.isTransaction,true)
  brands.exec('ROLLBACK')
  catalog.exec('ROLLBACK')
  assert.deepEqual(state(brands),before)
})

test('the ordinary org filter reads the committed portal IDs from the separate brand index',t=>{
  const uri='file:compact-index-test?mode=memory&cache=shared'
  const {brands,catalog,groups}=fixture(t,undefined,uri)
  assert.equal(brands.prepare('PRAGMA database_list').get().file,'')
  indexCommunity(brands,catalog,groups)
  big(catalog,'ATTACH ? AS brands').run(uri)
  for(const {profile,postings} of groups){
    const {sql,args}=matching('@'+profile.id)
    const results=catalog.prepare(`SELECT p.ref FROM main.posting p
      JOIN (${sql}) hit ON hit.card=p.rowid ORDER BY p.ref`).all(...args)
    assert.deepEqual(results.map(r=>'jc_'+Buffer.from(r.ref).toString('hex')),postings.map(p=>p.id))
  }
  // The original catalog check only knows about reviewed employers.
  const owners=`SELECT count(*) n FROM brands.logos b LEFT JOIN brands.companies c ON c.id=b.identity
    WHERE b.identity IS NOT NULL AND c.id IS NULL`
  assert.equal(catalog.prepare(owners).get().n,4)
  assert.equal(catalog.prepare(owners+' AND NOT EXISTS (SELECT 1 FROM brands.community m WHERE m.id=b.identity)').get().n,0)
})

test('permuting references with equal totals or changing one exact field rejects the batch',t=>{
  for(const mutate of [
    (a,b)=>{[a.id,b.id]=[b.id,a.id]},
    (a,b)=>{[a.url,b.url]=[b.url,a.url]},
    (a,b)=>{b.id=a.id},
    (a,b)=>{b.id='jc_'+'f'.repeat(24)},
    (a,b)=>{b.id+='zz'},
    (a,b)=>{b.title=b.title.toLowerCase()},
    (a,b)=>{b.url=b.url.split('#')[0]}
  ]){
    const f=fixture(t)
    mutate(f.groups[0].postings[0],f.groups[1].postings[1])
    rejects(f,/posting/i)
  }
})

test('missing, ambiguous and mismatched catalog or logo rows fail closed',t=>{
  const end=numbers.at(-1)
  for(const sql of [
    'DELETE FROM card WHERE rowid='+end,
    'DELETE FROM posting WHERE rowid='+end,
    "UPDATE card SET company='Other' WHERE rowid="+end,
    'DROP INDEX by_ref; CREATE INDEX by_ref ON posting(ref); INSERT INTO posting(rowid,ref) SELECT 80,ref FROM posting WHERE rowid='+end,
    'DROP INDEX by_ref'
  ])rejects(fixture(t,(_,db)=>db.exec(sql)),/posting/)
  for(const sql of [
    "UPDATE logos SET label='Other' WHERE card="+end,
    "UPDATE logos SET identity='control' WHERE card="+end,
    "UPDATE logos SET domain='reviewed.invalid' WHERE card="+end,
    'ALTER TABLE logos RENAME TO original; CREATE TABLE logos AS SELECT * FROM original; INSERT INTO logos SELECT * FROM original WHERE card='+end
  ])rejects(fixture(t,db=>db.exec(sql)),/logo|brand/i)
})

test('reject duplicate card numbers and URL owners inside or outside the batch',t=>{
  rejects(fixture(t,(_,db,groups)=>{
    db.exec(`ALTER TABLE posting RENAME TO original; CREATE TABLE posting(rowid INTEGER,ref BLOB UNIQUE);
      INSERT INTO posting SELECT rowid,ref FROM original;
      UPDATE posting SET rowid=31 WHERE rowid=9223372036854775807`)
    const [a,b]=groups.map(g=>g.postings[1])
    b.title=a.title
    b.url=a.url
  }),/Duplicate community card/)
  rejects(fixture(t,(_,db,groups)=>{
    const [a,b]=groups.map(g=>g.postings[1])
    b.url=a.url
    db.exec('UPDATE card SET url=(SELECT url FROM card WHERE rowid=31) WHERE rowid=9223372036854775807')
  }),/Duplicate community URL/)
  rejects(fixture(t,(_,db)=>db.exec('INSERT INTO card(rowid,url) SELECT 81,url FROM card WHERE rowid=31')),/Catalog URL/)
})

test('a filtered view cannot conceal a competing URL or a reserved company slug',t=>{
  rejects(fixture(t,(_,db)=>db.exec(`ALTER TABLE card RENAME TO source;
    INSERT INTO source(rowid,url) SELECT 81,url FROM source WHERE rowid=31;
    CREATE VIEW card AS SELECT rowid,* FROM source WHERE rowid<>81`)),/table/)
  rejects(fixture(t,(db,_,groups)=>{
    groups[0].profile.slug='reviewed'
    db.exec(`ALTER TABLE companies RENAME TO source;
      CREATE VIEW companies AS SELECT * FROM source WHERE slug<>'reviewed'`)
  }),/table/)
})

test('reserve community and reviewed IDs, routes, redirects and existing assignments',t=>{
  for(const edit of [
    (db,a,b)=>{b.id=a.id;b.brandKey=a.brandKey},
    (db,a,b)=>{b.slug=a.slug},
    (db,a,b)=>{b.slug='reviewed'},
    (db,a,b)=>{b.slug='former'},
    (db,a,b)=>{big(db,'UPDATE companies SET id=?').run(b.id)},
    (db,a,b)=>{big(db,'UPDATE logos SET identity=? WHERE card=8').run(b.id)}
  ])rejects(fixture(t,(db,_,groups)=>edit(db,...groups.map(g=>g.profile))),/identity|slug/i)
})

test('reject an empty portal and a board key that does not own its identity',t=>{
  const f=fixture(t)
  f.groups[1].profile.brandKey=f.groups[0].profile.brandKey
  rejects(f,/Invalid community group/)
  const empty=fixture(t)
  empty.groups[1].postings=[]
  rejects(empty,/Invalid community group/)
})

test('ignoring the final assignment in SQLite cannot produce a partial profile',t=>{
  rejects(fixture(t,db=>db.exec(`CREATE TRIGGER skip BEFORE UPDATE ON logos
    WHEN OLD.card=9223372036854775807 BEGIN SELECT raise(IGNORE); END`)),/assignment failed/)
})

test('a late missing logo rolls back earlier writes and DDL inside a caller transaction',t=>{
  const f=fixture(t,db=>db.exec('DELETE FROM logos WHERE card=9223372036854775807'))
  const {brands}=f
  let written=0
  brands.function('observed',()=>{written++;return 1})
  brands.exec(`CREATE TRIGGER monitor AFTER UPDATE ON logos BEGIN SELECT observed(); END;
    BEGIN; UPDATE logos SET board='caller' WHERE card=8`)
  written=0
  rejects(f,/Missing logos row/)
  assert.equal(written,3)
  assert.equal(brands.prepare('SELECT board FROM logos WHERE card=8').get().board,'caller')
  brands.exec('ROLLBACK')
})
