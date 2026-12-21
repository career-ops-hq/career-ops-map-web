import test from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {indexCards} from '../catalog-rows.mjs'
import {compileEntities} from '../entity-filters.mjs'
import {keywordQuery} from '../filters.mjs'
import {makeSnapshot} from '../intake/snapshot.mjs'
import {cityIndex} from '../locations.mjs'
import {joinEdition,shareAncestors} from '../map-edition.mjs'
import {buildColumns,decodeColumns,encodeColumns,localColumns,supplementColumns} from '../search-columns.mjs'
import {boardId,openParts,supplemental} from '../search-parts.mjs'
import {resultsIndex} from '../search-results.mjs'

const day=86400
const built='2026-03-01T12:00:00.000Z',start=Date.parse(built)/1000
const iso=seconds=>new Date(seconds*1000).toISOString()
const version=part=>Date.parse(part.built).toString(36)+'-'+part.version
const coords={ES:[40,-3],PT:[39,-9]}
const madrid=[1,'ES','Madrid','29',40,-3],lisbon=[2,'PT','Lisbon','14',39,-9]
const card=(n,seen,posted=seen)=>({
  id:'jc_'+n.toString(16).padStart(24,'0'),url:'https://example.test/jobs/'+n,
  title:'C++ Engineer',employer:{name:n===1?'Original':'Added'},
  locations:n===1?['Madrid · Spain']:['Madrid · Spain','Lisbon · Portugal'],
  posted_on:posted==null?null:iso(posted).slice(0,10),
  listing:{state:'listed',first_seen_at:seen==null?null:iso(seen)}
})

// Keep the real writer, partial seen index, week tag, city links and board
// identity. Every supplement is sealed against the same immutable primary.
function fixture(t,original=card(1,start)){
  const dir=mkdtempSync(join(tmpdir(),'map-freshness-')),root=join(dir,'private')
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const id='a'.repeat(24),hash='b'.repeat(64)
  const primary={id,built,version:'r'+id,manifest:{id,built,hash,listed:1},
    catalog:join(dir,'catalog.sqlite'),cities:join(dir,'cities.sqlite'),
    brands:join(dir,'brands.sqlite'),slugs:join(dir,'slugs.json')}
  const db=new DatabaseSync(primary.catalog)
  try{
    db.prepare('attach ? as brands').run(primary.brands)
    db.prepare('attach ? as cities').run(primary.cities)
    db.exec(`
      create table metadata(json);
      create table card(title,company,location,url,posted);
      create unique index by_url on card(url);
      create table posting(ref blob not null unique);
      create table facts(geo text,remote int,day int,seen int);
      create index by_day on facts(day);
      create index by_seen on facts(seen) where seen is not null;
      create virtual table words using fts5(title,company,location,tags,content='');
      create table brands.edition(id);
      create table brands.companies(slug,record);
      create table brands.logos(card integer primary key,domain,board,label,identity);
      create table cities.info(built);
      create table cities.places(id integer primary key,country,name,region,lat,lon);
      create table cities.links(card,city,primary key(card,city)) without rowid;
      create index cities.by_city on links(city,card);
    `)
    const meta={built,seal:hash,total:0,unique:1,boards:1,mapped:0,remote:0,dated:0,recent:0}
    indexCards(db,meta)(original)
    db.prepare('insert into metadata values(?)').run(JSON.stringify(meta))
    db.prepare('insert into posting values(?)').run(Buffer.from(original.id.slice(3),'hex'))
    db.prepare('insert into brands.edition values(?)').run(id)
    db.prepare('insert into cities.info values(?)').run(built)
    db.prepare('insert into cities.places values(?,?,?,?,?,?)').run(...madrid)
    db.exec('insert into cities.links values(1,1)')
  }finally{db.close()}
  writeFileSync(primary.slugs,'[[1,"madrid"]]')
  async function add(cards,prior){
    const reading={url:'https://example.test/board',key:'board',profile:{name:'Added'},cards}
    const geocode=async rows=>rows.flatMap(([n])=>[[n,...madrid],[n,...lisbon]])
    return joinEdition(primary,await makeSnapshot({root,base:primary,reading,geocode,replaces:prior?.id}))
  }
  return {primary,root,add}
}

