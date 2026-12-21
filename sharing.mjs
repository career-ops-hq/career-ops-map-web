import {readFileSync as read,existsSync} from 'node:fs'
import {runInNewContext} from 'node:vm'
import {createCanvas,GlobalFonts,loadImage,Path2D} from '@napi-rs/canvas'
import {digest} from './artifacts.mjs'
import links from './public/links.js'

// Parse the public URL once for both the HTML preview and the image request. Resolve
// stable slugs before interpreting edition-local job ids.
export function resolveMap(url,cities,meta){
  const [,role,area,format]=/^\/map\/([^/]+)\/([^/]+)(?:\/(preview|story)\.png)?\/?$/.exec(url.pathname)||[]
  if(!role||!area)throw Error('Missing map')
  const p=url.searchParams
  if(p.has('v')&&p.get('v')!==meta.version)throw Error('Expired snapshot')
  if(p.has('job')&&!p.has('v'))throw Error('Missing job version')
  const slug=decodeURIComponent(area)
  const city=cities.slug(slug)
  if(!city&&!/^(world|remote|country-[a-z]{2})$/.test(slug))throw Error('Unknown city')
  const q=(p.get('q')??(role==='all-roles'?'':decodeURIComponent(role).replaceAll('-',' '))).trim().slice(0,160)
  const filters={
    entities:p.get('entities')||'',q,scope:p.get('scope')==='title'||(q&&p.get('scope')!=='all')?'title':'',
    country:city?.country||(slug.startsWith('country-')?slug.slice(-2).toUpperCase():''),
    city:city?String(city.id):'',remote:slug==='remote'||p.get('remote')==='1'?'1':'',
    from:p.get('from')||'',exact:p.get('exact')==='1'?'1':'',since:p.get('since')||'',
    org:p.get('org')||'',week:p.get('week')==='1'?'1':'',employer:(p.get('employer')||'').slice(0,150),
    offset:Math.min(meta.total,Math.max(0,parseInt(p.get('offset'))||0)),
    compare:p.get('compare')||'',job:p.get('job')||'',
    view:['compare','cities','countries','discover'].includes(p.get('view'))?p.get('view'):'jobs'
  }
  if(filters.compare)filters.view='compare'
  if(city&&!filters.compare&&['30','45','60'].includes(p.get('drive')))filters.drive=p.get('drive')
  else if(city&&!filters.compare&&['25','50','100'].includes(p.get('radius')))filters.radius=p.get('radius')
  return {filters,format}
}

