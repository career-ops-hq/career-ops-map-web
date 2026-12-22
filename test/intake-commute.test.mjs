import {test} from 'node:test'
import assert from 'node:assert/strict'
import {existsSync,mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {previewMenu,reuseMenu} from '../intake/commute.mjs'
import {makeMenu} from '../experiments/terrain/departures.mjs'
import {distanceKm} from '../search-geography.mjs'

const built='2026-03-10T00:00:00Z'
const version=part=>Date.parse(built).toString(36)+'-r'+part.id
const town=id=>({id,country:'ES',region:'11',name:'Town '+id,lat:40+id/100,lon:-3,slug:'town-'+id})
const save=(path,data)=>{
  writeFileSync(path,JSON.stringify(data))
  return path
}

function fixture(t){
  const dir=mkdtempSync(join(tmpdir(),'map-commute-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  function edition(letter,slugs){
    const id=letter.repeat(24),folder=join(dir,id)
    mkdirSync(folder)
    return {id,built,version:'r'+id,slugs:save(join(folder,'slugs.json'),slugs),menu:join(folder,'menu.json')}
  }
  const primary=edition('a',[[1,'town-1'],[2,'town-2']])
  const part=edition('b',[[3,'town-3']])
  const next=edition('c',[[3,'town-3']])
  const base={...part,primary,supplement:part}
  return {dir,primary,base,part,next}
}

test('a consolidated restart inherits the closed menu and promotes one origin without adding a route',async t=>{
  const {dir,primary,base,part,next}=fixture(t)
  const table={schema:1,country:'ES',asOf:'2026-03-01'}
  const row=(id,times)=>[id,town(id).lat,town(id).lon,times]
  save(join(dir,'index.json'),{countries:['ES'],grids:{},path:'/map-urban/12345678/'})
  const env={MAP_SITE_ORIGIN:'',MAP_WORLD_DIR:'',MAP_CONTEXT_DIR:dir,MAP_COMMUTE_MENU:primary.menu,
    MAP_DRIVE_TIMES:save(join(dir,'main.json'),{...table,rows:[row(1,[[2,30]]),row(2,[])]}),
    MAP_ORIGIN_DRIVES:save(join(dir,'starts.json'),{...table,asOf:'2026-03-02',
      rows:[row(1,[]),row(3,[[1,45]]),row(4,[[1,60]])]})}
  const prior=new Map(Object.keys(env).map(key=>[key,process.env[key]]))
  t.after(()=>{
    for(const [key,value] of prior){
      if(value===undefined)delete process.env[key]
      else process.env[key]=value
    }
  })
  Object.assign(process.env,env)
  const {drives,extraDrives,drivingFor,loadDepartures}=await import('../experiments/terrain/files.mjs?intake-commute')
  const places=[town(1),town(2)],promoted=town(3)
  const menu=makeMenu({version:version(primary),places,rows:[promoted,town(4),town(5)],
    drives,extra:extraDrives,distanceKm})
  save(primary.menu,menu)
  const cities={place:id=>places.find(p=>p.id===id),slug:key=>places.find(p=>p.slug===key)}
  assert.equal(loadDepartures(cities,version(primary)).place(3).originOnly,true)
  places.push(promoted)
  const load=(target=part)=>{
    process.env.MAP_COMMUTE_MENU=previewMenu(primary.menu,target)
    return loadDepartures(cities,version(target),{primaryVersion:version(primary)})
  }
  const index=load()
  assert.equal(process.env.MAP_COMMUTE_MENU,primary.menu)
  assert.deepEqual([...index.commute],[1])
  assert.equal(index.place(3),undefined)
  assert.equal(index.slug('from-3'),promoted)
  assert.equal(index.slug('town-3'),promoted)
  assert.deepEqual(index.entries.map(e=>[e.value,e.drive||e.radius]),[['4','60'],['5','25']])
  assert.equal(drivingFor(promoted).from(promoted,cities.place),undefined)
  assert.equal(drivingFor(index.place(4)).from(index.place(4),cities.place).get(1),60)
  assert.equal(drives.from(places[0],cities.place).get(2),30)
  assert.equal(drives.from(places[1],cities.place),undefined)
  assert.equal(existsSync(part.menu),false)

  // The next employer adds a city without the optional offline names file.
  save(next.slugs,[[3,'town-3'],[4,'town-4']])
  assert.equal(reuseMenu({base,next,version:version(part),file:process.env.MAP_COMMUTE_MENU}),true)
  places.push(town(4))
  const later=load(next)
  assert.equal(later.slug('from-4'),cities.place(4))
  assert.deepEqual(later.entries.map(e=>e.value),['5'])
  assert.equal(existsSync(next.menu),false)
  assert.equal(readFileSync(primary.menu,'utf8'),JSON.stringify(menu))
  places.pop()

  // Neither matching road dates nor a matching build time certify another base.
  t.mock.method(console,'warn',()=>{})
  assert.equal(loadDepartures(cities,version(part)),null)
  for(const bad of [{version:version(next)},{schema:2},{asOf:'stale'},{extraAsOf:'stale'}]){
    save(primary.menu,{...menu,...bad})
    assert.equal(load(),null)
  }
  writeFileSync(primary.menu,'{')
  assert.equal(load(),null)
  save(primary.menu,menu)
  save(part.menu,{...menu,version:version(part),origins:[]})
  assert.equal(load().entries.length,0)
  assert.equal(process.env.MAP_COMMUTE_MENU,part.menu)
  assert.equal(previewMenu(undefined,part),undefined)
  save(part.menu,{...menu,version:version(next)})
  assert.equal(load(),null)
  writeFileSync(part.menu,'{')
  assert.equal(load(),null)
  rmSync(part.menu)
  mkdirSync(part.menu)
  assert.throws(()=>previewMenu(primary.menu,part),/Invalid private commute menu/)
})

test('the next intake retains an inherited menu unless new towns can be rebuilt with names',t=>{
  const {primary,base,part,next}=fixture(t)
  const menu={schema:1,version:version(primary),asOf:'2026-03-01',extraAsOf:'',commute:[1],
    origins:[{...town(4),radius:'25'}]}
  const file=save(primary.menu,menu)
  const options={base,next,version:version(part),file}
  // All prior additions may have been absorbed before this first new city.
  assert.equal(reuseMenu({...options,base:primary,version:version(primary)}),true)
  assert.equal(existsSync(next.menu),false)
  assert.equal(reuseMenu(options),true)
  assert.equal(reuseMenu({...options,names:'names.json'}),true)
  save(next.slugs,[[3,'town-3'],[4,'town-4']])
  assert.equal(reuseMenu(options),true)
  assert.equal(reuseMenu({...options,names:'names.json'}),false)
  assert.equal(existsSync(next.menu),false)
  assert.equal(previewMenu(file,next),primary.menu)
  assert.deepEqual(JSON.parse(readFileSync(file)),menu)
})

test('only an exact private menu with unchanged towns can be copied to the next edition',t=>{
  const {base,part,next}=fixture(t)
  const menu={schema:1,version:version(part),asOf:'2026-03-01',extraAsOf:'',commute:[1],origins:[]}
  const options={base,next,version:version(part),file:part.menu}
  assert.equal(reuseMenu(options),false)
  writeFileSync(part.menu,'{')
  assert.equal(reuseMenu(options),false)
  for(const bad of [{version:'other'},{schema:2},{origins:null},{commute:null}]){
    save(part.menu,{...menu,...bad})
    assert.equal(reuseMenu(options),false)
  }
  assert.equal(existsSync(next.menu),false)
  save(part.menu,menu)
  assert.equal(reuseMenu(options),true)
  assert.deepEqual(JSON.parse(readFileSync(next.menu)),{...menu,version:version(next)})
  assert.deepEqual(JSON.parse(readFileSync(part.menu)),menu)
  save(next.slugs,[[3,'town-3'],[4,'town-4']])
  assert.equal(reuseMenu(options),false)
})
