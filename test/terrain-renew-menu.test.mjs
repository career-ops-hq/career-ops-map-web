import test from 'node:test'
import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {copyFileSync,existsSync,mkdirSync,mkdtempSync,readFileSync as read,readdirSync,realpathSync,rmSync,
  statSync,symlinkSync,writeFileSync as write} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {fileURLToPath,pathToFileURL} from 'node:url'
import {distanceKm} from '../search-geography.mjs'
import {indexDrives} from '../experiments/terrain/build/index-drive.mjs'
import {departureIndex,makeMenu} from '../experiments/terrain/departures.mjs'
import {drivingIndex,packDriving} from '../experiments/terrain/driving-table.mjs'
import {readAtlas} from '../experiments/terrain/release.mjs'
import {sha} from '../experiments/terrain/world-grid.mjs'

const tool=name=>fileURLToPath(new URL('../experiments/terrain/build/'+name+'.mjs',import.meta.url))
const origin='https://atlas.example',release='a'.repeat(24),edition='b'.repeat(24)
const built='2026-03-10T00:00:00Z',version=Date.parse(built).toString(36)+'-r'+edition
const town=id=>({id,country:'ES',region:'11',name:'Town '+id,lon:-3,
  lat:id===8?46:id===6||id===10?41+id/100:40+id/100})
const json=path=>JSON.parse(read(path))
const save=(path,value)=>write(path,JSON.stringify(value))
const inventory=dir=>readdirSync(dir).sort().map(file=>[file,sha(read(join(dir,file)))])

// Put only the two modules that resolve data relative to themselves next
// to the synthetic closed edition. All readers and CLI code run unmodified.
function catalog(root,places){
  const dir=join(root,'data','editions',edition)
  mkdirSync(dir,{recursive:true})
  const db=new DatabaseSync(join(dir,'catalog.sqlite'))
  try{
    db.prepare('attach ? as cities').run(join(dir,'cities.sqlite'))
    db.prepare('attach ? as brands').run(join(dir,'brands.sqlite'))
    db.exec(`create table metadata(json);
      create virtual table words using fts5(title,company,location,tags,content='');
      create table brands.edition(id);
      create table cities.info(built);
      create table cities.places(id integer primary key,country,name,region,lat,lon);
      create table cities.links(card,city)`)
    db.prepare('insert into metadata values(?)').run(JSON.stringify({built}))
    db.prepare('insert into brands.edition values(?)').run(edition)
    db.prepare('insert into cities.info values(?)').run(built)
    for(const {id,country,name,region,lat,lon} of places){
      db.prepare('insert into cities.places values(?,?,?,?,?,?)').run(id,country,name,region,lat,lon)
      db.prepare('insert into cities.links values(?,?)').run(id,id)
    }
  }finally{db.close()}
  save(join(dir,'slugs.json'),places.map(p=>[p.id,p.slug||'town-'+p.id]))
  const files={}
  for(const name of ['catalog','cities','brands'])files[name]={bytes:statSync(join(dir,name+'.sqlite')).size}
  save(join(dir,'manifest.json'),{schema:1,id:edition,built,files,slugs:sha(read(join(dir,'slugs.json')))})
  write(join(root,'data','countries.csv'),'code,lat,lon\nES,40,-3\n')
  const redirect={}
  for(const name of ['catalog.mjs','map-edition.mjs']){
    const source=new URL('../'+name,import.meta.url),copy=join(root,name)
    copyFileSync(source,copy)
    redirect[source.href]=pathToFileURL(copy).href
  }
  return 'data:text/javascript,'+encodeURIComponent(`
    import {registerHooks} from 'node:module'
    const copies=new Map(Object.entries(${JSON.stringify(redirect)}))
    const originals=new Map([...copies].map(([a,b])=>[b,a]))
    registerHooks({resolve(name,context,next){
      const parentURL=originals.get(context.parentURL)||context.parentURL
      const result=next(name,{...context,parentURL})
      return copies.has(result.url)?{...result,url:copies.get(result.url)}:result
    }})
  `)
}

