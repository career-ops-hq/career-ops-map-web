// Exercise the real snapshot, handoff, reconciliation and publisher lock.
// Only the external registry and the geocoder use offline fixtures.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {existsSync,mkdirSync,mkdtempSync,readFileSync,readdirSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {dirname,join} from 'node:path'
import {pathToFileURL} from 'node:url'
import {indexCards} from '../catalog-rows.mjs'
import {sha,sourceKey as mapTuple} from '../catalog-source.mjs'
import {joinEdition} from '../map-edition.mjs'
import {openParts,partsOf,supplemental} from '../search-parts.mjs'
import {makeSnapshot} from '../intake/snapshot.mjs'
import {deliverPart} from '../intake/handoff.mjs'
import {verifiedDelivery} from '../intake/consumer.mjs'
import {activeDelivery,consolidate,stageReadings} from '../intake/consolidate.mjs'
import {inspectIntake} from '../intake/triage.mjs'
import {openInbox} from '../intake/store.mjs'
import {checkAbsorbed} from '../intake/bridge/cutover.mjs'
import {checkRegisteredMcp} from '../intake/bridge/registered.mjs'
import {checkRelease,publishNext} from '../intake/bridge/operate.mjs'
import {resolveReceiptCompany} from '../intake/receipt-company.mjs'
import {digest} from '../artifacts.mjs'
import {readings} from './fixtures/board-readings.mjs'

const built='2026-12-18T15:24:26Z'
const geocode=async()=>[]
const json=file=>JSON.parse(readFileSync(file))

function reading(ats,url,name,jobs){
  const board=new URL(url).pathname.slice(1)
  const cards=jobs.map(([id,posting_id,title,link])=>({
    id:'jc_'+String(id).padStart(24,'0'),url:link,title,employer:{name},
    source:{kind:'employer_board',ats,board,posting_id},locations:['Madrid · Spain'],
    listing:{state:'listed',first_seen_at:built}
  }))
  return {key:['board',ats,'',board].join('\n'),url,profile:{name,domain:board+'.example'},linked:true,cards}
}
// Insertion order differs from both the sorted MCP batch and the new catalog.
const ashby='https://jobs.ashbyhq.com/testworks'
const a=reading('ashby',ashby,'Testworks',[
  [2,'synthetic-2','Analyst',ashby+'/synthetic-2'],[1,'synthetic-1','Designer',ashby+'/synthetic-1']
])
const {workable}=readings
const [job]=JSON.parse(workable.respond('https://apply.workable.com/api/v1/widget/accounts/example-tenant').body).jobs
const b=reading('workable',workable.board,workable.name,[[3,job.shortcode,job.title,job.url]])

// Minimal registry checkout for these two synthetic boards. Read the cards
// back through the MCP store, never from the input array held by the test.
function registry(root){
  function file(name,body){
    const path=join(root,name)
    mkdirSync(dirname(path),{recursive:true})
    writeFileSync(path,body)
  }
  file('contracts/03-index/rules.mjs',String.raw`
    export const sourceKey=({ats,region,board})=>['board',ats,region??'',board.toLowerCase()].join('\n')
    export const canonicalJson=JSON.stringify
  `)
  file('catalog/contract-check.mjs',`
    export const checkCard=card=>/^jc_[a-f0-9]{24}$/.test(card.id)&&card.title?[]:['invalid']
  `)
  file('catalog/index-writer.mjs',`
    export function prepareIndex({cards}){
      return {headerBytes:Buffer.from(JSON.stringify(cards)),sourceFiles:[],shardFiles:[]}
    }
  `)
  file('server/app.mjs',`
    export const changes={}
    export function createApp({store}){
      return {async fetch(request){
        const {id,params}=await request.json()
        const cards=JSON.parse(await store.get('index.json'))
        const {ids,employers}=params.arguments
        let results
        if(params.name==='search_postings')results=cards.filter(c=>!employers||employers.includes(c.employer.name))
        else if(params.name==='get_postings')results=cards.filter(c=>ids.includes(c.id))
        else throw Error('Unexpected MCP tool')
        if(changes[params.name])Object.assign(results[0],changes[params.name])
        return Response.json({id,result:{structuredContent:{total:results.length,results}}})
      }}
    }
  `)
  file('catalog/registry-seed/vendor/career-ops/seeds/employers-import.mjs',String.raw`
    export const parseBoardUrl=url=>({careers_url:['jobs.ashbyhq.com','apply.workable.com'].includes(new URL(url).hostname)?url:null})
    export function importList(csv){
      const entries=csv.startsWith('url,name\n')?csv.split('\n').slice(1).map(line=>JSON.parse('['+line+']')):[[csv.trim()]]
      const lines=entries.map(([url,name])=>{
        const {hostname,pathname}=new URL(url)
        const ats=({'jobs.ashbyhq.com':'ashby','apply.workable.com':'workable'})[hostname]
        return {ats,board:pathname.slice(1),name}
      })
      return {lines,rejected:[]}
    }
  `)
  file('catalog/registry-seed/vendor/career-ops/lib/ats-board-url.mjs','export const buildBoardUrl=()=>null')
  file('catalog/registry-seed/vendor/career-ops/seeds/employers-validate.mjs','export const loadAggregatorDomains=()=>new Set()')
  file('catalog/adp/source-key.mjs','export const cardAtsByRegistryAts={}')
  file('catalog/stop-list.json','[]')
  file('catalog/read-list.mjs',`
    import {sourceKey} from '../contracts/03-index/rules.mjs'
    export const checkStopList=list=>Array.isArray(list)?[]:['invalid']
    // Workable is available only when Map passes its extended allowlist.
    export function buildReadList({rows,readSystems=['ashby']}){
      return rows.filter(r=>readSystems.includes(r.ats)).map(r=>({key:sourceKey(r)}))
    }
  `)
  file('catalog/registry-seed/gate.mjs',`
    export const leftByOwner=(row,owner,leaving)=>leaving.some(e=>e.domain===owner.board_website)
  `)
}

// Same closed SQLite projection as the snapshot tests, with stable references
// and the official ATS:board label used by the ownership check.
function closed(root,date,cards,domain){
  const hash=sha(JSON.stringify([date,cards,domain])),id=hash.slice(0,24),dir=join(root,id)
  mkdirSync(dir)
  const manifest={hash,built:date,listed:cards.length}
  const base={id,built:date,version:'r'+id,manifest,catalog:join(dir,'catalog.sqlite'),cities:join(dir,'cities.sqlite'),
    brands:join(dir,'brands.sqlite'),slugs:join(dir,'slugs.json')}
  const db=new DatabaseSync(base.catalog)
  try{
    db.prepare('attach ? as brands').run(base.brands)
    db.prepare('attach ? as cities').run(base.cities)
    db.exec(`
      create table metadata(json);
      create table card(title,company,location,url,posted);
      create index by_url on card(url);
      create table posting(ref blob not null unique);
      create table facts(geo,remote,day,seen);
      create virtual table words using fts5(title,company,location,tags,content='');
      create table cities.places(id integer primary key,country,name,region,lat,lon);
      create table brands.edition(id);
      create table brands.companies(slug);
      create table brands.logos(card integer primary key,domain,board,label,identity);
    `)
    db.prepare('insert into brands.edition values(?)').run(id)
    const meta={built:date,seal:hash,total:0,unique:cards.length,boards:new Set(cards.map(c=>c.source.board)).size,
      remote:0,mapped:0,recent:0,dated:0}
    const add=indexCards(db,meta)
    for(const card of cards){
      const row=add(card),{ats,board}=card.source
      db.prepare('insert into posting(rowid,ref) values(?,?)').run(row,Buffer.from(card.id.slice(3),'hex'))
      db.prepare('insert into brands.logos values(?,?,?,?,null)').run(row,domain??board+'.example',ats+':'+board,card.employer.name)
    }
    db.prepare('insert into metadata values(?)').run(JSON.stringify(meta))
  }finally{db.close()}
  writeFileSync(base.slugs,'[]')
  return base
}

