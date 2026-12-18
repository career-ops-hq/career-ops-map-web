// Read the public fact that powers the career-ops.org star button. The
// website already handles GitHub rate limits. Its SoftwareSourceCode JSON-LD
// is a structured public source, independent of navigation markup and locale.
// Only the fixed URL below is fetched. Never forward a visitor's headers.
const website='https://career-ops.org/'
const repo='https://github.com/career-ops-hq/career-ops'
const maxBytes=512*1024

export function websiteStars(html){
  const blocks=html.matchAll(/<script\b[^>]*\btype=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script\s*>/gi)
  for(const [,source] of blocks){
    let data
    try{data=JSON.parse(source)}catch{continue}
    const nodes=data?.['@graph']??data
    for(const node of Array.isArray(nodes)?nodes:[nodes]){
      if(node?.['@type']!=='SoftwareSourceCode'||node.codeRepository!==repo)continue
      const facts=node.interactionStatistic
      for(const row of Array.isArray(facts)?facts:[facts]){
        if(row?.['@type']!=='InteractionCounter'||row.name!=='GitHub stars'||
            row.interactionType!=='https://schema.org/LikeAction')continue
        const n=row.userInteractionCount
        // Discard the site's older emergency floor. Keep the last valid
        // sample or the reviewed value in the release when the feed fails.
        if(Number.isSafeInteger(n)&&n>=89000&&n<1_000_000_000)return n
      }
    }
  }
}

async function readStars(request){
  const response=await request(website,{signal:AbortSignal.timeout(2500),
    credentials:'omit',referrerPolicy:'no-referrer',redirect:'error',
    headers:{Accept:'text/html','User-Agent':'career-ops-map/project-stars'}})
  if(response.status!==200||!/^text\/html\b/i.test(response.headers.get('content-type')||'')){
    await response.body?.cancel()
    return
  }
  let n=0
  const chunks=[]
  for await(const part of response.body){
    n+=part.byteLength
    if(n>maxBytes)return
    chunks.push(part)
  }
  return websiteStars(Buffer.concat(chunks).toString('utf8'))
}

// Synchronous stale-while-revalidate per process. A burst of requests shares
// one refresh. No timers, cron jobs, browser requests or storage credentials.
// A new page never has to wait on the network for this decoration.
export function projectStars(request=fetch,now=Date.now){
  let current,refreshAt=0,pending=false
  return ()=>{
    if(!pending&&now()>=refreshAt){
      pending=true
      refreshAt=now()+3600000
      readStars(request).then(value=>{
        // Match formatStarsCompact on career-ops.org. Never round up.
        if(value)current=Math.floor(value/100)/10+'K'
      }).catch(()=>{}).finally(()=>{pending=false})
    }
    return current
  }
}

// Only replace a known attribute in the template. The cached document and
// its ETag are rebuilt together when the displayed value changes.
export function withStars(html,label){
  return /^\d{2,6}(?:\.\d)?K$/.test(label)?html.replace(/(<a id="coreRepo" data-stars=")[\d.]+K"/,(_,prefix)=>prefix+label+'"'):html
}
