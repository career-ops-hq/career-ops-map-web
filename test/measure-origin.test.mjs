// These tests run without Vercel credentials. Use the same CLI argument
// array as a real operator, including the project and time boundaries.
import test from 'node:test'
import assert from 'node:assert/strict'
import {measure} from '../deploy/origin/measure.mjs'

const settings={scope:'team',project:'origin',website:'web',host:'example.org',billing:true,
  since:'2025-01-03T08:00:00Z',until:'2025-01-04T08:00:00Z'}
function query(args){
  const value=key=>args[args.indexOf('--'+key)+1]
  assert.equal(value('scope'),settings.scope)
  const from=value('since'),to=value('until')
  if(args[0]==='billing'){
    assert.equal(args[1],'usage')
    assert.equal(value('group-by'),'project')
    const project=name=>({name,totals:{cost:1},services:[
      {name:'memory',unit:'GBh',quantity:1,cost:1,details:'sensitive'}]})
    return {period:{from,to},costUnit:'USD',groupBy:{data:['origin','cdn','unrelated'].map(project)}}
  }
  assert.equal(args[0],'metrics')
  const spec=JSON.parse(value('data'))
  if(spec.metrics.observedDurationGBh){
    assert.equal(value('project'),'origin')
    assert.equal(spec.filter,undefined)
  }else assert.match(spec.filter,/environment:production/)
  if(value('project')==='web')assert.match(spec.filter,/requestPath:"\/map" and requestHostname:"example.org"/)
  const summary=Object.fromEntries(spec.outputs.map(k=>[k,5]))
  return {summary:[{...summary,private:'sensitive'}],meta:{effectiveTimeRange:{start:from,end:to}}}
}

test('isolate the selected projects and separate day boundaries and private fields',()=>{
  const report=measure({...settings,cdn:'cdn'},query)
  assert.equal(report.production.throttledSearches,5)
  assert.equal(report.staticDelivery.requests,5)
  assert.equal(report.originAllEnvironments.observedDurationGBh,5)
  assert.deepEqual(report.analytics,{pageViews:5})
  assert.deepEqual(report.billing.projects.map(r=>r.name),['origin','cdn'])
  assert(!JSON.stringify(report).includes('sensitive'))
})

test('downtime, missing data and partial billing windows cannot look like zero spend',()=>{
  const partial={...settings,until:'2025-01-03T09:00:00Z'}
  const result=measure(partial,args=>{
    assert.equal(args[0],'metrics')
    return query(args)
  })
  assert.equal(result.analytics.dailyVisitors,5)
  assert.equal(result.billing.status,'requires-complete-LA-days')
  assert.equal(result.originAllEnvironments,undefined)
  assert.throws(()=>measure(settings,()=>({})),/window/)
  const empty=measure(settings,args=>({...query(args),summary:[],groupBy:{data:[]}}))
  assert.equal(empty.production.invocations,null)
  assert.equal(empty.billing.projects[0].status,'unavailable')
  assert.throws(()=>measure(settings,args=>({...query(args),costUnit:'EUR'})),/currency/)
})

test('LA billing days follow daylight saving time',()=>{
  const short=measure({...settings,since:'2025-03-09T08:00:00Z',until:'2025-03-10T07:00:00Z'},query)
  assert.equal(short.billing.projects[0].cost,1)
  const long=measure({...settings,since:'2025-11-02T07:00:00Z',until:'2025-11-03T08:00:00Z'},query)
  assert.equal(long.billing.projects[0].cost,1)
})

test('reject mixed targets and malformed arguments before touching the CLI',()=>{
  let called=false
  for(const field of [{project:'--all'},{cdn:'origin'},{scope:''},{website:undefined},
    {host:'example.org" or foo'},{since:settings.until},{until:'today'},{since:'2024-02-31T12:00:00Z'}])
    assert.throws(()=>measure({...settings,...field},()=>{called=true}))
  assert(!called)
})
