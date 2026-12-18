// Offline planning report. This reads the public posting columns, never
// analytics, IPs or people's searches. A straight-line neighbour is only a
// candidate for routing. Neither a commute nor demand is inferred here.
import {pathToFileURL} from 'node:url'

const rad=Math.PI/180
export function distance(a,b){
  const h=Math.sin((a.lat-b.lat)*rad/2)**2+
    Math.cos(a.lat*rad)*Math.cos(b.lat*rad)*Math.sin((a.lon-b.lon)*rad/2)**2
  return 12742*Math.asin(Math.sqrt(Math.min(1,h)))
}

export function priorities({cityIds,city,start,remote},places){
  const total=start.length-2,groups=new Map()
  const byId=new Map(places.map(p=>[p.id,p]))
  const towns=cityIds.map(id=>{
    const p=byId.get(id)
    if(!p)throw Error('Missing town '+id)
    const town={...p,jobs:[],around:[],near:[]}
    if(!groups.has(p.country))groups.set(p.country,[])
    groups.get(p.country).push(town)
    return town
  })
  let located=0,local=0
  for(let id=1;id<=total;id++){
    if(start[id]===start[id+1])continue
    located++
    if(remote[id])continue
    local++
    for(let i=start[id];i<start[id+1];i++)towns[city[i]].jobs.push(id)
  }
  // Deduplicate posting IDs within a country, a hub and a rollout, even
  // if one posting has multiple locations. Reuse an ordinal array to
  // avoid building a large temporary Set for every overlapping region.
  const seen=new Uint32Array(total+1)
  let stamp=0
  function union(selected,mark=++stamp){
    let n=0
    for(const town of selected)for(const id of town.jobs){
      if(seen[id]===mark)continue
      seen[id]=mark
      n++
    }
    return n
  }
  const countries=[],areas=[]
  let pairs=0
  for(const [country,list] of groups){
    list.sort((a,b)=>a.lat-b.lat||a.id-b.id)
    let tests=0
    for(const [i,a] of list.entries()){
      for(let j=i+1;j<list.length;j++){
        const b=list[j]
        if(b.lat-a.lat>1)break
        const km=distance(a,b)
        if(km>100)continue
        tests+=2
        if(!a.jobs.length||!b.jobs.length)continue
        a.around.push(b);b.around.push(a)
        if(km<=50){a.near.push(b);b.near.push(a)}
      }
    }
    pairs+=tests
    // A town helps a candidate explore when another nearby town has
    // at least one posting absent here. Short-circuit as soon as it does.
    const eligible=list.filter(t=>{
      if(!t.around.length)return false
      if(t.around.some(p=>p.jobs.length>t.jobs.length))return true
      union([t])
      return t.around.some(p=>p.jobs.some(id=>seen[id]!==stamp))
    })
    countries.push({country,towns:list.length,pairs:tests,located:union(list),
      origins:eligible.length,potential:union(eligible),eligible})
    // Anchor each area on its busiest town, never an arbitrarily chosen
    // suburb. Overlapping 50 km circles are independent comparisons.
    for(const p of list){
      if(!p.near.length||p.near.some(q=>q.jobs.length>p.jobs.length||
          q.jobs.length===p.jobs.length&&q.id<p.id))continue
      const jobs=union([p,...p.near])
      if(jobs>p.jobs.length)areas.push({country,city:p.name,region:p.region,id:p.id,
        jobs,central:p.jobs.length,additional:jobs-p.jobs.length,towns:p.near.length+1})
    }
  }
  countries.sort((a,b)=>b.potential-a.potential||a.country.localeCompare(b.country))
  const wave=++stamp
  let served=0
  for(const c of countries){
    served+=union(c.eligible,wave)
    c.cumulative=served
    delete c.eligible
  }
  areas.sort((a,b)=>b.jobs-a.jobs||a.id-b.id)
  return {total,located,local,potential:served,towns:towns.length,
    markets:groups.size,pairs,allPairs:towns.length*(towns.length-1),countries,areas}
}

if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
  const {cityDB,meta,searchColumns}=await import('../../../catalog.mjs')
  const report=priorities(searchColumns(),cityDB.dictionary())
  process.stdout.write(JSON.stringify({built:meta.built,...report},null,2)+'\n')
}
