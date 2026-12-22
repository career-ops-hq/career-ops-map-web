// Use the closed catalog's writer, including FTS, the absolute discovery
// time and the age relative to this particular build. No live ATS needed.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {dirname,join} from 'node:path'
import {digest} from '../artifacts.mjs'
import {indexCards} from '../catalog-rows.mjs'
import {sha} from '../catalog-source.mjs'
import {joinEdition} from '../map-edition.mjs'
import {proveAbsorption} from '../intake/bridge/absorption.mjs'
import {admittedReadings} from '../intake/handoff.mjs'
import {planReconciliation} from '../intake/reconcile.mjs'
import {makeSnapshot} from '../intake/snapshot.mjs'

const built='2026-12-19T13:00:00Z'
const sourceKey=s=>['board',s.ats,s.region,s.board.toLowerCase()].join('\n')
function board(slug,...ids){
  const source={kind:'employer_board',ats:'lever',region:'eu',board:slug}
  const url='https://jobs.eu.lever.co/'+slug,name=slug+' Labs'
  const cards=ids.map(n=>({
    id:'jc_'+n.toString(16).padStart(24,'0'),url:url+'/role-'+n,title:'Analyst '+n,
    employer:{name},source:{...source,posting_id:'role-'+n},posted_on:'2026-12-16',
    locations:['Madrid · Spain','Lisbon · Portugal'],
    listing:{state:'listed',first_seen_at:'2026-12-17T10:12:34.120Z'}
  }))
  return {key:sourceKey(source),url,profile:{name},cards}
}

function fixture(t,cards,{padding=0,date=built}={}){
  const dir=mkdtempSync(join(tmpdir(),'map-absorption-'))
  const hash=sha(JSON.stringify([date,cards,padding])),id=hash.slice(0,24)
  const primary={catalog:join(dir,'catalog'),brands:join(dir,'brands'),id,built:date,version:'r'+id,
    manifest:{schema:1,id,hash,built:date,listed:cards.length+padding}}
  const db=new DatabaseSync(primary.catalog)
  t.after(()=>{db.close();rmSync(dir,{recursive:true,force:true})})
  db.prepare('attach ? as brands').run(primary.brands)
  db.exec(`
    create table card(title,company,location,url,posted);
    create index by_url on card(url);
    create table posting(ref blob not null);
    create unique index by_ref on posting(ref);
    create table facts(geo text,remote int,day int,seen int);
    create virtual table words using fts5(title,company,location,tags,content='');
    create table metadata(json);
    create table brands.edition(id);
    create table brands.logos(card integer primary key,domain,board,label,identity);
    begin`)
  db.prepare('insert into brands.edition values(?)').run(primary.id)
  const meta={built:date,seal:hash,total:0,unique:primary.manifest.listed,boards:1,recent:0,mapped:0,remote:0,dated:0}
  const add=indexCards(db,meta),insert=db.prepare('insert into posting(rowid,ref) values(?,?)')
  const put=c=>insert.run(add(c),Buffer.from(c.id.slice(3),'hex'))
  const [unrelated]=board('Unrelated',1000).cards
  for(let i=0;i<padding;i++){
    const n=i+1000
    put({...unrelated,id:'jc_'+n.toString(16).padStart(24,'0'),url:unrelated.url+'-'+n})
  }
  for(const card of cards)put(card)
  db.prepare('insert into metadata values(?)').run(JSON.stringify(meta))
  db.exec('commit')
  return {db,primary,plan:(readings,withdrawn=[])=>planReconciliation({primary,readings,sourceKey,withdrawn})}
}

