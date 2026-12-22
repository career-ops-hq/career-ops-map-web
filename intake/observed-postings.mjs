import {realpathSync,statSync} from 'node:fs'
import {isAbsolute} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {pathToFileURL} from 'node:url'

function cohort(refs){
  if(!Array.isArray(refs))throw Error()
  const size=refs.length
  if(!Number.isSafeInteger(size)||size<0||size>250000)throw Error()
  const keys=new Array(size)
  for(let i=0;i<keys.length;i++){
    const ref=refs[i]
    if(!Object.hasOwn(refs,i)||typeof ref!=='string'||ref.length!==27||!/^jc_[0-9a-f]{24}$/.test(ref))
      throw Error()
    keys[i]=ref
  }
  // Fixed-width lowercase hex has the same order as the binary index. A
  // private sorted copy keeps nearby probes together without changing input.
  keys.sort()
  for(let i=1;i<keys.length;i++)if(keys[i-1]===keys[i])throw Error()
  return keys
}

function catalogURI(path){
  if(typeof path!=='string'||!isAbsolute(path)||path.includes('\0'))throw Error()
  const file=realpathSync(path)
  if(!statSync(file).isFile())throw Error()
  // As in the full-edition comparison, avoid creating WAL sidecars on an
  // idle file without ignoring committed frames when a journal exists.
  const journal=['-wal','-journal'].some(suffix=>statSync(file+suffix,{throwIfNoEntry:false})?.size)
  return pathToFileURL(file).href+'?mode=ro&'+(journal?'readonly_shm=1':'immutable=1')
}

function checkIndex(db,schema){
  if(db.prepare(`PRAGMA ${schema}.table_list(posting)`).get()?.type!=='table')throw Error()
  const ref=db.prepare(`PRAGMA ${schema}.table_xinfo(posting)`).all().find(c=>c.name.toLowerCase()==='ref')
  if(ref?.type.toUpperCase()!=='BLOB'||ref.hidden!==0)throw Error()
  // A composite or partial constraint cannot establish uniqueness of ref.
  // Bind the index name so both named and implicit UNIQUE indexes work.
  const columns=db.prepare('SELECT cid FROM pragma_index_info(?,?)')
  const indexes=db.prepare(`PRAGMA ${schema}.index_list(posting)`).all()
  if(!indexes.some(index=>{
    if(!index.unique||index.partial)return false
    const keys=columns.all(index.name,schema)
    return keys.length===1&&keys[0].cid===ref.cid
  }))throw Error()
}

const lookup=`SELECT
  (SELECT count(*) FROM main.posting WHERE ref=:key) AS b,
  (SELECT count(*) FROM middle.posting WHERE ref=:key) AS g,
  (SELECT count(*) FROM later.posting WHERE ref=:key) AS a`

function compare(db,keys){
  for(const schema of ['main','middle','later'])checkIndex(db,schema)
  // A declared index may have an incompatible collation. Verify all three
  // equality probes before any hit or miss could trigger a catalog scan.
  const plan=db.prepare('EXPLAIN QUERY PLAN '+lookup).all({key:Buffer.alloc(12)})
  if(plan.filter(row=>/^SEARCH .* \(ref=\?\)$/is.test(row.detail)).length!==3)throw Error()
  const statement=db.prepare(lookup)
  const counts={beforeOnly:0,gapOnly:0,afterOnly:0,beforeGap:0,gapAfter:0,returned:0,allThree:0,none:0}
  // The bits are before, gap and after, from most to least significant.
  const classes=['none','afterOnly','gapOnly','gapAfter','beforeOnly','returned','beforeGap','allThree']
  for(const ref of keys){
    const {b,g,a}=statement.get({key:Buffer.from(ref.slice(3),'hex')})
    if(b>1||g>1||a>1)throw Error()
    counts[classes[4*b+2*g+a]]++
  }
  return counts
}

export function compareObservedPostings(options){
  try{
    const keys=cohort(options.refs)
    const [before,gap,after]=[options.before,options.gap,options.after].map(catalogURI)
    const db=new DatabaseSync(before,{readOnly:true})
    try{
      db.exec('PRAGMA trusted_schema=OFF; PRAGMA temp_store=MEMORY; PRAGMA automatic_index=OFF; PRAGMA query_only=ON')
      db.prepare('ATTACH ? AS middle').run(gap)
      db.prepare('ATTACH ? AS later').run(after)
      db.exec('BEGIN')
      return compare(db,keys)
    }finally{db.close()}
  }catch{
    // Neither SQLite diagnostics nor caller-supplied values belong in a report.
    const failure=Error('Unable to compare observed postings')
    failure.stack=failure.toString()
    throw failure
  }
}