function fixture(t,{collision=false}={}){
  const root=mkdtempSync(join(realpathSync(tmpdir()),'renew-menu-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const input=join(root,'runtime'),out=join(root,'next')
  mkdirSync(input)
  const places=[town(1),{...town(2),lat:40.21},town(3),town(10)]
  if(collision)places[0].slug='from-6'
  const preload=catalog(join(root,'application'),places)
  const rows=[3,4,5,6,7,8,9].map(town)
  Object.assign(rows[1],{aliases:['Other name'],population:123})
  save(join(root,'one.json'),rows.slice(0,3))
  save(join(root,'two.json'),rows.slice(3))
  const table=(asOf,links,key)=>packDriving({schema:1,country:'ES',asOf,
    rows:links.map(([id,...times])=>[id,town(id).lat,-3,times]),routes:[[links[0][0],key.repeat(24)]]})
  const main=table('2026-03-01',[[1,[2,30]],[2,[1,45]],[10,[1,60]]],'1')
  const supplement=table('2026-03-02',[[3,[1,30]],[4,[1,45]],[5,[2,30]],[6,[10,60]],
    [7],[8],[9,[1,30]],[1],[2],[10]],'2')
  const path=join(root,'main.drive')
  write(path,main)
  indexDrives([path],join(root,'times.sqlite'))
  copyFileSync(join(root,'times.sqlite'),join(input,'times.sqlite'))
  const drives=drivingIndex(main),extra=drivingIndex(supplement)
  const previous=makeMenu({version:'old',places:[town(1),town(2)],rows,drives,extra,distanceKm})
  const world='/map-urban/1234567890abcdef/'
  write(join(input,'extra.drive'),supplement)
  save(join(input,'menu.json'),previous)
  save(join(input,'index.json'),{countries:['ES'],grids:{},path:'/map-urban/12345678/'})
  save(join(input,'world.json'),{format:1,base:sha(read(join(input,'index.json'))),path:world})
  save(join(input,'atlas.json'),{format:1,release,world,inventory:sha('fixture'),
    hashes:Object.fromEntries(inventory(input)),countries:['ES'],dates:[drives.asOf,extra.asOf],
    counts:{cells:1,sheets:256,networks:2,origins:8,estimates:8}})
  const command=(name,args,env)=>spawnSync(process.execPath,[
    '--permission','--allow-fs-read=*','--allow-fs-write='+root,'--import',preload,tool(name),...args
  ],{cwd:root,encoding:'utf8',env:{MAP_EDITION:edition,...env}})
  const run=(args=['runtime','next','one.json','two.json'],env={})=>
    command('renew-menu',args,{MAP_ATLAS_ORIGIN:origin,...env})
  const reference=()=>{
    const file=join(root,'reference.json')
    const result=command('commute-menu',[file,join(root,'one.json'),join(root,'two.json')],{
      MAP_CONTEXT_DIR:input,MAP_DRIVE_TIMES:join(input,'times.sqlite'),MAP_ORIGIN_DRIVES:join(input,'extra.drive')
    })
    assert.equal(result.status,0,result.stderr)
    return read(file)
  }
  return {root,input,out,run,reference,drives,extra,previous,places}
}

test('the CLI renews both kinds of departure against the selected closed cities, keeping the public atlas',t=>{
  const {input,out,run,reference,previous,places,drives,extra}=fixture(t)
  const cities={place:id=>places.find(p=>p.id===id),slug:()=>undefined}
  const config={version,cities,drives,extra}
  assert.throws(()=>departureIndex(previous,config),/Wrong commute menu edition/)
  assert.deepEqual(previous.commute,[1,2])
  assert.equal(previous.origins.some(p=>p.id===6),false)
  const source=inventory(input),atlas=readAtlas(input,origin)
  const result=run(undefined,{MAP_DRIVE_TIMES:'missing',MAP_ORIGIN_DRIVES:'missing',MAP_COMMUTE_MENU:'missing'})
  assert.equal(result.status,0,result.stderr)
  assert.equal(result.stderr,'')
  const report=JSON.parse(result.stdout)
  assert.deepEqual(report,{release,timedCities:1,candidates:7,departures:5,driving:3,distance:2})
  assert.deepEqual(inventory(input),source)
  assert.equal(readAtlas(out,origin).url,atlas.url)
  assert.deepEqual(readdirSync(out).sort(),[...atlas.files].sort())
  assert.ok(reference().equals(read(join(out,'menu.json'))))
  const before=json(join(input,'atlas.json'))
  before.hashes['menu.json']=sha(read(join(out,'menu.json')))
  assert.deepEqual(json(join(out,'atlas.json')),before)
  for(const file of ['index.json','world.json','times.sqlite','extra.drive']){
    assert.ok(read(join(input,file)).equals(read(join(out,file))))
    assert.notEqual(statSync(join(input,file)).ino,statSync(join(out,file)).ino)
  }
  const menu=json(join(out,'menu.json')),index=departureIndex(menu,config)
  assert.equal(index.slug('from-3'),cities.place(3))
  assert.deepEqual(menu.commute,[10])
  assert.deepEqual(menu.origins.map(p=>[p.id,p.drive||p.radius]),[[4,'45'],[5,'25'],[6,'60'],[7,'25'],[9,'30']])
  assert.deepEqual(menu.origins[0].aliases,['Other name'])
  assert.equal(menu.origins[0].population,123)
  assert.equal(menu.origins[1].drive,undefined)
  assert.equal(extra.from(index.place(6),cities.place).get(10),60)
})

function rejected({root,input,out,run},args,env){
  const before=inventory(input),files=readdirSync(root).sort()
  const result=run(args,env)
  assert.equal(result.status,1)
  assert.equal(result.stdout,'')
  assert.ok(result.stderr&&!result.stderr.includes(root)&&!result.stderr.includes('Town '))
  assert.deepEqual(inventory(input),before)
  assert.deepEqual(readdirSync(root).sort(),files)
  assert.equal(existsSync(out),false)
}

test('one combined names file and an identical renewal produce the same runtime',t=>{
  const {root,out,run}=fixture(t)
  const first=run()
  assert.equal(first.status,0,first.stderr)
  const rows=['two.json','one.json'].flatMap(name=>json(join(root,name)))
  save(join(root,'all.json'),rows)
  const replay=run(['next','again','all.json'])
  assert.equal(replay.status,0,replay.stderr)
  assert.equal(replay.stdout,first.stdout)
  assert.deepEqual(inventory(join(root,'again')),inventory(out))
})

test('a moved departure loses its stale driving time but keeps distance to current workplaces',t=>{
  const {root,out,run,reference}=fixture(t)
  const path=join(root,'one.json')
  const names=json(path).filter(p=>p.id!==3) // Now a regular catalog city.
  save(path,names.map(p=>p.id===4?{...p,lat:40.12}:p))
  const result=run()
  assert.equal(result.status,0,result.stderr)
  const file=join(out,'menu.json'),menu=json(file)
  assert.ok(reference().equals(read(file)))
  const moved=menu.origins.find(p=>p.id===4)
  assert.equal(moved.lat,40.12)
  assert.equal(moved.drive,undefined)
  assert.equal(moved.radius,'25')
  assert.equal(menu.origins.some(p=>p.id===3),false)
})

test('requires a pinned closed edition and the exact HTTPS atlas origin in a local process',t=>{
  const f=fixture(t)
  for(const env of [{MAP_EDITION:''},{MAP_EDITION:'base'},{MAP_EDITION:'c'.repeat(24)},
    {MAP_PRIVATE_EDITION_ROOT:f.root},{MAP_SITE_ORIGIN:'https://site.example'},
    {MAP_ATLAS_ORIGIN:''},{MAP_ATLAS_ORIGIN:origin+'/path'}])rejected(f,undefined,env)
  rejected(f,['runtime','next'])
})

test('a destination cannot already exist or point inside the original runtime',t=>{
  const f=fixture(t)
  mkdirSync(join(f.root,'empty'))
  symlinkSync(f.input,join(f.root,'alias'),'dir')
  symlinkSync(f.out,join(f.root,'dangling'),'dir')
  for(const dest of ['empty','runtime','one.json','dangling','runtime/nested','alias/nested'])
    rejected(f,['runtime',dest,'one.json','two.json'])
  if(existsSync(join(f.root,'Runtime')))rejected(f,['runtime','Runtime/nested','one.json','two.json'])
  assert.deepEqual(readdirSync(join(f.root,'empty')),[])
})

test('bad names and new city slug collisions cannot publish even a partial runtime',t=>{
  const f=fixture(t)
  const invalid=join(f.root,'invalid.json')
  for(const bad of ['{"name":"Town 1"',JSON.stringify(town(11)),'[]',JSON.stringify([{...town(4),lat:91}])]){
    write(invalid,bad)
    rejected(f,['runtime','next','invalid.json'])
  }
  rejected(f,['runtime','next','one.json','two.json','one.json'])
  rejected(fixture(t,{collision:true}))
})

test('a missing list cannot silently discard a previously available departure',t=>{
  const f=fixture(t)
  rejected(f,['runtime','next','one.json'])
  const file=join(f.root,'two.json')
  save(file,json(file).map(p=>p.id===7?{...p,country:'PT'}:p))
  rejected(f)
})

test('a bare atlas or a city index from a different catalog date cannot be renewed',t=>{
  const f=fixture(t)
  const path=join(f.input,'atlas.json'),metadata=json(path)
  const {hashes}=metadata
  const bare={...hashes}
  delete bare['extra.drive']
  delete bare['menu.json']
  save(path,{...metadata,hashes:bare})
  assert.equal(readAtlas(f.input,origin).extra,undefined)
  rejected(f)
  save(path,metadata)
  const cities=new DatabaseSync(join(f.root,'application','data','editions',edition,'cities.sqlite'))
  try{cities.exec("update info set built='2026-03-11T00:00:00Z'")}finally{cities.close()}
  rejected(f)
})

test('mixed dates, altered files and malformed regions are rejected before publication',t=>{
  const f=fixture(t),path=join(f.input,'atlas.json')
  const atlas=json(path)
  save(path,{...atlas,dates:['2026-03-01']})
  rejected(f)
  save(path,{...atlas,counts:{...atlas.counts,networks:99}})
  rejected(f)
  save(path,atlas)
  const db=new DatabaseSync(join(f.input,'times.sqlite'))
  try{db.exec("update regions set data=x'01'")}finally{db.close()}
  rejected(f)
  // Even a fresh outer digest must not let a broken lazy region silently
  // remove a driving option that was available in the previous edition.
  atlas.hashes['times.sqlite']=sha(read(join(f.input,'times.sqlite')))
  save(path,atlas)
  readAtlas(f.input,origin)
  rejected(f)
})