function open(t,edition,bytes){
  const db=new DatabaseSync(edition.catalog,{readOnly:true})
  t.after(()=>{supplemental(db)?.db.close();db.close()})
  const meta=openParts(db,edition),extra=supplemental(db)
  meta.version=version(edition)
  const places=cityIndex(db,meta,edition)
  db.prepare('attach ? as brands').run('file:'+edition.brands+'?mode=ro')
  const base=bytes?null:buildColumns(db,extra?.meta??meta)
  const columns=bytes?supplementColumns(db,meta,bytes):extra?buildColumns(extra.db,meta,base):base
  const index=resultsIndex(db,columns,places,coords,meta)
  return {db,meta,places,columns,index}
}

const ids=selection=>[...selection.ids]
const age=days=>compileEntities(JSON.stringify([['age',String(days)]]))
const insights=index=>{
  const all=index.select('',0)
  return index.insights(all.ids,all)
}

test('nine days move arrivals, posting ages and map counts together on both column paths',async t=>{
  const {primary,add}=fixture(t),end=start+9*day
  const joined=await add([card(2,end)])
  const base=open(t,primary)
  const world=base.index.facets(base.index.select('',0))
  const bytes=encodeColumns(base.columns,{meta:base.meta,...world})
  const before=Buffer.from(bytes)
  const files=[primary.catalog,joined.supplement.catalog].map(path=>readFileSync(path))
  for(const prepared of [undefined,bytes]){
    const {index,meta,columns,places}=open(t,joined,prepared)
    const stats=insights(index)
    assert.deepEqual(stats.periods,[1,1,2])
    assert.deepEqual(stats.series,[0,0,1,1])
    assert.equal(stats.built,iso(end))
    assert.equal(meta.asOf,stats.built)
    assert.equal(meta.built,built)
    assert.equal(meta.version,version(joined))
    assert.equal(meta.seal,joined.manifest.hash)
    assert.deepEqual([...columns.seen],[0,start,end])
    const all=index.select('',0),week=index.select('tags:week',0)
    assert.deepEqual(index.page(all.ids,[],0).map(c=>c.posted),['2026-03-10','2026-03-01'])
    assert.deepEqual(ids(week),[2])
    assert.deepEqual(ids(index.select('',0,age(1))),[2])
    assert.deepEqual(ids(index.select('',end-day)),[2])
    assert.deepEqual(ids(index.select('',end)),[])
    assert.equal(index.facets(all).week,meta.recent)
    assert.deepEqual(index.facets(all).countries.map(c=>[c.code,c.n,c.week]),[['ES',2,1],['PT',1,1]])
    assert.equal(index.count(week,'ES'),1)
    assert.equal(index.count(week,'PT'),1)
    assert.equal(index.region(week,'').local.mapped,1)
    assert.deepEqual(ids(index.region(week,'ES')),[2])
    assert.deepEqual([...index.selectedCity(week,places.place(1),places.place(2))],[2])
    assert.deepEqual(ids(index.nearby(index.region(week,'ES'),places.place(1),25)),[2])
  }
  assert.deepEqual(bytes,before)
  assert.deepEqual([primary.catalog,joined.supplement.catalog].map(path=>readFileSync(path)),files)
})

test('rolling windows exclude their first second and posting windows exclude future and missing dates',async t=>{
  const {add}=fixture(t),end=start+9*day
  const elapsed=[0,day-1,day,7*day-1,7*day,28*day-1,28*day,30*day-1,30*day]
  const posted=[0,1,2,3,6,7,29,30,-1]
  const cards=elapsed.map((s,i)=>card(i+2,end-s,end-posted[i]*day))
  const {index,meta,columns,db,places}=open(t,await add([...cards,card(11,null)]))
  assert.deepEqual(insights(index).periods,[2,4,9])
  assert.deepEqual(insights(index).series,[1,0,2,4])
  const query=keywordQuery('Engineer').expr
  for(const [days,expected] of [[1,[2,3]],[7,[2,3,4,5]],[30,[1,2,3,4,5,6,7,8,9]]]){
    const since=end-days*day
    assert.deepEqual(ids(index.select('',since)),expected)
    assert.deepEqual(ids(index.select(query,since)),expected)
  }
  for(const [days,expected] of [[1,[2]],[3,[2,3,4]],[30,[1,2,3,4,5,6,7,8]]]){
    assert.deepEqual(ids(index.select('',0,age(days))),expected)
    assert.deepEqual(ids(index.select(query,0,age(days))),expected)
  }
  assert.deepEqual(ids(index.select('tags:week',0)),[2,3,4,5,6])
  assert.deepEqual(ids(index.select('tags:week',end-day,age(3))),[2,3])
  assert.deepEqual(ids(index.select(query+' AND tags:week',0,age(30))),[2,3,4,5,6])
  assert.equal(meta.recent,5)
  // A prepared worker can receive the combined blob or shared columns.
  const world=index.facets(index.select('',0))
  assert.throws(()=>encodeColumns(columns,{...world,meta,week:1}),/different editions/)
  const packed=decodeColumns(encodeColumns(columns,{...world,meta}),meta)
  for(const copy of [packed,structuredClone(columns)]){
    const fresh={...meta,recent:1}
    const restored=resultsIndex(db,copy,places,coords,fresh)
    assert.equal(fresh.recent,5)
    assert.deepEqual(restored.facets(restored.select('',0)),world)
    assert.deepEqual(ids(restored.select('tags:week',0)),[2,3,4,5,6])
    assert.deepEqual(insights(restored),insights(index))
  }
})

