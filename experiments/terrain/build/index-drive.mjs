// Gather checked .drive editions into one portable, read-only search file.
// The server can then open just the edition that owns a requested town.
// Geometry stays in the static store. Never embed a machine path or job data.
import {DatabaseSync} from 'node:sqlite'
import {linkSync,mkdtempSync,readFileSync,rmSync} from 'node:fs'
import {basename,delimiter,dirname,join,resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import assert from 'node:assert/strict'
import {drivingIndex} from '../driving-table.mjs'
import {regionName} from '../driving-library.mjs'

export function indexDrives(inputs,out){
  assert(inputs.length&&out?.endsWith('.sqlite'),'Provide .drive files and a new .sqlite path')
  const folder=dirname(resolve(out))
  const work=mkdtempSync(join(folder,'.drive-')),tmp=join(work,'index.sqlite')
  const stats={regions:0,origins:0,files:0}
  try{
    const db=new DatabaseSync(tmp)
    try{
      db.exec(`
        PRAGMA journal_mode=MEMORY;
        BEGIN;
        PRAGMA user_version=1;
        CREATE TABLE regions(
          id INTEGER PRIMARY KEY, name TEXT UNIQUE, country TEXT, asOf TEXT,
          files INTEGER, data BLOB
        ) STRICT;
        CREATE TABLE origins(id INTEGER PRIMARY KEY, region INTEGER) STRICT;
        CREATE TABLE roads(key BLOB PRIMARY KEY, origin INTEGER) STRICT, WITHOUT ROWID;
      `)
      const region=db.prepare('INSERT INTO regions VALUES(?,?,?,?,?,?)')
      const owner=db.prepare('INSERT INTO origins VALUES(?,?)')
      const road=db.prepare('INSERT INTO roads VALUES(?,?)')
      for(const path of inputs){
        const name=basename(path)
        assert(dirname(resolve(path))===folder&&regionName(name),
          'Put the index beside its .drive files with unique portable names')
        const bytes=readFileSync(path),table=drivingIndex(bytes,path)
        if(!table.origins.length)continue
        const part=++stats.regions,before=stats.files
        for(const id of table.origins){
          // A destination can occur many times. Each origin and every
          // static content key must have exactly one owner in a release.
          owner.run(id,part)
          stats.origins++
          const route=table.paths.get(id)
          for(const obj of [route,route?.more]){
            if(!obj)continue
            road.run(Buffer.from(obj.key,'hex'),id)
            stats.files++
          }
        }
        region.run(part,name,table.country,table.asOf,stats.files-before,bytes)
      }
      assert(stats.origins,'No origins with usable trips')
      db.exec('COMMIT')
      assert.equal(db.prepare('PRAGMA quick_check').get().quick_check,'ok')
    }finally{db.close()}
    // Readers see all or nothing. An existing version is never replaced.
    linkSync(tmp,out)
    return stats
  }finally{rmSync(work,{recursive:true,force:true})}
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  const files=process.env.MAP_DRIVE_TIMES?.split(delimiter).filter(Boolean)||[]
  console.log(JSON.stringify(indexDrives(files,process.argv[2])))
}
