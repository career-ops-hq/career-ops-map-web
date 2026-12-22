import {test} from 'node:test'
import assert from 'node:assert/strict'
import {getEventListeners} from 'node:events'
import {setImmediate as flush} from 'node:timers/promises'
import {digest} from '../artifacts.mjs'
import {replicaProof,replicaProofBatch} from '../intake/replica-proof.mjs'

const versionPath='/map-version.json'
const json=value=>JSON.stringify(value).replaceAll('<','\\u003c')
const asset=(kind,body)=>'/map-assets/'+digest(body)+'-'+kind+'.json'
const html=body=>new Response(body,{headers:{'Content-Type':'text/html; charset=utf-8'}})
const script=(id,data)=>'<script type="application/json" id="'+id+'">'+json(data)+'</script>'

// Project just the fields used from companyFiles, companyPage, publicBoards
// and the decorated worldwide org search. One job can span two countries.
function fixture(mode='closed',version='test-r1',slug='orchid',name='Orchid & Co'){
  const board='https://jobs.ashbyhq.com/'+slug
  const org=digest(board).slice(0,20),path='/map/company/'+slug
  const company={org,name,matches:1,countries:2,version,profile:{path}}
  const row={id:org,name,slug,path,total:1,markets:2,aliases:['Orchid Research']}
  if(mode==='community')row.community=true
  const search={meta:{version},total:1,matches:1,countries:[{code:'ES',n:1},{code:'GB',n:1}],
    cards:[{id:31,org,company:name,title:'Engineer'}]}
  const seed={profile:{...row,version},data:structuredClone(search)}
  const entry={org,board,name,matches:1,countries:2,profile:{path},domain:null}
  const otherBoard='https://jobs.ashbyhq.com/other'
  const other={...entry,board:otherBoard,org:digest(otherBoard).slice(0,20),profile:{path:'/map/company/namesake'}}
  const rows=[{...row,file:asset('company',json(seed))}]
  const news={version,companies:[mode==='community'?entry:other]}
  if(mode==='unrelated')rows.push({...row,id:other.org,slug:'namesake',path:other.profile.path,community:true})
  const state={org,employer:name,exact:'1',view:'jobs'}
  const v={version,entities:asset('entity-index',version),companies:asset('companies',json(rows)),
    community:mode==='closed'?null:asset('community',json(news))}
  const api='/api/map?org='+org
  const map={version,companyIndex:v.companies}
  function page(){
    return '<!doctype html><head><title>'+name.replaceAll('&','&amp;')+'</title><meta name="map-state" content="'+
      json(state).replaceAll('&','&amp;').replaceAll('"','&#34;')+'">'+script('company-seed',seed)+
      script('map-data',map)+'</head><body></body>'
  }
  function seal(){
    map.companyIndex=v.companies=asset('companies',json(rows))
    if(v.community)v.community=asset('community',json(news))
  }
  return {company,v,api,rows,news,search,seed,state,map,page,path,seal,
    proof:{...company,profile:{path,index:v.companies}}}
}

function replica(f,override,conditional=false){
  const calls=[]
  const read=async(path,options)=>{
    const tag=new Headers(options.headers).get('if-none-match')
    const call={path,options,tag}
    calls.push(call)
    const custom=override?.(path,options,calls)
    if(custom!==undefined)return custom
    if(path===versionPath)return Response.json(f.v)
    const target=f.routes?.get(path)??f
    if(path===target.path)return html(target.page())
    if(path===target.api)return Response.json(target.search)
    const body=path===f.v.companies?f.rows:path===f.v.community?f.news:null
    if(!body)throw Error('Unexpected request')
    const etag='W/"'+digest(json(body))+'"'
    if(conditional&&tag===etag){
      call.revalidated=true
      return new Response(null,{status:304,headers:{etag}})
    }
    return new Response(json(body),{headers:{'content-type':'application/json',etag}})
  }
  read.calls=calls
  return read
}
const prove=(f,readers=[replica(f),replica(f)],signal)=>replicaProof({company:f.company,readers,signal})

