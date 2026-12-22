import {test} from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {existsSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {pathToFileURL} from 'node:url'
import {indexCards} from '../catalog-rows.mjs'
import {sha} from '../catalog-source.mjs'
import {matching} from '../filters.mjs'
import {joinEdition} from '../map-edition.mjs'
import {buildColumns} from '../search-columns.mjs'
import {geography} from '../search-geography.mjs'
import {boardId,openParts,supplemental} from '../search-parts.mjs'
import {readIds} from '../search-ranking.mjs'
import {profileReceipt,profileSlug} from '../intake/company-kit.mjs'
import {publicBoards} from '../intake/public-boards.mjs'
import {resolveReceiptCompany} from '../intake/receipt-company.mjs'
import {asSource,makeSnapshot} from '../intake/snapshot.mjs'

const built='2026-12-18T12:00:00Z'
const ref=n=>'jc_'+n.toString(16).padStart(24,'0')
const binary=n=>Buffer.from(ref(n).slice(3),'hex')
const board='https://jobs.eu.lever.co/lotus',domain='lotus.test'
const name='Lotus Labs',org=sha('company:'+domain).slice(0,20)
const company={id:org,name,slug:'lotus-labs',status:'verified',aliases:['Lotus Research'],
  boards:['lever:lotus','ashby:lotus-labs'],domain,domains:[domain]}
const card=(n,url,employer,locations)=>({id:ref(n),url,title:'Engineer',employer:{name:employer},
  locations,listing:{state:'listed',first_seen_at:built}})
const current=[
  [card(4,board+'/new',name,['Remote']),'lever:lotus'],
  [card(3,board+'/third',name,['Madrid · Spain','Bogotá · Colombia']),'lever:lotus'],
  [card(1,board+'/first',name,['Madrid · Spain']),'lever:lotus'],
  [card(5,'https://jobs.ashbyhq.com/lotus-labs/extra','Lotus Research',['Paris · France']),'ashby:lotus-labs'],
  [card(6,'https://jobs.lever.co/lotus/other',name,['London · United Kingdom']),'lever:lotus',null]
]
const receipt={board,domain,refs:[ref(1),ref(2),ref(3)]}
const version=part=>Date.parse(built).toString(36)+'-'+part.version
const expected=edition=>({org,name,matches:4,countries:3,profile:{path:'/map/company/lotus-labs'},version:version(edition)})
const resolve=(edition,changes)=>resolveReceiptCompany({edition,...receipt,...changes})
const uri=file=>pathToFileURL(file).href+'?mode=ro'
const digest=part=>[part.catalog,part.brands].map(file=>sha(readFileSync(file)))

function change(part,update){
  const db=new DatabaseSync(part.catalog)
  try{
    db.prepare('ATTACH ? AS brands').run(part.brands)
    update(db)
  }finally{db.close()}
}

// Keep the real sealed schemas, including the partial identity index.
// The order, spelling and number of live cards differ from the receipt.
function closed(t,rows=current,profile=company){
  const dir=mkdtempSync(join(tmpdir(),'receipt company #'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const hash=sha(JSON.stringify(rows)),id=hash.slice(0,24)
  const part={id,built,version:'r'+id,manifest:{id,hash,built,listed:rows.length},
    catalog:join(dir,'catalog.sqlite'),brands:join(dir,'brands.sqlite'),cities:join(dir,'cities.sqlite'),
    slugs:join(dir,'slugs.json')}
  writeFileSync(part.slugs,'[]')
  change(part,db=>{
    db.prepare('ATTACH ? AS cities').run(part.cities)
    db.exec(`
      CREATE TABLE metadata(json);
      CREATE TABLE card(title,company,location,url,posted);
      CREATE INDEX by_url ON card(url);
      CREATE TABLE facts(geo,remote,day,seen);
      CREATE VIRTUAL TABLE words USING fts5(title,company,location,tags,content='');
      CREATE TABLE posting(ref BLOB NOT NULL);
      CREATE UNIQUE INDEX by_ref ON posting(ref);
      CREATE TABLE cities.places(id INTEGER PRIMARY KEY,country,name,region,lat,lon);
      CREATE TABLE cities.links(card,city,PRIMARY KEY(card,city)) WITHOUT ROWID;
      CREATE TABLE brands.edition(id);
      CREATE TABLE brands.companies(id TEXT PRIMARY KEY,slug TEXT UNIQUE,record TEXT);
      CREATE TABLE brands.logos(card INTEGER PRIMARY KEY,domain TEXT,board TEXT,label TEXT,identity TEXT);
      CREATE INDEX brands.by_identity ON logos(identity) WHERE identity IS NOT NULL;
    `)
    db.prepare('INSERT INTO brands.edition VALUES(?)').run(id)
    db.prepare('INSERT INTO brands.companies VALUES(?,?,?)').run(profile.id,profile.slug,JSON.stringify(profile))
    const meta={built,seal:hash,total:0,unique:rows.length,boards:3,remote:0,mapped:0,recent:0,dated:0}
    const put=indexCards(db,meta)
    const insert=db.prepare('INSERT INTO posting(rowid,ref) VALUES(?,?)')
    const bridge=db.prepare('INSERT INTO brands.logos VALUES(?,?,?,?,?)')
    for(const [job,key,owner=profile.id] of rows){
      const row=put(job)
      insert.run(row,Buffer.from(job.id.slice(3),'hex'))
      bridge.run(row,owner?profile.domain:'namesake.test',key,job.employer.name,owner)
    }
    db.prepare('INSERT INTO metadata VALUES(?)').run(JSON.stringify(meta))
  })
  return part
}

// Exercise the actual @org selection and geographic facets independently
// of the receipt SQL. The fixtures have no city links or external geocoder.
function checkSearch(edition,result){
  const db=new DatabaseSync(edition.catalog,{readOnly:true})
  try{
    const meta=openParts(db,edition),extra=supplemental(db)
    db.prepare('ATTACH ? AS brands').run(uri(edition.brands))
    db.prepare('ATTACH ? AS cities').run(uri(edition.cities))
    const base=buildColumns(db,extra?.meta??meta)
    if(extra)extra.db.prepare('ATTACH ? AS cities').run(uri(edition.supplement.cities))
    const columns=extra?buildColumns(extra.db,meta,base):base
    const ids=readIds(db,matching('@'+result.org))
    const map=geography(columns,null,{ES:[40,-3],CO:[4,-74],FR:[49,2],GB:[51,0]})
    const {total,countries}=map.facets({ids})
    assert.deepEqual([result.matches,result.countries],[total,countries.length])
  }finally{supplemental(db)?.db.close();db.close()}
}

function reading(tenant,employer,n){
  const url='https://jobs.ashbyhq.com/'+tenant
  const locations=[['Madrid · Spain','Bogotá · Colombia'],['Remote']]
  const cards=locations.map((places,i)=>({...card(n+i,url+'/post-'+i,employer,places),
    source:{kind:'employer_board',ats:'ashby',board:tenant,posting_id:'post-'+i}}))
  return {url,key:'registry-'+tenant,profile:{name:employer,domain:tenant+'.test'},linked:true,cards}
}

async function composed(t){
  const base=closed(t),root=join(base.catalog,'..','editions'),geocode=async()=>[]
  const other=reading('orchid','Orchid',11),addition=reading('iris','Iris Studio',21)
  const first=await makeSnapshot({root,base,reading:other,geocode})
  const part=await makeSnapshot({root,base:joinEdition(base,first),reading:addition,geocode})
  const input={board:addition.url,domain:addition.profile.domain,refs:[ref(20),ref(22)]}
  return {edition:joinEdition(base,part),addition,input}
}

test('a consolidated receipt follows surviving binary references to the full reviewed profile',t=>{
  const edition=closed(t),before=digest(edition)
  for(const refs of [receipt.refs,[ref(2),ref(3)],[ref(1)]]){
    const result=resolve(edition,{refs,domain:undefined})
    assert.deepEqual(result,expected(edition))
  }
  checkSearch(edition,resolve(edition))
  assert.deepEqual(digest(edition),before)
  assert.equal(resolve(edition,{refs:[ref(2)]}),null)
  assert.equal(resolve(edition,{refs:[ref(5)]}),null,'same org, different board')
  assert.equal(resolve(edition,{refs:[ref(6)]}),null,'same name and tenant in a different region')
  assert.equal(resolve(edition,{refs:[ref(3),ref(6)]}),null,'a valid first hit cannot hide a conflict')
  assert.equal(resolve(edition,{domain:'namesake.test'}),null)
  assert.equal(resolve(edition,{board:'https://jobs.lever.co/lotus'}),null)
})

test('a joined edition serves its own version and agrees with community and company receipts',async t=>{
  const {edition,addition,input}=await composed(t)
  const before=digest(edition.supplement)
  assert.deepEqual(resolve(edition),expected(edition))
  checkSearch(edition,resolve(edition))
  const source=asSource(addition),id=boardId(source),path='/map/company/'+profileSlug(source.name,id)
  const item={id,name:source.name,path,total:2,markets:2,community:true}
  const published=publicBoards({version:version(edition),sources:[source],readings:[addition],profiles:[item]})
  const [row]=JSON.parse(published.bytes).companies
  const result=resolve(edition,input)
  assert.deepEqual(result,{org:row.org,name:row.name,profile:row.profile,matches:row.matches,
    countries:row.countries,version:version(edition)})
  checkSearch(edition,result)
  assert.deepEqual(digest(edition.supplement),before)
  for(const patch of [{refs:[ref(20)]},{refs:[ref(22),ref(11)]},{refs:[ref(22),ref(3)]},{domain:'other.test'}])
    assert.equal(resolve(edition,{...input,...patch}),null)
})

// A reviewed identity can lack a published profile. Only the serving
// directory can confirm the route, so never pass a fallback path through.
function serverView(edition,companies){
  const decorate=profileReceipt(companies,version(edition))
  const byId=new Map(companies.index.map(c=>[c.id,c]))
  return result=>{
    if(!result||result.version!==version(edition))return null
    const {profile,...proof}=result
    const c=byId.get(proof.org)
    if(c?.name!==proof.name||c.markets!==proof.countries)return null
    const view=decorate({state:'ready',...proof})
    return view.profile?.path===profile.path?view:null
  }
}

test('one receipt moves from a tenant to a reviewed identity even without a community dictionary',async t=>{
  const {edition,input,addition}=await composed(t)
  const original={...input,refs:addition.cards.map(c=>c.id)}
  const prior=resolve(edition,original)
  const id=sha('company:'+input.domain).slice(0,20)
  const profile={...company,id,slug:'iris',name:addition.profile.name,domain:input.domain,
    domains:[input.domain],aliases:[],boards:['ashby:iris']}
  const remaining={...addition.cards[1],title:'Senior Engineer',locations:['London · United Kingdom']}
  const next=closed(t,[[remaining,'ashby:iris']],profile)
  assert.notEqual(prior.org,id)
  const result=resolve(next,original)
  assert.deepEqual(result,{org:id,name:profile.name,matches:1,countries:1,
    version:version(next),profile:{path:'/map/company/iris'}})
  checkSearch(next,result)
  const item={id,name:profile.name,path:result.profile.path,total:1,markets:1}
  const present=serverView(next,{index:[item],file:'current-index'})
  assert.equal(present(prior),null)
  assert.equal(present(result).profile.index,'current-index')
  assert.equal(serverView(next,{index:[]})(result),null)
  for(const patch of [{name:'Namesake'},{total:2},{markets:0},{path:prior.profile.path}])
    assert.equal(serverView(next,{index:[{...item,...patch}]})(result),null)
  assert.equal(resolve(next,{...input,refs:[addition.cards[0].id]}),null)
  // A recycled account with a new owner can still print the same title,
  // tenant, reference and display name. The old domain must veto it.
  const other='new-owner.test'
  const changed=closed(t,[[remaining,'ashby:iris']],{...profile,domain:other,domains:[other],
    id:sha('company:'+other).slice(0,20)})
  assert.equal(resolve(changed,original),null)
})

test('regional and legacy links must still prove the exact tenant and a posting',t=>{
  for(const [key,url,posting,other] of [
    ['greenhouse:lotus','https://job-boards.eu.greenhouse.io/lotus',
      'https://boards.eu.greenhouse.io/lotus/jobs/123?source=web','https://job-boards.greenhouse.io/lotus'],
    ['personio:lotus','https://lotus.jobs.personio.com',
      'https://lotus.jobs.personio.com/job/123','https://lotus.jobs.personio.de'],
    ['smartrecruiters:Lotus','https://careers.smartrecruiters.com/Lotus',
      'https://jobs.smartrecruiters.com/Lotus/123-job','https://careers.smartrecruiters.com/Other'],
    ['smartrecruiters:Lotus','https://careers.smartrecruiters.com/Lotus',
      'https://jobs.smartrecruiters.com/Lotus/A123-job','https://careers.smartrecruiters.com/Other']
  ]){
    const part=closed(t,[[card(3,posting,name,['Remote']),key]],{...company,boards:[key]})
    assert.equal(resolve(part,{board:url})?.org,org)
    assert.equal(resolve(part,{board:other}),null)
  }
})

test('an unplaced role counts once and a short Workable URL requires a verified tenant',t=>{
  const url='https://apply.workable.com/lotus'
  const part=closed(t,[[card(3,'https://apply.workable.com/j/C0DE/',name,['Remote']),'workable:lotus']],
    {...company,boards:['workable:lotus']})
  const result=resolve(part,{board:url})
  assert.deepEqual(result,{...expected(part),matches:1,countries:0})
  checkSearch(part,result)
  assert.equal(resolve(part,{board:'https://apply.workable.com/other'}),null)
  assert.equal(resolve(part,{board:'https://apply.workable.com/j/C0DE'}),null)
  change(part,db=>db.exec('UPDATE brands.logos SET identity=NULL'))
  assert.equal(resolve(part,{board:url}),null)
})

test('rejects malformed, unbound or stale input without creating a missing file',t=>{
  const edition=closed(t)
  for(const refs of [undefined,null,[],Array(1),ref(1),[ref(1),ref(1)],[ref(1),'invalid'],
    ['jc_'+'A'.repeat(24)],[ref(3)+'0'],[ref(3),null],Array.from({length:501},(_,i)=>ref(i))])
    assert.equal(resolve(edition,{refs}),null)
  for(const input of [null,{},'https://lotus.test/',board+'/',board+'?test',board+'/first',
    board.replace('https://','http://'),board.replace('https://','https://someone@')])
    assert.equal(resolve(edition,{board:input}),null)
  for(const d of ['','https://lotus.test','www.lotus.test','lever.co',{}])assert.equal(resolve(edition,{domain:d}),null)
  const missing=edition.brands+'.missing'
  for(const patch of [{id:'wrong'},{catalog:missing},{brands:missing},{manifest:null},
    {manifest:{...edition.manifest,hash:'changed'}},{built:'invalid'},{version:''}])
    assert.equal(resolve({...edition,...patch}),null)
  assert(!existsSync(missing))
  assert.equal(resolveReceiptCompany(),null)
  assert.equal(resolveReceiptCompany(null),null)
})

test('conflicting or incomplete ownership cannot fall back to a name or the first hit',t=>{
  for(const update of [
    "UPDATE brands.logos SET board='lever:another' WHERE card=2",
    "UPDATE brands.logos SET identity='cccccccccccccccccccc' WHERE card=2",
    "UPDATE brands.logos SET domain='changed.test' WHERE card=2",
    "UPDATE brands.logos SET label='Other' WHERE card=2",
    "UPDATE card SET url='https://jobs.lever.co/lotus/third' WHERE rowid=2",
    "UPDATE card SET url='https://jobs.eu.lever.co/lotus/' WHERE rowid=2",
    "UPDATE facts SET geo='ZZ' WHERE rowid=2",
    'UPDATE brands.logos SET identity=NULL WHERE card=2',
    'DELETE FROM brands.logos WHERE card=2',
    'DELETE FROM card WHERE rowid=2',
    'DELETE FROM facts WHERE rowid=2',
    'DELETE FROM brands.companies',
    "UPDATE brands.companies SET record=json_set(record,'$.status','pending')",
    "UPDATE brands.companies SET slug='bad/path',record=json_set(record,'$.slug','bad/path')",
    "UPDATE brands.companies SET record='{'",
    'DROP INDEX by_ref',
    'DROP INDEX brands.by_identity',
    'DROP INDEX by_ref; CREATE INDEX other ON posting(ref); INSERT INTO posting SELECT ref FROM posting WHERE rowid=2'
  ]){
    const edition=closed(t)
    change(edition,db=>db.exec(update))
    assert.equal(resolve(edition),null,update)
  }
})

test('rejects an inconsistent supplement, wrong parent or evidence duplicated across parts',async t=>{
  const {edition,input}=await composed(t)
  for(const mutate of [
    e=>e.supplement.manifest.intake.base='wrong',
    e=>e.supplement.manifest.intake.sources[1].brandKey='wrong',
    e=>e.supplement.manifest.intake.sources[1].n++,
    e=>e.supplement.manifest.intake.sources[1].name='Different',
    e=>e.supplement.manifest.intake.sources[0].url=input.board,
    e=>e.supplement.brands=e.primary.brands,
    e=>e.version='old'
  ]){
    const copy=structuredClone(edition)
    mutate(copy)
    assert.equal(resolve(copy,input),null)
  }
  change(edition.primary,db=>db.prepare('UPDATE posting SET ref=? WHERE rowid=1').run(binary(22)))
  assert.equal(resolve(edition,input),null)
})

// Inspect the executed statements on their own connection. SQLite
// finalizes them at close, and index names vary across the two writers.
function counters(t){
  const {prepare,close}=DatabaseSync.prototype
  const statements=new Map(),stats=[]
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
      for(const stmt of statements.get(this)??[])
        stats.push({sql:stmt.sourceSQL,steps:stmt.stat('fullscanStep'),runs:stmt.stat('run')})
      statements.delete(this)
    }finally{close.call(this)}
  })
  return {statements,stats}
}

