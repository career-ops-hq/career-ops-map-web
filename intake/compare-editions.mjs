import {DatabaseSync} from 'node:sqlite'
import {pathToFileURL} from 'node:url'

class ComparisonError extends Error{}

const earlier={catalog:'main',cities:'oldCities',card:'oldCard'}
const later={catalog:'newCatalog',cities:'newCities',card:'newCard'}

function validate(db,{catalog,cities}){
  // Group on the covering reference index. Check the entire edition, including
  // postings that have no links or no counterpart in the other catalog.
  const invalid=db.prepare(`SELECT 1 FROM ${catalog}.posting GROUP BY ref
    HAVING typeof(ref)<>'blob' OR length(ref)<>12 OR count(*)<>1 LIMIT 1`).get()
  if(invalid)throw new ComparisonError('Invalid or duplicate posting reference')
  // Walk the links in card order to keep posting lookups local. Numeric IDs
  // may be stored as REAL in untyped tables; text would compare inconsistently.
  const orphan=db.prepare(`SELECT 1 FROM ${cities}.links l
    LEFT JOIN ${catalog}.posting p ON p.rowid=l.card
    LEFT JOIN ${cities}.places c ON c.id=l.city
    WHERE p.rowid IS NULL OR c.id IS NULL
      OR typeof(l.card) NOT IN ('integer','real') OR typeof(l.city) NOT IN ('integer','real')
    ORDER BY l.card LIMIT 1`).get()
  if(orphan)throw new ComparisonError('Invalid or orphaned city link')
  return db.prepare(`SELECT count(*) AS total FROM ${catalog}.posting`).get().total
}

function difference(db,source,target,limit){
  // Drive both lookups from the matched cards. Unary + removes the operand's
  // affinity so even untyped links can use their (card,city) index.
  const rows=db.prepare(`WITH changes AS (
    SELECT l.city,count(DISTINCT l.card) AS n
    FROM temp.paired p
    CROSS JOIN ${source.cities}.links l ON l.card=+p.${source.card}
    LEFT JOIN ${target.cities}.links r ON r.card=+p.${target.card} AND r.city=+l.city
    WHERE r.card IS NULL GROUP BY l.city
  ), leaders AS (
    SELECT city,n,sum(n) OVER () AS total FROM changes ORDER BY n DESC,city LIMIT ?
  )
  SELECT d.city,c.name,c.country,d.n AS count,d.total
  FROM leaders d JOIN ${source.cities}.places c ON c.id=d.city
  ORDER BY d.n DESC,d.city`).all(Math.max(1,limit))
  // The window counts every city before limiting the label lookups. Keep
  // one row for that total when the caller requests an empty ranking.
  const top=limit?rows.map(({city,name,country,count})=>({city,name,country,count})):[]
  return {total:rows[0]?.total??0,top}
}

export function compareEditions(before,after,{limit=20}={}){
  if(!Number.isSafeInteger(limit)||limit<0)throw new RangeError('Expected a non-negative integer limit')
  let db
  try{
    db=new DatabaseSync(before.catalog,{readOnly:true})
    db.exec('PRAGMA trusted_schema=OFF; PRAGMA temp_store=FILE')
    for(const [schema,path] of [[earlier.cities,before.cities],[later.catalog,after.catalog],[later.cities,after.cities]])
      db.prepare('ATTACH ? AS '+schema).run(pathToFileURL(path).href+'?mode=ro')
    db.exec('BEGIN')
    const previous=validate(db,earlier)
    const current=validate(db,later)
    // Cross editions once by stable identity. Only the two local row numbers
    // need to survive in SQLite's file-backed scratch space for both directions.
    db.exec(`CREATE TEMP TABLE paired(oldCard INTEGER PRIMARY KEY,newCard INTEGER NOT NULL);
      INSERT INTO temp.paired(oldCard,newCard)
      SELECT b.rowid,a.rowid FROM main.posting b JOIN newCatalog.posting a ON a.ref=b.ref`)
    // Statement.run() would also convert the last 64-bit rowid to a JS number.
    const same=db.prepare('SELECT changes() AS same').get().same
    db.exec('PRAGMA query_only=ON')
    const lost=difference(db,earlier,later,limit)
    const gained=difference(db,later,earlier,limit)
    return {before:previous,after:current,same,added:current-same,removed:previous-same,
      coverage:{lost:lost.total,gained:gained.total,topLost:lost.top,topGained:gained.top}}
  }catch(error){
    // Keep SQLite diagnostics, paths and source data out of the review.
    const failure=error instanceof ComparisonError?error:Error('Unable to compare editions')
    failure.stack=failure.toString()
    throw failure
  }finally{db?.close()}
}
