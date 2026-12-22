// Optional Studio check for the active references of an absorbed reading.
// Only row numbers within one physical layer may join a posting to its cities.
import {DatabaseSync} from 'node:sqlite'
import {dirname,join} from 'node:path'
import {pathToFileURL} from 'node:url'

class PlacesError extends Error{}
const text=value=>typeof value==='string'&&value.trim().length>0
const file=value=>text(value)&&!value.includes('\0')
const ambiguous=Symbol('ambiguous')

// Check the actual access paths, including on misses. The closed catalog
// uses by_ref while the supplement has an automatic UNIQUE constraint.
function indexed(db,sql,argument){
  const plan=db.prepare('EXPLAIN QUERY PLAN '+sql).all(argument)
  const statement=db.prepare(sql)
  if(plan.some(row=>!row.detail.startsWith('SEARCH '))||
     Buffer.isBuffer(argument)&&statement.columns()[0].type!=='BLOB')
    throw new PlacesError('Incompatible or unindexed receipt projection')
  return statement
}

function checkEdition(db,layer){
  // Bare projections can omit both headers. Never ignore a stamp on only
  // one file or compare the dates of two different catalog generations.
  if(!layer.manifest&&layer.built===undefined&&!db.prepare('PRAGMA main.table_info(metadata)').get()&&
     !db.prepare('PRAGMA cities.table_info(info)').get())return
  const meta=JSON.parse(db.prepare('SELECT json FROM main.metadata WHERE rowid=1').get().json)
  const city=db.prepare('SELECT built FROM cities.info WHERE rowid=1').get()
  if(!text(meta.built)||meta.built!==city?.built||
     layer.built!==undefined&&meta.built!==layer.built||
     layer.manifest?.built!==undefined&&meta.built!==layer.manifest.built||
     layer.manifest?.hash!==undefined&&meta.seal!==layer.manifest.hash)
    throw new PlacesError('Mismatched receipt edition')
}

function reader(edition,side,connections){
  // joinEdition exposes the primary paths at the top level. A reference
  // left only in the new supplement is not evidence of absorption.
  const {primary,supplement}=edition??{}
  const [layer,other]=!supplement?[edition]:side==='before'?[supplement,primary]:[primary,supplement]
  if(!file(layer?.catalog)||supplement&&!file(other?.catalog))throw new PlacesError('Expected two Map editions')
  const cities=layer.cities===undefined?join(dirname(layer.catalog),'cities.sqlite'):layer.cities
  if(!file(cities))throw new PlacesError('Expected a city index')
  const db=new DatabaseSync(layer.catalog,{readOnly:true})
  connections.push(db)
  const uri=path=>pathToFileURL(path).href+'?mode=ro'
  db.prepare('ATTACH ? AS cities').run(uri(cities))
  if(other)db.prepare('ATTACH ? AS peer').run(uri(other.catalog))
  db.exec('PRAGMA trusted_schema=OFF; PRAGMA query_only=ON; PRAGMA automatic_index=OFF; BEGIN')
  checkEdition(db,layer)
  // Limit the posting lookup, never the number of workplaces on a posting.
  // Binding the resulting rowid separately also keeps the card index usable
  // for projections in which links.card has no declared SQLite affinity.
  const posting=indexed(db,`SELECT p.ref,p.rowid id,c.rowid present FROM main.posting p
    LEFT JOIN main.card c ON c.rowid=p.rowid WHERE p.ref=? LIMIT 2`,Buffer.alloc(12))
  const peer=other&&indexed(db,'SELECT ref FROM peer.posting WHERE ref=? LIMIT 1',Buffer.alloc(12))
  const places=indexed(db,`SELECT l.city,p.country,p.name,p.region,p.lat,p.lon FROM cities.links l
    LEFT JOIN cities.places p ON p.id=l.city WHERE l.card=?`,1)
  return ref=>{
    const [row,duplicate]=posting.all(ref)
    if(!row)return null
    if(duplicate||!Number.isSafeInteger(row.id)||row.id<=0||row.present!==row.id||peer?.get(ref))return ambiguous
    const found=new Map()
    for(const place of places.iterate(row.id)){
      const {city,country,name,region,lat,lon}=place
      // A broken link must not disappear into an empty (possibly remote)
      // posting. Keep the recorded centre; do not infer one from a label.
      if(!Number.isSafeInteger(city)||city<=0||found.has(city)||typeof country!=='string'||
         !/^[A-Z]{2}$/.test(country)||!text(name)||typeof region!=='string'||
         !Number.isFinite(lat)||Math.abs(lat)>90||!Number.isFinite(lon)||Math.abs(lon)>180)return ambiguous
      found.set(city,place)
    }
    return found
  }
}

function compare(before,after,index,report){
  const block=reason=>report.blockers.push({index,reason})
  const advise=reason=>report.recommendations.push({index,reason})
  if(!before||!after||before===ambiguous||after===ambiguous){
    if(!before)block('missing-before')
    if(!after)block('missing-after')
    if(before===ambiguous)block('ambiguous-before')
    if(after===ambiguous)block('ambiguous-after')
    return before===ambiguous||after===ambiguous?'ambiguous':'missing'
  }
  if(!before.size&&!after.size)return 'unmapped'
  let retained=0,moved=false,renamed=false
  for(const [id,p] of before){
    const q=after.get(id)
    if(!q||q.country!==p.country)continue
    retained++
    if(p.lat!==q.lat||p.lon!==q.lon)moved=true
    if(p.name!==q.name||p.region!==q.region)renamed=true
  }
  if(retained<before.size)block(after.size?'lost-city':'lost-all')
  if(retained<after.size)advise(before.size?'added-city':'newly-mapped')
  if(moved)advise('moved-centre')
  if(renamed)advise('renamed-city')
  return moved||retained<before.size||retained<after.size?'changed':'same'
}

// Call after reconciliation with {before:part,after:target,refs:activeIds}.
// The five counts partition refs. Ambiguity takes precedence over absence
// in the counts, while blockers record both sides by zero-based position.
// A label change preserves city identity. New coverage and moved centres
// merit review without requiring a road. This function never approves a
// receipt, including when refs is empty or both sides have no city links.
export function compareReceiptPlaces(options){
  const connections=[]
  try{
    const {before,after,refs}=options??{}
    if(!Array.isArray(refs))throw new PlacesError('Invalid or repeated posting reference')
    const seen=new Set()
    for(const id of refs){
      if(typeof id!=='string'||!/^jc_[a-f0-9]{24}$/.test(id)||seen.has(id))
        throw new PlacesError('Invalid or repeated posting reference')
      seen.add(id)
    }
    const from=reader(before,'before',connections),to=reader(after,'after',connections)
    const report={same:0,unmapped:0,changed:0,missing:0,ambiguous:0,blockers:[],recommendations:[]}
    for(const [index,id] of refs.entries()){
      const ref=Buffer.from(id.slice(3),'hex')
      report[compare(from(ref),to(ref),index,report)]++
    }
    return report
  }catch(error){
    // SQLite diagnostics and JSON errors can include private paths or data.
    const failure=error instanceof PlacesError?error:Error('Unable to verify receipt places')
    failure.stack=failure.toString()
    throw failure
  }finally{for(const db of connections)db.close()}
}
