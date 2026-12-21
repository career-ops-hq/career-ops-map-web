import {mapEdition,edition,shareAncestors} from './map-edition.mjs'
// Runs only at publication time and on the search origin. Never bundled in the website.
import {relatedJobs} from './recommendations.mjs'
import {compileEntities} from './entity-filters.mjs'
import {companyKey,keywordQuery} from './filters.mjs'
import {openParts,partsOf,byCard,supplemental} from './search-parts.mjs'
import {localColumns,supplementColumns} from './search-columns.mjs'
import {resultsIndex} from './search-results.mjs'
import {exampleTowns} from './search-geography.mjs'
import {isMainThread} from 'node:worker_threads'
import {createHash} from 'node:crypto'
import {regionsOf} from './data/places.mjs'
import {DatabaseSync} from 'node:sqlite'
import {existsSync,readFileSync as read} from 'node:fs'
import {cityIndex} from './locations.mjs'
import {fileURLToPath} from 'node:url'
if(isMainThread)process.chdir(fileURLToPath(new URL('.',import.meta.url)))
// The file is pinned once per process. Worker threads inherit the working directory
// and open independent read-only SQLite connections.
const db=new DatabaseSync(mapEdition().catalog,{readOnly:true})
const meta=openParts(db,mapEdition())
delete meta.seal
meta.version=Date.parse(meta.built).toString(36)+'-'+mapEdition().version
// Saved searches can postdate the full build. Pin the same whole-second
// cutoff as the first-seen summaries while keeping links tied to built.
const baselineLimit=Math.floor(Date.parse(meta.asOf??meta.built)/1000)
// Warnings attach only to a URL rechecked for this exact edition. Never remove source records.
const reviewFile='data/prepared/rechecks.json'
const warnings=new Map()
if(existsSync(reviewFile))for(const r of JSON.parse(read(reviewFile))){
  if(r.snapshot!==meta.built||r.signal!==r.secondSignal||!['high','medium'].includes(r.confidence))continue
  if(!['missing','closure-text'].includes(r.signal)||!(Date.parse(r.confirmedAt)-Date.parse(r.checked)>=600000))continue
  warnings.set(r.url,{signal:r.signal,date:r.confirmedAt.slice(0,10)})
}
function warnIfNeeded(card){
  const warning=warnings.get(card.url)
  if(warning)card.availability=warning
  return card
}
const cityDB=cityIndex(db,meta)
// The optional identity bridge maps edition-local posting numbers to stable company
// ids. A mismatched bridge could put a different logo on every card.
const identities=new Map()
// A compacted board remains searchable by its shared org id. It has not
// passed the editorial identity checks and must stay out of that registry.
const communityCompanies=new Map()
const brandFile=mapEdition().brands
if(existsSync(brandFile)){
  db.prepare('attach ? as brands').run('file:'+brandFile+'?mode=ro')
  if(mapEdition().manifest&&db.prepare('select id from brands.edition').get()?.id!==(mapEdition().primary??mapEdition()).id)
    throw Error('Company edition mismatch')
  if(db.prepare("select 1 from brands.sqlite_master where name='companies'").get()){
    for(const {record} of db.prepare('select record from brands.companies').all()){
      const c=JSON.parse(record)
      identities.set(c.id,c)
    }
  }
  const compacted=(mapEdition().primary??mapEdition()).manifest?.community
  const present=db.prepare("select 1 from brands.sqlite_master where type='table' and name='community'").get()
  if(!!compacted!==!!present)throw Error('Community index does not match the edition')
  if(present){
    const rows=db.prepare("select id,json_extract(record,'$.name') name from brands.community")
    for(const {id,name} of rows.iterate()){
      if(!/^[a-f0-9]{20}$/.test(id)||!name||identities.has(id)||communityCompanies.has(id))
        throw Error('Conflicting compacted company')
      communityCompanies.set(id,{id,name})
    }
    if(compacted.schema!==1||compacted.companies!==communityCompanies.size)
      throw Error('Incomplete community index')
  }
}
// Keep search access separate from editorial approval. Only reviewed
// identities above are used for static profiles, SEO and landing examples.
const localBoards=supplemental(db)?.companies
const searchable=localBoards||communityCompanies.size?new Map([...identities,...communityCompanies]):identities
// Shared searches must resolve the same employer as an interactive query,
// even before a new community profile is eligible for the public sitemap.
export const searchCompany=id=>searchable.get(id)
for(const [id,entry] of localBoards||[]){
  if(searchable.has(id))throw Error('Employer identity collision')
  searchable.set(id,entry)
}
const coords={AX:[60.17,19.92],BL:[17.90,-62.83],MF:[18.08,-63.06],SS:[7,30],BQ:[12.18,-68.3],CW:[12.17,-68.99],SX:[18.03,-63.05]}
for(const line of read('data/countries.csv','utf8').trim().split('\n').slice(1)){
  const [code,y,x]=line.split(',')
  if(y&&x)coords[code]=[+y,+x]
}
// National reference points can lie offshore, especially between islands.
// Use interior points from the same Natural Earth rings as the regional map.
Object.assign(coords,{
  MH:[7.1001,171.3743],KI:[1.3381,173.0114],KM:[-11.7022,43.2551],WS:[-13.8333,-171.7667],
  AS:[-14.3171,-170.684],BH:[25.9533,50.5483],CV:[15.0709,-23.6571],
  GD:[12.1416,-61.6362],GP:[16.303,-61.2647],IO:[-7.3006,72.3872],
  KY:[19.352,-81.198],MV:[3.2595,73.41],NC:[-21.259,165.2733],
  NZ:[-41.0125,175.3781],PH:[14.079,121.2223],SE:[59.9097,18.193],
  SH:[-15.955,-5.7215],VC:[13.2595,-61.1941]
})
const iso=Object.keys(coords)
// A prepared server supplies the exact projection for this edition. The
// standalone tools can create it offline beside their other derived data.
let columns,index
export function installColumns(value){
  if(value.version!==meta.version)throw Error('Search edition mismatch')
  columns=value
  index=undefined
}
export function installSupplementColumns(bytes){
  installColumns(supplementColumns(db,meta,bytes))
}
export function searchColumns(){
  return columns??=localColumns(db,meta)
}
// Add display facts only to cards about to leave a worker or enter a
// prepared page. The edition already has both columns. This avoids a SQL
// read per row and keeps search, counts and ordering independent of the UI.
// The employer's posting date is a separate field and can be missing.
export function withPostingFacts(data){
  if(!data.cards?.length&&!data.job&&!data.featured)return data
  const {seen,remote}=searchColumns()
  function stamp(card){
    if(!card)return
    const time=seen[card.id]
    if(time)card.firstSeen=new Date(time*1000).toISOString().slice(0,10)
    if(remote[card.id])card.remote=true
  }
  data.cards?.forEach(stamp)
  stamp(data.job)
  stamp(data.featured)
  return data
}
export function searchIndex(){
  return index??=resultsIndex(db,searchColumns(),cityDB,coords,meta)
}
const wordTests=partsOf(db).map(part=>part.prepare('select 1 from words where words match ? limit 1'))
// Keep symbols that the full-text tokenizer drops. The literal check must be part of
// the selection key because C, C++ and C# share a token.
function withLiterals(q,titleOnly,extra){
  const literals=q.toLowerCase().match(/\b(?:c\+\+|c#|f#)|\.net\b/g)
  if(literals){
    extra??={cities:[],regions:[],countries:[],roles:[],labels:[]}
    extra.literals=[...new Set(literals)]
    extra.titleOnly=titleOnly
    extra.key=JSON.stringify([extra.key,extra.literals,titleOnly])
  }
  return extra
}

// Count title searches once when publishing. Candidates come from actual
// titles, so there is no need to expand unmatched fragments or rank job lists.
export function titleReach(title){
  const {expr}=keywordQuery(title,true)
  const index=searchIndex()
  const {total,countries}=index.facets(index.select(expr,0,withLiterals(title,true,null)))
  return {total,markets:countries.length}
}
// Build the common candidate set first. Geographic drill-down narrows the visible
// list later so the world totals survive a change of city.
function search(params,times,departure){
  const q=(params.get('q')||'').trim().slice(0,160)
  const titleOnly=params.get('scope')==='title'
  let keywords=q?keywordQuery(q,titleOnly):null
  // Resolve a fragment once against the catalog, before any city or company
  // restriction. The map, result count and saved alerts must agree.
  const completed=keywords?.canComplete&&!wordTests.some(stmt=>stmt.get(keywords.expr))
  if(completed)keywords=keywordQuery(q,titleOnly,true)
  const terms=keywords?[keywords.expr]:[]
  const since=Number(params.get('since')||0)
  if(!Number.isSafeInteger(since)||since<0||since>baselineLimit)throw Error('Invalid catalog baseline')
  // Remote eligibility can be expressed as a country or a containing region. These
  // are explicit catalog tags, independent of the viewer’s IP.
  const from=params.get('from')
  if(from){
    if(!iso.includes(from))throw Error('Invalid remote country')
    terms.push('('+[from,...regionsOf(from)].map(x=>'tags:remote'+x.toLowerCase().replaceAll('-','')).join(' OR ')+')')
  }
  const employer=(params.get('employer')||'').trim().slice(0,150)
  const org=params.get('org')
  if(org){
    if(!searchable.has(org))throw Error('Unknown company')
    terms.unshift('@'+org)
  }
  else if(employer&&params.get('exact')==='1')terms.push('tags:'+companyKey(employer))
  else if(employer)terms.push('company:"'+employer.replaceAll('"','""')+'"')
  if(params.get('remote')==='1')terms.push('tags:remote')
  if(params.get('week')==='1')terms.push('tags:week')
  let extra=compileEntities(params.get('entities'),cityDB,iso,searchable)
  if(extra)terms.push(...extra.terms)
  extra=withLiterals(q,titleOnly,extra)
  const expr=terms.join(' AND ')
  const index=searchIndex()
  const selection=index.select(expr,since,extra)
  if(params.get('cities')==='world'){
    const local=index.region(selection,'').local
    // The globe consumes the same ordering as the Cities tab, including
    // its id tie-break. Avoid transferring every city and the dictionary
    // to light just the first 40. Never truncate the cached full result.
    if(params.get('pulses')==='1')return {places:local.places.slice(0,40).map(({id,lat,lon,n})=>({id,lat,lon,n}))}
    return local
  }
  if(params.get('discover')==='1')return index.discover(selection)
  const code=params.get('country')||''
  const offset=Math.min(meta.total,Math.max(0,parseInt(params.get('offset'))||0))
  if(code&&code!=='XX'&&!iso.includes(code))throw Error('Unknown country')
  // Only the server can supply a centre absent from the job dictionary.
  // Never substitute it for a live market or for either side of Compare.
  if(departure&&(!departure.originOnly||String(departure.id)!==params.get('city')||
     departure.country!==code||cityDB.place(departure.id)||params.get('compare')))
    throw Error('Invalid departure')
  const city=departure||cityDB.get(params.get('city'),code)
  const drive=params.get('drive')
  const radius=params.get('radius')||(drive?'0':'')
  if(drive&&(!times||!['30','45','60'].includes(drive)||radius!=='0'))throw Error('Invalid driving time')
  if(radius&&(!city||params.get('compare')||!['0','25','50','100'].includes(radius)))throw Error('Invalid city radius')
  const countOnly=params.get('count')==='1',insights=params.get('insights')==='1'
  const compare=params.get('compare')
  const other=compare&&cityDB.place(compare)
  if(compare&&city&&(!other||city.id===other.id))throw Error('Choose two different cities')
  if(countOnly&&!city)return {matches:index.count(selection,code)}
  // A city link already names its country. A saved alert or insight needs
  // neither a fresh country scan nor a full set of map markers.
  if(city&&!radius&&(countOnly||insights)){
    const ids=index.selectedCity(selection,city,countOnly&&other)
    return countOnly?{matches:ids.length}:index.insights(ids,selection)
  }
  const showPlaces=iso.includes(code)&&(!countOnly&&!insights||!!radius)
  const region=index.region(selection,code,showPlaces)
  const nearby=radius?index.nearby(region,city,+radius,times,+drive):null
  // Comparison alerts count either city once, even across country borders.
  const ids=nearby?nearby.ids:city?index.inCity(region.ids,city):region.ids
  if(countOnly)return {matches:ids.length}
  if(insights)return index.insights(ids,selection)
  // The response carries three scales. Facets describe the full search, countryCount
  // the selected market, and matches the current list or radius.
  const facets=index.facets(selection)
  const country=facets.countries.find(x=>x.code===code)
  const countryCount=code==='XX'?facets.unplaced:code?country?.n||0:facets.total
  const local=showPlaces?region.local:{mapped:0,places:[]}
  const matches=nearby?ids.length:city?local.places.find(p=>p.id===city.id)?.n||0:countryCount
  const cards=matches?index.page(ids,keywords?[keywords]:extra?.roles||[],offset):[]
  cards.forEach(enrich)
  let comparison=null
  if(compare){
    if(!city)throw Error('Choose two different cities')
    comparison=[city,other].map(place=>index.compare(selection,place))
  }
  // A selected job can be outside the current page. Resolve it separately after
  // checking the version and any pinned employer.
  let job=null
  if(params.get('job')){
    if(params.get('v')!==meta.version)throw Error('Invalid job version')
    job=readJob(Number(params.get('job')))
    if(org){
      const owner=localBoards?.has(org)?supplemental(db).db:db
      if(!owner.prepare('select 1 from brands.logos where card=? and identity=?').get(job.id,org))
        throw Error('Company mismatch')
    }
  }
  let featured=null
  if(params.get('story')==='1'&&matches){
    const id=index.featured(ids)
    if(id)featured=readJob(id)
  }
  const result={meta,...facets,matches,cards,offset,city,countryCount,local,comparison,job,featured}
  if(completed&&matches)result.completion=keywords.words.at(-1)
  if(extra){
    result.entityLabels=extra.labels
    if(extra.cities.length||extra.regions.length)result.entityArea=true
  }
  if(nearby){
    const employers=index.employers(ids,4,true)
    result.vicinity={towns:nearby.towns,totals:nearby.totals,radius:+radius,employers}
    if(nearby.drive){
      result.vicinity.drive=nearby.drive
      result.vicinity.driveTotals=nearby.driveTotals
      result.vicinity.driveOverlap=nearby.driveOverlap
      result.vicinity.minutes=+drive
    }
    if(nearby.samples)addTownExamples(result,nearby,region,index)
  }
  return result
  function enrich(card){
    card.locations=cityDB.locations(card.id)
    card.cities=card.locations.filter(p=>!code||p.country===code).map(p=>p.id)
    return warnIfNeeded(card)
  }
}
export const suggestions=id=>relatedJobs(db,readJob,id)

// Keep the full list and all counts intact. Avoid inviting someone to
// open an evident test entry or a posting with an availability warning.
// Match the entire title so that "Test Engineer" remains eligible.
function suitableExample(card){
  return card?.title&&card.company&&!warnings.has(card.url)&&
    !/^(?:test(?: job| posting)?|prueba|oferta de prueba|do not apply)[.!]?$/i.test(card.title.trim())
}
let previewStatement
// A cached list of towns belongs to one exact query and city. Keep at
// most 56 public samples alongside that entry. A WeakMap lets eviction
// from the 16-area search cache release these samples too. No URL or
// private fields are retained here. The selected limit is applied below.
const townGuides=new WeakMap()
function buildTownGuide(nearby,region,index){
  previewStatement??=byCard(db,'select rowid id,title,company,url from card where rowid=?')
  const show=exampleTowns(nearby)
  const examples=[]
  let retries=2
  for(const {id:city,i} of show){
    let card=previewStatement.get(nearby.samples[i])
    let band=nearby.sampleBands[i],duration=nearby.sampleTimes?.[i]
    if(!suitableExample(card)){
      if(!retries)continue
      retries--
      const local=index.inCity(region.ids,cityDB.place(city))
      card=index.page(local,[],0).find(suitableExample)
      if(!card)continue
      // An alternative posting can have more locations. Its first
      // qualifying distance and time need not match the main example.
      const limits=nearby.sampleLimits(card.id)
      if(!limits)continue
      band=limits[0]
      duration=limits[1]
    }
    examples.push({city,band,duration,id:card.id,title:card.title,company:card.company})
  }
  // An opaque checksum of public response fields guards the optional
  // abbreviated reply if separate workers serve different road editions.
  // Never send the key in a URL or use it to identify a visitor.
  const journeyKey=nearby.drive?createHash('sha256').update(JSON.stringify([
    nearby.towns,nearby.drive,nearby.driveTotals,nearby.driveOverlap,examples
  ])).digest('hex').slice(0,24):null
  return {examples,journeyKey}
}
function addTownExamples({cards,vicinity},nearby,region,index){
  const omit=cards.filter(c=>!suitableExample(c)).map(c=>c.id)
  if(omit.length)vicinity.skipPreviews=omit
  let guide=townGuides.get(nearby.towns)
  if(!guide){
    guide=buildTownGuide(nearby,region,index)
    townGuides.set(nearby.towns,guide)
  }
  if(guide.journeyKey)vicinity.journeyKey=guide.journeyKey
  // Result cards can be decorated with a logo after leaving this worker.
  // Return fresh objects so that cannot mutate the cached samples.
  vicinity.examples=guide.examples.map(({city,band,duration,id,title,company})=>({
    city,inResults:vicinity.minutes?duration<=vicinity.minutes:band<=vicinity.radius,id,title,company
  }))
}

// Only public share links can migrate. Old API clients must reload the full
// snapshot, including its city dictionary, instead of mixing row numbers.
let ancestors
export function migrateShare(url){
  const params=url.searchParams
  const v=params.get('v')
  if(!v||v===meta.version)return
  if(!ancestors){
    // A one-edition deployment intentionally omits its parent. Stop at
    // that boundary and expire older links consistently, even on the first
    // request. Never publish a half-built chain if validation fails.
    const available=new Map()
    const selected=mapEdition()
    for(const old of shareAncestors(selected,selected.release?.root??process.env.MAP_PRIVATE_EDITION_ROOT)){
      available.set(Date.parse(old.built).toString(36)+'-'+old.version,old)
    }
    let parent=(selected.primary??selected).manifest?.parent
    while(parent){
      if(parent==='base'?!existsSync('data/catalog.sqlite'):
        /^[a-f0-9]{24}$/.test(parent)&&!existsSync('data/editions/'+parent))break
      const old=edition(parent)
      const version=Date.parse(old.built).toString(36)+'-'+old.version
      if(available.has(version))throw Error('Circular catalog history')
      available.set(version,old)
      parent=old.manifest?.parent
    }
    ancestors=available
  }
  const old=ancestors.get(v)
  if(!old)throw Error('Expired snapshot')
  if(params.has('job')){
    const id=Number(params.get('job'))
    if(!Number.isSafeInteger(id)||id<1)throw Error('Expired snapshot')
    // A row id is valid only in the edition that issued it. A later
    // supplement may have assigned this same number to an unrelated job.
    if(old.manifest&&id>old.manifest.listed)throw Error('Expired snapshot')
    // Older versions in a compacted release refer to the current
    // supplement on disk. Translate *before* opening that file: a row
    // number can have a completely different owner after a closure.
    if(old.targets&&id>old.primary.manifest.listed){
      const target=old.targets[id-old.primary.manifest.listed-1]
      if(!target)throw Error('Expired snapshot')
      params.set('job',target)
      params.set('v',meta.version)
      return
    }
    const owner=old.supplement&&id>old.primary.manifest.listed?old.supplement:old
    const prior=new DatabaseSync(owner.catalog,{readOnly:true})
    try{
      // The original preview predates MCP card IDs. Accept only one exact match.
      const card=prior.prepare('select url,company,title from card where rowid=?').get(id)
      if(!card)throw Error('Expired snapshot')
      let next
      if(old.manifest){
        const {ref}=prior.prepare('select ref from posting where rowid=?').get(id)
        for(const part of partsOf(db)){
          const match=part.prepare('select rowid id from posting where ref=?').get(ref)
          if(match&&next)throw Error('Ambiguous posting')
          if(match)next=match
        }
      }else{
        const matches=db.prepare('select rowid id from card where url=? and company=? and title=? limit 2').all(card.url,card.company,card.title)
        if(matches.length===1)next=matches[0]
      }
      if(!next)throw Error('Expired snapshot')
      params.set('job',next.id)
    }finally{prior.close()}
  }
  params.set('v',meta.version)
}
// Only materialize full posting records and display locations for the rows the UI
// actually needs.
function readJob(id){
  const card=byCard(db,'select card.rowid id,card.*,facts.geo from card join facts on facts.rowid=card.rowid where card.rowid=?').get(id)
  if(!card)throw Error('Posting unavailable')
  card.locations=cityDB.locations(id)
  card.cities=card.locations.map(p=>p.id)
  return warnIfNeeded(card)
}

function popularTitles(cc){
  return db.prepare(`select title,count(*) n from card where rowid in
    (select rowid from words where words match ?) and length(title) between 3 and 42
    group by title order by n desc,title limit 8`).all('tags:c'+cc)
    .filter(r=>/[\p{L}]/u.test(r.title)&&r.title.split(/\s+/).length<=7).slice(0,3)
}
export {identities,cityDB,meta,search,popularTitles,coords}

// A bounded, repeatable sample across the edition, including boards far
// from the first page. Only called when preparing the story assets.
export function orbitPostings(brands){
  if(!brands.size||!identities.size)return []
  const page=db.prepare(`select card id,domain from brands.logos
    where card>=? and identity is not null order by card limit 90`)
  const seen=new Set(),candidates=[]
  const end=db.prepare('select max(card) n from brands.logos').get().n
  const windows=168
  for(let i=0;i<windows;i++){
    for(const {id,domain} of page.all(Math.floor(i*end/windows))){
      if(seen.has(id)||!brands.get(domain)?.logo.endsWith('-logo.webp'))continue
      seen.add(id)
      const card=readJob(id)
      if(!card.title||card.title.length>40||card.company.length>32||card.availability||
        card.locations.length!==1||!/^https?:\/\//i.test(card.url))continue
      const {lat,lon,name}=card.locations[0]
      if(!name||!Number.isFinite(lat)||!Number.isFinite(lon))continue
      candidates.push(card)
    }
  }
  return candidates
}