// Read the actual search projections too. A correct handoff alone cannot
// detect duplicate public rows or a gap at the base/supplement boundary.
function checkCards(edition,expected){
  const db=new DatabaseSync(edition.catalog,{readOnly:true})
  try{
    assert.equal(openParts(db,edition).total,expected.length)
    const rows=partsOf(db).flatMap(part=>{
      const query=part.prepare("select 'jc_'||lower(hex(p.ref)),c.url,c.company,c.title from card c "+
        'left join posting p on p.rowid=c.rowid order by c.rowid')
      query.setReturnArrays(true)
      return query.all()
    })
    assert.deepEqual(rows,expected.map(c=>[c.id,c.url,c.employer.name,c.title]))
  }finally{supplemental(db)?.db.close();db.close()}
}

async function fixture(t,cards=a.cards.toReversed(),domain,[initial,other]=[a,b]){
  const directory=mkdtempSync(join(tmpdir(),'map-consolidate-'))
  t.after(()=>rmSync(directory,{recursive:true,force:true}))
  const registryRoot=join(directory,'registry'),root=join(directory,'editions')
  registry(registryRoot)
  const primary=closed(directory,built,[])
  const target=closed(directory,'2026-12-19T10:00:00Z',cards,domain)
  const first=await makeSnapshot({root,base:primary,reading:initial,geocode})
  const part=await makeSnapshot({root,base:joinEdition(primary,first),reading:other,geocode})
  const options={directory,registryRoot,primary,target,geocode}
  const receipt=await deliverPart({...options,part})
  const pointer=join(directory,'trial.json'),current={base:primary.id,id:part.id}
  writeFileSync(pointer,JSON.stringify(current))
  const apply={...options,apply:true,expected:current.id}
  const history=join(directory,'consolidations',current.id+'-'+target.id+'.json')
  return {options,apply,part,receipt,pointer,current,history}
}

test('a resumed publisher keeps its reservation and checks policy on both sides of the final renewal',async t=>{
  const {options,part,current,pointer}=await fixture(t)
  const plan={work:[{key:a.key,ids:[sha(a.url)]}]}
  const approved=new Map([[a.key,{url:a.url,board:a.url}]])
  const claim={target:sha(a.key),revision:1,attempts:2,lease:sha('reserved')}
  for(const stop of ['before','during','lost','success']){
    const advances=[]
    let active=true,activated=false
    const eligibility={assertCurrent(){if(!active)throw Error('Policy changed')},async requireCandidates(){this.assertCurrent()}}
    const cloud=async(op,body)=>{
      if(op==='claim')return {job:claim}
      assert.equal(op,'advance')
      assert.equal(body.lease,claim.lease)
      advances.push(body.state)
      if(advances.length===2&&stop==='during')active=false
      return {ok:advances.length!==2||stop!=='lost'}
    }
    const release=async({id,renew})=>{
      assert.equal(id,part.id)
      if(stop==='before')active=false
      await renew()
      activated=true
      return {id,status:'published'}
    }
    const next=publishNext({...options,cloud,approved,plan,eligibility,release,
      search:()=>assert.fail('unexpected search'),read:()=>assert.fail('repeated reading')})
    if(stop!=='success')await assert.rejects(next,stop==='lost'?/reservation/:/Policy changed/)
    else assert.equal((await next).state,'publishing')
    assert.equal(activated,stop==='success')
    assert.deepEqual(advances,stop==='before'?['indexing']:stop==='success'?
      ['indexing','indexing','publishing']:['indexing','indexing'])
    assert.deepEqual(json(pointer),current)
  }
})

test('one new directory refreshes the earlier receipt and confirms the new employer together',async t=>{
  const {options,part}=await fixture(t)
  const source=[a,b],edition=joinEdition(options.primary,part)
  const companies=source.map(row=>resolveReceiptCompany({
    edition,board:row.url,refs:row.cards.map(c=>c.id),domain:row.profile.domain}))
  assert.ok(companies.every(Boolean))
  const {version}=companies[0]
  const rows=companies.map(c=>({id:c.org,name:c.name,total:c.matches,markets:c.countries,path:c.profile.path,community:true}))
  const index={version,companies}
  const path=(kind,value)=>'/map-assets/'+digest(JSON.stringify(value))+'-'+kind+'.json'
  const meta={version,companies:path('companies',rows),community:path('community',index)}
  const read=(url,stale=false)=>{
    if(url==='/map-version.json')return Response.json(meta)
    if(url===meta.companies)return Response.json(rows)
    if(url===meta.community)return Response.json(index)
    const row=rows.find(c=>url===c.path||url==='/api/map?org='+c.id)
    assert.ok(row)
    const data={meta:{version},countries:Array.from({length:row.markets},()=>({code:'ES'})),
      matches:row.total,cards:[{id:1,company:row.name,org:row.id}]}
    if(url!==row.path){
      if(stale&&row.id===rows[1].id)data.matches++
      return Response.json(data)
    }
    return new Response('<script type="application/json" id="company-seed">'+
      JSON.stringify({profile:{...row,version},data})+'</script>',{headers:{'content-type':'text/html'}})
  }
  const approved=new Map(source.map(r=>[r.key,{url:r.url,board:r.url}]))
  const eligibility={assertCurrent(){},async requireCandidates(){}}
  const actions=[]
  const cloud=async(op,body)=>{
    if(op==='inspect')return {job:{target:body.target,revision:1,state:body.target===sha(a.key)?'ready':'publishing'}}
    actions.push({op,body})
    return {ok:true}
  }
  const check=(change={})=>checkRelease({...options,cloud,approved,eligibility,
    readers:[url=>read(url),url=>read(url)],...change})
  await assert.rejects(check({approved:new Map([[a.key,{board:a.url}]])}))
  const mixed=await check({readers:[url=>read(url),url=>read(url,true)]})
  assert.deepEqual(mixed,{state:'publishing'})
  assert.equal(actions.length,0)
  const result=await check()
  assert.equal(result.state,'ready')
  assert.equal(result.deliveries.length,2)
  for(const [i,row] of source.entries()){
    const job=actions.find(a=>a.body.target===sha(row.key))
    assert.equal(job.op,i===0?'revalidate':'evidence')
    assert.equal(job.body.proof.profile.index,meta.companies)
    assert.equal(job.body.proof.matches,row.cards.length)
    const {confirmation}=result.deliveries.find(d=>d.proof.org===companies[i].org)
    assert.equal(confirmation.map.verified,row.cards.length)
    assert.equal(confirmation.mcp.status,'pending')
  }
})

