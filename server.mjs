// HTTP boundary for the private preview and the search origin. The release CDN
// serves the static export. A process, its workers and its caches all refer to the
// same edition until restart.
import {cachePath} from './map-cache.mjs'
import {loadSite} from './map-bundle.mjs'
import {companyPage,companyDirectory} from './companies.mjs'
import {resolveMap,mapHead,homeHead} from './sharing.mjs'
import {posterService} from './poster-service.mjs'
import {gzip} from 'node:zlib'
import {promisify} from 'node:util'
import {lru} from './lru.mjs'
import {site,api,policy,immutable,publicPage,terrainLab,departures} from './site.mjs'
import {digest} from './artifacts.mjs'
import {posters,quota,responseCache,workBudget,responseCoding} from './cache.mjs'
import {originMetrics} from './origin-metrics.mjs'
import {encryptedCounters} from './map-insights.mjs'
import {isResultsRequest,searchDimensions} from './search-demand.mjs'
import {searchForm} from './search-request.mjs'
import {sendAudio} from './media.mjs'
import links from './public/links.js'
import {compactFor,searchService} from './search-service.mjs'
import {cityDB,meta,identities,migrateShare} from './catalog.mjs'
import http from 'node:http'
import {isIP} from 'node:net'
import {projectStars,withStars} from './project-stars.mjs'
import {previewAddress,isPrivatePeer} from './preview-address.mjs'
import {containerOptions,publicDocuments,companyDocuments,notModified,publicPath} from './single-origin.mjs'
import {readFileSync as read,existsSync} from 'node:fs'
const container=containerOptions({site,api})
const port=container?.port??Number(process.argv[2]||3211)
// Private URLs may opt into comparison builds. A configured public origin always
// serves the release selected at bundle preparation.
const trial=!site&&(port===3296||process.argv.includes('--story-trial'))
const published=loadSite({trial,classic:trial&&process.argv.includes('--classic-search')})
// Resolve the optional point of departure outside the worker. Only the
// validated centre and its small travel table cross the thread boundary.
const sharedPlaces=departures||cityDB
function travelData(id){
  const departure=departures?.place(id)
  const start=departure||cityDB.place(id)
  const table=start&&terrainLab?.drivingFor(start)
  return {start,departure,table,times:table?.from(start,cityDB.place)}
}
const stars=container&&site==='https://career-ops.org'&&process.env.MAP_LIVE_STARS==='1'?projectStars():undefined
const documents=container&&publicDocuments(published,site,meta,stars)
const companyDocument=container&&companyDocuments(published,site,stars)
const samples='data/logos/gallery-'+Date.parse(meta.built)+'.json'
const gallery=!site&&existsSync(samples)?JSON.parse(read(samples)).flatMap(({domain,...job})=>{
  const brand=published.logos.brands.get(domain)
  if(!brand||brand.employer!==job.name)return []
  const c=published.companies.index.find(c=>c.name===job.name)
  const banner=published.companies.entries.get(c?.slug)?.profile.banner
  return [{...job,...brand,banner,org:c?.id,path:c?.path,seo:c?.seo}]
}):[]
// A poster depends on the drawing code as well as the filters. Leave campaign
// parameters out of its key so different shares reuse one image.
const revision=digest([meta.version,published.revision,...published.assets.keys()].join('|'))
const getPoster=posters(process.env.MAP_POSTER_DIR||cachePath('share-cache'),revision)
const renderPoster=posterService(()=>published.assets.get(published.land))
const {visit,work}=workBudget()
// Local, aggregate diagnostics are off by default. Keep URLs, request
// objects, posting identities and filters out of the metrics interface.
const perf=process.env.MAP_PERF_LOG==='1'?originMetrics():null
// Public code and browser assets are identical with or without a recipient.
// Only the search origin receives a public key. An absent/invalid recipient
// disables collection instead of leaving readable counters in server logs.
const usage=encryptedCounters({recipient:process.env.MAP_DEMAND_PUBLIC_KEY,directory:process.env.MAP_DEMAND_DIR,
  storage:process.env.MAP_DEMAND_STORAGE,token:process.env.BLOB_READ_WRITE_TOKEN})
