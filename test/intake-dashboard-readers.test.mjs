import {test} from 'node:test'
import assert from 'node:assert/strict'
import {getEventListeners} from 'node:events'
import {DatabaseSync} from 'node:sqlite'
import {setImmediate as flush} from 'node:timers/promises'
import {indexCards} from '../catalog-rows.mjs'
import {buildColumns} from '../search-columns.mjs'
import {resultsIndex} from '../search-results.mjs'
import {checkReaders} from '../intake/dashboard/readers.mjs'

const versionPath='/map-version.json',version='map-r20',org='a'.repeat(20)
const query='/api/map?org='+org,name='Orchid Labs'
const asset=(kind,key='b')=>'/map-assets/'+key.repeat(24)+'-'+kind+'.json'
const hint={version,companies:asset('companies'),community:asset('community'),entities:asset('entity-index')}
const proof={version,org,name,matches:2,countries:2,profile:{path:'/map/company/orchid',index:hint.companies}}
const search={meta:{version,total:140},total:2,countryCount:2,matches:2,offset:0,
  countries:[{code:'ES',n:1},{code:'PT',n:1}],cards:[{id:31,org,company:name},{id:9,org,company:'Orchid Research'}]}

function replica({version=hint,result=search,override}={}){
  const calls=[]
  function read(path,options){
    calls.push({path,options})
    const response=override?.(path,options)
    if(response!==undefined)return response
    if(path===versionPath)return Response.json(version)
    if(path===query)return Response.json(result)
    throw Error('Unexpected public route')
  }
  read.paths=()=>calls.map(c=>c.path)
  read.calls=calls
  return read
}

const health={online:true,version,matches:null,verified:false}
const offline={online:false,version:null,matches:null,verified:false}
const confirmed={online:true,version,matches:2,verified:true}
function observed(result){
  return {...result,readers:result.readers.map(({ms,...fields})=>{
    assert.ok(Number.isFinite(ms)&&ms>=0)
    return fields
  })}
}

test('two current replicas verify the ordinary org query without fetching a directory or a profile',async()=>{
  for(const community of [hint.community,null,undefined]){
    const first=replica({version:{...hint,community}})
    const second=replica({version:{...hint,community},result:{...search,
      cards:search.cards.toReversed(),countries:search.countries.toReversed()}})
    const {signal}=new AbortController(),readers=[first,second]
    const profile={...proof.profile,logo:asset('logo').replace('.json','.webp'),accent:'#aaaaaa',inset:true}
    const result=await checkReaders({readers,proof:{...proof,profile},signal})
    assert.deepEqual(observed(result),{agree:true,verified:true,readers:[confirmed,confirmed]})
    for(const read of readers){
      assert.deepEqual(read.paths(),[versionPath,query])
      for(const {options} of read.calls){
        assert.deepEqual(options,{method:'GET',cache:'no-store',redirect:'error',referrerPolicy:'no-referrer',
          credentials:'omit',signal})
      }
    }
    assert.equal(getEventListeners(signal,'abort').length,0)
  }
})

// Exercise the real @org selection, country facets and first page without
// opening a published edition. The transport adds the public identity from
// the same synthetic bridge used by the search.
test('a worldwide search counts a multi-market posting once and paginates without including a namesake',async t=>{
  const db=new DatabaseSync(':memory:')
  t.after(()=>db.close())
  db.exec(`
    attach ':memory:' as brands;
    attach ':memory:' as cities;
    create table card(title,company,location,url,posted);
    create table facts(geo,remote,day,seen);
    create virtual table words using fts5(title,company,location,tags,content='');
    create table cities.places(id integer primary key);
    create table cities.links(card,city);
    create table brands.logos(card integer primary key,identity);
    create index brands.by_identity on logos(identity);`)
  const meta={version,built:'2026-12-19T12:00:00Z',total:0,week:0,remote:0,dated:0,mapped:0}
  const put=indexCards(db,meta),bind=db.prepare('insert into brands.logos values(?,?)')
  for(let i=0;i<13;i++){
    const id=put({title:'Engineer',employer:{name},url:'https://example.test/role/'+i,
      locations:i===1?['Remote']:['Madrid · Spain','Lisbon · Portugal'],listing:{first_seen_at:meta.built}})
    bind.run(id,i===0?'d'.repeat(20):org)
  }
  const index=resultsIndex(db,buildColumns(db,meta),null,{ES:[40,-3],PT:[39,-9]},meta)
  const owner=db.prepare('select identity from brands.logos where card=?')
  const pages=[]
  function override(path){
    if(path===versionPath)return
    const params=new URLSearchParams(path.split('?')[1])
    const selected=index.select('@'+params.get('org'),0)
    const facets=index.facets(selected),cards=index.page(selected.ids,[],0)
    for(const card of cards)card.org=owner.get(card.id).identity
    const data={meta,...facets,matches:selected.ids.length,countryCount:facets.total,offset:0,cards}
    pages.push(data)
    return Response.json(data)
  }
  const readers=[replica({override}),replica({override})]
  const result=await checkReaders({proof:{...proof,matches:12},readers})
  assert.equal(result.verified,true)
  assert.equal(pages.length,2)
  for(const data of pages){
    assert.deepEqual([data.meta.total,data.matches,data.cards.length,data.unplaced],[13,12,10,1])
    assert.deepEqual(data.countries.map(c=>c.n),[11,11])
    assert.ok(data.cards.every(card=>card.id!==1&&card.org===org))
  }
})

