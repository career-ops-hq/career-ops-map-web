// Optional, read-only static transport. Keep the two URL families identical
// in the website rules, static output and fallback. The main site continues
// to route every search, country hint, audio request and poster to the app.
const file=String.raw`[a-f0-9]{24}-[A-Za-z0-9_.-]+\.(?:js|css|woff2|png|jpg|webp|svg|json)`
const slug='[a-z0-9-]+'
export const assetPattern=new RegExp('^/map-assets/'+file+'$')
export const companyPattern=new RegExp('^/map/company/'+slug+'$')

export function transport(origin,site=process.env.MAP_SITE_ORIGIN){
  if(!/^https:\/\/[a-z0-9.-]+$/.test(origin)||new URL(origin).origin!==origin||
    ['https://career-ops.org','https://www.career-ops.org',site].includes(origin))
    throw Error('Use a separate HTTPS transport host to avoid a routing loop')
  return origin
}

export function publicRewrites(origin,cdn){
  transport(origin)
  if(!cdn)return []
  if(transport(cdn)===origin)throw Error('Use different static and container hosts')
  return [
    {source:'/map-assets/:file('+file+')',destination:cdn+'/map-assets/:file'},
    {source:'/map/company/:slug('+slug+')',destination:cdn+'/map/company/:slug'}
  ]
}

// The filesystem wins, including for URLs in open tabs from a previous build.
// A direct (noindex) company, a redirect or a missing hash is resolved by the
// existing handler. Never give these fallback responses the static hit headers.
export function staticConfig(origin,{site,policy,immutable,publicPage,version}){
  transport(origin,site)
  const methods=['GET','HEAD']
  const fallback=(prefix,match)=>({src:'^'+prefix+'('+match+')$',methods,dest:origin+prefix+'$1'})
  const hit=(pattern,headers)=>({src:pattern.source,methods,headers:{
    'Referrer-Policy':'no-referrer','Content-Security-Policy':policy,'X-Content-Type-Options':'nosniff',
    ...headers
  },continue:true})
  return {version:3,routes:[
    {handle:'filesystem'},
    fallback('/map-assets/',file),
    fallback('/map/company/',slug),
    {handle:'hit'},
    hit(assetPattern,{'Cache-Control':immutable,'CDN-Cache-Control':immutable,'X-Robots-Tag':'noindex, nofollow'}),
    hit(companyPattern,{'Cache-Control':publicPage,'CDN-Cache-Control':'public, max-age=300, stale-while-revalidate=60',
      'Vercel-Cache-Tag':'map-'+version,'X-Robots-Tag':'index, follow'})
  ],overrides:{}}
}