test('projection matches the exact public fields and search facts by reference, independent of row order',t=>{
  const r=board('Current',1,3)
  delete r.cards[1].posted_on
  const {db,plan,primary}=fixture(t,r.cards.toReversed())
  const bytes=()=>[primary.catalog,primary.brands].map(file=>readFileSync(file))
  const before=bytes()
  assert.deepEqual(plan([r]),{carry:[],absorbed:[r],conflicts:[]})
  const [card,other]=r.cards
  const changed=patch=>plan([{...r,cards:[{...card,...patch},other]}])
  for(const patch of [
    {title:card.title.toUpperCase()},{locations:card.locations.toReversed()},{locations:[]},
    {posted_on:null},{posted_on:'2026-12-15'},{countries:['JP']},
    {listing:{...card.listing,first_seen_at:'2026-12-17T10:12:35Z'}}
  ]){
    assert.deepEqual(changed(patch),{carry:[],absorbed:[],conflicts:[{key:r.key,reason:'posting-changed'}]})
  }
  // The writer stores seconds and one rendered location string.
  assert.equal(changed({listing:{...card.listing,first_seen_at:'2026-12-17T10:12:34.999Z'},
    locations:[card.locations.join(' · ')]}).absorbed.length,1)
  assert.deepEqual(bytes(),before)
  db.exec('delete from facts where rowid=1')
  assert.equal(plan([r]).conflicts[0].reason,'posting-changed')
})

test('missing product columns or indexes never silently enable identity-only comparisons or table scans',t=>{
  const r=board('Current',1)
  for(const change of ['drop index by_url','drop index by_ref','alter table card drop column title',
    'alter table card drop column posted','drop table facts',
    'drop table brands.logos; create table brands.logos(card,domain,board,label,identity)']){
    const {db,plan}=fixture(t,r.cards)
    db.exec(change)
    assert.throws(()=>plan([r]),/Missing reconciliation index|no such (column|table)/)
  }
})

function counters(t){
  const {prepare,close}=DatabaseSync.prototype
  const queries=new Map(),stats=[]
  t.mock.method(DatabaseSync.prototype,'prepare',function(sql){
    const stmt=prepare.call(this,sql)
    if(/^select /i.test(sql)){
      if(!queries.has(this))queries.set(this,[])
      queries.get(this).push(stmt)
    }
    return stmt
  })
  t.mock.method(DatabaseSync.prototype,'close',function(){
    try{
      for(const stmt of queries.get(this)??[]){
        stats.push({sql:stmt.sourceSQL,scans:stmt.stat('fullscanStep'),runs:stmt.stat('run')})
      }
    }finally{close.call(this)}
  })
  return stats
}

test('actual reference, company, exact URL and tenant range probes take no sequential steps',t=>{
  const r=board('Current',1,3),fresh=board('Fresh',4),gone=board('Former',5)
  const {plan}=fixture(t,r.cards,{padding:8192})
  const stats=counters(t)
  assert.deepEqual(plan([r,fresh],[gone]),{carry:[fresh],absorbed:[r],conflicts:[]})
  for(const pattern of [/p\.ref=\?/,/url=\?/,/url>=\?/,/words match/i]){
    assert.ok(stats.some(q=>pattern.test(q.sql)&&q.runs>0))
  }
  assert.equal(stats.reduce((total,q)=>total+q.scans,0),0)
})

const domain='lotus.test',org=sha('company:'+domain).slice(0,20)
const company={id:org,name:'lotus Labs',slug:'lotus',status:'verified',aliases:[],
  boards:['lever:lotus','lever:lotus-west'],domain,domains:[domain]}
const cities=[[11,'ES','Madrid','Madrid',40.4,-3.7],[22,'PT','Lisbon','Lisbon',38.7,-9.1]]
const previous='2026-12-18T13:00:00Z'