test('a registered board can be confirmed in the MCP before or after a separate Map promotion',async t=>{
  const {options,apply,part,pointer,current,history}=await fixture(t,[...a.cards,...b.cards])
  const version=sha('served registry snapshot'),events=[]
  const claim={target:sha(a.key),revision:2,state:'publishing'}
  const cloud=async(op,body)=>{events.push({op,body});return {ok:true}}
  const eligibility={assertCurrent(){},status:async url=>url===a.url?'registered':'review'}
  const metadata={built_at:built,contracts:{index:'2.0',job_card:'1.0'}}
  const readVersion=async()=>({...metadata,digest:version})
  const call=async(tool,args)=>{
    const results=structuredClone(tool==='search_postings'?a.cards:a.cards.filter(c=>args.ids.includes(c.id)))
    return {catalog:metadata,total:results.length,results}
  }
  const check=(change={})=>checkRegisteredMcp({...options,previous:part.id,board:a.url,
    decision:'approved',claim,eligibility,cloud,readVersion,call,...change})
  for(const status of ['candidate','retired','excluded','review'])
    await assert.rejects(check({eligibility:{...eligibility,status:async()=>status}}))
  await assert.rejects(check({claim:{...claim,target:sha(b.key)}}))
  await assert.rejects(check({decision:'review'}))
  assert.deepEqual(await check({call:async(...args)=>{
    const data=await call(...args)
    if(args[0]==='get_postings')data.results.pop()
    return data
  }}),{state:'unconfirmed'})
  let calls=0
  assert.deepEqual(await check({readVersion:async()=>({...metadata,digest:calls++?sha('different'):version})}),
    {state:'unconfirmed'})
  await assert.rejects(check({call:async(...args)=>{
    writeFileSync(pointer,JSON.stringify({...current,id:'0'.repeat(24)}))
    return call(...args)
  }}))
  writeFileSync(pointer,JSON.stringify(current))
  assert.deepEqual(events,[])
  const proof=await check()
  assert.equal(proof.state,'confirmed')
  assert.equal(proof.confirmation.verified,2)
  const event={op:'evidence',body:{target:claim.target,revision:2,destination:'mcp',proof:version}}
  assert.deepEqual(events,[event])
  assert.equal((await consolidate(apply)).status,'applied')
  assert.deepEqual(await check({claim:{...claim,state:'ready'}}),proof)
  assert.deepEqual(events,[event,event])
  const saved=json(history)
  writeFileSync(history,JSON.stringify({...saved,from:{...saved.from,id:'0'.repeat(24)}}))
  await assert.rejects(check())
  assert.equal(events.length,2)
})

test('a saved receipt follows its promoted company across an empty supplement and a restart',async t=>{
  const {options,apply,part,pointer}=await fixture(t,[...a.cards,...b.cards])
  const {target}=options
  const org=sha(a.profile.domain).slice(0,20),slug='testworks',name=a.profile.name,domain=a.profile.domain
  const db=new DatabaseSync(target.catalog)
  try{
    db.prepare('attach ? as brands').run(target.brands)
    db.prepare('attach ? as cities').run(target.cities)
    db.exec(`DROP TABLE brands.companies;
      CREATE TABLE brands.companies(id TEXT PRIMARY KEY,slug TEXT UNIQUE,record TEXT);
      CREATE INDEX brands.by_identity ON logos(identity) WHERE identity IS NOT NULL;
      CREATE TABLE cities.info(built);
      CREATE TABLE cities.links(card,city,PRIMARY KEY(card,city)) WITHOUT ROWID;`)
    db.prepare('insert into cities.info values(?)').run(target.built)
    db.prepare('update brands.logos set identity=? where label=?').run(org,name)
    db.prepare('insert into brands.companies values(?,?,?)').run(org,slug,JSON.stringify({
      id:org,slug,name,domain,domains:[domain],aliases:[],boards:['ashby:testworks'],status:'verified'
    }))
  }finally{db.close()}
  const cut=await consolidate(apply)
  assert.equal(cut.status,'applied')
  assert.deepEqual(cut.next,{base:target.id,id:target.id})
  const version=Date.parse(target.built).toString(36)+'-'+target.version
  const path='/map/company/'+slug
  const row={id:org,name,slug,path,total:2,markets:1}
  const companies='/map-assets/'+digest(JSON.stringify([row]))+'-companies.json'
  const meta={version,companies,community:null}
  const data={meta:{version},countries:[{code:'ES'}],matches:2,cards:[1,2].map(id=>({id,company:name,org}))}
  const seed={profile:{...row,version},data}
  const read=url=>{
    if(url==='/map-version.json')return Response.json(meta)
    if(url===companies)return Response.json([row])
    if(url===path)return new Response('<script type="application/json" id="company-seed">'+
      JSON.stringify(seed)+'</script>',{headers:{'content-type':'text/html'}})
    if(url==='/api/map?org='+org)return Response.json(data)
    throw Error('Unexpected public path')
  }
  const events=[],claim={target:sha(a.key),revision:3,state:'ready'}
  const cloud=async(op,body)=>{events.push({op,body});return {ok:true}}
  const eligibility={assertCurrent(){},status:async url=>url===a.url?'registered':'review'}
  const confirm=(change={})=>checkAbsorbed({...options,board:a.url,previous:part.id,decision:'approved',claim,
    eligibility,readers:[url=>read(url),url=>read(url)],cloud,...change})
  await assert.rejects(confirm({claim:{...claim,target:sha(b.key)}}))
  await assert.rejects(confirm({eligibility:{...eligibility,status:async()=>'retired'}}))
  await assert.rejects(confirm({decision:'review'}))
  const delayed=await confirm({readers:[read,url=>url==='/map-version.json'?Response.json({...meta,version:'old'}):read(url)]})
  assert.equal(delayed.state,'unconfirmed')
  const swapped=readFileSync(pointer)
  await assert.rejects(confirm({readers:[read,url=>{
    if(url===path)writeFileSync(pointer,'{}')
    return read(url)
  }]}))
  writeFileSync(pointer,swapped)
  assert.deepEqual(events,[])
  const result=await confirm()
  assert.equal(result.state,'ready')
  assert.equal(result.confirmation.map.verified,2)
  assert.equal(result.confirmation.mcp.status,'pending')
  const proof={org,name,countries:1,matches:2,version,profile:{path,index:companies}}
  assert.deepEqual(events,[{op:'revalidate',body:{target:claim.target,revision:3,proof}}])
  assert.deepEqual(readFileSync(pointer),swapped)
})

