import test from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {copyFileSync,mkdirSync,mkdtempSync,rmSync,statSync,writeFileSync} from 'node:fs'
import {registerHooks} from 'node:module'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {pathToFileURL} from 'node:url'
import {indexCards} from '../catalog-rows.mjs'
import {sha} from '../catalog-source.mjs'
import {makeSnapshot} from '../intake/snapshot.mjs'
import {edition} from '../map-edition.mjs'
import links from '../public/links.js'

const day=86400,built='2026-03-01T12:00:00.750Z'
const start=Math.floor(Date.parse(built)/1000),end=start+9*day
const iso=seconds=>new Date(seconds*1000).toISOString()
const version=part=>Date.parse(built).toString(36)+'-'+part.version
const madrid=[1,'ES','Madrid','29',40,-3],lisbon=[2,'PT','Lisbon','14',39,-9]
const job=(id,seen,locations=['Madrid · Spain'])=>({
  id:'jc_'+String(id).padStart(24,'0'),url:'https://example.test/jobs/'+id,title:'Data scientist',
  employer:{name:id===1?'Original':'Added'},locations,posted_on:iso(seen).slice(0,10),
  listing:{state:'listed',first_seen_at:iso(seen)}
})

// Workers resolve the primary relative to map-edition.mjs, independently of
// the caller. Give every reader an isolated installation with only test data.
function primaryAt(dir){
  const root=join(dir,'data/editions'),hash=sha(built),id=hash.slice(0,24),folder=join(root,id)
  mkdirSync(folder,{recursive:true})
  mkdirSync(join(dir,'public'))
  mkdirSync(join(dir,'data/geo'))
  for(const name of ['artifacts','catalog','entity-filters','filters','locations','lru','map-cache','map-edition',
    'recommendations','search-columns','search-geography','search-parts','search-ranking','search-results',
    'search-service','search-summary','search-worker','snapshot','data/places']){
    copyFileSync(new URL('../'+name+'.mjs',import.meta.url),join(dir,name+'.mjs'))
  }
  copyFileSync(new URL('../public/links.js',import.meta.url),join(dir,'public/links.js'))
  writeFileSync(join(dir,'data/geo/regions.txt'),'ES.29\tMadrid\n')
  writeFileSync(join(dir,'data/countries.csv'),'code,lat,lon\nES,40,-3\nPT,39,-9\nUS,39,-98\n')
  const db=new DatabaseSync(join(folder,'catalog.sqlite'))
  try{
    db.prepare('attach ? as brands').run(join(folder,'brands.sqlite'))
    db.prepare('attach ? as cities').run(join(folder,'cities.sqlite'))
    db.exec(`
      create table metadata(json);
      create table card(title,company,location,url,posted);
      create table facts(geo text,remote int,day int,seen int);
      create index by_day on facts(day);
      create index by_seen on facts(seen) where seen is not null;
      create virtual table words using fts5(title,company,location,tags,content='');
      create table posting(ref blob not null unique);
      create table cities.info(built);
      create table cities.places(id integer primary key,country,name,region,lat,lon);
      create table cities.links(card,city,primary key(card,city)) without rowid;
      create index cities.by_city on links(city,card);
      create table brands.edition(id);
      create table brands.companies(slug,record);
      create table brands.logos(card integer primary key,domain,board,label,identity);
    `)
    const meta={built,seal:hash,total:0,unique:1,boards:1,mapped:0,remote:0,dated:0,recent:0}
    const card=job(1,start)
    indexCards(db,meta)(card)
    db.prepare('insert into metadata values(?)').run(JSON.stringify(meta))
    db.prepare('insert into posting values(?)').run(Buffer.from(card.id.slice(3),'hex'))
    db.prepare('insert into brands.edition values(?)').run(id)
    db.prepare('insert into cities.info values(?)').run(built)
    db.prepare('insert into cities.places values(?,?,?,?,?,?)').run(...madrid)
    db.exec('insert into cities.links values(1,1)')
  }finally{db.close()}
  const files={},slugs='[[1,"madrid"]]'
  for(const key of ['catalog','cities','brands'])files[key]={bytes:statSync(join(folder,key+'.sqlite')).size}
  writeFileSync(join(folder,'slugs.json'),slugs)
  writeFileSync(join(folder,'manifest.json'),JSON.stringify({schema:1,id,hash,built,listed:1,files,slugs:sha(slugs)}))
  return edition(id,root+'/')
}

