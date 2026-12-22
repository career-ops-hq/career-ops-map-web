// Compare one already verified Map layer with public cards. The stable
// reference selects the posting. Row numbers only link tables in this file.
import {DatabaseSync} from 'node:sqlite'

class ProjectionError extends Error{}
const text=value=>typeof value==='string'&&value.trim().length>0

// Keep a posting with a missing card visible as broken evidence, including
// when checking withdrawals. Never turn a duplicate into a first match.
const lookup=`SELECT p.ref,c.title,c.company,c.location,c.url,c.posted
  FROM posting p LEFT JOIN card c ON c.rowid=p.rowid
  WHERE p.ref=? LIMIT 2`

function prepare(db){
  const statement=db.prepare(lookup)
  // The base has by_ref and a supplement has an automatic unique index.
  // Check the actual access paths before even an absent reference can
  // cause a full scan. A text key would miss every binary reference.
  const plan=db.prepare('EXPLAIN QUERY PLAN '+lookup).all(Buffer.alloc(12))
  if(statement.columns()[0].type!=='BLOB'||plan.length!==2||
     !/^SEARCH p USING (?:COVERING )?INDEX .* \(ref=\?\)/i.test(plan[0].detail)||
     !/^SEARCH c USING INTEGER PRIMARY KEY /.test(plan[1].detail))
    throw new ProjectionError('Incompatible Map projection or missing reference index')
  return statement
}

// Mirror indexCards without applying search normalization, reordering
// locations or substituting the collection clock for the publication date.
function projected(card){
  const company=card?.employer?.name??'',locations=card?.locations??[],posted=card?.posted_on??null
  if(card?.listing?.state!=='listed'||!text(card.title)||!text(card.url)||
     card.employer!=null&&(typeof card.employer!=='object'||Array.isArray(card.employer))||
     typeof company!=='string'||!Array.isArray(locations)||!Array.from(locations).every(text)||
     posted!==null&&!text(posted))throw new ProjectionError('Expected a listed public card')
  return {title:card.title,company,location:locations.join(' · '),url:card.url,posted}
}

function compare(db,cards,removed,signal){
  const statement=prepare(db),seen=new Set()
  const counts={same:0,changed:0,missing:0,absent:0,stale:0}
  function find(id){
    if(typeof id!=='string'||!/^jc_[a-f0-9]{24}$/.test(id)||seen.has(id))
      throw new ProjectionError('Invalid or repeated posting reference')
    seen.add(id)
    const ref=Buffer.from(id.slice(3),'hex')
    const [row,duplicate]=statement.all(ref)
    if(!row)return
    if(duplicate||!ref.equals(row.ref)||!text(row.title)||!text(row.url)||
       typeof row.company!=='string'||typeof row.location!=='string'||row.posted!==null&&!text(row.posted))
      throw new ProjectionError('Inconsistent Map posting')
    return row
  }
  for(const card of cards){
    signal?.throwIfAborted()
    const expected=projected(card)
    const row=find(card.id)
    if(!row)counts.missing++
    else if(row.title===expected.title&&row.company===expected.company&&row.location===expected.location&&
      row.url===expected.url&&row.posted===expected.posted)counts.same++
    else counts.changed++
  }
  for(const id of removed){
    signal?.throwIfAborted()
    if(find(id))counts.stale++
    else counts.absent++
  }
  signal?.throwIfAborted()
  return counts
}

export function mapProjection(options){
  let signal
  try{
    const {catalog,cards,removed=[]}=options??{}
    signal=options?.signal
    signal?.throwIfAborted()
    if(!text(catalog)||catalog.includes('\0')||!Array.isArray(cards)||!Array.isArray(removed))
      throw new ProjectionError('Expected a Map catalog, listed cards and removed references')
    const db=new DatabaseSync(catalog,{readOnly:true})
    try{
      // Pin the schema check and all lookups to one read snapshot.
      db.exec('BEGIN')
      return compare(db,cards,removed,signal)
    }finally{db.close()}
  }catch(error){
    // Keep diagnostics, local stack paths and caller-supplied abort reasons
    // out of the operator's report, even if it prints the entire error.
    const failure=signal?.aborted||error?.name==='AbortError'?new DOMException('Map projection aborted','AbortError'):
      error instanceof ProjectionError?error:Error('Unable to read Map projection')
    failure.stack=failure.toString()
    throw failure
  }
}
