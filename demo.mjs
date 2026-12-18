// Start the real map on synthetic inputs. The server resolves its edition
// relative to its own modules, so give the demo a separate throwaway root.
// No entry point points at the contributor's current data or output folders.
import {cpSync,lstatSync,mkdtempSync,readdirSync,readFileSync,rmSync,symlinkSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {pathToFileURL} from 'node:url'
import {parseArgs} from 'node:util'
import assert from 'node:assert/strict'
import {writeDemoCatalog} from './test/demo-catalog.mjs'
import {referenceCountries} from './test/reference-countries.mjs'

const {values}=parseArgs({options:{check:{type:'boolean'},ui:{type:'string'},port:{type:'string',default:'3211'}}})
if(values.ui!==undefined&&!['mobile','desktop'].includes(values.ui))throw Error('Use --ui mobile or --ui desktop')
const port=Number(values.port)
if(!Number.isInteger(port)||port<1||port>65535)throw Error('Use --port with a port number')
const root=import.meta.dirname
const work=mkdtempSync(join(tmpdir(),'career-ops-demo-'))
process.on('exit',()=>{
  process.chdir(root)
  rmSync(work,{force:true,recursive:true})
})
for(const signal of ['SIGINT','SIGTERM'])process.once(signal,()=>process.exit(0))
for(const key of Object.keys(process.env)){
  if(key.startsWith('MAP_')||key.startsWith('LOGO_DEV_'))delete process.env[key]
}
process.env.MAP_LOGO_LIMIT='0'

// Copy source and public assets only. Never copy a checkout's catalog, local
// overrides, generated exports or credentials into the demo.
const stats=writeDemoCatalog(join(work,'data'))
writeFileSync(join(work,'data/countries.csv'),referenceCountries())
symlinkSync(join(root,'node_modules'),join(work,'node_modules'),'junction')
const modules=readdirSync(root).filter(name=>/^[a-z-]+\.mjs$/.test(name))
for(const path of [...modules,'package.json','package-lock.json','data/places.mjs',
  'data/geo/world.geojson','data/geo/regions.txt','data/geo/subdivisions.json','public','experiments/story','experiments/entities']){
  cpSync(join(root,path),join(work,path),{recursive:true,filter:src=>{
    const name=src.slice(root.length+1)
    if(name==='public/company-data.js'||name.includes('/.')||name.endsWith('.env'))return false
    const stat=lstatSync(src)
    return stat.isDirectory()||stat.isFile()&&/\.(m?js|html|css|json|geojson|txt|csv|svg|webp|png|jpg|webm|m4a|woff2)$/.test(name)
  }})
}
const index=join(work,'public/index.html')
writeFileSync(index,readFileSync(index,'utf8').replaceAll('career-ops<span>.org/</span>map','career-ops<span> / </span>demo')
  // The standalone fictional catalog keeps the ordinary links to the guide.
  .replace('<script defer src="/intake.js"></script>','')
  .replace(/<h1>.*?<\/h1>/,'<h1>Fictional jobs <span>in real cities.</span> <i>Local development demo.</i></h1>'))
console.log('Local demo ·',stats.total,'fictional postings ·',stats.boards,'fictional employers')
const offline=values.check||values.ui
process.argv.splice(2,Infinity,String(port),'--story-trial','--offline-demo',...offline?['--in-process']:[])
const {serveMap}=await import(pathToFileURL(join(work,'server.mjs')))

// Exercise the HTTP handler without binding a port. Use the same path for
// worker startup, FTS, city radii, employer decoration and social previews.
if(values.check){
  async function get(url){
    let status=200,body
    await serveMap({method:'GET',url,headers:{host:'127.0.0.1:'+port},socket:{remoteAddress:'127.0.0.1'}},{
      set statusCode(code){status=code},writeHead(code){status=code},setHeader(){},
      end(value){body=Buffer.from(value||'')}
    })
    assert.equal(status,200,url)
    return body
  }
  // The public renderer imports the catalog through company profiles. Load
  // it from the isolated demo so a plain checkout needs no operator data.
  const {publicDocuments}=await import(pathToFileURL(join(work,'single-origin.mjs')))
  const text=readFileSync(join(work,'public/index.html'),'utf8')
  let label
  const companies={index:[],entries:new Map()}
  const docs=publicDocuments({page:()=>text,templates:{cover:'/cover.png',icons:''},companies},
    'https://example.test',{built:'2026-03-01',total:stats.total,boards:stats.boards,version:'tiny'},()=>label)
  const initial=docs.home
  assert.equal(docs.home,initial)
  label='99.4K'
  const updated=docs.home
  assert.equal(docs.home,updated)
  assert.notEqual(updated.hash,initial.hash)
  assert(updated.bytes.toString().includes('data-stars="99.4K"'))

  const page=(await get('/map')).toString()
  assert(page.includes('Fictional jobs')&&page.includes('story-trial.js')&&page.includes('entity-search'))
  const data=JSON.parse(page.match(/id="map-data" type="application\/json">(.*?)<\/script>/s)[1])
  assert.equal(data.initial[''].total,stats.total)
  assert(data.professions.length>4)
  const params=new URLSearchParams({q:'Data engineer',country:'ES',city:'3117735',radius:'50'})
  const result=JSON.parse(await get('/api/map?'+params))
  const totals=result.vicinity.totals
  assert(totals[0]>0&&totals[0]<totals[25]&&totals[25]<totals[50]&&totals[50]<totals[100])
  assert(result.cards.every(c=>new URL(c.url).hostname.endsWith('.example')&&c.org&&c.logo))
  const terms=[['city','3109718'],['company','Santander Studio Demo']]
  const combined=JSON.parse(await get('/api/map?'+new URLSearchParams({entities:JSON.stringify(terms)})))
  assert(combined.matches>0&&combined.cards.every(c=>c.company==='Santander Studio Demo'))
  assert((await get('/map/company/santander-studio-demo')).length>1000)
  const png=await get('/map/data-engineer/madrid/preview.png')
  assert.equal(png.readUInt32BE(16),1200)
  console.log('Demo map, entity filters, radius, company page and social preview passed')
}

// Run the same story harness as the release, inside the throwaway edition.
// The harness routes requests directly to serveMap and closes its DOM on exit.
if(values.ui){
  for(const key of ['REVIEW','FINALE','ORBIT_GRID','CHAPTER','ROUTES','REPLAY','TEMPO','FPS','VICINITY'])delete process.env[key]
  process.env.ORBIT=values.ui
  await import(pathToFileURL(join(work,'experiments/story/check.mjs')))
}
