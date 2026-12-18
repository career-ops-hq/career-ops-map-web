// An open tab can still ask for a script, a map icon or an audio range from
// the previous release. Carry only content-addressed resources, never its
// search data, templates or private settings. Keep peak memory to one row.
import {DatabaseSync} from 'node:sqlite'
import {copyFileSync,constants,rmSync,statSync} from 'node:fs'
import {resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import {brotliDecompressSync,gunzipSync} from 'node:zlib'
import assert from 'node:assert/strict'
import {digest} from '../../artifacts.mjs'

function inspect(db){
  db.exec('pragma trusted_schema=off')
  assert.equal(db.prepare('pragma quick_check').get().quick_check,'ok')
  const rows=db.prepare('select payload from info').all()
  assert.equal(rows.length,1)
  const info=JSON.parse(rows[0].payload)
  assert.match(info.version,/^.+-r[^\s]+$/)
  assert(!info.preview,'Use release bundles')
  const landing=info.templates?.landing
  assert.equal(typeof landing,'string')
  const origins=[...landing.matchAll(/"api":"([^"\\]+)"/g)].map(m=>m[1])
  assert.equal(origins.length,1)
  const url=new URL(origins[0])
  assert.equal(url.protocol,'https:')
  assert.equal(url.origin,origins[0])
  assert.equal(info.resources,db.prepare('select count(*) n from resources').get().n)
  return {info,origin:url.origin}
}

function* resources(db){
  for(const {path,bytes} of db.prepare('select path,bytes from resources order by path').iterate()){
    // A transfer accepts only a flat, content-addressed asset name. Avoid
    // importing the HTTP router, which opens an unrelated catalog on load.
    const match=/^\/map-assets\/([a-f0-9]{24})-[\w.-]+$/.exec(path)
    assert(match&&match[1]===digest(bytes),'Invalid resource')
    yield {path,bytes:Buffer.from(bytes.buffer,bytes.byteOffset,bytes.byteLength)}
  }
}

// A valid URL alone is insufficient if an encoded representation was mixed
// up. Both the old and new HTTP responses must decode to the canonical bytes.
function* encodings(db){
  const read=db.prepare('select bytes from resources where path=?')
  for(const row of db.prepare('select path,br,gzip from compressed').iterate()){
    const raw=read.get(row.path)?.bytes
    assert(raw?.length&&/-(map\.css|map\.js|openings\.js)$/.test(row.path),'Invalid compressed path')
    const limit={maxOutputLength:raw.length}
    assert(brotliDecompressSync(row.br,limit).equals(raw)&&gunzipSync(row.gzip,limit).equals(raw),'Invalid encoding')
    yield row
  }
}

export function transition(previous,next,destination){
  const file=resolve(destination)
  let old,db,created=false
  try{
    old=new DatabaseSync(previous,{readOnly:true})
    const before=inspect(old)
    copyFileSync(next,file,constants.COPYFILE_EXCL)
    created=true
    db=new DatabaseSync(file)
    const after=inspect(db)
    assert.equal(before.info.version,after.info.version,'Different catalog editions')
    assert.equal(before.origin,after.origin,'Different API origins')
    const get=db.prepare('select bytes from resources where path=?')
    const add=db.prepare('insert into resources(path,bytes) values(?,?)')
    const encode=db.prepare('insert or ignore into compressed(path,br,gzip) values(?,?,?)')
    let added=0,variants=0
    db.exec('begin')
    for(const {path,bytes} of resources(old)){
      const hit=get.get(path)
      if(hit)assert(bytes.equals(hit.bytes),'Resource collision')
      else {add.run(path,bytes);added++}
    }
    for(const {path,br,gzip} of encodings(old))variants+=encode.run(path,br,gzip).changes
    after.info.resources+=added
    db.prepare('update info set payload=?').run(JSON.stringify(after.info))
    db.exec('commit')
    inspect(db)
    for(const _ of resources(db)){ /* Verify every final resource. */ }
    for(const _ of encodings(db)){ /* Includes encodings only in the new bundle. */ }
    db.close();db=null
    old.close();old=null
    return {file,resources:after.info.resources,added,variants,bytes:statSync(file).size,version:after.info.version}
  }catch(error){
    try{db?.close()}catch{}
    try{old?.close()}catch{}
    if(created)rmSync(file,{force:true})
    throw error
  }
}

if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
  try{
    assert.equal(process.argv.length,5,'Usage: transition.mjs previous.sqlite new.sqlite destination.sqlite')
    console.log(JSON.stringify(transition(...process.argv.slice(2))))
  }catch(error){
    console.error('Transition failed:',error.message)
    process.exitCode=1
  }
}
