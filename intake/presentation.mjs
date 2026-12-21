// Reuse the reviewed directory from a private session or a published bundle.
// Overlay only profiles belonging to the current sealed supplement. They
// are navigable and shareable without acquiring editorial or SEO approval.
import {DatabaseSync} from 'node:sqlite'
import {existsSync,readFileSync,renameSync} from 'node:fs'
import {join} from 'node:path'
import {isWorker} from 'node:cluster'
import {meta,withPostingFacts,search,cityDB} from '../catalog.mjs'
import {pathToFileURL} from 'node:url'
import {usableTitle} from '../recommendations.mjs'
import {companyFiles} from '../companies.mjs'
import {mapEdition} from '../map-edition.mjs'
import {logoStore} from '../logos.mjs'
import {orbitDeck} from '../orbit-deck.mjs'
import {kitReader,profileSlug} from './company-kit.mjs'

function reviewedCompanies(entries,index,redirects){
  for(const {profile,data} of entries.values()){
    profile.version=meta.version
    data.meta=meta
  }
  return {entries,index,redirects:new Map(redirects)}
}

// Do not copy intake data into the cached base. Rebuild just the handful
// of community records, including for a restart on a previous addition.
function withCommunity(logos,edition,companies,asset,{directory,staticIcons}={directory:process.env.MAP_INTAKE_DIR}){
  const sources=edition.manifest?.intake?.sources
  if(!sources?.length)return companies.file?companies:companyFiles(companies,asset)
  const db=new DatabaseSync(join(directory,'inbox.sqlite'),{readOnly:true})
  let jobs
  try{
    jobs=new DatabaseSync(edition.supplement.catalog,{readOnly:true})
    const read=kitReader(db)
    const {entries,redirects}=companies
    const index=[...companies.index]
    jobs.prepare('ATTACH ? AS brands').run(pathToFileURL(edition.supplement.brands).href+'?mode=ro')
    const rows=jobs.prepare('SELECT c.title, f.day FROM brands.logos b JOIN card c ON c.rowid=b.card '+
      'JOIN facts f ON f.rowid=c.rowid WHERE b.domain=? ORDER BY b.card')
    for(const source of sources){
      const {name,brandKey}=source
      const {card,fields}=read(source,asset)
      const id=card.org,slug=profileSlug(name,id)
      if(entries.has(slug)||redirects.has(slug)||cityDB.slug(slug))throw Error('Community profile URL collision')
      // Only a private session can serve the inbox URL. Use the same
      // fingerprinted tile as the profile before decorating any results.
      if(staticIcons)card.logo=fields.logo
      logos.addedIcons.set(brandKey,card)
      const data=logos.decorate(withPostingFacts(search(new URLSearchParams({org:id}))))
      const {total,remote,countries,unplaced}=data
      const all=rows.all(brandKey)
      if(total!==source.n||all.length!==total||!data.cards?.length||data.cards.some(c=>c.org!==id||c.company!==name))
        throw Error('Profile and search results disagree')
      let dated=0,old=0
      const counts=new Map()
      for(const row of all){
        if(row.day!=null)dated++
        if(row.day>365){old++;continue}
        const title=usableTitle(row.title)
        if(title&&title.length<=80&&title.split(' ').length<=10)counts.set(title,(counts.get(title)||0)+1)
      }
      const roles=[...counts].sort((a,b)=>b[1]-a[1]||a[0].localeCompare(b[0],'en'))
        .slice(0,3).map(([title,n])=>({title,n}))
      const path='/map/company/'+slug
      const summary={id,name,slug,path,total,remote,unplaced,markets:countries.length,aliases:[],
        logo:fields.logo,inset:fields.inset,accent:fields.accent,community:true,seo:false}
      const profile={...summary,...fields,old,dated,roles,top:countries.slice(0,5),related:[],version:meta.version}
      entries.set(slug,{profile,data})
      index.push(summary)
    }
    return companyFiles({entries,index,redirects},asset)
  }finally{db.close();jobs?.close()}
}

