import {realpathSync,statSync} from 'node:fs'
import {isAbsolute} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {pathToFileURL} from 'node:url'

function header(db,size){
  const {page_count}=db.prepare('PRAGMA page_count').get()
  const {page_size}=db.prepare('PRAGMA page_size').get()
  if(page_count*page_size!==size)throw Error()
  for(const name of ['card','metadata'])
    if(db.prepare(`PRAGMA main.table_list(${name})`).get()?.type!=='table')throw Error()
  const expected=['title','company','location','url','posted']
  const fields=db.prepare('PRAGMA main.table_xinfo(card)').all()
  if(fields.length!==expected.length||!fields.every(field=>
    !field.hidden&&expected.includes(field.name.toLowerCase())))throw Error()
  const [row,duplicate]=db.prepare('SELECT json FROM main.metadata LIMIT 2').all()
  if(!row||duplicate||typeof row.json!=='string')throw Error()
  const meta=JSON.parse(row.json)
  if(!Number.isSafeInteger(meta?.total)||meta.total<0)throw Error()
  // A covering index can remain readable when the card table is damaged.
  if(db.prepare("PRAGMA main.quick_check('card')").get()?.quick_check!=='ok')throw Error()
  return meta
}

// build.mjs feeds card through listedCards, so each stored row is current.
// Group the unmodified key to stream the covering by_url index. Only the
// outer aggregate crosses into JS, even when every URL differs.
const overlap=`WITH groups AS (
  SELECT count(*) AS n,typeof(url) AS kind,url IS NOT NULL AND url COLLATE BINARY<>'' AS present
  FROM main.card GROUP BY url COLLATE BINARY
)
SELECT coalesce(sum(n),0) AS listed,
  coalesce(sum(n) FILTER (WHERE NOT present),0) AS missing,
  count(*) FILTER (WHERE present) AS "unique",
  count(*) FILTER (WHERE present AND n>1) AS shared,
  coalesce(sum(n-1) FILTER (WHERE present),0) AS extra,
  coalesce(max(n) FILTER (WHERE present),0) AS max,
  count(*) FILTER (WHERE kind='text') AS distinctText,
  count(*) FILTER (WHERE kind NOT IN ('text','null')) AS invalid
FROM groups`

export function listingOverlap(file){
  try{
    if(typeof file!=='string'||!isAbsolute(file)||file.includes('\0'))throw Error()
    const path=realpathSync(file),stat=statSync(path)
    // Immutable mode avoids creating WAL sidecars but ignores pending frames.
    if(!stat.isFile()||['-wal','-journal'].some(s=>statSync(path+s,{throwIfNoEntry:false})?.size))
      throw Error()
    const db=new DatabaseSync(pathToFileURL(path).href+'?mode=ro&immutable=1',{readOnly:true})
    try{
      // Older catalogs lack by_url. Allow SQLite to spill their grouping
      // to temporary storage without building a persistent index.
      db.exec('PRAGMA trusted_schema=OFF; PRAGMA temp_store=FILE; PRAGMA query_only=ON; BEGIN')
      const meta=header(db,stat.size)
      const {listed,missing,unique,shared,extra,max,distinctText,invalid}=db.prepare(overlap).get()
      // finalize.mjs counts an empty string once in COUNT(DISTINCT url).
      if(invalid||listed!==meta.total||listed!==missing+unique+extra||
         meta.unique!==undefined&&meta.unique!==distinctText)throw Error()
      return {listed,missing,unique,shared,extra,max}
    }finally{db.close()}
  }catch{
    // SQLite, filesystem and JSON errors may contain private data or paths.
    const failure=Error('Unable to audit listing overlap')
    failure.stack=failure.toString()
    throw failure
  }
}
