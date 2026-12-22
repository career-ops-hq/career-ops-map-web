import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {createCanvas} from '@napi-rs/canvas'
import {digest} from '../artifacts.mjs'
import {companyArtwork} from '../intake/artwork.mjs'
import {kitReader} from '../intake/company-kit.mjs'
import {asSource} from '../intake/snapshot.mjs'
import {openInbox} from '../intake/store.mjs'
import {enrichVerifiedArtwork} from '../intake/verified-artwork.mjs'

const domain='north.example',brandName='North Works'
function company(slug='north',name=brandName,host=domain){
  const url='https://jobs.ashbyhq.com/'+slug
  const source={kind:'employer_board',ats:'ashby',board:slug,posting_id:slug+'-role'}
  const cards=[{id:'jc_'+digest(slug),title:'Designer',employer:{name},source,
    url:url+'/'+source.posting_id,locations:['Madrid'],listing:{first_seen_at:'2026-12-18T12:00:00Z',state:'listed'}}]
  return {url,key:['board','ashby','',slug].join('\n'),profile:{name,domain:host},cards}
}

const asset=part=>({url:'https://img.logo.dev/assets/'+part+'?private=fixture'})
function profile(extra={}){
  return Response.json({data:{status:'ready',name:brandName,domain,colors:[{hex:'#509dec'}],...extra}})
}
function image(){
  const canvas=createCanvas(128,128)
  const paint=canvas.getContext('2d')
  paint.fillStyle='#3366dd'
  paint.fillRect(0,0,128,128)
  return new Response(canvas.toBuffer('image/png'),{headers:{'content-type':'image/png'}})
}

function fixture(t){
  const directory=mkdtempSync(join(tmpdir(),'verified-artwork-'))
  t.after(()=>rmSync(directory,{recursive:true,force:true}))
  function inbox(fn){
    const store=openInbox(directory)
    try{return fn(store)}finally{store.close()}
  }
  function inspect(fn){
    const db=new DatabaseSync(join(directory,'inbox.sqlite'),{readOnly:true})
    try{return fn(db)}finally{db.close()}
  }
  function costs(){
    return inspect(db=>['kit_spend','spend','kit_pending','brand_search'].map(
      table=>db.prepare('SELECT count(*) AS n FROM '+table).get().n))
  }
  const read=row=>inspect(db=>kitReader(db)(asSource(row),file=>'/assets/'+file))
  const calls=[]
  function run({request=()=>profile(),...options}={}){
    return enrichVerifiedArtwork({directory,reading:company(),reviewed:{domain,brandName},credits:5,
      token:'synthetic-only',signal:new AbortController().signal,assertCurrent(){},...options,
      request(url,init){
        const target=new URL(url)
        calls.push({target,init,costs:costs()})
        return request(target,init)
      }})
  }
  return {directory,run,calls,inbox,inspect,costs,read}
}

test('one reservation buys a durable kit for a verified alias, reusable without credit',async t=>{
  const {run,calls,read,inspect,costs}=fixture(t)
  const reading=company('north-eu','North Works Europe',null)
  reading.cards[0].employer.website='https://www.north.example/'
  const before=structuredClone(reading)
  const request=url=>url.hostname==='api.logo.dev'?profile({description:'We make maps.',
    logo:asset('tile'),brandmark:asset('mark'),social_banners:[asset('banner')]}):image()
  assert.deepEqual(await run({reading,request}),{state:'stored'})
  assert.deepEqual(reading,before)
  assert.equal(calls.length,4)
  assert.equal(calls[0].target.href,'https://api.logo.dev/v2/brands?domain=north.example&nosubscribe=true')
  assert.equal(calls[0].init.headers.authorization,'Bearer synthetic-only')
  assert.deepEqual(calls[0].costs,[1,0,0,0])
  assert.ok(calls.slice(1).every(({target,init})=>target.origin==='https://img.logo.dev'&&
    init.redirect==='error'&&init.credentials==='omit'&&!init.headers))
  const {fields,card}=read(reading)
  assert.equal(fields.domain,domain)
  assert.equal(fields.bio,'We make maps.')
  assert.deepEqual(fields.colors,['#509dec'])
  assert.equal(fields.logo,'/assets/logo.webp')
  assert.equal(fields.banner,'/assets/banner.webp')
  assert.equal(card.brand.mark,'/assets/brandmark.webp')
  const metadata=inspect(db=>db.prepare('SELECT metadata FROM kit').get().metadata)
  assert.doesNotMatch(JSON.stringify({fields,card,metadata}),/private=|synthetic-only|logo\.dev|jc_/)
  assert.deepEqual(await run({reading}),{state:'reused'})
  assert.deepEqual(await run({mode:'logo',credits:0,token:undefined}),{state:'reused'})
  assert.deepEqual(read(company()).fields,fields)
  assert.equal(calls.length,4)
  assert.deepEqual(costs(),[1,0,0,0])
})

