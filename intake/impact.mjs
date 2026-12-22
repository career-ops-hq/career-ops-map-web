// Operator-only totals. No route serves this report. Publication evidence
// comes from the live supplement, not the number of submitted links or the
// number of people who saw a success message.
import {DatabaseSync} from 'node:sqlite'
import {existsSync,readFileSync} from 'node:fs'
import {join} from 'node:path'

const entries=['link','missing','story','other']
const events=['added_job_open',...entries.flatMap(key=>[key+'_sent',key+'_published'])]
export const validImpact=value=>events.includes(value)

function active(directory){
  const pointer=join(directory,'trial.json')
  if(!existsSync(pointer))return []
  const {id,base}=JSON.parse(readFileSync(pointer,'utf8'))
  if(!/^[a-f0-9]{24}$/.test(id))throw Error('Missing active catalog')
  if(id===base)return []
  const manifest=JSON.parse(readFileSync(join(directory,'editions',id,'manifest.json'),'utf8'))
  const intake=manifest.intake
  if(manifest.id!==id||intake?.base!==base||intake?.format!=='supplement-v1'||
    !Array.isArray(intake.sources)||intake.sources.some(s=>!Number.isSafeInteger(s.n)||s.n<1)||
    new Set(intake.sources.map(s=>s.brandKey)).size!==intake.sources.length)throw Error('Invalid active supplement')
  return intake.sources
}

export function intakeImpact(directory){
  if(!directory)throw Error('Set MAP_INTAKE_DIR to the private publisher directory')
  const db=new DatabaseSync(join(directory,'inbox.sqlite'),{readOnly:true,timeout:3000})
  try{
    db.exec('BEGIN')
    const companies=active(directory)
    const tables=new Set(db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(row=>row.name))
    const states=db.prepare('SELECT state,count(*) total FROM lead GROUP BY state').all()
    const submissions=states.reduce((n,row)=>n+row.total,0)
    const count=state=>states.find(row=>row.state===state)?.total||0
    // Include only the first verified receipt for each active board. A
    // duplicate or a missing historical timestamp cannot skew the median.
    const timings=db.prepare("SELECT MIN(json_extract(data,'$.publishedAt')-created) ms FROM lead "+
      "WHERE json_extract(data,'$.imported') IN (SELECT value FROM json_each(?)) "+
      "AND json_extract(data,'$.publishedAt')>=created GROUP BY json_extract(data,'$.imported') ORDER BY ms")
      .all(JSON.stringify(companies.map(s=>s.brandKey))).map(row=>row.ms)
    const middle=Math.floor(timings.length/2)
    const medianMs=timings.length?(timings[middle]+timings[(timings.length-1)-middle])/2:null
    const kits=tables.has('kit_spend')?db.prepare('SELECT count(*) n FROM kit_spend').get().n:0
    const logos=tables.has('spend')?db.prepare('SELECT count(*) n FROM spend').get().n:0
    const values=tables.has('impact')?new Map(db.prepare('SELECT event,total FROM impact').all().map(r=>[r.event,r.total])):new Map()
    const measured=Object.fromEntries(events.map(event=>[event,values.get(event)>=5?values.get(event):'<5']))
    return {
      active:{companies:companies.length,postings:companies.reduce((n,s)=>n+s.n,0)},
      links:{distinct:submissions,ready:count('ready'),review:count('review'),empty:count('empty'),
        paused:count('paused'),excluded:count('excluded'),awaitingPublication:count('publishing'),
        processing:['queued','finding','checking','branding','mapping','indexing'].reduce((n,s)=>n+count(s),0)},
      confirmation:{observations:timings.length,medianMs},
      reservations:{kits,logos,maximumCredits:kits*5+logos*2},
      // Optional, approximate browser activity. A repeat job opening may
      // count again. No visitor IDs, receipt IDs, stored links or times.
      observedActions:measured
    }
  }finally{db.close()}
}

if(import.meta.main)console.log(JSON.stringify(intakeImpact(process.env.MAP_INTAKE_DIR),null,2))
