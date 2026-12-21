import {isProxy} from 'node:util/types'

const check=ok=>{if(!ok)throw Error()}
const count=n=>Number.isSafeInteger(n)&&n>=0
const flag=value=>value===null||typeof value==='boolean'
const endings=new Map([
  ['invalid_page','interrupted'],['paused','stopped'],['refused','stopped'],
  ['no_progress','limited'],['at_page_cap','limited'],['capture_full','limited'],
  ['end_of_list','unproven']
])
const outcomes=['live','empty','absent','unknown','refused_board','missing']
const registryStates=['active','retired','missing','duplicate']

// Accept only local scalar projections. Missing evidence is never a negative
// answer to a protection check. Do not invoke accessors or copy extra fields.
function facts(row,keys){
  const data=Object.create(null)
  for(const key of keys)data[key]=null
  if(row===null)return data
  check(row&&typeof row==='object'&&!isProxy(row)&&!Array.isArray(row))
  const proto=Object.getPrototypeOf(row)
  check(proto===null||proto===Object.prototype)
  for(const key of Reflect.ownKeys(row)){
    const field=Object.getOwnPropertyDescriptor(row,key)
    check(Object.hasOwn(data,key)&&Object.hasOwn(field,'value')&&field.value!==undefined)
    data[key]=field.value
  }
  return data
}

function edition(row){
  if(row===null)return null
  const {sources,listed,not_listed}=facts(row,['sources','listed','not_listed'])
  check(count(listed)&&count(not_listed)&&count(listed+not_listed))
  check(sources===1||sources===0&&listed+not_listed===0)
  return {sources,listed,not_listed}
}

function exposure(input){
  const before=edition(input.before),after=edition(input.after)
  const projection=!after?'unknown':!after.sources?'absent':!after.listed?'empty':
    before?.sources===0?'appeared':'present'
  if(input.matched!==null){
    const {listed,not_listed}=facts(input.matched,['listed','not_listed'])
    check(before&&after&&count(listed)&&count(not_listed)&&listed<=after.listed&&
      not_listed<=after.not_listed&&listed+not_listed<=before.listed)
    return {projection,atRisk:before.listed-listed-not_listed,provenWithdrawals:not_listed}
  }
  // With no card join even identical totals may describe different jobs.
  if(before?.listed===0)return {projection,atRisk:0,provenWithdrawals:0}
  if(before&&after&&!after.listed&&!after.not_listed){
    return {projection,atRisk:before.listed,provenWithdrawals:0}
  }
  return {projection,atRisk:null,provenWithdrawals:null}
}

function reading(row){
  if(row===null||row==='absent')return row
  const {pages,raw_rows:raw,kept,repeated_across_pages:repeats,quarantined,
    walk_end:end,total_changed:totalChanged,capped,proven_complete:provenComplete}=facts(row,
    ['pages','raw_rows','kept','repeated_across_pages','quarantined','walk_end','total_changed','capped','proven_complete'])
  check(count(raw)&&flag(capped)&&flag(totalChanged))
  check([kept,repeats,quarantined].every(n=>n===null||count(n)&&n<=raw))
  const single=pages===null
  if(single){
    check(end===null&&raw<=200&&repeats===null&&totalChanged===null&&provenComplete===null)
    check(raw<200||capped!==false)
  }else{
    // A walk starts with 200 rows. A failed or empty next page is not
    // counted. A short page may also have stopped for lack of new IDs.
    check(count(pages)&&pages>=1&&pages<=10&&(end===null||endings.has(end)))
    check(raw>=200&&raw>(pages-1)*200&&raw<=pages*200&&(pages>1||totalChanged!==true))
    check(provenComplete===false||provenComplete===null)
    check(end===null||end==='end_of_list'||capped!==false)
    check(end===null||end==='end_of_list'||end==='no_progress'||raw===pages*200)
    check(end!=='at_page_cap'||pages===10)
    check(raw!==2000||end===null||end==='no_progress'||end==='at_page_cap')
    check(end!=='no_progress'||pages>1)
    check(repeats===null||repeats<=raw-200&&(!repeats||kept!==0))
  }
  // Partial counters bound the sum but cannot supply a missing kept count.
  const sum=(kept??0)+(repeats??0)+(quarantined??0)
  check(sum<=raw&&(kept===null||quarantined===null||!single&&repeats===null||sum===raw))
  const status=single?'unproven':endings.get(end)??'unknown'
  return {status,end:single?'first_page_only':end,pages:single?1:pages,raw,kept,capped,totalChanged,provenComplete}
}

