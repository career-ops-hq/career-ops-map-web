import test from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import fs from 'node:fs'
import {syncBuiltinESMExports} from 'node:module'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {makeSnapshot} from '../intake/snapshot.mjs'
import {communityHistory,edition,joinEdition,mapEdition,pinCommunity,priorAdditions} from '../map-edition.mjs'

const built='2026-03-01T10:00:00Z'
const baseId='a'.repeat(24)
const version=id=>Date.parse(built).toString(36)+'-r'+id
const ref=n=>n.toString(16).padStart(24,'0')

// Use the real supplement builder, with two official rows and no geocoder.
function fixture(t){
  const dir=fs.mkdtempSync(join(tmpdir(),'release-map-'))
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}))
  const root=join(dir,'private'),reader=join(dir,'reader')
  const primary={id:baseId,version:'r'+baseId,built,manifest:{id:baseId,built,hash:'b'.repeat(64),listed:2},
    catalog:join(dir,'catalog.sqlite'),cities:join(dir,'cities.sqlite'),brands:join(dir,'brands.sqlite'),slugs:join(dir,'slugs.json')}
  const db=new DatabaseSync(primary.catalog)
  try{
    db.prepare('attach ? as brands').run(primary.brands)
    db.prepare('attach ? as cities').run(primary.cities)
    db.exec(`
      create table metadata(json);
      create table card(title,company,location,url,posted);
      create table posting(ref blob not null unique);
      create virtual table words using fts5(title,company,location,tags,content='');
      create table brands.edition(id);
      create table brands.companies(id,slug,record);
      create table cities.info(built);
      create table cities.places(id integer primary key,country,name,region,lat,lon);
      create table cities.links(card,city);
    `)
    db.prepare('insert into metadata values(?)').run(JSON.stringify({
      built,seal:primary.manifest.hash,total:2,unique:2,boards:1,mapped:0,remote:0,dated:0,recent:0
    }))
    db.prepare('insert into brands.edition values(?)').run(primary.id)
    db.prepare('insert into cities.info values(?)').run(built)
    for(const id of [1,2]){
      db.prepare('insert into card values(?,?,?,?,null)').run('Engineer','Base','','https://base.test/'+id)
      db.prepare('insert into posting values(?)').run(Buffer.from(ref(id),'hex'))
    }
  }finally{db.close()}
  fs.writeFileSync(primary.slugs,'[]')
  async function append(base,name,ids,replaces,title='Engineer'){
    const url='https://jobs.ashbyhq.com/'+name
    const cards=ids.map(id=>({id:'jc_'+ref(id),title,url:url+'/'+id,employer:{name},
      locations:[],posted_on:null,listing:{state:'listed',first_seen_at:built}}))
    const reading={url,key:name,profile:{name},cards}
    const part=await makeSnapshot({root,base,reading,replaces,geocode:async()=>[]})
    return joinEdition(primary,part)
  }
  return {primary,root,reader,append}
}

function environment(t,values){
  for(const [key,value] of Object.entries(values)){
    const before=process.env[key]
    t.after(()=>{if(before===undefined)delete process.env[key];else process.env[key]=before})
    if(value===undefined)delete process.env[key]
    else process.env[key]=value
  }
}

