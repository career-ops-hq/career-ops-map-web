// A closed catalog changes the eligible departures, not the public road packs.
// Only the checked runtime and the original candidate names are needed here.
import assert from 'node:assert/strict'
import {constants,copyFileSync,lstatSync,mkdtempSync,readFileSync as read,readdirSync,realpathSync,renameSync,
  rmSync,writeFileSync as write} from 'node:fs'
import {basename,dirname,join,resolve,sep} from 'node:path'
import {distanceKm} from '../../../search-geography.mjs'
import {makeMenu,departureIndex} from '../departures.mjs'
import {drivingDatabase} from '../driving-library.mjs'
import {drivingIndex} from '../driving-table.mjs'
import {readAtlas} from '../release.mjs'
import {sha} from '../world-grid.mjs'
import {openTimes} from './open-times.mjs'

const fresh=path=>assert(!lstatSync(path,{throwIfNoEntry:false}),'Expected a new runtime directory')

function rebuild(dir,atlas,rows,cities,version){
  // A forgotten names file would otherwise look like a legitimate loss of
  // coverage. Promoted cities no longer need a departure entry. Recompute
  // eligibility from all names, including those absent from the old menu.
  const countries=new Map(rows.map(p=>[p.id,p.country]))
  for(const {id,country} of JSON.parse(read(atlas.menu)).origins)
    assert(cities.place(id)||countries.get(id)===country,'Incomplete departure names')
  const main=join(dir,'times.sqlite'),supplement=join(dir,'extra.drive')
  // The preview tolerates unreadable regions. A renewal must not turn a
  // damaged table into a seemingly valid menu with missing driving options.
  const times=openTimes(main,supplement)
  assert.equal(times.keys.size,atlas.counts.networks)
  assert.equal(times.estimates,atlas.counts.estimates)
  assert.equal(times.origins,atlas.counts.origins)
  assert.deepEqual(times.dates,atlas.dates)
  assert.deepEqual(times.countries,atlas.countries)
  const extra=drivingIndex(read(supplement),supplement)
  assert(extra.origins.length,'Empty supplemental driving table')
  const drives=drivingDatabase(main)
  try{
    const menu=makeMenu({version,places:cities.dictionary(),rows,drives,extra,distanceKm})
    const file=join(dir,'menu.json'),body=JSON.stringify(menu)
    write(file,body,{flag:'wx'})
    // Apply the same date, edition, budget and slug checks as the server.
    const index=departureIndex(JSON.parse(read(file)),{version,cities,drives,extra})
    assert.equal(index.entries.length,menu.origins.length)
    const driving=index.entries.filter(p=>p.commute).length
    return {hash:sha(body),counts:{timedCities:index.commute.size,candidates:rows.length,
      departures:index.entries.length,driving,distance:index.entries.length-driving}}
  }finally{drives.close()}
}

async function renew(input,output,files,origin){
  // Resolve before catalog.mjs changes the working directory. Native realpath
  // also resolves alternate spellings of the same macOS directory on disk.
  const src=realpathSync.native(input),parent=realpathSync.native(dirname(output))
  const out=join(parent,basename(output))
  assert(parent!==src&&!parent.startsWith(src+sep),'Keep the source runtime read-only')
  fresh(out)
  const manifest=join(src,'atlas.json')
  assert(lstatSync(manifest).isFile())
  const atlas=readAtlas(src,origin)
  assert(atlas.menu&&atlas.extra,'Expected an atlas with supplemental departures')
  const raw=read(manifest)
  assert.equal(sha(raw),atlas.digest)
  const metadata=JSON.parse(raw)
  const rows=files.flatMap(file=>{
    const names=JSON.parse(read(file))
    assert(Array.isArray(names),'Expected an array of departure names')
    return names
  })
  assert(rows.length,'Missing departure names')
  const {cityDB,meta}=await import('../../../catalog.mjs')
  assert(Number.isFinite(Date.parse(meta.built)))
  const work=mkdtempSync(join(parent,'.renew-menu-'))
  try{
    // Clone only allowlisted files. Never hard-link mutable output to the
    // source or open the original SQLite file with an adjacent journal.
    for(const name of atlas.files){
      if(name==='atlas.json'||name==='menu.json')continue
      copyFileSync(join(src,name),join(work,name),constants.COPYFILE_EXCL|constants.COPYFILE_FICLONE)
    }
    const {hash,counts}=rebuild(work,atlas,rows,cityDB,meta.version)
    metadata.hashes['menu.json']=hash
    const next=JSON.stringify(metadata)+'\n'
    write(join(work,'atlas.json'),next,{flag:'wx'})
    // readAtlas verifies each copied byte against the original fingerprints.
    const ready=readAtlas(work,origin)
    assert.equal(ready.url,atlas.url)
    assert.equal(ready.digest,sha(next))
    assert.deepEqual(readdirSync(work).sort(),[...atlas.files].sort())
    fresh(out)
    renameSync(work,out)
    return {release:metadata.release,...counts}
  }catch(error){
    rmSync(work,{recursive:true,force:true})
    throw error
  }
}

if(import.meta.main){
  const {MAP_EDITION,MAP_ATLAS_ORIGIN,MAP_SITE_ORIGIN,MAP_PRIVATE_EDITION_ROOT}=process.env
  const [input,output,...names]=process.argv.slice(2)
  if(!input||!output||!names.length||!MAP_ATLAS_ORIGIN||!/^[a-f0-9]{24}$/.test(MAP_EDITION)||
     MAP_SITE_ORIGIN||MAP_PRIVATE_EDITION_ROOT){
    console.error('Set MAP_EDITION and MAP_ATLAS_ORIGIN locally. Usage: node renew-menu.mjs runtime new-runtime names.json [names.json ...]')
    process.exitCode=1
  }else try{
    console.log(JSON.stringify(await renew(input,resolve(output),names,MAP_ATLAS_ORIGIN)))
  }catch{
    // A parse error may include a candidate record or a private local path.
    console.error('Unable to renew the commute menu. Check the runtime, closed edition, names and new destination.')
    process.exitCode=1
  }
}
