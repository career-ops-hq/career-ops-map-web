// Assemble the public resources used by both the private preview and static release.
// Every browser-visible asset passes through the same digest function.
import {readFileSync as read,existsSync} from 'node:fs'
import {createRequire} from 'node:module'
import links from './public/links.js'
import {companyBundle} from './companies.mjs'
import {logoStore} from './logos.mjs'
import {cityDB,meta,withPostingFacts} from './catalog.mjs'
import {professionGroups} from './orbit-deck.mjs'
import {mapEdition} from './map-edition.mjs'
import {landRings} from './locations.mjs'
import {compact,dictionaries,snapshot} from './snapshot.mjs'
import {digest} from './artifacts.mjs'
import {catalogStamp,jobVolume,posterRevision,renderCover} from './sharing.mjs'
import {storySources,searchSources} from './map-experience.mjs'

// A fixed continental camera can make an entire island smaller than one
// hop between readers. Fit its main land mass before starting the dive.
// One number per small market also works on cold links with no coast data yet.
function closeViews(rings){
  const spans=new Map()
  for(const [code,xy] of rings){
    let west=180,east=-180,south=90,north=-90
    for(let i=0;i<xy.length;i+=2){
      const lon=xy[i]/1000,lat=xy[i+1]/1000
      west=Math.min(west,lon);east=Math.max(east,lon)
      south=Math.min(south,lat);north=Math.max(north,lat)
    }
    const span=Math.max((east-west)*Math.cos((south+north)*Math.PI/360),north-south)
    spans.set(code,Math.max(span,spans.get(code)||0))
  }
  const views={}
  for(const [cc,span] of spans){
    const zoom=Math.min(24,Math.round(125/Math.max(.1,span))/10)
    if(zoom>1)views[cc]=zoom
  }
  return views
}

// Blank origins select a local build. A release must have a complete origin pair
// because it embeds both CSP and API addresses.
function checkOrigin(value){
  if(!value)return ''
  const url=new URL(value)
  if(!/^https:$/.test(url.protocol)||value!==url.origin)throw Error('Use an HTTPS origin without path or credentials')
  return value
}
export const api=checkOrigin(process.env.MAP_API_ORIGIN)
export const site=checkOrigin(process.env.MAP_SITE_ORIGIN)
// Public maps are pinned to one validated atlas. A developer's private
// working directories must never enable a layer on the public host.
const useTerrain=site?(process.env.MAP_ATLAS_DIR||process.env.MAP_ATLAS_ORIGIN):process.env.MAP_CONTEXT_DIR
export const terrainLab=useTerrain?await import('./experiments/terrain/files.mjs'):null
export const atlas=terrainLab?.atlas
// A sealed supplement can add destinations, never remove an existing
// city. A different closed edition must supply its own verified menu.
const closed=mapEdition().primary
export const departures=terrainLab?.loadDepartures(cityDB,meta.version,closed?
  {primaryVersion:Date.parse(closed.built).toString(36)+'-'+closed.version}:undefined)
if(Boolean(api)!==Boolean(site))throw Error('Set MAP_SITE_ORIGIN and MAP_API_ORIGIN together')
export const immutable='public, max-age=31536000, immutable'
export const publicPage='public, max-age=0, s-maxage=300, stale-while-revalidate=60'
export const staticFiles=['flags.webp','favicon.png','apple-icon.png','career-ops.svg','fonts/Inter-latin.woff2','fonts/Instrument.woff2',
  'fonts/InstrumentItalic.woff2','fonts/JetBrainsMono-400.woff2','audio/map-ambient-loop.webm','audio/map-ambient-loop.m4a']

