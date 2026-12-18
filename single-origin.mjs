// Runtime contract for a single public container behind the main site's proxy.
// This path is opt-in. The static export and private preview remain independent.
import {isIP} from 'node:net'
import {companyDirectory,companyPage,companySitemap} from './companies.mjs'
import {lru} from './lru.mjs'
import {digest} from './artifacts.mjs'
import {withStars} from './project-stars.mjs'
import {homeHead,mapDescription} from './sharing.mjs'

export function containerOptions({site,api,env=process.env,argv=process.argv}){
  if(!argv.includes('--public-container'))return null
  if(!site||site!==api||env.MAP_PUBLIC_CONTAINER!=='1'||!env.MAP_BUNDLE_FILE||
    !/^[a-f0-9]{24}$/.test(env.MAP_EDITION||'')||env.MAP_LOGO_LIMIT!=='0'||
    env.MAP_CONTAINER_PREVIEW||env.MAP_PREVIEW_COUNTRY||env.VERCEL_ENV&&env.VERCEL_ENV!=='production'||
    argv.some(a=>['--tailscale','--story-trial','--classic-search','--vercel'].includes(a)))
    throw Error('Use a prepared public container with one HTTPS origin, a pinned edition and disabled logo downloads')
  const port=Number(env.PORT||80)
  if(!Number.isInteger(port)||port<1||port>65535)throw Error('Invalid PORT')
  // An external rewrite may set Host to the deployment instead of the website.
  // Never derive metadata, redirects or API calls from that incoming Host.
  const hosts=new Set([new URL(site).host])
  for(const name of [env.MAP_CONTAINER_HOST,env.VERCEL_URL,env.VERCEL_PROJECT_PRODUCTION_URL]){
    if(!name)continue
    if(!/^[a-z0-9.-]+$/.test(name)||new URL('https://'+name).hostname!==name)throw Error('Invalid container host')
    hosts.add(name)
  }
  const proxy=env.MAP_TRUST_VERCEL==='1'
  // Testing a staged deployment through its exact Vercel URL must not
  // cross over to the live API. Origin and Host must both match the
  // platform-injected URL. Never allow an arbitrary *.vercel.app caller.
  const deployment=env.VERCEL_URL
  return {port,hosts,
    directOrigin(req){
      if(deployment&&deployment!==new URL(site).host&&req.headers.host===deployment&&
          req.headers.origin==='https://'+deployment)return 'https://'+deployment
    },
    client(req){
      const ip=req.headers['x-vercel-forwarded-for']
      return proxy&&isIP(ip||'')?ip:req.socket.remoteAddress
    },
    country(req){
      const cc=req.headers['x-vercel-ip-country']
      return proxy&&/^[A-Z]{2}$/.test(cc||'')?cc:undefined
    }}
}

function tagged(body){
  const bytes=Buffer.from(body)
  return {bytes,hash:digest(bytes)}
}

// The six-figure HTML templates and the directory are identical for all users.
// Keep Buffer identity so repeated origin requests reuse the gzip representation.
export function publicDocuments(bundle,site,meta,stars){
  const canonical='<link rel="canonical" href="'+site+'/map">'
  const description='<meta name="description" content="'+mapDescription(meta)+'">'
  const home=bundle.page(homeHead(site,meta,bundle.templates.cover)+canonical+description)
    .replace('name="robots" content="noindex,nofollow"','name="robots" content="index,follow"')
  if(!home.includes('name="robots" content="index,follow"'))throw Error('Missing public landing robots tag')
  let label,landing=tagged(home)
  return {
    get home(){
      const next=stars?.()
      if(next!==label){
        label=next
        landing=tagged(withStars(home,label))
      }
      return landing
    },
    directory:tagged(companyDirectory(bundle,site,true)),
    sitemap:tagged(companySitemap(bundle,site,{includeHome:true})),
    version:tagged(JSON.stringify({version:meta.version}))
  }
}

// The site and catalog are pinned for the whole process. Cache only resolved
// company documents. Never use a request URL, user filters or headers as keys.
// Buffer identity also lets concurrent requests share one gzip operation.
export function companyDocuments(bundle,site,stars){
  const pages=lru(32,4*1024*1024)
  return slug=>{
    const label=stars?.(),key=(label||'')+'|'+slug
    const hit=pages.get(key)
    if(hit)return hit
    const item=bundle.companies.entries.get(slug)
    if(!item)return
    const doc=tagged(withStars(companyPage(bundle,item,site,true),label))
    doc.index=item.profile.seo
    return pages.put(key,doc,doc.bytes.length)
  }
}

// GET and HEAD use weak comparison across identity, gzip and Brotli. A cache
// can validate a named asset before SQLite fetches the image or script blob.
export function notModified(req,res,hash){
  const tag='"'+hash+'"'
  res.setHeader('ETag','W/'+tag)
  const value=req.headers['if-none-match']
  if(!value||!(value.trim()==='*'||value.split(',').some(t=>t.trim().replace(/^W\//,'')===tag)))return false
  res.statusCode=304
  res.end()
  return true
}

const exact=new Set(['/map','/map/','/map/companies','/map-sitemap.xml','/map-version.json','/map-country.json',
  '/api/map','/api/related','/api/places'])
export function publicPath(path){
  return exact.has(path)||/^\/map-assets\/[a-f0-9]{24}-[\w.-]+$/.test(path)||
    /^\/map-icons\/[a-f0-9]{24}\.webp$/.test(path)||
    /^\/map\/[^/]+\/[^/]+(?:\/(?:preview|story)\.png)?\/?$/.test(path)
}