// Two namesakes, distinct routes and a directory ordered differently from
// the receipts. Each member still serves its own live page and search.
function batch(size=3,mode='mixed',version='batch-r1'){
  const routes=new Map()
  const members=Array.from({length:size},(_,i)=>{
    const kind=mode==='mixed'?(i%2?'closed':'community'):mode
    const f=fixture(kind,version,'orchid-'+i,i<2?'Orchid & Co':'Employer '+i)
    f.seed.data.cards[0].id=f.search.cards[0].id=i+1
    f.rows[0].file=asset('company',json(f.seed))
    routes.set(f.path,f)
    routes.set(f.api,f)
    return f
  })
  const rows=members.map(f=>f.rows[0]).reverse()
  const news={version,companies:members.filter(f=>f.v.community).map(f=>f.news.companies[0]).reverse()}
  const v={version,entities:asset('entity-index',version)}
  function seal(){
    v.companies=asset('companies',json(rows))
    v.community=mode==='closed'?null:asset('community',json(news))
    for(const f of members)f.map.companyIndex=v.companies
  }
  seal()
  const companies=members.map(f=>f.company)
  const proofs=()=>members.map(({company,path})=>({...company,profile:{path,index:v.companies}}))
  return {members,companies,proofs,routes,rows,news,v,seal}
}

test('only agreed public artwork travels with a verified receipt',async()=>{
  const f=fixture('community')
  const logo='/map-assets/'+'c'.repeat(24)+'-logo.webp',accent='#FFad74'
  Object.assign(f.rows[0],{logo,inset:true})
  Object.assign(f.seed.profile,{logo,inset:true,accent})
  f.seal()
  const base={path:f.path,index:f.v.companies}
  assert.deepEqual((await prove(f)).profile,{...base,logo,inset:true,accent})
  const other=replica(f,path=>path===f.path?html(f.page().replace(accent,'#000000')):undefined)
  assert.deepEqual((await prove(f,[replica(f),other])).profile,base)
  for(const changed of [{logo:'https://example.org/a.png'},{inset:1},{accent:'url(unknown)'}]){
    Object.assign(f.seed.profile,{logo,inset:true,accent},changed)
    assert.deepEqual((await prove(f)).profile,base)
  }
})

test('all readers serve the right live page and ordinary org search between two stable version reads',async()=>{
  for(const mode of ['closed','community','unrelated']){
    const f=fixture(mode)
    const readers=[replica(f),replica(f),replica(f)]
    const input=structuredClone(f.company)
    input.profile.logo='discard'
    assert.deepEqual(await replicaProof({company:input,readers}),f.proof)
    assert.equal(input.profile.logo,'discard')
    for(const read of readers){
      assert.deepEqual(read.calls.map(c=>c.path),[versionPath,f.v.companies,...(f.v.community?[f.v.community]:[]),
        f.path,f.api,versionPath])
      for(const {path,options} of read.calls){
        assert.match(path,/^\/[^/]/)
        assert(!path.includes(f.company.name))
        assert.equal(options.method,'GET')
        assert.equal(options.credentials,'omit')
        assert.equal(options.referrerPolicy,'no-referrer')
        assert.equal(options.redirect,'error')
        assert.equal(options.cache,'no-store')
        assert.equal(options.body,undefined)
      }
    }
  }
})

test('approved aliases, a missing optional community field and unplaced jobs preserve the identity',async()=>{
  const f=fixture('closed','unplaced')
  delete f.v.community
  f.company.countries=f.rows[0].markets=f.seed.profile.markets=0
  for(const data of [f.search,f.seed.data]){
    data.countries=[]
    data.cards[0].company='Orchid Research'
  }
  f.seal()
  assert.deepEqual(await prove(f),{...f.company,profile:{path:f.path,index:f.v.companies}})
})