// The reader already has the reviewed images. Read only the original
// company JSON and emit fresh profile and directory paths for this edition.
export function publicPresentation({db,info,selected,directory}){
  return ({asset})=>{
    const logos=logoStore(meta.built,{preparedBrands:info.brands,preparedDomains:info.domains,
      file:selected.brands,additionalBrands:selected.supplement?.brands,budget:0})
    const lookup=db.prepare('SELECT bytes FROM resources WHERE path=?')
    const entries=new Map()
    // companyFiles sorts the index and replaces each row's file in place.
    const index=info.index.map(row=>({...row}))
    for(const {slug,file} of index){
      const row=lookup.get(file)
      if(!row)throw Error('Missing reviewed company profile')
      const {bytes}=row
      entries.set(slug,JSON.parse(Buffer.from(bytes.buffer,bytes.byteOffset,bytes.byteLength)))
    }
    const base=reviewedCompanies(entries,index,info.redirects)
    const companies=withCommunity(logos,selected,base,asset,{directory,staticIcons:true})
    return {logos,companies}
  }
}

export function sessionPresentation(){
  const session=process.env.MAP_INTAKE_SESSION
  if(!session||!isWorker||process.env.MAP_BUNDLE_FILE||process.env.MAP_SITE_ORIGIN)
    throw Error('A private company session is required')
  const edition=mapEdition()
  const base=edition.manifest.intake?.base??edition.id
  const path=join(session,base+'.sqlite')
  return ({asset,assets,employers})=>{
    if(!existsSync(path)){
      // Keep references to existing originals. Only derived thumbnails,
      // monograms and adjusted contrast tiles need a copy of the pixels.
      const originals=new Map()
      const {logos,companies}=employers((name,bytes,source)=>{
        const key=asset(name,bytes)
        if(source)originals.set(key,source)
        return key
      })
      // Keep the hero's 136 example slots stable through the handoff. These
      // cards have approved identities and their row numbers never change.
      const openings=orbitDeck(logos)
      const temp=path+'.building'
      const db=new DatabaseSync(temp)
      try{
        db.exec('BEGIN; CREATE TABLE art(path TEXT PRIMARY KEY,bytes BLOB); CREATE TABLE data(json TEXT)')
        const add=db.prepare('INSERT INTO art VALUES(?,?)')
        for(const [key,bytes] of assets)if(key.endsWith('.webp')&&!originals.has(key))add.run(key,bytes)
        db.prepare('INSERT INTO data VALUES(?)').run(JSON.stringify({
          base,brands:[...logos.brands],originals:[...originals],openings,index:companies.index,
          redirects:[...companies.redirects],entries:[...companies.entries]
        }))
        db.exec('COMMIT')
      }finally{db.close()}
      renameSync(temp,path)
      return {logos,companies:withCommunity(logos,edition,companies,asset),openings}
    }
    const db=new DatabaseSync(path,{readOnly:true})
    try{
      const cached=JSON.parse(db.prepare('SELECT json FROM data').get().json)
      if(cached.base!==base)throw Error('Different company snapshot')
      const restore=(path,bytes)=>{
        if(asset(path.split('-').at(-1),bytes)!==path)throw Error('Changed company image')
      }
      for(const [path,file] of cached.originals){
        if(!/^data\/logos\/profiles\/[a-f0-9]{24}\/(?:logo|brandmark|banner-0)\.webp$/.test(file))
          throw Error('Unexpected artwork path')
        restore(path,readFileSync(file))
      }
      for(const {path,bytes} of db.prepare('SELECT path,bytes FROM art').iterate())
        restore(path,Buffer.from(bytes.buffer,bytes.byteOffset,bytes.byteLength))
      const logos=logoStore(meta.built,{preparedBrands:cached.brands,file:edition.brands,additionalBrands:edition.supplement?.brands,budget:0})
      const baseCompanies=reviewedCompanies(new Map(cached.entries),cached.index,cached.redirects)
      const companies=withCommunity(logos,edition,baseCompanies,asset)
      return {logos,companies,openings:cached.openings}
    }finally{db.close()}
  }
}
