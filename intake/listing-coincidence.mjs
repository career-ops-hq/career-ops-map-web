import {realpathSync,statSync} from 'node:fs'
import {isAbsolute} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {pathToFileURL} from 'node:url'
import {listingOverlap} from './listing-overlap.mjs'

// Keep both 64-bit row numbers in SQLite. The by_url index can identify
// pairs before the two rowid lookups fetch any company, title or location.
// A NULL class for a malformed detail will fail the conservation check.
const classify=`WITH paired AS (
  SELECT min(rowid) AS lo,max(rowid) AS hi
  FROM main.card WHERE url COLLATE BINARY<>''
  GROUP BY url COLLATE BINARY HAVING count(*)=2
), classified AS (
  SELECT CASE
    WHEN nullif(a.company COLLATE BINARY,'') IS NULL OR nullif(b.company COLLATE BINARY,'') IS NULL
      OR nullif(a.title COLLATE BINARY,'') IS NULL OR nullif(b.title COLLATE BINARY,'') IS NULL
      OR nullif(a.location COLLATE BINARY,'') IS NULL OR nullif(b.location COLLATE BINARY,'') IS NULL THEN 'missingDetails'
    WHEN typeof(a.company)<>'text' OR typeof(b.company)<>'text'
      OR typeof(a.title)<>'text' OR typeof(b.title)<>'text'
      OR typeof(a.location)<>'text' OR typeof(b.location)<>'text' THEN NULL
    WHEN a.company COLLATE BINARY<>b.company THEN 'otherCompany'
    WHEN a.title COLLATE BINARY<>b.title THEN 'otherTitle'
    WHEN a.location COLLATE BINARY<>b.location THEN 'otherPlace'
    ELSE 'sameDetails'
  END AS kind
  FROM paired p
  JOIN main.card a ON a.rowid=p.lo
  JOIN main.card b ON b.rowid=p.hi
  WHERE a.url COLLATE BINARY=b.url AND a.url COLLATE BINARY<>''
  LIMIT ?
)
SELECT count(*) AS pairs,
  count(*) FILTER (WHERE kind='sameDetails') AS sameDetails,
  count(*) FILTER (WHERE kind='otherPlace') AS otherPlace,
  count(*) FILTER (WHERE kind='otherTitle') AS otherTitle,
  count(*) FILTER (WHERE kind='otherCompany') AS otherCompany,
  count(*) FILTER (WHERE kind='missingDetails') AS missingDetails
FROM classified`

function compare(path,shared){
  if(!shared)return {pairs:0,sameDetails:0,otherPlace:0,otherTitle:0,otherCompany:0,missingDetails:0}
  const db=new DatabaseSync(pathToFileURL(path).href+'?mode=ro&immutable=1',{readOnly:true})
  try{
    db.exec('PRAGMA trusted_schema=OFF; PRAGMA temp_store=FILE; PRAGMA query_only=ON; BEGIN')
    // The limit keeps SQLite from repeating the CASE for each aggregate.
    // Allow one extra pair so a surplus cannot be silently truncated.
    return {...db.prepare(classify).get(shared+1)}
  }finally{db.close()}
}

// listingOverlap and compare open separate handles. Check the same closed
// snapshot after each read, even when a replacement has the same URL counts.
function checkSnapshot(file,before){
  const path=realpathSync(file),after=statSync(path,{bigint:true})
  if(['dev','ino','size','mtimeNs','ctimeNs'].some(key=>before[key]!==after[key])||
     ['-wal','-journal'].some(s=>statSync(path+s,{throwIfNoEntry:false})?.size))throw Error()
}

// Equal visible details can belong to distinct versions of a posting.
// These counts describe the pairs without deciding their identity.
export function listingCoincidence(file){
  try{
    if(typeof file!=='string'||!isAbsolute(file))throw Error()
    const path=realpathSync(file),before=statSync(path,{bigint:true})
    const {shared,extra,max}=listingOverlap(path)
    if(max>2||extra!==shared)throw Error()
    checkSnapshot(file,before)
    const result=compare(path,shared)
    if(shared)checkSnapshot(file,before)
    const {pairs,sameDetails,otherPlace,otherTitle,otherCompany,missingDetails}=result
    if(pairs!==shared||pairs!==sameDetails+otherPlace+otherTitle+otherCompany+missingDetails)throw Error()
    return result
  }catch{
    const failure=Error('Unable to audit listing coincidence')
    failure.stack=failure.toString()
    throw failure
  }
}
