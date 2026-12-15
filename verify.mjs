// Smoke test an installed edition or a staged candidate against the actual handler.
// Build the expected totals independently from the sealed database.
import {mapEdition,review} from './map-edition.mjs'
import {DatabaseSync} from 'node:sqlite'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {runInNewContext} from 'node:vm'

const db=new DatabaseSync(mapEdition().catalog,{readOnly:true})
const actual=JSON.parse(db.prepare('select json from metadata').get().json)
const count=table=>db.prepare('select count(*) n from '+table).get().n
for(const table of ['card','facts','words'])assert.equal(count(table),actual.total)
assert.equal(count("facts where geo!=''"),actual.mapped)
assert.equal(count('facts where day between 0 and 6'),actual.recent)
assert.equal(count('facts where remote=1'),actual.remote)
const offline=process.argv.includes('--in-process')
const manifest=mapEdition().manifest
if(manifest){
  assert.equal(actual.seal,manifest.hash)
  assert.equal(actual.total,manifest.listed)
  assert.equal(actual.boards,manifest.boards)
}else if(!offline){
  const source=process.argv[2]||process.env.MAP_CATALOG_ROOT||'data/publication'
  const index=JSON.parse(readFileSync(source+'/index.json'))
  if(actual.built===index.built_at)assert.equal(actual.total,index.totals.listed)
  else console.warn('Use npm run catalog -- status to compare joined editions.')
}
const base=offline?'http://127.0.0.1:'+process.argv[2]:process.argv[3]||'http://127.0.0.1:3211'
const serve=offline?(await import('./server.mjs')).serveMap:null
// The offline variant avoids a TCP listener during preparation. It must still
// traverse the same routing and validation code as the running preview.
async function fetch(input,options){
  if(!serve)return globalThis.fetch(input,options)
  const {host,pathname,search}=new URL(input)
  const req={method:'GET',url:pathname+search,headers:{host,...Object.fromEntries(new Headers(options?.headers))},socket:{remoteAddress:'127.0.0.1'}}
  const headers=new Headers()
  let status=200,response
  await serve(req,{
    set statusCode(code){status=code},
    setHeader:(key,value)=>headers.set(key,value),
    writeHead(code,values){status=code;for(const [k,v] of Object.entries(values||{}))headers.set(k,v)},
    end(data){response=new Response(data,{status,headers})}
  })
  return response
}
async function get(args){
  const res=await fetch(base+'/api/map?'+new URLSearchParams(args))
  assert(res.ok,JSON.stringify(args)+' · '+res.status)
  return res.json()
}
const world=await get({})
assert.equal(world.total,actual.total)
assert.equal(world.total-world.unplaced,actual.mapped)
assert.equal(world.meta.built,actual.built)
assert.equal(world.meta.version,Date.parse(actual.built).toString(36)+'-'+mapEdition().version)
// Stable posting links must stay valid across a catalog update, while an old
// edition-local row number must never resolve to a different role.
if(manifest&&offline){
  const examples=await (await fetch(base+'/brand-preview.json')).json()
  assert.equal(new Set(examples.map(c=>c.org)).size,manifest.stats.verified)
  const sample=examples.find(c=>c.org&&c.logo)
  assert(sample)
  assert.equal((await get({org:sample.org})).total,sample.jobs)
  assert.equal((await fetch(base+sample.path)).status,200)
  assert.equal((await fetch(base+'/api/map?snapshot=expired')).status,410)
  assert.equal((await fetch(base+'/map/all-roles/world?job=1&v=expired')).status,410)
  assert.equal((await fetch(base+'/map/all-roles/world?job=1')).status,400)
  const {edition}=await import('./map-edition.mjs')
  const prior=edition(manifest.parent)
  const oldVersion=Date.parse(prior.built).toString(36)+'-'+prior.version
  const previous=new DatabaseSync(prior.catalog,{readOnly:true})
  try{
    const candidates=previous.prepare('select rowid id,url,company,title from card limit 100').all()
    const lookup=db.prepare('select rowid id from card where url=? and company=? and title=? limit 2')
    let matched=false
    for(const row of candidates){
      const fresh=lookup.all(row.url,row.company,row.title)
      if(fresh.length!==1||fresh[0].id===row.id)continue
      const redirect=await fetch(base+'/map/all-roles/world?job='+row.id+'&v='+oldVersion)
      assert.equal(redirect.status,302)
      const next=new URL(redirect.headers.get('location'),base)
      assert.equal(next.searchParams.get('v'),world.meta.version)
      assert.equal(Number(next.searchParams.get('job')),fresh[0].id)
      assert.equal((await get(next.searchParams)).job.url,row.url)
      matched=true
      break
    }
    if(!matched)console.log('No changed rowids in the first 100 cards')
  }finally{previous.close()}
}
// Only editions that include reviewed location fixes can assert the corrected URLs,
// countries and city filters.
if(mapEdition().version!=='geo1'){
  const checked=manifest?(review?.corrections||[]).filter(row=>manifest.corrections.includes(row.url)):review.corrections
  for(const row of checked){
    const id=db.prepare('select rowid id from card where url=?').get(row.url).id
    const params={q:row.name,employer:row.company,exact:'1'}
    const job=await get({...params,v:world.meta.version,job:id,country:row.country,city:row.city})
    assert.equal(job.job.location,row.name+', '+row.region)
    assert.equal(job.job.geo,row.country)
    assert.deepEqual(job.job.cities,[row.city])
    assert(job.cards.some(c=>c.id===id))
    const old=await get({...params,country:row.oldCountry})
    assert(!old.cards.some(c=>c.id===id))
    assert.equal(old.matches,(await get({...params,country:row.oldCountry,count:'1'})).matches)
  }
  console.log('Checked reviewed location filters, city links and posting URLs',checked.length)
}
assert.equal(world.countries.length,new Set(world.countries.map(c=>c.code)).size)
// Cross-check geographic counts against the catalog and verify recent and remote
// filters independently of title search.
for(const p of world.countries){
  assert(Number.isFinite(p.lat)&&Number.isFinite(p.lon))
  const n=db.prepare('select count(*) n from words where words match ?').get('tags:c'+p.code).n
  assert.equal(p.n,n,p.name)
}
assert.equal((await get({country:'XX'})).matches,world.unplaced)
assert.equal((await get({remote:1})).matches,actual.remote)
const recent=await get({week:1})
assert.equal(recent.matches,actual.recent)
assert(recent.cards.every(c=>c.posted&&Date.parse(actual.built)-Date.parse(c.posted)<7*86400000))
const roles={q:'Data engineer',scope:'title'}
const all=await get(roles)
const spain=await get({...roles,country:'ES'})
assert.equal(all.countries.find(p=>p.code==='ES').n,spain.matches)
const later=await get({...roles,country:'ES',offset:10})
const pages=[...spain.cards,...later.cards]
assert.equal(new Set(pages.map(c=>c.id)).size,pages.length)
for(const c of pages){
  assert(c.geo.split(' ').includes('ES'))
  assert(/\bdata\b/i.test(c.title)&&/\bengineer\b/i.test(c.title))
  assert(/^https?:\/\//i.test(c.url))
}
const remote=await get({...roles,country:'ES',remote:1})
assert(remote.matches<=spain.matches)
assert.equal((await get({q:'xqzxyzxqzzzz'})).matches,0)
db.prepare('attach ? as cities').run(mapEdition().cities)
// Check the world dictionary, then drill down through the same countries, cities and
// pages as the client.
const towns=await get({cities:'world'})
assert.equal(towns.mapped,db.prepare('select count(distinct card) n from cities.links').get().n)
assert.equal(towns.places.length,count('cities.places'))
assert.equal(towns.places.reduce((sum,c)=>sum+c.n,0),count('cities.links'))
assert(towns.places.every(c=>c.n>0&&Math.abs(c.lat)<=90&&Math.abs(c.lon)<=180))
assert.equal(count("cities.links l left join cities.places p on p.id=l.city left join facts f on f.rowid=l.card where p.id is null or f.geo is null or instr(' '||f.geo||' ',' '||p.country||' ')=0"),0)
const es=await get({country:'ES'})
assert.equal(es.local.mapped,db.prepare("select count(distinct card) n from cities.links join cities.places on city=id where country='ES'").get().n)
assert(es.local.mapped<=es.matches)
const madrid={country:'ES',city:3117735}
const first=await get(madrid),second=await get({...madrid,offset:10})
assert.equal(first.city.name,'Madrid')
assert.equal(first.matches,es.local.places.find(p=>p.id===madrid.city).n)
const combined=[...first.cards,...second.cards]
assert.equal(new Set(combined.map(c=>c.id)).size,combined.length)
assert(combined.every(c=>c.cities.includes(madrid.city)))
assert.equal((await fetch(base+'/api/map?city=3117735&country=FR')).status,400)
const cityRole=await get({...roles,...madrid})
assert.equal(cityRole.matches,spain.local.places.find(p=>p.id===madrid.city).n)
for(const filters of [{remote:1},{week:1},{remote:1,week:1}]){
  const found=await get({...roles,...madrid,...filters})
  const expected=db.prepare('select count(*) n from cities.links join facts on facts.rowid=card where city=? and card in (select rowid from words where words match ?)'+(filters.remote?' and remote=1':'')+(filters.week?' and day between 0 and 6':'')).get(madrid.city,'title:data title:engineer').n
  assert.equal(found.matches,expected)
}
assert.equal((await get({...madrid,q:'xqzxyzxqzzzz'})).matches,0)
console.log({mapped:towns.mapped,cities:towns.places.length,esMapped:es.local.mapped,esCities:es.local.places.length,madrid:first.matches,dataEngineerMadrid:cityRole.matches})
// Probe delivery alongside search. A candidate with accurate totals is unusable if
// the HTML points at the wrong scripts or data files.
for(const path of ['/map','/map-visual','/index.html','/style.css','/earth.js','/mobile.js','/world.js','/map-engine.js','/app.js','/poster.js','/cities.js','/ambient.js','/api/land','/favicon.png','/apple-icon.png']){
  const page=await fetch(base+path)
  assert.equal(page.status,200)
  assert.match(page.headers.get('x-robots-tag'),/noindex/)
}
const initial=await (await fetch(base+'/map')).text()
if(offline&&(process.argv[2]==='3296'||process.argv.includes('--story-trial'))){
  // Shared links and the story remain in the same document after Back to story.
  const assets=initial.match(/\/map-assets\/[a-f0-9]+-story-trial\.(?:js|css)/g)
  assert.equal(assets?.length,2,'Private map needs the story stylesheet and script')
  const script=await (await fetch(base+assets.find(path=>path.endsWith('.js')))).text()
  assert.match(script,/closingSky/)
  assert.match(script,/cityControls\.vicinity/)
  if(!process.argv.includes('--classic-search')){
    const classic=await (await fetch(base+'/map?search=classic')).text()
    assert.doesNotMatch(classic,/name="entity-search"/)
    assert.match(classic,/story-trial\.js/)
    const src=initial.match(/src="(\/map-assets\/[a-f0-9]+-search.js)"/)?.[1]
    assert(src,'Private search script missing')
    const search=await (await fetch(base+src)).text()
    const path=search.match(/const entityIndex="([^"]+)"/)?.[1]
    assert(path,'Missing versioned entity index')
    const index=await (await fetch(base+path)).json()
    assert.equal(index.version,world.meta.version)
    assert.equal(index.seed.find(e=>e.value==='remote').n,actual.remote)
    const rows=await (await fetch(base+index.groups.sa)).json()
    const city=rows.find(e=>e.type==='city'&&e.cc==='ES'&&e.name==='Santander')
    if(city)assert.equal((await get({country:city.cc,city:city.value,count:1})).matches,city.n)
    const byRole=await get({entities:JSON.stringify([['role','Data engineer']]),count:1})
    assert.equal(byRole.matches,(await get({q:'Data engineer',scope:'title',count:1})).matches)
    assert.equal((await fetch(base+'/api/map?entities=invalid')).status,400)
  }
  const directory=await (await fetch(base+'/map/companies')).text()
  const company=directory.match(/href="(\/map\/company\/[^"]+)"/)?.[1]
  for(const path of ['/','/index.html','/map/','/map-visual','/map/data-engineer/world',
    '/map/data-engineer/country-es?since=1797208797','/map/data-engineer/madrid',company].filter(Boolean)){
    const response=await fetch(base+path)
    assert.equal(response.status,200,path)
    const page=await response.text()
    for(const asset of assets)assert(page.includes(asset),path+' lost '+asset)
  }
  assert.doesNotMatch(await (await fetch(base+'/map?camera=horizon')).text(),/story-trial\.js/)
}
assert.doesNotMatch(initial,/<audio\b|map-ambient-loop\./i)
assert.match(initial,/id="sound"[^>]+aria-pressed="false"/)
// Mobile browsers probe audio with short byte ranges. Verify both codecs before
// starting the geographic projection checks.
for(const [ext,type] of [['webm','audio/webm'],['m4a','audio/mp4']]){
  const path='/audio/map-ambient-loop.'+ext
  const file=readFileSync('public'+path)
  const response=await fetch(base+path)
  assert.equal(response.headers.get('content-type'),type)
  assert(Buffer.from(await response.arrayBuffer()).equals(file))
  const part=await fetch(base+path,{headers:{Range:'bytes=0-1'}})
  assert.equal(part.status,206)
  assert.equal(part.headers.get('content-range'),'bytes 0-1/'+file.length)
  assert(Buffer.from(await part.arrayBuffer()).equals(file.subarray(0,2)))
}
assert(!(await fetch(base+'/data/catalog.sqlite')).ok)
// Exercise the browser's real camera and map geometry without a DOM.
const geo=runInNewContext(readFileSync('public/earth.js','utf8')+'\n'+readFileSync('public/cities.js','utf8')+
  '\n;({cityShapes,globeProjection,countryAt,centeredCountry,clearInterior})',{fetch:path=>fetch(base+path)})
