const atsPattern=/^[a-z][a-z0-9-]{0,47}$/
const counters=['before','after','both','lost','gained']

function classify(both,lost){
  if(!both)return 'unknown'
  // Only losses below 500 reach the percentage test, keeping the product
  // exact even when the number of retained postings is a large safe integer.
  if(lost>=500||lost>=10&&lost*20>=both)return 'review'
  return lost?'watch':'ok'
}

function measure(row){
  if(!row||typeof row!=='object'||Array.isArray(row))throw Error()
  // SQLite yields null-prototype records. Copy only own data fields before
  // advancing a cursor that may reuse the same object for the next ATS.
  const fields=Object.create(null)
  for(const key of Reflect.ownKeys(row)){
    const entry=Object.getOwnPropertyDescriptor(row,key)
    if(!Object.hasOwn(entry,'value'))throw Error()
    if(key==='ats'||counters.includes(key))fields[key]=entry.value
  }
  if(typeof fields.ats!=='string'||!atsPattern.test(fields.ats))throw Error()
  for(const key of counters){
    if(!Number.isSafeInteger(fields[key])||fields[key]<0)throw Error()
  }
  const {ats,before,after,both,lost,gained}=fields
  // The two transitions are disjoint subsets of the same stable references.
  if(both>before||both>after||lost>both-gained)throw Error()
  return {ats,before,after,both,lost,gained,state:classify(both,lost)}
}

// The caller counts a loss only when a retained posting loses its last city.
// Inventory changes and newly located postings cannot cancel that loss.
export function placeCoverage(rows){
  try{
    if(typeof rows==='string')throw Error()
    const seen=new Set(),report=[]
    for(const row of rows){
      const group=measure(row)
      if(seen.has(group.ats))throw Error()
      seen.add(group.ats)
      report.push(group)
    }
    return report.sort((a,b)=>a.ats<b.ats?-1:a.ats>b.ats?1:0)
  }catch{
    // A failed input cursor can include private details in its exception.
    const error=TypeError('Invalid place coverage input')
    error.stack=error.toString()
    throw error
  }
}
