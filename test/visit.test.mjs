import assert from 'node:assert/strict'
import test from 'node:test'
import visit from '../public/visit.js'

test('the first own job is counted once, at 60 visible seconds including the initial load',()=>{
  let t=45000
  const doc=new EventTarget(),events=[]
  const opened=visit.measureMapVisit({doc,emit:name=>events.push(name),now:()=>t,history:'first',entry:'landing',device:'mobile'})
  assert.deepEqual(events,['visit_first_landing_mobile'])
  doc.hidden=true
  doc.dispatchEvent(new Event('visibilitychange'))
  t=180000
  opened()
  assert.equal(events.length,1)
  doc.hidden=false
  doc.dispatchEvent(new Event('visibilitychange'))
  t+=15000
  opened()
  t+=20000
  opened()
  assert.deepEqual(events,['visit_first_landing_mobile','first_own_job_within_60s_first_landing_mobile'])
})

test('background tabs, late arrivals and abandonments stay in separate buckets',()=>{
  let t=100000
  const doc=new EventTarget(),events=[]
  doc.hidden=true
  const opts={doc,emit:name=>events.push(name),now:()=>t,history:'returning',entry:'company',device:'desktop'}
  const opened=visit.measureMapVisit(opts)
  doc.hidden=false
  doc.dispatchEvent(new Event('visibilitychange'))
  t+=60001
  opened()
  visit.measureMapVisit({...opts,entry:'posting'})
  assert.deepEqual(events,['visit_returning_company_desktop','first_own_job_after_60s_returning_company_desktop',
    'visit_returning_posting_desktop'])
})

test('entry classes never include URL values',()=>{
  const path='/map/company/a-very-specific-name'
  assert.equal(visit.entryType({path,shared:true}),'company')
  assert.equal(visit.entryType({path,job:'12123',shared:true}),'posting')
  assert.equal(visit.entryType({path:'/map/company/madrid',shared:true,job:'77123'}),'posting')
  assert.equal(visit.entryType({path:'/map/title/madrid',shared:true}),'shared')
  assert.equal(visit.entryType({path:'/map'}),'landing')
})
