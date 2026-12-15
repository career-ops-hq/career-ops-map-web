// Produce only a fragment for the website owner. Do not write to the main site.
const origin=process.argv[2]||''
if(!/^https:\/\/[a-z0-9.-]+$/.test(origin)||new URL(origin).origin!==origin||
  ['https://career-ops.org','https://www.career-ops.org',process.env.MAP_SITE_ORIGIN].includes(origin))
  throw Error('Use the separate HTTPS transport host of the map container to avoid a routing loop')
const cache=['/map','/map/companies','/map/company/:slug','/map/:role/:area/:image(preview\\.png|story\\.png)',
  // Match the website rule. Keep Range requests out of rewrite caching.
  '/map-assets/:file((?!.*\\.(?:webm|m4a)$).*)','/map-icons/:file','/map-version.json','/map-sitemap.xml']
const routes=['/map','/map/:path*','/map-assets/:file','/map-icons/:file','/map-country.json','/map-version.json',
  '/map-sitemap.xml','/api/map','/api/related','/api/places']
console.log(JSON.stringify({
  headers:[
    ...cache.map(source=>({source,headers:[{key:'x-vercel-enable-rewrite-caching',value:'1'}]})),
    // The CDN consumes its own header at each hop. Repeat the policy here
    // even when the origin also sets it for the direct transport domain.
    {source:'/map-assets/:file(.*\\.(?:webm|m4a))',headers:[
      {key:'Vercel-CDN-Cache-Control',value:'no-store'},
      {key:'CDN-Cache-Control',value:'no-store'}
    ]}
  ],
  rewrites:routes.map(source=>({source,destination:origin+source}))
},null,2))
