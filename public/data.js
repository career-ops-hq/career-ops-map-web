// Contains only published examples, asset paths and the public search origin.
// Results stay in this tab. The saved filters on this device are not CDN objects.
const mapConfig=JSON.parse(document.getElementById('map-data')?.textContent||'{}')
// A direct container URL needs its own API to test an unpublished release.
// Canonical and shared links stay on the website. The server independently
// checks both the exact deployment host and the browser's POST origin.
if(mapConfig.terrain?.atlas&&typeof location!=='undefined'&&location.hostname?.endsWith('.vercel.app'))
  mapConfig.api=''
// Expand the landing's shared, read-only lists once. The empty key is
// the worldwide page and is also a valid owner. No extra fetch or copy.
for(const page of Object.values(mapConfig.initial||{})){
  for(const field of ['countries','local']){
    const key=page[field]?.sameAs
    if(typeof key==='string')page[field]=mapConfig.initial[key][field]
  }
}
const mapRequests=new Map(), tabResults=new Map(), placeIndexes=new Map()
// A worldwide response can contain tens of thousands of places. Limit both
// the number of searches and the total retained rows on the user's device.
const placeBudget=40000
// Geographic lists shared by several limits count once towards the budget.
// Identity is enough here because retained pages only share immutable lists.
function retainedPlaces(){
  const seen=new Set()
  let count=0
  for(const entry of tabResults.values()){
    const places=(entry.local||entry).places
    if(places&&!seen.has(places)){
      seen.add(places)
      count+=places.length
    }
  }
  return count
}
function recentResult(key){
  const result=tabResults.get(key)
  if(result){
    tabResults.delete(key)
    tabResults.set(key,result)
  }
  return result
}
function rememberResult(key,result){
  if((result.local||result).places?.length>placeBudget)return
  tabResults.set(key,result)
  while(tabResults.size>12||retainedPlaces()>placeBudget)tabResults.delete(tabResults.keys().next().value)
}

