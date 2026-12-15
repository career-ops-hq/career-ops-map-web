// Read-only handoff check. Work entirely from one exported directory, so an
// integrator can verify the exact build without SQLite, secrets or a running API.
import assert from 'node:assert/strict'
import {readFileSync,readdirSync,lstatSync} from 'node:fs'
import {join,relative,resolve} from 'node:path'
import {gzipSync} from 'node:zlib'
import {JSDOM} from 'jsdom'
import {digest} from './artifacts.mjs'

// A country hint adds one request. Charge the largest possible response and
// count preloads once, even when the stylesheet also references the same font.
export function landingBudget(html,doc,hints,read){
  const paths=new Set([...doc.querySelectorAll('script[src],link[rel=preload],link[rel=stylesheet],link[rel=icon]')].map(el=>el.src||el.href))
  const favicon=doc.querySelector('link[rel=icon]').href
  if(favicon.startsWith('data:'))paths.delete(favicon)
  for(const sheet of doc.querySelectorAll('link[rel=stylesheet]')){
    const css=read(sheet.href).toString()
    for(const [,url] of css.matchAll(/url\(\s*["']?([^"')]+)["']?\s*\)/g))if(!url.startsWith('data:'))paths.add(url)
  }
  let wire=gzipSync(html).length
  for(const path of paths){
    const bytes=read(path)
    wire+=/\.(js|css|svg)$/.test(path)?gzipSync(bytes).length:bytes.length
  }
  const largest=Math.max(...hints.map(rule=>gzipSync(read(rule.destination)).length))
  assert(hints.length>0&&paths.size+2<=10&&wire+largest<500000,'Check country hints and the ten-request, 500 KB landing budget')
  return {paths,wire,largest}
}

function origin(value,example){
  const url=new URL(value)
  assert(url.origin===value&&url.protocol==='https:','Expected a plain HTTPS origin')
  const placeholder=/(^|\.)(example\.(org|net|com)|example|test|invalid|localhost|local|ts\.net)$/.test(url.hostname.replace(/\.$/,''))||
    /^127\.|^\[::1\]$|^0\.0\.0\.0$/.test(url.hostname)
  if(!example)assert(!placeholder,'Example or private origin '+value+'. Rebuild with public origins or pass --example to inspect a rehearsal.')
  return value
}