test('health-only and malformed proofs never supply a query or a route',async()=>{
  for(const candidate of [null,undefined,{}, {...proof,org:org+'&q=private'}, {...proof,matches:0},
    {...proof,profile:{...proof.profile,index:()=>{}}},
    {...proof,profile:{...proof.profile,path:'https://private.invalid'}},{...proof,internal:'private'}]){
    const readers=[replica(),replica()]
    assert.deepEqual(observed(await checkReaders({proof:candidate,readers})),
      {agree:true,verified:false,readers:[health,health]})
    for(const read of readers)assert.deepEqual(read.paths(),[versionPath])
  }
})

test('matching version hints alone do not prove a listing, and a stale proof never triggers a search',async()=>{
  for(const change of [{version:'old'},{companies:asset('companies','d')}]){
    const stale={...hint,...change}
    const readers=[replica({version:stale}),replica({version:stale})]
    const status={...health,version:stale.version}
    assert.deepEqual(observed(await checkReaders({proof,readers})),{agree:true,verified:false,readers:[status,status]})
    for(const read of readers)assert.deepEqual(read.paths(),[versionPath])
  }
  const readers=[replica({version:{version}}),replica({version:{version}})]
  assert.deepEqual(observed(await checkReaders({proof,readers})),{agree:false,verified:false,readers:[health,health]})
  for(const read of readers)assert.deepEqual(read.paths(),[versionPath])
})

test('only locally current readers query the org and every published index participates in agreement',async()=>{
  for(const [change,local] of [
    [{version:'next'},{...health,version:'next'}],
    [{companies:asset('companies','d')},health],
    [{entities:asset('entity-index','d')},confirmed],
    [{community:null},confirmed],
    [{community:asset('community','d')},confirmed],
    [{entities:undefined},confirmed]
  ]){
    const readers=[replica(),replica({version:{...hint,...change}})]
    assert.deepEqual(observed(await checkReaders({proof,readers})),
      {agree:false,verified:false,readers:[confirmed,local]})
    assert.deepEqual(readers[0].paths(),[versionPath,query])
    assert.deepEqual(readers[1].paths(),local.verified?[versionPath,query]:[versionPath])
  }
})

test('malformed public hints cannot establish agreement or disclose a private route',async()=>{
  for(const change of [{version:42},{version:'https://private.invalid'},{version:'x'.repeat(97)},
    {companies:'https://private.invalid'+hint.companies},{community:hint.companies},
    {entities:hint.entities+'?private'},{companies:null},{community:'//private.invalid'}]){
    const readers=[0,1].map(()=>replica({version:{...hint,...change}}))
    const state='version' in change?offline:health
    assert.deepEqual(observed(await checkReaders({proof,readers})),
      {agree:false,verified:false,readers:[state,state]})
    for(const read of readers)assert.deepEqual(read.paths(),[versionPath])
  }
})