test('incomplete or conflicting evidence cannot create a binding or spend credits',async t=>{
  const {run,calls,inbox,inspect,costs}=fixture(t)
  inbox(()=>{})
  for(const change of [
    row=>row.complete=false,row=>row.cards=[],row=>row.cards.push(row.cards[0]),
    row=>row.key+='x',row=>row.cards[0].source.board='other',row=>row.cards[0].listing.state='closed',
    row=>row.profile.domain='other.example',row=>row.cards[0].employer.name='Other',
    row=>row.cards[0].employer.website='https://other.example/',
    row=>row.profile.art={board:row.url,ats:'ashby',website:'other.example'}
  ]){
    const reading=company()
    change(reading)
    assert.deepEqual(await run({reading}),{state:'blocked'})
  }
  for(const reviewed of [null,{}, {domain,brandName:''},{domain,brandName,board:company('other').url},
    {domain:'www.north.example',brandName},{domain:'jobs.ashbyhq.com',brandName}]){
    assert.deepEqual(await run({reading:company('north',brandName,null),reviewed}),{state:'blocked'})
  }
  assert.equal(inspect(db=>db.prepare('SELECT count(*) AS n FROM brand_binding').get().n),0)
  assert.deepEqual(costs(),[0,0,0,0])
  assert.equal(calls.length,0)
})

test('a different domain, employer or tenant name cannot replace an existing review',async t=>{
  const {run,calls,read,costs}=fixture(t)
  assert.deepEqual(await run(),{state:'stored'})
  assert.deepEqual(await run({reviewed:{domain,brandName:'Other'}}),{state:'blocked'})
  assert.deepEqual(await run({reading:company('north','Other')}),{state:'blocked'})
  assert.deepEqual(await run({reading:company('north',brandName,null),
    reviewed:{domain:'other.example',brandName},credits:10}),{state:'blocked'})
  const other=company('other','Other')
  assert.deepEqual(await run({reading:other,reviewed:{domain,brandName:'Other'}}),{state:'blocked'})
  assert.notDeepEqual(read(other).fields.colors,['#509dec'])
  assert.deepEqual(read(company()).fields.colors,['#509dec'])
  assert.equal(calls.length,1)
  assert.deepEqual(costs(),[1,0,0,0])
})

for(const mode of ['kit','logo']){
  const credits=mode==='kit'?5:2
  const costsAfter=mode==='kit'?[1,0,0,0]:[0,1,0,0]

  test(mode+' holds its reservation against concurrent boards, products and a restart',async t=>{
    const {run,calls,costs,read}=fixture(t)
    const pending=Promise.withResolvers()
    const first=run({mode,credits,request:url=>url.hostname==='api.logo.dev'?pending.promise:image()})
    await new Promise(resolve=>setImmediate(resolve))
    const other={reading:company('south','South Works','south.example'),
      reviewed:{domain:'south.example',brandName:'South Works'}}
    try{
      assert.equal(calls.length,1)
      assert.deepEqual(calls[0].costs,costsAfter)
      assert.equal(calls[0].target.pathname,mode==='kit'?'/v2/brands':'/v2/brands/logo')
      const races=await Promise.all([
        run({mode:'logo',credits:20}),run({mode:'kit',credits:20}),
        run({mode,credits:20,reading:company('second')}),run({mode,credits,...other})
      ])
      for(const result of races)assert.deepEqual(result,{state:'blocked'})
      assert.equal(calls.length,1)
    }finally{
      pending.resolve(mode==='kit'?profile():Response.json({data:asset('tile')}))
    }
    assert.deepEqual(await first,{state:'stored'})
    if(mode==='logo')assert.equal(read(company()).fields.logo,'/assets/logo.webp')
    for(const product of ['kit','logo']){
      assert.deepEqual(await run({mode:product,credits:20}),{state:'reused'})
    }
    assert.deepEqual(await run({mode,credits,...other}),{state:'blocked'})
    assert.deepEqual(costs(),costsAfter)
    assert.equal(calls.filter(({target})=>target.hostname==='api.logo.dev').length,1)
  })

  test(mode+' rejects insufficient credit and respects a prior durable reservation in either mode',async t=>{
    const {run,inbox,calls,costs}=fixture(t)
    for(const options of [{credits:credits-1},{credits:-1},{credits:2.5},{token:''},{token:undefined}]){
      assert.deepEqual(await run({mode,credits,...options}),{state:'blocked'})
    }
    assert.deepEqual(costs(),[0,0,0,0])
    assert.equal(inbox(store=>mode==='kit'?store.reserveKit(domain,1):store.reserve(domain,1)),true)
    for(const product of ['kit','logo']){
      assert.deepEqual(await run({mode:product,credits:20}),{state:'blocked'})
    }
    assert.equal(calls.length,0)
    assert.deepEqual(costs(),costsAfter)
  })

  test(mode+' never retries an uncertain charge after reopening the inbox',async t=>{
    const {run,calls,costs}=fixture(t)
    const reading=company(),before=structuredClone(reading)
    assert.deepEqual(await run({reading,mode,request(){throw Error('Private provider error')}}),{state:'unavailable'})
    assert.deepEqual(reading,before)
    for(const product of ['kit','logo'])
      assert.deepEqual(await run({mode:product,credits:20}),{state:'blocked'})
    assert.equal(calls.length,1)
    assert.deepEqual(costs(),costsAfter)
  })
}

