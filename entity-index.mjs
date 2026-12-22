// Offline half of typeahead. Use the same token folding, aliases and shard keys as
// experiments/entities/model.js so a typed prefix can retrieve every candidate
// assigned to it.
import {cachePath} from './map-cache.mjs'
import {DatabaseSync} from 'node:sqlite'
import {readFileSync as read,writeFileSync,mkdirSync,renameSync,existsSync} from 'node:fs'
import {createHash,randomUUID} from 'node:crypto'
import {mapEdition} from './map-edition.mjs'
import {regionNames} from './entity-filters.mjs'
import {search} from './catalog.mjs'
import {professionGroups} from './orbit-deck.mjs'
import model from './experiments/entities/model.js'
import {skills} from './role-fields.mjs'

// Build sparse rows by location. A visitor comparing two roles in Madrid
// should fetch neither role's entire world of city counts. Keep homonyms
// together, but identify entries by country and GeoNames id, never by name.
function roleCounts(published,version,rows,seed){
  // Include common level + role combinations in the same sparse files.
  // This also resolves homonyms without one live request for each city.
  const titles=new Set([...model.coreRoles,...professionGroups().flatMap(g=>g.roles.map(r=>r.title))])
  for(const level of ['Senior','Junior'])for(const role of ['data engineer','software engineer','data analyst',
    'data scientist','backend developer','frontend developer','product manager','project manager']){
    titles.add(level+' '+role)
  }
  const index={},records=new Map(),names=new Set(seed.filter(e=>e.type==='city').map(e=>model.norm(e.name)))
  // Keep the most frequently suggested places out of the long tail. These
  // sizes cap request weight without bloating the shared index with URLs.
  const groups={frequent:Array.from({length:24},()=>({})),other:Array.from({length:72},()=>({}))}
  function add(id,name,frequent){
    const bucket=model.countBucket(groups,name,frequent)
    records.set(id,bucket[id]={})
  }
  for(const row of rows){
    if(row.type==='country')add(row.cc,row.cc,true)
    if(row.type!=='city'||row.originOnly)continue
    // The row objects are shared by the seed and the prefix dictionaries.
    if(names.has(model.norm(row.name)))row.hub=1
    add(row.cc+':'+row.value,row.name,row.hub)
  }
  add('','',true)
  add('XX','XX',true)
  // Store the union for translated forms, not a sum of the individual
  // counts. A posting mentioning several forms must count only once.
  const columns=new Set()
  for(const name of titles){
    columns.add(model.filters([{type:'role',name}]).entities)
    const forms=model.spanishForms(name)
    if(forms)columns.add(model.filters(forms).entities)
  }
  for(const entities of columns){
    const query=new URLSearchParams({entities})
    const world=search(query)
    if(!world.matches)continue
    const col=Object.keys(index).length
    index[entities]=[col,world.matches]
    // Use real totals. Summing cities double-counts multi-location jobs.
    records.get('')[col]=world.matches
    records.get('XX')[col]=world.unplaced
    for(const {code,n} of world.countries)records.get(code)[col]=n
    query.set('cities','world')
    for(const {country,id,n} of search(query).places)records.get(country+':'+id)[col]=n
  }
  // Two builds of one catalog may curate different titles. Never reuse
  // column positions from another build, even if the edition matches.
  const stamp=createHash('sha256').update(JSON.stringify(index)).digest('hex').slice(0,24)
  const publish=group=>group.map(records=>published.asset('role-counts.json',JSON.stringify({version,stamp,records})))
  return {index,stamp,frequent:publish(groups.frequent),other:publish(groups.other)}
}

