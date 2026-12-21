// Departure points are a separate search vocabulary. A place with no job
// links must never be counted, ranked or compared as an employer location.
import {originIndex} from './origin-index.mjs'

const timeBands=[30,45,60],distanceBands=[25,50,100]
const validId=id=>Number.isSafeInteger(id)&&id>0
const fields=p=>({id:p.id,country:p.country,name:p.name,region:p.region,lat:p.lat,lon:p.lon})

// Creating the permit list is an offline operation. The HTTP process can
// then leave unused routing regions in SQLite until the first relevant visit.
export function makeMenu({version,places,rows,drives,extra,distanceKm}){
  const catalog=new Map(places.map(p=>[p.id,p]))
  const lookup=id=>catalog.get(id)
  const byCountry=new Map(),commute=[]
  for(const p of places){
    if(!byCountry.has(p.country))byCountry.set(p.country,[])
    byCountry.get(p.country).push(p)
    if(drives.from(p,lookup)?.size)commute.push(p.id)
  }
  const starts=originIndex(rows,lookup)
  const origins=[]
  for(const row of rows){
    const p=starts.place(row.id)
    if(!p)continue
    const times=extra?.from(p,lookup)
    const drive=times?.size&&timeBands.find(band=>{
      for(const minute of times.values())if(minute>0&&minute<=band)return true
      return false
    })
    // Only fall back to straight-line distance when no verified time
    // exists. Never turn missing times into a pretend short drive.
    let radius
    if(!drive){
      let nearest=Infinity
      for(const dest of byCountry.get(p.country)||[]){
        if(Math.abs(dest.lat-p.lat)>1)continue
        nearest=Math.min(nearest,distanceKm(dest,p))
        if(nearest<=distanceBands[0])break
      }
      radius=distanceBands.find(limit=>nearest<=limit)
      if(!radius)continue
    }
    const aliases=row.aliases||[]
    origins.push({...fields(p),aliases,population:row.population||0,
      ...drive?{drive:String(drive)}:{radius:String(radius)}})
  }
  return {schema:1,version,asOf:drives.asOf,extraAsOf:extra?.asOf||'',
    commute:commute.sort((a,b)=>a-b),origins:origins.sort((a,b)=>a.id-b.id)}
}

export function departureIndex(menu,{version,primaryVersion,cities,drives,extra}){
  // Only the caller can certify an additions-only catalog. Keep the menu's
  // original identity and use the live cities for promotions and old links.
  const inherited=typeof primaryVersion==='string'&&primaryVersion.trim()!==''&&menu?.version===primaryVersion
  if(menu?.schema!==1||typeof version!=='string'||!version.trim()||
     (menu.version!==version&&!inherited)||!drives||menu.asOf!==drives.asOf||
     menu.extraAsOf!==(extra?.asOf||'')||!Array.isArray(menu.commute)||!menu.commute.every(validId))
    throw Error('Wrong commute menu edition')
  const commute=new Set(menu.commute)
  const starts=originIndex(menu.origins,cities.place)
  const byId=new Map(),entries=[]
  for(const row of menu.origins){
    const p=starts.place(row.id)
    if(!p)continue // A regular city always wins on promotion.
    const {id,country,name,region}=p
    const timed=timeBands.includes(+row.drive)&&String(+row.drive)===row.drive
    const distance=distanceBands.includes(+row.radius)&&String(+row.radius)===row.radius
    if(timed===distance||timed&&!extra||timed&&row.radius!=null||distance&&row.drive!=null)
      throw Error('Invalid departure budget')
    const slug='from-'+id
    if(cities.slug(slug))throw Error('Departure slug is reserved by the catalog')
    byId.set(id,Object.freeze({...p,slug}))
    entries.push({type:'city',value:String(id),cc:country,name,region,aliases:row.aliases||[],
      originOnly:true,...timed?{commute:true,drive:row.drive}:{radius:row.radius}})
  }
  // Old shared URLs keep working when a place gains jobs and a regular
  // slug. The catalog wins; a guessed id cannot name an arbitrary point.
  const slug=key=>{
    const regular=cities.slug(key)
    if(regular)return regular
    const match=/^from-([1-9]\d{0,14})$/.exec(key)
    if(match)return byId.get(+match[1])||cities.place(+match[1])
  }
  return {entries,commute,slug,place:id=>byId.get(Number(id))}
}
