import {createHash} from 'node:crypto'
import {isProxy} from 'node:util/types'

const collections=[
  'avature','clearcompany','taleez','homerun','successfactors',
  'adp','pageup','oracle','phenom','paylocity'
]
const planKeys=['round','previous','registry','stop','reader','age','maxSources','maxNew']
const summaryKeys=['stop_list_sha256','round','systems','joined','largest_reading_gap_seconds']
const roundKeys=['sources','cards','stopped_after_round']
const leftOut=['left_out_not_listed','left_out_closed_before_entry']
const additive=['sources','cards',...leftOut]
const joinedCounts=['sources','cards','new_cards',...leftOut]
const reportCounts=['sources','cards','no_complete_reading',...leftOut]
const generationKeys=['outcome','excluded',...reportCounts]
const journalCounts=[
  'journal_bytes','journal_sources','cards_on_disk','old_line','bad_line',
  'bad_file_name','no_journal_line','captured_bytes','largest_card_file'
]
const journalKeys=[...generationKeys,...journalCounts]

// Policy exclusions are compatible with a complete join. Unrecognized reasons
// and failed integrity checks (e.g. hash_mismatch) need review even on exit 0.
const commonReasons=[
  'in_round','stopped','system_stopped','too_old','no_active_row',
  'empty_unconfirmed','id_conflict','over_sources','over_new_cards'
]
const generationReasons=new Set([...commonReasons,'carried_only','owner_request','employer_name','board_spelling'])
const journalReasons=new Set([
  ...commonReasons,'only_stopped','old_line','row_mismatch','never_fits','too_large','over_capture'
])
const captureLimit=2**31

const hold=reason=>({ready:false,reason,fingerprint:null})
const sha256=text=>createHash('sha256').update(text).digest('hex')
const digest=value=>typeof value==='string'&&/^[0-9a-f]{64}$/.test(value)
const commit=value=>typeof value==='string'&&/^[0-9a-f]{40}$/.test(value)
const count=value=>Number.isSafeInteger(value)&&value>=0&&!Object.is(value,-0)
const counts=(obj,fields)=>fields.every(key=>count(obj[key]))

// Check own data descriptors before reading fields, including the argument.
function dataField(obj,key){
  const field=Object.getOwnPropertyDescriptor(obj,key)
  return field?.enumerable&&Object.hasOwn(field,'value')
}

function keysOf(obj){
  if(!obj||typeof obj!=='object'||isProxy(obj)||Array.isArray(obj))throw new TypeError()
  const proto=Object.getPrototypeOf(obj)
  if(proto!==Object.prototype&&proto!==null)throw new TypeError()
  const keys=Reflect.ownKeys(obj)
  if(!keys.every(key=>typeof key==='string'&&dataField(obj,key)))throw new TypeError()
  return keys
}

function exact(obj,fields){
  return keysOf(obj).length===fields.length&&fields.every(key=>Object.hasOwn(obj,key))
}

function validOrder(order){
  if(isProxy(order)||!Array.isArray(order)||Object.getPrototypeOf(order)!==Array.prototype||
     'toJSON' in order||order.length!==collections.length||Reflect.ownKeys(order).length!==order.length+1)return false
  const remaining=new Set(collections)
  for(let i=0;i<order.length;i++){
    if(!dataField(order,i)||!remaining.delete(order[i]))return false
  }
  return true
}

function validPlan(plan){
  return exact(plan,planKeys)&&digest(plan.round)&&digest(plan.previous)&&digest(plan.stop)&&
    commit(plan.registry)&&commit(plan.reader)&&counts(plan,['age','maxSources','maxNew'])&&
    plan.age>=72&&plan.age<=336&&plan.maxSources>0&&plan.maxNew>0
}

function validHeader(header){
  if(!exact(header,['digest','sources','cards','listed','built'])||!digest(header.digest)||
     !counts(header,['sources','cards','listed'])||!header.sources||!header.listed||
     header.listed>header.cards)return false
  const {built}=header
  if(typeof built!=='string'||!/^(?!0000)\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(built))return false
  const time=Date.parse(built)
  return Number.isFinite(time)&&new Date(time).toISOString()===built.replace('Z','.000Z')
}

// The seal has a prescribed member order. The review identity instead sorts
// every object, including systems. Only the invocation array carries order.
function canonical(value){
  if(typeof value!=='object')return JSON.stringify(value)
  if(Array.isArray(value))return '['+value.map(canonical).join(',')+']'
  return '{'+Object.keys(value).sort().map(key=>JSON.stringify(key)+':'+canonical(value[key])).join(',')+'}'
}