// Keep the derived dictionary separate from the immutable, verified edition.
// It contains no job URLs or descriptions. Never rebuild it during typing.
function dictionary(ed){
  // Read the cached vocabulary for the main catalog. Only a small board
  // index needs to be grouped on admission. An existing city's counts must
  // increase without duplicating its chip or changing its canonical name.
  if(ed.supplement){
    const rows=dictionary(ed.primary)
    const key=row=>row.type+'|'+(row.value??row.name.toLowerCase())
    const existing=new Map(rows.map(row=>[key(row),row]))
    for(const row of dictionary(ed.supplement)){
      const prior=existing.get(key(row))
      if(!prior)rows.push(row)
      else if(row.type==='role')prior.weight+=row.weight
      else prior.n+=row.n
    }
    return rows
  }
  const revision=createHash('sha256').update(ed.id+ed.built).update(read(new URL(import.meta.url)))
    .update(read('experiments/entities/model.js'))
    .update(read('data/geo/regions.txt')).digest('hex').slice(0,24)
  const dir=cachePath('prepared/search')+'/'
  const path=dir+revision+'.json'
  if(existsSync(path))return JSON.parse(read(path,'utf8'))
  const db=new DatabaseSync(ed.catalog,{readOnly:true})
  const rows=[]
  try{
    db.prepare('attach ? as cities').run('file:'+ed.cities+'?mode=ro')
    if(db.prepare('select built from cities.info').get().built!==ed.built)throw Error('Search edition mismatch')
    for(const {name,n} of db.prepare(`select company name,count(*) n from card
      where length(company) between 2 and 150 group by company order by n desc,company`).iterate()){
      rows.push({type:'company',name,n})
    }
    for(const {id,name,cc,region,n} of db.prepare(`select id,name,country cc,region,count(*) n
      from cities.links join cities.places on id=city group by city order by n desc,id`).iterate()){
      rows.push({type:'city',name,value:String(id),cc,region:regionNames.get(cc+'.'+region)||region,n})
    }
    for(const {value,n} of db.prepare(`select country||'.'||region value,count(distinct card) n
      from cities.links join cities.places on id=city group by country,region order by n desc,value`).iterate()){
      const name=regionNames.get(value)
      if(name)rows.push({type:'region',name,value,cc:value.slice(0,2),n})
    }
    for(const {name,weight} of db.prepare(`select min(title) name,count(*) weight from card
      where length(title) between 3 and 48 group by title collate nocase having count(*)>=5
      order by weight desc,name limit 12000`).iterate()){
      // Technical punctuation needs the literal query path. These titles
      // remain available as matching job cards, not lossy title chips.
      if(/^[\p{L}][\p{L} .&'-]+$/u.test(name)&&name.split(/\s+/).length<=7&&!model.symbol(name))rows.push({type:'role',name,weight})
    }
    for(const days of [1,3,7,30]){
      const {n}=db.prepare('select count(*) n from facts where day between 0 and ?').get(days-1)
      rows.push({type:'age',name:days===1?'Posted today':'Posted '+days+'d',value:String(days),n,
        aliases:['last '+days+' days','ultimos '+days+' dias',days+'d',days===1?'hoy':days===7?'esta semana':'posted '+days]})
    }
  }finally{db.close()}
  mkdirSync(dir,{recursive:true})
  const temp=dir+randomUUID()+'.tmp'
  writeFileSync(temp,JSON.stringify(rows),{flag:'wx'})
  renameSync(temp,path)
  return rows
}
// Only names already present in the published job catalog can become a
// counter label. Build this lookup once, outside the search request path.
// The server reads it from a private table, never from a visitor's input.
export function demandVocabulary(){
  const employers=[],roles=[]
  for(const row of dictionary(mapEdition())){
    if(row.type==='company')employers.push(row.name)
    if(row.type==='role')roles.push(row.name)
  }
  return {employers,roles}
}

// Enrich the public dictionary after reading its local cache. Brand files and
// aliases may change independently of the catalog.
export function entityAssets(published,meta){
  const rows=dictionary(mapEdition())
  // Only prefix shards get new departure points. They do not have local
  // posting totals and must not enter the landing seed or role-count files.
  const menu=published.departures
  if(menu){
    for(const entry of rows)if(entry.type==='city'&&menu.commute.has(+entry.value))entry.commute=true
    for(const entry of menu.entries)
      rows.push({...entry,region:regionNames.get(entry.cc+'.'+entry.region)||entry.region})
  }
  const companies=new Map(published.companies.index.map(c=>[model.norm(c.name),c]))
  const first=new Map()
  for(const entry of published.companies.entries.values()){
    const c=entry.profile
    if(c.domain)first.set(c.id,c.domain.split('.')[0])
  }
  const countries=published.initial[''].countries
  const langs=['es','fr','de','pt','it'].map(lang=>new Intl.DisplayNames(lang,{type:'region'}))
  for(const {name,code,n} of countries)rows.push({type:'country',name,value:code,cc:code,n,aliases:[code,...langs.map(d=>d.of(code))]})
  rows.push({type:'mode',name:'Remote',value:'remote',n:meta.remote,aliases:['remoto','teletrabajo','work from home','wfh','desde casa']},
    {type:'mode',name:'Hybrid',value:'hybrid',aliases:['hibrido','hibrida','hybrid work']})
  for(const name of skills){
    rows.push({type:'skill',name})
  }
  for(const name of model.coreRoles){
    rows.unshift({type:'role',name,weight:10000})
  }
  const groups=new Map(),seen=new Set(),seed=[],representatives=new Map()
  for(const row of rows){
    const id=row.type+'|'+(row.value|| (row.type==='company'?row.name.toLowerCase():model.norm(row.name)))
    if(seen.has(id))continue
    seen.add(id)
    // Promote a text employer to an organization id only if the exact name and
    // posting count agree. This prevents a suggestion narrowing the search
    // unexpectedly.
    if(row.type==='company'){
      const c=companies.get(model.norm(row.name))
      if(c&&c.name.toLowerCase()===row.name.toLowerCase()){
        if(c.total===row.n){row.type='org';row.value=c.id}
        row.logo=c.logo
        row.aliases=[...c.aliases,first.get(c.id)].filter(Boolean)
      }else if(published.logos?.boardIcons?.has(row.name)){
        row.logo=published.logos.boardIcons.get(row.name)
      }
    }
    // The seed covers frequent entries and a few representatives of each type. Index
    // several words and aliases so the bank and the city can share a prefix.
    const firstKey=row.type+':'+model.norm(row.name)[0]
    const count=representatives.get(firstKey)||0
    representatives.set(firstKey,count+1)
    // A comma-qualified city can use a US state abbreviation. Keep all
    // states available for that precise lookup, even smaller job markets.
    if(!row.originOnly&&(['age','mode','skill','country'].includes(row.type)||row.type==='region'&&row.cc==='US'||
      row.weight===10000||row.n>=3000||count<3))seed.push(row)
    const keys=new Set(model.names(row).flatMap(name=>name.split(' ').slice(0,4).map(model.shard)))
    keys.delete('seed')
    for(const k of keys){
      if(!groups.has(k))groups.set(k,[])
      groups.get(k).push(row)
    }
  }
  const asset=rows=>published.asset('entities.json',JSON.stringify(rows))
  // The small spelling vocabulary is only downloaded after an empty search.
  const words=new Map()
  for(const row of rows)if(row.type==='role'||row.type==='skill'){
    for(const word of model.norm(row.name).split(' '))if(word.length>=4)
      words.set(word,(words.get(word)||0)+(row.weight||1))
  }
  const spelling=asset([...words.keys()].sort((a,b)=>words.get(b)-words.get(a)))
  return {version:meta.version,seed,spelling,counts:roleCounts(published,meta.version,rows,seed),
    groups:Object.fromEntries([...groups].map(([key,list])=>[key,asset(list)]))}
}
