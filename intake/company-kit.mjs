// Public projection of one company's private kit. Keep all URL credentials,
// source identifiers and billing records on the publisher. Only locally
// re-encoded artwork and the approved display fields reach the browser.
import {accentColor} from '../brand-palette.mjs'
import {monogram} from '../logos.mjs'
import {brandReader} from './brand-identity.mjs'
import {markStyle} from './brand.mjs'
import {profileBio,companyLinkedIn} from './profile-text.mjs'
import {boardId} from '../search-parts.mjs'
import {iconPath} from './process.mjs'

const initials=name=>name.normalize('NFKD').toUpperCase().match(/\b[A-Z]/g)?.slice(0,2).join('')||'C'
const validDomain=value=>typeof value==='string'&&/^(?:[a-z0-9][a-z0-9-]*\.)+[a-z]{2,}$/.test(value)

function limitedBio(value,limit){
  // Screen the whole input, including contacts exposed by normalizing spaces.
  const text=profileBio(value)
  if(!text||!text.isWellFormed()||profileBio(text)!==text)return ''
  const prefix=text.slice(0,limit)
  // Only a split surrogate pair can make this prefix malformed. Keep a
  // normal space at the limit, but trim one exposed by backing up a unit.
  return prefix.isWellFormed()?prefix:prefix.slice(0,-1).trimEnd()
}

function pixels(bytes){
  if(!bytes||bytes.length>2_000_000)return null
  const image=Buffer.from(bytes)
  if(image.toString('ascii',0,4)!=='RIFF'||image.toString('ascii',8,12)!=='WEBP')return null
  try{
    const style=markStyle(image)
    return style?{image,style}:null
  }catch{return null}
}

// Read-only across migrations. An earlier inbox can be serving its first
// profile page before the worker opens the new kit table.
export function kitReader(db){
  const read=db.prepare('SELECT id,bytes FROM mark WHERE domain=?')
  const kit=db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='kit'").get()?
    db.prepare('SELECT metadata,wordmark,banner FROM kit WHERE board=? AND domain=? AND name=?'):null
  const mark=db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='board_mark'").get()?
    db.prepare('SELECT wordmark FROM board_mark WHERE board=? AND name=?'):null
  const intro=db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='board_intro'").get()?
    db.prepare('SELECT bio FROM board_intro WHERE board=? AND name=?'):null
  const site=db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='board_site'").get()?
    db.prepare('SELECT bio,linkedin FROM board_site WHERE board=? AND domain=? AND name=?'):null
  const brandSource=brandReader(db)
  return (source,asset)=>{
    const {brandKey,name,domain,kitOwner,kitName,brandConflict}=brandSource(source)
    const id=boardId(source)
    const raw=!brandConflict&&read.get(brandKey)
    const tile=raw&&/^[a-f0-9]{24}$/.test(raw.id)?pixels(raw.bytes):null
    const pack=!brandConflict&&domain&&kit?.get(kitOwner||brandKey,domain,kitName||name)
    const home=domain&&site?.get(brandKey,domain,name)
    let info={}
    if(pack)try{info=JSON.parse(pack.metadata)||{}}catch{}
    const wordmark=brandConflict?null:pixels(pack?.wordmark)||pixels(mark?.get(brandKey,name)?.wordmark)
    // Keep original swatches on the profile. Lists only carry the
    // accessible tint. A monochrome icon can have a colored wordmark.
    const palette=(Array.isArray(info.colors)?info.colors:[])
      .filter(c=>typeof c==='string'&&/^#[a-f0-9]{6}$/i.test(c)).slice(0,12)
    const colors=palette.length?palette:tile?.style.colors.length?tile.style.colors:wordmark?.style.colors||[]
    const accent=accentColor(colors)
    const logo=asset(tile?'logo.webp':'initials.webp',tile?.image||monogram(initials(name)))
    const brand={accent,inset:!!tile?.style.inset}
    if(wordmark){
      brand.mark=asset('brandmark.webp',wordmark.image)
      brand.darkMark=wordmark.style.light
    }
    const banner=pixels(pack?.banner)
    const card={org:id,community:true,brand,logo:tile?iconPath(raw.id):logo}
    const fields={logo,colors,accent,inset:brand.inset,bio:limitedBio(info.bio,800)}
    if(!palette.length&&colors.length)fields.derived=true
    if(!fields.bio&&home?.bio){
      fields.bio=limitedBio(home.bio,400)
      if(fields.bio)fields.fromWebsite=true
    }
    if(banner)fields.banner=asset('banner.webp',banner.image)
    if(!fields.bio&&intro){
      fields.bio=limitedBio(intro.get(brandKey,name)?.bio,400)
      if(fields.bio)fields.fromBoard=true
    }
    const linkedin=companyLinkedIn(info.linkedin)||companyLinkedIn(home?.linkedin)
    if(linkedin)fields.linkedin=linkedin
    if(typeof info.indexed==='string'&&/^\d{4}-\d\d-\d\d/.test(info.indexed)&&Number.isFinite(Date.parse(info.indexed)))
      fields.indexed=info.indexed.slice(0,10)
    // A public board's own artwork is fine on that board's jobs. It is
    // not proof that the domain in a tenant's metadata belongs to it.
    if((source.linked||pack||home)&&validDomain(domain))fields.domain=domain
    return {card,fields}
  }
}

export {profileSlug} from './company-keys.mjs'

// Reuse only artwork and copy already published for the exact employer.
// Restrict reuse to the closed catalog. A second community board can
// never confer identity or approval, even with an identical display name.
export function reviewedKits({companies,logos,assets}){
  const approved=new Map()
  for(const {profile:c} of companies.entries.values()){
    const brand=logos.brands.get(c.domain)
    if(!c.domain||!brand||brand.employer!==c.name||brand.logo!==c.logo||c.community)continue
    approved.set(c.domain,approved.has(c.domain)?null:{c,brand})
  }
  const names=new Map()
  for(const [domain,row] of approved){
    if(row)names.set(row.c.name,names.has(row.c.name)?null:domain)
  }
  const lookup=(domain,name)=>{
    const row=approved.get(domain)
    if(!row||row.c.name!==name)return null
    const {c,brand}=row
    const image=path=>path&&assets.has(path)?Buffer.from(assets.get(path)):undefined
    const icon=c.logo.endsWith('-logo.webp')&&image(c.logo)
    return {colors:brand.colors,bio:profileBio(c.bio),indexed:c.indexed,linkedin:c.linkedin,
      icon:icon?{source:'cache',bytes:icon}:undefined,mark:image(brand.mark),banner:image(c.banner)}
  }
  lookup.knownDomain=name=>names.get(name)
  return lookup
}

// A receipt may span an edition handoff. Only expose links known to the
// serving version. Nothing in the submitted text can construct this URL.
export function profileReceipt(companies,version){
  const profiles=new Map(companies.index.map(c=>[c.id,c]))
  return view=>{
    if(view?.state!=='ready'||view.version!==version||!view.org)return view
    const c=profiles.get(view.org)
    if(!c||c.total!==view.matches)return view
    return {...view,profile:{path:c.path,accent:c.accent,logo:c.logo,inset:!!c.inset,
      ...(Number.isSafeInteger(c.remote)?{remote:c.remote}:{}),index:companies.file}}
  }
}
