import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {StatementSync} from 'node:sqlite'
import {pathToFileURL} from 'node:url'
import {fixture} from './catalog-fixture.mjs'
import {companyKey,keywordQuery} from '../filters.mjs'
import {compileEntities} from '../entity-filters.mjs'
import {makeSnapshot} from '../intake/snapshot.mjs'
import {joinEdition} from '../map-edition.mjs'
import {openParts,supplemental} from '../search-parts.mjs'
import {buildColumns} from '../search-columns.mjs'
import {resultsIndex} from '../search-results.mjs'

const name='Harbor Willow'
const similar='Harbor Central Willow Services'
const ids=cards=>cards.map(card=>card.id)
const series=(start,n)=>Array.from({length:n},(_,i)=>start+i)

// Track indexed probes separately from individual card reads. The ten
// visible details are fetched in batches by the normal page reader.
function reads(t){
  const counts={companies:[],cards:0}
  const {get}=StatementSync.prototype
  t.mock.method(StatementSync.prototype,'get',function(...args){
    if(/\bcard\b/i.test(this.sourceSQL))counts.cards++
    if(typeof args[0]==='string'&&args[0].startsWith('tags:org'))counts.companies.push(args[0])
    return get.apply(this,args)
  })
  return counts
}

// Use the actual supplement writer and reader so that the new cards live in a
// second FTS index. The primary's more recent postings all match both tokens.
async function joined(t){
  const {db,meta,columns,cityDB}=fixture(t,series(1,35).map(()=>['Advisor',similar,'ES',0,0,1,[1]]))
  const dir=mkdtempSync(join(tmpdir(),'company-ranking-'))
  t.after(()=>{supplemental(db)?.db.close();rmSync(dir,{recursive:true,force:true})})
  const {built,total}=meta,id='a'.repeat(24),hash='b'.repeat(64)
  const base={id,built,version:'base',manifest:{id,built,hash,listed:total},
    catalog:join(dir,'catalog.sqlite'),cities:join(dir,'cities.sqlite'),
    brands:join(dir,'brands.sqlite'),slugs:join(dir,'slugs.json')}
  db.prepare('ATTACH ? AS brands').run(base.brands)
  db.exec(`CREATE TABLE metadata(json);
    CREATE TABLE posting(ref BLOB NOT NULL UNIQUE);
    INSERT INTO posting SELECT unhex(printf('%024x',rowid)) FROM card ORDER BY rowid;
    CREATE TABLE brands.companies(slug)`)
  db.prepare('INSERT INTO metadata VALUES(?)').run(JSON.stringify({
    ...meta,seal:hash,boards:1,mapped:total,recent:total,dated:total,remote:0
  }))
  db.prepare('VACUUM main INTO ?').run(base.catalog)
  db.prepare('VACUUM cities INTO ?').run(base.cities)
  writeFileSync(base.slugs,'[]')
  const cards=[36,37].map(n=>({
    id:'jc_'+n.toString(16).padStart(24,'0'),url:'https://example.test/added/'+n,
    title:'Analyst',employer:{name},locations:['Spain'],posted_on:'2026-02-01',
    listing:{state:'listed',first_seen_at:built}
  }))
  const reading={url:'https://example.test/board',key:'board',profile:{name},cards}
  const part=await makeSnapshot({root:join(dir,'editions'),base,reading,geocode:async()=>[]})
  const next=openParts(db,joinEdition(base,part)),extra=supplemental(db)
  extra.db.prepare('ATTACH ? AS cities').run(pathToFileURL(part.cities).href+'?mode=ro')
  return resultsIndex(db,buildColumns(extra.db,next,columns),cityDB,{ES:[0,0]},next)
}