test('undated arrivals set the clock but never acquire a posting date or a week tag',async t=>{
  const {add}=fixture(t),end=start+9*day
  const {index,meta}=open(t,await add([card(2,end,null)]))
  assert.equal(meta.recent,0)
  assert.deepEqual(insights(index).periods,[1,1,2])
  assert.deepEqual(ids(index.select('tags:week',0)),[])
  assert.deepEqual(ids(index.select('',0,age(1))),[])
  assert.deepEqual(ids(index.select('',end-day)),[2])
  assert.equal(index.page(index.select('',end-day).ids,[],0)[0].posted,null)
  const invalid=await add([card(2,0x100000000,null)])
  assert.throws(()=>open(t,invalid),/Invalid catalog timestamp/)
})

test('a later second affects arrivals immediately but posting ages only change at UTC midnight',async t=>{
  const midnight=start+day/2
  const {add}=fixture(t,card(1,midnight-day-1,start))
  const same=open(t,await add([card(2,midnight-.001)]))
  assert.equal(same.meta.asOf,iso(midnight-1))
  assert.deepEqual(insights(same.index).periods,[1,2,2])
  assert.deepEqual(ids(same.index.select('',0,age(1))),[1,2])
  assert.deepEqual(ids(same.index.select('tags:week',0)),[1,2])
  const next=open(t,await add([card(2,midnight)]))
  assert.equal(next.meta.asOf,iso(midnight))
  assert.deepEqual(ids(next.index.select('',0,age(1))),[2])
  assert.deepEqual(ids(next.index.select('tags:week',0)),[1,2])
})

test('a replacement forgets removed observations and retains versioned posting targets',async t=>{
  const {add,primary,root}=fixture(t)
  const kept=card(3,start+2*day)
  const old=await add([card(2,start+9*day),kept]),updated=await add([kept],old)
  const previous=open(t,old),current=open(t,updated)
  assert.equal(previous.meta.asOf,iso(start+9*day))
  assert.equal(current.meta.asOf,iso(start+2*day))
  assert.deepEqual(ids(previous.index.select('tags:week',0)),[2])
  assert.deepEqual(ids(current.index.select('tags:week',0)),[1,2])
  assert.equal(current.meta.version,version(updated))
  const history=shareAncestors(updated,root)
  assert.deepEqual(history.map(version),[previous.meta.version,version(primary)])
  assert.deepEqual(history[0].targets,[0,2])
  const closed=open(t,primary)
  assert.equal(Object.hasOwn(closed.meta,'asOf'),false)
  assert.equal(insights(closed.index).built,built)
  assert.deepEqual(ids(closed.index.select('tags:week',0)),[1])
  // A warm local cache belongs to the base alone. Reusing it for either
  // sibling must not apply the other snapshot's day offset a second time.
  const cache=process.env.MAP_CACHE_DIR
  process.env.MAP_CACHE_DIR=join(root,'cache')
  try{
    assert.deepEqual(localColumns(closed.db,closed.meta),closed.columns)
    for(const {db,meta,columns} of [previous,current]){
      const guard=t.mock.method(db,'prepare',()=>assert.fail('Unexpected base SQL on a cache hit'))
      try{assert.deepEqual(localColumns(db,meta),columns)}
      finally{guard.mock.restore()}
    }
  }finally{
    if(cache===undefined)delete process.env.MAP_CACHE_DIR
    else process.env.MAP_CACHE_DIR=cache
  }
  for(const seen of [null,start-day,start]){
    const {meta,index}=open(t,await add([card(2,seen)]))
    assert.equal(meta.asOf,built)
    assert.equal(insights(index).built,built)
    assert.deepEqual(ids(index.select('',start)),[])
  }
})

