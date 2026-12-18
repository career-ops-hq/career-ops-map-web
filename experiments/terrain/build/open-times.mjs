import {DatabaseSync} from 'node:sqlite'
import {readFileSync} from 'node:fs'
import {gzipSync} from 'node:zlib'
import assert from 'node:assert/strict'
import {drivingIndex} from '../driving-table.mjs'

// Export the same public geographic identifiers and time bands for reuse.
// A positive allowlist keeps unrelated columns and storage paths out of the
// download. Cross-check both reverse indexes against the validated DRV1 rows.
export function openTimes(library,supplement){
  const db=new DatabaseSync(library,{readOnly:true})
  const keys=new Set(), keyOwners=new Map(), owners=new Map(), centres=new Map(), countries=new Set(), dates=new Set(), lines=[]
  let estimates=0
  function ingest(input,region){
    const bytes=Buffer.from(input), index=drivingIndex(bytes,'edition.drive')
    if(region){assert.equal(index.country,region.country);assert.equal(index.asOf,region.asOf)}
    const offset=40+bytes.readUInt32LE(4), {towns}=JSON.parse(bytes.toString('utf8',40,offset))
    for(const [id,lat,lon] of towns){
      const old=centres.get(id)
      if(old)assert.deepEqual(old,[index.country,lat,lon],'Conflicting centre')
      else centres.set(id,[index.country,lat,lon])
    }
    let previous=0, regionKeys=0
    for(const [id,lat,lon,end,key,more] of towns){
      assert(key==null||typeof key==='string'&&/^[a-f0-9]{24}$/.test(key),'Invalid key')
      assert(more==null||key!=null&&typeof more==='string'&&/^[a-f0-9]{24}$/.test(more),'Invalid supplement key')
      const times=[],seen=new Set()
      for(let n=previous;n<end;n++){
        const code=bytes.readUIntLE(offset+n*3,3), dest=towns[code>>>4], band=code&15
        assert(dest&&dest[0]!==id&&band>=1&&band<=12&&!seen.has(dest[0]),'Invalid destination')
        seen.add(dest[0]);times.push([dest[0],dest[1],dest[2],band*5])
      }
      previous=end
      if(!times.length&&!key)continue
      assert(!owners.has(id),'Duplicate origin');owners.set(id,region?.id??null)
      for(const k of [key,more])if(k!=null){assert(!keys.has(k),'Duplicate key');keys.add(k);keyOwners.set(k,id);regionKeys++}
      estimates+=times.length
      lines.push(JSON.stringify({country:index.country,date:index.asOf,origin:[id,lat,lon],keys:[key,more].filter(x=>x!=null),times}))
      countries.add(index.country);dates.add(index.asOf)
    }
    if(region)assert.equal(regionKeys,region.files)
  }
  try{
    db.exec('pragma trusted_schema=off')
    for(const region of db.prepare('SELECT id,country,asOf,files,data FROM regions ORDER BY id').iterate())ingest(region.data,region)
    const expectedOwners=new Map(owners)
    for(const row of db.prepare('SELECT id,region FROM origins').iterate()){assert.equal(expectedOwners.get(row.id),row.region);expectedOwners.delete(row.id)}
    assert.equal(expectedOwners.size,0)
    const expectedKeys=new Set(keys)
    for(const row of db.prepare('SELECT key,origin FROM roads').iterate()){
      const key=Buffer.from(row.key).toString('hex');assert(expectedKeys.delete(key));assert.equal(keyOwners.get(key),row.origin)
    }
    assert.equal(expectedKeys.size,0)
    if(supplement)ingest(readFileSync(supplement),null)
    const bytes=gzipSync(lines.join('\n')+'\n')
    assert(bytes.length<=23*1024*1024,'Compressed times exceed 23 MiB')
    return {bytes,keys,origins:owners.size,estimates,countries:[...countries].sort(),dates:[...dates].sort()}
  }finally{db.close()}
}