// The ordinary publisher shares the inbox but does not run the operator's preflight.
function publisher(store,reading,kit){
  return companyArtwork({store,artwork:()=>null,
    core:{aggregatorDomains:new Set(),candidate:()=>({ats:'ashby'})},
    reviewed:()=>({domain,brandName}),trial:{profile:()=>reading.profile},
    kit:{allowPaid:true,limit:1,token:'synthetic-only',...kit}})
}

test('a failed verified logo blocks a paid kit repair but still allows a reviewed local kit',async t=>{
  const {directory,run,calls,costs,read}=fixture(t)
  const reading=company(),source=asSource(reading)
  let requests=0
  async function repair(lookup){
    const store=openInbox(directory)
    try{
      const {repairIcon}=publisher(store,reading,{lookup,request(){requests++;return profile()}})
      return await repairIcon(source,new AbortController().signal)
    }finally{store.close()}
  }
  assert.deepEqual(await run({mode:'logo',credits:2,request(){throw Error('Uncertain logo')}}),{state:'unavailable'})
  assert.equal(await repair(),false)
  assert.equal(requests,0)
  assert.deepEqual(await run({mode:'kit',credits:50}),{state:'blocked'})
  assert.deepEqual(costs(),[0,1,0,0])

  assert.equal(await repair(()=>({bio:'Reviewed locally.'})),true)
  assert.deepEqual(await run({mode:'kit'}),{state:'reused'})
  assert.equal(read(reading).fields.bio,'Reviewed locally.')
  assert.equal(requests,0)
  assert.equal(calls.length,1)
  assert.deepEqual(costs(),[0,1,0,0])
})

test('after reopening, the verified action cannot spend or consume a pending publisher kit',async t=>{
  const {directory,run,calls,costs}=fixture(t)
  const reading=company(),source=asSource(reading),signal=new AbortController().signal
  let time=Date.UTC(2026,0,1),requests=0
  const connect=()=>openInbox(directory,{now:()=>time})
  const kit={request(){
    if(++requests===1)return Response.json({data:{status:'not_indexed'}},{status:202,headers:{'retry-after':'10'}})
    return profile()
  }}
  const first=connect()
  try{
    await publisher(first,reading,kit).logoFor(source,signal,{profile:reading.profile})
  }finally{first.close()}
  assert.deepEqual(costs(),[1,0,1,0])
  for(const mode of ['logo','kit'])assert.deepEqual(await run({mode,credits:50}),{state:'blocked'})
  assert.deepEqual(costs(),[1,0,1,0])

  const reopened=connect()
  try{
    const pending=reopened.nextKit([source])
    assert.equal(pending.wait,10000)
    const {completeKit}=publisher(reopened,reading,kit)
    time+=pending.wait
    assert.equal(await completeKit(pending,signal),true)
    assert.equal(await completeKit(pending,signal),false)
  }finally{reopened.close()}
  assert.deepEqual(await run(),{state:'reused'})
  assert.equal(calls.length,0)
  assert.equal(requests,2)
  assert.deepEqual(costs(),[1,0,0,0])
})

test('indexing, unavailable, empty and mismatched profiles never schedule a retry or a logo',async t=>{
  for(const request of [
    ()=>new Response(null,{status:503}),
    ()=>Response.json({data:{status:'not_indexed'}},{status:202,headers:{'retry-after':'10'}}),
    ()=>profile({colors:[]}),()=>profile({name:'Other',logo:asset('tile')}),
    ()=>profile({domain:'other.example',logo:asset('tile')})
  ]){
    const {run,calls,costs,inbox}=fixture(t)
    assert.deepEqual(await run({request}),{state:'unavailable'})
    assert.deepEqual(await run({mode:'logo'}),{state:'blocked'})
    assert.deepEqual(await run(),{state:'blocked'})
    assert.equal(inbox(store=>store.hasKit(asSource(company()))),false)
    assert.equal(calls.length,1)
    assert.deepEqual(costs(),[1,0,0,0])
  }
})

