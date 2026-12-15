// Private, disposable projection for the map origin. SQLite stays authoritative
// for full text, identity and job details. Reading a handful of integers for a
// matching row is much cheaper than joining and sorting all of its locations
// on every map move. None of these arrays are published as browser assets.
import {createHash} from 'node:crypto'
import {mkdirSync,readFileSync} from 'node:fs'
import {endianness} from 'node:os'
import {atomic} from './artifacts.mjs'
import {cachePath} from './map-cache.mjs'
import {spellingIndex} from './filters.mjs'

const sha=bytes=>createHash('sha256').update(bytes).digest('hex')
// Changing tokenization or the literal matcher also invalidates the
// precomputed spellings. A catalog file itself is never rewritten here.
const format=createHash('sha256').update(readFileSync(new URL(import.meta.url)))
  .update(readFileSync(new URL('./filters.mjs',import.meta.url))).digest('hex')
const nullDay=2147483647
export const normalizedTitle=text=>text.normalize('NFD').toLowerCase().replace(/\p{M}/gu,'').replace(/[^\p{L}\p{N}]+/gu,' ').trim()

function intern(dictionary,value){
  let index=dictionary.get(value)
  if(index===undefined){
    index=dictionary.size
    dictionary.set(value,index)
  }
  return index
}

// A city or employer ordinal often fits in 16 bits. Pick the width after
// interning, so a larger future edition cannot silently wrap around.
function narrow(ids,dictionary){
  return dictionary.size<=65536?new Uint16Array(ids):ids
}

// Use arrays for the two sequential scans. Object rows create millions of
// property descriptors. Contiguous 1-based rowids are checked, not assumed.
function rows(db,sql){
  const stmt=db.prepare(sql)
  stmt.setReturnArrays(true)
  return stmt.iterate()
}
export function buildColumns(db,meta){
  const size=meta.total+1
  const days=new Map(),geos=new Map(),companies=new Map(),cities=new Map()
  const day=new Uint32Array(size),seen=new Uint32Array(size)
  const geo=new Uint32Array(size),company=new Uint32Array(size)
  const remote=new Uint8Array(size),titleLength=new Uint8Array(size),normalizedLength=new Uint8Array(size)
  let last=0
  for(const [id,place,home,age,first,employer,title] of rows(db,
    'select f.rowid,geo,remote,day,seen,company,trim(title) from facts f join card c on c.rowid=f.rowid order by f.rowid')){
    if(++last!==id||id>=size)throw Error('Non-contiguous catalog ids')
    if(age!==null&&(!Number.isInteger(age)||Math.abs(age)>=nullDay))throw Error('Invalid posting age')
    if(first!==null&&(!Number.isInteger(first)||first<0||first>0xffffffff))throw Error('Invalid catalog timestamp')
    geo[id]=intern(geos,place)
    company[id]=intern(companies,employer)
    remote[id]=home
    day[id]=intern(days,age??nullDay)
    seen[id]=first??0
    // Lengths are rejection hints only. Verify potential matches against the
    // original title. A long or absent title must never truncate to a match.
    const raw=title??''
    titleLength[id]=Math.min(255,raw.length)
    normalizedLength[id]=Math.min(255,normalizedTitle(raw).length)
  }
  if(last!==meta.total)throw Error('Incomplete catalog projection')
  // Dense ordinals keep counting sort bounded even when a source supplied
  // a date centuries ago. Undated postings always follow dated postings.
  const ages=[...days.keys()].sort((a,b)=>a-b)
  const ranks=new Uint32Array(ages.length)
  ages.forEach((value,i)=>{ranks[days.get(value)]=i})
  for(let id=1;id<size;id++)day[id]=ranks[day[id]]

  for(const [id] of rows(db,'select id from cities.places order by id'))intern(cities,id)
  const count=db.prepare('select count(*) n from cities.links').get().n
  const city=new Uint32Array(count),start=new Uint32Array(size+1)
  // Cities for card i occupy [start[i], start[i+1]). Empty ranges are
  // intentional. A national or remote job need not have a known city.
  let cursor=1,pos=0
  for(const [id,place] of rows(db,'select card,city from cities.links order by card,city')){
    const ordinal=cities.get(place)
    if(id<1||id>=size||ordinal===undefined)throw Error('Orphan city link')
    while(cursor<=id)start[cursor++]=pos
    city[pos++]=ordinal
  }
  while(cursor<=size)start[cursor++]=pos
  if(pos!==count)throw Error('Incomplete city links')
  return {version:meta.version,format,ages,spellings:spellingIndex(db),geos:[...geos.keys()],companies:[...companies.keys()],
    cityIds:[...cities.keys()],day:narrow(day,days),seen,geo:narrow(geo,geos),remote,titleLength,
    normalizedLength,company:narrow(company,companies),start,city:narrow(city,cities)}
}

