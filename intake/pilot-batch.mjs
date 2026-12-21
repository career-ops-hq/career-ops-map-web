// One private Studio review. Only the registry can establish a board key.
// In particular, keep case, region and embedded line breaks intact.
const channels=new Set(['web','cli','catalog'])
const decisions=new Set(['eligible','review','excluded'])
const utc=/^\d{4}-\d\d-\d\dT\d\d:\d\d:[0-5]\d(?:\.\d{1,9})?Z$/
const token=value=>typeof value==='string'&&value.length>0&&value.trim()===value

function field(record,name){
  const entry=Object.getOwnPropertyDescriptor(record,name)
  if(!entry||!Object.hasOwn(entry,'value'))throw Error()
  return entry.value
}

function snapshot(rows,options){
  if(!Array.isArray(rows)||!options||typeof options!=='object'||Array.isArray(options))throw Error()
  const requested=Object.hasOwn(options,'limit')?field(options,'limit'):undefined
  const limit=requested===undefined?30:requested
  if(!Number.isSafeInteger(limit)||limit<0)throw Error()

  const receipts=new Map(),blocked=new Set()
  const length=field(rows,'length')
  for(let i=0;i<length;i++){
    const row=field(rows,i)
    if(!row||typeof row!=='object'||Array.isArray(row))throw Error()
    const id=field(row,'id'),key=field(row,'key'),channel=field(row,'channel')
    const receivedAt=field(row,'receivedAt'),decision=field(row,'decision')
    if(!token(id)||/[\x00-\x1f\x7f]/.test(id)||key!==null&&!token(key)||
       !channels.has(channel)||!decisions.has(decision)||
       typeof receivedAt!=='string'||!utc.test(receivedAt))throw Error()
    const time=Temporal.Instant.from(receivedAt).epochNanoseconds
    const prior=receipts.get(id)
    if(prior){
      // Never resolve contradictory receipt data by arrival order.
      if(prior.key!==key||prior.channel!==channel||prior.time!==time||prior.decision!==decision)throw Error()
      continue
    }
    receipts.set(id,{id,key,channel,time,decision})
    // See every veto before assigning the first slot, including late arrivals.
    if(decision==='excluded'&&key!==null)blocked.add(key)
  }
  return {receipts,blocked,limit}
}

function priority(a,b){
  const tier=Number(a.channel==='catalog')-Number(b.channel==='catalog')
  if(tier)return tier
  if(a.time!==b.time)return a.time<b.time?-1:1
  return a.id<b.id?-1:a.id>b.id?1:0
}

/**
 * Plan one complete current decision set, including exclusions. Use opaque
 * receipt ids, verified registry keys or null, and ISO UTC timestamps with
 * seconds, optional 1-9 fractional digits and Z. Repeat ids must agree on
 * all four fields including the instant. Bad input throws a generic TypeError.
 *
 * Web and CLI share priority, then catalog. Within each tier order by instant
 * and id. A veto covers its entire non-null key. Otherwise a missing key or
 * review decision stays in review. Only eligible receipts rank a key.
 * The nonnegative integer limit counts distinct boards (default 30).
 * The caller owns receipt provenance, leases and permission to read.
 *
 * @param {ReadonlyArray<{id:string, key:string|null, channel:'web'|'cli'|'catalog',
 *   receivedAt:string, decision:'eligible'|'review'|'excluded'}>} rows
 * @param {{limit?:number}} [options]
 * @returns {{work:Array<{key:string,ids:string[]}>, review:string[], excluded:string[], deferred:string[]}}
 */
export function planPilotBatch(rows,options={}){
  let input
  try{input=snapshot(rows,options)}catch{
    // Invalid dates and property inspection can expose private input.
    throw TypeError('Invalid pilot batch')
  }
  const {receipts,blocked,limit}=input
  const selected=new Map(),review=[],excluded=[],deferred=[]
  for(const {id,key,decision} of [...receipts.values()].sort(priority)){
    if(decision==='excluded'||blocked.has(key))excluded.push(id)
    else if(decision==='review'||key===null)review.push(id)
    else if(selected.has(key))selected.get(key).push(id)
    else if(selected.size<limit)selected.set(key,[id])
    else deferred.push(id)
  }
  const work=Array.from(selected,([key,ids])=>({key,ids}))
  return {work,review,excluded,deferred}
}
