// Exercise the real read-only base, supplemental FTS and city projection offline.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {mkdtempSync,readFileSync,writeFileSync,readdirSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {sha} from '../catalog-source.mjs'
import {indexCards} from '../catalog-rows.mjs'
import {joinEdition,priorAdditions} from '../map-edition.mjs'
import {byCard,openParts,supplemental,boardId} from '../search-parts.mjs'
import {buildColumns} from '../search-columns.mjs'
import {readIds,ranker} from '../search-ranking.mjs'
import {cityIndex} from '../locations.mjs'
import {companyKey,keywordQuery,matching} from '../filters.mjs'
import {mapProbe} from '../intake/process.mjs'
import {asSource,makeSnapshot,verifySupplement} from '../intake/snapshot.mjs'

const built='2026-03-01T10:00:00Z'
function sandbox(t){
  const dir=mkdtempSync(join(tmpdir(),'map-projection-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const base={id:'a'.repeat(24),built,version:'closed',manifest:{hash:'b'.repeat(64),listed:0,built},
    catalog:join(dir,'catalog.sqlite'),cities:join(dir,'cities.sqlite'),brands:join(dir,'brands.sqlite'),slugs:join(dir,'slugs.json')}
  const db=new DatabaseSync(base.catalog)
  db.prepare('attach ? as cities').run(base.cities)
  db.prepare('attach ? as brands').run(base.brands)
  db.exec(
    'create table metadata(json text);create table card(title,company,location,url,posted);'+
    'create table posting(ref blob not null unique);create table facts(geo,remote,day,seen);'+
    "create virtual table words using fts5(title,company,location,tags,content='');"+
    'create table cities.places(id integer primary key,country,name,region,lat,lon);'+
    'create table cities.links(card,city,primary key(card,city)) without rowid;'+
    'create table brands.edition(id);create table brands.companies(slug);'+
    'create table brands.logos(card integer primary key,domain,board,label,identity);'+
    "insert into brands.companies values('london')")
  db.prepare('insert into metadata values(?)').run(JSON.stringify({
    built,seal:base.manifest.hash,total:0,unique:0,boards:0,remote:0,mapped:0,recent:0,dated:0
  }))
  db.prepare('insert into brands.edition values(?)').run(base.id)
  db.close()
  writeFileSync(base.slugs,'[]')
  return {base,root:join(dir,'editions')}
}
const url='https://jobs.ashbyhq.com/Example'
function sample(id){
  const name='Employer '+id
  return {url:url+id,key:'source'+id,profile:{name,domain:'employer'+id+'.example'},cards:[{
    id:'jc_'+String(id).padStart(24,'0'),title:'Data scientist',employer:{name},url:url+id+'/position',
    listing:{state:'listed',first_seen_at:built},locations:['London · United Kingdom'],posted_on:'2026-02-28'
  }]}
}
const geocode=async rows=>rows.map(([card])=>[card,2643743,'GB','London','ENG',51.5,-.12])
const fingerprints=base=>['catalog','brands','cities','slugs'].map(key=>sha(readFileSync(base[key])))

test('a private projection preserves the original and reconciles card IDs, cities and exact matches',async t=>{
  const {root,base}=sandbox(t)
  const before=fingerprints(base)
  const first=await makeSnapshot({root,base,reading:sample(1),geocode})
  const original=fingerprints(first)
  const next=await makeSnapshot({root,base:first,reading:sample(2),geocode})
  assert.deepEqual(fingerprints(base),before)
  assert.deepEqual(fingerprints(first),original)
  assert.equal(next.manifest.listed,2)
  assert.equal(next.manifest.intake.base,base.id)
  assert.equal(next.manifest.intake.previous,first.id)
  assert.equal(next.manifest.intake.joined,base.manifest.hash)
  const db=new DatabaseSync(next.catalog,{readOnly:true})
  const meta=JSON.parse(db.prepare('select json from metadata').get().json)
  assert.deepEqual([meta.total,meta.unique,meta.boards,meta.mapped,meta.recent],[2,2,2,2,2])
  assert.equal(db.prepare("select count(*) n from words where words match 'title:scientist AND tags:cGB'").get().n,2)
  assert.equal(db.prepare('select count(*) n from intake_cards').get().n,2)
  db.close()
  assert.deepEqual(JSON.parse(readFileSync(next.slugs)),[[2643743,'london-2643743']])
  const london={id:2643743,name:'London',country:'GB',n:1}
  let places=[london]
  const cards=[{title:'Analyst',location:'London',geo:'GB',url:'hidden'}]
  let cityReads=0
  const map=mapProbe(next,'test',async input=>{
    const params=new URLSearchParams(input)
    if(params.get('cities')==='world')cityReads++
    assert.equal(params.get('employer'),'Employer 1')
    if(params.get('cities')==='world')return {places}
    return {meta:{version:'test'},matches:1,cards,countries:[{code:'GB',n:1}]}
  })
  try{
    const source=asSource(sample(1))
    assert.equal(map.hasName(source.name),true)
    assert.equal(map.printedBoard(source,source.url),true)
    assert.equal(map.printedBoard(source,source.url.toLowerCase()),false)
    assert.equal(map.printedBoard({...source,name:'Namesake'},source.url),false)
    assert.equal(map.identify(source).domain,source.brandKey)
    assert.equal(map.identify({...source,name:'Namesake'}),null)
    assert.equal((await map.verify(source.name)).country,'GB')
    assert.equal((await map.verify(source.name,null,'link')).city,undefined)
    assert.equal(cityReads,0,'a link preview needs only the public employer search')
    const preview=await map.verify(source.name,null,true)
    assert.deepEqual(preview.city,{id:london.id,name:'London'})
    assert.deepEqual(preview.examples,[{title:'Analyst',location:'London'}])
    for(const combination of [[],[london,{...london,id:2}],[{...london,n:0}],[{...london,country:'US'}]]){
      places=combination
      assert.equal((await map.verify(source.name,null,true)).city,undefined)
    }
    cards.push({...cards[0]},{...cards[0],title:'Engineer'},{...cards[0],location:'Bristol'},
      {title:'Designer',location:'Milan',geo:'IT'})
    const rows=async()=>(await map.verify(source.name,null,true)).examples
    assert.deepEqual(await rows(),[...preview.examples,{title:'Designer',location:'Milan'}])
    cards.pop()
    assert.equal((await rows())[1].location,'Bristol')
    cards.pop()
    assert.equal((await rows())[1].title,'Engineer')
    cards.pop()
    assert.deepEqual(await rows(),preview.examples)
    assert.equal(map.digest,base.manifest.hash)
  }finally{map.close()}
})

test('conflicts, failed geocoding and cancellation leave no active or partial edition',async t=>{
  const {root,base}=sandbox(t)
  const previous=await makeSnapshot({root,base,reading:sample(1),geocode})
  const before=fingerprints(previous)
  const duplicate=sample(2)
  duplicate.cards[0].url=sample(1).cards[0].url
  for(const opts of [
    {reading:sample(1)},{reading:duplicate},
    {geocode:async()=>[[2,2,'US','Wrong country','',0,0]]},
    {signal:AbortSignal.abort()},
    {geocode:async()=>{throw Error('interrupted')}}
  ])await assert.rejects(makeSnapshot({root,base:previous,reading:sample(2),geocode,...opts}))
  assert.deepEqual(readdirSync(root),[previous.id])
  assert.deepEqual(fingerprints(previous),before)
})

function populated(t){
  const context=sandbox(t)
  const {base}=context
  const db=new DatabaseSync(base.catalog)
  db.prepare('attach ? as cities').run(base.cities)
  db.exec('create table cities.info(built text)')
  db.prepare('insert into cities.info values(?)').run(built)
  db.prepare('insert into cities.places values(?,?,?,?,?,?)').run(2643743,'GB','London','ENG',51.5,-.12)
  const meta=JSON.parse(db.prepare('select json from metadata').get().json)
  const add=indexCards(db,meta)
  for(let i=1;i<=13;i++){
    const [card]=sample(i).cards
    card.title=i===1?'C++ Engineer':'Data scientist'
    card.posted_on=i===2?null:'2026-02-25'
    const id=add(card)
    db.prepare('insert into posting(rowid,ref) values(?,?)').run(id,Buffer.from(card.id.slice(3),'hex'))
    db.prepare('insert into cities.links values(?,?)').run(id,2643743)
  }
  meta.unique=meta.boards=base.manifest.listed=meta.total
  db.prepare('update metadata set json=?').run(JSON.stringify(meta))
  db.close()
  writeFileSync(base.slugs,JSON.stringify([[2643743,'london-existing']]))
  return context
}

test('global page, literal index, card facts and city chips share one non-overlapping id range',async t=>{
  const {base,root}=populated(t)
  const sealed=fingerprints(base)
  const add=sample(14)
  add.cards[0].title='C++ Engineer'
  const first=await makeSnapshot({root,base,reading:add,geocode})
  const next=await makeSnapshot({root,base:joinEdition(base,first),reading:sample(15),
    geocode:async()=>[[15,2643743,'GB','London','ENG',51.5,-.12],[15,2653941,'GB','Cambridge','ENG',52.2,.1]]})
  assert.deepEqual(fingerprints(base),sealed)
  assert.deepEqual(JSON.parse(readFileSync(next.slugs)),[[2653941,'cambridge']])
  const joined=joinEdition(base,next)
  assert.deepEqual(priorAdditions(joined,root).map(x=>x.id),[first.id,base.id])
  const db=new DatabaseSync(joined.catalog,{readOnly:true})
  t.after(()=>db.close())
  const meta=openParts(db,joined)
  // Mirror the production catalog's reviewed company attachment.
  db.prepare('attach ? as brands').run('file:'+base.brands+'?mode=ro')
  const extra=supplemental(db)
  t.after(()=>extra.db.close())
  assert.equal(extra.db.prepare('select count(*) n from card').get().n,2)
  assert.equal(extra.meta.total,13)
  const id=boardId(asSource(add))
  assert.equal(extra.companies.get(id).name,'Employer 14')
  assert.throws(()=>boardId({...asSource(add),url:url+'someone-else'}))
  assert.equal(extra.db.prepare('select count(*) n from sealed.logos where identity is not null').get().n,0)
  assert.equal(extra.db.prepare('select count(*) n from brands.logos where identity=?').get(id).n,1)
  assert.equal(extra.db.prepare('select count(*) n from brands.logos where identity=?').get(boardId(asSource(sample(15)))).n,1)
  assert.equal(meta.total,15)
  const places=cityIndex(db,meta,joined)
  assert.equal(places.locations(14)[0].slug,'london-existing')
  assert.deepEqual(places.locations(15).map(c=>c.id),[2643743,2653941])
  assert.deepEqual(places.dictionary().map(c=>c.id),[2643743,2653941])
  const original=buildColumns(db,extra.meta)
  const columns=buildColumns(extra.db,meta,original)
  assert.equal(original.day.length,14)
  assert.deepEqual([...columns.start.slice(13)],[12,13,14,16])
  assert.equal(columns.ages[columns.day[14]],1)
  assert.equal(columns.ages[columns.day[13]],4)
  const literal=keywordQuery('C++',true)
  const hits=readIds(db,matching(literal.expr,{literals:['c++'],titleOnly:true},columns.spellings))
  assert.deepEqual(hits,[1,14])
  const detail=byCard(db,'select company from card where rowid=?')
  assert.equal(detail.get(13).company,'Employer 13')
  assert.equal(detail.get(14).company,'Employer 14')
  const ids=Uint32Array.from({length:15},(_,i)=>i+1)
  const page=ranker(db,columns)
  assert.deepEqual([...page(ids,[],0),...page(ids,[],10)].map(c=>c.id),[14,15,1,3,4,5,6,7,8,9,10,11,12,13,2])
  assert.deepEqual(page(Uint32Array.from(hits),[literal],0).map(c=>c.id),[14,1])
  const filter=matching('tags:'+companyKey('Employer 15'))
  assert.deepEqual(readIds(db,filter),[15])
  assert.deepEqual(readIds(db,matching('@'+id)),[14])
  assert.deepEqual(readIds(db,matching('@'+id+' AND tags:'+companyKey('Employer 15'))),[])
  const probe=mapProbe(joined,'edition',async()=>{})
  try{
    assert.ok(probe.hasName('Employer 2'))
    assert.ok(probe.hasName('Employer 15'))
    assert.equal(probe.identify(asSource(add)).org,id)
    assert.equal(probe.identify(asSource(add)).domain,asSource(add).brandKey)
  }finally{probe.close()}
})

test('cross-edition collisions, a damaged replay and mismatched base are refused',async t=>{
  const {base,root}=populated(t)
  for(const field of ['url','id','employer']){
    const reading=sample(14)
    reading.cards[0][field]=sample(1).cards[0][field]
    if(field==='employer')reading.profile.name=reading.cards[0].employer.name
    await assert.rejects(makeSnapshot({root,base,reading,geocode}))
  }
  const opts={root,base,reading:sample(14),geocode}
  const part=await makeSnapshot(opts)
  const same=await makeSnapshot({...opts,geocode:async()=>{throw Error('must not rebuild')}})
  assert.equal(same.id,part.id)
  assert.throws(()=>joinEdition({...base,id:'c'.repeat(24)},part))
  const expected=Object.values(part.manifest.files).reduce((sum,file)=>sum+file.bytes,0)
  assert.equal(await verifySupplement(part),expected)
  await assert.rejects(verifySupplement(part,AbortSignal.abort()),{name:'AbortError'})
  const bytes=readFileSync(part.catalog)
  bytes[bytes.length-1]^=1
  writeFileSync(part.catalog,bytes)
  await assert.rejects(makeSnapshot(opts),/Damaged/)
  await assert.rejects(verifySupplement(part),/Damaged/)
  await assert.rejects(makeSnapshot({...opts,base:part,reading:sample(15)}),/Damaged/)
})