// Changing the budget or page keeps the same ordered set of nearby towns
// and country counts. Only reuse them inside this tab for the exact query,
// city and catalogue edition. Every other parameter stays in the key.
function areaKey(key){
  const area=new URLSearchParams(key)
  if(!area.get('city')||area.has('compare')||!area.has('drive')&&!area.has('radius'))return
  for(const field of ['drive','radius','offset'])area.delete(field)
  return area.toString()
}
function knownArea(key,args){
  if(!mapConfig.terrain?.driving||!mapConfig.version)return
  const area=areaKey(key)
  if(!area)return
  let base
  for(const [prior,data] of tabResults){
    if(data.meta?.version!==mapConfig.version||!data.city||!data.vicinity?.towns||
       !data.local?.places||!data.countries||areaKey(prior)!==area)continue
    base??=data
    // Reuse cards only when the optional commute layer can establish
    // exactly the same membership on the same page. Otherwise reuse maps.
    if(typeof equivalentCommute==='function'){
      const hit=equivalentCommute(data,args)
      if(hit)return {base,hit}
    }
  }
  return {base}
}
function restoreArea(data,base){
  if(!data.sameArea)return data
  const {sameArea,...rest}=data
  // A stale dictionary, partial response or inconsistent release should
  // never place one search's numbers on another search's cities.
  if(!base||data.meta?.version!==base.meta.version||data.city?.id!==base.city.id||
     data.city.country!==base.city.country||data.countryCount!==base.countryCount||
     data.total!==base.total||sameArea.mapped!==base.local.mapped||
     sameArea.places!==base.local.places.length||sameArea.towns!==base.vicinity.towns.length||
     !data.vicinity)throw Error('catalog-changed')
  const vicinity={...data.vicinity,towns:base.vicinity.towns}
  if('included' in sameArea){
    const {included}=sameArea
    const {journeyKey,drive,driveTotals,driveOverlap,examples}=base.vicinity
    if(!journeyKey||journeyKey!==vicinity.journeyKey||!drive||!driveTotals||!driveOverlap||
       !Array.isArray(examples)||!Array.isArray(included)||included.length!==examples.length||
       included.some(n=>n!==0&&n!==1))throw Error('catalog-changed')
    // Keep membership specific to this page. The previous budget may
    // still be in the history and its samples must remain unchanged.
    Object.assign(vicinity,{drive,driveTotals,driveOverlap,
      examples:examples.map((item,i)=>({...item,inResults:!!included[i]}))})
  }
  return {...rest,local:base.local,countries:base.countries,vicinity}
}
// The story's fixed example uses the same country page as Explore.
// The network hint and the tab can straddle releases. Only combine
// matching editions, counts and filters. An older or partial payload
// simply leaves mapData to fetch the page the usual way.
function rememberMarket(market,filters,data){
  const sample=market?.sample
  if(!sample||!mapConfig.version||sample.version!==mapConfig.version||
    filters.country!==market.country||sample.matches!==data.matches||
    !Array.isArray(sample.cards)||sample.cards.length!==Math.min(data.matches,10)||
    !Number.isInteger(sample.mapped)||!Array.isArray(market.places))return
  const key=mapKey(filters)
  if(sample.key!==key||mapConfig.initial?.[key]||tabResults.has(key)||mapRequests.has(key))return
  rememberResult(key,{...data,cards:sample.cards,local:{mapped:sample.mapped,places:market.places}})
}
// A busy origin can be shared by typing previews, counts and submitted
// searches. Honor its pause once per tab. Static dictionaries, embedded
// examples and cached results remain usable during that interval.
let searchReadyAt=0
// The explorer installs a status display. Headless searches need no DOM.
let mapHealth=()=>{}
function busySearch(){
  const seconds=Math.max(1,Math.ceil((searchReadyAt-Date.now())/1000))
  return Object.assign(Error('Try again in '+seconds+'s.'),{retryAt:searchReadyAt})
}
async function readJSON(path,signal,confirmed=false){
  if(signal?.aborted)throw signal.reason
  const dynamic=path.startsWith((mapConfig.api||'')+'/api/')
  if(dynamic&&Date.now()<searchReadyAt)throw busySearch()
  const options={signal,credentials:'omit',referrerPolicy:'no-referrer'}
  const api=mapConfig.api||''
  // Only transient searches and place completions use a form body. Public
  // bundles, versioned dictionaries and examples retain their GET caching.
  // Sending just the origin lets the server check the caller without the
  // current page's address or fragment entering an access log.
  const results=path.startsWith(api+'/api/map?')
  if(results||path.startsWith(api+'/api/places?')){
    const split=path.indexOf('?')
    options.method='POST'
    options.referrerPolicy='origin'
    options.cache='no-store'
    options.headers={'Content-Type':'application/x-www-form-urlencoded;charset=UTF-8'}
    options.body=path.slice(split+1)
    if(results&&confirmed&&searchCounts.allowed())options.body+='&action=results'
    path=path.slice(0,split)
  }
  let res
  try{
    const request=fetch(path,options)
    if(path==='/map-country.json')searchCounts.observeHint(request)
    res=await request
  }
  catch(error){
    if(dynamic&&!signal?.aborted&&error.name!=='AbortError')mapHealth('busy')
    throw error
  }
  // A transport may finish after the final reader left. Its response must
  // not set a cooldown or a health indicator for the next search.
  if(signal?.aborted)throw signal.reason
  if(path==='/map-country.json'&&res.ok){
    const value=res.headers?.get?.('X-Map-Stars')
    if(value&&/^\d{2,6}(?:\.\d)?K$/.test(value)){
      mapConfig.starLabel=value
      mapConfig.updateStars?.(value)
    }
  }
  if(res.status===410)throw Error('catalog-changed')
  if(results&&res.status===422)throw Error('drive-unavailable')
  if(dynamic&&(res.status===429||res.status===503)){
    const raw=res.headers.get('Retry-After')||''
    const now=Date.now()
    const until=/^\d+$/.test(raw)?now+Number(raw)*1000:Date.parse(raw)
    searchReadyAt=Math.max(searchReadyAt,Number.isFinite(until)?until:now+10000)
    mapHealth('busy')
    throw busySearch()
  }
  if(dynamic&&res.status>=500)mapHealth('busy')
  if(!res.ok)throw Error('Map unavailable')
  const data=await res.json()
  if(signal?.aborted)throw signal.reason
  if(dynamic)mapHealth('ready')
  return data
}