// Keep private previews readable for debugging. Only the offline release
// step needs esbuild. A prepared HTTP origin can omit dev dependencies.
// The scripts intentionally share a global scope. Only shorten local names.
// In particular, setting a module format or bundling the classic scripts a
// second time could hide globals that the other layers still read.
function releaseSource(source,loader){
  if(!site)return source
  const {transformSync}=createRequire(import.meta.url)('esbuild')
  const result=transformSync(source,{loader,charset:'utf8',target:'esnext',
    minifyWhitespace:true,minifySyntax:true,minifyIdentifiers:loader==='js',legalComments:'inline'})
  if(result.warnings.length)throw Error(result.warnings.map(x=>x.text).join('\n'))
  return result.code
}
export const policy="default-src 'self'; connect-src 'self'"+(api?' '+api:'')+(atlas?' '+atlas.origin:'')+"; style-src 'self' 'unsafe-inline'; img-src 'self' data:"+(api?' '+api:'')+"; frame-ancestors 'none'; base-uri 'none'; form-action 'self'"

// The role, country and city pages can share the exact same country or
// city list. Replace only byte-identical lists with a reference to their
// first owner. The origin and standalone company assets keep full pages.
function inlineExamples(initial){
  const examples={},owners={countries:new Map(),local:new Map()}
  for(const [key,data] of Object.entries(initial)){
    const page=examples[key]={...data}
    for(const [field,seen] of Object.entries(owners)){
      const bytes=JSON.stringify(data[field])
      if(!bytes||bytes.length<256)continue
      if(seen.has(bytes))page[field]={sameAs:seen.get(bytes)}
      else seen.set(bytes,key)
    }
  }
  return examples
}

