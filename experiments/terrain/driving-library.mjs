// Optional server artifact for large editions. A country can have multiple
// regional tables, and each GeoNames origin belongs to just one of them.
// At startup only the small list of available regions and dates is needed.
import {DatabaseSync} from 'node:sqlite'
import {dirname,join} from 'node:path'
import {drivingIndex} from './driving-table.mjs'

export const regionName=name=>typeof name==='string'&&/^[a-zA-Z0-9][a-zA-Z0-9_-]*\.drive$/.test(name)

export function drivingDatabase(file){
  const db=new DatabaseSync(file,{readOnly:true})
  try{
    db.exec('PRAGMA trusted_schema=OFF')
    if(db.prepare('PRAGMA user_version').get().user_version!==1)throw Error('Unknown driving database')
    const regions=new Map(),dates=new Set(),countries=new Set()
    let size=0
    for(const entry of db.prepare('SELECT id,name,country,asOf,files FROM regions').iterate()){
      if(!regionName(entry.name)||!/^[A-Z]{2}$/.test(entry.country)||
         !/^\d{4}-\d{2}-\d{2}$/.test(entry.asOf)||!Number.isSafeInteger(entry.files)||entry.files<0)
        throw Error('Invalid driving region')
      regions.set(entry.id,entry)
      countries.add(entry.country)
      dates.add(entry.asOf)
      size+=entry.files
    }
    if(!regions.size)throw Error('Empty driving database')
    const owner=db.prepare('SELECT region FROM origins WHERE id=?')
    const read=db.prepare('SELECT data FROM regions WHERE id=?')
    const road=db.prepare('SELECT origin FROM roads WHERE key=?')
    const cache=new Map(),active=new Map()
    function table(id){
      if(!Number.isSafeInteger(id)||id<1)return
      // Filtering and sharing a city reuse this lookup. Cache known IDs
      // only, so the upper bound is the number of published origins.
      if(active.has(id))return active.get(id)
      try{
        const entry=regions.get(owner.get(id)?.region)
        if(!entry)return
        if(!cache.has(entry)){
          // The same digest, coordinate and row checks apply to both
          // formats. Keep a failed region unavailable until the next start.
          cache.set(entry,null)
          const {data}=read.get(entry.id)
          const bytes=Buffer.from(data.buffer,data.byteOffset,data.byteLength)
          const index=drivingIndex(bytes,join(dirname(file),entry.name))
          if(index.country!==entry.country||index.asOf!==entry.asOf)throw Error('Region metadata mismatch')
          cache.set(entry,index)
        }
        const index=cache.get(entry)
        active.set(id,index)
        return index
      }catch{
        console.warn('Skipping unavailable driving region in the map preview')
      }
    }
    // Private preview only. Lookup by content key and re-check against the
    // validated region. An unknown URL cannot determine a filename.
    function get(key){
      if(typeof key!=='string'||!/^[a-f0-9]{24}$/.test(key))return
      const id=road.get(Buffer.from(key,'hex'))?.origin
      const path=table(id)?.paths.get(id)
      if(path?.key===key)return path.file
      if(path?.more?.key===key)return path.more.file
    }
    return {
      countries:[...countries].sort(),asOf:[...dates].sort().join(', '),
      from:(source,lookup)=>table(source?.id)?.from(source,lookup),
      route:source=>table(source?.id)?.route(source),
      files:{size,get},
      close:()=>db.close()
    }
  }catch(error){db.close();throw error}
}