test('the panel reports actual counts including zero, never stale, negative or count-only evidence',async()=>{
  for(const [result,matches] of [
    [{...search,matches:0,total:0,countryCount:0,cards:[],countries:[]},0],
    [{...search,matches:3,total:3,countryCount:3},3],
    [{...search,matches:-1},null],[{...search,matches:'2'},null],[{...search,matches:2.1},null],
    [{...search,meta:{version:'stale'}},null],[{matches:2},null],[null,null]
  ]){
    const readers=[replica({result}),replica()]
    assert.deepEqual(observed(await checkReaders({proof,readers})),
      {agree:true,verified:false,readers:[{...health,matches},confirmed]})
  }
})

test('unplaced results can be verified without inventing markets',async()=>{
  const readers=[0,1].map(()=>replica({result:{...search,countries:[],unplaced:2}}))
  assert.equal((await checkReaders({readers,proof:{...proof,countries:0}})).verified,true)
})

test('an exact count does not hide an inconsistent worldwide page, wrong owner or invalid market',async()=>{
  for(const change of [
    data=>data.total++,data=>data.countryCount--,data=>data.offset++,
    data=>data.countries.pop(),data=>data.countries=null,data=>data.countries[0].n=3,
    data=>data.countries[0].code='PT',data=>data.countries[0].code='bad',data=>data.countries[0]=null,
    data=>delete data.cards,data=>data.cards=[],data=>data.cards.push(data.cards[0]),
    data=>data.cards[0].org='d'.repeat(20),data=>delete data.cards[1].org,
    data=>data.cards[0].id=data.cards[1].id,data=>data.cards[0].id=0,data=>data.cards[1].company=''
  ]){
    const result=structuredClone(search)
    change(result)
    const readers=[replica(),replica({result})]
    assert.deepEqual(observed(await checkReaders({proof,readers})),
      {agree:true,verified:false,readers:[confirmed,{...health,matches:2}]},String(change))
  }
})

test('identical hints and counts cannot hide different first pages or markets across replicas',async()=>{
  for(const change of [data=>data.cards[0].id++,data=>data.countries[0].code='IE',data=>data.countries[1].n++]){
    const result=structuredClone(search)
    change(result)
    const readers=[replica(),replica({result})]
    assert.deepEqual(observed(await checkReaders({proof,readers})),
      {agree:true,verified:false,readers:[confirmed,confirmed]})
  }
})

test('a failed reader cannot hide its peer or turn a failed search into a version outage',async()=>{
  for(const stage of [versionPath,query]){
    for(const failure of [
      ()=>{throw Error('https://private.invalid/diagnostics')},
      ()=>Promise.reject(Error('private network error')),
      ()=>new Response(null,{status:304}),
      ()=>new Response(null,{status:503}),
      ()=>new Response('not json',{headers:{'content-type':'application/json'}}),
      ()=>new Response(JSON.stringify(hint),{headers:{'content-type':'text/plain'}}),
      ()=>Object.defineProperty(Response.json(stage===versionPath?hint:search),'redirected',{value:true})
    ]){
      const broken=replica({override:path=>path===stage?failure():undefined})
      const readers=[broken,replica()]
      assert.deepEqual(observed(await checkReaders({proof,readers})),{agree:stage===query,verified:false,
        readers:[stage===query?health:offline,confirmed]})
      assert.deepEqual(broken.paths(),stage===query?[versionPath,query]:[versionPath])
    }
  }
})

test('proof and both reader functions are pinned before the first call',async()=>{
  const candidate=structuredClone(proof),second=replica()
  const first=replica({override:path=>{
    if(path===versionPath){
      candidate.org='private'
      candidate.profile.index=null
      readers.pop()
    }
  }})
  const readers=[first,second]
  assert.equal((await checkReaders({readers,proof:candidate})).verified,true)
  for(const read of [first,second])assert.deepEqual(read.paths(),[versionPath,query])
})

test('invalid pairs and pre-aborted probes do not make requests or invent a duration',async()=>{
  const read=replica(),skipped={...offline,ms:null}
  const expected={agree:false,verified:false,readers:[skipped,skipped]}
  assert.deepEqual(await checkReaders(),expected)
  for(const readers of [null,[],[read],[read,read],[read,null],[read,replica(),replica()]]){
    assert.deepEqual(await checkReaders({readers,proof}),expected)
  }
  assert.deepEqual(await checkReaders({readers:[read,replica()],proof,signal:AbortSignal.abort()}),expected)
  assert.deepEqual(read.paths(),[])
})

