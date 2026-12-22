// Seal only the new rows. The heavy edition stays open read-only and the
// map searches both indexes in the same global id space. Never write to the
// published catalog, its cache or the pointer used by npm run catalog.
import {DatabaseSync} from 'node:sqlite'
import {constants,createReadStream,existsSync,readFileSync} from 'node:fs'
import {copyFile,mkdir,mkdtemp,rename,rm,stat,writeFile} from 'node:fs/promises'
import {createHash} from 'node:crypto'
import {join,resolve} from 'node:path'
import {fileURLToPath,pathToFileURL} from 'node:url'
import {execFile} from 'node:child_process'
import {indexCards} from '../catalog-rows.mjs'
import {sha} from '../catalog-source.mjs'
import {edition,editions,indexes} from '../map-edition.mjs'
import {marketSlugs} from '../locations.mjs'
import {companyKey} from '../filters.mjs'

const geocoder=fileURLToPath(new URL('./places.py',import.meta.url))
const clone=constants.COPYFILE_EXCL|constants.COPYFILE_FICLONE

export function locate(rows,signal){
  return new Promise((ok,fail)=>{
    const task=execFile('python3',['-B',geocoder],{
      signal,timeout:30000,maxBuffer:4*1024*1024,env:{PATH:process.env.PATH,PYTHONUTF8:'1'}
    },(error,text)=>{
      if(error)return fail(Error('The offline city index was unavailable'))
      try{ok(JSON.parse(text))}catch{fail(Error('Invalid GeoNames output'))}
    })
    task.stdin.on('error',fail)
    task.stdin.end(JSON.stringify(rows))
  })
}
async function checksum(path,signal){
  const hash=createHash('sha256')
  for await(const chunk of createReadStream(path,{signal}))hash.update(chunk)
  return {bytes:(await stat(path)).size,sha256:hash.digest('hex')}
}

export function asSource({url,key,profile,cards,linked=false}){
  return {url,key,name:profile.name,domain:profile.domain,brandKey:'board:'+sha(url),
    n:cards.length,ref:cards[0]?.id,uniqueName:1,linked}
}

const readOnly=path=>pathToFileURL(path).href+'?mode=ro'
const format='supplement-v1'
// A new location rule can change cities.sqlite with identical ATS input.
// Never reuse an earlier projection's version for a different map.
const projection='workplace-v7'

// Size alone cannot detect an interrupted write of the same length.
// Only hash the small addition databases. The sealed base is pinned by
// its edition and digest and has already passed the catalog checks.
export async function verifySupplement(part,signal){
  if(part.manifest?.intake?.format!==format)throw Error('Expected an intake supplement')
  let total=0
  for(const name of indexes){
    signal?.throwIfAborted()
    const {sha256,bytes}=await checksum(part[name],signal)
    const expected=part.manifest.files[name]
    if(sha256!==expected.sha256||bytes!==expected.bytes)throw Error('Damaged supplement')
    total+=bytes
  }
  return total
}

// Schema mirrors the closed builder. The accumulated supplement contains
// only its own rows. Its metadata uses global counts and the base clock.
function initialize(dir,primary){
  const db=new DatabaseSync(join(dir,'catalog.sqlite'))
  try{
    db.prepare('attach ? as original').run(readOnly(primary.catalog))
    db.prepare('attach ? as brands').run(join(dir,'brands.sqlite'))
    db.prepare('attach ? as cities').run(join(dir,'cities.sqlite'))
    db.exec(`
      CREATE TABLE card(title,company,location,url,posted);
      CREATE UNIQUE INDEX by_url ON card(url);
      CREATE TABLE facts(geo TEXT,remote INT,day INT,seen INT);
      CREATE INDEX by_day ON facts(day);
      CREATE INDEX by_seen ON facts(seen) WHERE seen IS NOT NULL;
      CREATE VIRTUAL TABLE words USING fts5(title,company,location,tags,content='',tokenize='unicode61 remove_diacritics 2');
      CREATE TABLE metadata AS SELECT json FROM original.metadata;
      CREATE TABLE posting(ref BLOB NOT NULL UNIQUE);
      CREATE TABLE intake_cards(ref TEXT PRIMARY KEY,card TEXT NOT NULL);
      CREATE TABLE cities.places(id INTEGER PRIMARY KEY,country TEXT,name TEXT,region TEXT,lat REAL,lon REAL);
      CREATE TABLE cities.links(card INTEGER,city INTEGER,PRIMARY KEY(card,city)) WITHOUT ROWID;
      CREATE INDEX cities.by_city ON links(city,card);
      CREATE TABLE cities.info(built TEXT);
      CREATE TABLE brands.logos(card INTEGER PRIMARY KEY,domain TEXT,board TEXT,label TEXT,identity TEXT);
      CREATE TABLE brands.companies(id TEXT PRIMARY KEY,slug TEXT UNIQUE,record TEXT);
      CREATE TABLE brands.edition(id TEXT NOT NULL);
      INSERT INTO brands.edition VALUES('');
    `)
    db.prepare('insert into cities.info values(?)').run(primary.manifest.built)
  }finally{db.close()}
}

