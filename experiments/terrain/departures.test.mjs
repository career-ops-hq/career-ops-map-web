import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {makeMenu,departureIndex} from './departures.mjs'
import {distanceKm} from '../../search-geography.mjs'

const city=(id,lat,country='ES')=>({id,name:'Town '+id,lat,lon:-3,region:'29',country})
const places=[city(1,40),city(2,40.5),city(3,41,'PT')]
const cities={place:id=>places.find(p=>p.id===id),slug:key=>key==='first'?places[0]:undefined}
const drives={asOf:'2026-10-10',from:p=>p.id===1?new Map([[2,45]]):undefined}
const times=new Map([[4,30],[5,35],[6,55]])
const extra={asOf:drives.asOf,from:p=>times.has(p.id)?new Map([[1,times.get(p.id)]]):undefined}
const rows=[city(4,40.3),city(5,40.2),city(6,40.45),city(7,40.1),city(8,41.2),city(9,43),city(1,40)]
const config={version:'v',cities,drives,extra}
const make=()=>makeMenu({...config,places,rows,distanceKm})

test('only an available budget is offered, without creating a local count or mixing countries',()=>{
  const menu=make()
  assert.deepEqual(menu.commute,[1])
  assert.deepEqual(menu.origins.map(p=>[p.id,p.drive||p.radius]),[[4,'30'],[5,'45'],[6,'60'],[7,'25'],[8,'100']])
  const index=departureIndex(menu,config)
  assert.equal(index.place('4').slug,'from-4')
  assert.equal(index.place('4').originOnly,true)
  assert.equal(index.place(1),undefined)
  assert.equal(index.place(9),undefined)
  assert.equal(index.slug('first'),places[0])
  assert.equal(index.slug('from-4'),index.place(4))
  assert.equal(index.slug('from-1'),places[0])
  assert.equal(index.slug('from-4x'),undefined)
  assert.equal(index.entries[0].commute,true)
  assert.equal(index.entries.at(-1).commute,undefined)
  for(const entry of index.entries){
    assert.equal(entry.originOnly,true)
    for(const k of ['lat','lon','population','n'])assert.equal(k in entry,false)
  }
})

test('a stale menu, colliding slug or ambiguous budget cannot silently select another route',()=>{
  for(const invalid of [{version:'stale'},{extraAsOf:'unknown'},{asOf:''},{schema:2},{commute:[-1]}])
    assert.throws(()=>departureIndex({...make(),...invalid},config))
  for(const bad of [{drive:'35'},{drive:'030'},{radius:'25'}]){
    const menu=make()
    Object.assign(menu.origins[0],bad)
    assert.throws(()=>departureIndex(menu,config))
  }
  assert.throws(()=>departureIndex(make(),{...config,cities:{...cities,slug:()=>places[0]}}))
  const updated=departureIndex(make(),{...config,cities:{...cities,place:id=>id===4?rows[0]:cities.place(id)}})
  assert.equal(updated.place(4),undefined)
  assert.equal(updated.slug('from-4'),rows[0])
  assert(!updated.entries.some(e=>e.value==='4'))
})

test('only an explicitly certified primary menu can cross editions, with both routing dates intact',()=>{
  const menu=make(),before=structuredClone(menu)
  const child={...config,version:'child',primaryVersion:'v'}
  const index=departureIndex(menu,child)
  assert.deepEqual(index.entries,departureIndex(menu,config).entries)
  assert.deepEqual(menu,before)
  for(const primaryVersion of [undefined,null,'','other','v2',['v']])
    assert.throws(()=>departureIndex(menu,{...child,primaryVersion}),/Wrong commute menu edition/)
  for(const invalid of [{version:'sibling'},{version:undefined},{schema:2},{asOf:'stale'},
    {extraAsOf:'stale'},{commute:[0]}])
    assert.throws(()=>departureIndex({...menu,...invalid},child),/Wrong commute menu edition/)
  assert.throws(()=>departureIndex(menu,{...child,extra:null}))
  assert.throws(()=>departureIndex(menu,{...child,drives:null}))
  assert.throws(()=>departureIndex(menu,{...child,version:undefined}))
})

test('loadDepartures promotes a city without assigning its former supplemental routes',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'map-menu-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const save=(file,data)=>{
    const path=join(dir,file)
    writeFileSync(path,JSON.stringify(data))
    return path
  }
  save('index.json',{countries:['ES'],grids:{},path:'/map-urban/12345678/'})
  const table={schema:1,country:'ES',asOf:drives.asOf}
  const menu=make()
  const env={MAP_SITE_ORIGIN:'',MAP_WORLD_DIR:'',MAP_CONTEXT_DIR:dir,
    MAP_DRIVE_TIMES:save('main.json',{...table,rows:[[1,40,-3,[[2,45]]],[2,40.5,-3,[]]]}),
    MAP_ORIGIN_DRIVES:save('extra.json',{...table,rows:[[1,40,-3,[]],
      ...rows.slice(0,3).map(p=>[p.id,p.lat,p.lon,[[1,times.get(p.id)]]])]}),
    MAP_COMMUTE_MENU:save('menu.json',menu)}
  const previous=new Map(Object.keys(env).map(key=>[key,process.env[key]]))
  t.after(()=>{
    for(const [key,value] of previous){
      if(value===undefined)delete process.env[key]
      else process.env[key]=value
    }
  })
  Object.assign(process.env,env)
  const files=await import('./files.mjs?departure-test')
  const promoted={...rows[0],slug:'fourth'}
  const live={place:id=>id===4?promoted:cities.place(id),slug:key=>key==='fourth'?promoted:cities.slug(key)}
  const index=files.loadDepartures(live,'child',{primaryVersion:'v'})
  assert.equal(index.place(4),undefined)
  assert.equal(index.entries.some(e=>e.value==='4'),false)
  assert.equal(index.slug('from-4'),promoted)
  assert.equal(index.slug('fourth'),promoted)
  assert.deepEqual([...index.commute],[1])
  assert.equal(files.drivingFor(promoted).from(promoted,live.place),undefined)
  const remaining=index.slug('from-5')
  assert.equal(files.drivingFor(remaining).from(remaining,live.place).get(1),35)
  assert.equal(index.entries.find(e=>e.value==='7').radius,'25')
  assert.equal(files.loadDepartures(live,'child'),null)
  assert.equal(files.loadDepartures(live,'child',{primaryVersion:'other'}),null)
  assert.equal(readFileSync(env.MAP_COMMUTE_MENU,'utf8'),JSON.stringify(menu))
})
