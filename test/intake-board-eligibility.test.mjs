import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdirSync,mkdtempSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {dirname,join} from 'node:path'
import {pathToFileURL} from 'node:url'
import {boardEligibility} from '../intake/board-eligibility.mjs'
import {boardProposals} from '../intake/board-proposals.mjs'

function row(board,{ats='folded',region,...fields}={}){
  return {ats,board,...(region?{region}:{}),...fields,
    careers_url:'https://boards.example.org/'+ats+'/'+(region||'default')+'/'+board}
}

// Two synthetic systems disagree about case. Only the registry functions
// know their opaque keys. No database or startChecks module is available.
async function fixture(t){
  const registryRoot=mkdtempSync(join(tmpdir(),'eligibility #'))
  t.after(()=>rmSync(registryRoot,{recursive:true,force:true}))
  function file(path,code){
    const target=join(registryRoot,path)
    mkdirSync(dirname(target),{recursive:true})
    writeFileSync(target,code)
    return pathToFileURL(target)
  }
  const state=file('fixture.mjs','export const api={}')
  const {api}=await import(state)
  function expose(path,...names){
    file(path,'import {api} from '+JSON.stringify(state.href)+'\n'+
      names.map(name=>'export const '+name+'=(...args)=>api.'+name+'(...args)').join('\n'))
  }
  expose('catalog/registry-seed/identity.mjs','identityOfRow','identityOf')
  expose('catalog/registry-seed/vendor/career-ops/seeds/employers-validate.mjs','loadAggregatorDomains')
  expose('catalog/registry-seed/candidates.mjs','importCandidates')
  expose('intake/address.mjs','readAddress')

  const pages=new Map(),calls={rows:0,coords:0,domains:0,reads:0,imports:0}
  const key=({ats,board,region})=>JSON.stringify([ats,region,ats==='folded'?board.toLowerCase():board])
  function proposal({ats,board,region,careers_url:url}){
    const coords={ats,board,region},identity=key(coords)
    pages.set(url,{ok:true,url,coords,identity})
    return {identity,url}
  }
  Object.assign(api,{
    identityOfRow(entry){calls.rows++;return key(entry)},
    identityOf(coords){calls.coords++;return key(coords)},
    loadAggregatorDomains(){calls.domains++;return new Set(['aggregator.example.org'])},
    readAddress(url,domains){
      calls.reads++
      assert.deepEqual(domains,['aggregator.example.org'])
      domains.pop()
      return pages.get(url)??{ok:false,reason:'unknown'}
    },
    importCandidates(csv){
      calls.imports++
      const {coords}=pages.get(JSON.parse(csv.slice(4)))
      return {candidates:[coords],rejected:[]}
    }
  })
  const build=(rows=[],stopList=[])=>boardEligibility({registryRoot,rows,stopList})
  return {registryRoot,build,proposal,pages,calls,api}
}

test('both importers can recognize a retired board with an empty stop list',async t=>{
  const {registryRoot,build,proposal,calls}=await fixture(t)
  const rows=['policy','moved','duplicate','other'].map(reason=>row(reason,{retired:true,reason}))
  const urls=rows.map(entry=>proposal(entry).url)
  const {boards,review}=await boardProposals({registryRoot,urls})
  assert.equal(boards.length,rows.length)
  assert.equal(review,0)
  const classify=await build(rows,[])
  for(const board of boards)assert.equal(classify(board),'retired')
  assert.equal(calls.imports,urls.length)
  assert.equal(calls.rows,rows.length)
})

test('retirement wins over active duplicates in either order and is scoped to the official identity',async t=>{
  const {build,proposal}=await fixture(t)
  const active=row('Studio',{region:'eu',retired:false})
  const retired=row('STUDIO',{region:'eu',retired:true})
  const other=row('Studio',{region:'us'})
  for(const rows of [[active,retired,other],[retired,active,active,other]]){
    const classify=await build(rows)
    assert.equal(classify(proposal(row('studio',{region:'eu'}))),'retired')
    assert.equal(classify(proposal(other)),'registered')
    assert.equal(classify(proposal(row('studio'))),'candidate')
  }
})

test('only identityOfRow resolves a legacy key and a new snapshot cannot change an older one',async t=>{
  const {build,proposal,api}=await fixture(t)
  const current=proposal(row('Current'))
  api.identityOfRow=()=>current.identity
  const first=await build([row('Previous',{retired:true})])
  const second=await build([])
  assert.equal(first(current),'retired')
  assert.equal(second(current),'candidate')
})

test('case-sensitive accounts stay separate and no name or employer metadata is required',async t=>{
  const {build,proposal}=await fixture(t)
  const exact=row('Studio',{ats:'exact'})
  const classify=await build([exact,row('Studio')])
  assert.equal(classify(proposal(exact)),'registered')
  assert.equal(classify(proposal(row('studio',{ats:'exact'}))),'candidate')
  assert.equal(classify(proposal(row('studio'))),'registered')
  assert.equal(classify(proposal(row('Unseen'))),'candidate')
})

