// Read-only operator check. Confirm the Map rows, replay each source and
// reopen the durable batch via the registry's MCP app. No network access,
// browser history, tokens or writing to the official registry required.
import assert from 'node:assert/strict'
import {maxPublishedBoards} from './publication-capacity.mjs'
import {DatabaseSync} from 'node:sqlite'
import {readFileSync} from 'node:fs'
import {join,resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import {edition} from '../map-edition.mjs'
import {verifiedDelivery} from './consumer.mjs'
import {companyKey} from '../filters.mjs'
import {localMcp} from './mcp.mjs'
import {markStyle} from './brand.mjs'
import {kitReader} from './company-kit.mjs'
import {sha} from '../catalog-source.mjs'

// Count fields that survive the same validation as the public profile.
// A database row, an initials tile and a sampled color are all useful,
// but none should inflate the number of complete provider kits.
export function profileCoverage(inbox,sources){
  const read=kitReader(inbox)
  const totals={complete:0,icons:0,wordmarks:0,banners:0,palettes:0,sampled:0,bios:0,linkedin:0}
  for(const source of sources){
    const {card,fields}=read(source,kind=>kind)
    const parts={icons:fields.logo==='logo.webp',wordmarks:!!card.brand.mark,banners:!!fields.banner,
      palettes:fields.colors.length>0&&!fields.derived,bios:!!fields.bio,linkedin:!!fields.linkedin}
    for(const [key,present] of Object.entries(parts))if(present)totals[key]++
    if(fields.derived)totals.sampled++
    if(Object.values(parts).every(Boolean))totals.complete++
  }
  return totals
}

export async function checkIntake({directory,registryRoot,verify}){
  if(!directory)throw Error('Missing private company directory')
  const dir=resolve(directory)
  const {id,base}=JSON.parse(readFileSync(join(dir,'trial.json')))
  const active=edition(id,join(dir,'editions')+'/')
  const {intake,listed,hash}=active.manifest
  assert.equal(intake.base,base)
  assert.ok(intake.sources.length>0&&intake.sources.length<=maxPublishedBoards)
  const original=edition(base)
  assert.equal(original.manifest.hash,intake.joined)
  let delivery={}
  if(intake.format){
    const {supplementBytes,receipt}=await verifiedDelivery({directory:dir,registryRoot,primary:original,part:active})
    delivery={supplementBytes,handoff:receipt.postings,suggestions:receipt.sources,textTasks:receipt.postings}
  }
  const confirm=verify??await localMcp(registryRoot)
  const db=new DatabaseSync(active.catalog,{readOnly:true})
  const attach=(file,schema)=>db.prepare('ATTACH ? AS '+schema).run(pathToFileURL(file).href+'?mode=ro')
  try{
    attach(original.catalog,'original')
    attach(active.brands,'brands')
    attach(active.cities,'cities')
    attach(join(dir,'inbox.sqlite'),'inbox')
    const info=JSON.parse(db.prepare('SELECT json FROM metadata').get().json)
    const old=JSON.parse(db.prepare('SELECT json FROM original.metadata').get().json)
    assert.equal(info.seal,hash)
    assert.equal(info.total,listed)
    assert.equal(info.boards,old.boards+intake.sources.length)
    assert.equal(db.prepare('SELECT id FROM brands.edition').get().id,id)
    const rows=db.prepare('SELECT card FROM intake_cards ORDER BY ref').all().map(row=>JSON.parse(row.card))
    assert.equal(rows.length,listed-old.total)
    if(Number.isSafeInteger(old.unique))assert.equal(info.unique,old.unique+rows.length)
    const byId=db.prepare('SELECT c.rowid,c.title,c.company,c.url,c.location,l.domain,l.identity '+
      'FROM posting p JOIN card c ON c.rowid=p.rowid JOIN brands.logos l ON l.card=p.rowid WHERE p.ref=?')
    const exact=db.prepare('SELECT count(*) n FROM words WHERE words MATCH ?')
    const mark=db.prepare('SELECT bytes FROM inbox.mark WHERE domain=?')
    const checked=new Set()
    let logos=0
    for(const source of intake.sources){
      const cards=rows.filter(c=>c.employer.name===source.name)
      assert.equal(cards.length,source.n)
      assert.equal(source.brandKey,'board:'+sha(source.url))
      assert.equal(exact.get('tags:'+companyKey(source.name)).n,source.n)
      assert.equal(await confirm({key:source.key,cards}),source.n)
      for(const card of cards){
        const row=byId.get(Buffer.from(card.id.slice(3),'hex'))
        assert.ok(row?.rowid>old.total&&!checked.has(row.rowid))
        assert.equal(row.url,card.url)
        assert.equal(row.title,card.title)
        assert.equal(row.company,card.employer.name)
        assert.equal(row.location,card.locations.join(' · '))
        assert.equal(row.domain,source.brandKey)
        assert.equal(row.identity,null)
        checked.add(row.rowid)
      }
      const tile=mark.get(source.brandKey)
      if(tile){
        assert.ok(markStyle(Buffer.from(tile.bytes)))
        logos++
      }
    }
    assert.equal(checked.size,rows.length)
    const located=db.prepare('SELECT count(DISTINCT card) n FROM cities.links WHERE card>?').get(old.total).n
    const reservations=db.prepare('SELECT count(*) n FROM inbox.spend').get().n
    const hasKits=db.prepare("SELECT 1 FROM inbox.sqlite_master WHERE type='table' AND name='kit'").get()
    const searchReservations=db.prepare("SELECT 1 FROM inbox.sqlite_master WHERE type='table' AND name='brand_search'").get()?
      db.prepare('SELECT count(*) n FROM inbox.brand_search').get().n:0
    const kitReservations=hasKits?db.prepare('SELECT count(*) n FROM inbox.kit_spend').get().n:0
    const boardMarks=db.prepare("SELECT 1 FROM inbox.sqlite_master WHERE type='table' AND name='board_mark'").get()?
      db.prepare('SELECT count(*) n FROM inbox.board_mark WHERE board IN (SELECT DISTINCT domain FROM brands.logos)').get().n:0
    const kits=hasKits?db.prepare('SELECT count(*) n FROM inbox.kit WHERE board IN (SELECT DISTINCT domain FROM brands.logos)').get().n:0
    const inbox=new DatabaseSync(join(dir,'inbox.sqlite'),{readOnly:true})
    try{
      inbox.exec('BEGIN')
      const profiles=profileCoverage(inbox,intake.sources)
      return {edition:id,employers:intake.sources.length,map:rows.length,mcp:checked.size,located,logos,
        reservations,kits,kitReservations,searchReservations,boardMarks,profiles,...delivery}
    }finally{inbox.close()}
  }finally{db.close()}
}

if(import.meta.main)console.log(await checkIntake({
  directory:process.env.MAP_INTAKE_DIR,registryRoot:process.env.MAP_REGISTRY_ROOT
}))