// Only the presentation dependencies of server.mjs are synthetic. Keep the
// real API handler, example generator, cache, search pool and worker entry.
let bundle,service,pool
export const loadSite=()=>bundle
export const searchService=(...args)=>pool=service.searchService(...args)
export const compactFor=(...args)=>service.compactFor(...args)
export const site='',api='',policy='',immutable='',publicPage='public',terrainLab=null,departures=null
export const containerOptions=()=>null
export const companyPage=assert.fail,companyDirectory=assert.fail,resolveMap=assert.fail,mapHead=assert.fail,
  homeHead=assert.fail,publicDocuments=assert.fail,companyDocuments=assert.fail,notModified=assert.fail,publicPath=assert.fail

async function fixture(t,{workers=1,lastSeen=end}={}){
  const dir=mkdtempSync(join(tmpdir(),'map-since-')),root=join(dir,'private')
  const cwd=process.cwd(),{env,argv}=process
  t.after(async()=>{
    try{await pool?.close()}
    finally{
      bundle=service=pool=undefined
      process.chdir(cwd)
      process.env=env
      process.argv=argv
      rmSync(dir,{recursive:true,force:true})
    }
  })
  const primary=primaryAt(dir)
  let selected=primary
  if(lastSeen!==null){
    const cards=[job(2,lastSeen+.999,['Madrid · Spain','Lisbon · Portugal','Remote']),
      job(3,lastSeen-day),job(4,lastSeen-7*day,['Lisbon · Portugal'])]
    selected=await makeSnapshot({root,base:primary,
      reading:{url:'https://example.test/board',key:'board',profile:{name:'Added'},cards},
      geocode:async()=>[[2,...madrid],[2,...lisbon],[3,...madrid],[4,...lisbon]]})
  }
  // The catalog pins its working directory and edition on import. Do not
  // inherit a running preview's paths, credentials or command-line flags.
  const pinned=workers>1&&selected!==primary
  process.env={MAP_EDITION:pinned?primary.id:selected.id,MAP_SEARCH_WORKERS:String(workers)}
  process.argv=[process.execPath,'server.mjs','3211','--in-process','--offline-demo']
  const moduleURL=name=>pathToFileURL(join(dir,name+'.mjs')).href
  // Exercise both ways of opening a supplement. The private preview names
  // its directory. A prepared release pins it before loading the catalog
  // and extends the closed projection once before sharing it with workers.
  if(pinned){
    const {pinCommunity}=await import(moduleURL('map-edition'))
    pinCommunity({primary,part:selected,root,ui:{},history:[]})
  }else if(selected!==primary)process.env.MAP_PRIVATE_EDITION_ROOT=root
  const catalog=await import(moduleURL('catalog'))
  const {buildColumns,encodeColumns}=await import(moduleURL('search-columns'))
  if(pinned){
    const db=new DatabaseSync(primary.catalog,{readOnly:true})
    try{
      db.prepare('attach ? as cities').run(pathToFileURL(primary.cities).href+'?mode=ro')
      const base=buildColumns(db,{built,total:primary.manifest.listed,version:version(primary)})
      catalog.installSupplementColumns(encodeColumns(base))
    }finally{db.close()}
  }
  service=await import(moduleURL('search-service'))
  const {snapshot}=await import(moduleURL('snapshot'))
  const {initial,popular}=snapshot()
  const bytes=workers===1?encodeColumns(catalog.searchColumns(),initial['']):null
  bundle={initial,popular,assets:new Map(),logos:{decorate:data=>data},
    indexBytes:bytes?()=>Uint8Array.from(bytes):undefined}
  const server=new URL('../server.mjs',import.meta.url)
  server.searchParams.set('fixture',dir)
  const shell=['./map-bundle.mjs','./site.mjs','./sharing.mjs','./companies.mjs','./single-origin.mjs','./search-service.mjs']
  const hooks=registerHooks({resolve(name,context,next){
    if(context.parentURL===server.href){
      if(name==='./catalog.mjs')return {url:moduleURL('catalog'),shortCircuit:true}
      if(shell.includes(name))return {url:import.meta.url,shortCircuit:true}
    }
    return next(name,context)
  }})
  let serveMap
  try{({serveMap}=await import(server.href))}
  finally{hooks.deregister()}
  async function request(filters,{post=false,status=200}={}){
    const params=new URLSearchParams(filters),input=params.toString()
    const req={method:post?'POST':'GET',url:post?'/api/map':'/api/map?'+input,socket:{remoteAddress:'127.0.0.1'},
      headers:{host:'localhost:3211',origin:'http://localhost:3211','content-type':'application/x-www-form-urlencoded'},
      async *[Symbol.asyncIterator](){yield input}}
    const res={status:200,headers:{},setHeader(k,v){this.headers[k]=v},writeHead(s){this.status=s},end(body){this.body=body}}
    await serveMap(req,res)
    assert.equal(res.status,status)
    if(post||params.has('since')||status!==200)assert.equal(res.headers['Cache-Control'],'no-store')
    return res.body
  }
  const read=async(...args)=>JSON.parse(await request(...args))
  return {catalog,primary,selected,request,read,pool}
}