// Every journal source gets exactly one decision. Left-out cards are counted
// before capacity decisions, including for boards that ultimately do not join.
function validJournal(report,excluded,joined,plan){
  if(!counts(report,journalCounts)||report.journal_sources!==report.sources+excluded)return false
  const decidedBy=key=>Object.hasOwn(report.excluded,key)?report.excluded[key]:0
  const legacy=decidedBy('old_line')
  // Each line consumes at least one byte, as does each recorded card id.
  const lines=report.journal_sources-legacy+report.old_line+report.bad_line
  if(legacy>report.old_line||report.journal_bytes>2**30||
     lines+report.cards_on_disk>report.journal_bytes)return false
  const accounted=report.cards+report.left_out_not_listed+report.left_out_closed_before_entry
  const remaining=report.cards_on_disk-accounted
  if(remaining<0||(excluded===legacy&&remaining!==0))return false
  // A board rejected on new cards exceeded either the whole cap or the
  // space still available when it was considered (at least the final space).
  const minSkipped=BigInt(decidedBy('never_fits'))*(BigInt(plan.maxNew)+1n)+
    BigInt(decidedBy('over_new_cards'))*(BigInt(plan.maxNew-joined.new_cards)+1n)
  if(minSkipped>BigInt(remaining))return false
  const {captured_bytes:bytes,largest_card_file:largest}=report
  const nonemptyFiles=Math.min(report.sources,accounted)
  return largest<=2**26&&largest<=bytes&&bytes>=report.cards&&
    BigInt(bytes)<=BigInt(largest)*BigInt(nonemptyFiles)
}

function validReport(report,generation,joined,plan){
  if(!exact(report,generation?generationKeys:journalKeys)||report.outcome!=='joined'||
     !counts(report,reportCounts)||(!report.sources&&report.cards)||
     report.no_complete_reading>Math.min(report.sources,report.cards))return false

  const allowed=generation?generationReasons:journalReasons
  let excluded=0
  for(const reason of keysOf(report.excluded)){
    const n=report.excluded[reason]
    if(!allowed.has(reason)||!count(n)||!n)return false
    if(reason==='over_sources'&&joined.sources!==plan.maxSources)return false
    if(reason==='over_new_cards'&&!generation&&!joined.new_cards)return false
    excluded+=n
  }
  if(!count(report.sources+excluded)||report.sources+excluded===0)return false
  return generation||validJournal(report,excluded,joined,plan)
}

function checkSummary(summary,order,plan,header){
  const keys=keysOf(summary)
  if(keys.includes('incident')||keys.includes('previous'))return 'incident'
  const explicit=keys.includes('max_reading_age_hours')
  if(keys.length!==summaryKeys.length+Number(explicit)||!summaryKeys.every(key=>keys.includes(key)))return 'summary'
  if(summary.stop_list_sha256!==plan.stop)return 'stop'
  if((explicit?summary.max_reading_age_hours:72)!==plan.age)return 'age'

  const {round,systems,joined,largest_reading_gap_seconds:gap}=summary
  // Age is decided at admission. The gap uses a later build clock.
  if(!count(gap)||gap>(Date.parse(header.built)-Date.parse('0001-01-01T00:00:00Z'))/1000)return 'gap'
  if(!exact(systems,order))return 'systems'
  if(!exact(round,roundKeys)||!counts(round,roundKeys)||(!round.sources&&round.cards)||
     !count(round.sources+round.stopped_after_round)||!(round.sources+round.stopped_after_round))return 'round'
  if(!exact(joined,joinedCounts)||!counts(joined,joinedCounts)||
     joined.sources!==header.sources||joined.cards!==header.cards)return 'totals'
  if(joined.sources>plan.maxSources||joined.new_cards>plan.maxNew)return 'limits'

  // Round counts already exclude stopped boards. Neither those boards nor
  // cards left out at admission consume a slot in the resulting index.
  const total={sources:round.sources,cards:round.cards,left_out_not_listed:0,left_out_closed_before_entry:0}
  let captured=0
  for(const name of order){
    const report=systems[name]
    const generation=name==='oracle'||name==='adp'
    if(!validReport(report,generation,joined,plan))return 'report'
    if(!generation)captured+=report.captured_bytes
    for(const key of additive)total[key]+=report[key]
  }
  // Served boards ignore waiting bytes. Each pool can reach the shared
  // ceiling separately; the summary gives only their admitted sum.
  if(captured>2*captureLimit)return 'capture'
  if(!additive.every(key=>total[key]===joined[key]))return 'totals'
  if(total.sources===round.sources)return 'empty'
  // Only previously unseen listed cards from collections are new.
  if(joined.new_cards>Math.min(header.listed,joined.cards-round.cards))return 'new'
  return null
}

/** The caller pins the pre-join seal and verifies the index, summary and
 * receipt bytes. Compare fingerprints only between two ready observations. */
export function checkJoinedCut(input){
  try{
    if(!exact(input,['order','summary','plan','header','seal']))return hold('invalid')
    const {order,summary,plan,header,seal}=input
    if(!validOrder(order))return hold('order')
    if(!validPlan(plan))return hold('plan')
    const normalized=Object.fromEntries(planKeys.map(key=>[key,plan[key]]))
    if(!digest(seal)||sha256(JSON.stringify({order,plan:normalized}))!==seal)return hold('seal')
    if(!validHeader(header))return hold('header')
    const failure=checkSummary(summary,order,plan,header)
    if(failure)return hold(failure)
    return {ready:true,reason:'ok',fingerprint:sha256(canonical({order,plan,header,summary}))}
  }catch{
    return hold('invalid')
  }
}