export function checkExport(directory,{example=false,requireHome=false,env={}}={}){
  const root=resolve(directory)
  assert(lstatSync(root).isDirectory(),'Pass the generated directory, not the parent dist folder')
  // Only read regular files found in this tree. Never follow a URL or a
  // symlink, even if a manifest in the supplied export points elsewhere.
  const files=new Set()
  for(const entry of readdirSync(root,{recursive:true,withFileTypes:true})){
    if(entry.isDirectory())continue
    assert(entry.isFile(),'Unexpected link or special file in export')
    files.add('/'+relative(root,join(entry.parentPath,entry.name)).replaceAll('\\','/'))
  }
  function read(path){
    assert(files.has(path),'Missing static resource '+path)
    return readFileSync(join(root,path))
  }
  const json=path=>JSON.parse(read(path))
  const html=read('/landing.html').toString()
  const doc=new JSDOM(html).window.document
  const config=JSON.parse(doc.querySelector('#map-data').textContent)
  const home=doc.querySelector('meta[property="og:url"]').content
  const site=origin(new URL(home).origin,example),api=origin(config.api,example)
  assert.equal(home,site+'/map')
  assert.notEqual(api,site)
  if(env.MAP_SITE_ORIGIN)assert.equal(site,env.MAP_SITE_ORIGIN)
  if(env.MAP_API_ORIGIN)assert.equal(api,env.MAP_API_ORIGIN)
  const version=json('/map-version.json').version
  assert(version&&config.version===version&&json(config.entityIndex).version===version,'Mixed catalog editions')
  const rules=json('/vercel.json').rewrites
  for(const suffix of ['','/:image']){
    const source='/map/:role/:area'+suffix
    assert.equal(rules.find(r=>r.source===source)?.destination,api+source)
  }
  const hints=rules.filter(r=>r.source==='/map-country.json')
  const {paths,wire,largest}=landingBudget(html,doc,hints,read)
  const indexHome=doc.querySelector('meta[name=robots]').content==='index,follow'
  if(requireHome)assert(indexHome,'The landing still has noindex. Rebuild with --index-home for the public launch.')
  if(indexHome)assert.equal(doc.querySelector('link[rel=canonical]')?.href,home)
  const locations=[...read('/map-sitemap.xml').toString().matchAll(/<loc>(.*?)<\/loc>/g)].map(m=>m[1])
  const companies=json(config.companyIndex)
  const expected=[...(indexHome?[home]:[]),home+'/companies',...companies.filter(c=>c.seo).map(c=>site+c.path)]
  assert.deepEqual(locations.sort(),expected.sort(),'Sitemap and indexable pages disagree')

  // Compare the outbound inventory with the company manifest. Extra logs,
  // private indexes or a half-copied pair of social cards fail this check.
  const known=new Set(['/landing.html','/map-sitemap.xml','/map-version.json','/vercel.json','/map-companies/index.html'])
  const featured=new Set()
  for(const rule of rules){
    if(rule.destination!=='/map-companies/:slug/:image')continue
    const group=rule.source.match(/^\/map\/company\/:slug\(([^)]+)\)\/:image$/)
    assert(group,'Unexpected static poster route')
    for(const slug of group[1].split('|'))featured.add(decodeURIComponent(slug))
  }
  let posters=0,assets=0
  for(const c of companies){
    const dir='/map-companies/'+c.slug
    known.add(dir+'/index.html')
    if(!featured.delete(c.slug))continue
    for(const [name,w,h] of [['preview',1200,630],['story',1080,1920]]){
      const path=dir+'/'+name+'.png',bytes=read(path)
      assert(bytes.readUInt32BE(16)===w&&bytes.readUInt32BE(20)===h,path)
      known.add(path)
      posters++
    }
  }
  assert.equal(featured.size,0,'Static poster rules include an unknown company')
  for(const path of known)assert(files.has(path),'Missing '+path)
  for(const path of files){
    if(!known.has(path))assert.match(path,/^\/map-assets\/[0-9a-f]{24}-[\w-]+\.(js|css|json|woff2|svg|png|jpg|m4a|webm|webp)$/)
    const bytes=read(path)
    if(!known.has(path)){
      assert(path.startsWith('/map-assets/'+digest(bytes)+'-'),'Corrupt asset '+path)
      assets++
    }
    // Verify deferred references too. These include the company pages, logo
    // tiles and entity partitions that are outside the first navigation.
    if(/\.(html|css|js|json)$/.test(path)){
      const source=bytes.toString()
      for(const [url] of source.matchAll(/\/map-assets\/[0-9a-f]{24}-[\w-]+\.[a-z0-9]+/g)){
        assert(files.has(url),'Missing '+url+' referenced by '+path)
      }
    }
  }
  return {site,api,version,indexHome,files:files.size,assets,companies:companies.length,posters,
    sitemap:locations.length,requestsWithCountry:paths.size+2,bytesWithCountry:wire+largest}
}

if(import.meta.main){
  const args=process.argv.slice(2)
  const dirs=args.filter(arg=>!['--example','--index-home'].includes(arg))
  if(dirs.length!==1)throw Error('Usage: node check-export.mjs <directory> [--example] [--index-home]')
  try{
    const report=checkExport(dirs[0],{example:args.includes('--example'),requireHome:args.includes('--index-home'),env:process.env})
    console.log(JSON.stringify(report,null,2))
  }catch(error){
    console.error(error.message)
    process.exitCode=1
  }
}