for(const [workers,mode] of ['no worker','transferred columns','shared columns'].entries()){
  test('the prepared summary, dynamic API and saved searches use one cutoff with '+mode,async t=>{
    const threads=new Set(),observe=worker=>threads.add(worker.threadId)
    process.on('worker',observe)
    t.after(()=>process.off('worker',observe))
    const {catalog,read,request,selected}=await fixture(t,{workers})
    const summary=await read({insights:1})
    assert.equal(summary.built,iso(end))
    assert.deepEqual(summary.periods,[1,2,4])
    assert.deepEqual(summary.series,[0,0,2,2])
    // All four jobs have this word. The query forces a live search even
    // when the unfiltered first-seen summary came from the snapshot.
    assert.deepEqual(await read({q:'scientist',insights:1},{post:true}),summary)
    for(const [i,days] of [1,7,30].entries()){
      const since=Date.parse(summary.built)/1000-days*day
      const [page,count]=await Promise.all([read({since}),read({since,count:1},{post:true})])
      assert.equal(page.matches,summary.periods[i])
      assert.deepEqual(count,{matches:page.matches})
      assert.deepEqual(page.cards.map(c=>c.id),[2,3,4,1].slice(0,page.matches))
      assert.equal(page.meta.asOf,summary.built)
      assert.equal(page.meta.built,built)
      assert.equal(page.meta.version,version(selected))
      assert.equal(page.meta.recent,2)
      assert.equal(Object.hasOwn(page.meta,'seal'),false)
      const direct=catalog.withPostingFacts(catalog.search(new URLSearchParams({since})))
      assert.deepEqual(page,JSON.parse(JSON.stringify(direct)))
    }
    // The lower bound is exclusive. A baseline at the cutoff is valid
    // even though no posting can match beyond it.
    for(const [since,matches] of [[0,4],[start,3],[start+1,3],[end-7*day-1,3],[end-day-1,2],[end-1,1],[end,0]])
      assert.deepEqual(await read({since,count:1}),{matches})
    assert.deepEqual((await read({since:end,insights:1})).periods,[0,0,0])
    await request({since:end+1,count:1},{status:400})
    assert.equal(threads.size,workers)
  })
}

test('cached and concurrent API reads separate baselines, modes, failures and snapshot versions',async t=>{
  const {read,request,primary,selected,pool}=await fixture(t)
  const dispatch=t.mock.method(pool,'run')
  const since=end-day
  const [first,joined]=await Promise.all([request({since,insights:1}),request({insights:1,since})])
  assert.ok(Buffer.isBuffer(first))
  assert.equal(joined,first)
  assert.equal(await request({since,insights:1,snapshot:version(selected)},{post:true}),first)
  assert.equal(dispatch.mock.callCount(),1)
  assert.deepEqual(JSON.parse(first).periods,[1,1,1])
  assert.deepEqual((await read({since:end-7*day,insights:1})).periods,[1,2,2])
  assert.deepEqual((await read({insights:1})).periods,[1,2,4])
  assert.deepEqual(await read({since,count:1}),{matches:1})
  await request({since,insights:1,snapshot:version(primary)},{status:410})
  assert.equal(dispatch.mock.callCount(),3)
  for(const post of [false,true]){
    const body=await request({since:end+1,insights:1},{post,status:400})
    assert.equal(body,'Invalid request')
  }
  assert.equal(await request({since,insights:1}),first)
  assert.equal(dispatch.mock.callCount(),5,'failed reads must not enter the cache')
})

