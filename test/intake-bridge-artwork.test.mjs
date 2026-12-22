// Exercise the real Studio claim, inbox, snapshot and recovery path. Only
// registry inputs, the remote lease and the provider are synthetic.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync,StatementSync} from 'node:sqlite'
import {mkdtempSync,mkdirSync,rmSync,writeFileSync,existsSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {dirname,join} from 'node:path'
import {createCanvas} from '@napi-rs/canvas'
import {publishNext} from '../intake/bridge/operate.mjs'
import {digest} from '../intake/bridge/client.mjs'
import {openInbox} from '../intake/store.mjs'
import {asSource} from '../intake/snapshot.mjs'
import {reviewedBrands} from '../intake/brand-identity.mjs'
import {kitReader} from '../intake/company-kit.mjs'

const built='2026-12-18T12:00:00Z'
function company(slug='north',name='North Works',domain=slug+'.example'){
  const url='https://jobs.ashbyhq.com/'+slug
  const source={kind:'employer_board',ats:'ashby',board:slug,posting_id:slug+'-role'}
  const cards=[{id:'jc_'+digest(slug).slice(0,24),title:'Designer',employer:{name},source,
    url:url+'/'+source.posting_id,locations:['Madrid · Spain'],listing:{first_seen_at:built,state:'listed'}}]
  return {url,key:['board','ashby','',slug].join('\n'),profile:{name,domain},cards}
}
const row=company(),board=row.url,domain=row.profile.domain

// A small registry checkout that reads the same cards back from the
// in-memory MCP index and from the sealed on-disk handoff.
function registry(root){
  function put(file,text){
    const path=join(root,file)
    mkdirSync(dirname(path),{recursive:true})
    writeFileSync(path,text)
  }
  put('contracts/03-index/rules.mjs',String.raw`
    export const sourceKey=({ats,board})=>['board',ats,'',board].join('\n')
    export const canonicalJson=JSON.stringify
  `)
  put('catalog/contract-check.mjs','export const checkCard=()=>[]')
  put('catalog/index-writer.mjs',`
    export const prepareIndex=({cards})=>({headerBytes:Buffer.from(JSON.stringify(cards)),sourceFiles:[],shardFiles:[]})
  `)
  put('server/app.mjs',`
    export function createApp({store}){
      return {async fetch(request){
        const {id,params}=await request.json()
        const cards=JSON.parse(await store.get('index.json'))
        const {ids,employers}=params.arguments
        const results=cards.filter(c=>(!ids||ids.includes(c.id))&&(!employers||employers.includes(c.employer.name)))
        return Response.json({id,result:{structuredContent:{total:results.length,results}}})
      }}
    }
  `)
  const vendor='catalog/registry-seed/vendor/career-ops/'
  put(vendor+'seeds/employers-import.mjs',String.raw`
    export const parseBoardUrl=url=>({careers_url:new URL(url).hostname==='jobs.ashbyhq.com'?url:null})
    export function importList(csv){
      const lines=csv.startsWith('url,name\n')?csv.split('\n').slice(1).map(s=>JSON.parse('['+s+']')):[[csv.trim()]]
      return {lines:lines.map(([url,name])=>({ats:'ashby',board:new URL(url).pathname.slice(1),name})),rejected:[]}
    }
  `)
  put(vendor+'lib/ats-board-url.mjs','export const buildBoardUrl=()=>null')
  put(vendor+'seeds/employers-validate.mjs',"export const loadAggregatorDomains=()=>new Set(['portal.example'])")
  put('catalog/adp/source-key.mjs','export const cardAtsByRegistryAts={}')
  put('catalog/stop-list.json','[]')
  put('catalog/registry-seed/gate.mjs','export const leftByOwner=()=>false')
  put('catalog/read-list.mjs',`
    import {sourceKey} from '../contracts/03-index/rules.mjs'
    export const checkStopList=()=>[]
    export const buildReadList=({rows})=>rows.map(r=>({key:sourceKey(r)}))
  `)
}

function closed(directory){
  const hash=digest(built),id=hash.slice(0,24)
  const primary={id,built,version:'r'+id,manifest:{hash,built,listed:0},
    catalog:join(directory,'catalog.sqlite'),cities:join(directory,'cities.sqlite'),
    brands:join(directory,'brands.sqlite'),slugs:join(directory,'slugs.json')}
  const db=new DatabaseSync(primary.catalog)
  try{
    db.prepare('ATTACH ? AS brands').run(primary.brands)
    db.prepare('ATTACH ? AS cities').run(primary.cities)
    db.prepare('ATTACH ? AS sources').run(join(directory,'sources.sqlite'))
    db.exec(`CREATE TABLE metadata(json);
      CREATE TABLE card(title,company,location,url,posted);
      CREATE INDEX by_url ON card(url);
      CREATE TABLE posting(ref BLOB NOT NULL UNIQUE);
      CREATE TABLE facts(geo,remote,day,seen);
      CREATE VIRTUAL TABLE words USING fts5(title,company,location,tags,content='');
      CREATE TABLE cities.places(id INTEGER PRIMARY KEY,country,name,region,lat,lon);
      CREATE TABLE brands.edition(id);
      CREATE TABLE brands.companies(slug);
      CREATE TABLE brands.logos(card INTEGER PRIMARY KEY,domain,board,label,identity);
      CREATE TABLE sources.edition(digest,built);
      CREATE TABLE sources.source(key,url,domain,name,n,ref,uniqueName)`)
    db.prepare('INSERT INTO brands.edition VALUES(?)').run(id)
    db.prepare('INSERT INTO sources.edition VALUES(?,?)').run(hash,built)
    db.prepare('INSERT INTO metadata VALUES(?)').run(JSON.stringify({
      built,seal:hash,total:0,unique:0,boards:0,remote:0,mapped:0,recent:0,dated:0}))
  }finally{db.close()}
  writeFileSync(primary.slugs,'[]')
  return primary
}

function fixture(t){
  const directory=mkdtempSync(join(tmpdir(),'studio-art-'))
  const primary=closed(directory),registryRoot=join(directory,'registry')
  registry(registryRoot)
  const store=openInbox(directory)
  const db=new DatabaseSync(join(directory,'inbox.sqlite'),{readOnly:true})
  const count=table=>db.prepare('SELECT count(*) n FROM '+table).get().n
  const costs=()=>['kit_spend','spend','brand_search','kit_pending'].map(count)
  const calls=[],events=[]
  t.after(()=>{db.close();store.close();rmSync(directory,{recursive:true,force:true})})
  const review=(r,patch={})=>{
    const file=join(directory,'review.json')
    writeFileSync(file,JSON.stringify([{board:r.url,name:r.profile.name,domain:r.profile.domain,...patch}]))
    return reviewedBrands(file,{candidate:url=>({ats:'ashby',board:new URL(url).pathname.slice(1)})})
  }
  async function request(url,options){
    calls.push({url:new URL(url),options})
    events.push('provider')
    return Response.json({data:{status:'ready',name:row.profile.name,domain,colors:[{hex:'#509dec'}]}})
  }
  const artwork={mode:'kit',board,domain,credits:5,token:'synthetic-only',request}
  let version=primary.version
  function publish(r=row,{url=r.url,attempts=1,...options}={}){
    const {key}=r
    store.submit(url,'initial')
    const plan={work:[{key,ids:[digest(url)]}]}
    const approved=new Map([[key,{url,board:r.url}]])
    const search=Object.assign(assert.fail.bind(null,'Unexpected search'),{version:Date.parse(built).toString(36)+'-'+version})
    const cloud=async(op,body)=>{
      if(op==='claim')return {job:{target:digest(key),revision:1,attempts,lease:digest('reservation')}}
      assert.equal(op,'advance')
      events.push(body.state)
      return {ok:true}
    }
    const read=async(requested,candidate,{accept,onProfile})=>{
      events.push('read')
      assert.equal(requested,r.url)
      if(!accept(r.profile))return null
      onProfile(r.profile.name)
      return structuredClone(r)
    }
    const release=async({id,renew})=>{
      await renew()
      events.push('release')
      version='r'+id
      return {id,status:'published'}
    }
    const eligibility={assertCurrent(){},async requireCandidates(){}}
    return publishNext({directory,registryRoot,primary,plan,approved,search,cloud,read,geocode:async()=>[],
      eligibility,release,reviewed:review(row),...options})
  }
  return {directory,store,db,costs,calls,events,artwork,publish,review}
}

test('a reviewed board and the ordinary publisher do not enable paid work by default',async t=>{
  const {publish,costs,events,store}=fixture(t)
  assert.equal((await publish()).state,'publishing')
  assert.deepEqual(costs(),[0,0,0,0])
  assert.equal(store.hasKit(asSource(row)),false)
  assert.deepEqual(events,['checking','read','branding','mapping','indexing','indexing','indexing','release','publishing'])
})

test('one approved five-credit kit is available to the first release and survives recovery',async t=>{
  const {publish,costs,calls,events,store,artwork,directory}=fixture(t)
  assert.equal((await publish(row,{artwork})).state,'publishing')
  assert.equal(calls.length,1)
  assert.equal(calls[0].url.href,'https://api.logo.dev/v2/brands?domain=north.example&nosubscribe=true')
  assert.equal(calls[0].options.redirect,'error')
  assert.equal(calls[0].options.headers.authorization,'Bearer synthetic-only')
  assert.ok(events.indexOf('provider')>events.indexOf('indexing'))
  assert.ok(events.indexOf('provider')<events.indexOf('release'))
  assert.equal(store.hasKit(asSource(row)),true)
  assert.deepEqual(costs(),[1,0,0,0])
  assert.ok(existsSync(join(directory,'trial.json')))
  assert.equal((await publish(row,{artwork,attempts:2})).state,'publishing')
  assert.equal(events.filter(x=>x==='read').length,1)
  assert.equal(calls.length,1)
  assert.deepEqual(costs(),[1,0,0,0])
})

test('a cold release sees a complete local kit and no provider URLs, receipts or credentials',async t=>{
  const {publish,artwork,db,costs}=fixture(t)
  const asset=part=>({url:'https://img.logo.dev/assets/'+part+'?private=fixture'})
  const requests=[]
  const request=async(url,options)=>{
    const u=new URL(url)
    requests.push({url:u,options,costs:costs()})
    if(u.hostname==='api.logo.dev')return Response.json({data:{
      name:row.profile.name,domain,status:'ready',colors:[{hex:'#509dec'}],description:'We make maps.',
      logo:asset('tile'),brandmark:asset('mark'),social_banners:[asset('banner')]}})
    return new Response(png(),{headers:{'content-type':'image/png'}})
  }
  const releases=[]
  const release=async({id,renew})=>{
    await renew()
    releases.push(kitReader(db)(asSource(row),file=>'/map-assets/'+file))
    if(releases.length===1)throw Error('Publisher interrupted')
    return {status:'published',id}
  }
  const options={artwork:{...artwork,request},release}
  await assert.rejects(publish(row,options),/Publisher interrupted/)
  assert.equal((await publish(row,options)).state,'publishing')
  assert.equal(requests.length,4)
  assert.deepEqual(requests[0].costs,[1,0,0,0])
  assert.equal(requests[0].url.pathname,'/v2/brands')
  assert.ok(requests.slice(1).every(({url,options})=>url.origin==='https://img.logo.dev'&&
    options.credentials==='omit'&&options.redirect==='error'&&!options.headers))
  assert.deepEqual(releases[1],releases[0])
  const {fields,card}=releases[0]
  assert.equal(fields.domain,domain)
  assert.equal(fields.bio,'We make maps.')
  assert.deepEqual(fields.colors,['#509dec'])
  assert.equal(fields.logo,'/map-assets/logo.webp')
  assert.equal(fields.banner,'/map-assets/banner.webp')
  assert.equal(card.brand.mark,'/map-assets/brandmark.webp')
  assert.doesNotMatch(JSON.stringify(releases)+db.prepare('SELECT metadata FROM kit').get().metadata,
    /logo\.dev|synthetic-only|private=|ticket|lease|board:/)
  assert.deepEqual(costs(),[1,0,0,0])
})

function png(){
  const image=createCanvas(128,128)
  const paint=image.getContext('2d')
  paint.fillStyle='#3366dd'
  paint.fillRect(0,0,128,128)
  return image.toBuffer('image/png')
}

test('logo mode reserves two credits before I/O, then fetches only the uncredentialed image',async t=>{
  const {publish,costs,store,artwork,db}=fixture(t)
  const requests=[]
  const request=async(url,options)=>{
    requests.push({url:new URL(url),options,costs:costs()})
    return requests.length===1?Response.json({data:{url:'https://img.logo.dev/assets/blue'}}):
      new Response(png(),{headers:{'content-type':'image/png'}})
  }
  const logo={...artwork,mode:'logo',credits:2,request}
  const job=await publish(row,{artwork:logo})
  assert.equal(job.state,'publishing')
  assert.equal(requests.length,2)
  const [lookup,image]=requests
  assert.equal(lookup.url.href,'https://api.logo.dev/v2/brands/logo?domain=north.example')
  assert.equal(lookup.options.headers.authorization,'Bearer synthetic-only')
  assert.deepEqual(lookup.costs,[0,1,0,0])
  assert.equal(image.url.origin,'https://img.logo.dev')
  assert.equal(image.options.headers,undefined)
  assert.equal(image.options.credentials,'omit')
  assert.ok(requests.every(r=>r.options.redirect==='error'))
  const icon=store.brand(asSource(row).brandKey)
  assert.equal(icon.origin,'logo.dev')
  assert.equal(icon.bytes.toString('ascii',8,12),'WEBP')
  assert.equal(store.hasKit(asSource(row)),false)
  assert.equal((await publish(row,{artwork})).state,'publishing')
  assert.deepEqual(costs(),[0,1,0,0])
  assert.doesNotMatch(JSON.stringify(job)+db.prepare('SELECT data FROM lead').get().data,/synthetic-only|api\.logo|img\.logo/)
})

test('the operator must choose exactly one bounded product before claiming work',async t=>{
  const {publish,artwork,events,costs}=fixture(t)
  let claims=0
  const cloud=async()=>{claims++;return {job:null}}
  for(const patch of [
    {mode:'both'},{mode:undefined},{domain:''},{domain:'jobs.ashbyhq.com'},{domain:'www.north.example'},
    {domain:'https://north.example/'},{board:undefined},{credits:-1},{credits:2.5},{credits:Infinity},
    {token:undefined},{request:'untrusted'},{allowPaid:true},{searchLimit:1},{kit:true,logo:true}
  ])await assert.rejects(publish(row,{cloud,artwork:{...artwork,...patch}}),/permission|credential/)
  await assert.rejects(publish(row,{cloud,artwork:Object.create(artwork)}),/permission/)
  assert.equal(claims,0)
  assert.deepEqual(events,[])
  assert.deepEqual(costs(),[0,0,0,0])
})

test('inactive allowances and conflicting permissions never consume a credit',async t=>{
  for(const patch of [
    {credits:0,token:undefined},{credits:4},{mode:'logo',credits:1},
    {domain:'other.example'},{board:company('south').url}
  ]){
    const {publish,artwork,costs,calls}=fixture(t)
    assert.equal((await publish(row,{artwork:{...artwork,...patch}})).state,'publishing')
    assert.deepEqual(costs(),[0,0,0,0])
    assert.equal(calls.length,0)
  }
})

test('a submitted employer link can reach its reviewed board but cannot authorize a purchase',async t=>{
  const {publish,store,costs,artwork,calls}=fixture(t)
  const url='https://north.example/'
  store.submit(url,'initial')
  store.step(store.take(),'review')
  assert.equal(store.revisit(url,board),true)
  assert.equal((await publish(row,{url,artwork})).state,'publishing')
  assert.deepEqual(costs(),[0,0,0,0])
  assert.equal(calls.length,0)
})

test('a matching board, live operator review and consistent ownership are all required',async t=>{
  for(const reason of ['missing','other-name','other-domain','old-binding','conflicting-hint','card-site','aggregator']){
    const {publish,artwork,review,store,costs,calls}=fixture(t)
    const r=structuredClone(row)
    let reviewed=review(row),permission=artwork
    if(reason==='missing')reviewed=undefined
    if(reason==='other-name')reviewed=review(row,{name:'Another Employer'})
    if(reason==='other-domain')reviewed=review(row,{domain:'other.example'})
    if(reason==='old-binding')store.bindBrand({...asSource(row),domain:null},'other.example')
    if(reason==='conflicting-hint'){
      store.bindBrand(asSource(row),domain)
      r.profile.art={board,ats:'ashby',website:'other.example'}
    }
    if(reason==='card-site')r.cards[0].employer.website='https://other.example/'
    if(reason==='aggregator'){
      r.profile.domain='portal.example'
      reviewed=review(r)
      permission={...artwork,domain:r.profile.domain}
    }
    assert.equal((await publish(r,{artwork:permission,reviewed})).state,'publishing',reason)
    assert.deepEqual(costs(),[0,0,0,0],reason)
    assert.equal(calls.length,0,reason)
  }
})

test('a reviewed domain can fill an absent ATS website without any name search or discovery',async t=>{
  const {publish,artwork,review,store,costs,calls}=fixture(t)
  const r=company('north','North Works Europe',null)
  const reviewed=review(r,{domain,brandName:row.profile.name})
  assert.equal((await publish(r,{artwork,reviewed})).state,'publishing')
  assert.equal(store.hasKit(asSource(r)),true)
  assert.deepEqual(costs(),[1,0,0,0])
  assert.deepEqual(calls.map(c=>c.url.pathname),['/v2/brands'])
})

test('empty boards, a different regional key and inconsistent postings cannot buy assets',async t=>{
  for(const reason of ['empty','key','posting','incomplete','unavailable']){
    const {publish,costs,calls,artwork}=fixture(t)
    const r=structuredClone(row)
    if(reason==='empty')r.cards=[]
    if(reason==='key')r.key=['board','ashby','eu','north'].join('\n')
    if(reason==='posting')r.cards[0].source.board='other'
    if(reason==='incomplete')r.complete=false
    const options=reason==='unavailable'?{artwork,read:async()=>null}:{artwork}
    const result=publish(r,options)
    if(reason==='empty'||reason==='unavailable')assert.equal((await result).state,reason==='empty'?'empty':'review')
    else await assert.rejects(result,/processing failed/)
    assert.equal(calls.length,0)
    assert.deepEqual(costs(),[0,0,0,0])
  }
})

test('cumulative credit limits include earlier domains and survive publisher restarts',async t=>{
  for(const [mode,credits,expected] of [['kit',9,[1,0,0,0]],['logo',3,[0,1,0,0]]]){
    const {publish,costs,artwork,calls,review}=fixture(t)
    const second=company('south','South Works')
    const permission={...artwork,mode,credits}
    assert.equal((await publish(row,{artwork:permission})).state,'publishing')
    assert.equal(calls.length,1)
    const next={...permission,board:second.url,domain:second.profile.domain}
    assert.equal((await publish(second,{artwork:next,reviewed:review(second)})).state,'publishing')
    assert.deepEqual(costs(),expected)
    assert.equal(calls.length,1)
  }
})

test('prior reservations deny a second charge even after a failure or a product switch',async t=>{
  for(const prior of ['logo','kit']){
    for(const mode of ['logo','kit']){
      const {publish,store,artwork,calls,costs}=fixture(t)
      assert.equal(prior==='kit'?store.reserveKit(domain,1):store.reserve(domain,1),true)
      const before=costs()
      assert.equal((await publish(row,{artwork:{...artwork,mode,credits:50}})).state,'publishing')
      assert.equal(calls.length,0)
      assert.deepEqual(costs(),before)
    }
  }
})

test('a verified existing kit or logo is reused without a second purchase',async t=>{
  for(const prior of ['kit','logo']){
    const {publish,artwork,store,db,calls,costs}=fixture(t)
    const source=asSource(row)
    if(prior==='kit'){
      const original=asSource(company('original',row.profile.name,domain))
      const owner=store.bindBrand(original,domain,original.name)
      assert.equal(store.saveKit(owner,{bio:'A previously approved profile.'}),true)
    }else{
      store.saveBrand(domain,{bytes:Buffer.from('cached tile'),source:'cache'})
    }
    assert.equal((await publish(row,{artwork:{...artwork,mode:prior}})).state,'publishing')
    if(prior==='kit'){
      const projection=kitReader(db)(source,name=>'/map-assets/'+name)
      assert.equal(projection.fields.bio,'A previously approved profile.')
    }else assert.equal(store.brand(source.brandKey).origin,'cache')
    assert.equal(calls.length,0)
    assert.deepEqual(costs(),[0,0,0,0])
  }
})

test('unavailable, uncertain or mismatched kits leave the jobs publishable without a fallback or retry',async t=>{
  for(const reason of ['timeout','unavailable','indexing','name','domain','empty']){
    const {publish,artwork,costs,events,store,db}=fixture(t)
    const requests=[]
    const request=async url=>{
      requests.push(new URL(url).pathname)
      if(reason==='timeout')throw Error('Private provider error')
      if(reason==='unavailable')return new Response(null,{status:503})
      if(reason==='indexing')return Response.json({data:{status:'not_indexed'}},{status:202,headers:{'retry-after':'10'}})
      return Response.json({data:{status:'ready',name:reason==='name'?'Other':row.profile.name,
        domain:reason==='domain'?'other.example':domain,colors:reason==='empty'?[]:[{hex:'#509dec'}]}})
    }
    const permission={...artwork,request}
    assert.equal((await publish(row,{artwork:permission})).state,'publishing')
    assert.equal((await publish(row,{artwork:permission})).state,'publishing')
    assert.deepEqual(costs(),[1,0,0,0])
    assert.equal(store.hasKit(asSource(row)),false)
    assert.deepEqual(requests,['/v2/brands'])
    assert.equal(events.filter(x=>x==='read').length,1)
    assert.doesNotMatch(db.prepare('SELECT data FROM lead').get().data,/Private provider|synthetic-only/)
  }
})

test('a failed logo request never causes a kit request or a new charge on recovery',async t=>{
  const {publish,artwork,costs,store,calls}=fixture(t)
  const permission={...artwork,mode:'logo',credits:2}
  assert.equal((await publish(row,{artwork:permission})).state,'publishing')
  assert.equal((await publish(row,{artwork})).state,'publishing')
  assert.deepEqual(calls.map(c=>c.url.pathname),['/v2/brands/logo'])
  assert.deepEqual(costs(),[0,1,0,0])
  assert.equal(store.brand(asSource(row).brandKey),null)
})

test('neither a recovered claim nor a sealed delivery without a kit authorizes a first charge',async t=>{
  const {publish,artwork,calls,costs,events}=fixture(t)
  assert.equal((await publish(row,{artwork,attempts:2})).state,'publishing')
  assert.equal((await publish(row,{artwork,attempts:1})).state,'publishing')
  assert.equal(events.filter(x=>x==='read').length,1)
  assert.equal(calls.length,0)
  assert.deepEqual(costs(),[0,0,0,0])
})

test('a lost reservation or policy change at renewal blocks both spending and release',async t=>{
  for(const reason of ['lost','withdrawn']){
    const {publish,artwork,calls,costs,events}=fixture(t)
    let active=true,renewals=0
    const eligibility={assertCurrent(){if(!active)throw Error('Approval withdrawn')},async requireCandidates(){}}
    const cloud=async(op,body)=>{
      if(op==='claim')return {job:{target:digest(row.key),revision:1,attempts:1,lease:digest('reservation')}}
      if(body.state==='indexing'&&++renewals===2){
        if(reason==='lost')return {ok:false}
        active=false
      }
      return {ok:true}
    }
    await assert.rejects(publish(row,{artwork,cloud,eligibility}),reason==='lost'?/reservation/:/withdrawn/)
    assert.equal(calls.length,0)
    assert.deepEqual(costs(),[0,0,0,0])
    assert.equal(events.includes('release'),false)
    assert.equal((await publish(row,{artwork})).state,'publishing')
    assert.equal(calls.length,0)
  }
})

test('cancellation in flight keeps the reservation, discards the response and resumes only publication',async t=>{
  const {publish,artwork,costs,events,store,calls}=fixture(t)
  const stop=new AbortController()
  let cancelled
  const request=async(url,options)=>{
    stop.abort()
    cancelled=options.signal.aborted
    return artwork.request(url,options)
  }
  await assert.rejects(publish(row,{signal:stop.signal,artwork:{...artwork,request}}),{name:'AbortError'})
  assert.equal(cancelled,true)
  assert.equal(events.includes('release'),false)
  assert.equal(store.hasKit(asSource(row)),false)
  assert.deepEqual(costs(),[1,0,0,0])
  assert.equal((await publish(row,{artwork})).state,'publishing')
  assert.equal(calls.length,1)
  assert.equal(events.filter(x=>x==='read').length,1)
})

for(const mode of ['kit','logo']){
  test('a competing reservation before the '+mode+' insert leaves its allowance intact',async t=>{
    const {publish,artwork,store,calls,costs}=fixture(t)
    const {run}=StatementSync.prototype
    const kit=mode==='kit'
    let won
    t.mock.method(StatementSync.prototype,'run',function(...values){
      // The publisher has already checked the other product on its own connection.
      if(this.sourceSQL.includes(kit?'INTO kit_spend':'INTO spend ')){
        won=kit?store.reserve(domain,1):store.reserveKit(domain,1)
      }
      return run.apply(this,values)
    })
    assert.equal((await publish(row,{artwork:{...artwork,mode}})).state,'publishing')
    assert.equal(won,true)
    assert.equal(calls.length,0)
    assert.deepEqual(costs(),kit?[0,1,0,0]:[1,0,0,0])
    assert.equal(store.hasKit(asSource(row)),false)
  })
}

test('a duplicate posting in a prior supplement blocks the new board after identity but before spending',async t=>{
  const {publish,artwork,store,review,costs,calls}=fixture(t)
  assert.equal((await publish()).state,'publishing')
  const second=company('south','South Works')
  second.cards[0].id=row.cards[0].id
  const permission={...artwork,board:second.url,domain:second.profile.domain}
  await assert.rejects(publish(second,{artwork:permission,reviewed:review(second)}),/processing failed/)
  assert.equal(store.brandSource(asSource(second)).brandName,second.profile.name)
  assert.deepEqual(costs(),[0,0,0,0])
  assert.equal(calls.length,0)
})

test('a brand approval withdrawn during renewal cannot be used to charge the fresh lease',async t=>{
  const {publish,artwork,costs,calls,review}=fixture(t)
  let indexing=0,active=true
  const approved=review(row)
  const reviewed=source=>active?approved(source):null
  const cloud=async(op,body)=>{
    if(op==='claim')return {job:{target:digest(row.key),revision:1,attempts:1,lease:digest('reservation')}}
    if(body.state==='indexing'&&++indexing===2)active=false
    return {ok:true}
  }
  assert.equal((await publish(row,{cloud,artwork,reviewed})).state,'publishing')
  assert.equal(active,false)
  assert.equal(calls.length,0)
  assert.deepEqual(costs(),[0,0,0,0])
})

test('the approved lead must still identify the same planned board when the charge is authorized',async t=>{
  for(const phase of ['claim','renewal']){
    const {publish,artwork,costs,calls,store}=fixture(t)
    const url=phase==='claim'?'https://north.example/':board
    const approved=new Map([[row.key,{url,board}]])
    store.submit(board,'initial')
    let indexing=0
    const cloud=async(op,body)=>{
      if(op==='claim'){
        if(phase==='claim')approved.set(row.key,{url:board,board})
        return {job:{target:digest(row.key),revision:1,attempts:1,lease:digest('reservation')}}
      }
      if(phase==='renewal'&&body.state==='indexing'&&++indexing===2)approved.delete(row.key)
      return {ok:true}
    }
    await publish(row,{url,approved,artwork,cloud})
    assert.equal(calls.length,0,phase)
    assert.deepEqual(costs(),[0,0,0,0],phase)
  }
})
