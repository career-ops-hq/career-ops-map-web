import {realpathSync,statSync} from 'node:fs'
import {isAbsolute} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {pathToFileURL} from 'node:url'

class ComparisonError extends Error{}

function catalogURI(path){
  if(typeof path!=='string'||!isAbsolute(path)||path.includes('\0'))
    throw new ComparisonError('Expected absolute catalog paths')
  const file=realpathSync(path)
  if(!statSync(file).isFile())throw Error('Expected a regular file')
  // Even a read-only open can create WAL sidecars. Immutable mode avoids
  // this on closed files, but ignores committed frames in an existing WAL.
  const journal=['-wal','-journal'].some(suffix=>statSync(file+suffix,{throwIfNoEntry:false})?.size)
  return pathToFileURL(file).href+'?mode=ro&'+(journal?'readonly_shm=1':'immutable=1')
}

// Group in reference index order to validate the entire source, including
// unmatched keys, in the same pass that drives the indexed lookups.
function scan(db,source,counts,joins=''){
  if(db.prepare(`PRAGMA ${source}.table_list(posting)`).get()?.type!=='table')
    throw Error('Expected a posting table')
  const row=db.prepare(`SELECT count(*) FILTER (
      WHERE p.copies<>1 OR typeof(p.ref)<>'blob' OR length(p.ref)<>12
    ) AS invalid, ${counts}
    FROM (SELECT ref,count(*) AS copies FROM ${source}.posting GROUP BY ref) p
    ${joins}`).get()
  if(row.invalid)throw new ComparisonError('Invalid or duplicate posting reference')
  return row
}

function compare(db){
  // Validate each lookup table before joining it. Every left join then
  // preserves exactly one row per key and a null match means absence.
  const after=scan(db,'later','count(*) AS total')
  const gap=scan(db,'middle',`
    count(*) FILTER (WHERE a.ref IS NULL) AS withoutAfter,
    count(a.ref) AS withAfter`,
    'LEFT JOIN later.posting a ON a.ref=p.ref')
  const {beforeOnly,beforeGap,returned,allThree}=scan(db,'main',`
    count(*) FILTER (WHERE g.ref IS NULL AND a.ref IS NULL) AS beforeOnly,
    count(*) FILTER (WHERE g.ref IS NOT NULL AND a.ref IS NULL) AS beforeGap,
    count(*) FILTER (WHERE g.ref IS NULL AND a.ref IS NOT NULL) AS returned,
    count(*) FILTER (WHERE g.ref IS NOT NULL AND a.ref IS NOT NULL) AS allThree`,`
    LEFT JOIN middle.posting g ON g.ref=p.ref
    LEFT JOIN later.posting a ON a.ref=p.ref`)

  // Remove the overlaps already counted in the earlier snapshot.
  const gapOnly=gap.withoutAfter-beforeGap
  const gapAfter=gap.withAfter-allThree
  const afterOnly=after.total-gap.withAfter-returned
  return {beforeOnly,gapOnly,afterOnly,beforeGap,gapAfter,returned,allThree}
}

// Presence is relative to these three closed catalogs. It carries no
// publication date and says nothing about editions outside this window.
export function compareReturningPostings(options){
  let db
  try{
    const [before,gap,after]=[options?.before,options?.gap,options?.after].map(catalogURI)
    db=new DatabaseSync(before,{readOnly:true})
    db.exec('PRAGMA trusted_schema=OFF; PRAGMA temp_store=FILE; PRAGMA query_only=ON')
    db.prepare('ATTACH ? AS middle').run(gap)
    db.prepare('ATTACH ? AS later').run(after)
    db.exec('BEGIN')
    return compare(db)
  }catch(error){
    // SQLite errors and their stacks can expose private input paths.
    const failure=error instanceof ComparisonError?error:Error('Unable to compare posting catalogs')
    failure.stack=failure.toString()
    throw failure
  }finally{db?.close()}
}