function compare(earlier,latest,pair){
  const flags=Object.values(pair)
  check(flags.every(flag))
  const skip=comparison=>({comparison,keptDelta:null})
  if(!earlier||!latest||earlier==='absent'||latest==='absent')return skip('unknown')
  if(pair.sameSource===false)return skip('different-source')
  if(pair.sameOrg===false)return skip('different-organization')
  if(pair.sameAttempt)return skip('same-attempt')
  if(pair.ordered===false)return skip('not-later')
  if(pair.sameParser===false)return skip('different-parser')
  if(flags.includes(null)||earlier.kept===null||latest.kept===null)return skip('unknown')
  const keptDelta=latest.kept-earlier.kept
  return {comparison:keptDelta<0?'fewer':keptDelta>0?'more':'same-count',keptDelta}
}

function eligibility(row,latest){
  const {registry,outcome,claims,...checks}=facts(row,['registry','outcome','claims','claimMatches',
    'optedOut','refused','stopped','unrecovered','orgMatches','attemptMatches'])
  const {optedOut,refused,stopped,unrecovered,orgMatches,attemptMatches,claimMatches}=checks
  const excluded=reason=>({eligibility:'excluded',reason})
  // A global opt-out preserves the generation. It cannot explain a board
  // being dropped from a newly published generation.
  if(optedOut===true)return {eligibility:'paused',reason:'opted-out'}
  if(refused===true)return excluded('refused')
  if(stopped===true)return excluded('stop-list')
  check((registry===null||registryStates.includes(registry))&&(outcome===null||outcomes.includes(outcome)))
  check((claims===null||count(claims))&&Object.values(checks).every(flag))
  if(registry!==null&&registry!=='active')return excluded('registry-'+registry)
  if(outcome!==null&&outcome!=='live')return excluded('ledger-'+outcome)
  if(unrecovered)return excluded('unrecovered')
  if(latest==='absent')return excluded('missing-capture')
  if(orgMatches===false)return excluded('organization-mismatch')
  if(attemptMatches===false)return excluded('attempt-mismatch')
  if(claims===0)return excluded('missing-claim')
  if(claims>1)return excluded('multiple-claims')
  if(claimMatches===false)return excluded('claim-mismatch')
  if([optedOut,refused,claims,claimMatches].includes(null))return {eligibility:'unknown',reason:'protection-unknown'}
  if([registry,stopped,outcome,unrecovered,latest,orgMatches,attemptMatches].includes(null)){
    return {eligibility:'unknown',reason:'context-unknown'}
  }
  return {eligibility:'matched',reason:'checks-match'}
}

function carry(row,gate){
  if(gate.eligibility==='excluded'||gate.eligibility==='paused')return {...gate,carry:gate.eligibility}
  const blocked=reason=>({eligibility:gate.eligibility,carry:'excluded',reason})
  if(row==='absent')return blocked('no-previous-record')
  const {entries,orgMatches,sameBoard,stopped}=facts(row,['entries','orgMatches','sameBoard','stopped'])
  check((entries===null||count(entries))&&[orgMatches,sameBoard,stopped].every(flag))
  if(stopped)return blocked('previous-stop')
  if(sameBoard===false)return blocked('board-spelling')
  if(entries===0)return blocked('missing-history')
  if(entries>1)return blocked('ambiguous-history')
  if(orgMatches===false)return blocked('previous-organization')
  if(gate.eligibility==='unknown')return {...gate,carry:'unknown'}
  if([entries,orgMatches,sameBoard,stopped].includes(null))return {...gate,carry:'unknown',reason:'history-unknown'}
  return {...gate,carry:'matched'}
}

