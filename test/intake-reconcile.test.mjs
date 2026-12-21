import {test} from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {mkdtempSync,readFileSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {companyKey} from '../filters.mjs'
import {sha} from '../catalog-source.mjs'
import {planReconciliation} from '../intake/reconcile.mjs'

const sourceKey=s=>['board',s.ats,s.region??'',s.board.toLowerCase()].join('\n')
const reference=n=>'jc_'+n.toString(16).padStart(24,'0')
const identity=sha('company:acme.test').slice(0,20)
const otherIdentity='b'.repeat(20)
function reading(board,ids,{name=board,domain,ats='ashby',region}={}){
  const source={ats,board,...(region?{region}:{})}
  const url=ats==='greenhouse'?`https://job-boards.${region==='eu'?'eu.':''}greenhouse.io/${board}`:
    ats==='smartrecruiters'?`https://careers.smartrecruiters.com/${board}`:
    ats==='workable'?`https://apply.workable.com/${board}`:`https://jobs.ashbyhq.com/${board}`
  const jobs=ats==='smartrecruiters'?url.replace('careers.','jobs.'):url
  const cards=ids.map(n=>({id:reference(n),url:jobs+(ats==='greenhouse'?'/jobs/':ats==='workable'?'/j/':'/')+n,
    source:{...source,posting_id:String(n)},employer:{name},listing:{state:'listed'}}))
  return {key:sourceKey(source),url,profile:{name,...(domain?{domain}:{})},cards}
}
function sandbox(t){
  const dir=mkdtempSync(join(tmpdir(),'reconcile-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const primary={catalog:join(dir,'catalog'),brands:join(dir,'brands'),id:'edition',manifest:{hash:'seal'}}
  const db=new DatabaseSync(primary.catalog)
  db.prepare('attach ? as brands').run(primary.brands)
  db.exec(`create table card(company,url);
    create index by_url on card(url);
    create table posting(ref blob not null);
    create unique index by_ref on posting(ref);
    create virtual table words using fts5(title,company,location,tags,content='',tokenize='unicode61 remove_diacritics 2');
    create table metadata(json); insert into metadata values('{"seal":"seal"}');
    create table brands.logos(card integer primary key,domain text,board text,label text,identity text);
    create index brands.by_identity on logos(identity) where identity is not null;
    create table brands.edition(id); insert into brands.edition values('edition')`)
  t.after(()=>db.close())
  const card=db.prepare('insert into card(company,url) values(?,?)')
  const ref=db.prepare('insert into posting(rowid,ref) values(?,?)')
  const words=db.prepare('insert into words(rowid,tags) values(?,?)')
  const logo=db.prepare('insert into brands.logos values(?,?,?,?,?)')
  function add(c,options={}){
    const name=options.name??c.employer.name
    const id=card.run(name,options.url??c.url).lastInsertRowid
    if(!options.noRef)ref.run(id,Buffer.from((options.ref??c.id).slice(3),'hex'))
    if(!options.noTag)words.run(id,companyKey(name))
    if(options.domain)logo.run(id,options.domain,options.board??c.source.ats+':'+c.source.board,
      options.label??name,options.identity??null)
    return id
  }
  const plan=(readings,withdrawn=[])=>planReconciliation({primary,readings,sourceKey,withdrawn})
  return {primary,db,add,plan}
}
const conflict=(plan,r,reason)=>assert.deepEqual(plan([r]),{carry:[],absorbed:[],conflicts:[{key:r.key,reason}]})

test('complete admission absorbs with the official identity, without requiring the submitted domain or linked flag',t=>{
  const {add,plan,primary}=sandbox(t)
  const branded=reading('Acme',[1,2]),plain=reading('Plain',[3]),unreviewed=reading('Unreviewed',[4],{domain:'unreviewed.test'})
  const fresh=reading('Fresh',[5])
  assert.notEqual(identity,sha(branded.url).slice(0,20))
  // Rowids have changed, as they do on every official rebuild. The stable
  // references still identify the same cards. Official identities are not board IDs.
  add(branded.cards[1],{domain:'acme.test',identity})
  add(plain.cards[0])
  add(branded.cards[0],{domain:'acme.test',identity})
  add(unreviewed.cards[0],{domain:'unreviewed.test'})
  add(reading('Acme-careers',[8],{name:'Acme'}).cards[0],{domain:'acme.test',identity})
  const before=[primary.catalog,primary.brands].map(file=>sha(readFileSync(file)))
  const result=plan([branded,plain,unreviewed,fresh])
  assert.deepEqual(result,{carry:[fresh],absorbed:[branded,plain,unreviewed],conflicts:[]})
  assert.equal(result.absorbed[0],branded)
  assert.deepEqual([primary.catalog,primary.brands].map(file=>sha(readFileSync(file))),before)
})

test('even without projected fields the whole account, including unbranded rows, must match',t=>{
  const {add,plan}=sandbox(t)
  const branded=reading('Acme',[1,3]),plain=reading('Plain',[4])
  const owner={domain:'acme.test',identity}
  for(const card of reading('Acme',[1,2,3]).cards)add(card,owner)
  for(const card of reading('Plain',[4,5]).cards)add(card)
  conflict(plan,branded,'unexpected-posting')
  conflict(plan,plain,'unexpected-posting')
  conflict(plan,{...branded,complete:false},'invalid-reading')
})

test('a reduced identity fixture never certifies content it does not store',t=>{
  const {db,plan,add}=sandbox(t)
  const r=reading('Acme',[1])
  add(r.cards[0])
  assert.deepEqual(plan([r]).absorbed,[r])
  r.cards[0].title='Revised'
  conflict(plan,r,'posting-changed')
  db.exec(`alter table card add column title;
    alter table card add column location;
    alter table card add column posted;
    update card set title='Former',location=''`)
  conflict(plan,r,'posting-changed')
  db.exec("update card set title='Revised'")
  assert.deepEqual(plan([r]).absorbed,[r])
  // Even an otherwise minimal handle must honor a declared product build.
  db.exec(`update metadata set json='{"seal":"seal","built":"2026-12-19T13:00:00Z"}'`)
  assert.throws(()=>plan([r]),/no such table: facts/)
})

test('an additional regional account can share the verified identity and the unqualified brand key',t=>{
  const {add,plan}=sandbox(t)
  const employer={domain:'global.test',identity}
  const regional=(region,id)=>reading('Global',[id],{ats:'greenhouse',region})
  const eu=regional('eu',1),us=regional('us',2)
  add(us.cards[0],employer)
  add(eu.cards[0],employer)
  for(const r of [eu,us])assert.deepEqual(plan([r]),{carry:[],absorbed:[r],conflicts:[]})
  const extra=regional('eu',3).cards[0]
  add(extra,{...employer,url:extra.url.replace('job-boards.','boards.')})
  conflict(plan,eu,'unexpected-posting')
  assert.deepEqual(plan([us]).absorbed,[us])
})

test('a conflicting account label cannot disguise a row as a verified sibling',t=>{
  const {add,plan}=sandbox(t)
  const r=reading('Acme',[1]),peer=reading('Acme-careers',[2],{name:'Acme'})
  const owner={domain:'acme.test',identity}
  add(r.cards[0],owner)
  add(peer.cards[0],{...owner,board:'ashby:Acme'})
  conflict(plan,r,'unexpected-posting')
})

test('a stale row cannot hide behind an old employer label, a missing tag or a global Workable URL',t=>{
  const {add,plan}=sandbox(t)
  const [ashby,greenhouse,smart]=[reading('Acme',[1]),reading('Other',[2],{ats:'greenhouse',region:'eu'}),
    reading('Third',[3],{ats:'smartrecruiters'})]
  for(const r of [ashby,greenhouse,smart])add(r.cards[0])
  add(reading('Acme',[4]).cards[0],{name:'Old label',noTag:true})
  const legacy=reading('Other',[5],{ats:'greenhouse',region:'eu'}).cards[0]
  add(legacy,{name:'Former',url:legacy.url.replace('job-boards.','boards.')})
  add({...smart.cards[0],id:reference(6),url:smart.cards[0].url+'0'},{noTag:true})
  for(const r of [ashby,greenhouse,smart])conflict(plan,r,'unexpected-posting')
  const w=reading('Tenant',[7],{ats:'workable'})
  const owner={domain:'tenant.test',identity}
  w.cards[0].url='https://apply.workable.com/j/7'
  add(w.cards[0],owner)
  add({...w.cards[0],id:reference(8),url:'https://apply.workable.com/j/8'},owner)
  conflict(plan,w,'unexpected-posting')
})

test('a removed board distinguishes a known sibling from an ambiguous global shortcode',t=>{
  const {add,plan}=sandbox(t)
  const retired=reading('Tenant',[1],{ats:'workable'})
  const other=reading('Sibling',[2,3],{ats:'workable',name:'Tenant'})
  const [known,ambiguous]=other.cards
  add({...known,url:'https://apply.workable.com/j/2'},{domain:'tenant.test',identity})
  assert.deepEqual(plan([],[retired]),{carry:[],absorbed:[],conflicts:[]})
  add({...ambiguous,url:'https://apply.workable.com/j/3'})
  assert.deepEqual(plan([],[retired]).conflicts,[{key:retired.key,reason:'withdrawn-posting'}])
})

test('partial admission and collisions in either stable ID or URL are retained for review',t=>{
  const {add,plan}=sandbox(t)
  const r=reading('Acme',[1,2])
  add(r.cards[0])
  conflict(plan,r,'partial-admission')
  const known=reading('Acme',[1])
  conflict(plan,{...known,cards:[{...known.cards[0],url:known.url+'/different'}]},'posting-collision')
  conflict(plan,{...known,cards:[{...known.cards[0],id:reference(3)}]},'posting-collision')
  conflict(plan,reading('Acme',[1],{name:'Another owner'}),'posting-collision')
  add(reading('Other',[4]).cards[0],{url:known.cards[0].url})
  conflict(plan,known,'posting-collision')
  const orphan=reading('Orphan',[5]);add(orphan.cards[0],{noRef:true})
  conflict(plan,orphan,'posting-collision')
})

test('name, tenant, domain and reviewed identity evidence must agree',t=>{
  const {add,plan,db}=sandbox(t)
  const r=reading('Acme',[1,2],{domain:'acme.test'})
  add(r.cards[0],{domain:'acme.test',identity})
  add(r.cards[1],{domain:'acme.test',identity:otherIdentity})
  conflict(plan,r,'unverified-identity')
  db.exec('update brands.logos set identity=null where card=2')
  conflict(plan,r,'unverified-identity')
  db.exec('update brands.logos set identity=null')
  assert.deepEqual(plan([r]).absorbed,[r])
  db.exec("update brands.logos set domain='different.test' where card=2")
  conflict(plan,r,'unverified-identity')
  conflict(plan,{...r,profile:{name:'Acme'}},'unverified-identity')
  db.exec("update brands.logos set domain='acme.test',board='ashby:other' where card=2")
  conflict(plan,r,'source-conflict')
  db.exec("update brands.logos set board='ashby:Acme',label='other' where card=2")
  conflict(plan,r,'source-conflict')
  db.exec("update brands.logos set label='Acme' where card=2")
  add(reading('Other',[3],{name:'ACME'}).cards[0])
  conflict(plan,r,'name-collision')
  conflict(plan,reading('New',[4],{name:'Acme'}),'name-collision')
})

test('source evidence works without logo rows but never guesses from a homonym',t=>{
  const {add,plan}=sandbox(t)
  const a=reading('Acme',[1]),b=reading('Other',[2],{name:'Acme'})
  add(a.cards[0]);add(b.cards[0])
  conflict(plan,a,'name-collision')
  const newName=reading('Acme',[3],{name:'Renamed'})
  conflict(plan,newName,'source-conflict')
  const gh=reading('Global',[4],{ats:'greenhouse',region:'eu'})
  add(gh.cards[0],{url:gh.cards[0].url.replace('job-boards.','boards.')})
  // Same tenant and ID, but the official URL differs: review, do not absorb.
  conflict(plan,gh,'posting-collision')
  conflict(plan,reading('Global',[5],{ats:'greenhouse',region:'eu',name:'Renamed global'}),'source-conflict')
  const missingTag=reading('Missing',[6]);add(missingTag.cards[0],{noTag:true})
  conflict(plan,missingTag,'unverified-identity')
  const workable=reading('Tenant',[7],{ats:'workable'})
  workable.cards[0].url='https://apply.workable.com/j/7'
  add(workable.cards[0])
  assert.deepEqual(plan([workable]).absorbed,[workable])
})

test('malformed inputs and overlapping readings are conflicts without losing independent readings',t=>{
  const {plan}=sandbox(t)
  const r=reading('Acme',[1]),other=reading('Other',[2])
  const malformed=[null,{...r,key:'broken',cards:{}},{...r,cards:[null]},
    {...r,cards:[{...r.cards[0],source:null}]}]
  assert.equal(plan(malformed).conflicts.length,malformed.length)
  conflict(plan,{...r,cards:Array(1)},'invalid-card')
  conflict(plan,{...r,cards:[{...r.cards[0],source:null}]},'invalid-card')
  conflict(plan,{...r,key:'wrong'},'source-conflict')
  conflict(plan,{...r,cards:[{...r.cards[0],source:other.cards[0].source}]},'source-conflict')
  conflict(plan,{...r,cards:[{...r.cards[0],url:other.cards[0].url}]},'source-conflict')
  conflict(plan,{...r,cards:[{...r.cards[0],url:r.url+'/../Other/1'}]},'source-conflict')
  conflict(plan,{...r,cards:[r.cards[0],{...r.cards[0],id:reference(3),url:r.url+'/3'}]},'source-conflict')
  conflict(plan,{...r,cards:[r.cards[0],r.cards[0]]},'duplicate-reading')
  for(const copy of [{...r},{...other,profile:{name:'ACME'}},
    {...other,cards:[{...other.cards[0],id:r.cards[0].id}]},
    {...other,cards:[{...other.cards[0],url:r.cards[0].url}]}]){
    const fresh=reading('Fresh',[3])
    const result=plan([r,copy,fresh])
    assert.deepEqual(result.carry,[fresh])
    assert.deepEqual(result.absorbed,[])
    assert.equal(result.conflicts.length,2)
    assert.ok(result.conflicts.every(c=>c.reason==='duplicate-reading'))
  }
})

test('hundreds of independent employers use indexed references and exact names',t=>{
  const {add,plan,db}=sandbox(t)
  const readings=Array.from({length:300},(_,i)=>reading('Firm'+i,[i*2+1,i*2+2]))
  for(const r of readings.slice(0,200))for(const c of r.cards)add(c)
  assert.deepEqual(plan(readings),{carry:readings.slice(200),absorbed:readings.slice(0,200),conflicts:[]})
  db.exec("update brands.edition set id='wrong'")
  assert.throws(()=>plan(readings),/edition mismatch/)
})
