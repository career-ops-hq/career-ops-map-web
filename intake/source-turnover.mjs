const check=ok=>{if(!ok)throw Error()}
const text=value=>typeof value==='string'&&value.trim().length>0
const movement=()=>({sources:0,listed:0})
const losses=g=>g.removed.listed+g.silent.listed+g.down.listed
const gains=g=>g.added.listed+g.resumed.listed+g.up.listed
const order=(a,b)=>a<b?-1:a>b?1:0

function sum(a,b){
  const total=a+b
  check(Number.isSafeInteger(total))
  return total
}

function collect(rows,side,sources,providers){
  check(typeof rows!=='string')
  let total=0
  for(const row of rows){
    check(row&&typeof row==='object'&&!Array.isArray(row))
    const {key,kind,ats,listed}=row
    const groups=providers.get(kind)
    check(groups&&text(key)&&text(ats)&&Number.isSafeInteger(listed)&&listed>=0)
    let group=groups.get(ats)
    if(!group){
      group={kind,ats,before:0,after:0,added:movement(),removed:movement(),
        resumed:movement(),silent:movement(),up:movement(),down:movement()}
      groups.set(ats,group)
    }

    // The opaque key is unique across all groups in each edition. Capture
    // only its counters, since an iterator may reuse the same row object.
    let pair=sources.get(key)
    if(!pair){
      pair={group,before:undefined,after:undefined}
      sources.set(key,pair)
    }
    check(pair.group===group&&pair[side]===undefined)
    pair[side]=listed
    group[side]=sum(group[side],listed)
    total=sum(total,listed)
  }
  return total
}

function record(bucket,listed){
  bucket.sources=sum(bucket.sources,1)
  bucket.listed=sum(bucket.listed,listed)
}

function classify({group,before,after}){
  // Absence differs from a present source with zero listings.
  if(before===undefined)record(group.added,after)
  else if(after===undefined)record(group.removed,before)
  else if(after>before)record(before===0?group.resumed:group.up,after-before)
  else if(before>after)record(after===0?group.silent:group.down,before-after)
}

/** Each edition supplies {key,kind,ats,listed} once per verified source.
 * Rank groups by gross volume lost, breaking ties by kind and ATS in ordinal
 * order. Even equal volumes can represent entirely different postings. */
export function sourceTurnover(previous,current){
  try{
    const sources=new Map(),boards=new Map(),portals=new Map()
    const providers=new Map([['employer_board',boards],['portal',portals]])
    const before=collect(previous,'before',sources,providers)
    const after=collect(current,'after',sources,providers)
    for(const pair of sources.values())classify(pair)
    const groups=[...boards.values(),...portals.values()]
    for(const group of groups){
      // Reconcile the retained volume without adding two near-limit totals.
      const retained=group.before-losses(group)
      check(retained>=0&&retained===group.after-gains(group))
    }
    groups.sort((a,b)=>losses(b)-losses(a)||order(a.kind,b.kind)||order(a.ats,b.ats))
    return {before,after,groups}
  }catch{
    const error=Error('Unable to measure source turnover')
    error.stack=error.toString()
    throw error
  }
}
