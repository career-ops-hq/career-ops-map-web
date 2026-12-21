import {reportHost} from './report-host.mjs'

const check=ok=>{if(!ok)throw Error('Recovery observation unavailable')}

// The source may have far more information than the dashboard needs.
// Copy individual numeric fields. Never serialize the observer's object,
// even on a private connection or when the latest reading is incomplete.
function counters(value,names){
  return Object.fromEntries(names.map(key=>{
    const n=value?.[key]
    check(Number.isSafeInteger(n)&&n>=0)
    return [key,n]
  }))
}
function date(value,day=false){
  check(typeof value==='string'&&(day?/^\d{4}-\d\d-\d\d$/:/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/).test(value))
  const iso=day?value+'T00:00:00.000Z':value
  const at=new Date(iso)
  check(at.getUTCFullYear()>0&&at.toISOString()===iso)
  return value
}
function comparisonSnapshot(value,{observed,official,reading}){
  const record=v=>v!==null&&typeof v==='object'&&!Array.isArray(v)
  check(record(value))
  const {map:web,mcp:catalog}=value
  check(record(web)&&record(catalog))
  const checked=date(value.checked),day=checked.slice(0,10)
  const {tested}=counters(value,['tested'])
  const map={day:date(web.day,true),...counters(web,['active','pilot','back'])}
  const mcp=counters(catalog,['pilot','back'])
  check(checked<=observed&&map.day<=day&&official.day<=day)
  // The two groups may overlap. Each match count has its own denominator
  // and must also fit in the active edition of the corresponding reader.
  for(const [matches,active] of [[map,map.active],[mcp,official.active]]){
    check(matches.pilot<=Math.min(tested,active)&&matches.back<=Math.min(reading.back,active))
  }
  return {checked,tested,map,mcp}
}

// A reservation is a commitment to one package, even when the response
// has not arrived yet. Only count a day as delivered after its receipt.
// The latest row is a detail within one of those groups. Subtract it to
// check that the other days could still have held the reported volume.
function deliverySnapshot(value,through){
  const record=v=>v!==null&&typeof v==='object'&&!Array.isArray(v)
  check(record(value))
  const last=value.latest
  check(record(last))
  const {days,inbox,public:discovered,pendingDays,pending}=
    counters(value,['days','inbox','public','pendingDays','pending'])
  const day=date(last.day,true),state=last.state
  check(day<=through&&(state==='acknowledged'||state==='reserved'))
  const latest={day,state,...counters(last,['inbox','public'])}
  const lastCount=latest.inbox+latest.public
  const capacity=(n,total)=>n>=0&&n<=total&&total<=200*n
  const maxDays=1+(Date.parse(day)-Date.parse('0001-01-01'))/86400000
  check(days+pendingDays<=maxDays&&capacity(1,lastCount))
  const received=state==='acknowledged'
  if(received)check(inbox>=latest.inbox&&discovered>=latest.public)
  check(capacity(days-Number(received),inbox+discovered-(received?lastCount:0)))
  check(capacity(pendingDays-Number(!received),pending-(received?0:lastCount)))
  return {days,inbox,public:discovered,pendingDays,pending,latest}
}

export function recoverySnapshot(data){
  const observed=date(data?.observed)
  const reading=counters(data.reading,['boards','rechecked','withResults','back','newInBothCuts','retained'])
  check(reading.withResults<=reading.rechecked&&reading.rechecked<=reading.boards)
  const refs=reading.back+reading.newInBothCuts+reading.retained
  check(Number.isSafeInteger(refs)&&refs>=reading.withResults&&(!refs||reading.withResults>0))
  const intake=counters(data.intake,['examined','accepted','rejected'])
  check(intake.examined===intake.accepted+intake.rejected)
  const batch=counters(data.batch,['total','pendingPR','inbox','public'])
  check(batch.total===batch.pendingPR+batch.inbox+batch.public&&batch.inbox<=intake.accepted)
  // Only an independently confirmed registry receipt can supply this
  // subset. An older sample without a receipt says nothing about admission.
  if(Object.hasOwn(data.batch,'admittedInbox')){
    const {admittedInbox}=counters(data.batch,['admittedInbox'])
    check(admittedInbox<=batch.inbox)
    batch.admittedInbox=admittedInbox
  }
  const official={...counters(data.official,['active']),day:date(data.official.day,true)}
  const released=data.released
  check(official.day<=observed.slice(0,10)&&typeof released==='boolean')
  const result={observed,reading,intake,batch,official,released}
  if(data.queue!==undefined){
    const q=counters(data.queue,['screened','known','paused','review','eligible','proposed','deferred','providers'])
    check(q.screened<=intake.accepted&&q.screened===q.known+q.paused+q.review+q.eligible&&
      q.eligible===q.proposed+q.deferred&&q.proposed<=200&&q.providers<=q.proposed&&
      (q.proposed===0)===(q.providers===0))
    result.queue={...q,day:date(data.queue.day,true)}
  }
  if(Object.hasOwn(data,'comparison'))result.comparison=comparisonSnapshot(data.comparison,result)
  if(Object.hasOwn(data,'deliveries')){
    result.deliveries=deliverySnapshot(data.deliveries,observed.slice(0,10))
    // The operator may have reserved a day between the draft read and
    // the ledger snapshot. Never offer an occupied day as the next batch.
    if(result.queue&&result.queue.day<=result.deliveries.latest.day)delete result.queue
  }
  return result
}

// Refreshing this page never starts a collection or contacts a provider.
export function recoveryHost(options){
  return reportHost('recovery',options,recoverySnapshot)
}
