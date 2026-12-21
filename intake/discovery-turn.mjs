import {planPilotBatch} from './pilot-batch.mjs'
import {planProviderWaves} from './provider-waves.mjs'

const channels=['web','cli','community','scanner','discovery','control']
const priorityBits=channels.map((_,i)=>1<<(channels.length-1-i))
const inbox=channel=>channel==='web'||channel==='cli'
// As in planProviderWaves, ignore region and fold only the ATS name.
const provider=item=>item.key.split('\n',2)[1].toLowerCase()

function field(record,name,optional=false){
  const entry=Object.getOwnPropertyDescriptor(record,name)
  if(!entry&&optional)return undefined
  if(!entry||!Object.hasOwn(entry,'value'))throw Error()
  return entry.value
}

function consolidate(rows){
  if(!Array.isArray(rows))throw Error()
  const count=field(rows,'length')
  if(count>5000)throw Error()
  const sources=new Map(),input=[]
  for(let i=0;i<count;i++){
    const row=field(rows,i)
    if(!row||typeof row!=='object'||Array.isArray(row))throw Error()
    const id=field(row,'id'),channel=field(row,'channel')
    // The pilot understands one catalog tier. Check the original channel
    // before projecting it, or a conflicting replay could look identical.
    if(!channels.includes(channel)||sources.has(id)&&sources.get(id)!==channel)throw Error()
    sources.set(id,channel)
    input.push({id,key:field(row,'key'),channel:inbox(channel)?channel:'catalog',
      decision:field(row,'decision'),receivedAt:field(row,'receivedAt')})
  }
  // Keep the entire decision set through the veto and alias pass. The
  // caller's limit is a board budget, applied only after source selection.
  const {work,excluded,review}=planPilotBatch(input,{limit:count})
  return {work,excluded,review,sources}
}

function rank(work,sources){
  // Web and CLI share the pilot's time/id priority. Whichever has the
  // first eligible receipt gets the first of their two source turns.
  const order=channels.slice()
  if(work.length&&sources.get(work[0].ids[0])==='cli')order.splice(0,2,'cli','web')
  const ranked=work.map(item=>{
    let mask=0,tier=order.length
    for(const id of item.ids){
      const channel=sources.get(id),i=order.indexOf(channel)
      mask|=priorityBits[i]
      tier=Math.min(tier,inbox(channel)?0:i)
    }
    return {item,mask,tier,ats:provider(item)}
  })
  // Stable sorting preserves the pilot's order within each source tier.
  return ranked.sort((a,b)=>a.tier-b.tier)
}

// Match at most six turns to providers. Move an earlier choice only when
// that opens a slot, preserving all the sources it must cover.
function spread(groups,maxPerProvider){
  const turns=groups.map(choices=>({choices,item:choices.values().next().value}))
  const owners=new Map(),unmatched=[]
  function assign(turn,seen,capacity){
    for(const [ats,item] of turn.choices){
      if(seen.has(ats))continue
      seen.add(ats)
      const slots=owners.get(ats)??[]
      const index=slots.length<capacity?slots.length:
        slots.findIndex(other=>assign(other,seen,capacity))
      if(index<0)continue
      slots[index]=turn
      owners.set(ats,slots)
      turn.item=item
      return true
    }
    return false
  }
  for(const turn of turns){
    const free=turn.choices.keys().find(ats=>!owners.has(ats))
    if(free!==undefined){
      owners.set(free,[turn])
      turn.item=turn.choices.get(free)
    }else if(!assign(turn,new Set(),1))unmatched.push(turn)
  }
  // Use extra slots only after maximizing distinct providers. A failed
  // assignment leaves other groupings of the same channels available.
  if(maxPerProvider!==undefined){
    for(const turn of unmatched)if(!assign(turn,new Set(),maxPerProvider))return
  }
  const first=new Set(turns.map(turn=>turn.item))
  return {first,repeats:first.size-owners.size}
}

