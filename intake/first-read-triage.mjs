import {isProxy} from 'node:util/types'

const fields=['provider','reason','listed','before','earlier','matched','stopped']
const providerId=/^[a-z][a-z0-9_]{0,40}$/
const count=value=>Number.isSafeInteger(value)&&value>=0
const check=ok=>{if(!ok)throw Error()}

// The round stores a reader's own reason before falling back to
// whyNotComplete. The latter marks stops with "stop: " and prefixes adapter
// outcomes with "adapter: ". Do not search arbitrary diagnostics for words.
const brakes=new Set([
  'refused','refused_locally','split_refused','refused_503','block_page',
  'challenge','denied','rate_limited','waiting','outside_window',
  'not_allowed','robots_wildcard','robots_unreadable',
  'adapter: challenge','adapter: denied','adapter: refused','adapter: request_stopped'
])

function facts(input){
  check(input&&typeof input==='object'&&!isProxy(input)&&!Array.isArray(input))
  const proto=Object.getPrototypeOf(input)
  check((proto===null||proto===Object.prototype)&&Reflect.ownKeys(input).length===fields.length)
  const data=Object.create(null)
  for(const name of fields){
    const entry=Object.getOwnPropertyDescriptor(input,name)
    check(entry?.enumerable&&Object.hasOwn(entry,'value'))
    data[name]=entry.value
  }
  check(typeof data.provider==='string'&&providerId.test(data.provider))
  check(data.reason===null||typeof data.reason==='string')
  check(count(data.listed)&&(data.before===null||count(data.before))&&(data.earlier===null||count(data.earlier)))
  check(typeof data.matched==='boolean'&&typeof data.stopped==='boolean')
  return data
}

function decide({provider,reason,listed,before,earlier,matched,stopped}){
  if(stopped||brakes.has(reason)||reason?.startsWith('stop: '))return 'hold'
  if(!matched)return 'identity'

  // A missing row is not a zero. Keep a second zero visible while the
  // earlier positive count is still in the comparison window.
  const last=before??earlier
  if(last!==null&&listed<last)return 'loss'
  if(listed===0&&earlier!==null&&earlier>0)return 'loss'

  // Workday cannot prove that the union spans the board. Teamtailor caps
  // feed items before card validation, so listed need not reach the cap.
  if(listed>0&&((provider==='workday'&&reason==='split_union')||
    (provider==='teamtailor'&&reason==='at_feed_cap')))return 'partial'
  return 'review'
}

/** The caller selects attempted sources with no complete reading. A drop in
 * listed cards proves no individual closure. No action grants permission
 * to retry, admit, withdraw or write anything. */
export function firstReadTriage(input){
  try{
    return {action:decide(facts(input))}
  }catch{
    const error=TypeError('Invalid first read triage input')
    error.stack=error.toString()
    throw error
  }
}
