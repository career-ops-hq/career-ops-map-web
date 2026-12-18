import test from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {existsSync,mkdtempSync,renameSync,rmSync,writeFileSync} from 'node:fs'
import {indexDrives} from './build/index-drive.mjs'
import {packDriving} from './driving-table.mjs'
import {drivingDatabase} from './driving-library.mjs'

const key='ab'.repeat(12),more='dc'.repeat(12)
const a={country:'ES',id:10,lat:40,lon:-3},b={...a,id:12,lon:-3.2}
const lookup=id=>[a,b].find(p=>p.id===id)
function prepare(t){
  const dir=mkdtempSync(join(tmpdir(),'driving-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const edition=(name,from,to,time,routes)=>{
    const path=join(dir,name+'.drive')
    writeFileSync(path,packDriving({schema:1,asOf:'2026-12-16',country:from.country,
      rows:[[from.id,from.lat,from.lon,[[to.id,time]]],[to.id,to.lat,to.lon,[]]],routes}))
    return path
  }
  return {dir,out:join(dir,'index.sqlite'),east:edition('east',a,b,20,[[a.id,key,more]]),
    west:edition('west',b,a,15),edition}
}

test('portable driving database keeps each direction, supplements and the coordinate guards',t=>{
  const {dir,out,east,west}=prepare(t)
  assert.deepEqual(indexDrives([east,west],out),{regions:2,origins:2,files:2})
  assert.throws(()=>indexDrives([west],out),{code:'EEXIST'})
  // An API host only needs the DB. The local geometry responder resolves
  // an allowed key relative to the copied DB even without the .drive files.
  const path=join(dir,'moved.sqlite')
  renameSync(out,path)
  rmSync(east)
  rmSync(west)
  const db=drivingDatabase(path)
  t.after(()=>db.close())
  assert.deepEqual(db.countries,['ES'])
  assert.equal(db.asOf,'2026-12-16')
  assert.equal(db.files.size,2)
  assert.equal(db.files.get(more),join(dir,'east.routes',more))
  assert.equal(db.files.get(key),join(dir,'east.routes',key))
  assert.equal(db.files.get('ff'.repeat(12)),undefined)
  assert.equal(db.files.get('../'+key),undefined)
  assert.equal(db.route(b),undefined)
  assert.equal(db.route(a),key)
  assert.deepEqual([...db.from(a,lookup)],[[12,20]])
  assert.deepEqual([...db.from(b,lookup)],[[10,15]])
  assert.equal(db.from({...a,lat:41},lookup),undefined)
  assert.equal(db.from(a,()=>({...b,lon:-3.1})),undefined)
  assert.equal(db.from(null,lookup),undefined)
  assert.equal(db.from({...a,country:'GB'},lookup),undefined)
  assert.equal(db.route({...a,id:91}),undefined)
  assert.equal(db.route({...a,lon:-3.1}),undefined)
})

test('a failed or ambiguous build never publishes an incomplete database',t=>{
  const {out,east,edition}=prepare(t)
  const overlap=edition('north',a,b,30)
  assert.throws(()=>indexDrives([east,overlap],out),/UNIQUE/)
  const duplicate=edition('south',b,a,30,[[b.id,key]])
  assert.throws(()=>indexDrives([east,duplicate],out),/UNIQUE/)
  writeFileSync(overlap,'incomplete')
  assert.throws(()=>indexDrives([east,overlap],out),/Invalid driving table/)
  assert.equal(existsSync(out),false)
})

test('a broken lazy region leaves the others usable and never serves a stale key',t=>{
  const {out,east,west}=prepare(t)
  indexDrives([east,west],out)
  const bad=new DatabaseSync(out)
  bad.exec("UPDATE regions SET data=x'01' WHERE name='east.drive'")
  bad.close()
  const db=drivingDatabase(out)
  t.after(()=>db.close())
  const warn=t.mock.method(console,'warn',()=>{})
  assert.deepEqual([...db.from(b,lookup)],[[10,15]])
  assert.equal(warn.mock.callCount(),0)
  assert.equal(db.from(a,lookup),undefined)
  assert.equal(db.route(a),undefined)
  assert.equal(db.files.get(more),undefined)
  assert.equal(warn.mock.callCount(),1)
  assert.deepEqual([...db.from(b,lookup)],[[10,15]])
})

test('never resolve a folder supplied by a malformed index',t=>{
  const {out,east}=prepare(t)
  indexDrives([east],out)
  const bad=new DatabaseSync(out)
  bad.exec("UPDATE regions SET name='../wrong.drive'")
  bad.close()
  assert.throws(()=>drivingDatabase(out),/Invalid driving region/)
})