test('a pinned replica migrates only signed ancestors within their own posting cutoffs',async t=>{
  const {primary,root,reader,append}=fixture(t)
  const first=await append(primary,'First',[9,4])
  const second=await append(first,'Second',[8])
  const sibling=await append(first,'Sibling',[7])
  const current=await append(second,'Last',[3,6])
  assert.deepEqual(communityHistory(first,root),[])
  const history=communityHistory(current,root)
  assert.deepEqual(history,[{id:second.id,listed:5},{id:first.id,listed:4}])
  assert.deepEqual(priorAdditions(current,root).map(p=>p.id),[second.id,first.id,primary.id])
  // Only the latest supplement is present on the replica.
  fs.cpSync(join(root,current.id),join(reader,current.id),{recursive:true})
  const part=edition(current.id,reader+'/')
  const unpinned=joinEdition(primary,part)
  assert.deepEqual(priorAdditions(unpinned,reader),[primary])
  assert.throws(()=>priorAdditions({...unpinned,release:{history}},reader),/Unpinned/)
  const ui={version:'fixture'}
  environment(t,{MAP_EDITION:primary.id,MAP_SITE_ORIGIN:'https://map.test',MAP_PRIVATE_EDITION_ROOT:undefined})
  const chosen=pinCommunity({primary,part,root:reader,ui,history})
  assert.equal(mapEdition(),chosen)
  assert.equal(chosen.id,part.id)
  assert.deepEqual(chosen.release,{root:reader,ui,history})
  assert.throws(()=>{chosen.release.history[1].listed=7},TypeError)
  history[0].listed=7
  history.pop()
  assert.deepEqual(priorAdditions(chosen,root).map(p=>[p.id,p.manifest.listed]),[
    [second.id,5],[first.id,4],[primary.id,2]
  ])
  assert.throws(()=>pinCommunity({primary,part,root:reader,ui,history:chosen.release.history}),/already selected/)

  // The standalone checkout omits the publication's country CSV. Stub only
  // that reference table while importing the real share-link migration.
  const read=fs.readFileSync
  const stub=t.mock.method(fs,'readFileSync',(path,...args)=>
    path==='data/countries.csv'?'code,lat,lon\nES,0,0\n':read(path,...args))
  syncBuiltinESMExports()
  let catalog
  try{catalog=await import('../catalog.mjs')}
  finally{stub.mock.restore();syncBuiltinESMExports()}
  const migrate=(id,job)=>{
    const url=new URL('https://map.test/?q=engineer&radius=25&v='+version(id))
    if(job!==undefined)url.searchParams.set('job',job)
    catalog.migrateShare(url)
    assert.equal(url.searchParams.get('v'),version(current.id))
    assert.equal(url.searchParams.get('q'),'engineer')
    assert.equal(url.searchParams.get('radius'),'25')
    if(job!==undefined)assert.equal(url.searchParams.get('job'),String(job))
  }
  migrate(primary.id,2)
  migrate(first.id,1)
  migrate(first.id,4)
  migrate(second.id,5)
  migrate(second.id)
  for(const [id,job] of [[primary.id,3],[first.id,5],[second.id,6],[sibling.id,5],[sibling.id,1]])
    assert.throws(()=>migrate(id,job),/Expired snapshot/)
})

test('failed pinning keeps the selection open and public guards remain active',async t=>{
  const api=await import('../map-edition.mjs?public-guards')
  const {primary,root,append}=fixture(t)
  const first=await append(primary,'First',[3])
  const second=await append(first,'Second',[4,5])
  const current=await append(second,'Last',[6])
  const history=communityHistory(current,root)
  const request={primary,part:current.supplement,root,history,ui:null}
  environment(t,{MAP_EDITION:primary.id,MAP_SITE_ORIGIN:'https://map.test',MAP_PRIVATE_EDITION_ROOT:root})
  assert.throws(()=>api.mapEdition(),/Private editions/)
  assert.throws(()=>api.pinCommunity(request),/Private editions/)
  delete process.env.MAP_PRIVATE_EDITION_ROOT
  delete process.env.MAP_EDITION
  assert.throws(()=>api.pinCommunity(request),/official edition/)
  process.env.MAP_EDITION=current.id
  assert.throws(()=>api.pinCommunity(request),/official edition/)
  process.env.MAP_EDITION=primary.id
  const [head,tail]=history
  for(const invalid of [undefined,null,{},[],[head],[tail,head],[head,{...tail,id:head.id}],
    [{...head,id:'f'.repeat(24)},tail],[head,{...tail,id:current.id}],[head,{...tail,id:primary.id}],
    [head,{...tail,id:'../bad'}],[head,{...tail,listed:4}],[head,{...tail,listed:2}],
    [head,{...tail,listed:'3'}],[head,{...tail,other:true}],[head,null]])
    assert.throws(()=>api.pinCommunity({...request,history:invalid}),/history/)
  for(const badRoot of ['relative',root+'/',root+'/..'])
    assert.throws(()=>api.pinCommunity({...request,root:badRoot}),/community edition/)
  assert.throws(()=>api.pinCommunity({...request,part:{...request.part,catalog:first.supplement.catalog}}),/root/)
  const wrong={...primary,manifest:{...primary.manifest,hash:'c'.repeat(64)}}
  assert.throws(()=>api.pinCommunity({...request,primary:wrong}),/original closed edition/)
  const chosen=api.pinCommunity(request)
  assert.equal(chosen.release.ui,null)
  assert.equal(api.mapEdition(),chosen)
})

