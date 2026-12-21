// An integration test for the common brand resolver. Every ATS uses the
// same paid endpoint, cache and ledger. All network responses are synthetic.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs'
import {createHash} from 'node:crypto'
import {createCanvas} from '@napi-rs/canvas'
import {candidateDomain,profileAllowance} from '../intake/brand.mjs'
import {companyArtwork} from '../intake/artwork.mjs'
import {reviewedBrands} from '../intake/brand-identity.mjs'
import {supportedBoards} from '../intake/board-work.mjs'
import {asSource} from '../intake/snapshot.mjs'
import {kitReader} from '../intake/company-kit.mjs'
import {openInbox} from '../intake/store.mjs'

const boards={
  ashby:'https://jobs.ashbyhq.com/acme',
  greenhouse:'https://job-boards.greenhouse.io/acme',
  lever:'https://jobs.lever.co/acme',
  personio:'https://acme.jobs.personio.de',
  teamtailor:'https://acme.teamtailor.com',
  recruitee:'https://acme.recruitee.com',
  pinpoint:'https://acme.pinpointhq.com',
  jazzhr:'https://acme.applytojob.com/apply',
  breezy:'https://acme.breezy.hr',
  join:'https://join.com/companies/acme',
  smartrecruiters:'https://careers.smartrecruiters.com/acme',
  workable:'https://apply.workable.com/acme'
}
const core={
  candidate(url){
    const ats=Object.keys(boards).find(a=>boards[a]===url)
    if(ats)return {ats,board:'acme',...['greenhouse','lever'].includes(ats)&&{region:'us'}}
  },
  recognize:url=>Object.values(boards).includes(url)?url:null,
  aggregatorDomains:new Set(['portal.example'])
}
const domain='acme.example',brandName='Acme',signal=new AbortController().signal
function tenant(ats){
  const name=ats==='personio'?'Acme - Careers':'Acme'
  const profile={name,domain:ats==='ashby'?domain:null,id:null,image:null}
  const source=asSource({url:boards[ats],key:ats+':acme',profile,cards:[{id:'one'}]})
  return {source,profile,record:{board:source.url,name,domain,brandName}}
}
function png(w=128,h=128,tint='#509dec'){
  const c=createCanvas(w,h)
  const p=c.getContext('2d')
  p.fillStyle=tint
  p.fillRect(0,0,w,h)
  return c.toBuffer('image/png')
}
const url=name=>({url:'https://img.logo.dev/assets/'+name})
const answer={status:'ready',name:brandName,domain,colors:[{hex:'#509dec'}],description:'We build maps.',
  logo:url('square'),brandmark:url('mark'),social_banners:[url('banner')],socials:{linkedin:'https://www.linkedin.com/company/acme/'}}
function fixture(t,records,overrides={}){
  const dir=mkdtempSync(join(tmpdir(),'brand-inventory-'))
  const file=join(dir,'brands.json')
  const calls=[]
  const kit={allowPaid:true,limit:1,token:'fixture',async request(target,options){
    const u=new URL(target)
    calls.push({url:u,auth:options.headers?.authorization,redirect:options.redirect})
    if(u.hostname==='api.logo.dev')return Response.json({data:{...answer,...overrides}})
    const bytes=u.pathname.endsWith('square')?png():u.pathname.endsWith('banner')?png(800,280):png(440,100)
    return new Response(bytes,{headers:{'content-type':'image/png'}})
  }}
  const approve=rows=>{writeFileSync(file,JSON.stringify(rows));return reviewedBrands(file,core)}
  const reviewed=approve(records)
  const stores=[]
  const open=(options={})=>{
    const db=openInbox(dir,options)
    stores.push(db)
    return db
  }
  t.after(()=>{
    for(const store of stores)store.close()
    rmSync(dir,{recursive:true,force:true})
  })
  const read=source=>{
    const db=new DatabaseSync(join(dir,'inbox.sqlite'),{readOnly:true})
    try{return kitReader(db)(source,name=>'/map-assets/'+name)}
    finally{db.close()}
  }
  return {dir,open,calls,kit,read,approve,reviewed}
}

