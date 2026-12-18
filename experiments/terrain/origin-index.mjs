// Build once per catalogue edition. Two-character buckets cover the start
// of every word, so a keystroke only inspects plausible matching centres.
const normalize=value=>value.normalize('NFD').replace(/\p{M}/gu,'')
  .toLowerCase().replace(/[^\p{L}\p{N}]+/gu,' ').trim()
const validName=value=>typeof value==='string'&&normalize(value).length>0

export function originIndex(rows,lookup){
  if(!Array.isArray(rows)||typeof lookup!=='function')throw Error('Invalid origin edition')
  const seen=new Set(),places=new Map(),buckets=new Map()
  for(const row of rows){
    const {id,country,name,region,lat,lon,aliases=[],population=0}=row??{}
    if(!Number.isSafeInteger(id)||id<=0||seen.has(id)||
        typeof country!=='string'||!/^[A-Z]{2}$/.test(country)||
        !validName(name)||typeof region!=='string'||
        !Number.isFinite(lat)||Math.abs(lat)>90||!Number.isFinite(lon)||Math.abs(lon)>180||
        !Array.isArray(aliases)||Array.from(aliases).some(alias=>!validName(alias))||
        !Number.isSafeInteger(population)||population<0)throw Error('Invalid origin row')
    seen.add(id)
    if(lookup(id)!==undefined)continue
    const place=Object.freeze({id,country,name,region,lat,lon,originOnly:true})
    places.set(id,place)
    const names=[...new Set([name,...aliases].map(normalize))]
    const words=new Set()
    for(const label of names){
      // Keep suffixes starting at word boundaries, including compound names.
      for(let i=label.indexOf(' ');i!==-1;i=label.indexOf(' ',i+1))words.add(label.slice(i+1))
    }
    const entry={place,population,names,words:[...words]}
    const keys=new Set([...names,...words].map(label=>label.slice(0,2)))
    for(const key of keys){
      if(!buckets.has(key))buckets.set(key,[])
      buckets.get(key).push(entry)
    }
  }
  function place(id){
    if(typeof id==='string'&&/^[1-9]\d*$/.test(id))id=Number(id)
    return places.get(id)
  }
  function find(q,country='',limit=5){
    if(typeof q!=='string'||typeof country!=='string'||!Number.isSafeInteger(limit)||limit<=0)return []
    const query=normalize(q)
    if([...query.replaceAll(' ','')].length<2)return []
    const market=country.toUpperCase(),hits=[]
    for(const entry of buckets.get(query.slice(0,2))??[]){
      if(market&&entry.place.country!==market)continue
      const {names,words}=entry
      const rank=names.includes(query)?0:names.some(label=>label.startsWith(query))?1:
        words.some(label=>label.startsWith(query))?2:3
      if(rank<3)hits.push({entry,rank})
    }
    hits.sort((a,b)=>a.rank-b.rank||b.entry.population-a.entry.population||a.entry.place.id-b.entry.place.id)
    return hits.slice(0,limit).map(hit=>hit.entry.place)
  }
  return {place,find,size:places.size}
}
