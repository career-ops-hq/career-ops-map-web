// Map-only derived indexes are tied to the source edition and exact reviewed evidence.
// A fresh catalog cannot inherit overrides for old postings.
import {DatabaseSync} from 'node:sqlite'
import {existsSync,readFileSync as read,statSync} from 'node:fs'
import {createHash} from 'node:crypto'
import {fileURLToPath,pathToFileURL} from 'node:url'
import {resolve} from 'node:path'
import {isDeepStrictEqual} from 'node:util'
const data=fileURLToPath(new URL('./data/',import.meta.url))
const evidence=data+'prepared/location-evidence.json'
export const review=existsSync(evidence)?JSON.parse(read(evidence)):null
export const revision=createHash('sha256').update(JSON.stringify(review)).digest('hex').slice(0,12)
export const directory=data+'prepared/map-geo-'+revision
export function activeDirectory(){
  if(!existsSync(directory+'.json'))return null
  const {suffix}=JSON.parse(read(directory+'.json'))
  if(!/^-[A-Za-z0-9]{6}$/.test(suffix))throw Error('Invalid map edition')
  return directory+suffix
}
export const editions=data+'editions/'
// The pointer is the only mutable part of a promoted edition. Read current and
// previous together so rollback never mixes three SQLite files.
export function pointer(root=editions){
  const file=root+'active.json'
  if(!existsSync(file))return {current:'base',previous:null}
  const state=JSON.parse(read(file))
  for(const id of [state.current,state.previous]){
    if(id!=='base'&&!/^[a-f0-9]{24}$/.test(id))throw Error('Invalid map pointer')
  }
  return state
}
export const indexes=['catalog','cities','brands']
// Check the inexpensive release invariants on open. refresh-catalog.mjs does the
// full digest and relational checks before activation.
export function edition(id,root=editions){
  if(id==='base')return baseEdition()
  if(!/^[a-f0-9]{24}$/.test(id))throw Error('Invalid map revision')
  const dir=root+id+'/'
  const manifest=JSON.parse(read(dir+'manifest.json'))
  if(manifest.id!==id||manifest.schema!==1)throw Error('Unexpected map edition')
  const files={id,manifest,version:'r'+id,built:manifest.built,slugs:dir+'slugs.json'}
  if(createHash('sha256').update(read(files.slugs)).digest('hex')!==manifest.slugs)throw Error('Invalid city paths')
  for(const key of indexes){
    files[key]=dir+key+'.sqlite'
    if(statSync(files[key]).size!==manifest.files[key].bytes)throw Error('Incomplete map edition: '+key)
  }
  return files
}
// Support a checkout created before atomic editions, including the isolated
// contributor demo. Use reviewed geography only for its matching build.
function baseEdition(){
  if(!existsSync(data+'catalog.sqlite'))throw Error('No map catalog installed. Run npm run demo for a fictional local map or npm run test:public for offline checks.')
  const raw=new DatabaseSync(data+'catalog.sqlite',{readOnly:true})
  const meta=JSON.parse(raw.prepare('select json from metadata').get().json)
  raw.close()
  const active=review?.edition===meta.built&&activeDirectory()
  const dir=active?active+'/':data
  return {id:'base',built:meta.built,catalog:dir+'catalog.sqlite',cities:dir+'cities.sqlite',
    brands:data+'logos/'+Date.parse(meta.built)+'.sqlite',version:active?'geo'+revision:'geo1'}
}

// Resolve the base by its exact id, never by the mutable active pointer.
// Its files stay authoritative for identities, approved company pages and
// existing URLs. Search rows and city paths are extended independently.
export function joinEdition(primary,supplement){
  const intake=supplement.manifest?.intake
  if(!primary.manifest||primary.manifest.intake||intake?.format!=='supplement-v1'||
     primary.id!==intake.base||primary.manifest.hash!==intake.joined||
     primary.built!==supplement.built||!Array.isArray(intake.sources)||
     // Apply the same bound on first open as on replacement. Otherwise
     // a valid-looking append could never be refreshed or linked again.
     supplement.manifest.listed-primary.manifest.listed>12500||
     primary.manifest.listed+intake.sources.reduce((n,s)=>n+s.n,0)!==supplement.manifest.listed)
    throw Error('Supplement requires its original closed edition')
  return {...primary,primary,supplement,id:supplement.id,version:supplement.version,manifest:supplement.manifest}
}

const revisionId=id=>typeof id==='string'&&/^[a-f0-9]{24}$/.test(id)

// Follow explicit parents only. A staged sibling in the same directory
// may have the same number of jobs and a different row at every position.
function* privateAncestors({primary,supplement},root,complete=false,logical=false){
  let cursor=supplement
  const seen=new Set([cursor.id])
  while(true){
    const {previous,replaces}=cursor.manifest.intake
    const replaced=logical&&replaces!==undefined
    const id=replaced?replaces:previous
    if(id===primary.id&&!replaced)break
    if(!revisionId(id)||id===primary.id||seen.has(id))throw Error('Invalid supplement lineage')
    seen.add(id)
    if(!existsSync(root+'/'+id+'/manifest.json')){
      // Private readers can stop at an omitted file. A publisher must
      // reach the exact official base before certifying the whole chain.
      if(complete)throw Error('Incomplete community history')
      break
    }
    const prev=edition(id,root+'/')
    const joined=joinEdition(primary,prev)
    if(!Number.isSafeInteger(prev.manifest.listed)||(!replaced&&prev.manifest.listed>=cursor.manifest.listed))
      throw Error('Invalid supplement lineage')
    yield joined
    cursor=prev
  }
}