// A caller may cancel without cancelling a second consumer of the same request.
function sharedRead(key,signal,load){
  if(signal?.aborted)return Promise.reject(signal.reason)
  let task=mapRequests.get(key)
  if(!task){
    const controller=new AbortController()
    task={controller,users:0}
    mapRequests.set(key,task)
    // Install the task before invoking the loader. Even a synchronous
    // exception follows the same cleanup path as a rejected fetch.
    task.result=Promise.resolve().then(()=>load(controller.signal)).finally(()=>{
      if(mapRequests.get(key)===task)mapRequests.delete(key)
    })
  }
  task.users++
  return new Promise((resolve,reject)=>{
    const cancel=()=>reject(signal.reason)
    signal?.addEventListener('abort',cancel,{once:true})
    task.result.then(resolve,reject).finally(()=>signal?.removeEventListener('abort',cancel))
  }).finally(()=>{
    if(!--task.users&&mapRequests.get(key)===task){
      mapRequests.delete(key)
      task.controller.abort()
    }
  })
}
// Decode the compact wire format from snapshot.mjs. A missing id indicates that two
// editions were mixed. Never draw a count on the wrong city.
async function expandCounts(data,signal){
  if(signal?.aborted)throw signal.reason
  const local=data.local||data
  if(!local.counts)return data
  const area=placeIndexes.has('world')?'world':local.dictionary
  if(!placeIndexes.has(area)){
    const index=readJSON(mapConfig.dictionaries[area]).then(rows=>new Map(rows.map(
      ([id,country,name,region,lat,lon,slug=placeSlug(name)])=>[id,{id,country,name,region,lat,lon,slug}])))
      .catch(error=>{placeIndexes.delete(area);throw error})
    placeIndexes.set(area,index)
  }
  const index=await placeIndexes.get(area)
  // The world dictionary supersedes country-specific copies. In-flight
  // consumers already hold their own promises and are safe to finish.
  if(area==='world')for(const key of placeIndexes.keys())if(key!==area)placeIndexes.delete(key)
  if(signal?.aborted)throw signal.reason
  const places=local.counts.map(([id,n])=>{
    if(!index.has(id))throw Error('catalog-changed')
    return {...index.get(id),n}
  })
  const expanded={mapped:local.mapped,places}
  return data.local?{...data,local:expanded}:expanded
}

// Resolve employer seeds, embedded examples and tab hits before using the network.
// The canonical key also identifies a static example or a pending read.
async function mapData(filters,signal,confirmed=false,story=false){
  if(signal?.aborted)throw signal.reason
  // Even an embedded or cached result cannot rebind a numeric posting ID.
  if(filters.job&&mapConfig.version&&filters.v!==mapConfig.version)throw Error('catalog-changed')
  // A stale saved query or an autofill event can bypass the search UI.
  // Never send a web address to the keyword endpoint or its cache.
  if(filters.q&&mapConfig.companyLinks?.inspect(filters.q))throw Error('Use a company link')
  // A newer dictionary can preview a result before its full map opens.
  // The hero closes the dialog before asking for the story. Keep its world,
  // places and pulse requests off the previous edition's compact indexes.
  if(mapConfig.checkingIndex){
    await mapConfig.checkingIndex
    if(signal?.aborted)throw signal.reason
  }
  if(mapConfig.newIndex&&!filters.job&&(story||String(filters.count)==='1'||document.querySelector('.entityDialog[open]'))){
    const args=new URLSearchParams(mapKey(filters))
    args.set('snapshot',mapConfig.newIndex.version)
    return readJSON((mapConfig.api||'')+'/api/map?'+args,signal,confirmed)
  }
  if(filters.org&&orgHome(filters)&&orgCache.has(filters.org))return orgCache.get(filters.org).data
  const key=mapKey(filters)
  const cached=mapConfig.initial?.[key]||recentResult(key)
  if(cached)return cached
  // A full list from Explore can supply the animation, never vice versa.
  if(filters.cities==='world'&&String(filters.pulses)==='1'){
    const complete=recentResult(mapKey({...filters,pulses:''}))
    if(complete?.places)return {places:complete.places.slice(0,40)}
  }
  // An exact hit has the same entity, area, radius and eligibility constraints.
  // Reuse it for a count without opening the drawer or fetching cards again.
  // Comparison alerts count a union of two cities and cannot use this shortcut.
  if(String(filters.count)==='1'&&!filters.compare&&!filters.insights&&!filters.discover&&!filters.cities){
    const fullKey=mapKey({...filters,count:''})
    const full=mapConfig.initial?.[fullKey]||recentResult(fullKey)
    if(full?.matches!=null)return {matches:full.matches}
  }
  return sharedRead(key,signal,async abort=>{
    const args=new URLSearchParams(key)
    const {base,hit}=knownArea(key,args)||{}
    if(hit){rememberResult(key,hit);return hit}
    if(mapConfig.version){
      args.set('snapshot',mapConfig.version)
      const area=filters.cities==='world'?'world':filters.country
      const reuse=base?.vicinity.journeyKey?'commute':'area'
      args.set('compact',base?reuse:placeIndexes.has('world')||placeIndexes.has(area)?'known':'1')
    }
    const path=mapConfig.popular?.[key]||((mapConfig.api||'')+'/api/map?'+args)
    // A hit in this tab (including a finished preview) never fires another
    // request just to count it. The report measures origin searches only.
    const page=await readJSON(path,abort,confirmed)
    const result=await expandCounts(restoreArea(page,base),abort)
    if(!abort.aborted)rememberResult(key,result)
    return result
  })
}