function append(dir,base,primary,reading,id,hash){
  const db=new DatabaseSync(join(dir,'catalog.sqlite'))
  try{
    // Reject aliases and homonyms instead of merging unrelated employers.
    const source=asSource(reading)
    db.prepare('attach ? as original').run(readOnly(primary.catalog))
    const meta=JSON.parse(db.prepare('select json from metadata').get().json)
    const tag='tags:'+companyKey(source.name)
    if(meta.seal!==base.manifest.hash||meta.total!==base.manifest.listed||
       db.prepare('select rowid from main.words where words match ? limit 1').get(tag)||
       db.prepare('select rowid from original.words where words match ? limit 1').get(tag))
      throw Error('Conflicting intake source')
    db.prepare('attach ? as brands').run(join(dir,'brands.sqlite'))
    db.exec('BEGIN')
    const preserve=db.prepare('insert into intake_cards values(?,?)')
    const add=indexCards(db,meta)
    const refs=db.prepare('insert into posting(rowid,ref) values (?,?)')
    const logos=db.prepare('insert into brands.logos values(?,?,?,?,null)')
    // The closed indexes handle cross-edition conflicts. Unique constraints
    // catch duplicates in this transaction and the rest of the supplement.
    const duplicate=db.prepare('select rowid from original.card where url=? limit 1')
    const registered=db.prepare('select rowid from original.posting where ref=? limit 1')
    const before=meta.total
    for(const card of reading.cards){
      if(card.listing.state!=='listed'||!/^jc_[a-f0-9]{24}$/.test(card.id)||card.employer.name!==source.name||
         duplicate.get(card.url))throw Error('Conflicting or unavailable posting')
      const ref=Buffer.from(card.id.slice(3),'hex')
      if(registered.get(ref))throw Error('Posting already indexed')
      const row=add(card)
      preserve.run(card.id,JSON.stringify(card))
      if(refs.run(row,ref).lastInsertRowid!==row)throw Error('Posting order changed')
      // The private profile lives in the presentation layer. Keep its
      // board key separate from the public, reviewed identity register.
      logos.run(row,source.brandKey,source.key,source.name)
    }
    meta.seal=hash
    // Duplicate URLs are rejected before insertion, including duplicates in
    // this same transaction. The count from finalize.mjs remains exact.
    if(Number.isSafeInteger(meta.unique))meta.unique+=source.n
    meta.boards++
    db.prepare('update metadata set json=?').run(JSON.stringify(meta))
    db.prepare('update brands.edition set id=?').run(id)
    const places=db.prepare('select c.rowid,location,geo from card c join facts f on c.rowid=f.rowid where c.rowid>?')
    places.setReturnArrays(true)
    const rows=places.all(before)
    if(rows.length!==source.n)throw Error('Incomplete private projection')
    db.exec('COMMIT')
    return {rows,meta}
  }finally{db.close()}
}