// Each board can represent several eligible sources. For the six channels
// there are only 64 subsets. Count the fewest boards needed for each one,
// so an early single-source receipt cannot crowd out a feasible shared key.
function firstTurns(ranked,limit,maxPerProvider){
  const types=new Set(ranked.map(row=>row.mask))
  const singleProvider=ranked.every(row=>row.ats===ranked[0].ats)
  const cost=[0]
  // High bits represent higher priorities. The largest feasible subset
  // therefore honors source priority even when not every source fits.
  for(let subset=1;subset<(1<<channels.length);subset++){
    let min=Infinity
    for(const mask of types){
      if(mask&subset)min=Math.min(min,1+cost[subset&~mask])
    }
    cost.push(min)
  }
  const candidates=new Map()
  function choicesFor(required){
    if(candidates.has(required))return candidates.get(required)
    const choices=new Map()
    for(const {item,mask,ats} of ranked){
      if((mask&required)===required&&!choices.has(ats))choices.set(ats,item)
    }
    candidates.set(required,choices)
    return choices
  }

  // Always take the highest remaining source next. Each partition is
  // visited at most once per target, with only six possible sources.
  let best
  function visit(missing,groups){
    if(!missing){
      const result=spread(groups,maxPerProvider)
      if(result&&(!best||result.repeats<best.repeats))best=result
      return
    }
    const bit=priorityBits.find(flag=>flag&missing)
    const tried=new Set()
    for(const mask of types){
      const required=missing&mask,rest=missing&~mask
      if(!(required&bit)||tried.has(required)||cost[rest]>limit-groups.length-1)continue
      tried.add(required)
      visit(rest,[...groups,choicesFor(required)])
      // With only one provider, keep the earliest feasible receipts.
      if(best&&(singleProvider||best.repeats===0))return
    }
  }
  // Cost is a lower bound. A provider cap can make an otherwise affordable
  // set of source turns infeasible. Try the next set in priority order.
  for(let target=cost.length-1;target>=0&&!best;target--){
    if(cost[target]<=limit)visit(target,[])
  }
  return best.first
}

// Each pass counts whole boards independently, never individual ids.
function takePerProvider(maxPerProvider){
  const used=new Map()
  return item=>{
    const ats=provider(item),count=used.get(ats)??0
    if(count>=maxPerProvider)return false
    used.set(ats,count+1)
    return true
  }
}

function distribute(ordered,first,settings){
  const plan=planProviderWaves(ordered,settings)
  const selected=plan.waves.flat()
  if([...first].every(item=>selected.includes(item)))return plan

  // A second source on one ATS can lose its slot to the first turn of
  // another ATS. Reserve the source turns, then fill in provider order.
  const keep=new Set([...first,...selected.filter(item=>!first.has(item))].slice(0,settings.limit))
  const {waves}=planProviderWaves([...keep],settings)
  return {waves,deferred:ordered.filter(item=>!keep.has(item))}
}

function schedule(work,sources,options){
  if(!options||typeof options!=='object'||Array.isArray(options))throw Error()
  const requested=field(options,'limit',true)
  const limit=requested===undefined?30:requested
  const maxPerProvider=field(options,'maxPerProvider',true)
  if(!Number.isSafeInteger(limit)||limit<0||limit>30)throw Error()
  if(maxPerProvider!==undefined&&(!Number.isSafeInteger(maxPerProvider)||
     maxPerProvider<1||maxPerProvider>30))throw Error()
  const settings={limit,maxParallel:field(options,'maxParallel',true)}
  const ranked=rank(work,sources)
  const items=ranked.map(row=>row.item)
  const order=first=>[...first,...items.filter(item=>!first.has(item))]
  const first=firstTurns(ranked,limit)
  const original=order(first)
  const plan=distribute(original,first,settings)
  if(maxPerProvider===undefined||maxPerProvider>=limit||
     plan.waves.flat().every(takePerProvider(maxPerProvider)))return plan

  // Keep the original source turns when they fit. Refill from all
  // validated boards, including those beyond the original global cut.
  const reserved=[...first].every(takePerProvider(maxPerProvider))?first:
    firstTurns(ranked,limit,maxPerProvider)
  const ordered=reserved===first?original:order(reserved)
  const {waves}=distribute(ordered.filter(takePerProvider(maxPerProvider)),reserved,settings)
  const selected=new Set(waves.flat())
  return {waves,deferred:ordered.filter(item=>!selected.has(item))}
}

/**
 * Plan one bounded turn over the coordinator's complete decisions. Only
 * eligible receipt ids contribute source turns. The caller retains the
 * original id-to-channel mapping and all authority over actual reads.
 * Give web and CLI their first turns in pilot order, then community,
 * scanner, discovery and control. A shared key may serve several turns.
 *
 * @param {ReadonlyArray<{key:string|null,id:string,
 *   channel:'web'|'cli'|'community'|'scanner'|'discovery'|'control',
 *   decision:'eligible'|'review'|'excluded',receivedAt:string}>} rows
 * @param {{limit?:number,maxParallel?:number,maxPerProvider?:number}} [options]
 *   Up to 30 boards (default 30), 1-4 providers per wave (default 2)
 *   and an optional cap of 1-30 boards per provider for the whole turn.
 * @returns {{waves:Array<Array<{key:string,ids:string[]}>>,
 *   deferred:Array<{key:string,ids:string[]}>,excluded:string[],review:string[]}}
 */
export function planDiscoveryTurn(rows,options={}){
  try{
    const {work,excluded,review,sources}=consolidate(rows)
    return {...schedule(work,sources,options),excluded,review}
  }catch{
    throw TypeError('Invalid discovery turn')
  }
}