/** Diagnose one ADP board at a closed cut. All evidence is computed locally
 * for that cut. Pass null for unavailable facts, never assume clearance.
 *
 * before/after: count matching source rows (sources) and their listed and
 * not_listed counters in each verified index. Use adpSourceKey (registry
 * adp-myjobs, cards adpmyjobs). Zero sources requires a full index scan.
 * matched: group only previously listed IDs by their new listing.state
 * after a unique, same-source, same-tenant card join. Never use included,
 * raw line counts, old not_listed cards or row totals to infer withdrawals.
 *
 * earlier/latest: use the rows journal at publication, never an orphan file
 * or a fallback to an older success. Project the fields in reading() with
 * quarantined = sum of its counters. Leave walk fields null for a verified
 * single page. 'absent' means verified missing. For pair, ordered means
 * earlier.checked_at < latest.checked_at. Compare source keys (sameSource),
 * org_digest (sameOrg), parser commit AND sha256 (sameParser) and nonempty
 * adp_attempt strings (sameAttempt). Neither ledger postings (first page)
 * nor first_page_count is a distinct inventory. Only compare journal kept.
 *
 * context: classify the pinned registry as active, retired, missing or
 * duplicate (including folded collisions). stopped covers system, board and
 * employer stop-list matches by name or domain. For the exact board use the
 * effective ADP readLedger line ('missing' if verified absent), including
 * pending/tied observations resolved to unknown. Project outcome and
 * Boolean(adp_unrecovered). orgMatches compares line.adp_org to the latest
 * entry.org_digest. attemptMatches requires a nonempty string entry.adp_attempt
 * exactly equal to line.adp_attempt, regardless of timestamp. optedOut tests
 * protection.stop.reason === 'opted_out'. refused is the effective host or
 * board result of readAdpRefusals(...)(board), never inferred from walk_end.
 * claims counts readClaims matches at adpAddress(board).toLowerCase()
 * (a verified missing or invalid map yields zero). claimMatches compares
 * the sole digest to org_digest. Unavailable protection stays unknown.
 *
 * history: 'absent' if no previous manifest record for the source key.
 * entries counts ALL journal rows for the folded site with checked_at ===
 * previous.instant, independent of earlier. orgMatches compares the sole
 * org_digest to latest. sameBoard checks exact spelling. stopped checks
 * previous employer stops. A walk stop is not a stop-list match.
 *
 * The reason describes the checks, never the cause of an index gap. Lock
 * and refusal-read errors abort publication. Even with matched checks, row
 * integrity and card validation still matter (a generation may be carried_only).
 * Matched checks only describe the evidence. They grant no right to publish,
 * carry, reinstate, withdraw or contact. atRisk counts unresolved previously
 * visible cards even under exclusion.
 */
export function adpCoverage(input){
  const invalid={eligibility:'unknown',carry:'unknown',reason:'invalid-evidence'}
  const result={projection:'unknown',atRisk:null,provenWithdrawals:null,reading:null,comparison:'unknown',keptDelta:null}
  let checks=invalid
  try{
    const cut=facts(input,['before','after','matched','earlier','latest','pair','context','history'])
    try{
      checks=carry(cut.history,eligibility(cut.context,cut.latest))
    }catch{
      // Bad gate data must not erase a verified listed -> not_listed transition.
      checks=invalid
    }
    Object.assign(result,exposure(cut))
    result.reading=reading(cut.latest)
    const pair=facts(cut.pair,['ordered','sameSource','sameOrg','sameParser','sameAttempt'])
    Object.assign(result,compare(reading(cut.earlier),result.reading,pair))
  }catch{
    // Keep an independent exclusion even when the comparison is malformed.
    if(checks.eligibility!=='excluded'&&checks.eligibility!=='paused')checks=invalid
  }
  return {...result,...checks}
}
