// The full Blob, Studio and publisher round trip lives with the synthetic
// registry in intake-consolidate.test.mjs. Here we can also stop the clock
// inside a single local claim and detect any unintended artwork access.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {setImmediate as flush} from 'node:timers/promises'
import {companyProcess} from '../intake/process.mjs'
import {openInbox} from '../intake/store.mjs'
import {publishNext} from '../intake/bridge/operate.mjs'

const site='https://north.example/',board='https://jobs.ashbyhq.com/north'
const other='https://jobs.ashbyhq.com/other'
const digest='a'.repeat(64),name='North Works'
function setup(t,{url=site,lookup=()=>null}={}){
  const dir=mkdtempSync(join(tmpdir(),'map-web-claim-'))
  let now=1000
  const store=openInbox(dir,{now:()=>now})
  const events=[],staged=[]
  const unexpected=()=>{events.push('unexpected');throw Error('Unexpected artwork or discovery')}
  const row={key:'board\nashby\n\nnorth',url:board,linked:true,profile:{name,domain:null},
    cards:[{id:'jc_'+'a'.repeat(24),title:'Designer',employer:{name}}]}
  const worker=companyProcess({store,directory:{digest,lookup},network:false,
    core:{recognize:value=>[board,other].includes(value)?value:null,
      candidate:()=>({ats:'ashby',board:'north'}),aggregatorDomains:new Set(['portal.example'])},
    map:{digest,version:'v1',hasName:()=>false},discover:unexpected,reviewed:unexpected,
    artwork:unexpected,wordmark:unexpected,portalArtwork:unexpected,
    trial:{
      assertCurrent(){},
      async read(){events.push('read');return row},
      async stage(reading){staged.push(reading);return 'next'},
      async activate(){events.push('activate')}
    }})
  t.after(async()=>{await worker.close();store.close();rmSync(dir,{recursive:true,force:true})})
  const receipt=store.submit(url,worker.edition)
  const advance=async state=>{events.push(state)}
  const run=(resolve=async()=>({board}),options={})=>worker.processLead(url,{advance,
    website:{board,resolve:signal=>{events.push('website');return resolve(signal)}},...options})
  return {store,worker,run,events,row,staged,status:()=>store.status(receipt.ticket),expire:()=>now+=60001}
}

test('invalid resolver configuration cannot claim any work',async()=>{
  let claims=0
  for(const resolveWebsite of [true,{},'https://north.example/']){
    await assert.rejects(publishNext({approved:new Map(),plan:{work:[]},search:assert.fail,release:assert.fail,
      resolveWebsite,cloud:()=>{claims++}}),/approved delivery/)
  }
  assert.equal(claims,0)
})

test('one visible link can stage listings without identity, graphics or discovery privileges',async t=>{
  const {run,events,staged,status}=setup(t)
  assert.deepEqual(await run(),{state:'indexing'})
  assert.deepEqual(events,['checking','website','read','branding','mapping','indexing','activate'])
  assert.equal(staged.length,1)
  assert.equal(staged[0].linked,false)
  assert.equal(staged[0].profile.domain,null)
  assert.equal(status().icon,undefined)
  assert.equal(status().linked,undefined)
})

test('an expired or conflicting saved observation cannot stand in for the new one',async t=>{
  for(const prior of [board,other]){
    const {store,run,events,staged}=setup(t)
    store.step(store.take(),'queued',{careers:prior,linked:true,reviewed:true})
    assert.deepEqual(await run(async()=>null),{state:'review'})
    assert.deepEqual(events,prior===board?['checking','website']:[])
    assert.equal(staged.length,0)
  }
})

test('a different published owner, recognized board or excluded host never reaches the resolver',async t=>{
  for(const options of [{lookup:()=>({url:other})},{url:other},{url:'https://portal.example/'}]){
    const {run,events}=setup(t,options)
    assert.deepEqual(await run(),{state:options.url?.includes('portal')?'excluded':'review'})
    assert.deepEqual(events,[])
  }
})

test('a saved review cannot hide a different website owner in the current directory',async t=>{
  const {store,run,events}=setup(t,{lookup:(url,target)=>!target&&url===site?{url:other}:null})
  store.step(store.take(),'queued',{careers:board,reviewed:true})
  assert.deepEqual(await run(),{state:'review'})
  assert.deepEqual(events,[])
})

test('a previously reviewed Workable job still cannot authorize a shared-host website read',async t=>{
  const {store,run,events}=setup(t,{url:'https://apply.workable.com/j/C0DE'})
  store.step(store.take(),'queued',{careers:board,reviewed:true})
  assert.deepEqual(await run(),{state:'review'})
  assert.deepEqual(events,[])
})

test('even a captured reading which skipped accept must agree with the lead and board',async t=>{
  for(const change of [
    row=>row.profile.domain='other.example',row=>row.cards[0].employer.website='https://other.example/',
    row=>row.url=other
  ]){
    const {run,row,events,staged}=setup(t)
    change(row)
    assert.deepEqual(await run(),{state:'review'})
    assert.deepEqual(events,['checking','website','read'])
    assert.equal(staged.length,0)
  }
})

test('the website is checked only after both leases and cannot outlive local ownership',async t=>{
  const denied=setup(t)
  await assert.rejects(denied.run(undefined,{advance:async()=>false}),/Lost company lease/)
  assert.deepEqual(denied.events,[])
  const expired=setup(t)
  await assert.rejects(expired.run(async()=>{expired.expire();return {board}}),/Lost company lease/)
  assert.deepEqual(expired.events,['checking','website'])
  assert.equal(expired.staged.length,0)
})

test('cancellation frees a claim even if the website reader ignores its signal',async t=>{
  const {run,events,staged}=setup(t)
  const start=Promise.withResolvers(),pending=Promise.withResolvers()
  const controller=new AbortController()
  let finished=false
  const result=assert.rejects(run(signal=>{start.resolve(signal);return pending.promise},
    {signal:controller.signal}),{name:'AbortError'}).then(()=>{finished=true})
  const signal=await start.promise
  controller.abort()
  await flush()
  const stopped=finished
  pending.resolve({board})
  await result
  assert.ok(signal.aborted)
  assert.ok(stopped)
  assert.deepEqual(events,['checking','website'])
  assert.equal(staged.length,0)
})
