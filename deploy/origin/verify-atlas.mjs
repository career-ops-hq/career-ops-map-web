// Run against the staged URL first, then repeat against the website after
// promotion. No credentials, submissions, analytics markers or cache busters.
// Only the two explicit HTTPS origins are allowed to receive a request.
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {gunzipSync} from 'node:zlib'
import atlasReader from '../../experiments/terrain/archive.js'

const [site,base]=process.argv.slice(2)
assert(site&&base,'Usage: node deploy/origin/verify-atlas.mjs https://map.example.org https://files.example.org/<id>/')
const cdn=new URL(base).origin
assert(site.startsWith('https://')&&new URL(site).origin===site&&cdn.startsWith('https://')&&site!==cdn)
assert(base===cdn+new URL(base).pathname&&/^\/[a-f0-9]{24}\/$/.test(new URL(base).pathname))
const sha=bytes=>createHash('sha256').update(bytes).digest('hex')

async function app(path,expected=200,body){
  assert(path.startsWith('/')&&new URL(site+path).origin===site)
  const headers={DNT:'1','Sec-GPC':'1'}
  if(body)Object.assign(headers,{Origin:site,'Content-Type':'application/x-www-form-urlencoded'})
  const result=await fetch(site+path,{method:body?'POST':'GET',body,headers,
    redirect:'error',credentials:'omit',signal:AbortSignal.timeout(30000)})
  assert.equal(result.status,expected,path+' returned '+result.status)
  const bytes=Buffer.from(await result.arrayBuffer())
  if(body)assert.match(result.headers.get('cache-control')||'',/no-store/)
  const hash=path.match(/^\/map-assets\/([a-f0-9]{24})-/)?.[1]
  if(hash&&expected===200){
    assert.equal(sha(bytes).slice(0,24),hash,path)
    assert.match(result.headers.get('cache-control')||'',/immutable/)
  }
  return {headers:result.headers,text:bytes.toString()}
}

const {text:html,headers}=await app('/map')
const config=JSON.parse(html.match(/<script id="map-data" type="application\/json">(.*?)<\/script>/)?.[1])
const layer=config.terrain
assert.equal(layer?.atlas,base,'The application is not using the requested atlas')
assert(html.includes(base+'manifest.json')&&html.includes(base+'times.jsonl.gz'))
assert(html.includes('https://www.openstreetmap.org/copyright'))
const csp=headers.get('content-security-policy')||''
const connect=csp.split(';').map(d=>d.trim().split(/\s+/)).find(d=>d[0]==='connect-src')
assert(connect?.includes(cdn),'Check CSP on both the application and the front proxy')
assert.equal(JSON.parse((await app('/map-version.json')).text).version,config.version)
assert((await app(layer.worker)).text.includes(base))
assert((await app(layer.driving.renderer)).text.includes('createRoadLayer'))

// Verify the CDN independently of the HTML. A stale coverage sheet, a
// rewritten gzip file or a redirect to a catch-all page can all return 200.
let transferred=0
async function file(name){
  assert(/^(?:[tr]-\d+\.bin|g-\d+-\d+\.bin|manifest\.json|times\.jsonl\.gz)$/.test(name))
  const r=await fetch(base+name,{headers:{Origin:site},credentials:'omit',referrerPolicy:'no-referrer',
    redirect:'error',signal:AbortSignal.timeout(45000)})
  assert.equal(r.status,200,name)
  assert.equal(r.headers.get('access-control-allow-origin'),'*')
  assert.equal(r.headers.get('access-control-allow-credentials'),null)
  assert.equal(r.headers.get('set-cookie'),null)
  for(const token of ['max-age=31536000','immutable','no-transform']){
    assert(r.headers.get('cache-control')?.includes(token),name+' missing '+token)
  }
  const bytes=Buffer.from(await r.arrayBuffer())
  transferred+=bytes.length
  return bytes
}
const raw=await file('manifest.json')
assert.equal(sha(raw).slice(0,24),new URL(base).pathname.slice(1,-1))
const {format,license,files,counts,countries}=JSON.parse(raw)
assert.equal(format,1)
assert.equal(license,'https://opendatacommons.org/licenses/odbl/1-0/')
const hashes=new Map(files.map(([name,n,digest])=>[name,{n,digest}]))
assert.equal(hashes.size,files.length)
const sampled=new Set()
async function checked(name){
  const row=hashes.get(name)
  assert(row,'Unknown public file '+name)
  const bytes=await file(name)
  assert.equal(bytes.length,row.n,name)
  assert.equal(sha(bytes),row.digest,name)
  sampled.add(name)
  return bytes
}
const reader=atlasReader(base,async href=>{
  assert(href.startsWith(base))
  return new Response(await checked(href.slice(base.length)))
})
const query='q=Data+engineer&country=ES&city=3117735&scope=title'
const drive=async params=>JSON.parse((await app('/api/map',200,params+'&drive=45')).text)
const madrid=await drive(query)
assert.equal(madrid.vicinity.minutes,45)
assert.equal(madrid.matches,madrid.vicinity.driveTotals[45])
assert(madrid.matches>0&&madrid.cards.length>0)
const routes=madrid.vicinity.routes
await reader.road(routes)
if(layer.departures){
  const town=await drive('city=3106868&country=ES')
  assert(town.city.originOnly&&town.matches>0)
  assert.equal(town.matches,town.vicinity.driveTotals[45])
  await reader.road(town.vicinity.routes)
}
// XYZ tile containing central Madrid. This checks that the coverage
// response points to a pack that actually contains the referenced tile.
const z=10,n=2**z
const x=Math.floor(n*(180-3.7038)/360)
const y=Math.floor(n*(1-Math.asinh(Math.tan(40.4168*Math.PI/180))/Math.PI)/2)
const sheet=await reader.sheet('g-'+(x>>6)+'-'+(y>>6)+'-coverage.json')
const [left,top,w,h,,indices]=sheet[z]
assert(x>=left&&x<left+w&&y>=top&&y<top+h)
const [cell]=await reader.tiles(indices[(y-top)*w+x-left],[z+'-'+x+'-'+y])
assert(cell.length)
// A network can include longer paths for Distance without any neighbouring
// town in the 60-minute window. Report those two kinds of coverage separately.
let timed
if(process.argv.includes('--times')){
  const raw=gunzipSync(await checked('times.jsonl.gz'),{maxOutputLength:256*1024*1024})
  const markets=new Set(),origins=new Set(),bands={30:0,45:0,60:0}
  let estimates=0
  for(const line of raw.toString('utf8').trimEnd().split('\n')){
    const {country,origin:[id],times}=JSON.parse(line)
    assert(countries.includes(country)&&!origins.has(id))
    origins.add(id)
    if(times.length)markets.add(country)
    const destinations=new Set()
    let nearest=Infinity
    for(const [to,,,minutes] of times){
      assert(to!==id&&!destinations.has(to))
      assert(Number.isInteger(minutes)&&minutes>0&&minutes<=60&&minutes%5===0)
      destinations.add(to)
      nearest=Math.min(nearest,minutes)
    }
    estimates+=times.length
    for(const limit of [30,45,60])if(nearest<=limit)bands[limit]++
  }
  assert.equal(estimates,counts.estimates)
  assert.equal(origins.size,counts.origins)
  timed={countries:markets.size,originsWithinMinutes:bands}
}
for(const path of [layer.world+'g-7-6-coverage.json','/map-roads/'+routes,'/data/atlas/times.sqlite']){
  await app(path,404)
}
console.log(JSON.stringify({site,version:config.version,base,counts,countries:countries.length,timed,
  checked:[...sampled],transferred,matches:madrid.matches}))
