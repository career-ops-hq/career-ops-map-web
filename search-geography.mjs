// Geography is computed from matching cards. One posting may be visible in
// several countries or cities, yet it counts only once in the global total,
// the mapped total, a saved comparison and each cumulative distance band.
const countryNames=new Intl.DisplayNames('en',{type:'region'})

function distanceKm(a,b){
  const rad=Math.PI/180
  const h=Math.sin((b.lat-a.lat)*rad/2)**2+
    Math.cos(b.lat*rad)*Math.cos(a.lat*rad)*Math.sin((b.lon-a.lon)*rad/2)**2
  return 12742*Math.asin(Math.sqrt(Math.min(1,h)))
}

// Compact a subset without retaining a reference to the original backing
// store. A tiny city result should not pin a million country ids in the LRU.
export function subset(ids,accept,expected=4096){
  // Facets and distance bands often tell us the exact capacity up front.
  // A hint is never a limit. Grow if a filter includes additional cards.
  let buffer=new Uint32Array(Math.min(ids.length,Math.max(1,expected)))
  let n=0
  for(let i=0;i<ids.length;i++){
    const id=ids[i]
    if(!accept(id,i))continue
    if(n===buffer.length){
      const next=new Uint32Array(Math.min(n*2,ids.length))
      next.set(buffer)
      buffer=next
    }
    buffer[n++]=id
  }
  if(n===ids.length)return ids
  return n===buffer.length?buffer:buffer.slice(0,n)
}

