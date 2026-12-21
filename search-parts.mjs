// The standard origin has one sealed edition. A private rehearsal may pin a
// second read-only index of additions. Keep the two connections independent:
// FTS, per-city covering indexes and company identities stay index-backed.
// A connection belongs to exactly one process/worker and one immutable pair.
import {DatabaseSync} from 'node:sqlite'
import {createHash} from 'node:crypto'
import {pathToFileURL} from 'node:url'

const extras=new WeakMap()
const uri=file=>pathToFileURL(file).href+'?mode=ro'
const metadata=db=>JSON.parse(db.prepare('select json from metadata').get().json)
const versionOf=edition=>Date.parse(edition.built).toString(36)+'-'+edition.version

// A community profile is scoped to one admitted ATS tenant. It is not
// a verified company identity and does not inherit anything by display
// name. A change to another tenant gets a different shareable profile.
export function boardId(source){
  const key=createHash('sha256').update(source.url).digest('hex')
  if(source.brandKey!=='board:'+key)throw Error('Different company board')
  return key.slice(0,20)
}

function boardProfiles(extra,edition){
  // Join the small set of new rows to a private, in-memory index. An
  // older supplement works without rewriting its signed-off SQLite
  // files. Existing @org queries can use the same covering index shape.
  extra.prepare('attach ? as sealed').run(uri(edition.supplement.brands))
  if(extra.prepare('select id from sealed.edition').get()?.id!==edition.id)
    throw Error('Supplement company edition mismatch')
  extra.exec("ATTACH 'file::memory:?mode=memory' AS brands; CREATE TABLE brands.logos("+
    "card INTEGER PRIMARY KEY, domain TEXT, board TEXT, label TEXT, identity TEXT NOT NULL);"+
    "CREATE INDEX brands.org ON logos(identity)")
  const add=extra.prepare('INSERT INTO brands.logos SELECT card, domain, board, label, ? '+
    'FROM sealed.logos WHERE domain=? AND label=? AND identity IS NULL')
  const companies=new Map()
  for(const source of edition.manifest.intake.sources){
    const id=boardId(source)
    if(companies.has(id)||!source.n||add.run(id,source.brandKey,source.name).changes!==source.n)
      throw Error('Inconsistent company profile')
    companies.set(id,{id,name:source.name})
  }
  return companies
}

export function openParts(db,edition){
  const first=metadata(db)
  const {primary,supplement}=edition
  if(first.built!==edition.built)throw Error('Catalog edition mismatch')
  if(!supplement)return first
  const extra=new DatabaseSync(supplement.catalog,{readOnly:true})
  try{
    const next=metadata(extra)
    const range=extra.prepare('select min(rowid) lo,max(rowid) hi,count(*) n from card').get()
    if(first.seal!==primary.manifest.hash||first.total!==primary.manifest.listed||
       next.seal!==edition.manifest.hash||next.built!==first.built||next.total!==edition.manifest.listed||
       range.lo!==first.total+1||range.hi!==next.total||range.n!==next.total-first.total)
      throw Error('Mismatched or non-contiguous additions')
    // Only the pinned additions can advance the query clock. The partial
    // by_seen index also handles a replacement whose newest row disappeared.
    // Keep built for versioned links, the city dictionary and the seals.
    const {last}=extra.prepare('select max(seen) last from facts where seen is not null').get()
    if(last!==null&&(!Number.isInteger(last)||last<0||last>0xffffffff))throw Error('Invalid catalog timestamp')
    next.asOf=last!==null&&last*1000>Date.parse(first.built)?new Date(last*1000).toISOString():first.built
    const companies=boardProfiles(extra,edition)
    // Used only by the date-ordered global page. SQLite can merge these
    // sorted scans with a single LIMIT/OFFSET, even deep into pagination.
    db.prepare('attach ? as additions').run(uri(supplement.catalog))
    extras.set(db,{db:extra,companies,meta:{...first,version:versionOf(primary)}})
    return next
  }catch(error){
    extra.close()
    throw error
  }
}

export const supplemental=db=>extras.get(db)
export function partsOf(db){
  const extra=extras.get(db)
  return extra?[db,extra.db]:[db]
}

// A single-card read has exactly one owner. There is no fallback to another
// revision for a missing id. Preserve the native statement on ordinary maps.
export function byCard(db,sql){
  const primary=db.prepare(sql)
  const extra=extras.get(db)
  if(!extra)return primary
  const recent=extra.db.prepare(sql)
  const source=id=>id>extra.meta.total?recent:primary
  return {get:id=>source(id).get(id),all:id=>source(id).all(id)}
}