test('real hits, misses and both ownership projections take zero full-scan steps',async t=>{
  const large=closed(t),{edition,input}=await composed(t)
  change(large,db=>{
    db.exec(`
      BEGIN;
      WITH RECURSIVE seq(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM seq WHERE i<16384)
        INSERT INTO posting(ref) SELECT unhex(printf('%024x',100+i)) FROM seq;
      INSERT INTO card(rowid,title,company,url)
        SELECT rowid,'Engineer','Lotus Labs','https://jobs.lever.co/noise/'||rowid FROM posting WHERE rowid>5;
      INSERT INTO facts(rowid,geo) SELECT rowid,'GB' FROM posting WHERE rowid>5;
      INSERT INTO brands.logos SELECT rowid,'namesake.test','lever:noise','Lotus Labs',NULL FROM posting WHERE rowid>5;
      UPDATE metadata SET json=json_set(json,'$.total',16389);
      COMMIT;
    `)
    large.manifest.listed=16389
  })
  const {stats,statements}=counters(t)
  assert.deepEqual(resolve(large),expected(large))
  assert.equal(resolve(large,{refs:[ref(99999)]}),null)
  assert.deepEqual(resolve(edition),expected(edition))
  assert.equal(resolve(edition,input)?.matches,2)
  assert.equal(statements.size,0)
  const probes=stats.filter(s=>s.sql.includes('p.ref=?'))
  assert.equal(probes.reduce((n,s)=>n+s.runs,0),3+1+2*3+2*2)
  assert(stats.some(s=>s.sql.includes('b.identity=?')&&s.runs))
  assert(stats.some(s=>s.sql.includes('b.card BETWEEN')&&s.runs))
  assert.deepEqual(stats.filter(s=>s.steps!==0),[])
})
