// Read-only operator view of the private intake queue.
import {DatabaseSync} from 'node:sqlite'
import {join} from 'node:path'
import intake from '../public/intake.js'

const reasons=new Set(['no-board','unsupported','ambiguous','unverified','blocked','unavailable','limit','incomplete','discovery-off','needs-review'])
function clean(value){
  if(typeof value!=='string')return null
  const url=intake.boardAddress(value)
  if(!url)return null
  const u=new URL(url)
  // Avoid exposing paths that resemble credentials or personal identifiers.
  if(u.pathname.split('/').some(s=>s.length>40||/^[a-f0-9]{24,}$/i.test(s)))return null
  return url
}
// Count saved leads, not unique visitors or employers. A provider with
// many unsupported links is a candidate for another registry reader. Keep
// unknown identifiers and raw evidence out of the aggregate report.
function platformTotals(db){
  const groups=new Map()
  const sql="SELECT CASE WHEN json_valid(data) THEN json_extract(data,'$.ats') END AS ats, "+
    "CASE WHEN json_valid(data) THEN json_extract(data,'$.reason') END AS reason,state,count(*) AS total "+
    "FROM lead WHERE state IN ('review','paused') GROUP BY 1,2,3"
  for(const row of db.prepare(sql).iterate()){
    const ats=intake.providerName(row.ats)?row.ats:'other'
    const why=reasons.has(row.reason)?row.reason:'needs-review'
    const item=groups.get(ats)||{ats,total:0,review:0,paused:0,reasons:{}}
    item.total+=row.total
    item[row.state]+=row.total
    item.reasons[why]=(item.reasons[why]||0)+row.total
    groups.set(ats,item)
  }
  return [...groups.values()].sort((a,b)=>b.total-a.total||a.ats.localeCompare(b.ats))
}

export function readReview(dir,{count=false,byAts=false}={}){
  if(!dir)throw Error('MAP_INTAKE_DIR is required')
  const db=new DatabaseSync(join(dir,'inbox.sqlite'),{readOnly:true})
  try{
    if(byAts)return platformTotals(db)
    if(count){
      const totals={review:0,paused:0}
      for(const row of db.prepare("SELECT state,count(*) AS total FROM lead WHERE state IN ('review','paused') GROUP BY state").all())totals[row.state]=row.total
      return totals
    }
    const out=[],seen=new Set()
    for(const row of db.prepare("SELECT url,state,data FROM lead WHERE state IN ('review','paused') ORDER BY url,state").iterate()){
      const url=clean(row.url)
      // A redacted path must not look like a different actionable URL.
      // Report just its host so an operator can inspect the local record.
      const safe=url||intake.boardAddress(row.url)
      if(!safe)continue
      let data={}; try{data=JSON.parse(row.data)||{}}catch{}
      const item=url?{url,state:row.state}:{host:new URL(safe).hostname,pathHidden:true,state:row.state}
      const careers=clean(data.careers)
      if(careers)item.careers=careers
      if(reasons.has(data.reason))item.reason=data.reason
      if(typeof data.ats==='string'&&/^[a-z][a-z0-9-]{0,39}$/.test(data.ats))item.ats=data.ats
      const key=JSON.stringify(item); if(!seen.has(key)){seen.add(key);out.push(item)}
    }
    return out
  }finally{db.close()}
}
if(import.meta.main){
  if(process.env.MAP_SITE_ORIGIN||process.env.MAP_API_ORIGIN||process.env.VERCEL||process.env.AWS_LAMBDA_FUNCTION_NAME)throw Error('Private publisher required')
  const args=process.argv.slice(2)
  if(args.some(a=>!['--count','--by-ats'].includes(a))||args.length>1){
    console.error('Usage: node intake/review.mjs [--count | --by-ats]')
    process.exitCode=2
  }
  else try{
    const result=readReview(process.env.MAP_INTAKE_DIR,{count:args[0]==='--count',byAts:args[0]==='--by-ats'})
    for(const item of Array.isArray(result)?result:[result])console.log(JSON.stringify(item))
  }catch{console.error('Unable to read intake inbox');process.exitCode=1}
}