// Build once from the selected snapshot. Keep the materialized values used by the
// local server separate from the public manifest.
export function prepareSite(reuse){
  const {initial,popular,markets,country}=snapshot()
  const assets=new Map()
  function asset(name,content){
    const bytes=Buffer.isBuffer(content)?content:Buffer.from(content)
    const path='/map-assets/'+digest(bytes)+'-'+name
    assets.set(path,bytes)
    return path
  }
  function employers(put=asset){
    const logos=logoStore(meta.built,{asset:put,budget:0,file:mapEdition().brands,additionalBrands:mapEdition().supplement?.brands})
    return {logos,companies:companyBundle(logos,put)}
  }
  const {logos,companies,openings}=reuse?reuse({asset,assets,employers}):employers()
  // An employer brief only needs one profile. Avoid fetching every suggestion
  // when the visitor opens a job before typing a company name.
  const companyFiles={}
  if(companies.index.length>250){
    const groups=new Map()
    for(const {id,file} of companies.index){
      if(!groups.has(id[0]))groups.set(id[0],{})
      groups.get(id[0])[id]=file
    }
    for(const [key,files] of groups)companyFiles[key]=asset('company-files.json',JSON.stringify(files))
  }
  for(const data of [...Object.values(initial),...Object.values(popular)])logos.decorate(withPostingFacts(data),asset)
  const marketFiles={},hints={}
  for(const [cc,market] of Object.entries(markets)){
    if(market.sample)logos.decorate(withPostingFacts(market.sample),asset)
    marketFiles[cc]=asset('market.json',JSON.stringify({country:cc,...market}))
    hints[cc]=marketFiles[cc]
  }
  const pulses=initial[links.mapKey({q:'Data scientist',scope:'title'})].countries
    .flatMap(({code})=>markets[code]?.places||[])
    .sort((a,b)=>b.n-a.n).slice(0,40).map(({lon,lat,n})=>({lon,lat,n}))
  // A checkout can omit the licensed soundtrack. Offer playback only when
  // both codecs are present, including the fallback used on mobile Safari.
  const sound=staticFiles.filter(file=>file.startsWith('audio/')).every(file=>existsSync('public/'+file))
  const config={initial,pulses,sound,professions:professionGroups(),version:meta.version,companyIndex:companies.file,companyFiles,api,popular:{},dictionaries:{},country,
    codes:Object.keys(markets),hint:!!api||!!process.env.MAP_PREVIEW_COUNTRY,markets:asset('markets.json',JSON.stringify(marketFiles))}
  const indexes=dictionaries()
  for(const [key,value] of Object.entries(popular)){
    const cc=new URLSearchParams(key).get('country')
    config.popular[key]=asset('example.json',JSON.stringify(compact(value,cc)))
  }
  for(const [cc,places] of indexes){
    // Group repeated regions and reconstruct unambiguous slugs on the client.
    const rows=places.sort((a,b)=>a.country.localeCompare(b.country)||(a.region||'').localeCompare(b.region||'')||a.name.localeCompare(b.name))
      .map(p=>{
        const row=[p.id,p.country,p.name,p.region,p.lat,p.lon]
        if(links.placeSlug(p.name)!==p.slug)row.push(p.slug)
        return row
      })
    config.dictionaries[cc]=asset('places.json',JSON.stringify(rows))
  }
  const paths=new Map()
  for(const file of staticFiles){
    if(!sound&&file.startsWith('audio/'))continue
    // The local poster renderer keeps its PNG. Both client renderers share
    // one byte-for-byte lossless WebP sprite under a content-addressed URL.
    const alias=file==='flags.webp'?'flags.png':file
    const bytes=read('public/'+file)
    // Embed the official co mark in the shared CSS once. It is ready even
    // when the visitor jumps to #close before the first scroll.
    // Keep the 32px tab icon inline in production. iOS can fetch the
    // full-size home-screen icon separately when adding a shortcut.
    const inline=file==='career-ops.svg'?'svg+xml':site&&file==='favicon.png'?'png':''
    const path=inline?'data:image/'+inline+';base64,'+bytes.toString('base64'):
      asset(file.split('/').pop(),bytes)
    paths.set('/'+alias,path)
  }
  // The regional renderer and API keep their integer coordinates. The browser
  // downloads the same rings once, delta-encoded in thousandths of a degree.
  const rings=landRings()
  config.closeViews=closeViews(rings)
  const land=asset('land.json',JSON.stringify(rings))
  const deltas=rings.map(([code,xy])=>[code,xy.map((v,i)=>i<2?v:v-xy[i-2])])
  paths.set('/api/land',asset('delta-land.json',JSON.stringify({deltas})))
  const replacePaths=source=>{
    for(const [from,to] of paths)source=source.replaceAll(from,to)
    return source
  }
  const inputs={asset,assets,companies,logos,initial}
  const layers=site?[storySources(inputs,{release:true}),searchSources(inputs,{release:true})]:[]
  if(site)config.entityIndex=layers[1].manifest
  const styles=[read('public/style.css','utf8'),...layers.map(layer=>layer.css)]
  // Keep the worker same-origin. It only downloads static data after a
  // close-up is opened. Its digest changes with the archive edition.
  if(terrainLab?.urbanEdition){
    const prelude=atlas?read('experiments/terrain/archive.js','utf8')+'\n;self.mapAtlas='+JSON.stringify(atlas.url)+';\n':''
    const worker=asset('terrain.js',prelude+read('experiments/terrain/paint.js','utf8'))
    config.terrain={...terrainLab.coverageManifest(terrainLab.urbanEdition,asset),worker}
    if(atlas)config.terrain.atlas=atlas.url
    if(terrainLab.drives){
      config.terrain.driving={asOf:terrainLab.drives.asOf}
      if(departures)config.terrain.departures=true
      if(terrainLab.drives.files.size)
        config.terrain.driving.renderer=asset('roads.js',read('experiments/terrain/routes.mjs'))
    }
    styles.push(read('experiments/terrain/layer.css','utf8'))
    styles.push(read('experiments/terrain/explore.css','utf8'))
  }
  paths.set('/style.css',asset('map.css',releaseSource(replacePaths(styles.join('\n')),'css')))
  const scripts=config.terrain?[...(atlas?['archive']:[]),'control','references','explore',...(config.terrain.driving?['travel']:[])]
    .map(file=>read('experiments/terrain/'+file+'.js','utf8')):[]
  // Preserve classic script order and a single global lexical scope.
  // Include source notices in HTML, including for visitors without JavaScript.
  const atlasPrivacy=atlas?'<p>For detailed maps and routes, your browser downloads files from '+
    new URL(atlas.origin).hostname+'. This host can see your IP address and infer the area viewed. '+
    'These requests omit cookies, search terms and the referring page.</p>':''
  const templateSource=read('public/index.html','utf8')
    .replace('<!-- atlasPrivacy -->',atlasPrivacy).replace('<!-- terrainCredits -->',
    config.terrain?read('experiments/terrain/credits.html','utf8')+
      (atlas?'<p>Download the adapted data under ODbL 1.0 · <a href="'+atlas.url+'manifest.json">Map files and checksums</a> · <a href="'+atlas.url+'times.jsonl.gz">Driving estimates (JSONL, gzip)</a></p>':'')+
      (config.terrain.driving?read('experiments/terrain/driving.html','utf8').replace('ROAD_DATE',config.terrain.driving.asOf):''):'')
  // Strip author notes before inserting any catalog or social data. Keep
  // them in the private preview for inspecting the original DOM structure.
  const markup=site?templateSource.replace(/<!--[\s\S]*?-->\s*/g,''):templateSource
  // Render the figures and their UTC edition date together. Crawlers, phones
  // and a first paint without JavaScript all get the same snapshot.
  const {last,added,label}=catalogStamp(meta)
  const day=new Date(last).toLocaleDateString('en-GB',{day:'numeric',month:'short',year:'numeric',timeZone:'UTC'})
  const stamp=added?' title="'+label+'" aria-label="'+label+'">Added through ':'>'
  const source=markup
    .replace('id="jobVolume">Jobs','id="jobVolume">'+jobVolume(meta)+' ·')
    .replace('id="catalog">career-ops Map','id="catalog">'+initial[''].countries.length+' countries and territories')
    .replace('<time id="catalogDay"></time>','<time id="catalogDay" datetime="'+last+'"'+stamp+day+'</time>')
    .replace('id="boardCount">Employers’ job boards','id="boardCount">'+meta.boards.toLocaleString('en-US')+' employers’ job boards')
    .replace(/<script defer src="(\/[-a-z]+\.js)"><\/script>/g,(_,path)=>{
    scripts.push(read('public'+path,'utf8'))
    return ''
  })
  scripts.push(...layers.map(layer=>layer.js))
  const js=asset('map.js',releaseSource(replacePaths(scripts.join('\n;\n')),'js'))
  // Both downloads can start in parallel. Classic deferred scripts execute
  // in document order, so the edition is available before the app starts.
  const tags=[...(site?[layers[0].deck]:[]),js].map(src=>
    '<script defer src="'+src+'"'+(src===js?'':' fetchpriority="high"')+'></script>').join('\n')
  // Direct company entries don't use the example story until the visitor returns to it.
  // Keep the landing self-contained and move the other three examples to immutable assets here.
  const deferred={...config,initial:{'':initial['']},popular:{...config.popular}}
  for(const [key,value] of Object.entries(initial)){
    if(key)deferred.popular[key]=asset('example.json',JSON.stringify(value))
  }
  const directoryJS=asset('directory.js',releaseSource(read('public/directory.js','utf8'),'js'))
  // The data block lives inside HTML. Escape every less-than sign so an employer
  // title can never end the script element early.
  function template(options){
    const json=JSON.stringify(options).replaceAll('<','\\u003c')
    const markup=site?source.replace('initial-scale=1">','initial-scale=1, viewport-fit=cover"><meta name="entity-search" content="1">'):source
    // Let the browser discover the scripts ahead of the large JSON block.
    // defer preserves execution order and guarantees the data node is parsed.
    return replacePaths(markup).replace('</head>',()=>tags+'\n<script id="map-data" type="application/json">'+json+'</script>\n</head>')
  }
  const landing=template({...config,initial:inlineExamples(initial)}),profile=template(deferred)
  const icons=landing.match(/<link rel="(?:icon|apple-touch-icon)"[^>]*>/g).join('')
  // The cover is fetched only by social clients. Embed its URL, never its bytes.
  const templates={landing,profile,icons,cover:asset('cover.png',renderCover(meta))}
  return {companies,openings,departures,directoryJS,entityIndex:config.entityIndex,css:paths.get('/style.css'),revision:posterRevision(),hints,logos,templates,page:makePage(templates),assets,land,initial,popular,professions:config.professions,asset}
}

export function makePage({landing,profile}){
  return (head,isCompany=false)=>(isCompany?profile:landing).replace(/<title>.*?<\/title>/,()=>head)
}