test('a complete A leaves exactly B on the new base and a replay keeps the verified delivery',async t=>{
  const {options,apply,part,receipt,pointer,current,history}=await fixture(t)
  const {directory,target}=options
  const original=readFileSync(pointer),root=join(directory,'editions')
  const before=readdirSync(root).sort()
  const plan=await consolidate(options)
  assert.deepEqual(plan,{from:current,base:target.id,status:'ready',conflicts:[],
    carry:{sources:1,postings:1},absorbed:{sources:1,postings:2}})
  assert.deepEqual(readFileSync(pointer),original)
  assert.deepEqual(readdirSync(root).sort(),before)
  assert(!existsSync(history))
  assert.deepEqual((await activeDelivery(options)).readings,[a,b])
  const result=await consolidate(apply)
  const next=json(pointer)
  assert.equal(next.base,target.id)
  assert.notEqual(next.id,current.id)
  assert.notEqual(next.id,target.id)
  assert.deepEqual(result,{...plan,next,status:'applied'})
  assert.deepEqual(json(history),{...plan,next})
  const reopened={...options,primary:target}
  const delivery=await activeDelivery(reopened)
  assert.deepEqual(delivery.readings,[b])
  checkCards(delivery.joined,[...a.cards.toReversed(),...b.cards])
  assert.equal(delivery.part.manifest.intake.previous,target.id)
  const previous=await verifiedDelivery({...options,part})
  assert.deepEqual(previous.receipt,receipt)
  checkCards(previous.joined,[...a.cards,...b.cards])
  const staged=readdirSync(root).sort()
  await assert.rejects(consolidate(apply),/current closed edition/)
  const again=await consolidate({...reopened,apply:true,expected:next.id})
  assert.equal(again.status,'current')
  assert.deepEqual(again.carry,plan.carry)
  assert.deepEqual(json(pointer),next)
  assert.deepEqual(readdirSync(root).sort(),staged)
  assert.deepEqual(json(history),{...plan,next})
})

const third={...a.cards[0],id:'jc_'+'4'.repeat(24),source:{...a.cards[0].source,posting_id:'extra'},
  url:ashby+'/extra',title:'Developer',locations:['Valencia · Spain'],posted_on:'2026-12-16'}

for(const [reason,cards,domain,field] of [
  ['partial-admission',[a.cards[0]]],
  ['posting-collision',[a.cards[0],{...a.cards[1],url:ashby+'/changed'}]],
  ['posting-changed',[{...a.cards[0],title:'Previous title'},a.cards[1]],null,'title'],
  ['posting-changed',[a.cards[0],{...a.cards[1],locations:['Valencia · Spain']}],null,'location'],
  ['posting-changed',[{...a.cards[0],posted_on:'2026-12-17'},a.cards[1]],null,'posting date'],
  ['unexpected-posting',[...a.cards,third]],
  ['unverified-identity',a.cards,'another-owner.example']
]){
  test((field??reason)+' blocks the entire promotion even though B could be carried',async t=>{
    const {options,apply,current,pointer,history}=await fixture(t,cards,domain)
    const before=readFileSync(pointer)
    const plan=await consolidate(options)
    assert.deepEqual(plan,{from:current,base:options.target.id,status:'blocked',conflicts:[reason],
      carry:{sources:1,postings:1},absorbed:{sources:0,postings:0}})
    assert.deepEqual(await consolidate(apply),plan)
    assert.deepEqual(readFileSync(pointer),before)
    assert(!existsSync(history))
    assert.deepEqual((await activeDelivery(options)).readings,[a,b])
  })
}

test('full absorption retains the prior handoff and independent queued and review leads',async t=>{
  const {options,apply,part,receipt,pointer,history}=await fixture(t,[...b.cards,...a.cards])
  const {directory,primary,target}=options
  const inbox=openInbox(directory)
  let review,queued
  try{
    const {ticket}=inbox.submit(a.url,primary.id)
    inbox.step(inbox.take(),'review',{reason:'unsupported'})
    review=inbox.status(ticket)
    queued=inbox.submit('https://example.org/careers',primary.id)
  }finally{inbox.close()}
  const before=readdirSync(join(directory,'editions')).sort()
  const result=await consolidate(apply)
  const next={id:target.id,base:target.id}
  assert.equal(result.status,'applied')
  assert.deepEqual(result.absorbed,{sources:2,postings:3})
  assert.deepEqual(result.carry,{sources:0,postings:0})
  assert.deepEqual(json(pointer),next)
  assert.deepEqual(json(history).next,next)
  assert.deepEqual(readdirSync(join(directory,'editions')).sort(),before)
  assert.deepEqual((await verifiedDelivery({...options,part})).receipt,receipt)
  checkCards(target,[...b.cards,...a.cards])
  const reopened={...options,primary:target}
  assert.deepEqual(await activeDelivery(reopened),{current:next,readings:[]})
  assert.equal((await consolidate({...reopened,apply:true,expected:next.id})).status,'current')
  const restored=openInbox(directory)
  try{
    assert.deepEqual(restored.status(review.ticket),review)
    assert.deepEqual(restored.status(queued.ticket),queued)
    assert.equal(restored.take().ticket,queued.ticket)
    assert.equal(restored.take(),null)
  }finally{restored.close()}
})

test('stale approvals and simultaneous publishers cannot replace the checked edition',async t=>{
  const {options,apply,current,pointer,history}=await fixture(t)
  await assert.rejects(consolidate({...apply,expected:current.base}),/Preview the current edition/)
  await assert.rejects(consolidate({...apply,primary:options.target,target:options.primary}),/newer closed edition/)
  let competing=false
  const result=await consolidate({...apply,async geocode(){
    competing=true
    await assert.rejects(consolidate(apply),/publisher already owns/)
    assert.deepEqual(json(pointer),current)
    assert(!existsSync(history))
    return []
  }})
  assert(competing)
  assert.equal(result.status,'applied')
  assert.deepEqual(json(pointer),result.next)
})

test('a pointer replaced outside the lock during staging invalidates the plan',async t=>{
  const {options,apply,current,pointer,history}=await fixture(t)
  const rollback={id:current.base,base:current.base}
  await assert.rejects(consolidate({...apply,async geocode(){
    writeFileSync(pointer,JSON.stringify(rollback))
    return []
  }}),/Active edition changed/)
  assert.deepEqual(json(pointer),rollback)
  assert(!existsSync(history))
  assert.deepEqual(await activeDelivery(options),{current:rollback,readings:[]})
})

test('a withdrawal during staging blocks promotion of an otherwise supported Workable board',async t=>{
  const {options,apply,current,pointer,history}=await fixture(t)
  const stop=join(options.registryRoot,'catalog','stop-list.json')
  assert.equal((await consolidate(options)).status,'ready')
  await assert.rejects(consolidate({...apply,async geocode(){
    writeFileSync(stop,JSON.stringify([{kind:'employer',domain:b.profile.domain}]))
    return []
  }}),/requires registry review/)
  assert.deepEqual(json(pointer),current)
  assert(!existsSync(history))
  await assert.rejects(consolidate(options),/requires registry review/)
  await assert.rejects(consolidate(apply),/requires registry review/)
  assert.deepEqual((await activeDelivery(options)).readings,[a,b])
})

test('the Map tuple cannot replace the canonical key in a sealed source',async t=>{
  const {options,current,pointer}=await fixture(t)
  const {directory,primary}=options
  const key=mapTuple(b.cards[0].source)
  assert.notEqual(key,b.key)
  const part=await makeSnapshot({root:join(directory,'editions'),base:primary,reading:{...b,key},geocode})
  await assert.rejects(deliverPart({...options,part}),/Unknown employer/)
  assert(!existsSync(join(directory,'outbox',part.id+'.ready.json')))
  assert.deepEqual(json(pointer),current)
})

