// Run the actual registry and MCP modules offline. The only substitute for
// a provider is a transport with a finite set of synthetic public answers.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {join} from 'node:path'
import {pathToFileURL} from 'node:url'
import address from '../public/intake.js'
import {validLookup} from '../intake/lookup.mjs'
import {registry} from '../intake/registry.mjs'
import {registryReader} from '../intake/reader.mjs'
import {localMcp} from '../intake/mcp.mjs'
import {supportedBoards} from '../intake/board-work.mjs'
import {readings} from './fixtures/board-readings.mjs'

const root=process.env.MAP_TEST_REGISTRY_ROOT
const integration={skip:!root&&'MAP_TEST_REGISTRY_ROOT is not set'}
async function worker(ats,{change,systems,cooldowns}={}){
  const {fakeClock}=await import(pathToFileURL(join(root,'catalog/clock.mjs')))
  const clock=fakeClock('2026-12-10T10:00:00Z')
  const core=await registry(root),fixture=readings[ats]
  const calls=[],holds=[]
  const transport=async(url,init)=>{
    calls.push(url)
    const reply=fixture.respond(url,init)
    return change?change(reply,url,init):reply
  }
  const read=await registryReader(root,{transport,clock,systems,cooldowns})
  const board=fixture.board,candidate=core.candidate(board)
  assert.equal(candidate?.ats,ats)
  const run=options=>read(board,candidate,{onHold:reason=>holds.push(reason),...options})
  return {calls,holds,clock,run,read,candidate,board}
}

for(const [ats,fixture] of Object.entries(readings)){
  test(ats+' routes a canonical board through the registry and local MCP',integration,async()=>{
    const {calls,run,read,candidate,board}=await worker(ats)
    if(ats==='taleez'||ats==='homerun'){
      // In this registry version completeness remains unproven. Do not
      // fetch a list that we cannot publish, even if it is parseable.
      assert.equal(read.handles(board,candidate),false)
      assert.equal(await run(),null)
      assert.deepEqual(calls,[])
      return
    }
    assert.ok(supportedBoards.includes(ats))
    assert.ok(read.handles(board,candidate))
    const result=await run()
    assert.equal(result?.profile.name,fixture.name)
    assert.equal(result.profile.domain,null)
    assert.equal(result.cards.length,1)
    const [card]=result.cards
    assert.match(card.title,/Software Engineer/)
    assert.match(card.locations.join(' '),/Madrid/)
    assert.equal(card.source.board,candidate.board)
    assert.equal(card.source.ats,ats)
    assert.equal(card.employer.name,fixture.name)
    assert.equal(card.listing.state,'listed')
    const link=address.searchLink(card.url+'?utm_source=tracking#private')
    assert.equal(link.lookup,board)
    assert.equal(link.job,card.url.replace(/\/$/,''))
    assert.equal(validLookup(board,link.job),true)
    assert.match(calls[0],/\/robots\.txt$/)
    assert.equal(calls.length,new Set(calls).size)
    assert.ok(calls.length<=3)
    const verify=await localMcp(root)
    await verify(result)
  })
}

test('a provider switch does not enable untested registry readers',integration,async()=>{
  for(const systems of ['none','greenhouse,lever,ashby']){
    const {read,calls,board,candidate,run}=await worker('personio',{systems})
    assert.equal(read.handles(board,candidate),false)
    assert.equal(await run(),null)
    assert.deepEqual(calls,[])
  }
  await assert.rejects(worker('breezy',{systems:'ashby,workday'}),/MAP_INTAKE_ATS/)
  const {run}=await worker('breezy',{systems:'ashby, breezy'})
  assert.equal((await run()).cards.length,1)
})

test('temporary provider refusals and missing robots evidence keep the receipt in review',integration,async()=>{
  for(const change of [
    reply=>({...reply,status:403}),reply=>({...reply,status:429}),
    reply=>({...reply,headers:{'cf-mitigated':'challenge'}}),
    reply=>({...reply,body:Buffer.from('User-agent: *\nDisallow: /json')}),
    reply=>({...reply,body:Buffer.from('User-agent: *\nCrawl-delay: 600')}),
    reply=>({...reply,status:302,headers:{location:'https://other.invalid/'}}),
    reply=>({...reply,cut:true}),()=>{throw Error('offline')}
  ]){
    const {calls,run}=await worker('breezy',{change})
    assert.equal(await run(),null)
    assert.ok(calls.length>=1&&calls.every(url=>url.endsWith('/robots.txt')))
  }
})

test('each read must have fresh policy evidence, even for the same host',integration,async()=>{
  let repeat=false
  const {run,calls}=await worker('recruitee',{change:(reply,url)=>repeat&&url.endsWith('/robots.txt')?
    {...reply,body:Buffer.from('User-agent: *\nDisallow: /')}:reply})
  assert.equal((await run()).cards.length,1)
  repeat=true
  assert.equal(await run(),null)
  assert.equal(calls.filter(url=>url.endsWith('/robots.txt')).length,2)
  assert.equal(calls.filter(url=>!url.endsWith('/robots.txt')).length,1)
})

