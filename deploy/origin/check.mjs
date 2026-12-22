// Run from the project or the unpacked image. No external traffic or public port.
import {createHash,generateKeyPairSync} from 'node:crypto'
import {request} from 'node:http'
import {mkdtempSync,readFileSync,readdirSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {decode} from '../../usage-report.mjs'
import {gunzipSync} from 'node:zlib'
import {resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import assert from 'node:assert/strict'
import {once} from 'node:events'

const site=process.env.MAP_SITE_ORIGIN
assert(site&&site===process.env.MAP_API_ORIGIN)
process.env.MAP_PUBLIC_CONTAINER='1'
process.env.MAP_TRUST_VERCEL='1'
process.env.MAP_CONTAINER_HOST='container.test.invalid'
process.env.VERCEL_URL='map-candidate.test.vercel.app'
delete process.env.MAP_LIVE_STARS // Never call the public site from the offline checks.
// Test a measurement-enabled image with an ephemeral recipient. Never use
// the owner's real key or record traffic for release checks.
const insights=process.env.MAP_CHECK_COUNTS!=='0'
delete process.env.MAP_DEMAND_STORAGE
delete process.env.MAP_DEMAND_PUBLIC_KEY
delete process.env.MAP_DEMAND_DIR
const keys=generateKeyPairSync('ec',{namedCurve:'prime256v1'})
const spool=mkdtempSync(resolve(tmpdir(),'map-counts-'))
if(insights){
  process.env.MAP_DEMAND_PUBLIC_KEY=keys.publicKey.export({type:'spki',format:'der'}).toString('base64url')
  process.env.MAP_DEMAND_DIR=spool
}
process.argv.push('--public-container','--in-process')
const local=path=>import(pathToFileURL(resolve(path)))
const {createMapServer}=await local('server.mjs')
const {loadSite}=await local('map-bundle.mjs')
const {containerOptions,publicPath}=await local('single-origin.mjs')
const bundle=loadSite()
for(const path of bundle.assets.keys())assert(publicPath(path),path)
const options=env=>containerOptions({site,api:site,env:{...process.env,...env}})
for(const bad of [{VERCEL_ENV:'preview'},{MAP_PUBLIC_CONTAINER:''},{MAP_BUNDLE_FILE:''},
  {MAP_EDITION:''},{MAP_CONTAINER_PREVIEW:'1'},{MAP_LOGO_LIMIT:'10'}])assert.throws(()=>options(bad))
assert.throws(()=>containerOptions({site,api:'https://split.invalid'}))
const untrusted=options({MAP_TRUST_VERCEL:''})
const mock={headers:{'x-vercel-forwarded-for':'203.0.113.42','x-vercel-ip-country':'ES'},socket:{remoteAddress:'127.0.0.1'}}
assert.equal(untrusted.country(mock),undefined)
assert.equal(untrusted.client(mock),'127.0.0.1')
assert.equal(options({}).client(mock),'203.0.113.42')
const server=createMapServer().listen(0,'127.0.0.1')
await once(server,'listening')
const {port}=server.address()
async function read(path,status=200,extra={},method='GET',body){
  const response=await new Promise((ok,fail)=>request({host:'127.0.0.1',port,path,method,headers:{
    host:process.env.MAP_CONTAINER_HOST,'accept-encoding':'gzip','x-vercel-forwarded-for':'203.0.113.1',...extra
  }},ok).on('error',fail).end(body))
  const parts=[]
  for await(const part of response)parts.push(part)
  const h=response.headers
  assert.equal(response.statusCode,status,path)
  assert(!h['set-cookie'])
  assert(!h['access-control-allow-origin'])
  if(status>=400)assert(!/public|s-maxage/.test(h['cache-control']),path)
  if(status===416){
    assert.equal(h['cdn-cache-control'],'no-store',path)
    assert.equal(h['vercel-cdn-cache-control'],'no-store',path)
  }else if(status>=400||path.startsWith('/map-country.json')||path.startsWith('/api/')){
    assert.equal(h['cdn-cache-control'],undefined,path)
    assert.equal(h['vercel-cdn-cache-control'],undefined,path)
    assert.equal(h.etag,undefined,path)
  }
  const bytes=Buffer.concat(parts)
  const raw=bytes.length&&h['content-encoding']==='gzip'?gunzipSync(bytes):bytes
  return {h,raw,bytes:bytes.length,text:()=>String(raw),json:()=>JSON.parse(raw)}
}

try{
  const {h,text,bytes}=await read('/map',200,{cookie:'demo=ignored','x-forwarded-host':'spoof.invalid'})
  assert.equal(h['x-robots-tag'],'index, follow')
  assert.match(h['cache-control'],/s-maxage=300/)
  assert.match(h['cdn-cache-control'],/max-age=300/)
  const home=text()
  assert(home.includes('name="robots" content="index,follow"')&&home.includes('rel="canonical" href="'+site+'/map"'))
  assert(!/spoof.invalid|container.test.invalid|localhost|127\.0\.0\.1/.test(home))
  assert.equal((await read('/map/',200,{host:new URL(site).host,'x-vercel-ip-country':'ES'})).text(),home)
  assert.match(home,/<a id="coreRepo" data-stars="\d+(?:\.\d)?K" href="https:\/\/github\.com\/career-ops-hq\/career-ops">/)
  const config=JSON.parse(home.match(/<script id="map-data" type="application\/json">(.*?)<\/script>/)[1])
  // These must be true before scripts run, including on a phone.
  const world=config.initial['']
  function schema(html,path,kind='WebPage'){
    assert.equal((html.match(/<h1(?:\s|>)/g)||[]).length,1,path)
    const block=html.match(/<script type="application\/ld\+json">(.*?)<\/script>/)
    assert(block,path)
    const graph=JSON.parse(block[1])['@graph']
    const page=graph.find(x=>x['@id']===site+path)
    assert.equal(page['@type'],kind)
    const trail=graph.find(x=>x['@id']===page.breadcrumb['@id'])
    assert.equal(trail.itemListElement.at(-1).item,page.url)
    assert(!graph.some(x=>x['@type']==='JobPosting'||x.license))
    return {page,graph}
  }
  const catalog=schema(home,'/map').graph.find(x=>x['@type']==='Dataset')
  assert.equal(catalog.creator['@id'],site+'/#organization')
  assert.equal(catalog.dateModified,world.meta.built)
  assert.equal(catalog.isAccessibleForFree,true)
  if(world.meta.total>=2000000)assert(home.includes('<title>Who&#39;s hiring: search millions of job postings | career-ops Map</title>'))
  const card=new URL(home.match(/property="og:image" content="([^"]+)"/)[1])
  assert.equal(card.origin,site)
  assert.match(card.pathname,/^\/map-assets\/[a-f0-9]{24}-cover\.png$/)
  assert(home.includes('name="twitter:image" content="'+card.href+'"'))
  const social=await read(card.pathname)
  assert.equal(social.h['content-type'],'image/png')
  assert.match(social.h['cache-control'],/immutable/)
  const head=await read(card.pathname,200,{},'HEAD')
  assert.equal(head.h.etag,social.h.etag)
  assert.equal(head.bytes,0)
  assert.equal(head.h['content-length'],undefined)
  assert.equal((await read(card.pathname,304,{'if-none-match':'*'},'HEAD')).bytes,0)
  assert.equal(social.raw.readUInt32BE(16),1200)
  assert.equal(social.raw.readUInt32BE(20),630)
  if(world.meta.total>=2000000)assert(home.includes('Built by the people looking. Millions of job postings'))
  assert(home.includes('<a href="/map/companies">'))
  assert(home.includes('<a href="https://career-ops.org/" class="brand"'))
  assert(home.includes('id="catalogDay" datetime="'+world.meta.built.slice(0,10)+'"'))
  assert(home.includes('id="boardCount">'+world.meta.boards.toLocaleString('en-US')+' employers'))
  assert(home.includes('id="catalog">'+world.countries.length+' countries'))
  assert(!config.privatePreview&&config.entityIndex&&config.api===site&&config.hint)
  const version=await read('/map-version.json')
  assert.equal(version.json().version,config.version)
  await read('/map-country.json',200,{'if-none-match':'*'})
  const script=home.match(/src="(\/map-assets\/([a-f0-9]+)-map\.js)"/)
  const js=await read(script[1])
  if(process.env.MAP_ATLAS_DIR){
    const atlas=config.terrain
    assert(atlas?.world&&atlas.driving?.renderer&&atlas.worker)
    assert.equal(new URL(atlas.atlas).origin,process.env.MAP_ATLAS_ORIGIN)
    assert.match(new URL(atlas.atlas).pathname,/^\/[a-f0-9]{24}\/$/)
    assert.equal(h['content-security-policy'].split(';').find(d=>d.trim().startsWith('connect-src')).trim(),
      "connect-src 'self' "+site+' '+process.env.MAP_ATLAS_ORIGIN)
    assert(home.includes(atlas.atlas+'manifest.json')&&home.includes(atlas.atlas+'times.jsonl.gz'))
    assert(home.includes('https://www.openstreetmap.org/copyright'))
    const worker=await read(atlas.worker)
    assert(worker.text().includes(atlas.atlas))
    assert.equal(worker.h['cache-control'],'public, max-age=31536000, immutable')
    assert((await read(atlas.driving.renderer)).text().includes('createRoadLayer'))
    // No origin proxy for tile, road or private routing data. The city
    // filter remains available even when the external CDN is offline.
    for(const path of [atlas.world+'g-1-2-coverage.json','/map-roads/'+'a'.repeat(24),
      '/data/atlas/times.sqlite','/data/atlas/menu.json','/data/atlas/atlas.json'])await read(path,404)
  }else assert(!config.terrain)
  // Keep the landing, dialogs and copied prompts compatible with hosted
  // evaluation. Checking the built output catches private-only edits.
  for(const payload of [home,js.text()])assert(!/(?:never asks|doesn.t ask) for your CV|no CV was used|keep my CV out|your CV stays out/i.test(payload))
  assert.doesNotMatch(js.text(),/only people with access|copy private link|social buttons share the text only|hosting this preview|dated preview/i)
  // The host website handles this POST. Do not mount the Mac relay in
  // the public container, or let a preview fallback slip into the bundle.
  assert(home.includes('data-add-board'))
  // A known board is a registry match. Only a separate Map search can
  // establish which jobs are visible in this edition.
  for(const label of ['/api/v1/companies','Good news!','saved for review','Share this link',
    'We already have the careers page for','Search for jobs','waitlist?ref=map','setupWebTab'])
    assert(js.text().includes(label),label)
  assert.doesNotMatch(js.text(),/preview only|copy clean link/i)
  await read('/api/v1/companies',405,{},'POST')
  assert.doesNotMatch(js.text(),/api\/map-insights|MAP_DEMAND_|BLOB_READ_WRITE_TOKEN|map-owner\.pem/)
  assert(js.text().includes('Exclude my searches'))
  await read('/api/map-insights',404)
  await read('/api/map-insights',405,{origin:site,'content-type':'application/json'},'POST')
  assert(js.text().includes('https://career-ops.org')&&js.text().includes('sharing/share-offsite/'))
  assert.match(js.h['cache-control'],/immutable/)
  assert.equal(createHash('sha256').update(js.raw).digest('hex').slice(0,24),script[2])
  assert.equal(js.h.etag,'W/"'+script[2]+'"')
  for(const field of ['cdn-cache-control','vercel-cdn-cache-control'])assert.equal(js.h[field],js.h['cache-control'])
  const valid=await read(script[1],304,{'if-none-match':'"miss", "'+script[2]+'"','accept-encoding':'br'})
  assert.equal(valid.h.vary,'Accept-Encoding')
  assert.equal(valid.h.etag,js.h.etag)
  assert.equal(valid.bytes,0)
  assert.deepEqual((await read(script[1],200,{'if-none-match':social.h.etag})).raw,js.raw)
  await read('/map-assets/'+script[2]+'-unknown.js',404,{'if-none-match':js.h.etag})
  await read(script[1],405,{'if-none-match':js.h.etag},'POST')
  assert.match(js.text(),/credentials:\s*["']omit["']/)
  for(const [country,expected] of [['ES','ES'],['GB','GB'],['XX',undefined],['es:ES',undefined],['',undefined]]){
    const row=await read('/map-country.json',200,{'x-vercel-ip-country':country})
    assert.equal(row.json().country,expected)
    assert.equal(row.h['cache-control'],'private, no-store')
    assert.equal(row.h['x-map-allow-counts'],'1')
  }
  for(const headers of [{},{dnt:'1'},{'sec-gpc':'1'},{dnt:'0, 1'},{dnt:'0'}]){
    for(const method of ['GET','HEAD']){
      const row=await read('/map-country.json',200,headers,method)
      assert.equal(row.h['x-map-allow-counts'],headers.dnt?.includes('1')||headers['sec-gpc']?'0':'1')
      assert.equal(row.h['cache-control'],'private, no-store')
      if(method==='HEAD')assert.equal(row.bytes,0)
    }
  }
  assert.equal(h['x-map-allow-counts'],undefined)
  const sitemap=await read('/map-sitemap.xml'),directory=await read('/map/companies')
  for(const [path,headers] of [['/map',h],['/map-version.json',version.h],['/map-sitemap.xml',sitemap.h],['/map/companies',directory.h]]){
    assert.match(headers.etag,/^W\/"[a-f0-9]{24}"$/)
    const unchanged=await read(path,304,{'if-none-match':headers.etag,'accept-encoding':'identity'})
    assert.equal(unchanged.bytes,0)
    for(const key of ['etag','cache-control','cdn-cache-control','x-robots-tag','vary'])
      assert.equal(unchanged.h[key],headers[key],path+' '+key)
    await read(path,200,{'if-none-match':'"previous-edition"'})
  }
  assert(sitemap.h['content-type'].startsWith('application/xml'))
  assert.equal(directory.h['x-robots-tag'],'index, follow')
  schema(directory.text(),'/map/companies','CollectionPage')
  assert(directory.text().includes('property="og:image" content="'+card.href+'"'))
  const locations=new Set([...sitemap.text().matchAll(/<loc>(.*?)<\/loc>/g)].map(m=>m[1]))
  const dates=[...sitemap.text().matchAll(/<lastmod>(.*?)<\/lastmod>/g)].map(m=>m[1])
  assert.equal(dates.length,locations.size)
  assert(dates.every(date=>date===world.meta.built.slice(0,10)))
  assert(locations.has(site+'/map')&&locations.has(site+'/map/companies'))
  const {index}=bundle.companies
  assert.equal(locations.size,index.filter(x=>x.seo).length+2)
  for(const c of index)assert.equal(locations.has(site+c.path),c.seo)
  const ordered=[...index].sort((a,b)=>a.total-b.total)
  // The directory also lists community contributions. Verify each of them
  // remains reachable by people and absent from the editorial sitemap.
  const contributions=index.filter(c=>c.community===true)
  for(const c of contributions)assert.equal(c.seo,false,c.path)
  const rows=new Map([...directory.text().matchAll(/<a href="(\/map\/company\/[^"]+)"[^>]*><img [^>]+><span>[^<]*<\/span><small>([^<]+)<br>/g)]
    .map(([,path,count])=>[path,count]))
  assert.equal(rows.size,locations.size-2+contributions.length)
  for(const c of index){
    const count=c.total.toLocaleString('en-US')+(c.total===1?' job':' jobs')
    assert.equal(rows.get(c.path),c.seo||c.community===true?count:undefined,c.path)
  }
  const cases=new Set([ordered[0],ordered.at(-1),ordered.find(c=>c.remote>0),ordered.find(c=>!c.seo),ordered.find(c=>c.seo),...contributions])
  for(const c of cases){
    const row=await read(c.path)
    assert.equal(row.h['x-robots-tag'],c.seo?'index, follow':'noindex, nofollow')
    assert.equal(row.h.etag,'W/"'+createHash('sha256').update(row.raw).digest('hex').slice(0,24)+'"')
    const validated=await read(c.path,304,{'if-none-match':row.h.etag})
    assert.equal(validated.bytes,0)
    assert.equal(validated.h['x-robots-tag'],row.h['x-robots-tag'])
    const again=await read(c.path+'?ref=smoke',200,{'accept-encoding':'identity','if-none-match':js.h.etag})
    assert.deepEqual(again.raw,row.raw)
    assert(row.text().includes('content="'+(c.seo?'index,follow':'noindex,nofollow')+'"'))
    const {about}=schema(row.text(),c.path).page
    assert.equal(about['@type'],'Organization')
    assert.equal(about.name,c.name)
    assert(row.text().includes('href="'+site+c.path+'"'))
    assert(row.text().includes(site+c.path+'/preview.png?v='))
    if(c.total===1)assert(row.text().includes('jobs worldwide · 1 posting | career-ops Map'))
    assert.match(row.h['cache-control'],/s-maxage=300/)
  }
  await read('/map/company/unlisted-fictitious-company-99999',404)
  const api=await read('/api/map?q=Data+engineer&country=ES&city=3117735&scope=title')
  const {matches,cards}=api.json()
  assert(matches>0&&cards.length)
  assert.equal(api.h['cache-control'],'no-store')
  const form={origin:site,'content-type':'application/x-www-form-urlencoded;charset=UTF-8'}
  const query='q=Data+engineer&country=ES&city=3117735&scope=title'
  const submit=query+'&action=results'
  await read('/api/map',403,{...form,origin:'https://example.net'},'POST',submit)
  // Same-origin on the unique staged deployment, never counted. A forged
  // sibling Host or Origin is insufficient. Real traffic tests follow.
  const staged={...form,origin:'https://'+process.env.VERCEL_URL,host:process.env.VERCEL_URL}
  await read('/api/map',403,{...staged,origin:'https://other.vercel.app'},'POST',submit)
  await read('/api/map',403,{...staged,host:'container.test.invalid'},'POST',submit)
  for(let n=0;n<5;n++)await read('/api/map',200,staged,'POST',submit)
  await read('/api/map',415,{...form,'content-type':'application/json'},'POST',submit)
  await read('/api/map',413,form,'POST','x'.repeat(17000))
  await read('/api/map',400,form,'POST',submit+'&radius=77')
  await read('/api/map',410,form,'POST',submit+'&snapshot=old')
  await read('/api/map',200,form,'POST',query)
  await read('/api/map',200,{...form,dnt:'1'},'POST',submit)
  await read('/api/map',200,{...form,'sec-gpc':'1'},'POST',submit)
  await read('/api/map',200,form,'POST',submit+'&count=1')
  await read('/api/places',200,form,'POST','q=Madrid&action=results')
  await read('/api/map?'+submit)
  const confirm=async()=>{
    const data=await read('/api/map',200,form,'POST',submit)
    assert.equal(data.h['cache-control'],'no-store')
    assert.deepEqual(data.raw,api.raw)
  }
  for(let i=0;i<4;i++)await confirm()
  await server.flushCounts?.()
  assert.deepEqual(readdirSync(spool),[])
  await confirm()
  await server.flushCounts?.()
  if(insights){
    const names=readdirSync(spool)
    assert.equal(names.length,1)
    const line=readFileSync(resolve(spool,names[0]),'utf8').trim()
    assert.doesNotMatch(line,/Madrid|Data engineer|3117735|203\.0\.113/)
    const {rows}=await decode(line,keys.privateKey)
    for(const [axis,label] of [['total','all'],['city','Madrid · ES'],['role','Data engineer'],['market','Data engineer · ES']]){
      assert.deepEqual(rows.find(r=>r[0]===axis),[axis,label,5,0])
    }
    // Both clients get every prepared response. Limit observations from
    // the first client without reducing the second client's allowance.
    const prepared='q=Data+scientist&scope=title'
    assert(bundle.initial[prepared])
    const now=Date.now,instant=now()
    try{
      Date.now=()=>instant
      for(const [ip,n] of [['203.0.113.2',45],['203.0.113.3',5]]){
        const headers={...form,'x-vercel-forwarded-for':ip}
        for(let i=0;i<n;i++)await read('/api/map',200,headers,'POST',prepared+'&action=results')
      }
    }finally{Date.now=now}
    await server.flushCounts()
    const batch=readFileSync(resolve(spool,names[0]),'utf8').trim().split('\n').at(-1)
    const reported=await decode(batch,keys.privateKey)
    assert.deepEqual(reported.rows.find(r=>r[0]==='total'),['total','all',45,0])
  }else assert.deepEqual(readdirSync(spool),[])
  if(config.terrain){
    // Use request bodies, never record these probes in analytics.
    const drive=(await read('/api/map',200,staged,'POST',query+'&drive=45')).json()
    assert.equal(drive.matches,drive.vicinity.driveTotals[45])
    assert(drive.matches>=matches&&drive.vicinity.minutes===45)
    assert.match(drive.vicinity.routes,/^[a-f0-9]{24}$/)
    if(config.terrain.departures){
      const departure=(await read('/api/map',200,staged,'POST','city=3106868&country=ES&drive=45')).json()
      assert(departure.city.originOnly&&departure.matches>0)
      assert.equal(departure.matches,departure.vicinity.driveTotals[45])
    }
  }
  assert.equal((await read('/api/related?job='+cards[0].id+'&snapshot='+config.version)).h['cache-control'],'private, max-age=600')
  assert.equal((await read('/api/places?q=Madrid')).h['cache-control'],'no-store')
  const share=await read('/map/data-engineer/madrid')
  assert.equal(share.h['cache-control'],'no-store')
  assert.equal(share.h['x-robots-tag'],'noindex')
  assert(share.text().includes('name="robots" content="noindex"'))
  assert(!share.text().includes('application/ld+json'))
  assert(share.text().includes(site+'/map/data-engineer/madrid/preview.png'))
  const phrase=new URLSearchParams({remote:'1',entities:'[["role","Solutions Engineer"]]',v:config.version})
  const remote=(await read('/api/map?country=ES&city=2510911&'+phrase)).json()
  const expected=remote.matches.toLocaleString('en-US')+(remote.matches===1?' remote job':' remote jobs')
  const sevilla=(await read('/map/all-roles/sevilla?'+phrase)).text()
  assert(sevilla.includes('<title>Solutions Engineer · Sevilla, ES · '+expected+' | career-ops Map</title>'))
  assert(sevilla.includes(site+'/map/all-roles/sevilla/preview.png?'+String(phrase).replaceAll('&','&#38;')))
  for(const [path,w,h] of [['/map/data-engineer/madrid/preview.png?v='+config.version,1200,630],
    ['/map/all-roles/world/preview.png?v='+config.version,1200,630],[ordered.at(-1).path+'/story.png',1080,1920]]){
    const png=await read(path)
    assert.equal(png.h['content-type'],'image/png')
    assert.equal(png.raw.readUInt32BE(16),w)
    assert.equal(png.raw.readUInt32BE(20),h)
  }
  // Use the canonical social metadata rather than guessing the hash here.
  const owner=ordered.at(-1),page=await read(owner.path)
  const imageURL=new URL(page.text().match(/property="og:image" content="([^"]+)"/)[1])
  const preview=imageURL.pathname+imageURL.search
  const probe=await read(preview,200,{},'HEAD')
  assert.equal(probe.h['x-map-cache'],undefined)
  assert.equal(probe.bytes,0)
  assert.equal(probe.h['cdn-cache-control'],'public, max-age=604800')
  const conditional=await read(preview,304,{'if-none-match':probe.h.etag})
  assert.equal(conditional.h['x-map-cache'],undefined)
  assert.equal(conditional.bytes,0)
  const image=await read(preview)
  assert.equal(image.h.etag,probe.h.etag)
  assert.equal(image.raw.readUInt32BE(16),1200)
  for(const query of ['','?v=unknown',imageURL.search+'&other=1']){
    const fallback=await read(imageURL.pathname+query,200,{},'HEAD')
    assert.match(fallback.h['cache-control'],/s-maxage=300,/)
    assert.equal(fallback.h['cdn-cache-control'],undefined)
  }
  // Probe the same URL with disjoint ranges and again as a whole. A
  // cached 206 can otherwise pass a test that only asks for one range.
  for(const ext of ['webm','m4a']){
    const audio=[...bundle.assets.keys()].find(path=>path.endsWith('.'+ext))
    assert.equal(Boolean(audio),config.sound)
    if(!audio)continue
    const file=readFileSync('public/audio/map-ambient-loop.'+ext)
    const n=file.length
    const tag='"'+createHash('sha256').update(file).digest('hex').slice(0,24)+'"'
    const verifyHeaders=({h})=>{
      assert.equal(h['accept-ranges'],'bytes')
      assert.equal(h['vercel-cdn-cache-control'],'no-store')
      assert.equal(h['cdn-cache-control'],'no-store')
      assert.equal(h['cache-control'],'private, max-age=31536000, immutable')
      assert.equal(h.etag,tag)
      assert(!h['content-encoding'])
    }
    for(const [range,start,end] of [['bytes=0-1',0,1],['bytes=4096-4159',4096,4159],['bytes=-64',n-64,n-1]]){
      const response=await read(audio,206,{range})
      verifyHeaders(response)
      assert.equal(response.h['content-range'],'bytes '+start+'-'+end+'/'+n)
      assert(response.raw.equals(file.subarray(start,end+1)))
    }
    const full=await read(audio)
    verifyHeaders(full)
    assert.equal(full.h['content-range'],undefined)
    assert(full.raw.equals(file))
    const head=await read(audio,200,{},'HEAD')
    verifyHeaders(head)
    assert.equal(Number(head.h['content-length']),n)
    assert.equal(head.raw.length,0)
    await read(audio,416,{range:'bytes='+n+'-'})
  }
  await read('/map',403,{host:'foreign.invalid'})
  await read('/api/map?snapshot=old',410)
  // The staged image deliberately ships without its parent and its row ids.
  await read('/map/data-engineer/madrid?v=old&job=1',410)
  await read('/map/data-engineer/madrid?v=old&job=1',410)
  await read('/map',405,{},'POST')
  for(const route of ['/','/map-visual','/index.html','/map-bundle.sqlite','/data/catalog.sqlite',
    '/informe','/usage-report.mjs','/map-owner.pem','/experiments/insights/dashboard.html',
    '/brand-preview.json','/app.js','/server.mjs','/api/land','/api/map-internal','/map-assets/test.txt'])await read(route,404)
  console.log(JSON.stringify({version:config.version,site,insights,bytes,assets:bundle.assets.size??[...bundle.assets.keys()].length,
    profiles:index.length,indexed:locations.size-2,sitemap:locations.size,matches,checks:'HTML, robots, cache, source, country, API, audio, image dimensions, denied paths'}))
}finally{
  server.close()
  server.closeAllConnections()
  await server.flushCounts?.()
  rmSync(spool,{recursive:true,force:true})
}