test('reopening the handoff rejects divergent MCP search results and details before promotion',async t=>{
  const {options,apply,current,pointer,history}=await fixture(t)
  const {changes}=await import(pathToFileURL(join(options.registryRoot,'server/app.mjs')))
  for(const field of [{id:'jc_'+'f'.repeat(24)},{url:ashby+'/other'},{employer:{name:'Another'}},{title:'Changed'}]){
    changes.search_postings=field
    await assert.rejects(consolidate(apply),/MCP search differs/)
  }
  delete changes.search_postings
  changes.get_postings={title:'Changed after sealing'}
  await assert.rejects(consolidate(apply),/MCP details differ/)
  assert.deepEqual(json(pointer),current)
  assert(!existsSync(history))
})

import {communityHistory} from '../map-edition.mjs'
import {pendingCorrections} from '../intake/corrections.mjs'
import {shareAncestors} from '../map-edition.mjs'
import {refreshHistory} from '../intake/refresh-history.mjs'
import {refreshBoard,publishedEmployers} from '../intake/refresh.mjs'
import {assertProductionIntake,blobSource,importPages} from '../intake/import-leads.mjs'

const later='2026-12-19T13:00:00Z'

test('a real replacement survives stale catalogs and is absorbed exactly once by the first complete catalog',async t=>{
  const initial={...a,cards:[...a.cards,third]}
  const [original,removed]=initial.cards
  const revised={...original,title:'Lead analyst'}
  const exact=[third,...b.cards,revised]
  const {options,part,current,pointer}=await fixture(t,exact,undefined,[initial,b])
  const {directory,target}=options
  const org=(await publishedEmployers(options))[0].org
  const collect=async()=>({...a,cards:[third,revised].map(c=>({
    ...c,listing:{...c.listing,first_seen_at:'2026-12-19T08:00:00Z'}
  }))})
  const refresh={...options,org,collect}
  const changes=await refreshBoard(refresh)
  assert.deepEqual(changes.removed,[removed.id])
  assert.deepEqual(changes.updated,[revised.id])
  const {next}=await refreshBoard({...refresh,apply:true,expected:changes.plan})
  const before=readFileSync(pointer),root=join(directory,'editions'),staged=readdirSync(root).sort()
  const visible=[revised,third,...b.cards]
  checkCards((await activeDelivery(options)).joined,visible)
  for(const [reason,cards] of [
    ['partial-admission',[revised,removed,...b.cards]],
    ['posting-changed',[original,third,...b.cards]],
    ['withdrawn-posting',[...exact,removed]],
    // Neither the former name nor the tenant prefix can find this reused reference.
    ['withdrawn-posting',[...exact,{...removed,url:'https://example.test/other',employer:{name:'Different'}}]]
  ]){
    const unsafe=closed(directory,'2026-12-19T09:00:00Z',cards)
    const attempt={...options,target:unsafe}
    const plan=await consolidate(attempt)
    assert.equal(plan.status,'blocked')
    assert.deepEqual(plan.conflicts,[reason])
    assert.deepEqual(await consolidate({...attempt,apply:true,expected:next.id}),plan)
    assert.deepEqual(readFileSync(pointer),before)
    assert.deepEqual(readdirSync(root).sort(),staged)
    assert(!existsSync(join(directory,'consolidations')))
    checkCards((await activeDelivery(options)).joined,visible)
  }
  const approved=await consolidate(options)
  assert.equal(approved.status,'ready')
  const result=await consolidate({...options,apply:true,expected:next.id})
  assert.deepEqual(result.absorbed,{sources:2,postings:3})
  assert.equal(result.status,'applied')
  assert.deepEqual(json(pointer),{base:target.id,id:target.id})
  checkCards(target,exact)
  const reopened={...options,primary:target}
  assert.deepEqual((await activeDelivery(reopened)).readings,[])
  assert.equal((await consolidate({...reopened,apply:true,expected:target.id})).status,'current')
  checkCards((await verifiedDelivery({...options,part})).joined,[...initial.cards,...b.cards])
  assert.deepEqual(json(join(directory,'consolidations',next.id+'-'+target.id+'.json')).from,next)
  assert.notEqual(current.id,next.id)
})

test('a replacement dropping a whole board cannot restore it on the next closed base',async t=>{
  const {options,current,pointer}=await fixture(t,[...a.cards,...b.cards])
  const {directory}=options
  const next=await stageReadings({...options,readings:[b],replaces:current.id})
  writeFileSync(pointer,JSON.stringify(next))
  const apply={...options,apply:true,expected:next.id}
  for(const cards of [a.cards,[third]]){
    const target=closed(directory,'2026-12-19T09:00:00Z',[...b.cards,...cards])
    const blocked=await consolidate({...apply,target})
    assert.equal(blocked.status,'blocked')
    assert.deepEqual(blocked.conflicts,['withdrawn-posting'])
    assert.deepEqual(json(pointer),next)
    assert(!existsSync(join(directory,'consolidations')))
  }
  await assert.rejects(stageReadings({...options,readings:[],replaces:next.id}),/empty replacement/i)
  assert.deepEqual(json(pointer),next)
  const clean=closed(directory,'2026-12-19T11:00:00Z',b.cards)
  assert.equal((await consolidate({...apply,target:clean})).status,'applied')
  assert.deepEqual(json(pointer),{id:clean.id,base:clean.id})
  checkCards(clean,b.cards)
})

test('withdrawals precede later replacements and appends, and an incomplete lineage cannot authorize promotion',async t=>{
  const unscoped={...b.cards[0],url:'https://apply.workable.com/j/'+job.shortcode}
  const {options,part,current,pointer}=await fixture(t,undefined,undefined,[a,{...b,cards:[unscoped]}])
  const {directory,primary}=options
  const first=await stageReadings({...options,readings:[a],replaces:current.id})
  const second=await stageReadings({...options,readings:[{...a,cards:a.cards.toReversed()}],replaces:first.id})
  writeFileSync(pointer,JSON.stringify(second))
  const {joined}=await activeDelivery(options)
  const spare=reading('ashby','https://jobs.ashbyhq.com/another','Another',[
    [5,'fifth','Analyst','https://jobs.ashbyhq.com/another/fifth']
  ])
  const appended=await makeSnapshot({root:join(directory,'editions'),base:joined,reading:spare,geocode})
  await deliverPart({...options,part:appended})
  const next={id:appended.id,base:primary.id}
  writeFileSync(pointer,JSON.stringify(next))
  // The retired Workable URL is now listed under a different name and
  // reference. Neither the active employers nor their prefixes cover it.
  const recycled={...unscoped,id:'jc_'+'7'.repeat(24),employer:{name:'Renamed'}}
  const visible=[...a.cards,...spare.cards]
  const stale=closed(directory,'2026-12-19T11:00:00Z',[...visible,recycled])
  const clean=closed(directory,'2026-12-19T12:00:00Z',visible)
  const apply={...options,apply:true,expected:next.id}
  assert.deepEqual((await consolidate({...apply,target:stale})).conflicts,['withdrawn-posting'])
  const original=readFileSync(part.brands),damaged=Buffer.from(original)
  damaged[damaged.length-1]^=1
  writeFileSync(part.brands,damaged)
  await assert.rejects(consolidate({...apply,target:clean}),/Damaged supplement/)
  writeFileSync(part.brands,original)
  assert.equal((await consolidate({...options,target:clean})).status,'ready')
  const manifest=join(directory,'editions',current.id,'manifest.json')
  const saved=readFileSync(manifest)
  rmSync(manifest)
  await assert.rejects(consolidate({...apply,target:clean}),/Incomplete community history/)
  assert.deepEqual(json(pointer),next)
  assert(!existsSync(join(directory,'consolidations')))
  writeFileSync(manifest,saved)
  assert.equal((await consolidate({...apply,target:clean})).status,'applied')
  checkCards(clean,visible)
})