function closed(t,cards,options){
  const {db,primary}=fixture(t,cards,options)
  const root=dirname(primary.catalog)
  primary.cities=join(root,'cities')
  primary.slugs=join(root,'slugs.json')
  writeFileSync(primary.slugs,'[]')
  db.prepare('attach ? as cities').run(primary.cities)
  db.exec(`
    create table cities.info(built);
    create table cities.places(id integer primary key,country,name,region,lat,lon);
    create table cities.links(card,city,primary key(card,city)) without rowid;
    create table brands.companies(id text primary key,slug text unique,record text);
    create index brands.by_identity on logos(identity) where identity is not null;`)
  db.prepare('insert into cities.info values(?)').run(primary.built)
  if(cards.length){
    db.prepare('insert into brands.companies values(?,?,?)').run(org,company.slug,JSON.stringify(company))
    const logo=db.prepare('insert into brands.logos values(?,?,?,?,?)')
    for(const [i,c] of cards.entries()){
      const id=primary.manifest.listed-cards.length+i+1
      logo.run(id,domain,'lever:'+c.source.board,c.employer.name,org)
      if(c.locations.includes('Remote'))continue
      for(const city of cities){
        db.prepare('insert or ignore into cities.places values(?,?,?,?,?,?)').run(...city)
        db.prepare('insert into cities.links values(?,?)').run(id,city[0])
      }
    }
  }
  return {db,primary}
}

async function extend(base,reading,geocode=async()=>[]){
  const root=join(dirname(base.catalog),'editions')
  return joinEdition(base,await makeSnapshot({root,base,reading,geocode}))
}

async function migration(t,{padding=0,group=false}={}){
  const reading=board('lotus',3,1)
  reading.profile.domain=domain
  reading.linked=true
  reading.cards[1].locations=['Remote']
  const old=closed(t,[],{date:previous,padding:3})
  const before=await extend(old.primary,reading,async rows=>cities.map(city=>[rows[0][0],...city]))
  const cards=reading.cards.toReversed()
  if(group)cards.push({...board('lotus-west',8).cards[0],employer:{name:company.name}})
  const {db,primary:after}=closed(t,cards,{padding})
  return {db,input:{before,after,reading,sourceKey}}
}

// Only transport is simulated. Both replicas independently serve the new
// directory, HTML seed and ordinary search, including any unrelated addition.
const versionPath='/map-version.json',path='/map/company/lotus',api='/api/map?org='+org
function replicas(edition,ids=[1,2],override){
  const version=Date.parse(edition.built).toString(36)+'-'+edition.version
  const name=company.name,matches=ids.length
  const row={id:org,name,path,total:matches,markets:2}
  const data={meta:{version},matches,countries:[{code:'ES'},{code:'PT'}],cards:ids.map(id=>({id,org,company:name}))}
  const seed={profile:{...row,version},data}
  const news={version,companies:[{org:'f'.repeat(20),profile:{path:'/map/company/orchid'}}]}
  const index='/map-assets/'+digest(JSON.stringify([row]))+'-companies.json'
  const community=edition.supplement?'/map-assets/'+digest(JSON.stringify(news))+'-community.json':null
  const v={version,companies:index,community},calls=[[],[]]
  const readers=calls.map((log,i)=>url=>{
    log.push(url)
    const custom=i===1&&override?.({url,log,v,data})
    if(custom)return custom
    if(url===versionPath)return Response.json(v)
    if(url===index)return Response.json([row])
    if(url===community)return Response.json(news)
    if(url===path)return new Response('<script type="application/json" id="company-seed">'+
      JSON.stringify(seed)+'</script>',{headers:{'content-type':'text/html'}})
    if(url===api)return Response.json(data)
    throw Error('Unexpected public route')
  })
  return {readers,calls,v,proof:{org,name,matches,countries:2,version,profile:{path,index}}}
}

const places={same:1,unmapped:1,changed:0,missing:0,ambiguous:0,blockers:[],recommendations:[]}

test('absorption uses the current closed profile on both replicas without changing the prior receipt evidence',async t=>{
  const {input}=await migration(t,{padding:8192})
  const {before,after}=input
  const files=[before.primary,before.supplement,after].flatMap(e=>[e.catalog,e.brands,e.cities])
  const stamps=()=>files.map(file=>sha(readFileSync(file)))
  const original=stamps(),saved=structuredClone(input.reading)
  const {readers,proof,calls,v}=replicas(after,[8193,8194])
  const stats=counters(t)
  assert.deepEqual(await proveAbsorption({...input,readers}),{proof,places})
  for(const log of calls)assert.deepEqual(log,[versionPath,v.companies,path,api,versionPath])
  assert.deepEqual(stamps(),original)
  assert.deepEqual(input.reading,saved)
  for(const pattern of [/p\.ref=\?/,/l\.card=\?/,/b\.identity=\?/]){
    assert.ok(stats.some(q=>pattern.test(q.sql)&&q.runs>=1))
  }
  assert.equal(stats.reduce((total,q)=>total+q.scans,0),0)
})