test('the publisher can pin the first supplement before preparing any UI',async t=>{
  const api=await import('../map-edition.mjs?publisher')
  const {primary,root,append}=fixture(t)
  const first=await append(primary,'First',[3])
  const request={primary,part:first.supplement,root,history:[],ui:null}
  environment(t,{MAP_EDITION:undefined,MAP_SITE_ORIGIN:undefined,MAP_PRIVATE_EDITION_ROOT:root,
    VERCEL:undefined,AWS_LAMBDA_FUNCTION_NAME:undefined})
  for(const key of ['VERCEL','AWS_LAMBDA_FUNCTION_NAME']){
    process.env[key]='test'
    assert.throws(()=>api.mapEdition(),/Private editions/)
    assert.throws(()=>api.pinCommunity(request),/Private editions/)
    delete process.env[key]
  }
  delete process.env.MAP_PRIVATE_EDITION_ROOT
  const selected=api.pinCommunity(request)
  assert.deepEqual(selected.release,{root,history:[],ui:null})
  assert.deepEqual(api.priorAdditions(selected,root),[primary])
  assert.equal(api.mapEdition(),selected)
})

test('publisher rejects a sibling, reordered references, missing parents and broken ranges',async t=>{
  const {primary,root,append}=fixture(t)
  const first=await append(primary,'First',[3,4])
  const sibling=await append(primary,'Sibling',[6,7])
  const current=await append(first,'Next',[5])
  const latest=await append(current,'Last',[8])
  const path=join(root,current.id,'manifest.json')
  const saved=fs.readFileSync(path)
  const changed=JSON.parse(saved)
  changed.intake.previous=sibling.id
  fs.writeFileSync(path,JSON.stringify(changed))
  assert.throws(()=>communityHistory(joinEdition(primary,edition(current.id,root+'/')),root),/lineage/)
  fs.writeFileSync(path,saved)
  const parent=join(root,first.id,'manifest.json')
  const original=fs.readFileSync(parent)
  fs.renameSync(parent,parent+'.missing')
  assert.deepEqual(priorAdditions(current,root),[primary])
  assert.throws(()=>communityHistory(current,root),/Incomplete community history/)
  // Even a chain with the expected number of rows must end at the base.
  const detached=JSON.parse(original)
  detached.intake.previous='f'.repeat(24)
  fs.writeFileSync(parent,JSON.stringify(detached))
  assert.throws(()=>communityHistory(current,root),/Incomplete community history/)
  detached.intake.previous=current.id
  fs.writeFileSync(parent,JSON.stringify(detached))
  assert.throws(()=>communityHistory(current,root),/lineage/)
  assert.throws(()=>priorAdditions(current,root),/lineage/)
  fs.renameSync(parent+'.missing',parent)
  function alter(part,sql){
    const db=new DatabaseSync(part.supplement.catalog)
    try{db.exec(sql)}finally{db.close()}
  }
  // Preserve counts and the set of references while changing the row
  // assigned to each one. Set equality alone would accept the wrong jobs.
  const swap='update posting set rowid=-rowid; update posting set rowid=7+rowid'
  alter(first,swap)
  assert.throws(()=>communityHistory(current,root),/prefix/)
  assert.throws(()=>communityHistory(latest,root),/prefix/)
  alter(first,swap)
  assert.deepEqual(communityHistory(latest,root),[{id:current.id,listed:5},{id:first.id,listed:4}])
  alter(first,'update posting set rowid=6 where rowid=4')
  assert.throws(()=>communityHistory(current,root),/range/)
  alter(first,'update posting set rowid=4 where rowid=6')
  alter(current,"update posting set ref=x'01' where rowid=5")
  assert.throws(()=>communityHistory(current,root),/reference/)
  alter(current,"update posting set ref=x'"+ref(5)+"' where rowid=5")
  alter(current,'delete from card where rowid=5')
  assert.throws(()=>communityHistory(current,root),/range/)
})