test('reject employer changes, replacement listings and foreign public URLs',integration,async()=>{
  for(const [ats,change] of [
    ['workable',data=>{data.name='Another Enterprise'}],
    ['workable',data=>{data.jobs[0].shortcode='XYZ987'}],
    ['workable',data=>{data.jobs[0].url='https://apply.workable.com/other/j/ABC123/'}],
    ['smartrecruiters',data=>{data.content[0].company.name='Another Enterprise'}]
  ]){
    const {run}=await worker(ats,{change:(reply,url)=>{
      if(!url.includes('?'))return reply
      const data=JSON.parse(reply.body)
      change(data)
      return {...reply,body:Buffer.from(JSON.stringify(data))}
    }})
    assert.equal(await run(),null,ats)
  }
})

test('one Workable shortcode in two cities is one job, verified from the account',integration,async()=>{
  const {run}=await worker('workable',{change:(reply,url)=>{
    if(url.endsWith('/robots.txt'))return reply
    const data=JSON.parse(reply.body)
    data.description='<p>Example Observatory Ltd develops precision instruments for astronomers around the world.</p>'
    data.jobs[0].shortlink='https://apply.workable.com/j/ABC123'
    data.jobs.push({...data.jobs[0],city:'Sevilla'})
    return {...reply,body:Buffer.from(JSON.stringify(data))}
  }})
  const result=await run()
  assert.equal(result?.cards.length,1)
  assert.equal(result.cards[0].source.posting_id,'ABC123')
  assert.match(result.profile.intro,/^Example Observatory Ltd develops/)
  assert.equal(result.profile.domain,null)
  assert.match(result.cards[0].locations.join(' '),/Sevilla/)
  const link=address.searchLink('https://apply.workable.com/j/ABC123/?utm_source=tracking#private')
  assert.equal(link.job,'https://apply.workable.com/j/ABC123')
  assert.equal(link.lookup,link.job)
  assert.equal(validLookup(link.lookup,link.job),true)
})

test('a duplicate employer and a cancelled worker both stop before collection',integration,async()=>{
  const {run,calls}=await worker('workable')
  assert.equal(await run({accept:()=>false}),null)
  assert.ok(calls.every(url=>!url.includes('?')))
  const requests=calls.length
  await assert.rejects(run({signal:AbortSignal.abort()}),{name:'AbortError'})
  assert.equal(calls.length,requests)
})

test('Retry-After on one ATS leaves another available and survives reader replacement',integration,async()=>{
  const data=new Map(),cooldowns={get:host=>data.get(host),hold:(host,when)=>data.set(host,when)}
  const busy=await worker('workable',{cooldowns,change:(reply,url)=>url.endsWith('robots.txt')?reply:
    {...reply,status:429,headers:{'retry-after':'900'}}})
  assert.equal(await busy.run(),null)
  assert.deepEqual(busy.holds,['blocked'])
  assert.equal(busy.calls.length,2)
  const next=await worker('workable',{cooldowns})
  assert.equal(await next.run(),null)
  assert.equal(next.calls.length,0)
  assert.deepEqual(next.holds,['blocked'])
  const other=await worker('breezy',{cooldowns})
  assert.equal((await other.run()).cards.length,1)
  next.clock.advance(1000000)
  assert.equal((await next.run()).cards.length,1)
})

test('Personio reuses the named header and drops changed identities on refresh',integration,async()=>{
  const {name,board}=readings.personio
  const mark='https://assets.cdn.personio.de/logos/7648/social/'+'3'.repeat(32)+'.png'
  const html='<header role="banner"><a class="logo-wrapper" href="'+board+'/" aria-label="'+name+
    '"><img alt="'+name+'" src="'+mark+'"></a></header>'
  const {run,read,candidate,calls}=await worker('personio',{change:(reply,url)=>{
    if(url===board+'/')reply.body=Buffer.from(reply.body.toString().replace('<body>','<body>'+html))
    return reply
  }})
  const result=await run()
  const art={ats:'personio',board,wordmark:mark}
  assert.deepEqual(result.profile.art,art)
  assert.equal(result.cards.length,1)
  assert.equal(calls.filter(url=>url===board+'/').length,1)
  assert.doesNotMatch(JSON.stringify(result.cards),/assets\.cdn|logos\/7648/)
  const source={url:board,key:result.key,name}
  assert.deepEqual((await read.profile(source,candidate)).art,art)
  assert.equal(await read.profile({...source,name:'Another'},candidate),null)
  assert.equal(await read.profile({...source,key:'unrelated'},candidate),null)
})