test('the current review and a live signal are required before binding and through persistence',async t=>{
  const {run,calls,inbox,inspect}=fixture(t)
  inbox(()=>{})
  for(const options of [
    {signal:AbortSignal.abort()},{signal:{}},{assertCurrent:undefined},{assertCurrent:()=>false},
    {assertCurrent(){throw Error('Private revision')}}, {assertCurrent:async()=>false}
  ])assert.deepEqual(await run(options),{state:'blocked'})
  assert.equal(inspect(db=>db.prepare('SELECT count(*) AS n FROM brand_binding').get().n),0)
  assert.equal(calls.length,0)

  for(const reason of ['abort','revoked','changed','board']){
    const {run,calls,costs,inbox}=fixture(t)
    const control=new AbortController(),reviewed={domain,brandName}
    let current=true
    const result=await run({reviewed,signal:control.signal,
      assertCurrent(){if(!current)throw Error('Private revision')},
      request(){
        if(reason==='abort')control.abort()
        if(reason==='revoked')current=false
        if(reason==='changed')reviewed.domain='other.example'
        if(reason==='board')reviewed.board=company('other').url
        return profile({logo:asset('tile')})
      }})
    assert.deepEqual(result,{state:'blocked'})
    assert.equal(inbox(store=>store.hasKit(asSource(company()))),false)
    assert.deepEqual(await run({mode:'logo'}),{state:'blocked'})
    assert.deepEqual(costs(),[1,0,0,0])
    assert.equal(calls.length,1)
  }
})

test('a cached domain logo remains free when a later run asks for a full kit',async t=>{
  const {run,inbox,calls,costs,read}=fixture(t)
  const bytes=createCanvas(80,80)
  bytes.getContext('2d').fillRect(0,0,80,80)
  inbox(store=>store.saveBrand(domain,{source:'cache',bytes:bytes.toBuffer('image/webp')}))
  assert.deepEqual(await run({mode:'logo',credits:0}),{state:'reused'})
  assert.deepEqual(await run(),{state:'reused'})
  assert.equal(read(company()).fields.logo,'/assets/logo.webp')
  assert.equal(calls.length,0)
  assert.deepEqual(costs(),[0,0,0,0])
})

test('an earlier logo purchase can serve a second verified tenant of the exact employer',async t=>{
  const {run,calls,costs,read}=fixture(t)
  const request=url=>url.hostname==='api.logo.dev'?Response.json({data:asset('tile')}):image()
  assert.deepEqual(await run({mode:'logo',request}),{state:'stored'})
  const other=company('other','Other')
  assert.deepEqual(await run({reading:other,reviewed:{domain,brandName:'Other'}}),{state:'blocked'})
  assert.equal(read(other).fields.logo,'/assets/initials.webp')
  const reading=company('north-eu','North Works Europe')
  assert.deepEqual(await run({reading,credits:0,token:undefined}),{state:'reused'})
  assert.equal(read(reading).fields.logo,'/assets/logo.webp')
  assert.equal(calls.length,2)
  assert.deepEqual(costs(),[0,1,0,0])
})

test('a board-only tile cannot cross even two verified tenants of the same employer',async t=>{
  const {run,inbox,calls,read,costs}=fixture(t)
  const source=asSource(company())
  inbox(store=>{
    store.bindBrand(source,domain,brandName)
    store.saveBrand(source.brandKey,{bytes:Buffer.from('local board tile'),source:'board'})
  })
  const reading=company('north-eu')
  assert.deepEqual(await run({mode:'logo'}),{state:'reused'})
  assert.deepEqual(await run({reading,mode:'logo',credits:0}),{state:'blocked'})
  assert.equal(read(reading).fields.logo,'/assets/initials.webp')
  assert.equal(inbox(store=>store.brand(asSource(reading).brandKey)),null)
  assert.equal(calls.length,0)
  assert.deepEqual(costs(),[0,0,0,0])
})

test('a review withdrawn before reservation leaves the entire allowance available',async t=>{
  const {run,calls,costs}=fixture(t)
  for(const mode of ['kit','logo']){
    let approved=true
    const pending=run({mode,assertCurrent:()=>approved})
    approved=false
    assert.deepEqual(await pending,{state:'blocked'})
  }
  assert.equal(calls.length,0)
  assert.deepEqual(costs(),[0,0,0,0])
  assert.deepEqual(await run(),{state:'stored'})
  assert.deepEqual(costs(),[1,0,0,0])
})