export function geography(columns,cityDB,coords){
  const {start,city,day,ages,geo,geos,remote}=columns
  const places=columns.cityIds.map(id=>cityDB.place(id))
  const ordinal=new Map(places.map((p,i)=>[p.id,i]))
  const markets=geos.map(s=>s?s.split(' '):[])
  const order=geos.map((_,i)=>i).sort((a,b)=>geos[a]<geos[b]?-1:geos[a]>geos[b]?1:0)
  const isRecent=ages.map(d=>+(d>=0&&d<=6))
  const coverage=new Map()
  function countryMask(cc){
    if(!coverage.has(cc)){
      coverage.set(cc,Uint8Array.from(markets,codes=>cc==='XX'?!codes.length:codes.includes(cc)))
    }
    return coverage.get(cc)
  }
  function inCountry(ids,cc){
    if(!cc)return ids
    const included=countryMask(cc)
    return subset(ids,id=>included[geo[id]])
  }
  // The unfiltered edition has consecutive ids and exact country counts.
  // For a large market, walk the compact geography column directly. Write
  // the candidate id first, then advance by the membership bit (0 or 1).
  // Rejected rows reuse the same slot. One spare slot handles trailing
  // non-members after the last accepted job. Never expose that slot.
  function marketIds(cc,n){
    const included=countryMask(cc),ids=new Uint32Array(n+1)
    let written=0
    for(let id=1;id<geo.length;id++){
      ids[written]=id
      written+=included[geo[id]]
    }
    if(written!==n)throw Error('Country count differs from the search index')
    return ids.subarray(0,n)
  }

  // Resolve the union of cities and regions once, outside the card loop.
  // Country filters are evaluated separately, on the market of each link.
  function areaMask(extra){
    if(!extra?.cities.length&&!extra?.regions.length)return null
    const mask=new Uint8Array(places.length)
    for(const id of extra.cities)mask[ordinal.get(id)]=1
    if(extra.regions.length){
      const regions=new Set(extra.regions)
      for(let i=0;i<places.length;i++){
        const p=places[i]
        if(regions.has(p.country+'.'+p.region))mask[i]=1
      }
    }
    return mask
  }
  function inArea(ids,mask){
    return subset(ids,id=>{
      for(let j=start[id];j<start[id+1];j++)if(mask[city[j]])return true
      return false
    })
  }
  function scopedMarkets(id,mask){
    const codes=[]
    for(let j=start[id];j<start[id+1];j++){
      const index=city[j]
      if(!mask[index])continue
      const cc=places[index].country
      if(!codes.includes(cc))codes.push(cc)
    }
    return codes.join(' ')
  }

  // There are only a few thousand distinct country combinations. Count each
  // group before expanding it. The lexical group order also preserves the
  // published order of tied countries across SQLite and JavaScript.
  function facets({ids,area,countries}){
    let remoteCount=0,week=0,unplaced=0
    const counts=new Map()
    function add(codes,n,fresh){
      let located=false
      for(const cc of codes){
        if(countries?.length?!countries.includes(cc):!coords[cc])continue
        located=true
        if(!counts.has(cc))counts.set(cc,{code:cc,n:0,name:countryNames.of(cc),lat:coords[cc][0],lon:coords[cc][1],week:0})
        const row=counts.get(cc)
        row.n+=n
        row.week+=fresh
      }
      if(!located)unplaced+=n
    }
    if(area){
      const groups=new Map()
      for(const id of ids){
        const key=scopedMarkets(id,area)
        if(!groups.has(key))groups.set(key,{n:0,week:0})
        const row=groups.get(key)
        row.n++
        row.week+=isRecent[day[id]]
        remoteCount+=remote[id]
        week+=isRecent[day[id]]
      }
      for(const key of [...groups.keys()].sort()){
        const row=groups.get(key)
        add(key.split(' '),row.n,row.week)
      }
    }else{
      const totals=new Uint32Array(geos.length),recent=new Uint32Array(geos.length)
      for(const id of ids){
        const bucket=geo[id],fresh=isRecent[day[id]]
        totals[bucket]++
        recent[bucket]+=fresh
        remoteCount+=remote[id]
        week+=fresh
      }
      for(const i of order)if(totals[i])add(markets[i],totals[i],recent[i])
    }
    return {total:ids.length,remote:remoteCount,unplaced,week,countries:[...counts.values()].sort((a,b)=>b.n-a.n)}
  }

  function cities(ids,cc,{area,countries}){
    let mapped=0
    const totals=new Uint32Array(places.length)
    // Narrow queries touch a handful of cities. Check eligibility on the
    // first link to each city, without scanning the entire dictionary.
    const touched=[]
    const excluded=0xffffffff
    for(const id of ids){
      let found=false
      for(let j=start[id];j<start[id+1];j++){
        const index=city[j]
        if(!totals[index]){
          const country=places[index].country
          if((cc&&cc!==country)||(area&&!area[index])||(countries?.length&&!countries.includes(country))){
            totals[index]=excluded
            continue
          }
          touched.push(index)
        }else if(totals[index]===excluded)continue
        totals[index]++
        found=true
      }
      if(found)mapped++
    }
    const rows=touched.map(i=>({...places[i],n:totals[i]}))
    rows.sort((a,b)=>b.n-a.n||a.id-b.id)
    return {mapped,places:rows}
  }
  function inCity(ids,place,other){
    const a=ordinal.get(place.id),b=other&&ordinal.get(other.id)
    return subset(ids,id=>{
      for(let j=start[id];j<start[id+1];j++)if(city[j]===a||city[j]===b)return true
      return false
    })
  }

  // Rank nearby towns once, then visit only the already matched cards. This
  // avoids a city × hit Cartesian product for common titles in dense areas.
  function neighborhood(ids,center,local){
    const towns=[{id:center.id,km:0,extra:0}]
    for(const p of local.places){
      if(p.id===center.id||Math.abs(p.lat-center.lat)>1)continue
      const km=distanceKm(center,p)
      if(km<=100)towns.push({id:p.id,km,extra:0})
    }
    towns.sort((a,b)=>a.km-b.km)
    const rank=new Uint32Array(places.length).fill(towns.length)
    towns.forEach((p,i)=>{rank[ordinal.get(p.id)]=i})
    const cards=[],bands=[]
    for(const id of ids){
      let closest=towns.length
      for(let j=start[id];j<start[id+1];j++)closest=Math.min(closest,rank[city[j]])
      if(closest===towns.length)continue
      const town=towns[closest]
      town.extra++
      cards.push(id)
      bands.push(!closest?0:town.km<=25?25:town.km<=50?50:100)
    }
    const totals={0:towns[0].extra}
    for(const km of [25,50,100])totals[km]=towns.reduce((n,p)=>p.km<=km?n+p.extra:n,0)
    return {towns,totals,cards:Uint32Array.from(cards),bands:Uint8Array.from(bands)}
  }
  return {facets,inCountry,marketIds,areaMask,inArea,cities,inCity,neighborhood,markets}
}
