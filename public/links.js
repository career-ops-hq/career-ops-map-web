// The public path is generated only when a visitor asks to share.
// The explicit query preserves punctuation and prefix matching when slugging is lossy.
function placeSlug(text){
  return text.normalize('NFD').replace(/\p{M}/gu,'').toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu,'-').replace(/^-|-$/g,'')
}
// A search can be literally “company” or “api”. Keep it in q instead of
// generating a URL that could later resolve to a directory or employer.
// Previously shared role paths remain readable by the origin.
const reservedMapPaths=new Set(['company','companies','job','jobs','places','data','about','guide','api'])
function mapPath(s,data,view,job){
  const slug=placeSlug(s.q)
  const role=slug&&!reservedMapPaths.has(slug)?slug:'all-roles'
  const city=data.city
  const area=city?city.slug:s.country?'country-'+s.country.toLowerCase():s.remote?'remote':'world'
  const p=new URLSearchParams()
  if((role==='all-roles'?'':role.replaceAll('-',' '))!==s.q.toLowerCase())p.set('q',s.q)
  if(s.q&&!s.scope)p.set('scope','all')
  if(!s.q&&s.scope)p.set('scope','title')
  if(s.remote&&area!=='remote')p.set('remote','1')
  if(city&&!s.compare){
    if(Number(s.drive)>0)p.set('drive',s.drive)
    else if(Number(s.radius)>0)p.set('radius',s.radius)
  }
  for(const key of ['entities','week','offset','compare','employer','org','from','exact','since'])if(s[key])p.set(key,s[key])
  if(view!=='jobs')p.set('view',view)
  if(job)p.set('job',job.id)
  p.set('v',data.meta.version)
  return '/map/'+encodeURIComponent(role)+'/'+encodeURIComponent(area)+'?'+p
}

// Links for other people always use the public front door. Never forward a
// preview host, transport host, hash or preview flags. The only input here
// is a mapPath or canonical company path computed from the current view.
function socialLinks(mapURL,text){
  if(!mapURL.pathname.startsWith('/map/'))throw Error('Missing map path')
  const shared=new URL('https://career-ops.org')
  shared.pathname=mapURL.pathname
  shared.search=mapURL.search
  const url=shared.href
  const post=text+'\n'+url
  function forChannel(source){
    const link=new URL(url)
    link.searchParams.set('utm_source',source)
    link.searchParams.set('utm_medium','social')
    return link.href
  }
  const intent=(base,params)=>base+'?'+new URLSearchParams(params)
  return {url,post,channels:{
    linkedin:intent('https://www.linkedin.com/sharing/share-offsite/',{url:forChannel('linkedin')}),
    x:intent('https://twitter.com/intent/tweet',{text,url:forChannel('x')}),
    whatsapp:intent('https://wa.me/',{text:text+'\n'+forChannel('whatsapp')})
  }}
}

// The publisher, origin and tab must agree on one key. Keep punctuation,
// case and FTS prefixes. A view or campaign tag alone never changes a result.
function mapKey(input){
  const p=new URLSearchParams(input)
  const keys=['q','entities','scope','employer','org','week','remote','from','exact','since','insights','count']
  if(p.get('cities')==='world'){
    keys.push('cities')
    // The animation's strongest 40 cities can never satisfy a Cities tab.
    if(p.get('pulses')==='1')keys.push('pulses')
  }
  else if(p.get('discover')==='1')keys.push('discover')
  else{
    keys.push('country','city')
    if(p.get('city')&&!p.get('compare'))keys.push('radius','drive')
    keys.push('compare','offset','story','job','v')
  }
  const out=new URLSearchParams()
  for(const key of keys){
    const value=p.get(key)
    if(value&&!(key==='offset'&&value==='0'))out.set(key,value)
  }
  return out.toString()
}
// The landing, shared preview and desktop counter must quote the same
// published total. Round once in units of 10,000 postings so a half step
// such as 2,445,000 is not rounded down by floating-point formatting.
function postingCount(total,compact=false){
  if(total<1_000_000)return total.toLocaleString('en-US')
  const millions=(Math.round(total/10_000)/100).toFixed(2)
  return millions+(compact?'M':' million')
}
// Format the number of matches, including zero, identically in explorer
// controls, company pages and previews that a crawler sees without JS.
function jobCountText(n,remote=false){
  return n.toLocaleString('en-US')+(remote?' remote':'')+(n===1?' job':' jobs')
}
// Match the server title when a visitor returns from the explorer. Demo
// and smaller catalogs must not advertise millions of jobs.
function mapTitle(total){
  return (total>=2_000_000?"Who's hiring: search millions of job postings":'The shared map of who’s hiring.')+' | career-ops Map'
}
// One description for active chips, saved searches and the share image.
function reachLabel(f){
  return +f.drive?f.drive+' min by car':+f.radius?f.radius+' km':''
}
if(typeof module!=='undefined')module.exports={placeSlug,mapPath,socialLinks,mapKey,postingCount,jobCountText,mapTitle,reachLabel}
