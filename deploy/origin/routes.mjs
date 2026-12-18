// Produce only a fragment for the website owner. Do not write to the main site.
import {publicRewrites} from './delivery.mjs'
const [origin,cdn]=process.argv.slice(2)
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
  rewrites:[...publicRewrites(origin,cdn),...routes.map(source=>({source,destination:origin+source}))]
},null,2))