test('week intersects company identities, literals and geographic terms without rewriting quoted text',async t=>{
  const original=card(1,start)
  original.employer.name='North "HQ" AND tags:week AND East'
  const {add}=fixture(t,original),end=start+9*day
  const remote={...card(3,end),title:'C# Engineer'}
  remote.locations.push('Remote')
  const joined=await add([card(2,end),remote,card(4,end,start)])
  const {index,places}=open(t,joined)
  const org=boardId(joined.manifest.intake.sources[0])
  const company='company:"North ""HQ"" AND tags:week AND East"'
  assert.deepEqual(ids(index.select(company,0)),[1])
  assert.deepEqual(ids(index.select(company+' AND tags:week',0)),[])
  const cities=compileEntities('[["city","2"],["country","PT"]]',places,['ES','PT'])
  const expr=['@'+org,'tags:week',...cities.terms].join(' AND ')
  const selected=index.select(expr,0,cities)
  assert.deepEqual(ids(selected),[2,3])
  assert.deepEqual(index.facets(selected).countries.map(c=>[c.code,c.n,c.week]),[['PT',2,2]])
  assert.deepEqual(ids(index.select('tags:remote AND tags:week',0)),[3])
  const both=compileEntities('[["city","1"],["city","2"]]',places)
  assert.deepEqual(ids(index.select('tags:week',end-day,both)),[2,3])
  const literal=keywordQuery('C++',true).expr
  const extra={literals:['c++'],titleOnly:true,key:'c++',cities:[],regions:[]}
  assert.deepEqual(ids(index.select(literal,0,extra)),[1,2,4])
  assert.deepEqual(ids(index.select(literal+' AND tags:week',0,extra)),[2])
  assert.deepEqual(ids(index.select('@'+org+' AND '+literal+' AND tags:week',0,extra)),[2])
})

test('opening prepared columns probes only supplemental seen and date-only filters use covering indexes',async t=>{
  const end=start+9*day
  // Even an inconsistent future timestamp in the base cannot set the clock.
  const {primary,add}=fixture(t,card(1,end+day,start))
  const bytes=encodeColumns(open(t,primary).columns)
  const joined=await add(Array.from({length:500},(_,i)=>card(i+2,end-i*day)))
  const {prepare}=DatabaseSync.prototype,reads=[]
  t.mock.method(DatabaseSync.prototype,'prepare',function(sql){
    const stmt=prepare.call(this,sql)
    if(/\b(?:facts|card|words)\b/i.test(sql))reads.push({owner:this,stmt,sql})
    return stmt
  })
  const {index,db,meta}=open(t,joined,bytes)
  assert.equal(meta.asOf,iso(end))
  assert.ok(!reads.some(({owner,stmt})=>owner===db&&stmt.stat('run')))
  const probes=reads.filter(({sql})=>/max\(seen\)/i.test(sql))
  assert.equal(probes.length,1)
  const [{owner,stmt,sql}]=probes
  assert.equal(owner,supplemental(db).db)
  const plan=prepare.call(owner,'explain query plan '+sql).all()
  assert.ok(plan.some(row=>row.detail.includes('COVERING INDEX by_seen')))
  assert.equal(stmt.stat('fullscanStep'),0)
  reads.length=0
  assert.deepEqual(ids(index.select('tags:week',0)),[2,3,4,5,6,7,8])
  assert.deepEqual(ids(index.select('',end-day)),[2])
  assert.deepEqual(ids(index.select('',end-day)),[2])
  assert.equal(stmt.stat('run'),1)
  assert.equal(reads.length,4)
  for(const {stmt} of reads)assert.equal(stmt.stat('fullscanStep'),0)
  assert.deepEqual(ids(index.select(keywordQuery('Engineer').expr,end-day)),[2])
  assert.deepEqual(insights(index).periods,[1,7,30])
})
