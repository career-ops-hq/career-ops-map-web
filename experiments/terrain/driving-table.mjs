// Static sparse matrix. A city has hundreds of possible destinations, but
// a query needs exactly one row. Never deserialize every link into a Map
// on a server cold start. A small directory also holds the catalogue centres
// used to reject stale estimates when a town moves between data editions.
import {createHash} from 'node:crypto'
import {join,parse,sep} from 'node:path'

const header=40,entry=3
function valid(ok){
  if(!ok)throw Error('Invalid driving table')
}
function metadata({schema,country,asOf}){
  valid(schema===1&&/^[A-Z]{2}$/.test(country)&&/^\d{4}-\d{2}-\d{2}$/.test(asOf)&&
    new Date(asOf).toISOString().slice(0,10)===asOf)
}
function coordinates(rows){
  valid(Array.isArray(rows)&&rows.length>0&&rows.length<=2**20)
  const indices=new Map()
  for(const [i,[id,lat,lon]] of rows.entries()){
    valid(Number.isSafeInteger(id)&&id>0&&!indices.has(id)&&
      Number.isFinite(lat)&&Math.abs(lat)<=90&&Number.isFinite(lon)&&Math.abs(lon)<=180)
    indices.set(id,i)
  }
  return indices
}
function checksum(bytes){
  return createHash('sha256').update(bytes.subarray(0,8)).update(bytes.subarray(header)).digest()
}

const contentKey=key=>typeof key==='string'&&/^[a-f0-9]{24}$/.test(key)

export function packDriving(table){
  metadata(table)
  const {rows,country,asOf,schema,routes}=table
  const indices=coordinates(rows)
  // Geometry is optional. Only accept opaque content keys, never paths.
  const paths=new Map()
  if(Array.isArray(routes)){
    for(const pair of routes){
      if(Array.isArray(pair)&&(pair.length===2||pair.length===3&&contentKey(pair[2]))&&contentKey(pair[1]))
        paths.set(pair[0],pair.slice(1))
    }
  }
  // Legacy distance-only destinations carried empty rows. Require an
  // explicit owner for a road with no time band before packing its key.
  const only=table.distanceOnly??[]
  valid(Array.isArray(only))
  const extra=new Set(only)
  valid(extra.size===only.length)
  for(const id of extra)valid(indices.has(id)&&paths.has(id)&&!rows[indices.get(id)][3]?.length)
  let count=0
  const towns=rows.map(([id,lat,lon,times])=>{
    valid(Array.isArray(times))
    count+=times.length
    return [id,lat,lon,count,...((times.length||extra.has(id))&&paths.get(id)||[null])]
  })
  // Header: magic, little-endian directory size, SHA-256 over magic + size
  // + contents. The UTF-8 directory records cumulative row ends, so an
  // empty row has no time filters. If it has a geometry key, Distance
  // can still show a road. With neither, it is destination-only.
  const directory=Buffer.from(JSON.stringify({country,asOf,schema,towns}))
  const bytes=Buffer.alloc(header+directory.length+entry*count)
  bytes.write('DRV1')
  bytes.writeUInt32LE(directory.length,4)
  directory.copy(bytes,header)
  let pos=header+directory.length
  for(const [origin,,,times] of rows){
    const unique=new Set()
    for(const [id,m] of times){
      valid(indices.has(id)&&id!==origin&&!unique.has(id)&&Number.isInteger(m)&&m>=5&&m<=60&&m%5===0)
      unique.add(id)
      // High 20 bits = destination's position in this edition.
      // Low 4 bits = number of five-minute bands (1 through 12).
      bytes.writeUIntLE(indices.get(id)*16+m/5,pos,entry)
      pos+=entry
    }
  }
  checksum(bytes).copy(bytes,8)
  return bytes
}

export function drivingIndex(table,file){
  // JSON remains convenient for fixtures and small, hand-inspected builds.
  // Large editions are packed once offline and use this same read path.
  const bytes=Buffer.isBuffer(table)?table:packDriving(table)
  valid(bytes.length>=header&&bytes.toString('latin1',0,4)==='DRV1'&&checksum(bytes).equals(bytes.subarray(8,header)))
  const data=header+bytes.readUInt32LE(4)
  valid(data<=bytes.length)
  const edition=JSON.parse(bytes.toString('utf8',header,data))
  metadata(edition)
  const {country,asOf,towns}=edition
  const indices=coordinates(towns),origins=[],paths=new Map()
  const directory=file&&parse(file)
  let previous=0
  // Resolve the folder once per edition. Joining it for every route on
  // a cold start allocates a separate copy of the same long prefix.
  // contentKey accepts 24 lower-case hex characters and no separators.
  const prefix=directory&&join(directory.dir,directory.name+'.routes')+sep
  const asset=key=>({key,file:prefix+key})
  for(const [id,,,end,key,more] of towns){
    valid(Number.isSafeInteger(end)&&end>=previous&&end-previous<towns.length)
    if(end>previous||contentKey(key)){
      origins.push(id)
      if(directory&&contentKey(key)){
        const path=asset(key)
        if(contentKey(more))path.more=asset(more)
        paths.set(id,path)
      }
    }
    previous=end
  }
  valid(data+entry*previous===bytes.length)
  function matches(p,town){
    return town&&p?.country===country&&p.id===town[0]&&p.lat===town[1]&&p.lon===town[2]
  }
  function from(source,lookup){
    const i=indices.get(source?.id)
    if(!matches(source,towns[i]))return
    const start=i?towns[i-1][3]:0,end=towns[i][3]
    if(start===end)return
    const times=new Map()
    for(let n=start;n<end;n++){
      const code=bytes.readUIntLE(data+n*entry,entry)
      const town=towns[code>>>4],band=code&15
      if(!town||!band||band>12||town[0]===source.id)return
      if(matches(lookup(town[0]),town))times.set(town[0],band*5)
    }
    return times.size?times:undefined
  }
  function route(source){
    if(matches(source,towns[indices.get(source?.id)]))return paths.get(source.id)?.key
  }
  return {asOf,country,from,origins,paths,route}
}
