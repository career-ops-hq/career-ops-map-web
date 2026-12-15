// Produce only a fragment for the website owner. Do not write to the main site.
const origin=process.argv[2]||''
if(!/^https:\/\/[a-z0-9.-]+$/.test(origin)||new URL(origin).origin!==origin||
  ['https://career-ops.org','https://www.career-ops.org',process.env.MAP_SITE_ORIGIN].includes(origin))
  throw Error('Use the separate HTTPS transport host of the map container to avoid a routing loop')
const cache=['/map','/map/companies','/map/company/:slug','/map/:role/:area/:image(preview\\.png|story\\.png)',
  '/map-assets/:file','/map-icons/:file','/map-version.json','/map-sitemap.xml']
const routes=['/map','/map/:path*','/map-assets/:file','/map-icons/:file','/map-country.json','/map-version.json',
  '/map-sitemap.xml','/api/map','/api/related','/api/places']
console.log(JSON.stringify({
  headers:cache.map(source=>({source,headers:[{key:'x-vercel-enable-rewrite-caching',value:'1'}]})),
  rewrites:routes.map(source=>({source,destination:origin+source}))
},null,2))