function turnover(){
  const observed=structuredClone(a)
  const [leaving,staying]=observed.cards
  const arriving={...leaving,id:'jc_'+'a'.repeat(24),source:{...leaving.source,posting_id:'new'},url:ashby+'/new'}
  observed.cards=[arriving,{...staying,title:'Lead designer'}]
  for(const card of observed.cards)card.listing.first_seen_at=later
  return observed
}

test('replacing one board preserves older job links by reference, not by position, through a later reopening',async t=>{
  const {options,part,current,pointer}=await fixture(t)
  const {directory}=options,root=join(directory,'editions')
  const companies=await publishedEmployers(options)
  assert.deepEqual(companies.map(x=>[x.name,x.jobs]),[[a.profile.name,2],[b.profile.name,1]])
  const org=companies[0].org
  const observed=turnover()
  const opts={...options,org,collect:async()=>structuredClone(observed)}
  const plan=await refreshBoard(opts)
  const [arriving,staying]=observed.cards
  assert.deepEqual(json(pointer),current)
  assert.deepEqual(plan.added,[arriving.id])
  assert.deepEqual(plan.updated,[staying.id])
  assert.deepEqual(plan.removed,[a.cards[0].id])
  assert.match(plan.plan,/^[a-f0-9]{24}$/)
  const apply={...opts,apply:true,expected:plan.plan}
  observed.cards[1].title+=' changed'
  await assert.rejects(refreshBoard(apply),/plan changed/)
  assert.deepEqual(json(pointer),current)
  observed.cards[1].title='Lead designer'
  for(const c of observed.cards)c.listing.first_seen_at='2026-12-19T13:01:00Z'
  const result=await refreshBoard(apply)
  assert.equal(result.status,'applied')
  assert.deepEqual(json(pointer),result.next)
  const checkpoint={...options,after:current.id}
  const {added,updated,removed}=await pendingCorrections(checkpoint)
  assert.deepEqual({added,updated,removed},{added:plan.added,updated:plan.updated,removed:plan.removed})
  const active=await activeDelivery(options)
  checkCards(active.joined,[staying,arriving,...b.cards])
  assert.equal(active.readings[0].cards[0].listing.first_seen_at,built)
  assert.equal(active.readings[0].cards[1].listing.first_seen_at,arriving.listing.first_seen_at)
  assert.equal(active.part.manifest.intake.replaces,current.id)
  assert.notEqual(active.part.manifest.intake.previous,current.id)
  assert.equal(communityHistory(active.joined,root).length,1)
  const links=await refreshHistory(active.joined,root)
  assert.deepEqual(links,[
    {id:part.id,listed:3,targets:[0,1,3]},
    {id:part.manifest.intake.previous,listed:2,targets:[0,1]}
  ])
  assert.throws(()=>assertProductionIntake(directory,active.part.manifest.intake.sources),/Production intake/)
  assert.equal((await refreshBoard(apply)).status,'unchanged')
  assert.deepEqual(json(pointer),result.next)
  // Reusing a provider's old ID and URL does not revive its expired links.
  observed.cards.push({...a.cards[0],listing:{...arriving.listing}})
  const again=await refreshBoard(opts)
  assert.equal((await refreshBoard({...apply,expected:again.plan})).status,'applied')
  const reopened=await activeDelivery(options)
  await assert.rejects(pendingCorrections(checkpoint),/Discontinuous posting identity/)
  const after=await refreshHistory(reopened.joined,root)
  assert.deepEqual(after[0].targets,[1,2,4])
  assert.deepEqual(after[1].targets,[0,1,4])
  assert.deepEqual(shareAncestors(reopened.joined,root)[1].targets,after[1].targets)
  assert.equal((await refreshBoard(opts)).status,'unchanged')
})

test('incomplete reads, empty boards, changed policy, lost ownership and staging failures leave the current delivery intact',async t=>{
  const {options,pointer,current}=await fixture(t)
  const org=(await publishedEmployers(options))[0].org
  const opts={...options,org,collect:async()=>turnover()}
  const {plan}=await refreshBoard(opts)
  const apply={...opts,apply:true,expected:plan}
  for(const collect of [async()=>null,async()=>{throw Error('offline')},
      async()=>({...turnover(),complete:false}),async()=>({...turnover(),key:'wrong'})]){
    assert.equal((await refreshBoard({...apply,collect})).status,'blocked')
  }
  assert.equal((await refreshBoard({...apply,collect:async()=>({...a,cards:[]})})).status,'empty')
  await assert.rejects(refreshBoard({...apply,org:'0'.repeat(20)}),/Unknown community/)
  await assert.rejects(refreshBoard({...apply,geocode:async()=>{throw Error('projection failed')}}),/projection failed/)
  const stop=join(options.registryRoot,'catalog/stop-list.json')
  writeFileSync(stop,JSON.stringify([{kind:'employer',domain:a.profile.domain}]))
  await assert.rejects(refreshBoard(apply),/registry review/)
  writeFileSync(stop,'[]')
  assert.deepEqual(json(pointer),current)
  assert.equal((await activeDelivery(options)).part.id,current.id)
  const newer={base:current.base,id:current.base}
  await assert.rejects(refreshBoard({...apply,collect:async()=>{
    writeFileSync(pointer,JSON.stringify(newer))
    return turnover()
  }}),/Active edition changed/)
  assert.deepEqual(json(pointer),newer)
})

test('triage keeps only eligible canonical URLs in memory and leaves the sealed delivery intact',async t=>{
  const {options,pointer,current}=await fixture(t)
  const eligibility={
    snapshot:{commit:'a'.repeat(40)},
    async audit(urls){
      assert.deepEqual(urls,[a.url,b.url])
      return {boards:[{url:b.url,status:'candidate'},{url:a.url,status:'retired'}],review:0,duplicates:0}
    },
    requireCandidates(rows){assert.deepEqual(rows.map(r=>r.url),[b.url])},
    assertCurrent(){}
  }
  const {request,report}=await inspectIntake({...options,eligibility})
  assert.deepEqual(request,{boards:[b.url]})
  assert.deepEqual(report.sources,{candidate:1,registered:0,retired:1,stopped:0,review:0})
  assert.deepEqual(report.postings,{...report.sources,retired:2})
  assert.ok(report.requiresReview)
  assert.ok(!JSON.stringify(report).includes('https:'))
  assert.deepEqual(json(pointer),current)
  const results=await activeDelivery(options)
  assert.equal(results.receipt.postings,3)
  assert.equal(results.readings.length,2)
  eligibility.audit=async()=>({boards:[],review:2,duplicates:0})
  const held=await inspectIntake({...options,eligibility})
  assert.equal(held.request,null)
  assert.equal(held.report.postings.review,3)
  eligibility.audit=async()=>({boards:[{url:b.url,status:'candidate'}],review:1,duplicates:0})
  eligibility.assertCurrent=()=>{throw Error('policy changed')}
  await assert.rejects(inspectIntake({...options,eligibility}),/policy changed/)
})

