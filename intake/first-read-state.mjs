const inputFields=['previous','next','registryRowDigest','readingAt','visibleIds']
const stateFields=['complete_ids','due_at','failures','full_read_at','interval',
  'last_complete_reading_at','last_reading_at','registry_row_digest']
const check=ok=>{if(!ok)throw Error()}

function record(value,fields){
  check(value&&typeof value==='object'&&!Array.isArray(value))
  const proto=Object.getPrototypeOf(value)
  check((proto===null||proto===Object.prototype)&&Reflect.ownKeys(value).length===fields.length&&
    fields.every(name=>Object.hasOwn(value,name)))
}

function instant(value){
  check(typeof value==='string'&&/^(?!0000)\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(value))
  // Reject rollover dates and 24:00 instead of accepting their normalized day.
  check(new Date(value).toISOString()===value.slice(0,-1)+'.000Z')
}

/** Check private continuity only. The caller verifies the visible cards,
 * the registry row and the native schedule separately. */
export function verifyFirstReadState(input){
  try{
    record(input,inputFields)
    const {previous,next,registryRowDigest,readingAt,visibleIds}=input
    record(previous,[])
    record(next,stateFields)
    check(typeof registryRowDigest==='string'&&/^[a-f0-9]{64}$/.test(registryRowDigest)&&
      next.registry_row_digest===registryRowDigest)
    instant(readingAt)
    instant(next.due_at)
    check(next.full_read_at===readingAt&&next.last_complete_reading_at===readingAt&&
      next.last_reading_at===readingAt&&next.due_at>readingAt)
    check(next.failures===0&&Number.isSafeInteger(next.interval)&&next.interval>0)

    const ids=next.complete_ids
    check(Array.isArray(visibleIds)&&visibleIds.length>0&&Array.isArray(ids)&&ids.length>=visibleIds.length)
    // A received ID can lack a card. Consume exact visible IDs so an
    // unrelated addition cannot compensate for a missing one.
    const missing=new Set(visibleIds)
    check(missing.size===visibleIds.length)
    let last=''
    for(const id of ids){
      // The registry uses JS string order, including for non-ASCII IDs.
      check(typeof id==='string'&&id.isWellFormed()&&id.trim()!==''&&!/\p{Cc}/u.test(id)&&id>last)
      missing.delete(id)
      last=id
    }
    check(missing.size===0)
    return {visible:visibleIds.length,included:ids.length}
  }catch{
    const error=Error('First read state verification failed')
    error.stack=error.toString()
    throw error
  }
}
