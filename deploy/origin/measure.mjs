// Read-only release comparison for operators with the Vercel CLI. Only ask for
// aggregates. No log downloads, individual page views, URLs or visitor IDs.
import {execFileSync} from 'node:child_process'
import {parseArgs} from 'node:util'

function run(args){
  // Suppress raw CLI output, which can include unrelated projects, account
  // details and debugging metadata. Only selected numbers leave this process.
  try{
    return JSON.parse(execFileSync('vercel',[...args,'--json'],{
      encoding:'utf8',stdio:['ignore','pipe','pipe'],timeout:60000,maxBuffer:16*1024*1024
    }))
  }catch{
    throw Error('Vercel '+args[0]+' unavailable. Check CLI login, scope, project access and time range.')
  }
}

const production='environment:production'
const search='requestPath:/api/map'
function invocation(name='count',aggregation='count',filter){
  return {metric:'vercel.function_invocation.'+name,aggregation,filter}
}
const count=filter=>invocation('count','count',filter)
const originMetrics={
  invocations:count(),
  assets:count('requestPath:/map-assets/* and not (requestPath:*.webm or requestPath:*.m4a)'),
  companyPages:count('requestPath:/map/company/* and not requestPath:*.png'),
  posters:count('requestPath:/map/* and requestPath:*.png'),
  searches:count(search),audio:count('requestPath:*.webm or requestPath:*.m4a'),
  originBytes:invocation('fot_total_bytes','sum'),searchP95ms:invocation('function_duration_ms','p95',search),
  serverErrors:count('httpStatus >= 500'),throttledSearches:count('httpStatus:429 and '+search)
}
// Compare billed GB-hours with execution diagnostics, over the same project
// and *all* its environments. The per-request sum can double count concurrent
// work and does not describe instance uptime. Never price this as an invoice.
const executionMetrics={
  invocations:count(),prewarmed:count('functionStartType:prewarmed'),cold:count('functionStartType:cold'),
  observedDurationGBh:invocation('function_duration_gbhr','sum'),
  durationMs:invocation('function_duration_ms','sum'),
  peakMemoryMB:invocation('peak_memory_mb','max'),provisionedMB:invocation('provisioned_memory_mb','max')
}
const views={
  pageViews:{metric:'vercel.analytics.page_view.count',aggregation:'count'},
  dailyVisitors:{metric:'vercel.analytics.page_view.count',aggregation:'unique',dimensions:['visitorId']}
}
const date=t=>new Date(t).toISOString()
const billingClock=new Intl.DateTimeFormat('en-GB',{timeZone:'America/Los_Angeles',hourCycle:'h23',
  hour:'2-digit',minute:'2-digit',second:'2-digit'})
const midnight=t=>billingClock.format(t)==='00:00:00'

// Billing covers all deployments of a project, including builds. Production
// invocation counts cover a different population and cannot price GB-hours.
export function measure({scope,project,website,host,cdn,since,until,billing},cli=run){
  const from=Date.parse(since),end=Date.parse(until)
  if(![scope,project,...[cdn,website].filter(v=>v!==undefined)].every(s=>typeof s==='string'&&/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(s))
    ||new Set([project,cdn,website].filter(Boolean)).size!==[project,cdn,website].filter(Boolean).length)
    throw Error('Use --scope and distinct project names for --project, --website and --cdn')
  if((website||host)&&!(website&&typeof host==='string'&&/^[a-z0-9.-]+$/.test(host)))
    throw Error('Supply both --website and the public --host for visit counts')
  if(![since,until].every(s=>typeof s==='string'&&Number.isFinite(Date.parse(s))&&
    date(Date.parse(s))===s.replace(/Z$/,'.000Z'))||!(end>from))
    throw Error('Use a positive --since and --until window in UTC, e.g. 2026-07-01T00:00:00Z')
  const common=['--scope',scope,'--since',since,'--until',until]
  function metrics(name,fields,filter=production){
    const outputs=Object.keys(fields)
    const result=cli(['metrics','--project',name,...common,'--data',JSON.stringify({metrics:fields,outputs,filter:filter||undefined})])
    const range=result.meta?.effectiveTimeRange
    if(Date.parse(range?.start)!==from||Date.parse(range?.end)!==end)
      throw Error('Vercel adjusted the requested metrics window. Choose another period.')
    const row=result.summary?.[0]
    return Object.fromEntries(outputs.map(k=>[k,Number.isFinite(row?.[k])?row[k]:null]))
  }
  const report={since,until,production:metrics(project,originMetrics)}
  if(cdn)report.staticDelivery=metrics(cdn,{
    requests:{metric:'vercel.request.count',aggregation:'count'},
    failures:{metric:'vercel.request.count',aggregation:'count',filter:'httpStatus >= 500'},
    bytes:{metric:'vercel.request.fdt_total_bytes',aggregation:'sum'}
  })
  if(website){
    // Identifiers rotate daily. Never claim a multi-day unique visitor count.
    const fields=date(from).slice(0,10)===date(end-1).slice(0,10)?views:{pageViews:views.pageViews}
    report.analytics=metrics(website,fields,production+' and requestPath:"/map" and requestHostname:"'+host+'"')
  }
  if(billing){
    // The CLI reports LA billing days. Avoid combining a partial day's
    // analytics with a full day's invoice, or presenting missing data as zero.
    if(!midnight(from)||!midnight(end)||end>Date.now())report.billing={status:'requires-complete-LA-days'}
    else{
      const data=cli(['billing','usage','--group-by','project',...common])
      if(Date.parse(data.period?.from)!==from||Date.parse(data.period?.to)!==end||data.costUnit!=='USD')
        throw Error('Unexpected billing window or currency')
      report.originAllEnvironments=metrics(project,executionMetrics,null)
      report.billing={unit:'USD',projects:[project,cdn].filter(Boolean).map(name=>{
        const row=data.groupBy?.data?.find(r=>r.name===name)
        if(!Number.isFinite(row?.totals?.cost)||!Array.isArray(row.services))return {name,status:'unavailable'}
        return {name,cost:row.totals.cost,services:row.services.filter(s=>s.cost>0)
          .map(({name,unit,quantity,cost})=>({name,unit,quantity,cost}))}
      })}
    }
  }
  return report
}

if(import.meta.main){
  const options=Object.fromEntries(['scope','project','website','host','cdn','since','until'].map(k=>[k,{type:'string'}]))
  options.billing={type:'boolean'}
  const {values}=parseArgs({options})
  console.log(JSON.stringify(measure(values),null,2))
}