if(process.env.MAP_DEMAND_PUBLIC_KEY&&!usage)console.warn('Private search counts disabled. Check recipient and destination.')
const classify=usage&&searchDimensions({terms:published.demandTerms?.(),companies:identities,places:cityDB,
  countries:published.initial[''].countries.map(c=>c.code)})
const sizes=usage&&new WeakMap()
// A prepared result needs no worker tokens, but a burst of repeated reads
// should not skew the weekly report. Limit only the observations, after
// successful delivery. The address stays in this process's bounded bucket.
const countLimit=usage&&quota(40,40)
const searches=searchService(published.indexBytes,undefined,perf)
const responses=responseCache(192,12*1024*1024,perf?.count,usage&&((body,result)=>{
  if(Number.isSafeInteger(result.matches))sizes.set(body,result.matches)
}))
const iconLimit=quota(90,90)
const mime={jpg:'image/jpeg',webp:'image/webp',json:'application/json',png:'image/png',webm:'audio/webm',m4a:'audio/mp4',html:'text/html',css:'text/css',js:'text/javascript',woff2:'font/woff2',svg:'image/svg+xml'}
const tailnet=process.argv[3]==='--tailscale'
const {listen,name}=await previewAddress(port,tailnet)
// At the public origin this route stays on the main website. Local servers
// forward the very same submit. The synthetic offline demo has no inbox.
const submitCompany=!site&&!process.argv.includes('--offline-demo')?
  (await import('./preview-companies.mjs')).companyRelay():null
const allowedHosts=new Set([listen+':'+port,name+':'+port])
if(api)allowedHosts.add(new URL(api).host)
// Compression runs in Node's zlib pool. Public, content-addressed bytes
// have a bounded gzip cache. For private responses the compressed copy can
// live only as long as its original RAM buffer, never in the HTTP cache.
const compress=promisify(gzip),zipped=lru(48,6*1024*1024),encoded=new WeakMap()
const compressing=new Map()
async function send(req,res,bytes,type,key,hash){
  res.setHeader('Content-Type',type)
  const text=/^(text|application\/json)/.test(type)
  if(text)res.setHeader('Vary','Accept-Encoding')
  if(hash&&notModified(req,res,hash))return
  // A HEAD probe for a named binary needs no bytes. Text still negotiates
  // its coding, so caches get the same headers as for GET.
  if(hash&&!text&&req.method==='HEAD')return res.end()
  const prepared=key&&text&&published.assets.compressed?.(key)
  const coding=text&&responseCoding(req.headers['accept-encoding'],!!prepared)
  if(prepared&&coding){
    res.setHeader('Content-Encoding',coding)
    res.end(req.method==='HEAD'?undefined:prepared[coding])
    return
  }
  const gzipOK=coding==='gzip'
  // An immutable asset is read only after checking both the completed and
  // in-flight encodings. Dynamic JSON can only reuse the same Buffer object.
  let work=gzipOK&&key&&(zipped.get(key)||compressing.get(key))
  if(!work){
    if(key)bytes=published.assets.get(key)
    if(gzipOK&&bytes.length>1000){
      if(key){
        work=compress(bytes,{level:6}).then(body=>zipped.put(key,body,body.byteLength))
          .finally(()=>compressing.delete(key))
        compressing.set(key,work)
      }else{
        work=encoded.get(bytes)||compress(bytes,{level:3}).catch(error=>{encoded.delete(bytes);throw error})
        if(Buffer.isBuffer(bytes))encoded.set(bytes,work)
      }
    }
  }
  if(work){
    bytes=await work
    res.setHeader('Content-Encoding','gzip')
  }
  res.end(req.method==='HEAD'?undefined:bytes)
}
// The browser may send a preference only as a request header. Use the same
// rule for visit eligibility and search counts, including repeated headers.
function excludesCounts(headers){
  return [headers.dnt,headers['sec-gpc']].some(value=>value&&/(?:^|,)\s*1\s*(?:,|$)/.test(value))
}

