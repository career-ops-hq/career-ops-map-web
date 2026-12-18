import {readFileSync} from 'node:fs'
import {pathToFileURL} from 'node:url'

// Keep a separate reference implementation. The verifier must not
// reproduce mistakes by importing the engine's eligibility masks.
function distance(a,b){
  const r=Math.PI/180
  const h=Math.sin((a.lat-b.lat)*r/2)**2+
    Math.cos(a.lat*r)*Math.cos(b.lat*r)*Math.sin((a.lon-b.lon)*r/2)**2
  return 12742*Math.asin(Math.sqrt(Math.min(1,h)))
}

// Build the inverted index once; a posting may link to several destinations.
export function checkDepartures(supplement,names,columns,cityDB,search){
  const {country,rows}=supplement
  const places=Array.from(columns.cityIds,id=>cityDB.place(id))
  const lists=places.map(p=>p?.country===country?[]:null)
  const markets=columns.geos.map(s=>s?s.split(' '):[])
  for(let id=1;id<columns.start.length-1;id++){
    if(!markets[columns.geo[id]]?.includes(country))continue
    for(let j=columns.start[id];j<columns.start[id+1];j++)lists[columns.city[j]]?.push(id)
  }
  const destinations=places.map((p,i)=>p?.country===country?{...p,ids:lists[i]}:null).filter(Boolean)
  const rowById=new Map(rows.map(row=>[row[0],row]))
  const byId=new Map(destinations.map(p=>[p.id,p]))
  const failures=[],seen=new Set()
  let origins=0,checks=0
  if(!names.length||rowById.size!==rows.length)throw Error('Empty or ambiguous reference data')
  for(const name of names){
    const row=rowById.get(name.id)
    if(!row||name.country!==country||row[1]!==name.lat||row[2]!==name.lon||
       seen.has(name.id)||cityDB.place(name.id))throw Error('Unexpected departure '+name.id)
    seen.add(name.id)
    origins++
    const departure={...name,originOnly:true,slug:'from-'+name.id}
    const times=new Map()
    for(const [id,minutes] of row[3]){
      const p=byId.get(id),target=rowById.get(id)
      if(p&&target&&p.lat===target[1]&&p.lon===target[2]&&Number.isFinite(minutes)&&minutes>0)
        times.set(id,Math.min(times.get(id)??Infinity,minutes))
    }
    // Count each posting once per budget, even with multiple work sites.
    const sets=Array.from({length:6},()=>new Set())
    for(const p of destinations){
      const km=distance(departure,p),minutes=times.get(p.id)
      for(let i=0;i<3;i++)if(km<=[25,50,100][i])for(const id of p.ids)sets[i].add(id)
      for(let i=0;i<3;i++)if(minutes!==undefined&&minutes<=[30,45,60][i])for(const id of p.ids)sets[i+3].add(id)
    }
    for(let i=0;i<6;i++){
      if(i>=3&&!times.size)continue
      const key=i<3?'radius':'drive',limit=i<3?[25,50,100][i]:[30,45,60][i-3]
      const params=new URLSearchParams({country,city:String(name.id),[key]:String(limit),count:'1'})
      const actual=search(params,times.size?times:undefined,departure).matches,expected=sets[i].size
      checks++
      if(actual!==expected)failures.push({id:name.id,unit:key,limit,expected,actual})
    }
  }
  return {country,origins,checks,failures}
}

if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
  const [supplement,names]=process.argv.slice(2)
  if(!supplement||!names)throw Error('Usage: node check-departures.mjs <supplement.json> <names.json>')
  const read=p=>JSON.parse(readFileSync(p,'utf8'))
  const {searchColumns,cityDB,search}=await import('../../catalog.mjs')
  const result=checkDepartures(read(supplement),read(names),searchColumns(),cityDB,search)
  console.log(JSON.stringify(result))
  if(result.failures.length)process.exitCode=1
}
