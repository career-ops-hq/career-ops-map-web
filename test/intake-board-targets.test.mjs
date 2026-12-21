import {test} from 'node:test'
import {strict as assert} from 'node:assert'
import {additionalEndpoints,additionalPosting} from '../intake/board-targets.mjs'
import {boardTransport,boundedClock} from '../intake/board-work.mjs'

test('tenant and canonical board constrain destinations and postings',()=>{
  const c={ats:'pinpoint',board:'acme',region:null}, board='https://acme.pinpointhq.com'
  assert.deepEqual(additionalEndpoints(board,c),{slug:'acme',profile:board+'/postings.json',api:board,paths:['/postings.json']})
  assert.equal(additionalEndpoints(board+'/',c),null)
  assert.equal(additionalEndpoints(board,{...c,region:'eu'}),null)
  const card={source:{posting_id:'123'},url:board+'/en/postings/123'}
  assert.equal(additionalPosting(card,board,c),true)
  for(const url of ['https://other.pinpointhq.com/en/postings/123',board+'/en/postings/124',board+'/en/postings/123?x=1'])
    assert.equal(additionalPosting({...card,url},board,c),false)
})
test('shared hosts still require tenant and id',()=>{
  const c={ats:'workable',board:'acme'}, board='https://apply.workable.com/acme'
  assert.ok(additionalEndpoints(board,c))
  const card={source:{posting_id:'ABC1'},url:board+'/j/ABC1'}
  assert.equal(additionalPosting(card,board,c),true)
  assert.equal(additionalPosting({...card,url:'https://apply.workable.com/other/j/ABC1'},board,c),false)
  assert.equal(additionalPosting({...card,url:'https://apply.workable.com/j/ABC1'},board,c),false)
})
test('Personio binds region and numeric posting',()=>{
  const c={ats:'personio',board:'acme',region:'com'}, board='https://acme.jobs.personio.com'
  assert.deepEqual(additionalEndpoints(board,c)?.paths,['/'])
  assert.equal(additionalEndpoints(board,{...c,region:null}),null)
  assert.equal(additionalPosting({source:{posting_id:'123'},url:board+'/job/123'},board,c),true)
  assert.equal(additionalPosting({source:{posting_id:'123'},url:board+'/job/124'},board,c),false)
})
test('new readers keep their destinations and tenant-bound URLs',()=>{
  const cases=[
    ['join','https://join.com/companies/acme','123','https://join.com/companies/acme/123','/candidate-api/graphql'],
    ['jazzhr','https://acme.applytojob.com/apply','AbCd123456','https://acme.applytojob.com/apply/AbCd123456/Engineer','/apply'],
    ['teamtailor','https://acme.teamtailor.com','12345678-1234-1234-1234-123456789abc','https://acme.teamtailor.com/jobs/123-data_engineer','/jobs.rss'],
    ['breezy','https://acme.breezy.hr','abc1','https://acme.breezy.hr/p/abc1-data_engineer','/json'],
  ]
  for(const [ats,board,id,url,path] of cases){
    const candidate={ats,board:'acme'}, card={source:{posting_id:id},url}
    assert.ok(additionalEndpoints(board,candidate).paths.includes(path),ats)
    assert.equal(additionalPosting(card,board,candidate),true,ats)
    assert.equal(additionalPosting({...card,url:url.replace('acme','other')},board,candidate),false,ats)
  }
  const c={ats:'taleez',board:'acme'}, board='https://acme.taleez.com'
  assert.equal(additionalEndpoints(board,c),null)
  assert.equal(additionalEndpoints('https://acme.homerun.co',{ats:'homerun',board:'acme'}),null)
  assert.equal(additionalPosting({source:{posting_id:'1'},url:'https://taleez.com/apply/engineer'},board,c),false)
})
test('Pinpoint opaque URL and Recruitee language require the same tenant',()=>{
  const c={ats:'pinpoint',board:'acme'}, b='https://acme.pinpointhq.com'
  assert.equal(additionalPosting({source:{posting_id:'123'},url:b+'/en/postings/12345678-1234-1234-1234-123456789abc'},b,c),true)
  const r={ats:'recruitee',board:'acme'}, rb='https://acme.recruitee.com'
  assert.equal(additionalPosting({source:{posting_id:'1'},url:rb+'/o/engineer?lang=en'},rb,r),true)
  assert.equal(additionalPosting({source:{posting_id:'1'},url:rb+'/o/engineer?redirect=evil'},rb,r),false)
})

test('the queue does not sleep past its budget or grant a slow board extra time',async()=>{
  let t=0
  const clock=boundedClock({now:()=>t,sleep:async delay=>{t+=delay}})
  await clock.sleep(24990)
  assert.equal(clock.remaining(),10)
  await assert.rejects(clock.sleep(11),{overBudget:true})
  assert.equal(t,24990)
  t+=10
  assert.throws(()=>clock.remaining(),{overBudget:true})
})

test('outbound pages stay on approved paths inside the request and time budgets',async()=>{
  const candidate={ats:'smartrecruiters',board:'Orion'}
  const endpoints=additionalEndpoints('https://careers.smartrecruiters.com/Orion',candidate)
  const {api,profile}=endpoints
  function trial(){
    const calls=[],holds=[]
    let t=0
    const clock=boundedClock({now:()=>t,sleep:async ms=>{t+=ms}})
    const guard=boardTransport({candidate,endpoints,clock,agent:'map',onHold:why=>holds.push(why),
      inspect:()=>true,paused:()=>false,transport:async(url,{timeoutMs})=>{
        calls.push({url,timeoutMs})
        return {status:200,body:Buffer.alloc(0)}
      }})
    return {read:(url,method='GET')=>guard.request(url,{method}),calls,holds,clock}
  }
  for(const [url,method] of [[profile,'POST'],[profile+'?extra=1'],[profile.replace('Orion','Another')],[api+'/extra']]){
    const {read,calls,holds}=trial()
    await read(api+'/robots.txt')
    await assert.rejects(read(url,method))
    assert.deepEqual(holds,['unverified'])
    assert.equal(calls.length,1)
  }
  const {read,calls,holds,clock}=trial()
  const page=i=>profile+'?limit=100&offset='+i*100+'&status=PUBLIC'
  await read(api+'/robots.txt')
  await clock.sleep(21000)
  for(let i=0;i<9;i++)await read(page(i))
  assert.equal(calls[0].timeoutMs,10000)
  assert.equal(calls[1].timeoutMs,4000)
  await assert.rejects(read(page(9)))
  await assert.rejects(read(page(10)))
  assert.deepEqual(holds,['limit'])
  assert.equal(calls.length,10)
})