test('latency is independent for each concurrent reader and includes both responses',async t=>{
  let now=1000
  t.mock.method(performance,'now',()=>now)
  const open=Promise.withResolvers(),searching=Promise.withResolvers()
  const first=replica({override:path=>path===versionPath?open.promise:searching.promise})
  const second=replica()
  const pending=checkReaders({proof,readers:[first,second]})
  now+=7
  await flush()
  assert.deepEqual(second.paths(),[versionPath,query])
  assert.deepEqual(first.paths(),[versionPath])
  now+=11
  open.resolve(Response.json(hint))
  await flush()
  assert.deepEqual(first.paths(),[versionPath,query])
  now+=3
  searching.resolve(Response.json(search))
  const result=await pending
  assert.deepEqual(result.readers.map(row=>row.ms),[21,7])
})

test('abort releases an uncooperative reader and preserves only completed observations',{timeout:2000},async()=>{
  for(const stage of [versionPath,query]){
    const controller=new AbortController(),delayed=Promise.withResolvers()
    const stalled=replica({override:path=>path===stage?delayed.promise:undefined})
    const pending=checkReaders({readers:[stalled,replica()],proof,signal:controller.signal})
    await flush()
    controller.abort(Error('private reason'))
    const result=await pending
    assert.deepEqual(observed(result),{agree:stage===query,verified:false,
      readers:[stage===query?health:offline,confirmed]})
    delayed.resolve(Response.json(stage===versionPath?hint:search))
    await flush()
    assert.deepEqual(stalled.paths(),stage===query?[versionPath,query]:[versionPath])
    assert.equal(getEventListeners(controller.signal,'abort').length,0)
    assert.equal(result.verified,false)
  }
})

test('abort closes an unfinished response body without waiting for more bytes',{timeout:2000},async()=>{
  const controller=new AbortController()
  let cancelled=false
  const read=replica({override:path=>{
    if(path===query)return new Response(new ReadableStream({
      start(c){c.enqueue(new TextEncoder().encode('{'))},
      cancel(){cancelled=true;throw Error('Transport closed')}
    }),{headers:{'content-type':'application/json'}})
  }})
  const pending=checkReaders({readers:[read,replica()],proof,signal:controller.signal})
  await flush()
  controller.abort()
  assert.deepEqual(observed(await pending),{agree:true,verified:false,readers:[health,confirmed]})
  assert.equal(cancelled,true)
  assert.equal(getEventListeners(controller.signal,'abort').length,0)
})

test('declared size and decoded size limits stop oversized responses without retries',async()=>{
  for(const [stage,headers] of [
    [versionPath,{'content-length':'4097'}],
    [versionPath,{}],
    [query,{'content-encoding':'gzip','content-length':'90'}]
  ]){
    let cancelled=false,chunks=0
    const read=replica({override:path=>{
      if(path!==stage)return
      return new Response(new ReadableStream({
        pull(c){
          if(++chunks>10)throw Error('Missing stream limit')
          c.enqueue(new Uint8Array(64*1024))
        },
        cancel(){cancelled=true}
      }),{headers:{'content-type':'application/json',...headers}})
    }})
    const result=await checkReaders({proof,readers:[read,replica()]})
    assert.deepEqual(observed(result),{agree:stage===query,verified:false,readers:[stage===query?health:offline,confirmed]})
    assert.equal(cancelled,true)
    assert.ok(chunks<=6)
    assert.deepEqual(read.paths(),stage===query?[versionPath,query]:[versionPath])
  }
})

test('declared lengths apply to uncompressed bytes and malformed UTF-8 is never evidence',async()=>{
  const text=JSON.stringify({...search,note:'Málaga'})
  const size=Buffer.byteLength(text)
  for(const [body,headers,valid] of [
    [text,{'content-length':String(size)},true],
    [text,{'content-length':String(text.length)},false],
    [text,{'content-length':'80','content-encoding':'gzip'},true],
    [text,{'content-length':'-1'},false],
    [Buffer.concat([Buffer.from(text.slice(0,-2)),Buffer.from([255]),Buffer.from('"}')]),{},false]
  ]){
    const read=replica({override:path=>path===query?new Response(body,{headers:{
      'content-type':'application/json; charset=utf-8',...headers
    }}):undefined})
    assert.deepEqual(observed(await checkReaders({proof,readers:[read,replica()]})),
      {agree:true,verified:valid,readers:[valid?confirmed:health,confirmed]})
  }
})