test('the same catalog version cannot hide a moving index or a disagreeing third replica',async()=>{
  const f=fixture('community')
  for(const change of [{version:'stale'},{companies:asset('companies','new')},
    {community:null},{entities:asset('entity-index','new')}]){
    for(const when of [1,2]){
      let n=0
      const last=replica(f,path=>{
        if(path===versionPath&&++n===when)return Response.json({...f.v,...change})
      })
      assert.equal(await prove(f,[replica(f),replica(f),last]),null)
      assert.equal(n,when)
    }
  }
})

test('one broken response prevents confirmation even when the first reader succeeds',async()=>{
  const f=fixture('community')
  for(const target of [versionPath,f.v.companies,f.v.community,f.path,f.api]){
    for(const failure of [()=>new Response('unavailable',{status:410}),()=>new Response(null,{status:304}),
      ()=>new Response('{bad',{headers:{'content-type':'application/json'}}),()=>{throw Error('unavailable')}]){
      assert.equal(await prove(f,[replica(f),replica(f,path=>path===target?failure():undefined)]),null)
    }
  }
  const redirected=html(f.page())
  Object.defineProperty(redirected,'redirected',{value:true})
  assert.equal(await prove(f,[replica(f),replica(f,path=>path===f.path?redirected:undefined)]),null)
})

test('neither a duplicate directory entry nor a stale or contradictory community row is evidence',async()=>{
  for(const edit of [
    f=>f.rows.length=0,
    f=>f.rows.push({...f.rows[0]}),
    f=>f.rows.push({...f.rows[0],id:'f'.repeat(20)}),
    f=>f.rows[0].name='Namesake',
    f=>f.rows[0].total++,
    f=>f.rows[0].markets--,
    f=>f.rows[0].path='/map/company/another',
    f=>f.news.version='stale',
    f=>f.news.companies.length=0,
    f=>f.news.companies.push({...f.news.companies[0]}),
    f=>f.news.companies[0].matches++,
    f=>f.news.companies[0].countries--,
    f=>f.news.companies[0].profile.path='/map/company/another',
    f=>f.news.companies[0].org='e'.repeat(20),
    f=>f.news.companies[0].name='Namesake',
    f=>f.news.companies.push({}),
    f=>f.v.community=null
  ]){
    const f=fixture('community','bad-directory')
    edit(f)
    f.seal()
    assert.equal(await prove(f),null,String(edit))
  }
})

test('a successful HTML response must actually hydrate this company on this edition',async()=>{
  for(const edit of [
    f=>f.seed.profile.id='b'.repeat(20),
    f=>f.seed.profile.path='/map/company/other',
    f=>f.seed.profile.version='old',
    f=>f.seed.profile.total++,
    f=>f.seed.profile.name='Namesake',
    f=>f.seed.data.matches++,
    f=>f.seed.data.cards=[],
    f=>f.seed.data.meta.version='old',
    f=>f.state.org='f'.repeat(20),
    f=>f.map.companyIndex=asset('companies','stale'),
    f=>f.page=()=>'<h1>Orchid &amp; Co</h1><!--'+script('company-seed',f.seed)+'-->',
    f=>f.page=()=>script('company-seed',f.seed)+script('company-seed',f.seed)
  ]){
    const f=fixture()
    edit(f)
    assert.equal(await prove(f),null,String(edit))
  }
})

test('rejects empty, mixed, count-only, stale or geographically inconsistent ordinary results',async()=>{
  for(const edit of [data=>data.meta.version='old',data=>data.matches++,data=>data.total++,
    data=>data.countries.pop(),data=>data.cards=[],data=>delete data.cards,
    data=>data.cards[0].company='Other',data=>data.cards[0].org='d'.repeat(20),
    data=>delete data.cards[0].org,data=>delete data.cards[0].id,data=>data.cards[0].id++]){
    const f=fixture()
    edit(f.search)
    assert.equal(await prove(f),null,String(edit))
  }
})