test('the verified-brand matrix covers every enabled provider',()=>{
  assert.deepEqual(Object.keys(boards).sort(),[...supportedBoards].sort())
})
for(const ats of supportedBoards){
  test(ats+' uses the same verified profile, one reservation and no repeat on restart',async t=>{
    const {source,profile,record}=tenant(ats)
    const {open,kit,reviewed,calls,read}=fixture(t,[record])
    const store=open()
    let chargedAgain=0
    const worker=db=>companyArtwork({store:db,core,kit,reviewed,
      trial:{profile:async()=>profile},brand:{allowPaid:true,limit:1,token:'fixture',request:()=>{chargedAgain++}}})
    const flow=worker(store)
    assert.equal(flow.seed(source,profile),null)
    assert.equal(calls.length,0)
    assert.equal(await flow.repairIcon(source,signal),true)
    assert.equal(calls.length,4)
    assert.equal(calls[0].url.href,'https://api.logo.dev/v2/brands?domain=acme.example&nosubscribe=true')
    assert.equal(calls[0].auth,'Bearer fixture')
    assert.ok(calls.slice(1).every(row=>row.url.hostname==='img.logo.dev'&&!row.auth&&row.redirect==='error'))
    const ready=read(source)
    assert.equal(ready.fields.domain,domain)
    assert.equal(ready.fields.bio,answer.description)
    assert.deepEqual(ready.fields.colors,['#509dec'])
    assert.match(ready.fields.logo,/logo\.webp$/)
    assert.match(ready.fields.banner,/banner\.webp$/)
    assert.match(ready.card.brand.mark,/brandmark\.webp$/)
    assert.equal(ready.card.brand.accent,ready.fields.accent)
    assert.doesNotMatch(JSON.stringify(ready),/fixture|logo\.dev|board:/)
    const reopened=open()
    assert.equal(reopened.hasKit(source),true)
    assert.equal(reopened.reserveKit(domain,200),false)
    await worker(reopened).repairIcon(source,signal)
    assert.equal(calls.length,4)
    assert.equal(chargedAgain,0)
    assert.deepEqual(read(source),ready)
  })
}

test('a change of ATS can reuse a verified kit, never a namesake or an unverified claim',async t=>{
  const first=tenant('personio'),second=tenant('recruitee'),other=tenant('breezy')
  const {open,kit,reviewed,calls,read}=fixture(t,[first.record,second.record])
  const store=open()
  const flow=companyArtwork({store,core,kit,reviewed})
  const get=({source,profile})=>flow.logoFor(source,signal,{profile})
  await get(first)
  const before=read(first.source)
  assert.equal(await get(other),null)
  assert.equal(store.hasKit(other.source),false)
  assert.equal(read(other.source).fields.domain,undefined)
  await get(second)
  assert.equal(calls.length,4)
  assert.equal(store.hasKit(second.source),true)
  assert.deepEqual(read(second.source).fields,before.fields)
  assert.notEqual(read(second.source).card.org,before.card.org)
  assert.deepEqual(store.brand(first.source.brandKey).bytes,store.brand(second.source.brandKey).bytes)
  assert.equal(store.hasKit({...second.source,name:'Namesake'}),false)
  const renamed=read({...second.source,name:'Namesake'})
  assert.match(renamed.fields.logo,/initials.webp$/)
  assert.equal(renamed.fields.bio,'')
  assert.equal(renamed.card.brand.mark,undefined)
  assert.match(read({...first.source,domain:'other.example'}).fields.logo,/initials.webp$/)
  assert.equal(store.hasKit({...second.source,domain:'other.example'}),false)
  assert.equal(store.bindBrand(other.source,domain,'Unrelated').kitOwner,undefined)
  assert.equal(read(other.source).fields.domain,undefined)
})

test('ATS hints require a reciprocal website and exact tenant before a lookup',async t=>{
  const {source,profile}=tenant('teamtailor')
  const {open,kit,calls,read}=fixture(t,[])
  const store=open(),visits=[]
  const art={ats:'teamtailor',board:source.url,website:domain}
  let back=boards.ashby
  const flow=companyArtwork({store,core,kit,network:true,discover:async url=>{
    visits.push(url)
    return {board:back}
  }})
  await flow.logoFor(source,signal,{profile:{...profile,art}})
  assert.equal(calls.length,0)
  assert.equal(store.brandSource(source).domain,null)
  for(const patch of [{website:'acme.jobs.personio.de'},{website:'portal.example'},{ats:'personio'},{board:boards.ashby}]){
    await flow.logoFor(source,signal,{profile:{...profile,art:{...art,...patch}}})
  }
  assert.deepEqual(visits,['https://acme.example/'])
  back=source.url
  await flow.logoFor(source,signal,{profile:{...profile,art}})
  assert.equal(calls.length,4)
  assert.equal(read(source).fields.domain,domain)
  assert.equal(source.domain,null)
  assert.equal(source.linked,false)
})

