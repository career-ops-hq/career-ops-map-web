// Optional offline review index. Show the real trade-off between a
// 25 km radius and each drive-time threshold. Two offices for a job
// may qualify by different rules. Evaluate the union per posting ID.
import {pathToFileURL} from 'node:url'
import {distance} from './priorities.mjs'

export function comparisons({cityIds,city,start},places,library){
  const byId=new Map(places.map(p=>[p.id,p])),lookup=id=>byId.get(id)
  const markets=new Map(),jobs=new Map()
  const offices=cityIds.map(id=>{
    const p=lookup(id)
    if(!markets.has(p.country))markets.set(p.country,[])
    markets.get(p.country).push(p)
    const row=[]
    jobs.set(id,row)
    return row
  })
  for(let id=1;id<=start.length-2;id++){
    for(let i=start[id];i<start[id+1];i++)offices[city[i]].push(id)
  }
  // Bits are origin, within 25 km, and within 30 / 45 / 60 minutes.
  // Scratch space is linear in postings and reused across origins.
  const bits=new Uint8Array(start.length-1)
  const touched=new Uint32Array(bits.length)
  let length=0
  function include(town,flag){
    for(const job of jobs.get(town)||[]){
      if(!bits[job])touched[length++]=job
      bits[job]|=flag
    }
  }
  const output=[]
  for(const market of markets.values()){
    const sorted=market.sort((a,b)=>a.lat-b.lat||a.id-b.id)
    let first=0
    for(const origin of sorted){
      const times=library?.from(origin,lookup)
      if(!times?.size)continue
      include(origin.id,31)
      // One quarter of a latitude degree comfortably encloses 25 km.
      // Longitude wraps naturally in the great-circle calculation.
      while(sorted[first].lat<origin.lat-.25)first++
      for(let i=first;i<sorted.length&&sorted[i].lat<=origin.lat+.25;i++){
        if(sorted[i]!==origin&&distance(origin,sorted[i])<=25)include(sorted[i].id,2)
      }
      for(const [id,t] of times)include(id,t<=30?28:t<=45?24:16)
      const row={id:origin.id,country:origin.country,region:origin.region||'',name:origin.name,
        city:0,radius:0,totals:[0,0,0],common:[0,0,0]}
      for(let i=0;i<length;i++){
        const job=touched[i],flags=bits[job]
        if(flags&1)row.city++
        if(flags&2)row.radius++
        for(let j=0;j<3;j++){
          if(flags&(4<<j)){
            row.totals[j]++
            if(flags&2)row.common[j]++
          }
        }
        bits[job]=0
      }
      length=0
      output.push(row)
    }
  }
  return output.sort((a,b)=>b.city-a.city||a.id-b.id)
}

// Separate equal counts from identical sets. A job that lists two offices
// may be reachable through a different office under each rule. Only count
// origins here, never sum the same job over hundreds of catchments.
export function compareLimits(rows){
  const vs25km=[30,45,60].map(minutes=>({minutes,changed:0,exchanged:0,equalButDifferent:0,addsToCity:0,firstGain:0}))
  let noDriveGain=0
  for(const {city,radius,totals,common} of rows){
    let gained=false
    for(const [i,band] of vs25km.entries()){
      const added=totals[i]-common[i],removed=radius-common[i]
      if(added||removed)band.changed++
      if(added&&removed)band.exchanged++
      if(added&&added===removed)band.equalButDifferent++
      if(totals[i]>city){
        band.addsToCity++
        if(!gained)band.firstGain++
        gained=true
      }
    }
    if(!gained)noDriveGain++
  }
  return {origins:rows.length,noDriveGain,vs25km}
}

if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
  const {drives}=await import('../files.mjs')
  if(!drives)throw Error('Configure local driving data first')
  const {cityDB,searchColumns,meta}=await import('../../../catalog.mjs')
  const rows=comparisons(searchColumns(),cityDB.dictionary(),drives)
  const details=process.argv.includes('--summary')?compareLimits(rows):{rows}
  console.log(JSON.stringify({version:meta.version,roads:drives.asOf,...details}))
}