test('a different first page under identical counts fails while a change in ordering is harmless',async()=>{
  const f=fixture('closed','two-cards')
  f.company.matches=f.rows[0].total=f.seed.profile.total=2
  for(const data of [f.search,f.seed.data]){
    data.total=data.matches=2
    data.cards.push({...data.cards[0],id:32})
  }
  f.search.cards.reverse()
  f.seal()
  assert.equal((await prove(f))?.matches,2)
  const different=replica(f,path=>{
    if(path===f.path)return html(f.page().replace('"id":32','"id":33'))
    if(path===f.api)return Response.json({...f.search,cards:[{...f.search.cards[0],id:33},f.search.cards[1]]})
  })
  assert.equal(await prove(f,[replica(f),different]),null)
  f.search.cards[0].id=f.search.cards[1].id
  assert.equal(await prove(f),null)
})

test('only immutable dictionaries are reused and each reader must still answer',async()=>{
  const f=fixture('community','revalidation')
  const a=replica(f,null,true),b=replica(f,null,true)
  for(let i=0;i<2;i++)assert.deepEqual(await prove(f,[a,b]),f.proof)
  assert.equal(a.calls.filter(c=>c.revalidated).length,2)
  assert.equal(b.calls.filter(c=>c.revalidated).length,4)
  for(const read of [a,b]){
    for(const target of [f.api,f.path,versionPath]){
      const fresh=read.calls.filter(c=>c.path===target)
      assert.equal(fresh.length,target===versionPath?4:2)
      assert(fresh.every(c=>!c.tag))
    }
  }
  for(const status of [304,404,410]){
    const missing=replica(f,path=>path===f.v.companies?
      new Response(null,{status,headers:{etag:'W/"other"'}}):undefined)
    assert.equal(await prove(f,[a,missing]),null)
  }
  const conflicting=replica(f,path=>path===f.v.companies?Response.json([...f.rows,
    {...f.rows[0],id:'e'.repeat(20),slug:'other',path:'/map/company/other'}]):undefined)
  assert.equal(await prove(f,[a,conflicting]),null)
})

test('bad input and unsafe paths never reach an arbitrary route',async()=>{
  const f=fixture(),r=replica(f)
  for(const readers of [[],[r],[r,r],[r,null],new Array(2),null])
    assert.equal(await prove(f,readers),null)
  for(const patch of [{name:''},{org:'not-an-org'},{org:f.company.org+'&q=other'},
    {matches:0},{matches:1.2},{version:''},{countries:-1},{profile:null},
    ...['//remote.test','https://remote.test/','/map/company/../elsewhere','/map/company/a%2Fb',
      '/map/company/a?ref=private','/map/company/new#jobs'].map(path=>({profile:{path}}))])
    assert.equal(await replicaProof({company:{...f.company,...patch},readers:[r,replica(f)]}),null)
  assert.equal(r.calls.length,0)
  for(const patch of [{companies:'//invalid.test/companies.json'},{companies:f.path},
    {companies:f.v.companies+'?x=1'},{community:'/map/intake/progress'},{entities:'not-a-dictionary'}]){
    const broken=replica(f,()=>Response.json({...f.v,...patch}))
    assert.equal(await prove(f,[broken,r]),null)
    assert.deepEqual(broken.calls.map(c=>c.path),[versionPath])
  }
  assert.equal(await replicaProof(null),null)
  assert.equal(await prove(f,[r,replica(f)],{}),null)
})

test('declared and streamed size overruns cancel the body, even with content encoding',async()=>{
  const f=fixture()
  for(const [target,headers] of [
    [versionPath,{'content-length':'100000000'}],
    [f.path,{'content-encoding':'gzip','content-length':'40'}],
    [f.api,{}]
  ]){
    let cancelled=false,chunks=0
    const tooBig=replica(f,path=>{
      if(path!==target)return
      return new Response(new ReadableStream({
        pull(controller){
          if(++chunks>40)throw Error('Reader did not enforce a byte budget')
          controller.enqueue(new Uint8Array(64*1024))
        },
        cancel(){cancelled=true}
      }),{headers:{'content-type':path===f.path?'text/html':'application/json',...headers}})
    })
    assert.equal(await prove(f,[tooBig,replica(f)]),null)
    assert.equal(cancelled,true)
    assert(chunks<(target===versionPath?2:24))
  }
})