const land=await geo.cityShapes()
for(const [width,height] of [[830,542],[335,248]]){
  const scale=Math.min(width*.84/(14.2*Math.cos(39.775*Math.PI/180)),height*.76/8.25)
  function hint(x,y,zoom=1,origin='ES'){
    const projection=geo.globeProjection(x,y,scale*zoom*180/Math.PI,width/2,height/2)
    const at=(u,v)=>geo.countryAt(land,projection.inverse(u,v))
    return geo.centeredCountry(at,origin,width/2,height/2,width,height)
  }
  assert.equal(hint(1.8,46.6),'FR')
  assert.equal(hint(2.3,48.85),'FR')
  assert.equal(hint(-8.1,39.5,2.5),'PT')
  for(const [x,y,code] of [[4.5,50.7,'BE'],[8.2,46.8,'CH'],[9.2,45.46,'IT'],[8.68,50.1,'DE'],[-2.5,39.8,'ES']]){
    for(const z of [.83,1.1,1.25])assert.equal(hint(x,y,z,'FR'),code)
  }
  // A small neighbor may offer a tap while a zoom near the border stays local.
  const narrow=x=>Math.abs(x)<.04?'BE':'FR'
  assert.equal(geo.centeredCountry(narrow,'FR',0,0,1,1),'BE')
  assert.equal(geo.clearInterior(narrow,'BE',0,0,1),false)
  for(const [x,y] of [[-1.6,43.3],[-7,39.8],[-7.45,37.18],[-8,45],[-3.68,40.44],[1.57,42.56]]){
    assert.equal(hint(x,y),'')
  }
}
console.log({catalog:actual.built,cards:world.total,countries:world.countries.length,unplaced:world.unplaced,dataEngineerSpain:spain.matches,remote:remote.matches})
db.close()