const escape=s=>String(s).replace(/[&<>"']/g,c=>'&#'+c.charCodeAt(0)+';')
// Keep social card dimensions and image location in the server HTML. Most link
// unfurlers never run the client scripts.
export function socialHead(page,image,headline,description,pageTitle){
  const title=headline+' | career-ops Map'
  const tags={'og:type':'website','og:title':title,'og:description':description,'og:url':page,'og:image':image,
    'og:image:type':'image/png','og:image:width':1200,'og:image:height':630,'og:image:alt':headline,
    'twitter:card':'summary_large_image','twitter:title':title,'twitter:description':description,
    'twitter:image':image,'twitter:image:alt':headline}
  return '<title>'+escape(pageTitle||title)+'</title>\n'+Object.entries(tags).map(([k,v])=>
    '<meta '+(k.startsWith('og:')?'property':'name')+'="'+k+'" content="'+escape(v)+'">').join('\n')
}

export function jobVolume({total}){
  return links.postingCount(total)+(total===1?' job posting':' job postings')
}

// Use the canonical URL as the page identifier so the site's hasPart link
// refers to this exact node. Only the employer registry has its own license.
// Never describe a search page or the employer's jobs as licensed content.
export function pageGraph(origin,{path,name,description,modified,company}){
  const url=origin+path
  const trail=[['career-ops',origin+'/'],['Map',origin+'/map']]
  if(path!=='/map')trail.push(['Companies',origin+'/map/companies'])
  if(company)trail.push([company.name,url])
  const crumbs={'@type':'BreadcrumbList','@id':url+'#breadcrumbs',
    itemListElement:trail.map(([name,item],i)=>({'@type':'ListItem',position:i+1,name,item}))}
  const page={'@type':path==='/map/companies'?'CollectionPage':'WebPage','@id':url,
    name,description,url,breadcrumb:{'@id':crumbs['@id']}}
  const graph=[page,crumbs]
  if(path==='/map'){
    page.mainEntity={'@id':url+'#catalog'}
    graph.push({'@type':'Dataset','@id':page.mainEntity['@id'],name:'career-ops Map job catalog',
      description,url,creator:{'@id':origin+'/#organization'},dateModified:modified,isAccessibleForFree:true})
  }else if(company){
    const domain=company.domain
    page.about={'@type':'Organization',name:company.name}
    // An unverified or malformed domain is never a company URL.
    if(typeof domain==='string'&&/^(?:[a-z0-9][a-z0-9-]*\.)+[a-z]{2,}$/i.test(domain))
      page.about.url='https://'+domain+'/'
  }
  // JSON-LD is an HTML script element, even though its contents are data.
  // Escape every opening bracket that could end it inside an employer name.
  const json=JSON.stringify({'@context':'https://schema.org','@graph':graph}).replaceAll('<','\\u003c')
  return '<script type="application/ld+json">'+json+'</script>'
}

export function mapDescription(meta){
  return 'Explore '+jobVolume(meta)+' from employers’ job boards. Search by role, company or city, compare locations and open the original posting.'
}

export function homeHead(origin,meta,cover){
  // Small demonstration catalogs should never inherit production-scale claims.
  const volume=meta.total>=2000000?'Millions of job postings':jobVolume(meta)
  const name=links.mapTitle(meta.total)
  return socialHead(origin+'/map',new URL(cover,origin).href,
    'The shared map of who’s hiring.', 'Built by the people looking. '+volume+' from employers’ job boards. Companies use AI to shortlist candidates. Who makes your shortlist?',name)+
    pageGraph(origin,{path:'/map',name,description:mapDescription(meta),modified:meta.asOf??meta.built})
}

// Never imply that accepting one new board refreshed every existing posting.
// Both timestamps are normalized to UTC by the catalog reader.
export function catalogStamp(meta){
  const base=meta.built.slice(0,10),last=(meta.asOf??meta.built).slice(0,10)
  const added=last!==base
  const label=added?'Base '+base+' · Additions through '+last:'Catalog '+base
  return {last,added,label}
}

export function mapHead(url,origin,data,filters){
  const {city,comparison,job,matches,countries,meta}=data
  const area=city?city.name+(city.country?', '+city.country:'')+(links.reachLabel(filters)?' · '+links.reachLabel(filters):'')
    :filters.country==='XX'?'Country unknown':countries.find(c=>c.code===filters.country)?.name||filters.country||'Worldwide'
  const role=[filters.q,filters.employer,...data.entityLabels||[]].filter(Boolean).join(' · ')||'All roles'
  // Some networks only display the title. Keep a job's location and the
  // country it can be done from distinct even when the description is hidden.
  const mode=filters.from?' · Remote from '+filters.from:filters.remote&&comparison?' · Remote':''
  const headline=job?[job.title,job.company].filter(Boolean).join(' · ')
    :comparison?role+mode+' · '+comparison.map(c=>c.name+' '+c.n.toLocaleString('en-US')).join(' vs ')
    :role+' · '+area+mode+' · '+links.jobCountText(matches,filters.remote&&!filters.from)
  const desc=[filters.from?'Remote from '+filters.from:'',filters.since?'New since '+new Date(Number(filters.since)*1000).toISOString().slice(0,10):'',filters.remote?'Remote':'',filters.week?'Posted in 7 days':'',filters.scope?'Title only':'',
    catalogStamp(meta).label,'What about your profession?'].filter(Boolean).join(' · ')
  // Campaign parameters describe the referral, not the content. The image URL pins
  // the active edition even on an unversioned page.
  const canonical=new URL(url)
  canonical.searchParams.delete('utm_source')
  canonical.searchParams.delete('utm_medium')
  const path=origin+canonical.pathname.replace(/\/$/,'')
  const page=path+canonical.search
  canonical.searchParams.set('v',meta.version)
  return socialHead(page,path+'/preview.png'+canonical.search,headline,desc)+
    '\n<meta name="map-state" content="'+escape(JSON.stringify(filters))+'">'
}

const drawingScripts=['links','map-engine','flags','earth','cities','poster'].map(n=>'public/'+n+'.js')
const drawingFonts=[['Inter-latin','Inter'],['JetBrainsMono-400','Mono'],['Instrument','Serif'],['InstrumentItalic','Serif']]
  .map(([file,name])=>['public/fonts/'+file+'.woff2',name])
// Limit the experiment to the same private build as the interactive map.
const contextPath=!process.env.MAP_SITE_ORIGIN&&process.env.MAP_CONTEXT_DIR

// A change to a typeface or the shared projection also changes the exported
// PNGs. Use the same input lists for cache invalidation and rendering.
export function posterRevision(){
  const files=['sharing.mjs','public/flags.png',...drawingScripts,...drawingFonts.map(([path])=>path)]
  if(contextPath){
    files.push('public/career-ops.svg','experiments/terrain/paint.js','experiments/terrain/poster.mjs')
    if(existsSync(contextPath+'/index.json'))files.push(contextPath+'/index.json')
  }
  return digest(files.map(path=>digest(read(path))).join('|'))
}

// Give the landing page its own narrative and content-addressed PNG.
// Render at build time from the map's own projection and the bundled fonts.
// Search, employer and posting previews keep the individual result counts.
export function renderCover(meta){
  const W=1200,H=630
  const card=createCanvas(W,H),g=card.getContext('2d')
  const ink='#fffbf3',orange='#ffab58'
  g.fillStyle='#0a0908';g.fillRect(0,0,W,H)
  const glow=g.createRadialGradient(600,474,80,600,464,615)
  glow.addColorStop(0,'rgba(133,70,19,0.17)');glow.addColorStop(1,'rgba(151,86,23,0)')
  g.fillStyle=glow;g.fillRect(0,0,W,H)
  // Seed the stars so the resource digest is stable across builds.
  let seed=73
  const random=()=>{seed=seed*16807%2147483647;return seed/2147483647}
  for(let i=0;i<1180;i++){
    const s=.45+1.12*random()
    g.fillStyle='rgba(255,230,190,'+random()*.43+')'
    g.fillRect(random()*W,random()*H,s,s)
  }
  for(const [path,name] of drawingFonts)GlobalFonts.registerFromPath(path,name)
  // Paint a single instant of the final shot. The camera, cities, routes,
  // dot density and light falloff are shared with the interactive story.
  const earth=createCanvas(W,H)
  earth.style={}
  const clamp=x=>Math.max(0,Math.min(x,1))
  const env={devicePixelRatio:1,clamp,ease:t=>clamp(t)**2*(3-2*clamp(t)),blend:(a,b,t)=>a+(b-a)*t,
    node:()=>createCanvas(1,1)}
  env.window=env
  const files=['public/map-engine.js','public/earth.js','experiments/story/closing.js']
  const code=files.map(f=>read(f,'utf8')).join('\n;')
  const planet=runInNewContext(code+'\n;closingPlanet',env)
  // Frame the sunset below the copy and let the dawn sequence finish.
  const draw=planet(earth,W,333,H)
  draw(9.15,18)
  g.drawImage(earth,0,0)
  // A shallow glow follows the limb. Keep text above it for small link cards.
  const flare=g.createRadialGradient(0,0,0,0,0,152)
  flare.addColorStop(0,'rgba(255,235,173,.76)')
  flare.addColorStop(.095,'rgba(255,197,97,.40)')
  flare.addColorStop(.38,'rgba(248,154,57,.15)')
  flare.addColorStop(1,'rgba(246,139,17,0)')
  g.save();g.globalCompositeOperation='lighter'
  g.translate(W/2,337);g.scale(1,.4)
  g.fillStyle=flare;g.fillRect(-152,-152,304,304)
  g.restore()

  function line(text,x,y,font,color,spacing=0){
    g.fillStyle=color;g.font=font;g.letterSpacing=spacing+'px'
    g.fillText(text,x,y)
    g.letterSpacing='0px'
  }

  // Reuse the two outlines of the official mark instead of approximating
  // the type with system fonts in a headless runtime.
  const mark=read('public/career-ops.svg','utf8')
  g.save();g.translate(439,34);g.scale(.46,.46)
  g.fillStyle=mark.match(/<rect [^>]*fill="([^"]+)"/)[1]
  g.beginPath();g.roundRect(0,0,96,96,14);g.fill()
  for(const [,d,color] of mark.matchAll(/<path d="([^"]+)" fill="([^"]+)"/g)){
    g.fillStyle=color
    g.fill(new Path2D(d))
  }
  g.restore()
  line('career-ops.org/map',494,67,'650 29px Inter',ink,-1)
  g.textAlign='center'
  line('The shared map of who’s hiring.',W/2,158,'720 72px Inter',ink,-3)
  line('Built by the people looking.',W/2,232,'italic 61px Serif',orange,-.65)
  const volume=meta.total>=2000000?'Millions of jobs':'Explore jobs'
  line(volume+' · Free · No account',W/2,289,'500 31px Inter','#eee2d1',-.5)
  return card.toBuffer('image/png')
}

// Reuse the browser's still camera and typography, including for crawlers without JS.
// Only bundled drawing code enters this context. Card data is passed as values.
let renderer
export async function renderImage(data,filters,format,land,branding){
  if(!renderer){
    for(const [path,name] of drawingFonts)GlobalFonts.registerFromPath(path,name)
    const scripts=drawingScripts.map(path=>read(path,'utf8')).join('\n;')
    const env={clearTimeout,flagSprite:await loadImage('public/flags.png'),document:{createElement:()=>createCanvas(1,1)},matchMedia:()=>({matches:true})}
    env.window=env
    renderer=runInNewContext(scripts+'\n;({makePoster,cityShapes})',env)
  }
  if(contextPath&&data.city&&!branding&&!data.comparison&&!data.job){
    try{
      const {cityPoster}=await import('./experiments/terrain/poster.mjs')
      const card=await cityPoster(data,filters,format)
      if(card)return card
    }catch{/* A missing local tile must never prevent an ordinary share. */}
  }
  const shapes=filters.country&&filters.country!=='XX'?await renderer.cityShapes(land):null
  return renderer.makePoster(data,filters,shapes,format==='story',branding).encode('png')
}