test('an aborted proof never starts another request, including with a stalled reader',async()=>{
  const f=fixture(),r=replica(f)
  assert.equal(await prove(f,[r,replica(f)],AbortSignal.abort()),null)
  assert.equal(r.calls.length,0)
  const controller=new AbortController()
  const pending=Promise.withResolvers()
  const stalled=replica(f,()=>pending.promise)
  const proof=prove(f,[stalled,r],controller.signal)
  controller.abort()
  assert.equal(await proof,null)
  pending.resolve(Response.json(f.v))
  await flush()
  assert.equal(stalled.calls.length,1)
  assert.equal(r.calls.length,0)
})

test('cancellation during a response body or the final version check never confirms the company',async()=>{
  const f=fixture()
  const controller=new AbortController()
  let cancelled=false
  const partial=replica(f,(path,options)=>{
    if(path!==f.api)return
    assert.equal(options.signal,controller.signal)
    return new Response(new ReadableStream({
      pull(){controller.abort()},
      cancel(){cancelled=true}
    }),{headers:{'content-type':'application/json'}})
  })
  assert.equal(await prove(f,[partial,replica(f)],controller.signal),null)
  await flush()
  assert.equal(cancelled,true)
  const late=new AbortController()
  let versions=0
  const last=replica(f,path=>{if(path===versionPath&&++versions===2)late.abort()})
  assert.equal(await prove(f,[replica(f),last],late.signal),null)
  assert.equal(versions,2)
})

test('one shared directory read per replica brackets the whole batch, even with a warm cache',async()=>{
  for(const [size,mode] of [[1,'closed'],[3,'mixed'],[25,'community'],[26,'community'],[65,'community'],[160,'community']]){
    const f=batch(size,mode,'measure-'+size)
    const directories=[f.v.companies,...(f.v.community?[f.v.community]:[])]
    const paths=[versionPath,...directories,...f.members.flatMap(m=>[m.path,m.api]),versionPath]
    const versionReads=[[0,versionPath],[1,versionPath]]
    for(const warm of [false,true]){
      const trace=[],{signal}=new AbortController()
      const readers=[0,1].map(i=>replica(f,path=>{trace.push([i,path])},true))
      assert.deepEqual(await replicaProofBatch({companies:f.companies,readers,signal}),f.proofs())
      assert.equal(getEventListeners(signal,'abort').length,0)
      assert.deepEqual(trace.slice(0,2),versionReads)
      assert.deepEqual(trace.slice(-2),versionReads)
      for(const [i,read] of readers.entries()){
        assert.deepEqual(read.calls.map(c=>c.path),paths)
        assert.equal(read.calls.length,2+directories.length+2*size)
        if(warm||i===1)assert.deepEqual(read.calls.filter(c=>c.revalidated).map(c=>c.path),directories)
        for(const {options} of read.calls){
          assert.equal(options.method,'GET')
          assert.equal(options.credentials,'omit')
          assert.equal(options.redirect,'error')
          assert.equal(options.referrerPolicy,'no-referrer')
          assert.equal(options.cache,'no-store')
          assert.equal(options.body,undefined)
        }
      }
    }
  }
})

test('the single and batch APIs agree on aliases, unrelated community entries and the served profile',async()=>{
  const f=fixture('unrelated','batch-single')
  f.search.cards[0].company=f.seed.data.cards[0].company='Orchid Research'
  const readers=[replica(f),replica(f)]
  const proof=await prove(f,readers)
  assert.deepEqual(proof,f.proof)
  assert.deepEqual(await replicaProofBatch({companies:[f.company],readers}),[proof])
})