// Tests call the same handler without binding a socket. Start with private headers
// and opt in to public caching only on verified routes.
export async function serveMap(req,res){
  const started=usage&&performance.now()
  const label=perf&&res.once?perf.observe(res):null
  res.setHeader('X-Robots-Tag','noindex, nofollow')
  res.setHeader('Referrer-Policy','no-referrer')
  res.setHeader('Cache-Control','no-store')
  res.setHeader('Content-Security-Policy',policy)
  if(site&&!container)res.setHeader('Access-Control-Allow-Origin',site)
  if(!(container?.hosts??allowedHosts).has(req.headers.host)||(tailnet&&!isPrivatePeer(req.socket.remoteAddress))){res.writeHead(403);return res.end()}
  if(req.url==='/api/v1/companies'&&submitCompany)return submitCompany(req,res)
  const form=req.method==='POST'&&(req.url==='/api/map'||req.url==='/api/places')
  if(!form&&!['GET','HEAD'].includes(req.method)){res.writeHead(405);return res.end()}
  try{
    const url=new URL(req.url,'http://127.0.0.1')
    if(container&&(!publicPath(url.pathname)||!req.url.startsWith('/')||req.url.startsWith('//'))){
      res.writeHead(404);return res.end('Not found')
    }
    if(!site&&terrainLab?.urbanEdition&&url.pathname.startsWith('/map-urban/'))return await terrainLab.serveUrban(req,res,url.pathname)
    if(!site&&terrainLab?.drives&&url.pathname.startsWith('/map-roads/'))return await terrainLab.serveRoutes(req,res,url.pathname)
    let confirmed=false
    if(form){
      const staged=container?.directOrigin(req)
      const {status,params}=await searchForm(req,staged||site)
      if(status){res.writeHead(status);return res.end()}
      // The marker is deliberately excluded from cache keys, workers and
      // shared links. Both browser signals also work without any client UI.
      confirmed=usage&&!staged&&url.pathname==='/api/map'&&!excludesCounts(req.headers)&&isResultsRequest(params)
      params.delete('action')
      url.search=params.toString()
    }
    // The CDN only gets reusable documents on this explicit path. Keep arbitrary
    // shares, private country hints and user-entered search parameters out.
    function documentHeaders(index=true){
      res.setHeader('Cache-Control',publicPage)
      res.setHeader('CDN-Cache-Control','public, max-age=300, stale-while-revalidate=60')
      res.setHeader('Vercel-Cache-Tag','map-'+meta.version)
      if(index)res.setHeader('X-Robots-Tag','index, follow')
    }
    function sendDocument(doc,type='text/html; charset=utf-8'){
      documentHeaders(doc.index)
      return send(req,res,doc.bytes,type,undefined,doc.hash)
    }
    // Only a local reverse proxy configured to overwrite X-Real-IP may opt in.
    const real=req.headers['x-real-ip']
    const client=container?container.client(req):process.env.MAP_TRUST_LOCAL_PROXY==='1'&&req.socket.remoteAddress==='127.0.0.1'&&isIP(real||'')
      ?real:req.socket.remoteAddress
    function charge(weight){
      visit(client,weight)
      work(weight)
    }
    // Only paths in the prepared resource manifest can resolve to SQLite blobs. The
    // land alias is stable, while the actual path includes a content hash.
    const asset=url.pathname==='/api/land'?published.land:url.pathname
    if(published.assets.has(asset)){
      label?.('asset')
      const ext=asset.split('.').pop()
      const cache=asset===url.pathname?immutable:publicPage
      if(['m4a','webm'].includes(ext)){
        const media=published.assets.media?.(asset)||published.assets.get(asset)
        const hash=asset.match(/^\/map-assets\/([a-f0-9]{24})-/)?.[1]
        return sendAudio(req,res,ext,media,hash)
      }
      res.setHeader('Cache-Control',cache)
      // Only after a manifest hit. Audio has its own Range/no-store handler.
      // Set the shared policy on both hops, including external site rewrites.
      const hash=container&&asset===url.pathname&&asset.match(/^\/map-assets\/([a-f0-9]{24})-/)?.[1]
      if(hash){
        res.setHeader('Vercel-CDN-Cache-Control',immutable)
        res.setHeader('CDN-Cache-Control',immutable)
      }
      return await send(req,res,undefined,mime[ext],asset,hash)
    }
    if(container&&url.pathname.startsWith('/map-assets/')){
      res.writeHead(404)
      return res.end('Asset unavailable')
    }
    if(!site&&url.pathname==='/brand-preview.json')return await send(req,res,JSON.stringify(gallery),'application/json')
    const icon=/^\/map-icons\/([a-f0-9]{24})\.webp$/.exec(url.pathname)
    if(icon){
      label?.('asset')
      iconLimit(client)
      const bytes=await published.logos.read(icon[1])
      if(!bytes){res.writeHead(404,{'Cache-Control':'private, max-age=300'});return res.end()}
      res.setHeader('Cache-Control','public, max-age=86400, s-maxage=604800')
      return await send(req,res,bytes,'image/webp')
    }
    if(url.pathname==='/flags.png'){
      res.writeHead(200,{'Content-Type':'image/png','Cache-Control':'private, max-age=86400'})
      return res.end(read('public/flags.png'))
    }
    const audio=/^\/audio\/map-ambient-loop\.(webm|m4a)$/.exec(url.pathname)
    if(audio)return sendAudio(req,res,audio[1],read('public/audio/map-ambient-loop.'+audio[1]))
    if(url.pathname==='/map-country.json'){
      // This response is private even when the map HTML is served from a CDN.
      // A HEAD request can check the policy without looking up a country.
      res.setHeader('Cache-Control','private, no-store')
      res.setHeader('X-Map-Allow-Counts',excludesCounts(req.headers)?'0':'1')
      // The first page may have left before this process finished its first
      // refresh. Reuse an existing response to bring that tab up to date.
      const starLabel=stars?.()
      if(starLabel)res.setHeader('X-Map-Stars',starLabel)
      if(req.method==='HEAD'){
        res.writeHead(200,{'Content-Type':'application/json'})
        return res.end()
      }
      const country=container?container.country(req):process.env.MAP_PREVIEW_COUNTRY
      return await send(req,res,published.assets.get(published.hints[country])||'{}','application/json')
    }
    if(container&&url.pathname==='/map-sitemap.xml'){
      return await sendDocument(documents.sitemap,'application/xml; charset=utf-8')
    }
    if(url.pathname==='/map-version.json'){
      res.setHeader('Cache-Control',container?'public, max-age=120, s-maxage=300':publicPage)
      if(container)return await send(req,res,documents.version.bytes,'application/json',undefined,documents.version.hash)
      return await send(req,res,JSON.stringify({version:meta.version}),'application/json')
    }
    if(url.pathname==='/api/places'){
      label?.('places')
      charge(.25)
      return await send(req,res,JSON.stringify(cityDB.find((url.searchParams.get('q')||'').slice(0,80))),'application/json')
    }
    const origin=site||'http://'+req.headers.host
    // Navigating back to the story from a shared search reuses this document.
    async function mapPage(html){
      label?.('page')
      const preview=trial&&url.searchParams.get('camera')!=='horizon'
      return await send(req,res,preview?html.replace('initial-scale=1"', 'initial-scale=1, viewport-fit=cover"')
        .replace('</title>','</title>'+published.preview.first).replace('</head>',
        published.preview.story+(url.searchParams.get('search')==='classic'?'':published.preview.search)+'</head>'):html,
        'text/html; charset=utf-8')
    }
    if(['/','/index.html','/map','/map/','/map-visual'].includes(url.pathname)){
      if(container){
        label?.('page')
        return await sendDocument(documents.home)
      }
      res.setHeader('Cache-Control',publicPage)
      return await mapPage(published.page(homeHead(origin,meta,published.templates.cover)))
    }
    if(url.pathname==='/map/companies'){
      if(container)return await sendDocument(documents.directory)
      return await send(req,res,companyDirectory(published,origin),'text/html; charset=utf-8')
    }
    const orgRoute=/^\/map\/company\/([^/]+)(?:\/(preview|story)\.png)?\/?$/.exec(url.pathname)
    // Resolve approved employers and their redirects before the generic role and
    // location route. A location may legitimately follow the word "company".
    if(orgRoute){
      label?.(orgRoute[2]?'poster':'page')
      const slug=decodeURIComponent(orgRoute[1])
      const target=published.companies.redirects.get(slug)
      if(target){
        res.writeHead(308,{Location:'/map/company/'+target+(orgRoute[2]?'/'+orgRoute[2]+'.png':'')+url.search})
        return res.end()
      }
      const page=container&&!orgRoute[2]
      if(page){
        const doc=companyDocument(slug)
        if(doc)return await sendDocument(doc)
      }
      const item=!page&&published.companies.entries.get(slug)
      if(item){
        if(!orgRoute[2]){
          res.setHeader('Cache-Control',publicPage)
          return await mapPage(companyPage(published,item,origin))
        }
        // Only the exact version emitted by companyPage gets the extended
        // TTL. A stale share or arbitrary query must revalidate promptly.
        const version=digest(item.file+published.revision)
        const pinned=container&&url.search==='?v='+version
        res.setHeader('Cache-Control',pinned?'public, max-age=86400, s-maxage=604800':publicPage)
        if(container){
          res.setHeader('Content-Type','image/png')
          res.setHeader('Vercel-Cache-Tag','map-'+meta.version)
          if(pinned)res.setHeader('CDN-Cache-Control','public, max-age=604800')
          if(notModified(req,res,digest(version+orgRoute[2])))return
          // The approved profile already proves existence. A metadata probe
          // does not need to start a renderer or occupy a render slot.
          if(req.method==='HEAD')return res.end()
        }
        const {bytes,status}=await getPoster(item.file+orgRoute[2],()=>{
          charge(3)
          const {name,logo,accent}=item.profile
          return renderPoster(item.data,{employer:name},orgRoute[2],{logo:published.assets.get(logo),accent})
        })
        res.setHeader('X-Map-Cache',status)
        return await send(req,res,bytes,'image/png')
      }
      if(!sharedPlaces.slug(slug)&&!/^(world|remote|country-[a-z]{2})$/.test(slug)){
        res.writeHead(404);return res.end('Company unavailable')
      }
    }
    // A public link has a server-readable path and filters so crawlers and visitors
    // see the same search. Migrate old links before looking up any rowid.
    if(url.pathname.startsWith('/map/')){
      label?.('page')
      const prior=url.searchParams.get('v')
      if(prior&&prior!==meta.version){
        charge(1)
        migrateShare(url)
        resolveMap(url,sharedPlaces,meta)
        res.writeHead(302,{Location:url.pathname+url.search,'Cache-Control':'no-store'})
        return res.end()
      }
      const {filters,format}=resolveMap(url,sharedPlaces,meta)
      if(filters.org){
        const company=identities.get(filters.org)
        if(!company)throw Error('Unknown company')
        filters.employer=company.name
        filters.exact='1'
      }
      // radius=0 includes the same deduplicated alternatives as the city picker.
      // HTML, non-local images and comparisons use the existing lighter query.
      const localCard=!site&&format&&filters.city&&!filters.job&&!filters.compare&&!filters.radius&&
        (terrainLab?.urbanEdition?.world||terrainLab?.urbanEdition?.countries.includes(filters.country))
      const {times,departure}=filters.city?travelData(filters.city):{}
      // A link may outlive the road edition. Render the original city,
      // never a fabricated travel time or an unrelated first result page.
      if(filters.drive&&!times){
        delete filters.drive
        filters.offset=0
        filters.driveUnavailable=true
        url.searchParams.delete('drive')
        url.searchParams.delete('offset')
      }
      const getData=()=>searches.run('search',new URLSearchParams({...filters,...(localCard?{radius:'0'}:{}),v:meta.version}).toString(),undefined,times,departure)
      if(format){
        label?.('poster')
        // A changed road edition can change counts under the same catalog.
        const key=times?[filters,format,[...times]]:[filters,format]
        const {bytes,status}=await getPoster(JSON.stringify(key),async()=>{
          charge(3)
          return renderPoster(await getData(),filters,format)
        })
        res.setHeader('X-Map-Cache',status)
        res.setHeader('Vercel-Cache-Tag','map-'+meta.version)
        res.setHeader('Cache-Control',url.searchParams.has('v')?'public, max-age=86400, s-maxage=604800':publicPage)
        return await send(req,res,bytes,'image/png')
      }
      charge(1)
      const page=withStars(published.page(mapHead(url,origin,await getData(),filters)),stars?.())
      // Keep arbitrary searches out of the index while allowing crawlers
      // to follow their public links. Private previews keep both restrictions.
      if(container)res.setHeader('X-Robots-Tag','noindex')
      return await mapPage(container?page.replace('name="robots" content="noindex,nofollow"','name="robots" content="noindex"'):page)
    }
    // Job ids are edition-local. A related-jobs response cannot be interpreted
    // safely by a tab with a different snapshot.
    if(url.pathname==='/api/related'){
      label?.('related')
      if(url.searchParams.get('snapshot')!==meta.version)throw Error('Expired snapshot')
      const id=url.searchParams.get('job')||''
      if(!/^[1-9]\d{0,7}$/.test(id)||Number(id)>meta.total)throw Error('Unknown posting')
      charge(.25)
      const json=await responses('related:'+id,res,async cancelled=>{
        charge(.75)
        return published.logos.decorate(await searches.run('related',id,cancelled))
      })
      res.setHeader('Cache-Control','private, max-age=600')
      return await send(req,res,json,'application/json; charset=utf-8')
    }
    // Only allow-listed examples may have HTTP caching. Dynamic filters use a
    // bounded per-process response cache and stay out of shared caches.
    if(url.pathname==='/api/map'){
      label?.('map')
      const params=url.searchParams
      if(params.has('snapshot')&&params.get('snapshot')!==meta.version)throw Error('Expired snapshot')
      // mapKey intentionally omits the radius for comparisons and the
      // world view. Reject invalid input before it can hit a public example.
      const byCity=params.get('radius')||params.get('drive')
      if(byCity&&(!params.get('city')||params.get('compare'))&&
        params.get('cities')!=='world'&&params.get('discover')!=='1')throw Error('Invalid city radius')
      const key=links.mapKey(params)
      const example=published.examples?.get(key)
      const prepared=published.initial[key]||published.popular?.[key]
      const discover=params.get('discover')==='1'||params.get('insights')==='1'
      if(example||prepared){
        const known=new URLSearchParams(key)
        if(!form&&[...params.keys()].every(k=>params.getAll(k).length===1&&(known.has(k)||k==='compact'||k==='snapshot'))){
          res.setHeader('Cache-Control',params.has('snapshot')?immutable:publicPage)
        }
      }else if(!discover)visit(client,1)
      // Compact responses differ depending on which location dictionary is
      // already in the tab. Keep validation-only fields in the private key.
      const id=digest(JSON.stringify([key,params.get('compact'),params.get('radius'),params.get('drive')]))
      const body=await responses(id,res,async cancelled=>{
        if(example)return example(params.get('compact'))
        if(prepared)return compactFor(params,prepared)
        // A popular query can have many readers but only one worker job.
        // Meter the shared CPU budget here, after the cache/flight check.
        if(discover)charge(5)
        else work(1)
        const {start,departure,table,times}=terrainLab?.drives&&params.get('city')&&
          (byCity||departures)?travelData(params.get('city')):{}
        // Keep the API strict for counts and saved alerts. Only an interactive
        // search may retry as city-only after a specific coverage error.
        if(!times&&['30','45','60'].includes(params.get('drive'))&&
           (!params.get('radius')||params.get('radius')==='0')&&(departure?.country===params.get('country')||cityDB.get(params.get('city'),params.get('country'))))
          throw Error('Driving area unavailable')
        const result=await searches.run('search',params.toString(),cancelled,times,departure)
        // A road can run longer than an hour. Expose its geometry on
        // inspection without manufacturing a row of available time bands.
        if(table&&result.vicinity&&(result.vicinity.towns?.length??result.sameArea?.towns)>1)
          result.vicinity.routes=table.route(start)
        return published.logos.decorate(result)
      })
      // Finish excludes failed, rate-limited and abandoned responses. The
      // timing includes compression, but not the user's network or rendering.
      if(confirmed)res.once('finish',()=>{
        if(res.statusCode!==200)return
        try{countLimit(client)}catch{return}
        const elapsed=performance.now()-started
        try{
          // Pre-encoded popular examples bypass the usual object encoder.
          // Parse them at most once for the lifetime of a cached buffer.
          if(!sizes.has(body))sizes.set(body,JSON.parse(body).matches)
          usage.observe(classify(params),sizes.get(body),elapsed)
        }catch{/* An unrecognized response must never break a search or log its text. */}
      })
      return await send(req,res,body,'application/json; charset=utf-8')
    }
    // Unbundled development pages still use root-relative sources. Restrict this
    // fallback to public filenames and the fonts directory.
    const file=url.pathname
    if(file!=='/favicon.png'&&file!=='/apple-icon.png'&&!/^\/(fonts\/)?[A-Za-z0-9_-]+\.(js|css|html|woff2|svg)$/.test(file))throw Error()
    const content=read('public'+file)
    res.setHeader('Content-Type',mime[file.split('.').pop()])
    res.end(content)
  }catch(error){
    // A failed read or compression must not turn a transient error into a
    // long-lived public response, even after the success headers were set.
    res.setHeader('Cache-Control','no-store')
    res.setHeader('X-Robots-Tag','noindex, nofollow')
    for(const key of ['ETag','Content-Encoding','Vercel-Cache-Tag','CDN-Cache-Control','Vercel-CDN-Cache-Control'])
      res.removeHeader?.(key)
    // Return short errors without echoing search text or internal catalog paths.
    // Only transient failures advertise a retry delay.
    if(site&&(error.status===429||error.status===503))res.setHeader('Access-Control-Expose-Headers','Retry-After')
    if(error.status===503){
      res.writeHead(503,{'Retry-After':'10'})
      return res.end('Search temporarily unavailable')
    }
    if(error.status===429){
      res.writeHead(429,{'Retry-After':String(error.retryAfter??10)})
      return res.end('Please try again shortly')
    }
    if(error.message==='Driving area unavailable'){
      res.writeHead(422,{'Cache-Control':'no-store'})
      return res.end('Driving area unavailable')
    }
    if(error.message==='Expired snapshot'){
      res.writeHead(410,{'Content-Type':'text/html; charset=utf-8'})
      return res.end('This catalog has changed. <a href="/map">Explore the latest map</a>')
    }
    res.writeHead(400);res.end('Invalid request')
  }
}
// The local capacity test binds an ephemeral loopback port and uses these
// same HTTP lifecycle hooks, including the final partial metrics window.
export function createMapServer(){
  const server=http.createServer(serveMap)
  if(usage){
    server.once('close',usage.flush)
    // Lifecycle hook for a graceful shutdown or an in-process check only.
    // No HTTP method can invoke it or retrieve a count.
    server.flushCounts=usage.flush
  }
  if(perf){
    server.once('listening',perf.start)
    server.once('close',perf.close)
  }
  return server
}
if(!process.argv.includes('--in-process')){
  const server=createMapServer().listen(port,container?'0.0.0.0':listen,()=>console.log(container?'Map container ready':'http://'+(tailnet?name:listen)+':'+port+'/map'))
  if(usage){
    // Let in-flight reads finish, persist only whole groups, then stop
    // the background workers too. A forced stop can lose pending groups.
    const stop=()=>server.close(async()=>{await usage.flush();process.exit(0)})
    process.once('SIGINT',stop)
    process.once('SIGTERM',stop)
  }
}
