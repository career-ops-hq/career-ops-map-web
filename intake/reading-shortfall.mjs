import {isProxy} from 'node:util/types'

const fields=['previous','observed','end','largestTotal','largestTotalIds']
const reasons=new Map([
  ['short_of_total','total-short'],['at_page_cap','page-cap'],
  ['ambiguous_end','uncertain-end'],['short_end','observed-only'],['locales_read','observed-only']
])
const count=n=>Number.isSafeInteger(n)&&n>=0
const check=ok=>{if(!ok)throw Error()}

function facts(row){
  check(row&&typeof row==='object'&&!isProxy(row)&&!Array.isArray(row))
  const proto=Object.getPrototypeOf(row)
  check((proto===null||proto===Object.prototype)&&Reflect.ownKeys(row).length===fields.length)
  const data=Object.create(null)
  for(const name of fields){
    const entry=Object.getOwnPropertyDescriptor(row,name)
    check(entry?.enumerable&&Object.hasOwn(entry,'value'))
    data[name]=entry.value
  }
  return data
}

/** Compare card counts from two readings of the same source. Only the
 * adapter's paired counters describe one locale. It retains the walk with
 * the largest first reported total (first walk wins ties) and keeps adding
 * distinct IDs to that walk before card validation. Its gap is a discrepancy
 * against a claim, never a count of lost jobs or an addition to the drop. */
export function readingShortfall(row){
  try{
    const {previous,observed,end,largestTotal,largestTotalIds}=facts(row)
    const reason=reasons.get(end)
    check(reason&&count(previous)&&count(observed))
    let reportedGap=null
    if(largestTotal===null)check(largestTotalIds===null)
    else{
      check((end==='short_of_total'||end==='locales_read')&&count(largestTotal)&&count(largestTotalIds))
      // A positive gap rules out locales_read. Conversely, short_of_total
      // can come from another locale or repeated pages without a total.
      if(largestTotal>largestTotalIds){
        check(end==='short_of_total')
        reportedGap=largestTotal-largestTotalIds
      }
    }
    return {reason,observedDrop:Math.max(0,previous-observed),reportedGap}
  }catch{
    const error=TypeError('Invalid reading shortfall input')
    error.stack=error.toString()
    throw error
  }
}