test('invalid batches, duplicate identities or paths and mixed editions are rejected before any request',async()=>{
  const f=batch(),readers=[replica(f),replica(f)]
  const [a,b]=f.companies
  for(const companies of [null,undefined,{},[],batch(161).companies,[a,null],[a,,b],[a,a],
    [a,{...b,org:a.org}],[a,{...b,profile:a.profile}],[a,{...b,version:'unrelated'}],
    [a,{...b,matches:0}],[a,{...b,profile:{path:'/map/company/other?private=1'}}]]){
    assert.equal(await replicaProofBatch({companies,readers}),null)
  }
  assert.equal(await replicaProofBatch(null),null)
  assert.equal(await replicaProofBatch({companies:f.companies,readers:[readers[0],readers[0]]}),null)
  assert.deepEqual(readers.map(r=>r.calls.length),[0,0])
})

test('company inputs and reader order are captured before an asynchronous read can change them',async()=>{
  const f=batch(),companies=structuredClone(f.companies)
  companies[1].profile.logo='discard'
  const readers=[replica(f,path=>{
    if(path===f.v.companies){
      companies[1].profile.path='/outside'
      companies[2].org='other'
      companies.reverse()
      readers.pop()
    }
  }),replica(f)]
  const second=readers[1]
  assert.deepEqual(await replicaProofBatch({companies,readers}),f.proofs())
  assert.equal(second.calls.at(-1).path,versionPath)
})

test('a late change on either replica invalidates all receipts, even if the catalog version is unchanged',async()=>{
  const f=batch()
  for(const change of [{version:'next'},{companies:asset('companies','next')},
    {community:null},{entities:asset('entity-index','next')}]){
    for(const target of [0,1]){
      let finished=false,detected=false
      const readers=[0,1].map(i=>replica(f,path=>{
        if(i===1&&path===f.members.at(-1).api)finished=true
        if(i===target&&path===versionPath&&finished){
          detected=true
          return Response.json({...f.v,...change})
        }
      }))
      assert.equal(await replicaProofBatch({companies:f.companies,readers}),null)
      assert.equal(detected,true)
    }
  }
})

test('a missing or contradictory directory entry blocks all profiles before fetching any page',async()=>{
  for(const change of [
    f=>f.rows.shift(),
    f=>f.rows[0].total++,
    f=>f.rows[0].community=false,
    f=>f.news.companies.pop(),
    f=>f.news.companies.at(-1).countries++,
    f=>f.news.companies.push(f.news.companies[0]),
    f=>f.news.companies[0].profile.path=f.members[1].path,
    f=>f.news.companies.push({...f.news.companies[0],org:'f'.repeat(20),profile:{path:f.members[1].path}})
  ]){
    const f=batch()
    change(f)
    f.seal()
    const readers=[replica(f),replica(f)]
    assert.equal(await replicaProofBatch({companies:f.companies,readers}),null)
    assert.ok(readers.every(r=>r.calls.every(c=>!f.routes.has(c.path))))
  }
})

test('one bad final page or search rejects the entire batch and a fresh retry can succeed',async()=>{
  const f=batch(),last=f.members.at(-1),first=f.members[0]
  const changed=structuredClone(last.search)
  changed.cards[0].id+=100
  for(const override of [
    path=>path===last.path?html(first.page()):undefined,
    path=>path===last.api?Response.json(first.search):undefined,
    path=>path===last.api?new Response(null,{status:404}):undefined,
    path=>path===last.api?Response.json(changed):undefined,
    path=>{
      if(path===last.path)return html(script('company-seed',{profile:last.seed.profile,data:changed}))
      if(path===last.api)return Response.json(changed)
    }
  ]){
    const readers=[replica(f),replica(f,override)]
    assert.equal(await replicaProofBatch({companies:f.companies,readers}),null)
    assert.ok(readers[1].calls.some(c=>c.path===last.path))
  }
  assert.deepEqual(await replicaProofBatch({companies:f.companies,readers:[replica(f),replica(f)]}),f.proofs())
})

