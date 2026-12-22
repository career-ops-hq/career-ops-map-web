// A search is a set of unique card ids. Use that same set for global facets,
// map drill-down, counts and pagination. User text is only bound through
// filters.mjs. No per-request SQL contains user-provided identifiers.
import {matching} from './filters.mjs'
import {geography,subset} from './search-geography.mjs'
import {ranker,readIds} from './search-ranking.mjs'
import {summaries} from './search-summary.mjs'
import {lru} from './lru.mjs'

const MiB=1024*1024
// The catalog joins generated terms with AND. Keep quoted employer text
// intact, including doubled quotes, even if it spells the entire filter.
function withoutWeek(expr){
  return expr.replace(/"[^"]*"|^tags:week(?: AND |$)| AND tags:week(?= AND |$)/g,
    term=>term.startsWith('"')?term:'')
}

// The per-city counts are link counts. One opening can appear at multiple
// offices. Read the covering (city,card) index without a DISTINCT sort in
// SQLite, then sort the small typed array once and compact it in place.
// Never broaden a selection if the per-city sums disagree with the source.
export function nearbyCityIds(db,towns,links){
  const sql='select card from cities.links where city in (select value from json_each(?))'
  const raw=readIds(db,{sql,args:[JSON.stringify(towns.map(p=>p.id))]})
  if(raw.length!==links)return
  const sorted=new Uint32Array(raw).sort()
  let n=0
  for(let i=0;i<sorted.length;i++){
    if(!i||sorted[i]!==sorted[i-1])sorted[n++]=sorted[i]
  }
  // Temporary view used only to compute a neighborhood, never cached.
  return sorted.subarray(0,n)
}