test('a refresh separates structural prefixes from the revisions visitors actually saw',async t=>{
  const api=await import('../map-edition.mjs?refreshed')
  const {refreshHistory}=await import('../intake/refresh-history.mjs')
  const {primary,root,reader,append}=fixture(t)
  const first=await append(primary,'First',[9,4])
  const prior=await append(first,'Second',[8])
  const staged=await append(primary,'First',[4,7])
  const replacement=await append(staged,'Second',[8],prior.id)
  const current=await append(replacement,'Third',[10])
  const history=communityHistory(current,root)
  const links=await refreshHistory(current,root)
  assert.deepEqual(history.map(p=>p.id),[replacement.id,staged.id])
  const preview=api.shareAncestors(current,root)
  assert.deepEqual(preview.slice(0,-1).map(({id,targets})=>({id,targets})),
    links.map(({id,targets})=>({id,targets})))
  assert.deepEqual(links,[
    {id:replacement.id,listed:5,targets:[3,4,5]},
    {id:prior.id,listed:5,targets:[0,3,5]},
    {id:first.id,listed:4,targets:[0,3]}
  ])
  environment(t,{MAP_EDITION:primary.id,MAP_SITE_ORIGIN:'https://map.test',MAP_PRIVATE_EDITION_ROOT:undefined})
  fs.cpSync(join(root,current.id),join(reader,current.id),{recursive:true})
  const request={primary,part:edition(current.id,reader+'/'),root:reader,ui:null,history}
  for(const rows of [[],{},links.slice(1),[links[0],links[0]],[{...links[0],listed:6}],
    ...[[3,3,4],[1,4,5],[0,0,7],[3,'4',5],[3,-1,5],[3,4]].map(targets=>[{...links[0],targets}])]){
    assert.throws(()=>api.pinCommunity({...request,links:rows}),/replacement/)
  }
  const chosen=api.pinCommunity({...request,links})
  const past=api.priorAdditions(chosen,reader)
  assert.deepEqual(past.map(p=>p.id),[replacement.id,prior.id,first.id,primary.id])
  assert.throws(()=>{past[1].targets[0]=4},TypeError)
  links[1].targets[0]=4
  assert.deepEqual(past[1].targets,[0,3,5])
  // Appending a source cannot be used to bypass a missing replacement.
  fs.rmSync(join(root,prior.id),{recursive:true})
  await assert.rejects(refreshHistory(current,root),/Incomplete community history/)
})

test('refresh verifies one board even when titles change behind identical counts and first references',async t=>{
  const {refreshHistory}=await import('../intake/refresh-history.mjs')
  const {primary,root,append}=fixture(t)
  const first=await append(primary,'First',[9,4])
  const prior=await append(first,'Second',[8])
  const staged=await append(primary,'First',[9,4],undefined,'Designer')
  const one=await append(staged,'Second',[8],prior.id)
  // Updating the first title leaves all three share links intact.
  assert.deepEqual((await refreshHistory(one,root))[0].targets,[3,4,5])
  const two=await append(staged,'Second',[8],prior.id,'Writer')
  assert.deepEqual(prior.manifest.intake.sources,two.manifest.intake.sources)
  await assert.rejects(refreshHistory(two,root),/Multiple refreshed sources/)
  const mixed=await append(staged,'Second',[8,10],prior.id)
  await assert.rejects(refreshHistory(mixed,root),/Multiple refreshed sources/)
})

test('a new supplement cannot exceed the existing replacement and link repair bound',()=>{
  const primary={id:baseId,built,manifest:{listed:2,hash:'base'}}
  const sources=Array.from({length:25},()=>({n:500}))
  const intake={format:'supplement-v1',base:baseId,joined:'base',sources}
  const part={id:'a',built,manifest:{intake,listed:12502}}
  assert.equal(joinEdition(primary,part).manifest.listed,12502)
  sources.push({n:1})
  part.manifest.listed++
  assert.throws(()=>joinEdition(primary,part))
})