test('independent directory bytes must agree even when neither response can populate the cache',async()=>{
  for(const kind of ['companies','community']){
    const f=batch()
    const path=f.v[kind]=asset(kind,'unmatched-body')
    if(kind==='companies')for(const member of f.members)member.map.companyIndex=path
    const reordered=kind==='companies'?f.rows.toReversed():{...f.news,companies:f.news.companies.toReversed()}
    const other=replica(f,url=>url===path?Response.json(reordered):undefined)
    assert.equal(await replicaProofBatch({companies:f.companies,readers:[replica(f),other]}),null)
    assert.equal(other.calls.at(-1).path,path)
  }
})

test('a short body or failed stream cleanup cannot confirm a partially checked batch',async()=>{
  const f=batch(),last=f.members.at(-1),body=json(last.search)
  let cancelled=false
  for(const failure of ['short','cleanup']){
    const other=replica(f,path=>{
      if(path!==last.api)return
      if(failure==='short')return new Response(body,{headers:{
        'content-type':'application/json','content-length':String(Buffer.byteLength(body)+1)
      }})
      return new Response(new ReadableStream({
        cancel(){cancelled=true;throw Error('Transport closed')}
      }),{status:410})
    })
    const {signal}=new AbortController()
    assert.equal(await replicaProofBatch({companies:f.companies,readers:[replica(f),other],signal}),null)
    assert.equal(other.calls.at(-1).path,last.api)
    assert.equal(getEventListeners(signal,'abort').length,0)
  }
  assert.equal(cancelled,true)
})

test('artwork consensus is per profile and a third reader cannot undo a disagreement',async()=>{
  const f=batch()
  const artwork=f.members.map((member,i)=>{
    const logo='/map-assets/'+digest(member.path)+'-logo.webp',inset=i!==0,accent='#33cc88'
    Object.assign(member.rows[0],{logo,inset})
    Object.assign(member.seed.profile,{logo,inset,accent})
    return {logo,inset,accent}
  })
  f.seal()
  const middle=f.members[1]
  const changed=replica(f,path=>path===middle.path?html(middle.page().replace('#33cc88','#654321')):undefined)
  const expected=f.proofs()
  for(const i of [0,2])Object.assign(expected[i].profile,artwork[i])
  assert.deepEqual(await replicaProofBatch({companies:f.companies,readers:[replica(f),changed,replica(f)]}),expected)
})

test('cancellation discards every result before, during or after the last profile is served',{timeout:2000},async()=>{
  const f=batch(),companies=f.companies,read=replica(f)
  assert.equal(await replicaProofBatch({companies,readers:[read,replica(f)],signal:AbortSignal.abort()}),null)
  assert.equal(read.calls.length,0)

  const controller=new AbortController(),started=Promise.withResolvers(),delayed=Promise.withResolvers()
  const last=f.members.at(-1)
  const stalled=replica(f,(path,options)=>{
    if(path===last.path){
      started.resolve(options.signal)
      return delayed.promise
    }
  })
  const pending=replicaProofBatch({companies,readers:[read,stalled],signal:controller.signal})
  assert.equal(await started.promise,controller.signal)
  controller.abort()
  assert.equal(await pending,null)
  delayed.resolve(html(last.page()))
  await flush()
  assert.equal(stalled.calls.at(-1).path,last.path)
  assert.equal(read.calls.at(-1).path,last.api)

  const late=new AbortController()
  const end=replica(f,(path,options,calls)=>{
    if(path===versionPath&&calls.length>1)late.abort()
  })
  assert.equal(await replicaProofBatch({companies,readers:[replica(f),end],signal:late.signal}),null)
  assert.equal(late.signal.aborted,true)
})