export function resultsIndex(db,columns,cityDB,coords,meta){
  const {day,ages,seen,remote,start,calendar}=columns
  if(calendar)meta.recent=calendar.recent
  const geo=geography(columns,cityDB,coords)
  const summary=summaries(columns,geo.markets,meta.asOf??meta.built)
  const end=meta.asOf?summary.end:Infinity
  const page=ranker(db,columns)
  const selections=lru(96,24*MiB),regions=lru(24,16*MiB),radii=lru(16,6*MiB)
  let world
  function allIds(){
    if(!world){
      world=new Uint32Array(meta.total)
      for(let i=0;i<world.length;i++)world[i]=i+1
    }
    return world
  }
  // When the city itself is the only filter, use the existing (city, card)
  // covering index instead of scanning the whole world. DISTINCT is vital
  // when a single posting lists several of the requested cities.
  function cityIds(places){
    const sql=places.length===1?'select card from cities.links where city=? order by card':
      'select distinct card from cities.links where city in (select value from json_each(?)) order by card'
    return Uint32Array.from(readIds(db,{sql,args:[places.length===1?places[0]:JSON.stringify(places)]}))
  }
  function inCity(ids,place,other){
    return ids===world?cityIds(other?[place.id,other.id]:[place.id]):geo.inCity(ids,place,other)
  }
  function select(expr,since,extra){
    const key=JSON.stringify([expr,since,extra?.key])
    const hit=selections.get(key)
    if(hit)return hit
    // Both FTS indexes describe the original week. After a UTC rollover,
    // intersect the requested windows against actual publication days.
    const terms=calendar&&expr.includes('tags:week')?withoutWeek(expr):expr
    let age=terms===expr?extra?.age:Math.min(extra?.age||7,7)
    const set=matching(terms,extra,columns.spellings)
    const area=geo.areaMask(extra)
    // A prepared country count and most country pages can use a market
    // total and its postings directly. Defer the dense array of all ids
    // (four bytes per job) until a query actually needs the whole range.
    if(!set.sql&&!area&&!since&&!age&&!extra?.countries?.length){
      return selections.put(key,{key,worldwide:true,facets:columns.worldFacets,get ids(){return allIds()}},0)
    }
    let ids
    if(!set.sql&&area&&!extra.regions.length)ids=cityIds(extra.cities)
    else{
      if(set.sql)ids=Uint32Array.from(readIds(db,set))
      else if(meta.asOf&&(since||age)){
        // A covering range avoids visiting unrelated postings. Restore
        // rowid order in the typed array without a temporary SQLite sort.
        const first=-(calendar?.offset??0)
        const range=since?{sql:'select rowid from facts where seen>? and seen<=?',args:[since,end]}:
          {sql:'select rowid from facts where day>=? and day<?',args:[first,first+age]}
        ids=Uint32Array.from(readIds(db,range)).sort()
        if(since)since=0
        else age=0
      }else ids=allIds()
      if(area)ids=geo.inArea(ids,area)
    }
    if(since||age){
      ids=subset(ids,id=>(!since||seen[id]>since&&seen[id]<=end)&&(!age||(ages[day[id]]>=0&&ages[day[id]]<age)))
    }
    const selection={key,ids,area,countries:extra?.countries}
    return selections.put(key,selection,(ids===world?0:ids.byteLength)+(area?.byteLength||0))
  }
  function facets(selection){
    return selection.facets??=geo.facets(selection)
  }
  function marketSize(selection,cc){
    const data=facets(selection)
    return cc==='XX'?data.unplaced:data.countries.find(c=>c.code===cc)?.n||0
  }
  // A country count for the unfiltered catalog needs no posting list.
  // Keep the normal filtered path for scoped, multi-country city links.
  function count(selection,cc){
    if(selection.worldwide)return cc?marketSize(selection,cc):meta.total
    return region(selection,cc,false).ids.length
  }
  function region(selection,cc,withCities=true){
    if(!cc&&!withCities)return selection
    const key=cc+'|'+selection.key
    let result=regions.get(key)
    if(!result){
      let ids
      if(cc&&selection.worldwide){
        // Sparse markets are cheaper to read from the index. Above about
        // one posting in 128, the compact geography scan wins locally.
        // Neither path has to create a second array of every job id.
        const n=marketSize(selection,cc)
        if(n<meta.total/128){
          const tag=cc==='XX'?'unplaced':'c'+cc
          ids=Uint32Array.from(readIds(db,{sql:'select rowid from words where words match ? order by rowid',args:['tags:'+tag]}))
        }else ids=geo.marketIds(cc,n)
      }else ids=geo.inCountry(selection.ids,cc)
      result={key,ids,wholeMarket:!!cc&&!!selection.worldwide}
    }
    if(withCities&&!result.local)result.local=geo.cities(result.ids,cc,selection)
    // Count retained place records too. The worldwide result alone can
    // contain tens of thousands of display objects.
    const cost=(result.ids===world?0:result.ids.byteLength)+(result.local?.places.length||0)*200
    return regions.put(key,result,cost)
  }
  const townPreview=process.env.MAP_SITE_ORIGIN?!!(process.env.MAP_ATLAS_DIR&&process.env.MAP_ATLAS_ORIGIN):
    !!(process.env.MAP_CONTEXT_DIR||process.env.MAP_CITY_SAMPLES==='1')
  function nearby(region,place,km,times,minutes=0){
    // The local driving edition is fixed for the lifetime of a worker.
    const key=(times?'drive|':'')+place.id+'|'+region.key
    let area=radii.get(key)
    if(!area){
      // Only a whole, unfiltered market can be replaced by its city
      // index. Keep keyword, date, location and employer filters intact.
      const lookup=region.wholeMarket&&region.ids.length>=32768?
        (towns,links)=>nearbyCityIds(db,towns,links):null
      area=geo.neighborhood(region.ids,place,region.local,townPreview,times,lookup)
      radii.put(key,area,area.cards.byteLength+area.bands.byteLength+area.towns.length*64+
        (area.samples?.byteLength||0)+(area.sampleBands?.byteLength||0)+
        (area.drive?area.drive.length*64+area.journeys.byteLength+(area.sampleTimes?.byteLength||0)+512:0))
    }
    const ids=minutes?subset(area.cards,(_,i)=>area.journeys[i]<=minutes,area.driveTotals[minutes]):
      km===100?area.cards:subset(area.cards,(_,i)=>area.bands[i]<=km,area.totals[km])
    return {ids,towns:area.towns,totals:area.totals,samples:area.samples,sampleBands:area.sampleBands,
      drive:area.drive,driveTotals:area.driveTotals,driveOverlap:area.driveOverlap,sampleTimes:area.sampleTimes,
      // Only a replacement teaser needs this lookup, at most twice when
      // the area is first prepared. No second index of posting ids.
      sampleLimits(id){
        const i=area.cards.indexOf(id)
        if(i>=0)return [area.bands[i],area.journeys?.[i]]
      }}
  }
  function selectedCity(selection,place,other){
    return selection.worldwide?cityIds(other?[place.id,other.id]:[place.id]):inCity(selection.ids,place,other)
  }
  function compare(selection,place){
    const ids=selectedCity(selection,place)
    let n=0
    for(const id of ids)n+=remote[id]
    return {...place,n:ids.length,remote:n}
  }
  function discover(selection){
    return selection.discovery??={top:region(selection,'').local.places.slice(0,6),
      employers:summary.discovery(selection.ids),version:meta.version}
  }
  function insights(ids,selection){
    if(ids===(selection.worldwide?world:selection.ids))return selection.insights??=summary.insights(ids)
    return summary.insights(ids)
  }
  const featured=ids=>ids.find(id=>start[id+1]-start[id]>1)
  return {select,facets,count,region,nearby,compare,discover,featured,page,
    inCity,selectedCity,insights,employers:summary.employers}
}
