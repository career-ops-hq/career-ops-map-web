// Aggregate one verified cut. The opaque source keys are only used to
// reject duplicates, including a key repeated under another kind or ATS.
const text=value=>typeof value==='string'&&value.isWellFormed()&&value.trim().length>0
// Only the provider label is public. Reject misplaced addresses and receipt
// keys here without parsing, trimming or folding the opaque source identity.
const validAts=value=>text(value)&&!/[@\r\n]|\/\//.test(value)
const field=(row,name)=>Object.getOwnPropertyDescriptor(row,name)?.value
const compare=(a,b)=>a<b?-1:a>b?1:0

function summarize(kind,ats,counts){
  counts.sort((a,b)=>a-b)
  const sources=counts.length
  // Nearest rank is one-based over the full group, including silent sources.
  const rank=percent=>counts[Math.ceil(sources*percent/100)-1]
  let positive=0,listed=0,top10=0,top200=0,atLeast1000=0,atLeast5000=0
  for(let i=0;i<sources;i++){
    const n=counts[i]
    listed+=n
    if(n>0)positive++
    if(n>=1000)atLeast1000++
    if(n>=5000)atLeast5000++
    if(i>=sources-10)top10+=n
    if(i>=sources-200)top200+=n
  }
  return {kind,ats,sources,positive,listed,p50:rank(50),p90:rank(90),p99:rank(99),
    max:counts.at(-1),top10,top200,atLeast1000,atLeast5000}
}

export function sourceYield(rows){
  try{
    if(!rows||typeof rows==='string')throw Error()
    const seen=new Set()
    const kinds=new Map([['employer_board',new Map()],['portal',new Map()]])
    let listed=0
    for(const row of rows){
      if(!row||typeof row!=='object'||Array.isArray(row))throw Error()
      const key=field(row,'key'),byAts=kinds.get(field(row,'kind'))
      const ats=field(row,'ats'),n=field(row,'listed')
      if(!text(key)||seen.has(key)||!byAts||!validAts(ats)||!Number.isSafeInteger(n)||n<0)throw Error()
      seen.add(key)
      // Nonnegative volumes bound every group and top sum by this total.
      listed+=n
      if(!Number.isSafeInteger(listed))throw Error()
      if(!byAts.has(ats))byAts.set(ats,[])
      // Ties between -0 and 0 must give the same rank in either input order.
      byAts.get(ats).push(n===0?0:n)
    }
    const groups=[]
    for(const [kind,byAts] of kinds)for(const [ats,counts] of byAts)
      groups.push(summarize(kind,ats,counts))
    groups.sort((a,b)=>b.listed-a.listed||compare(a.kind,b.kind)||compare(a.ats,b.ats))
    return {sources:seen.size,listed,groups}
  }catch{
    // An iterator failure can contain a private source address.
    const error=Error('Unable to measure source yield')
    error.stack=error.toString()
    throw error
  }
}
