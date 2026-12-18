// Compare two builds of the same offline partition. A change to a label
// (5 -> 10 min) is different from a change to the set of jobs within
// 30, 45 or 60 min. Compare actual town IDs, not just totals. Never read
// user queries, addresses or the live search service.
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {pathToFileURL} from 'node:url'
import {packDriving} from '../driving-table.mjs'

const budgets=[30,45,60]
function index(table){
  packDriving(table) // Reuse the production reader's coordinate and link checks.
  return new Map(table.rows.map(row=>[row[0],row]))
}

export function changes(before,after){
  assert.equal(after.country,before.country,'Compare the same market')
  const old=index(before),current=index(after)
  const limits=Object.fromEntries(budgets.map(n=>[n,{added:0,removed:0}]))
  const towns={added:0,removed:0,moved:0}
  let pairs=0,origins=0
  const examples=[]
  for(const id of new Set([...old.keys(),...current.keys()])){
    const a=old.get(id),b=current.get(id)
    if(!a)towns.added++
    else if(!b)towns.removed++
    else if(a[1]!==b[1]||a[2]!==b[2])towns.moved++
    const start=pairs
    const previous=new Map(a?.[3]),next=new Map(b?.[3])
    for(const target of new Set([...previous.keys(),...next.keys()])){
      const from=previous.get(target),to=next.get(target)
      if(from===to)continue
      pairs++
      if(examples.length<20)examples.push({id,target,from:from??null,to:to??null})
      for(const n of budgets){
        const hit=(from??Infinity)<=n,now=(to??Infinity)<=n
        if(hit!==now)limits[n][now?'added':'removed']++
      }
    }
    if(pairs!==start)origins++
  }
  // Coordinates can change a distance-based search even with the exact
  // same time bands. Flag any change to the input dictionary separately.
  const stable=Object.values(towns).every(v=>!v)&&budgets.every(n=>!limits[n].added&&!limits[n].removed)
  return {country:before.country,from:before.asOf,to:after.asOf,towns,origins,pairs,limits,stable,examples}
}

if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
  const [a,b,flag,...extra]=process.argv.slice(2)
  assert(a&&b&&(!flag||flag==='--same-limits')&&!extra.length,
    'Usage: node changes.mjs before.json after.json [--same-limits]')
  const report=changes(...[a,b].map(f=>JSON.parse(readFileSync(f))))
  console.log(JSON.stringify(report))
  if(flag&&!report.stable)process.exitCode=1
}
