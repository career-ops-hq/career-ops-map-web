import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {gunzipSync} from 'node:zlib'
import {packDriving} from './driving-table.mjs'
import {openTimes} from './build/open-times.mjs'

test('exports validated rows and supplement without private database columns',()=>{
  const dir=mkdtempSync(join(tmpdir(),'open-times-'))
  try{
    const path=join(dir,'db.sqlite'), extra=join(dir,'extra.drive'), key='a'.repeat(24), more='b'.repeat(24)
    const table={schema:1,country:'ES',asOf:'2026-12-16',rows:[[1,40,-3,[[2,15]]],[2,41,-4,[]]],routes:[[1,key,more]]}
    const db=new DatabaseSync(path)
    db.exec('CREATE TABLE regions(id INTEGER,country TEXT,asOf TEXT,files INTEGER,data BLOB,secret TEXT); CREATE TABLE origins(id INTEGER,region INTEGER); CREATE TABLE roads(key BLOB,origin INTEGER)')
    db.prepare('INSERT INTO regions VALUES(1,?,?,?,?,?)').run('ES',table.asOf,2,packDriving(table),'private')
    db.exec('INSERT INTO origins VALUES(1,1)')
    const insert=db.prepare('INSERT INTO roads VALUES(?,1)');insert.run(Buffer.from(key,'hex'));insert.run(Buffer.from(more,'hex'))
    db.close()
    writeFileSync(extra,packDriving({schema:1,country:'PT',asOf:table.asOf,rows:[[3,39,-8,[[4,20]]],[4,38,-9,[]]]}))
    const result=openTimes(path,extra), rows=gunzipSync(result.bytes).toString().trim().split('\n').map(JSON.parse)
    assert.equal(result.origins,2);assert.equal(result.estimates,2);assert.deepEqual([...result.keys],[key,more]);assert.deepEqual(result.countries,['ES','PT'])
    assert.deepEqual(rows[0].times,[[2,41,-4,15]]);assert(!JSON.stringify(rows).includes('private'))
    const bad=new DatabaseSync(path);bad.exec('UPDATE roads SET origin=2');bad.close()
    assert.throws(()=>openTimes(path))
  }finally{rmSync(dir,{recursive:true,force:true})}
})
