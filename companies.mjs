// Turn reviewed identities into static, linkable map entries. The directory,
// crawlable fallback and hydrated explorer share one profile and result set.
import {mapEdition} from './map-edition.mjs'
import {addCommunityPages} from './company-community.mjs'
import {DatabaseSync} from 'node:sqlite'
import {readFileSync as read,existsSync} from 'node:fs'
import {identities,search,meta,cityDB,withPostingFacts} from './catalog.mjs'
import {digest} from './artifacts.mjs'
import {socialHead,renderImage,pageGraph} from './sharing.mjs'
import links from './public/links.js'
import {companySignals,connectCompanies} from './recommendations.mjs'
import {loadImage} from '@napi-rs/canvas'

const html=value=>String(value).replace(/[&<>"']/g,c=>'&#'+c.charCodeAt(0)+';')
const json=value=>JSON.stringify(value).replaceAll('<','\\u003c')
const num=n=>n.toLocaleString('en-US')
// Build offline. Match the identity, provider and resolved domain before combining
// catalog totals with a logo, biography or banner.
export function companyBundle(logos,asset){
  const entries=new Map(),index=[],redirects=new Map()
  if(identities.size){
    const db=new DatabaseSync(mapEdition().catalog,{readOnly:true})
    db.prepare('attach ? as brands').run('file:'+mapEdition().brands+'?mode=ro')
    const signals=companySignals(db,meta)
    const counts=db.prepare(`select count(distinct case when url like 'https://%' then url end) urls,
      count(distinct lower(trim(title))) titles from card where rowid in
      (select card from brands.logos where identity=?)`)
    for(const c of identities.values()){
      const brand=logos.brands.get(c.domain)
      if(!brand)continue
      const {id,name,slug,domain}=c
      const dir='data/logos/profiles/'+digest(domain)+'/'
      const p=JSON.parse(read(dir+'profile.json'))
      if(c.provider!==p.id||!c.domains.includes(p.resolved))throw Error('Review identity '+name)
      const bio=c.bio?p.description?.trim().slice(0,800):''
      const linkedin=brand.skipLinkedin?undefined:p.socials?.linkedin
      const banner=c.banner&&p.assets['banner-0']&&existsSync(dir+'banner-0.webp')?
        asset('banner.webp',read(dir+'banner-0.webp'),dir+'banner-0.webp'):undefined
      const data=logos.decorate(withPostingFacts(search(new URLSearchParams({org:id}))))
      const {total,remote,countries,unplaced}=data
      const {urls,titles}=counts.get(id)
      const {old,dated,roles,usable}=signals[id]
      // A browseable profile only enters the sitemap when it also has distinct
      // original jobs, meaningful titles, mapped activity and a description.
      const seo=!!(bio&&urls>=5&&titles>=3&&total-unplaced>=5&&usable>=5)
      for(const s of [slug,...(c.oldSlugs||[])]){
        if(!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(s)||cityDB.slug(s)||/^(world|remote|country-.*)$/.test(s)||entries.has(s)||redirects.has(s))
          throw Error('Company URL collision '+s)
        if(s!==slug)redirects.set(s,slug)
      }
      const path='/map/company/'+encodeURIComponent(slug)
      const summary={id,name,slug,path,total,remote,unplaced,markets:countries.length,logo:brand.logo,inset:brand.inset,
        accent:brand.accent,aliases:c.aliases,seo}
      const profile={...summary,domain:p.resolved,bio,banner,indexed:p.indexed?.slice(0,10),group:c.group,
        linkedin:/^https:\/\/(?:[a-z]+\.)?linkedin\.com\/company\//i.test(linkedin)?linkedin:undefined,
        old,dated,roles,top:countries.slice(0,5),version:meta.version}
      entries.set(slug,{profile,data})
      index.push(summary)
    }
    db.close()
    connectCompanies(entries,signals)
  }
  // Add community pages only after computing the reviewed directory and
  // its peer recommendations. Rebuild their counts from the new search
  // index instead of copying result pages with obsolete numeric row ids.
  const primary=mapEdition().primary??mapEdition()
  if(primary.manifest?.community){
    const db=new DatabaseSync(primary.catalog,{readOnly:true})
    try{
      db.prepare('attach ? as brands').run('file:'+primary.brands+'?mode=ro')
      const statements=db.prepare('select c.title, f.day from brands.logos b join card c on c.rowid=b.card '+
        'join facts f on f.rowid=c.rowid where b.identity=? order by b.card')
      const profiles=db.prepare('select record from brands.community order by id').all().map(row=>JSON.parse(row.record))
      addCommunityPages({profiles,entries,index,redirects,version:meta.version,asset,
        search:id=>logos.decorate(withPostingFacts(search(new URLSearchParams({org:id})))),
        rows:id=>statements.iterate(id),citySlug:slug=>cityDB.slug(slug)})
    }finally{db.close()}
  }
  return companyFiles({entries,index,redirects},asset)
}

// Each new edition has its own metadata and content-addressed profile paths,
// even when all reviewed employers have the very same jobs.
export function companyFiles({entries,index,redirects},asset){
  for(const c of index){
    const entry=entries.get(c.slug)
    c.file=entry.file=asset('company.json',json({profile:entry.profile,data:entry.data}))
  }
  index.sort((a,b)=>a.name.localeCompare(b.name,'en'))
  const file=asset('companies.json',json(index.map(({accent,remote,unplaced,...row})=>row)))
  return {entries,index,file,redirects}
}
// Embed the first result page and a canonical employer id. Filters applied after
// arrival are URL state and leave the canonical company URL stable.
export function companyPage(site,item,origin,release=false){
  const {profile:c,data}=item
  const root=origin+c.path
  const media=root+'/preview.png?v='+digest(item.file+site.revision)
  const title=c.name+' jobs worldwide · '+num(c.total)+(c.total===1?' posting':' postings')
  const description='Explore '+num(c.total)+(c.total===1?' job posting':' job postings')+' at '+c.name+' with '+num(c.markets)+(c.markets===1?' market':' markets')+' identified. '+num(c.remote)+' marked remote. Catalog '+meta.built.slice(0,10)+'.'
  const state={org:c.id,employer:c.name,exact:'1',view:'jobs'}
  const head=socialHead(root,media,title,description)+
    pageGraph(origin,{path:c.path,name:title,description,company:c})+
    '<link rel="canonical" href="'+html(root)+'"><meta name="description" content="'+html(description)+'">'+
    '<meta name="map-state" content="'+html(JSON.stringify(state))+'">'+
    '<script type="application/json" id="company-seed">'+json({profile:c,data})+'</script>'
  const filtered=(params,text)=>'<a href="'+c.path+'#explore?'+html(new URLSearchParams({...state,...params}))+'">'+html(text)+'</a>'
  const market=c.top.map(r=>filtered({country:r.code},r.name+' · '+num(r.n))).join(' · ')
  const roles=c.roles.map(r=>filtered({q:r.title,scope:'title'},r.title)).join(' · ')
  const peers=c.related.map(r=>'<li><a href="'+r.path+'">'+html(r.name)+'</a> · '+links.jobCountText(r.total)+' · shared title term “'+html(r.term)+'”</li>').join('')
  // Keep a useful HTML fallback for crawlers and readers without JavaScript. Only
  // emit distinct web URLs from the original postings.
  const seen=new Set()
  const jobs=data.cards.filter(r=>{
    if(!/^https?:\/\//i.test(r.url)||seen.has(r.url))return false
    seen.add(r.url)
    return true
  }).map(r=>'<li><a rel="nofollow noreferrer" href="'+html(r.url)+'">'+html(r.title)+'</a> '+html(r.location)+'</li>').join('')
  const article='<article id="company-fallback" class="companyDirectory"><a href="/map">co · career-ops Map</a><h1>'+html(title)+'</h1>'+
    (c.group?'<p>These jobs come from the group’s job board. Check each posting for the hiring company.</p>':'')+
    (c.bio?'<p>'+html(c.bio)+'</p>':'')+'<p>'+html(description)+'</p>'+
    (roles?'<h2>'+(c.community?'Open roles':'Common job titles')+'</h2><p>'+roles+'</p>':'')+
    (market?'<h2>Top markets</h2><p>'+market+'</p>':'')+
    '<p>'+num(c.unplaced)+' without a country. A posting can cover multiple markets. Remote roles can have geographic restrictions.</p>'+
    '<h2>Job postings at '+html(c.name)+'</h2><p>'+num(c.dated)+' postings have a publication date. '+num(c.old)+' are over a year old. Check availability with the employer.</p><ul>'+jobs+'</ul>'+
    (peers?'<h2>Companies with similar roles</h2><ul>'+peers+'</ul>':'')+'<a href="/map/companies">Explore companies</a></article>'
  // The hero stays in the document for “Back to story”. While the company
  // is active its name is the only H1, both before and after hydration.
  let page=site.page(head,true).replace('<h1>','<h2 data-home-heading>').replace('</h1>','</h2>')
    .replace('<body>',()=>'<body>'+article)
  if(release&&c.seo)page=page.replace('noindex,nofollow','index,follow')
  return page
}
// Browsable community profiles stay out of the editorial sitemap. A private
// preview also receives the origin's noindex header.
export function companyDirectory(site,origin,release=false){
  // Newly added employers should be browsable here as soon as the map
  // can find them. Sitemap admission remains a separate editorial choice.
  const companies=site.companies.index.filter(c=>c.seo||c.community)
  const intro=companies.some(c=>c.community)?'Browse reviewed profiles and companies recently added to this map.':
    'This directory features employers with a reviewed profile and several mapped jobs.'
  const path='/map/companies',name='Explore companies'
  const description='Browse hiring locations, remote job counts and common roles across '+companies.length+' employers on career-ops Map.'
  const head=socialHead(origin+path,new URL(site.templates.cover,origin).href,name,description)+
    pageGraph(origin,{path,name,description})
  const rows=companies.map(c=>'<a href="'+c.path+'" data-remote="'+c.remote+'"><img loading="lazy" '+(c.inset?'class="logoInset" ':'')+'src="'+c.logo+'" alt=""><span>'+html(c.name)+'</span><small>'+links.jobCountText(c.total)+'<br>'+num(c.markets)+(c.markets===1?' market':' markets')+'</small></a>').join('')
  return '<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="'+(release?'index,follow':'noindex,nofollow')+'"><link rel="canonical" href="'+origin+'/map/companies">'+head+site.templates.icons+
    '<meta name="description" content="'+html(description)+'"><link rel="stylesheet" href="'+site.css+'"><script defer src="'+site.directoryJS+'"></script>'+
    '<main class="companyDirectory"><a href="/map">co · career-ops Map</a><h1>Explore companies</h1>'+
    '<p>'+intro+' '+
    '<a href="/map#explore?view=jobs">Search all '+meta.boards.toLocaleString('en-US')+' job boards →</a></p>'+
    '<form id="directoryFilters" role="search" hidden><input type="search" name="company" aria-label="Filter company profiles" placeholder="Filter profiles by name" autocomplete="off"><label><input type="checkbox" name="remote"> Has remote jobs</label><button type="reset" class="quiet">Clear filters</button></form>'+
    '<p id="directoryCount" role="status"></p>'+
    '<aside id="directorySuggest" hidden><strong>Know their website?</strong><p>Share a company or careers page so we can check for open jobs.</p>'+
    '<a href="/map#add-company">Add a company →</a></aside>'+
    '<section id="employers" aria-label="Companies">'+rows+'</section><a href="/map#explore?view=jobs">Search all job postings →</a></main></html>'
}
export function companySitemap(site,origin,{includeHome=false}={}){
  const paths=['/map/companies',...site.companies.index.filter(c=>c.seo).map(c=>c.path)]
  if(includeHome)paths.unshift('/map')
  // Pin lastmod to the source catalog. A rebuild or a crawler visit must
  // never claim that every job page changed today.
  const day=new Date(meta.built).toISOString().slice(0,10)
  return '<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">'+paths.map(path=>'<url><loc>'+html(origin+path)+'</loc><lastmod>'+day+'</lastmod></url>').join('')+'</urlset>'
}
// Offline export of selected company posters. The live origin passes the same data
// and local logo to poster-service.mjs on a cache miss.
export async function companyPoster(site,item,format){
  const {data,profile}=item
  const logo=await loadImage(site.assets.get(profile.logo))
  return renderImage(data,{employer:profile.name},format,()=>JSON.parse(site.assets.get(site.land)),{logo,accent:profile.accent})
}