test('a change during migration leaves the serving pointer and history intact',async t=>{
  const {apply,current,pointer,history}=await fixture(t)
  let checks=0
  const eligibility={
    requireCandidates(entries){
      assert.deepEqual(entries.map(row=>row.url),[b.url])
      if(++checks===2)throw Error('registry changed')
    },assertCurrent(){}
  }
  await assert.rejects(consolidate({...apply,eligibility}),/registry changed/)
  assert.equal(checks,2)
  assert.deepEqual(json(pointer),current)
  assert.equal(existsSync(history),false)
})

import {openBatch} from '../intake/bridge/batch.mjs'

test('private Studio stages one local handoff and a restart never reopens a captured source',async t=>{
  const directory=mkdtempSync(join(tmpdir(),'map-inbox-'))
  t.after(()=>rmSync(directory,{recursive:true,force:true}))
  const registryRoot=join(directory,'registry')
  registry(registryRoot)
  const primary=closed(directory,built,[])
  const signal=AbortSignal.timeout(5000)
  let reads=0,live=true
  const eligibility={assertCurrent(){if(!live)throw Error('Policy changed')},async requireCandidates(){this.assertCurrent()}}
  const opts={directory,registryRoot,primary,geocode,signal,eligibility,
    board:a.url,key:a.key,read:async()=>{reads++;return a}}
  const batch=await openBatch(opts)
  await assert.rejects(openBatch(opts),/publisher/)
  try{
    assert.equal(await batch.trial.read(b.url,{}, {signal}),null)
    const row=await batch.trial.read(a.url,{}, {signal})
    await assert.rejects(batch.trial.stage({...row,key:b.key},signal),/review/)
    const id=await batch.trial.stage(row,signal)
    assert.equal(existsSync(join(directory,'trial.json')),false)
    live=false
    await assert.rejects(batch.trial.activate(id,signal),/Policy changed/)
    assert.equal(existsSync(join(directory,'trial.json')),false)
    live=true
    await batch.trial.activate(id,signal)
    assert.equal(batch.activated,true)
  }finally{batch.close()}
  const restarted=await openBatch(opts)
  try{
    assert.equal(restarted.existing.n,2)
    assert.equal(await restarted.trial.read(a.url,{}, {signal}),null)
    assert.equal(reads,1)
  }finally{restarted.close()}
  const actual=await activeDelivery(opts)
  assert.equal(actual.receipt.postings,2)
  await assert.rejects(openBatch({...opts,key:b.key}),/review/)
  await assert.rejects(openBatch({...opts,board:b.url,read:undefined}),/review/)
  const added=await openBatch({...opts,key:b.key,board:b.url,read:async()=>b})
  try{
    const data=await added.trial.read(b.url,{}, {signal})
    const id=await added.trial.stage(data,signal)
    await added.trial.activate(id,signal)
  }finally{added.close()}
  assert.equal((await activeDelivery(opts)).receipt.postings,3)
})

import {companyProcess,mapProbe} from '../intake/process.mjs'
import {registry as openRegistry,openDirectory} from '../intake/registry.mjs'
import {temporaryBridge} from '../intake/dashboard/exercise.mjs'
import {routeBatch} from '../intake/bridge/studio.mjs'
import {discoverCareers} from '../intake/discover.mjs'

const website='https://www.testworks.example/careers'

// Capture a real production receipt from a synthetic immutable object. The
// board is a separate observation and must never get a substitute ticket.
async function websiteFixture(t,{url=website,domain=a.profile.domain}={}){
  const directory=mkdtempSync(join(tmpdir(),'map-website-'))
  t.after(()=>rmSync(directory,{recursive:true,force:true}))
  const registryRoot=join(directory,'registry')
  registry(registryRoot)
  const core=await openRegistry(registryRoot)
  const primary=closed(directory,built,[])
  const index=new DatabaseSync(join(directory,'sources.sqlite'))
  index.exec('CREATE TABLE edition(digest,built); CREATE TABLE source(key,url,domain,name,n,ref,uniqueName)')
  index.prepare('INSERT INTO edition VALUES(?,?)').run(primary.manifest.hash,built)
  index.close()
  const body=JSON.stringify({url,status:'saved',first_added:'2026-12-18T15:00:00.000Z'})
  const item={pathname:'company-intake/'+sha(url)+'.json',size:Buffer.byteLength(body),etag:'immutable'}
  const source=blobSource({
    list:()=>({blobs:[item],hasMore:false}),
    get:()=>({statusCode:200,blob:item,stream:new Blob([body]).stream()})
  },'synthetic-only')
  const imported=await importPages({dir:directory,edition:'initial',source,prefix:'company-intake',production:true,apply:true})
  assert.equal(imported.accepted,1)
  const db=new DatabaseSync(join(directory,'inbox.sqlite'))
  t.after(()=>db.close())
  const lead=()=>db.prepare('SELECT url,ticket,state,data FROM lead').get()
  const {ticket}=lead()
  const local=temporaryBridge()
  t.after(local.close)
  const events=[]
  const plan=await routeBatch({cloud:local.cloud,rows:[
    {key:a.key,id:sha(url),channel:'web',receivedAt:built,decision:'eligible'}
  ]})
  const cloud=(op,data,signal)=>{
    events.push(op==='advance'?data.state:op)
    return local.cloud(op,data,signal)
  }
  const approved=new Map([[a.key,{url,board:a.url}]])
  const eligibility={assertCurrent(){},async requireCandidates(){this.assertCurrent()}}
  const search=Object.assign(()=>assert.fail('Unexpected lookup'),{version:Date.parse(built).toString(36)+'-'+primary.version})
  const read=async(board,candidate,{accept,onProfile})=>{
    events.push('read')
    assert.equal(board,a.url)
    assert.equal(candidate.ats,'ashby')
    const row=structuredClone(a)
    row.profile.domain=domain
    if(!accept(row.profile))return null
    onProfile(row.profile.name)
    return row
  }
  const observe=html=>async(link,options)=>{
    events.push('website')
    assert.equal(link,url)
    assert.deepEqual(Object.keys(options),['signal'])
    options.signal.throwIfAborted()
    return discoverCareers(link,{signal:options.signal,recognize:core.recognize,request:async address=>{
      if(address==='https://www.testworks.example/robots.txt')return {status:404}
      assert.equal(address,url)
      return {status:200,mime:'text/html',body:html}
    }})
  }
  const resolveWebsite=observe('<a href="'+a.url+'">Open roles</a>')
  async function release({id,renew}){
    events.push('release')
    await renew()
    return {id,status:'published'}
  }
  const options={directory,registryRoot,primary,geocode,search,read,approved,plan,cloud,eligibility,release,resolveWebsite}
  return {options,core,db,lead,ticket,events,observe}
}