async function handoff(before){
  const root=dirname(before.primary.catalog),rules=join(root,'contracts','03-index')
  mkdirSync(rules,{recursive:true})
  writeFileSync(join(rules,'rules.mjs'),'export const sourceKey='+sourceKey.toString())
  const [reading]=await admittedReadings(before.supplement,root)
  return reading
}

test('a joined target pins the served version and counts the whole reviewed company after handoff',async t=>{
  const {input,db}=await migration(t,{group:true})
  const reading=await handoff(input.before)
  assert.equal(reading.profile.domain,undefined)
  assert.deepEqual(reading.cards,input.reading.cards.toReversed())
  const after=await extend(input.after,board('orchid',7))
  const {readers,calls,v,proof}=replicas(after,[1,2,3])
  assert.notEqual(after.version,after.primary.version)
  assert.deepEqual(await proveAbsorption({...input,reading,after,readers}),{proof,places})
  for(const log of calls)assert.deepEqual(log,[versionPath,v.companies,v.community,path,api,versionPath])
  const stale=replicas(after.primary,[1,2,3])
  assert.equal(await proveAbsorption({...input,reading,after,readers:stale.readers}),null)

  // A consistent but different reviewed owner must not win when the
  // public handoff omitted the original domain.
  db.prepare('update brands.logos set domain=?').run('different.test')
  db.prepare('update brands.companies set record=?').run(JSON.stringify({
    ...company,domain:'different.test',domains:['different.test']
  }))
  await rejectedLocally({...input,reading,after})
})

test('a reference duplicated across the target layers is ambiguous even for unrelated boards',async t=>{
  const {input}=await migration(t)
  const after=await extend(input.after,board('orchid',7))
  const db=new DatabaseSync(after.supplement.catalog)
  try{
    const ref=Buffer.from(input.reading.cards[0].id.slice(3),'hex')
    db.prepare('update posting set ref=?').run(ref)
  }finally{db.close()}
  await rejectedLocally({...input,after})
})

async function rejectedLocally(input,reason){
  const {readers,calls}=replicas(input.after)
  assert.equal(await proveAbsorption({...input,readers}),null,reason)
  assert.deepEqual(calls,[[],[]],reason)
}

test('only a complete reading admitted to the verified append-only edition can be absorbed',async t=>{
  const {input}=await migration(t)
  const {before,reading}=input
  const replaced=structuredClone(before)
  replaced.supplement.manifest.intake.replaces='c'.repeat(24)
  for(const invalid of [
    {before:before.primary},{before:replaced},{sourceKey:undefined},{sourceKey:()=>reading.key+'-other'},
    {reading:{...reading,complete:false}},{reading:{...reading,cards:[]}},
    {reading:{...reading,cards:reading.cards.slice(0,1)}},{reading:{...reading,linked:false}},
    {reading:{...reading,profile:{...reading.profile,domain:'different.test'}}},
    {reading:{...reading,cards:[reading.cards[0],reading.cards[0]]}}
  ])await rejectedLocally({...input,...invalid})

  // Matching the next catalog alone does not establish prior admission.
  const forged=structuredClone(reading)
  forged.cards[0].title='Different title'
  await rejectedLocally({...input,reading:forged,after:closed(t,forged.cards).primary})
  assert.equal(await proveAbsorption(),null)
})