test('board stops respect regions and system stops cover new and registered accounts',async t=>{
  const {build,proposal}=await fixture(t)
  const account={ats:'folded',board:'studio',region:'eu'}
  const known=row('Known',{ats:'exact'})
  const retired=row('Retired',{ats:'exact',retired:true})
  const classify=await build([row('Studio',{region:'eu'}),known,retired],[
    {kind:'employer_board',coords:account},
    {kind:'employer_board',ats:'folded',board:'New'},
    {kind:'system',ats:'exact'}
  ])
  assert.equal(classify(proposal(row('STUDIO',{region:'eu'}))),'stopped')
  assert.equal(classify(proposal(row('STUDIO',{region:'us'}))),'candidate')
  assert.equal(classify(proposal(row('new'))),'stopped')
  assert.equal(classify(proposal(known)),'stopped')
  assert.equal(classify(proposal(retired)),'stopped')
  assert.equal(classify(proposal(row('New',{ats:'exact',region:'eu'}))),'stopped')
})

test('employer evidence is deferred to leftByOwner and a portal cannot stop a board',async t=>{
  const {build,proposal,calls}=await fixture(t)
  const classify=await build([],[
    {kind:'employer',name_key:'studio',domains:['boards.example.org']},
    {kind:'portal',ats:'folded',board:'Studio'}
  ])
  assert.equal(calls.coords,0)
  assert.equal(classify(proposal(row('Studio'))),'candidate')
})

test('unreadable, changed or inconsistent proposal identities stay in review',async t=>{
  const {build,proposal,pages,api}=await fixture(t)
  const classify=await build()
  const a=proposal(row('Alpha')),b=proposal(row('Beta'))
  const original=pages.get(a.url)
  for(const input of [null,undefined,[],{},a.url,{...a,identity:b.identity},{...b,url:'unknown'}])
    assert.equal(classify(input),'review')
  for(const page of [{...original,url:b.url},{...original,coords:pages.get(b.url).coords},
    {...original,identity:b.identity},{...original,coords:null},Object.assign([],original),
    {ok:false,reason:'private'},null]){
    pages.set(a.url,page)
    assert.equal(classify(a),'review')
  }
  api.readAddress=()=>{throw Error('private details')}
  assert.equal(classify(a),'review')
  api.readAddress=()=>Promise.reject(Error('private asynchronous details'))
  assert.equal(classify(a),'review')
})

test('incomplete snapshots, invalid rules and registry failures never produce a partial classifier',async t=>{
  const {build,api,registryRoot}=await fixture(t)
  const failed=error=>{
    assert.equal(error.message,'Unable to verify board eligibility')
    assert.equal(error.cause,undefined)
    return true
  }
  const active=row('Active')
  for(const rows of [null,{},[active,null],[{...active,board:''}],[{...active,retired:'true'}]])
    await assert.rejects(build(rows),failed)
  await assert.rejects(build([active],null),failed)
  for(const rule of [null,{kind:'other'},{kind:'system'},{kind:'system',ats:'folded '},
    Object.assign([],{kind:'system',ats:'folded'}),{kind:'employer_board',coords:{ats:'folded'}},
    {kind:'employer_board',board:'Active',coords:{ats:'folded',board:'Other'}}])
    await assert.rejects(build([active],[rule]),failed)
  api.identityOfRow=entry=>entry===active?'valid':null
  await assert.rejects(build([active,row('Missing')]),failed)
  api.identityOf=()=>null
  await assert.rejects(build([active],[{kind:'employer_board',coords:active}]),failed)
  api.identityOf=()=>{throw Error(registryRoot+' '+active.careers_url)}
  await assert.rejects(build([active],[{kind:'employer_board',coords:active}]),failed)
  api.loadAggregatorDomains=()=>[]
  await assert.rejects(build(),failed)
  await assert.rejects(boardEligibility({registryRoot:join(registryRoot,'missing'),rows:[],stopList:[]}),failed)
})

test('60,000 mixed registry rows are indexed once and lookups never revisit either input collection',async t=>{
  const {build,proposal,calls}=await fixture(t)
  const systems=['folded','outside-map','exact']
  const rows=Array.from({length:60000},(_,i)=>row('tenant-'+i,{ats:systems[i%3],retired:i%7===0}))
  const known=proposal(rows.at(-1)),retired=proposal(rows[0])
  const fresh=proposal(row('Fresh')),stopped=proposal(row('Other'))
  const entries=Proxy.revocable(rows,{})
  const stops=Proxy.revocable([{kind:'employer_board',coords:{ats:'folded',board:'Other'}}],{})
  const classify=await build(entries.proxy,stops.proxy)
  entries.revoke()
  stops.revoke()
  assert.deepEqual(calls,{rows:60000,coords:1,domains:1,reads:0,imports:0})
  for(let i=0;i<50;i++){
    assert.equal(classify(known),'registered')
    assert.equal(classify(retired),'retired')
    assert.equal(classify(fresh),'candidate')
    assert.equal(classify(stopped),'stopped')
  }
  assert.deepEqual(calls,{rows:60000,coords:201,domains:1,reads:200,imports:0})
})

test('an unchecked system can never be promoted from unknown to eligible',async t=>{
  const {registryRoot,proposal}=await fixture(t)
  const classify=await boardEligibility({registryRoot,rows:[],stopList:[],checkedSystems:['lever']})
  assert.equal(classify(proposal({ats:'lever',board:'demo',careers_url:'https://example.org/a'})),'candidate')
  assert.equal(classify(proposal({ats:'other',board:'demo',careers_url:'https://example.org/b'})),'review')
})