// Each supplement-v1 step appends one complete source. A historical
// upper bound must land on that exact boundary, even on a replica that
// only has the signed history and the current cumulative database.
function checkHistory({primary,supplement},history){
  const {listed,intake}=supplement.manifest
  const base=primary.manifest.listed
  if(!Number.isSafeInteger(base)||base<0||!Number.isSafeInteger(listed)||
     !Array.isArray(history)||history.length!==intake.sources.length-1||
     (history[0]?.id??primary.id)!==intake.previous)throw Error('Invalid community history')
  const seen=new Set([primary.id,supplement.id])
  let end=base
  for(const [i,{n}] of intake.sources.entries()){
    if(!Number.isSafeInteger(n)||n<=0)throw Error('Invalid community source size')
    end+=n
    if(i===history.length)break
    const row=history[history.length-1-i]
    if(!revisionId(row?.id)||seen.has(row.id)||!isDeepStrictEqual(row,{id:row.id,listed:end}))
      throw Error('Invalid community history entry')
    seen.add(row.id)
  }
  if(end!==listed)throw Error('Invalid community history bounds')
}

function communityPair(primary,part,root){
  if(typeof root!=='string'||root.endsWith('/')||resolve(root)!==root||root===resolve(editions)||
     !revisionId(primary?.id)||!revisionId(part?.id)||part.id===primary.id)
    throw Error('Invalid community edition')
  const saved=edition(part.id,root+'/')
  if(!isDeepStrictEqual(saved.manifest,part.manifest)||
     [...indexes,'slugs','built','version'].some(key=>saved[key]!==part[key]))
    throw Error('Community edition does not match its root')
  return joinEdition(primary,part)
}

// A supplement stores only the rows above the official cutoff. Checking
// both tables prevents holes or stray rows from changing a link's owner.
function checkRange(db,schema,base,listed){
  for(const table of ['card','posting']){
    const {lo,hi,n}=db.prepare('select min(rowid) lo,max(rowid) hi,count(*) n from '+schema+'.'+table).get()
    if(lo!==base+1||hi!==listed||n!==listed-base)throw Error('Invalid community posting range')
  }
}

// Publisher only. Compare exact references at the same global rowids,
// opening one sealed parent at a time. Never ship these files or references.
export function communityHistory(joined,root){
  const current=communityPair(joined.primary,joined.supplement,root)
  const {primary,supplement,manifest}=current
  const base=primary.manifest.listed
  const history=[]
  const db=new DatabaseSync(supplement.catalog,{readOnly:true})
  try{
    checkRange(db,'main',base,manifest.listed)
    if(db.prepare("select 1 from posting where typeof(ref)<>'blob' or length(ref)<>12 limit 1").get())
      throw Error('Invalid community posting reference')
    const attach=db.prepare('attach ? as ancestor')
    for(const old of privateAncestors(current,root,true)){
      const {id,manifest:{listed,intake}}=old
      const count=manifest.intake.sources.length-history.length-1
      if(!isDeepStrictEqual(intake.sources,manifest.intake.sources.slice(0,count)))
        throw Error('Different community source lineage')
      attach.run(pathToFileURL(old.supplement.catalog).href+'?mode=ro')
      checkRange(db,'ancestor',base,listed)
      if(db.prepare('select 1 from ancestor.posting a left join main.posting p on p.rowid=a.rowid '+
        'where a.ref is not p.ref limit 1').get())throw Error('Different community posting prefix')
      db.exec('detach ancestor')
      history.push({id,listed})
    }
    checkHistory(current,history)
    return history
  }finally{db.close()}
}

// An append-only build and its public predecessor are usually the same.
// A board refresh creates fresh prefixes during staging. Only the logical
// predecessor is eligible for link migration across the replacement.
export function* publishedParents(current,root){
  yield* privateAncestors(current,root,true,true)
}

// In a refreshed edition every previous job has exactly one destination,
// or a zero tombstone. The signed mapping never contains an employer URL
// or an inbox record. Check bounds and uniqueness before serving requests.
export const maxLinkedEditions=64
function linkHistory(joined,links,history){
  const first=joined.manifest.intake.replaces??history[0]?.id
  if(links===undefined){
    if(joined.manifest.intake.replaces!==undefined)throw Error('Missing replacement history')
    return {}
  }
  if(!Array.isArray(links)||!links.length||links.length>maxLinkedEditions||links[0]?.id!==first)
    throw Error('Invalid replacement history')
  const seen=new Set([joined.id,joined.primary.id])
  const base=joined.primary.manifest.listed,upper=joined.manifest.listed
  const rows=links.map(({id,listed,targets})=>{
    if(!revisionId(id)||seen.has(id)||!Number.isSafeInteger(listed)||listed<=base||listed>base+12500||
       !Array.isArray(targets)||targets.length!==listed-base)throw Error('Invalid replacement bounds')
    const used=new Set()
    for(const n of targets){
      if(n===0)continue
      if(!Number.isSafeInteger(n)||n<=base||n>upper||used.has(n))throw Error('Invalid replacement target')
      used.add(n)
    }
    seen.add(id)
    return Object.freeze({id,listed,targets:Object.freeze(targets.slice())})
  })
  return {links:Object.freeze(rows)}
}