test('same or older editions, carry, partial overlap and conflicting projections cannot prove absorption',async t=>{
  const {input}=await migration(t)
  const {before,reading,after}=input
  const empty=closed(t,[]).primary
  const carried=await extend(empty,reading)
  const older=closed(t,reading.cards,{date:'2026-12-17T13:00:00Z'}).primary
  const partial=closed(t,reading.cards.slice(0,1)).primary
  const extra=closed(t,[...reading.cards,...board('lotus',9).cards]).primary
  for(const target of [before,older,empty,carried,carried.supplement,partial,extra,
    {...after,manifest:{...after.manifest,hash:'d'.repeat(64)}}]){
    await rejectedLocally({...input,after:target})
  }
})

test('projection, reviewed ownership and geography failures stop before any replica read',async t=>{
  const {input}=await migration(t)
  for(const sql of [
    "update card set title='Old title' where rowid=1",
    'update facts set remote=0 where rowid=1',
    'drop index by_ref',
    'update brands.logos set identity=null',
    'delete from brands.companies',
    "update brands.logos set board='lever:other'",
    'delete from cities.links where city=11',
    "update cities.places set country='FR' where id=11",
    'update cities.places set lat=99 where id=11',
    'drop table cities.info'
  ]){
    const {db,primary}=closed(t,input.reading.cards.toReversed())
    db.exec(sql)
    await rejectedLocally({...input,after:primary},sql)
  }
})

test('city recommendations retain the reading order and survive a successful proof',async t=>{
  const {input,db}=await migration(t)
  db.exec("update cities.places set lon=lon+0.01,name='Lisboa' where id=22")
  db.exec('insert into cities.links values(1,11)')
  const {proof,readers}=replicas(input.after)
  assert.deepEqual(await proveAbsorption({...input,readers}),{proof,places:{
    ...places,same:0,unmapped:0,changed:2,recommendations:[
      {index:0,reason:'moved-centre'},{index:0,reason:'renamed-city'},{index:1,reason:'newly-mapped'}
    ]
  }})
})

test('one reader, stale or shifting versions, missing routes and divergent searches leave the proof unconfirmed',async t=>{
  const {input}=await migration(t)
  const {readers}=replicas(input.after)
  for(const pair of [[],[readers[0]],[readers[0],readers[0]]]){
    assert.equal(await proveAbsorption({...input,readers:pair}),null)
  }
  for(const override of [
    ({url,v})=>url===versionPath&&Response.json({...v,version:'old'}),
    ({url,v,log})=>url===versionPath&&log.length>1&&Response.json({...v,version:'new'}),
    ({url,v})=>url===v.companies&&Response.json([]),
    ({url})=>url===path&&new Response(null,{status:404}),
    ({url})=>url===path&&new Response(company.name,{headers:{'content-type':'text/html'}}),
    ({url,data})=>url===api&&Response.json({...data,cards:[]}),
    ({url,data})=>url===api&&Response.json({...data,cards:[{...data.cards[0],id:99}]}),
    ({url})=>{if(url===api)throw Error('Reader unavailable')}
  ]){
    const pair=replicas(input.after,[1,2],override)
    assert.equal(await proveAbsorption({...input,readers:pair.readers}),null)
    assert.ok(pair.calls[1].length)
  }
  // An unsuccessful check must not consume the earlier admission.
  const retry=replicas(input.after)
  assert.deepEqual(await proveAbsorption({...input,readers:retry.readers}),{proof:retry.proof,places})
})

test('cancellation and a changed target during the read cannot release stale evidence',{timeout:2000},async t=>{
  const {input}=await migration(t)
  await rejectedLocally({...input,signal:AbortSignal.abort()})
  const controller=new AbortController()
  const interrupted=replicas(input.after,[1,2],({url})=>{
    if(url===path){
      controller.abort()
      return new Promise(()=>{})
    }
  })
  assert.equal(await proveAbsorption({...input,readers:interrupted.readers,signal:controller.signal}),null)
  assert.equal(interrupted.calls[1].at(-1),path)
  const changed=replicas(input.after,[1,2],({url})=>{
    if(url===api)input.after.version='changed'
  })
  assert.equal(await proveAbsorption({...input,readers:changed.readers}),null)
})