test('manual identity review is exact and local icon bytes must match the pinned digest',async t=>{
  const {source,profile,record}=tenant('personio')
  const {open,dir,approve,calls}=fixture(t,[])
  const store=open(),bytes=png(128,128,'#ff4400')
  const icon=createHash('sha256').update(bytes).digest('hex')
  const reviewed=approve([{...record,icon}])
  assert.equal(reviewed({...source,name:'Acme'}),null)
  assert.equal(reviewed({...source,domain:'another.example'}),null)
  assert.equal(reviewed({...source,url:boards.ashby}),null)
  writeFileSync(join(dir,icon),png())
  const flow=companyArtwork({store,core,reviewed})
  assert.equal(await flow.logoFor(source,signal,{profile}),null)
  writeFileSync(join(dir,icon),bytes)
  assert.ok(await flow.logoFor(source,signal,{profile}))
  assert.equal(store.brand(source.brandKey).origin,'reviewed')
  assert.equal(calls.length,0)
  for(const patch of [{domain:'acme.jobs.personio.de'},{icon:'../../file'},{board:boards.personio+'/job/42'},{domain:'https://acme.example'}])
    assert.throws(()=>approve([{...record,...patch}]))
  assert.throws(()=>approve([record,record]))
})

const match={object:'search_result',domain,name:brandName,logo_url:'https://img.logo.dev/must-never-be-followed'}
function withSearch(kit,queries,hits=[match]){
  return {...kit,searchLimit:2,async request(url,params){
    const u=new URL(url)
    if(u.pathname!=='/v2/search')return kit.request(url,params)
    queries.push({url:u.href,auth:params.headers?.authorization,redirect:params.redirect,credentials:params.credentials})
    return Response.json({data:hits})
  }}
}

test('domain suggestions require a separately configured allowance, discovery and a brand budget',()=>{
  const config={MAP_INTAKE_BRAND_SEARCH_LIMIT:'10',LOGO_DEV_SECRET_KEY:'fixture',
    MAP_INTAKE_BRAND_CREDITS:'20',MAP_INTAKE_DISCOVERY:'1'}
  assert.equal(profileAllowance(config).searchLimit,10)
  assert.equal(profileAllowance({...config,MAP_INTAKE_BRAND_SEARCH_LIMIT:''}).searchLimit,undefined)
  for(const patch of [{MAP_INTAKE_BRAND_SEARCH_LIMIT:'1.5'},{MAP_INTAKE_DISCOVERY:'0'},
    {MAP_INTAKE_BRAND_CREDITS:'4'},{LOGO_DEV_SECRET_KEY:''}]){
    assert.throws(()=>profileAllowance({...config,...patch}))
  }
})

test('verified public name, unique candidate and independent website all precede the kit lookup',async t=>{
  const {source,profile}=tenant('workable')
  const {open,kit,calls,read}=fixture(t,[])
  const queries=[],websites=[]
  const run=store=>companyArtwork({store,core,network:true,kit:withSearch(kit,queries),
    trial:{profile:async()=>profile},discover:async url=>{
      websites.push(url)
      return {board:source.url}
    }})
  const first=open()
  assert.equal(await run(first).repairIcon(source,signal),true)
  assert.equal(first.hasKit(source),true)
  assert.equal(read(source).fields.domain,domain)
  await run(open()).repairIcon(source,signal)
  assert.deepEqual(queries,[{url:'https://api.logo.dev/v2/search?q=Acme&method=match&limit=5',
    auth:'Bearer fixture',redirect:'error',credentials:'omit'}])
  assert.deepEqual(websites,['https://acme.example/'])
  assert.equal(calls.length,4)
  assert.equal(calls[0].url.pathname,'/v2/brands')
  assert.equal(calls.some(c=>c.url.href===match.logo_url),false)
  assert.equal(first.reserveBrandSearch(tenant('join').source,100,1),false)
})

test('wrong site, inexact matches and duplicate results never buy a kit or repeat after a crash',async t=>{
  for(const hits of [[match],[match,{...match,domain:'other.example'}],[{...match,name:'Acme Logistics'}],
    [{...match,domain:'jobs.lever.co'}],[],[...Array(5).fill(match)]]){
    const {open,kit,calls}=fixture(t,[])
    const {source,profile}=tenant('smartrecruiters')
    const queries=[],websites=[]
    for(let i=0;i<2;i++){
      const store=open()
      const flow=companyArtwork({store,core,network:true,kit:withSearch(kit,queries,hits),
        trial:{profile:async()=>profile},discover:async url=>{websites.push(url);return {board:boards.lever}}})
      await flow.repairIcon(source,signal)
      assert.equal(store.hasKit(source),false)
      assert.equal(store.brand(source.brandKey),null)
    }
    assert.equal(queries.length,1)
    assert.equal(websites.length,hits.length===1&&hits[0]===match?1:0)
    assert.deepEqual(calls,[])
  }
})