// Both the private preview and the signed publisher use the same job
// lineage. A public replica only reads the precomputed, validated table.
function jobReferences(edition,next){
  const part=edition.supplement,base=edition.primary.manifest.listed
  const db=new DatabaseSync(part.catalog,{readOnly:true})
  const refs=new Map(),targets=[]
  try{
    const rows=db.prepare('select p.rowid id,p.ref,c.url,c.company from posting p '+
      'join card c on c.rowid=p.rowid order by p.rowid')
    for(const {id,ref,url,company} of rows.iterate()){
      if(id!==base+1+targets.length||targets.length>=12500||ref?.length!==12||!url||!company)
        throw Error('Invalid refreshed posting range')
      const key=Buffer.from(ref).toString('hex')
      if(refs.has(key))throw Error('Duplicate posting reference')
      const current=next?.get(key)
      // Compose across every intervening edition. If a listing disappears
      // and the provider later recycles its ID, an old link stays expired.
      const target=!next?id:current?.url===url&&current.company===company?current.target:0
      refs.set(key,{url,company,target})
      targets.push(target)
    }
    if(base+targets.length!==part.manifest.listed)throw Error('Incomplete replacement projection')
    return {refs,targets}
  }finally{db.close()}
}

export function jobTargets(current,past){
  const links=[]
  let next=jobReferences(current).refs
  for(const old of past){
    const {refs,targets}=jobReferences(old,next)
    links.push({id:old.id,listed:old.manifest.listed,targets})
    next=refs
  }
  return links
}

export function shareAncestors(current,root){
  if(current.release||!current.supplement)return priorAdditions(current,root)
  const past=[]
  let replaced=false,child=current
  for(const prior of privateAncestors(current,root,false,true)){
    replaced ||= child.manifest.intake.replaces!==undefined
    past.push(prior)
    child=prior
    if(past.length===maxLinkedEditions)break
  }
  if(replaced){
    const links=jobTargets(current,past)
    for(const [i,row] of links.entries())past[i].targets=row.targets
  }
  return [...past,current.primary]
}

export function priorAdditions(current,root){
  if(!current.supplement)return []
  const {primary,supplement,release}=current
  if(!release)return [...privateAncestors(current,root,false,true),primary]
  if(current!==selected)throw Error('Unpinned community release')
  // migrateShare checks manifest.listed before choosing a database. Only
  // expose that historical limit and the two verified row owners.
  const lineage=(release.links??release.history).map(({id,listed,targets})=>{
    const old={id,version:'r'+id,built:primary.built,manifest:{id,listed}}
    return {...old,primary,catalog:primary.catalog,supplement:{...old,catalog:supplement.catalog},...(targets?{targets}:{})}
  })
  return [...lineage,primary]
}

function privateRoot(){
  const root=process.env.MAP_PRIVATE_EDITION_ROOT
  if(root&&(process.env.MAP_SITE_ORIGIN||process.env.VERCEL||process.env.AWS_LAMBDA_FUNCTION_NAME))
    throw Error('Private editions are unavailable on a public origin')
  return root
}

// Resolve once, including the rowid-to-company bridge, even during a promotion.
let selected
// Called internally after package verification and before importing the
// catalog. No environment variable or request can select a release here.
export function pinCommunity({primary,part,root,ui,history,links}){
  if(selected)throw Error('Map edition already selected')
  privateRoot()
  if((process.env.MAP_SITE_ORIGIN||process.env.MAP_EDITION)&&process.env.MAP_EDITION!==primary?.id)
    throw Error('Community release requires the selected official edition')
  const joined=communityPair(primary,part,root)
  checkHistory(joined,history)
  const entries=Object.freeze(history.map(({id,listed})=>Object.freeze({id,listed})))
  const release=Object.freeze({root,ui,history:entries,...linkHistory(joined,links,entries)})
  return selected=Object.freeze({...joined,release})
}
export function mapEdition(){
  if(selected)return selected
  // Private rehearsals can only read a separate snapshot tree. Normal
  // launches never look there, even when active.json names the same id.
  const root=privateRoot()
  const result=root?edition(process.env.MAP_EDITION,root+'/'):edition(process.env.MAP_EDITION??pointer().current)
  if(!!root!==!!result.manifest?.intake)throw Error('Invalid private edition')
  const source=result.manifest?.intake
  if(source?.format)return selected=joinEdition(edition(source.base),result)
  return selected=result
}