test('free text finds an exact new employer across both indexes without narrowing the search',async t=>{
  const index=await joined(t),q=keywordQuery(name)
  const selection=index.select(q.expr,0)
  const page=offset=>ids(index.page(selection.ids,[q],offset))
  assert.equal(index.facets(selection).total,37)
  assert.deepEqual([...index.select('tags:'+companyKey(name),0).ids],[36,37])
  const counts=reads(t)
  const expected=[36,37,...series(1,35)]
  assert.deepEqual(page(10),expected.slice(10,20))
  assert.deepEqual([0,10,20,30].flatMap(page),expected)
  assert.deepEqual(page(7),expected.slice(7,17))
  assert.deepEqual([...selection.ids],series(1,37))
  assert.deepEqual(ids(index.page(selection.ids,[],0)),series(1,10))
  assert.deepEqual(counts.companies,['tags:'+companyKey(name),'tags:'+companyKey(name)])
})

test('all title tiers stay ahead of the exact company and the remaining hits keep date order',t=>{
  const {index}=fixture(t,[
    ['Consultant',similar,'ES',0,0,1,[1]],
    ['Analyst','Other','ES',0,1,1,[1],name],
    ['Advisor',name,'ES',0,8,1,[1]],
    ['Harbor platform Willow',name,'ES',0,9,1,[1]],
    ['Senior Harbor Willow','Other','ES',0,10,1,[1]],
    ['Harbor-Willow','Other','ES',0,11,1,[1]],
    [name,'Other','ES',0,12,1,[1]],
    ['Engineer','Harbor','ES',0,0,1,[1],'Willow'],
    ['Planner',name.toUpperCase(),'ES',0,7,1,[1]]
  ])
  const q=keywordQuery(name)
  const matches=index.select(q.expr,0)
  assert.deepEqual(ids(index.page(matches.ids,[q],0)),[7,6,5,4,9,3,1,8,2])
  const title=keywordQuery(name,true)
  assert.deepEqual(ids(index.page(index.select(title.expr,0).ids,[title],0)),[7,6,5,4])
  const role=compileEntities(JSON.stringify([['role',name]]))
  assert.deepEqual(ids(index.page(index.select(role.terms[0],0,role).ids,role.roles,0)),[7,6,5,4])
})

test('a full page of titles defers the company probe and the exact group spans later pages',t=>{
  const {index}=fixture(t,[
    ...series(1,12).map(()=>['Analyst',similar,'ES',0,0,1,[]]),
    ...series(1,13).map(i=>['Analyst',name,'ES',0,i===1?null:5,1,[]]),
    ...series(1,10).map(()=>[name,name,'ES',0,8,1,[]])
  ])
  const q=keywordQuery(name),selection=index.select(q.expr,0),counts=reads(t)
  const page=offset=>ids(index.page(selection.ids,[q],offset))
  const expected=[...series(26,10),...series(14,12),13,...series(1,12)]
  assert.deepEqual(page(0),expected.slice(0,10))
  assert.deepEqual(counts.companies,[])
  assert.deepEqual([0,10,20,30].flatMap(page),expected)
  assert.deepEqual(page(16),expected.slice(16,26))
  assert.deepEqual(counts.companies,['tags:'+companyKey(name)])
})

test('a city, a remote filter and an explicit employer keep the same candidates',t=>{
  const {index,cityDB}=fixture(t,[
    ['Advisor',similar,'ES',1,0,1,[1,2]],
    ['Planner',name,'ES',0,2,1,[1]],
    ['Engineer',name,'ES',1,3,1,[2]],
    ['Analyst',name,'PT',1,1,1,[5]],
    ['Assistant',similar,'ES',0,1,1,[1]]
  ])
  const q=keywordQuery(name),world=index.select(q.expr,0)
  const page=selected=>ids(index.page(selected,[q],0))
  const city=id=>index.inCity(world.ids,cityDB.place(id))
  assert.deepEqual(page(city(1)),[2,1,5])
  assert.deepEqual(page(city(2)),[3,1])
  assert.deepEqual(page(city(3)),[])
  const remote=index.select(q.expr+' AND tags:remote',0)
  assert.deepEqual(page(remote.ids),[4,3,1])
  assert.deepEqual(page(index.region(remote,'ES',false).ids),[3,1])
  const employer=compileEntities(JSON.stringify([['company',similar]]))
  const explicit=index.select([q.expr,...employer.terms].join(' AND '),0,employer)
  assert.deepEqual(page(explicit.ids),[1,5])
  assert.deepEqual(page(world.ids),[4,2,3,1,5])
  assert.deepEqual(page(city(1)),[2,1,5])
  assert.equal(index.facets(world).total,5)
})

