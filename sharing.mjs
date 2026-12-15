import {readFileSync as read} from 'node:fs'
import {runInNewContext} from 'node:vm'
import {createCanvas,GlobalFonts,loadImage} from '@napi-rs/canvas'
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
  if(city&&!filters.compare&&['25','50','100'].includes(p.get('radius')))filters.radius=p.get('radius')
  return {filters,format}
}

const escape=s=>String(s).replace(/[&<>"']/g,c=>'&#'+c.charCodeAt(0)+';')
// Keep social card dimensions and image location in the server HTML. Most link
// unfurlers never run the client scripts.
export function socialHead(page,image,headline,description){
  const title=headline+' | career-ops Map'
  const tags={'og:type':'website','og:title':title,'og:description':description,'og:url':page,'og:image':image,
    'og:image:type':'image/png','og:image:width':1200,'og:image:height':630,'og:image:alt':headline,
    'twitter:card':'summary_large_image','twitter:title':title,'twitter:description':description,
    'twitter:image':image,'twitter:image:alt':headline}
  return '<title>'+escape(title)+'</title>\n'+Object.entries(tags).map(([k,v])=>
    '<meta '+(k.startsWith('og:')?'property':'name')+'="'+k+'" content="'+escape(v)+'">').join('\n')
}

export function jobVolume({total}){
  return links.postingCount(total)+(total===1?' job posting':' job postings')
}

export function homeHead(origin,meta,cover){
  // The cover uses the world poster, without turning the landing page into a search.
  return socialHead(origin+'/map',cover||origin+'/map/all-roles/world/preview.png?v='+encodeURIComponent(meta.version),
    'The shared map of who’s hiring.', 'Built by the people looking. '+jobVolume(meta)+' from employers’ job boards. Companies use AI to shortlist candidates. Who makes your shortlist?')
}

export function mapHead(url,origin,data,filters){
  const {city,comparison,job,matches,countries,meta}=data
  const area=city?city.name+(city.country?', '+city.country:'')+(+filters.radius?' · '+filters.radius+' km':'')
    :filters.country==='XX'?'Country unknown':countries.find(c=>c.code===filters.country)?.name||filters.country||'Worldwide'
  const role=[filters.q,filters.employer,...data.entityLabels||[]].filter(Boolean).join(' · ')||'All roles'
  // Some networks only display the title. Keep a job's location and the
  // country it can be done from distinct even when the description is hidden.
  const mode=filters.from?' · Remote from '+filters.from:filters.remote&&comparison?' · Remote':''
  const headline=job?[job.title,job.company].filter(Boolean).join(' · ')
    :comparison?role+mode+' · '+comparison.map(c=>c.name+' '+c.n.toLocaleString('en-US')).join(' vs ')
    :role+' · '+area+mode+' · '+links.jobCountText(matches,filters.remote&&!filters.from)
  const desc=[filters.from?'Remote from '+filters.from:'',filters.since?'New since '+new Date(Number(filters.since)*1000).toISOString().slice(0,10):'',filters.remote?'Remote':'',filters.week?'Posted in 7 days':'',filters.scope?'Title only':'',
    'Catalog '+meta.built.slice(0,10),'What about your profession?'].filter(Boolean).join(' · ')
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

// A change to a typeface or the shared projection also changes the exported
// PNGs. Use the same input lists for cache invalidation and rendering.
export function posterRevision(){
  const files=['sharing.mjs','public/flags.png',...drawingScripts,...drawingFonts.map(([path])=>path)]
  return digest(files.map(path=>digest(read(path))).join('|'))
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
  const shapes=filters.country&&filters.country!=='XX'?await renderer.cityShapes(land):null
  return renderer.makePoster(data,filters,shapes,format==='story',branding).encode('png')
}