async function citiesAt(dir,primary,prior,rows,signal,geocode){
  const points=await geocode(rows,signal)
  const db=new DatabaseSync(join(dir,'cities.sqlite'))
  try{
    db.prepare('attach ? as original').run(readOnly(primary.cities))
    const known=db.prepare('select * from original.places where id=?')
    const place=db.prepare('insert or ignore into places values(?,?,?,?,?,?)')
    const link=db.prepare('insert into links values(?,?)')
    const cards=new Map(rows.map(([id,,geo])=>[id,geo.split(' ')]))
    db.exec('BEGIN')
    for(const [card,id,country,name,region,lat,lon] of points){
      if(!cards.get(card)?.includes(country)||!Number.isSafeInteger(id)||!name||
         !Number.isFinite(lat)||!Number.isFinite(lon))throw Error('Unconfirmed city match')
      const canonical=known.get(id)
      if(canonical&&canonical.country!==country)throw Error('City changed country')
      if(canonical)place.run(id,country,canonical.name,canonical.region,canonical.lat,canonical.lon)
      else place.run(id,country,name,region,lat,lon)
      link.run(card,id)
    }
    db.exec('COMMIT')
    // Resolve collisions against every existing URL, store only additions.
    db.prepare('attach ? as brands').run(readOnly(primary.brands))
    const reserved=db.prepare('select slug from brands.companies').all().map(row=>row.slug)
    const names=new Map(JSON.parse(readFileSync(primary.slugs)))
    const previous=prior?JSON.parse(readFileSync(prior.slugs)):[]
    const slugs=marketSlugs(db,[...names,...previous],reserved)
    const extra=[...slugs].filter(([id])=>!names.has(id))
    await writeFile(join(dir,'slugs.json'),JSON.stringify(extra),{flag:'wx'})
  }finally{db.close()}
}

export async function makeSnapshot({root,base,reading,signal,geocode=locate,replaces}){
  const old=base.manifest
  if(!old||resolve(root)===resolve(editions)||!reading.cards.length||reading.cards.length>500)
    throw Error('Expected a separate intake directory and a complete reading')
  const primary=base.primary??base
  const prior=base.supplement??(old.intake?base:null)
  if(prior&&(old.intake.format!==format||old.intake.base!==primary.id||old.intake.joined!==primary.manifest.hash))
    throw Error('A matching base is required to extend the private supplement')
  const sources=[...(old.intake?.sources||[]),asSource(reading)]
  // A refresh rebuilds only the small supplement. Its last structural
  // parent may be a staging prefix, while links belong to the edition
  // visitors actually saw. Bind the latter separately to this revision.
  if(replaces!==undefined&&(!/^[a-f0-9]{24}$/.test(replaces)||replaces===primary.id))
    throw Error('Expected the supplement being refreshed')
  const change=replaces?{replaces}:{}
  const hash=sha(JSON.stringify([format,projection,old.hash,sources.at(-1),reading.cards,...Object.values(change)]))
  const id=sha(JSON.stringify([hash,base.id])).slice(0,24)
  const target=join(root,id)
  signal?.throwIfAborted()
  if(prior)await verifySupplement(prior,signal)
  // A crash between sealing and activating can leave a completed tree.
  // Resume it only when every byte still matches the expected revision.
  if(existsSync(target)){
    const saved=edition(id,root+'/')
    if(saved.manifest.hash!==hash||saved.manifest.intake?.previous!==base.id||saved.manifest.intake.replaces!==replaces)throw Error('Unexpected supplement')
    await verifySupplement(saved,signal)
    return {...saved,primary}
  }
  await mkdir(root,{recursive:true,mode:0o700})
  const dir=await mkdtemp(join(root,'.building-'))
  try{
    if(prior)for(const key of indexes)await copyFile(prior[key],join(dir,key+'.sqlite'),clone)
    else initialize(dir,primary)
    signal?.throwIfAborted()
    const {rows,meta}=append(dir,base,primary,reading,id,hash)
    await citiesAt(dir,primary,prior,rows,signal,geocode)
    const files={}
    for(const key of indexes)files[key]=await checksum(join(dir,key+'.sqlite'),signal)
    const manifest={schema:1,id,hash,files,built:old.built,listed:meta.total,boards:meta.boards,
      slugs:sha(readFileSync(join(dir,'slugs.json'))),
      intake:{format,base:primary.id,joined:primary.manifest.hash,previous:base.id,sources,...change}}
    await writeFile(join(dir,'manifest.json'),JSON.stringify(manifest),{flag:'wx'})
    signal?.throwIfAborted()
    await rename(dir,target)
    return {...edition(id,root+'/'),primary}
  }finally{await rm(dir,{recursive:true,force:true})}
}