test('the original website receipt proves the promoted handoff, with or without a reciprocal domain',async t=>{
  for(const domain of [null,a.profile.domain]){
    const {options,core,db,lead,ticket,events}=await websiteFixture(t,{domain})
    const {directory}=options
    assert.equal((await publishNext(options)).state,'publishing')
    assert.deepEqual(events.slice(0,4),['claim','checking','website','read'])
    assert.equal(events.filter(x=>x==='website').length,1)
    const {joined,part}=await activeDelivery(options)
    const sources=part.manifest.intake.sources
    assert.equal(sources.length,1)
    assert.equal(sources[0].linked,!!domain)
    assert.equal(sources[0].domain,domain)
    assert.equal(JSON.parse(lead().data).linked,true)
    assert.equal(lead().state,'indexing')
    assert.throws(()=>assertProductionIntake(directory,sources),/Production intake/)

    const store=openInbox(directory),index=openDirectory(join(directory,'sources.sqlite'))
    const version=Date.parse(built).toString(36)+'-'+joined.version
    const map=mapProbe(joined,version,async()=>({meta:{version},matches:a.cards.length,cards:a.cards,countries:[]}))
    const serving=companyProcess({core,store,directory:index,map,added:sources,activeEdition:part.id,network:false})
    try{
      store.reconcile(serving.edition,sources,part.id)
      assert.deepEqual(await serving.processLead(website,{advance:async()=>{}}),{state:'ready'})
      assert.equal(store.status(ticket).imported,true)
      assert.equal(lead().url,website)
      assert.equal(lead().ticket,ticket)
      assert.equal(db.prepare('SELECT count(*) AS n FROM lead').get().n,1)
      assert.equal(assertProductionIntake(directory,sources,version),undefined)
      assert.throws(()=>assertProductionIntake(directory,[{...sources[0],linked:!domain}],version),/Production intake/)
      assert.throws(()=>assertProductionIntake(directory,sources,'different'),/Production intake/)
      // Neither a replacement ticket nor an unobserved board assignment
      // can certify the otherwise identical edition.
      const {data}=lead()
      db.prepare('UPDATE lead SET ticket=?').run('b'.repeat(32))
      assert.throws(()=>assertProductionIntake(directory,sources,version),/Production intake/)
      db.prepare('UPDATE lead SET ticket=?,data=?').run(ticket,JSON.stringify({...JSON.parse(data),linked:false}))
      assert.throws(()=>assertProductionIntake(directory,sources,version),/Production intake/)
      db.prepare('UPDATE lead SET data=?').run(data)
      assert.equal(assertProductionIntake(directory,sources,version),undefined)
      for(const table of ['mark','spend','kit_spend','brand_search'])
        assert.equal(db.prepare('SELECT count(*) AS n FROM '+table).get().n,0)
    }finally{await serving.close();map.close();index.close();store.close()}
  }
})

test('a missing, failed, ambiguous or different website observation never starts a board read',async t=>{
  for(const kind of ['off','missing','failure','ambiguous','other','unrecognized','fallback']){
    const {options,events,observe,lead}=await websiteFixture(t)
    const resolveWebsite={
      off:undefined,missing:observe('<p>We are hiring.</p>'),
      failure:async()=>{throw Error('Private discovery error')},
      ambiguous:observe('<a href="'+a.url+'">A</a><a href="'+b.url+'">B</a>'),
      other:observe('<a href="'+b.url+'">Other tenant</a>'),
      unrecognized:async()=>({board:website}),fallback:async()=>({board:null,careers:a.url})
    }[kind]
    const result=await publishNext({...options,resolveWebsite})
    assert.equal(result.state,'review',kind)
    assert.equal(lead().state,'review',kind)
    assert.notEqual(JSON.parse(lead().data).linked,true)
    assert.doesNotMatch(lead().data,/Private discovery error/)
    assert.equal(events.includes('read')||events.includes('release'),false)
    assert.equal(existsSync(join(options.directory,'trial.json')),false)
  }
})

test('website verification cannot redirect an ATS, pay for artwork, or replace a sealed reading',async t=>{
  const direct=await websiteFixture(t,{url:a.url})
  assert.equal((await publishNext(direct.options)).state,'publishing')
  assert.equal(direct.events.includes('website'),false)
  const crossed=await websiteFixture(t,{url:b.url})
  await assert.rejects(publishNext(crossed.options),/approved delivery/)
  assert.deepEqual(crossed.events,['claim'])
  const conflict=await websiteFixture(t,{domain:'other.example'})
  assert.equal((await publishNext(conflict.options)).state,'review')
  assert.deepEqual(conflict.events,['claim','checking','website','read','review'])

  const {options,events,db}=await websiteFixture(t,{domain:null})
  let paid=0
  const artwork={mode:'kit',board:a.url,domain:a.profile.domain,credits:5,token:'synthetic-only',
    request:async()=>{paid++;throw Error('Unexpected artwork request')}}
  const reviewed=()=>({domain:a.profile.domain,brandName:a.profile.name})
  assert.equal((await publishNext({...options,artwork,reviewed})).state,'publishing')
  assert.equal(paid,0)
  assert.equal(db.prepare('SELECT count(*) AS n FROM brand_binding').get().n,0)
  const cloud=async op=>op==='claim'?
    {job:{target:sha(a.key),revision:1,attempts:2,lease:sha('retry')}}:{ok:true}
  const retry=await publishNext({...options,cloud})
  assert.equal(retry.state,'publishing')
  assert.equal(events.filter(x=>x==='read').length,1)
  assert.equal(events.filter(x=>x==='website').length,1)
})

test('a different website approval during the cloud claim cannot redirect the local reader',async t=>{
  const {options,events}=await websiteFixture(t)
  const cloud=async(...args)=>{
    const reply=await options.cloud(...args)
    if(args[0]==='claim')options.approved.get(a.key).url='https://other.example/'
    return reply
  }
  await assert.rejects(publishNext({...options,cloud}),/approved delivery/)
  assert.deepEqual(events,['claim'])
})

test('a website approval cannot override a registry veto, owner opt-out or reassignment',async t=>{
  for(const reason of ['registry','owner','reassigned','revoked']){
    const {options,events}=await websiteFixture(t)
    if(reason==='registry')options.eligibility.requireCandidates=async()=>{throw Error('Registry veto')}
    if(reason==='owner')writeFileSync(join(options.registryRoot,'catalog/stop-list.json'),
      JSON.stringify([{kind:'employer',domain:a.profile.domain}]))
    const resolveWebsite=async(...args)=>{
      const result=await options.resolveWebsite(...args)
      if(reason==='reassigned')options.approved.get(a.key).board=b.url
      if(reason==='revoked')options.eligibility.assertCurrent=()=>{throw Error('Changed registry')}
      return result
    }
    await assert.rejects(publishNext({...options,resolveWebsite}),reason==='registry'?/Registry veto/:/processing failed/)
    if(reason==='registry')assert.equal(events.includes('website'),false)
    if(reason!=='owner')assert.equal(events.includes('read'),false)
    assert.equal(events.includes('release'),false)
    assert.equal(existsSync(join(options.directory,'trial.json')),false)
  }
})