test('company identity follows NFC, case and trimming but preserves accents, punctuation and spaces',t=>{
  const names=['Márea Norte Holdings','Marea Norte','Márea-Norte','  Márea Norte  ','MÁREA NORTE','Márea  Norte']
  const {index}=fixture(t,names.map((company,i)=>['Analyst',company,'ES',0,i,1,[]]))
  const page=text=>{
    const q=keywordQuery(text)
    return ids(index.page(index.select(q.expr,0).ids,[q],0))
  }
  // Several names share the same FTS expression and cached candidate array.
  const selection=text=>index.select(keywordQuery(text).expr,0)
  assert.equal(selection('Márea Norte'),selection('Márea-Norte'))
  assert.equal(selection('Márea Norte'),selection('Márea  Norte'))
  assert.deepEqual(page('Márea Norte'),[4,5,1,2,3,6])
  assert.deepEqual(page('MA\u0301REA Norte'),[4,5,1,2,3,6])
  assert.deepEqual(page('Marea Norte'),[2,1,3,4,5,6])
  assert.deepEqual(page('Márea-Norte'),[3,1,2,4,5,6])
  assert.deepEqual(page('Márea  Norte'),[6,1,2,3,4,5])
  assert.deepEqual(page('Norte Márea'),series(1,6))
  assert.deepEqual(page('Márea Norte'),[4,5,1,2,3,6])
})

test('a one-word company and a namesake city remain distinct from fragments and explicit filters',t=>{
  const {index,cityDB}=fixture(t,[
    ['Engineer','Leaf','ES',0,0,1,[1],'Center'],
    ['Analyst','Center Studio','ES',0,1,1,[1]],
    ['Designer','Center','ES',0,2,1,[2]],
    ['Developer','Centaurus Studio','ES',0,3,1,[2]]
  ])
  const counts=reads(t)
  for(const q of [keywordQuery('Cen',false,true),keywordQuery('Center*'),keywordQuery('Cent* Studio')]){
    const selection=index.select(q.expr,0)
    assert.deepEqual(ids(index.page(selection.ids,[q],0)),[...selection.ids])
  }
  const q=keywordQuery('center'),selection=index.select(q.expr,0)
  assert.deepEqual(counts.companies,[])
  assert.deepEqual(ids(index.page(selection.ids,[q],0)),[3,1,2])
  assert.deepEqual(ids(index.page(index.inCity(selection.ids,cityDB.place(1)),[q],0)),[1,2])
  const city=compileEntities('[["city","1"]]',cityDB)
  assert.deepEqual([...index.select(q.expr,0,city).ids],[1,2])
  assert.deepEqual(counts.companies,['tags:'+companyKey(q.text)])
})

test('broad searches reuse one exact-name probe and skip it when titles fill the page',t=>{
  const rows=series(1,12000).map(()=>['Advisor',similar,'ES',0,0,1,[]])
  rows.push(['Advisor',name,'ES',0,20,1,[]])
  const {index}=fixture(t,rows),counts=reads(t)
  function page(text,offset=0){
    const q=keywordQuery(text)
    return ids(index.page(index.select(q.expr,0).ids,[q],offset))
  }
  assert.deepEqual(page(name),[12001,...series(1,9)])
  assert.deepEqual(page(name,10),series(10,10))
  assert.equal(counts.cards,0)
  assert.deepEqual(page('Central Willow'),series(1,10))
  assert.deepEqual(page('Central Willow',10),series(11,10))
  assert.equal(counts.cards,0)
  assert.deepEqual(page('Advisor'),series(1,10))
  assert.deepEqual(page('Advisor',40),series(41,10))
  assert.deepEqual(counts.companies,[name,'Central Willow'].map(s=>'tags:'+companyKey(s)))
})