// Format: SHA-256, header length, JSON dictionaries and aligned columns.
// Alignment lets every typed view point directly into the SQLite blob. A
// generic deserializer can silently allocate copies for misaligned arrays.
const align=n=>Math.ceil(n/4)*4
const fields=['day','seen','geo','remote','titleLength','normalizedLength','company','start','city']
const types={1:Uint8Array,2:Uint16Array,4:Uint32Array}
export function encodeColumns(columns){
  const {version,format,ages,geos,companies,cityIds,spellings}=columns
  const widths=fields.map(key=>columns[key].BYTES_PER_ELEMENT)
  const header=Buffer.from(JSON.stringify({version,format,ages,geos,companies,cityIds,spellings,widths,endian:endianness()}))
  const start=align(36+header.length)
  const bytes=Buffer.alloc(start+fields.reduce((n,key)=>n+align(columns[key].byteLength),0))
  bytes.writeUInt32LE(header.length,32)
  header.copy(bytes,36)
  let offset=start
  for(const key of fields){
    const view=columns[key]
    bytes.set(new Uint8Array(view.buffer,view.byteOffset,view.byteLength),offset)
    offset+=align(view.byteLength)
  }
  bytes.set(createHash('sha256').update(bytes.subarray(32)).digest())
  return bytes
}

// These are trusted build artifacts. Check integrity and edition before any
// query can associate a card from this database with another edition's id.
export function decodeColumns(bytes,meta){
  if(bytes.byteOffset%4)bytes=Uint8Array.from(bytes)
  const payload=bytes.subarray(32)
  if(bytes.length<36||!createHash('sha256').update(payload).digest().equals(bytes.subarray(0,32)))
    throw Error('Damaged map search index')
  const length=new DataView(payload.buffer,payload.byteOffset,4).getUint32(0,true)
  const {widths,endian,...columns}=JSON.parse(Buffer.from(payload.buffer,payload.byteOffset+4,length))
  function mismatch(){throw Error('Search index mismatch. Rebuild the map for this edition.')}
  if(columns.version!==meta.version||columns.format!==format||endianness()!==endian)mismatch()
  let offset=align(36+length)
  for(const [i,key] of fields.entries()){
    const type=types[widths[i]]
    const count=key==='city'?columns.start[meta.total+1]:meta.total+(key==='start'?2:1)
    if(!type||offset+count*widths[i]>bytes.byteLength)mismatch()
    columns[key]=new type(bytes.buffer,bytes.byteOffset+offset,count)
    offset+=align(columns[key].byteLength)
  }
  if(offset!==bytes.byteLength)mismatch()
  return columns
}

// Preparation can run concurrently in isolated build directories. Only a
// complete file is ever visible. Workers receive a shared read-only copy.
export function localColumns(db,meta){
  const dir=cachePath('prepared')
  const path=dir+'/columns-'+sha(meta.version+format).slice(0,24)+'.bin'
  try{return decodeColumns(readFileSync(path),meta)}
  catch(e){if(e.code!=='ENOENT')throw e}
  const columns=buildColumns(db,meta)
  mkdirSync(dir,{recursive:true})
  atomic(path,encodeColumns(columns))
  return columns
}