test('filtered summaries, city counts and shared job links retain their dates and identities',async t=>{
  const {catalog,read,request,primary,selected}=await fixture(t,{workers:2})
  const since=end-day,scope={country:'ES',city:1,radius:25,since}
  const page=await read(scope)
  assert.equal(page.matches,1)
  assert.equal(page.local.mapped,1)
  assert.deepEqual(page.countries.map(c=>[c.code,c.n]),[['ES',1],['PT',1]])
  assert.deepEqual(await read({...scope,count:1}),{matches:1})
  assert.deepEqual(await read({country:'ES',city:1,compare:2,since,count:1}),{matches:1})
  const local=await read({...scope,insights:1})
  assert.deepEqual(local.periods,[1,1,1])
  assert.equal(local.built,iso(end))
  const [card]=page.cards
  assert.equal(card.id,2)
  assert.equal(card.firstSeen,'2026-03-10')
  assert.equal(card.posted,'2026-03-10')
  const share=new URL(links.mapPath({...scope,q:''},page,'jobs',card),'https://example.test')
  assert.equal(share.searchParams.get('v'),version(selected))
  assert.equal(share.searchParams.get('since'),String(since))
  assert.equal((await read({...scope,job:card.id,v:version(selected)})).job.id,card.id)
  const wrong=Date.parse(iso(end)).toString(36)+'-'+selected.version
  await request({...scope,job:card.id,v:wrong},{status:400})
  const old=new URL('https://example.test/map?job=1&since='+start+'&v='+version(primary))
  catalog.migrateShare(old)
  assert.equal(old.searchParams.get('v'),version(selected))
  assert.equal(old.searchParams.get('since'),String(start))
  const migrated=await read(old.searchParams)
  assert.equal(migrated.job.id,1)
  assert.equal(migrated.job.firstSeen,'2026-03-01')
})

test('a same-day observation advances the allowed baseline by exactly one whole second',async t=>{
  const {read,request}=await fixture(t,{lastSeen:start+1})
  const summary=await read({since:start,insights:1})
  assert.equal(summary.built,iso(start+1))
  assert.deepEqual(summary.periods,[1,1,1])
  assert.deepEqual(await read({since:start+1,count:1}),{matches:0})
  await request({since:start+.5},{status:400})
  await request({since:start+2},{status:400})
})

test('older additions leave the full build as the upper bound',async t=>{
  const {read,request}=await fixture(t,{lastSeen:start-day})
  assert.equal((await read({insights:1})).built,built)
  assert.deepEqual(await read({since:start,count:1}),{matches:0})
  await request({since:end-day,insights:1},{status:400})
})

test('a closed catalog retains its exact build stamp, integer validation and original upper bound',async t=>{
  const {catalog,primary,read,request}=await fixture(t,{lastSeen:null})
  const page=await read({since:start-1})
  assert.equal(page.matches,1)
  assert.equal(page.meta.version,version(primary))
  assert.equal(page.meta.built,built)
  assert.equal(Object.hasOwn(page.meta,'asOf'),false)
  assert.equal((await read({insights:1})).built,built)
  assert.deepEqual(await read({since:start,count:1}),{matches:0})
  assert.deepEqual((await read({since:start,insights:1})).periods,[0,0,0])
  for(const since of [start+1,end,-1,start-.5,Number.MAX_SAFE_INTEGER+1,'NaN','Infinity']){
    assert.throws(()=>catalog.search(new URLSearchParams({since})),/Invalid catalog baseline/)
    await request({since,count:1},{post:true,status:400})
  }
})
