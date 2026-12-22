import {isProxy} from 'node:util/types'

// The scalar seek yields one row even across an empty tail. SQLite's lazy
// CASE keeps the entire count behind the first occupied sequence check.
// NOT INDEXED leaves the INTEGER PRIMARY KEY available for both ranges
// and prevents a secondary index on listed from scanning other windows.
const sql=`WITH head AS (
  SELECT (
    SELECT seq FROM postings NOT INDEXED
    WHERE seq > CAST(? AS INTEGER) AND seq <= CAST(? AS INTEGER)
    ORDER BY seq LIMIT 1
  ) AS seq
)
SELECT seq,
       CASE WHEN seq = CAST(? AS INTEGER) THEN (
         SELECT count(*) FROM postings AS p NOT INDEXED
         WHERE p.seq > CAST(? AS INTEGER) AND p.seq <= CAST(? AS INTEGER)
           AND p.listed = 1 AND EXISTS (
             SELECT 1 FROM sources AS src INDEXED BY sources_key
             WHERE src.version = ? AND src.source_key = p.source_key
           )
       ) END AS n
FROM head`

function hasFields(value,names){
  if(!value||typeof value!=='object'||isProxy(value)||Array.isArray(value))return false
  return names.every(name=>{
    const field=Object.getOwnPropertyDescriptor(value,name)
    return field&&Object.hasOwn(field,'value')
  })
}

function validWindow(range){
  if(!hasFields(range,['after','first','end','ceiling','version']))return false
  const {after,first,end,ceiling,version}=range
  // Compare offsets to avoid overflowing first + 49,999 near MAX_SAFE_INTEGER.
  return [after,first,end,ceiling].every(Number.isSafeInteger)&&
    0<=after&&after<first&&first<=end&&end<=ceiling&&
    end-first===Math.min(49_999,ceiling-first)&&
    typeof version==='string'&&/^[a-f0-9]{64}$/.test(version)
}

/** Bind one read. The caller owns the snapshot, request budget and retries. */
export function rangeProof(range){
  if(!validWindow(range))throw TypeError('Invalid range proof window')
  const {after,first,end,ceiling,version}=range
  return {sql,params:[after,ceiling,first,first-1,end,version]}
}

/** Only an exact, matched result can establish a count, including zero. */
export function validRangeProof(row,range){
  if(!validWindow(range)||!hasFields(row,['seq','n'])||Reflect.ownKeys(row).length!==2)return null
  const {seq,n}=row
  return seq===range.first&&Number.isSafeInteger(n)&&n>=0&&n<=range.end-range.first+1?n:null
}