test('only a new, checked tenant can use search and the name cannot be a contact or web address',async t=>{
  const {open,kit,calls}=fixture(t,[])
  const {source,profile}=tenant('personio')
  const queries=[],store=open()
  for(const name of ['http://acme.example','firstname@acme.io','Acme +34999999999','Acme\nLLC','test.com',
    'c'.repeat(95),'123','a','Acme <mail>']){
    const result=await candidateDomain(name,{...withSearch(kit,queries),reserve:()=>true})
    assert.equal(result,null)
  }
  for(const patch of [{network:false},{kit},{trial:{profile:async()=>({...profile,name:'Another'})}}]){
    const flow=companyArtwork({store,core,network:true,kit:withSearch(kit,queries),trial:{profile:async()=>profile},...patch})
    await flow.repairIcon(source,signal)
  }
  assert.deepEqual(queries,[])
  assert.deepEqual(calls,[])
  assert.equal(store.reserveBrandSearch(source,1,1),true)
  assert.equal(open().reserveBrandSearch({...source,name:'New name'},10,1),false)
  assert.equal(open().reserveBrandSearch(tenant('join').source,1,1),false)
})

test('an indexing reply stays tied to the same reviewed domain and alias across a restart',async t=>{
  const {source,profile,record}=tenant('personio')
  const {open,kit,reviewed,read,calls}=fixture(t,[record])
  let time=Date.now(),attempts=0
  const publisher=store=>companyArtwork({store,core,reviewed,kit:{...kit,request:async (url,options)=>{
    if(!attempts++)return Response.json({data:{status:'not_indexed'}},{status:202,headers:{'retry-after':'6'}})
    return kit.request(url,options)
  }}})
  const first=open({now:()=>time})
  await publisher(first).logoFor(source,signal,{profile})
  assert.equal(first.hasKit(source),false)
  assert.equal(first.nextKit([source]).wait,6000)
  time+=6001
  const second=open({now:()=>time}),next=second.nextKit([source])
  assert.equal(next.source.brandName,brandName)
  assert.equal(next.source.domain,domain)
  assert.equal(second.nextKit([{...source,name:'New name'}]),null)
  assert.equal(await publisher(second).completeKit(next,signal),true)
  assert.equal(read(source).fields.bio,answer.description)
  assert.equal(calls.length,4)
  assert.equal(await publisher(second).completeKit(next,signal),false)
  assert.equal(second.nextKit([source]),null)
})

test('a later ATS can find an existing kit with both budgets off, only after an exact backlink',async t=>{
  const first=tenant('personio'),next=tenant('pinpoint')
  const {open,kit,reviewed,read,calls}=fixture(t,[first.record])
  const store=open()
  await companyArtwork({store,core,kit,reviewed}).logoFor(first.source,signal,{profile:first.profile})
  let board=boards.ashby
  const domains=[]
  const flow=companyArtwork({store,core,network:true,trial:{profile:async()=>next.profile},
    discover:async url=>{domains.push(url);return {board}}})
  await flow.repairIcon(next.source,signal)
  assert.equal(store.hasKit(next.source),false)
  assert.equal(store.brand(next.source.brandKey),null)
  board=next.source.url
  await flow.repairIcon(next.source,signal)
  assert.equal(store.hasKit(next.source),true)
  assert.deepEqual(read(next.source).fields,read(first.source).fields)
  assert.deepEqual(domains,['https://acme.example/','https://acme.example/'])
  assert.equal(calls.length,4)
})

test('a late kit updates both verified boards and keeps prior image URLs usable',async t=>{
  const first=tenant('personio'),next=tenant('pinpoint')
  const {open,read}=fixture(t,[])
  const store=open()
  const original=store.bindBrand(first.source,domain,brandName)
  const second=store.bindBrand(next.source,domain,brandName)
  const previous={source:'board',bytes:png(96,96,'#775555')}
  const old=store.saveBrand(second.brandKey,previous)
  const icon={source:'logo.dev',bytes:png()}
  assert.equal(store.saveKit(original,{icon,colors:['#509dec'],bio:answer.description}),true)
  const current=store.brand(second.brandKey)
  assert.equal(current.origin,'logo.dev')
  assert.deepEqual(current.bytes,icon.bytes)
  assert.deepEqual(store.image(old),previous.bytes)
  assert.equal(read(next.source).fields.bio,answer.description)
  assert.equal(store.replaceBrand(second.brandKey,previous),old)
  assert.deepEqual(store.image(current.id),icon.bytes)
  assert.equal(store.replaceBrand(second.brandKey,icon),current.id)
  assert.deepEqual(store.image(old),previous.bytes)
})
