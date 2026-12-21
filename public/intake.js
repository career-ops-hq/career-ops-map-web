'use strict'
// Prepare the public address without a lookup. On explicit submission the
// registry distinguishes public employer leads from recognized job boards.
;(()=>{
  const byHost=new Map(Object.entries({
    'applicantpro.com':'/jobs/','prevueaps.ca':'/jobs/','careers.hibob.com':'/jobs',
    'applytojob.com':'/apply','keka.com':'/careers','avature.net':'/careers/SearchJobs',
    'eightfold.ai':'/careers'
  }))
  for(const domain of ['recruitee.com','breezy.hr','bamboohr.com','pinpointhq.com','hirehive.com',
    'homerun.co','schoolspring.com','taleez.com','varbi.com','teamtailor.com','hire.trakstar.com',
    'turbohire.co','jobs.personio.de','jobs.personio.com'])byHost.set(domain,'')
  const segment=s=>s&&/^[\w.-]{1,100}$/.test(s)&&s!=='.'&&s!=='..'?s:''
  // Recognize a single public address. Never accept credentials or raw input
  // as a form field to post. Reject private paths containing an email or token.
  function companyURL(input){
    const value=input.trim()
    if(!value||value.length>4096||/[\s\\]/.test(value))return ''
    let u
    try{u=new URL(/^[a-z][\w+.-]*:/i.test(value)?value:'https://'+value)}
    catch{return ''}
    if(!/^https?:$/.test(u.protocol)||u.username||u.password||u.port)return ''
    const h=u.hostname.replace(/\.$/,'')
    if(h.length>253||!/^(?:[a-z0-9-]+\.)+[a-z][a-z0-9-]+$/.test(h)||
      /\.(local|internal|localhost|localdomain|lan|home|invalid|onion)$/.test(h)||
      h.split('.').some(part=>part.length>63||part.startsWith('-')||part.endsWith('-')))return ''
    u.hostname=h
    return u
  }
  function publicPath(value){
    let decoded
    try{decoded=decodeURIComponent(value)}catch{return false}
    return !/[@?#\\\x00-\x1f]|%(?:25|40|23|3f|2f|5c)|\/(?:login|signin|sign-in|password|token|reset|invite|auth|oauth|unsubscribe)(?:\/|$)/i.test(decoded)
  }
  function boardAddress(input,partsOut){
    const u=companyURL(input)
    // Reject a private path even if converting an ATS link would strip it.
    if(!u||!publicPath(u.pathname))return ''
    const h=u.hostname
    const parts=u.pathname.split('/').filter(Boolean)
    const [first,second,third,fourth]=parts.map(segment)
    const base='https://'+h
    const [label,...rest]=h.split('.'),domain=rest.join('.')
    const query=k=>segment(u.searchParams.get(k))
    const path=(host,id,suffix='')=>id?'https://'+host+'/'+id+suffix:''
    function known(){
      if(/^(?:job-)?boards\.(?:eu\.)?greenhouse\.io$/.test(h))
        return path(h.replace(/^boards\./,'job-boards.'),!first||first==='embed'?query('for'):first)
      if(/^boards-api\.(?:eu\.)?greenhouse\.io$/.test(h)&&first==='v1'&&second==='boards')
        return path(h.replace('boards-api','job-boards'),third)
      if(/^api\.(?:eu\.)?lever\.co$/.test(h)&&first==='v0'&&second==='postings')return path(h.replace('api.','jobs.'),third)
      if(h==='api.ashbyhq.com'&&first==='posting-api'&&second==='job-board')return path('jobs.ashbyhq.com',third)
      if(h==='api.smartrecruiters.com'&&first==='v1'&&second==='companies')return path('careers.smartrecruiters.com',third)
      if(['jobs.lever.co','jobs.eu.lever.co','jobs.ashbyhq.com','jobs.jobvite.com','careers.smartrecruiters.com'].includes(h))return path(h,first)
      if(h==='jobs.smartrecruiters.com')return path('careers.smartrecruiters.com',first)
      if(h==='apply.workable.com'){
        const account=first==='api'?parts.indexOf('accounts'):-1
        return path(h,account>=0?segment(parts[account+1]):first==='j'||first==='api'?'':first)
      }
      if(h==='ats.rippling.com'){
        const i=/^[a-z]{2}-[A-Z]{2}$/.test(first)?1:0
        return path(h,segment(parts[i+(parts[i]==='embed'?1:0)]),'/jobs')
      }
      if(h==='myjobs.adp.com')return path(h,first,'/cx/job-listing')
      if(/^(www\.)?join\.com$/.test(h)&&first==='companies')return path('join.com/companies',second)
      if(h==='feed.homerun.co'&&first)return 'https://'+first.toLowerCase()+'.homerun.co'
      if(h==='www.applicantpro.com'&&first==='openings'&&second)return 'https://'+second.toLowerCase()+'.applicantpro.com/jobs/'
      if(h==='careers-api.clearcompany.com'&&first==='v1')return path(h+'/v1',second?.toLowerCase())
      if(h==='careers-content.clearcompany.com')return path('careers-api.clearcompany.com/v1',(query('siteId')||query('siteid')).toLowerCase())
      if(h==='recruiting.paylocity.com'&&third?.toLowerCase()==='all')return path(h+'/Recruiting/Jobs/All',fourth?.toLowerCase())
      if(h==='careers.pageuppeople.com'&&first&&second&&third)return base+'/'+[first,second,third].join('/').toLowerCase()
      if(/\.fa\.(?:[a-z0-9-]+\.)*(?:oraclecloud\d*)\.com$/.test(h)&&parts.includes('CandidateExperience')){
        const i=parts.indexOf('sites')
        if(i>0)return path(h+'/hcmUI/CandidateExperience/en/sites',segment(parts[i+1]),'/jobs')
      }
      const locale=/^[a-z]{2}-[A-Z]{2}$/.test(first)
      if(/^wd\d+\.myworkdayjobs\.com$/.test(domain))
        return path(h,first==='wday'&&second==='cxs'?fourth:locale?second:first)
      if(/^wd\d+\.myworkdaysite\.com$/.test(h)&&(locale?second:first)==='recruiting'){
        const tenant=locale?third:second
        if(tenant)return path(h+'/recruiting/'+tenant.toLowerCase(),locale?fourth:third)
      }
      if(domain==='recruiterbox.com')return 'https://'+label+'.hire.trakstar.com'
      if(/^zohorecruit\.(com(\.au|\.cn)?|ca|eu|in|jp|sa)$/.test(domain))return base+'/jobs/Careers'
      if(byHost.has(domain))return base+byHost.get(domain)
      return ''
    }
    const recognized=known()
    const canonical=recognized||base+u.pathname
    if(canonical.length>300||!publicPath(canonical))return ''
    if(partsOut){
      partsOut.lookup=recognized||base+'/'
      partsOut.board=recognized
    }
    return canonical
  }
  // Three search surfaces share this boundary. A recognizable address is
  // never a keyword, even when it is malformed or contains credentials.
  // Keep technology names like .NET, Node.js and Socket.IO searchable.
  // .sh and .rs are also in use as real employer domains.
  function searchLink(input){
    const value=String(input??'').trim()
    if(value.length>4096)return {invalid:true}
    if(!value||/^v?\d+(?:\.\d+)+$/i.test(value)||/^(?:asp\.net|vb\.net|socket\.io|(?:[\w.-]+\.)?(?:js|jsx|tsx|css|html|py|rb|vue|sql|php))$/i.test(value))return null
    const explicit=/^(?:[a-z][\w+.-]*:\/\/|https?:|www\.|(?:file|mailto|data|javascript|ftp):|\/\/|localhost[:/])/i
    const address=/(?:https?:\/\/|www\.|[\w.%+-]@[\w.-]+\.|(?:^|\s)(?:[\p{L}\d-]+\.)+[\p{L}]{2,}[/?#])/iu
    // Recognize an incomplete hostname before later characters can turn a
    // keyword preview into a request containing a path or a tracking query.
    if(!explicit.test(value)&&!address.test(value)&&
      !/^(?:[\p{L}\p{N}-]+\.)+[\p{L}\p{N}:-]*(?:[/?#]\S*)?$/u.test(value))return null
    const u=companyURL(value)
    if(!u)return {invalid:true}
    const parts={}
    const board=boardAddress(value,parts)
    if(!board||boardAddress(board)!==board)return {invalid:true}
    // Unknown sites get a domain-only read. Preserve a public careers path
    // for explicit review only. Recognized ATS tenants stay distinct.
    const host=new URL(board).hostname
    const result={board,lookup:parts.lookup,host}
    // Preserve only public posting paths understood by the reader. Strip
    // queries and fragments. Application forms are never requested.
    const path=u.pathname.replace(/\/$/,'')
    // Some public Greenhouse embeds only expose the job number in
    // gh_jid. Convert it to a normal job path before any network call.
    // Never use a token alone, and fail closed on conflicting IDs.
    if(/^job-boards\.(?:eu\.)?greenhouse\.io$/.test(host)&&path==='/embed/job_app'){
      const q=u.searchParams,id=q.get('gh_jid')
      if(q.getAll('for').length===1&&q.getAll('gh_jid').length===1&&/^\d{1,20}$/.test(id)&&
        q.getAll('token').every(value=>value===id))result.job=board+'/jobs/'+id
      return result
    }
    const tenant=new URL(board).pathname
    const tail=path.startsWith(tenant+'/')?path.slice(tenant.length+1):''
    if(/^job-boards\.(?:eu\.)?greenhouse\.io$/.test(host)&&/^jobs\/\d+$/.test(tail)||
       /^(?:jobs\.(?:eu\.)?lever\.co|jobs\.ashbyhq\.com)$/.test(host)&&
       /^[a-z0-9_-]{1,100}$/i.test(tail)&&!/^(?:application|login|password|token|reset|invite|auth|unsubscribe|apply)$/i.test(tail))
      result.job=board+'/'+tail
    else if(host==='apply.workable.com'&&/^\/j\/[a-z0-9]{1,100}$/i.test(path)){
      // The global short link identifies a posting only. It cannot
      // choose an account or an employer on this multi-tenant host.
      result.board=result.lookup=result.job='https://'+host+path
    }else if(
      host==='apply.workable.com'&&/^j\/[a-z0-9]{1,100}$/i.test(tail)||
      host==='careers.smartrecruiters.com'&&u.hostname==='jobs.smartrecruiters.com'&&/^\d+(?:-[a-z0-9-]+)?$/i.test(tail)||
      host==='join.com'&&/^\d+$/.test(tail)||
      host.endsWith('.applytojob.com')&&/^[a-z0-9]+\/[a-z0-9-]+$/i.test(tail)||
      host.endsWith('.recruitee.com')&&/^\/o\/[a-z0-9-]+$/i.test(path)||
      host.endsWith('.breezy.hr')&&/^\/p\/[a-z0-9]+-[a-z0-9_-]+$/i.test(path)||
      host.endsWith('.pinpointhq.com')&&/^\/(?:[a-z]{2}\/)?postings\/(?:\d+|[a-f0-9-]{36})$/i.test(path)||
      host.endsWith('.teamtailor.com')&&/^\/jobs\/\d+-[a-z0-9_-]+$/i.test(path)||
      /\.jobs\.personio\.(?:de|com)$/.test(host)&&/^\/job\/\d+$/.test(path)
    ){
      const posting='https://'+u.hostname+path
      if(posting.length<=300&&boardAddress(posting)===board)result.job=posting
    }
    return result
  }
  // Receipts may name a known platform, but never render a raw identifier,
  // submitted path or the worker's internal reason for holding a board.
  const providers=new Map(Object.entries({
    ashby:'Ashby',greenhouse:'Greenhouse',lever:'Lever',workable:'Workable',
    smartrecruiters:'SmartRecruiters',breezy:'Breezy HR',jazzhr:'JazzHR',join:'JOIN',
    pinpoint:'Pinpoint',recruitee:'Recruitee',personio:'Personio',teamtailor:'Teamtailor',
    workday:'Workday',paylocity:'Paylocity',pageup:'PageUp',bamboohr:'BambooHR',
    clearcompany:'ClearCompany',applicantpro:'ApplicantPro',taleez:'Taleez',
    homerun:'Homerun',adp:'ADP',jobvite:'Jobvite',oracle:'Oracle',successfactors:'SAP SuccessFactors'
  }))
  const providerName=ats=>providers.get(ats)
  // The local HTTP handler rechecks the same address before forwarding it.
  if(typeof document==='undefined'){
    module.exports={boardAddress,searchLink,providerName}
    return
  }
  const guide='https://career-ops.org/docs/introduction/guides/add-your-company'
  // Receipts are capabilities, not search filters. Never put one in the URL,
  // analytics, a shared map or a request for artwork.
  const publisher=document.querySelector('meta[name="company-progress"]')
  const tracking=!!publisher
  // A receipt-enabled replica can read its own tickets. It still has no
  // publisher lookup, submission route, private artwork or counters.
  const editions=document.querySelector('meta[name="map-editions"][content="1"]')
  const sharedReader=!tracking&&!!editions
  const pilot=sharedReader&&!!document.querySelector('meta[name="company-receipts"][content="v1"]')
  const hostReceipts=pilot&&!!document.querySelector('meta[name="company-receipt-api"][content="host"]')
  const progressPath=hostReceipts?'/api/v1/companies/progress':'/map/intake/progress'
  // This board title is presentation only. The full name still identifies an exact filter.
  const displayName=name=>typeof name==='string'?name.replace(/(\S) - Nuestras ofertas de Empleo$/i,'$1'):name
  // Optional counters are independent of receipts. Do not send a URL,
  // query, job id, receipt, referrer or browser identifier with an event.
  function impact(event){
    if(publisher?.dataset.counts!=='1'||typeof searchCounts==='undefined'||
      !searchCounts.allowed({requireStorage:true}))return
    fetch('/map/intake/impact',{method:'POST',credentials:'omit',cache:'no-store',
      headers:{'Content-Type':'application/json'},referrerPolicy:'no-referrer',redirect:'error',
      body:JSON.stringify({event}),keepalive:true}).catch(()=>{})
  }
  // A different visitor can add an employer while this tab is open.
  // Refresh only on a user gesture, never on a timer or on every keystroke.
  // Keep the search draft in place. Switch editions on a submitted search,
  // before displaying cards, city counts or links from the new edition.
  // A delayed brand kit updates the directory without reindexing any
  // jobs. Keep its file hash separate from the catalog version.
  const validCompanyIndex=path=>typeof path==='string'&&/^\/map-assets\/[a-f0-9]{24}-companies\.json$/.test(path)
  const validEntityIndex=path=>typeof path==='string'&&/^\/map-assets\/[a-f0-9]{24}-entity-index\.json$/.test(path)
  const validEdition=value=>typeof value==='string'&&/^\w[\w.-]{0,127}$/.test(value)
  const newerProfiles=path=>mapConfig.companyIndex&&path!==mapConfig.companyIndex&&validCompanyIndex(path)
  // Both reads are identical for every visitor. In particular, a submitted
  // website, search draft or receipt must never become part of a request.
  async function publicFile(path,signal){
    const res=await fetch(path,{method:'GET',mode:'same-origin',cache:'no-store',credentials:'omit',
      referrerPolicy:'no-referrer',redirect:'error',signal})
    const data=res.ok?await res.json():null
    if(signal?.aborted)throw signal.reason
    return data
  }
  if((tracking||editions)&&typeof mapConfig!=='undefined'){
    if(sharedReader){
      // The URL is only a loop guard, never a source of snapshot IDs. A
      // shared cache can still answer a versioned request with old HTML.
      const requested=new URLSearchParams(location.search).get('edition')
      if(validEdition(requested))mapConfig.editionJump=requested
      mapConfig.reopenCatalog=(version,filters)=>{
        if(!validEdition(version))return false
        const query=new URLSearchParams()
        for(const key of ['q','entities','scope','city','radius','drive','country','week','remote','offset',
          'compare','employer','org','from','since','exact','view']){
          if(filters?.[key])query.set(key,filters[key])
        }
        // Replace this entry so Back does not repeat the failed search. Only
        // the public edition reaches the server, never the submitted filters.
        history.replaceState(null,'','/map?edition='+encodeURIComponent(version)+(filters?'#explore?'+query:''))
        location.reload()
        return true
      }
    }
    const refresh=()=>mapConfig.checkingEdition??=publicFile('/map-version.json',globalThis.AbortSignal?.timeout?.(2500)).then(current=>{
      if(!current?.version||!validEntityIndex(current.entities))return
      if(!tracking&&(!validEdition(current.version)||!validCompanyIndex(current.companies)))return
      mapConfig.newIndex=(current.version!==mapConfig.version||newerProfiles(current.companies))?current:null
      return current
    }).catch(()=>{}).finally(()=>{mapConfig.checkingEdition=null})
    // A 410 invalidates the short dialog cache, even if a different
    // dialog has opened by the time the response arrives.
    let recent,expires=0
    mapConfig.checkAdditions=tracking?refresh:(fresh=false)=>{
      const now=Date.now()
      if(!fresh&&recent&&now<expires&&document.querySelector('.entityDialog[open]'))return recent
      expires=now+30000
      return recent=refresh()
    }
  }
  const validCompany=p=>p?.state==='ready'&&typeof p.name==='string'&&p.name.trim()&&
    Number.isSafeInteger(p.matches)&&p.matches>0&&(!p.org||/^[a-f0-9]{20}$/.test(p.org))
  const validProfile=p=>p.org&&/^\/map\/company\/[a-z0-9-]+$/.test(p.profile?.path)?p.profile:null
  const validTile=path=>typeof path==='string'&&/^\/map-assets\/[a-f0-9]{24}-(?:logo|initials)\.webp$/.test(path)
  const validAccent=color=>typeof color==='string'&&/^#[a-f0-9]{6}$/i.test(color)
  const companyFilters=p=>({employer:p.name,exact:'1',...(p.org?{org:p.org}:{})})
  // A short posting link or a platform homepage may lack a tenant. It
  // cannot identify an employer by the shared host, even with one hit.
  const platforms=[...byHost.keys(),'greenhouse.io','lever.co','ashbyhq.com','jobvite.com','smartrecruiters.com',
    'workable.com','rippling.com','adp.com','join.com','clearcompany.com','paylocity.com','pageuppeople.com',
    'myworkdayjobs.com','myworkdaysite.com','recruiterbox.com','personio.de','personio.com','successfactors.com']
  function contribution(url){
    const parts={}
    boardAddress(url,parts)
    if(parts.board)return {board:parts.board}
    const domain=new URL(url).hostname.replace(/^www\./,'')
    if(platforms.some(host=>domain===host||domain.endsWith('.'+host))||
      /(?:^|\.)(?:oraclecloud\d*\.com|zohorecruit\.(?:com(?:\.au|\.cn)?|ca|eu|in|jp|sa))$/.test(domain))return {}
    return {domain}
  }
  // The profile path is sufficient in older editions. Only verified local
  // artwork may extend it, never a publisher icon or another lookup URL.
  const profilePath=path=>typeof path==='string'&&/^\/map\/company\/[a-z0-9]+(?:-[a-z0-9]+)*$/.test(path)
  function publicProfile(profile){
    return profilePath(profile?.path)&&
      Object.entries(profile).every(([key,value])=>key==='path'||key==='logo'&&validTile(value)||
        key==='inset'&&typeof value==='boolean'||key==='accent'&&validAccent(value))
  }
  const publicName=name=>typeof name==='string'&&name.length>0&&name.length<=150&&name===name.trim()&&
    !/[\x00-\x1f<>]|:\/\//.test(name)
  const publicCompany=p=>publicName(p.name)&&Number.isSafeInteger(p.matches)&&p.matches>0&&
    Number.isSafeInteger(p.countries)&&p.countries>=0&&typeof p.org==='string'&&/^[a-f0-9]{20}$/.test(p.org)
  function publicEntry(row){
    if(!row||Object.keys(row).length!==7||typeof row.board!=='string')return false
    const parts={}
    return boardAddress(row.board,parts)===row.board&&!!parts.board&&
      (row.domain===null||typeof row.domain==='string'&&!row.domain.startsWith('www.')&&companyURL(row.domain)?.hostname===row.domain)&&
      publicCompany(row)&&publicProfile(row.profile)
  }
  function publishedCompany(current,data,identity){
    // Validate the entire list before deciding uniqueness. Skipping a
    // malformed second candidate could turn ambiguity into a false match.
    if(data?.version!==current.version||Object.keys(data).length!==2||!Array.isArray(data.companies)||
      data.companies.length>160||!data.companies.every(publicEntry))throw Error('Invalid public company index')
    const rows=data.companies.filter(row=>identity.board?row.board===identity.board:
      identity.domain&&row.domain===identity.domain)
    if(rows.length!==1)return null
    const {name,matches,countries,org,profile}=rows[0]
    return {state:'ready',version:current.version,name,matches,countries,org,added:true,
      profile:{...profile,index:current.companies}}
  }
  // Treat a read as a read. No job search, analytics event, receipt,
  // submitted path or external website request is needed to check a host.
  async function lookup({lookup:board,job},signal){
    const res=await fetch('/map/intake/lookup',{method:'POST',credentials:'omit',
      headers:{'Content-Type':'application/json'},cache:'no-store',referrerPolicy:'no-referrer',redirect:'error',
      signal,body:JSON.stringify({board,...(job?{job}:{})})})
    if(!res.ok)throw Error('Company lookup unavailable')
    const {company:p}=await res.json()
    if(p===null||p?.state==='empty')return p
    if(job&&p?.state==='unmatched'&&typeof p.name==='string'&&p.jobId==null)return p
    const hasJob=Number.isSafeInteger(p?.jobId)&&p.jobId>0
    const single=hasJob&&(!job&&p.state==='board'||job&&p.state==='posting')&&
      typeof p.name==='string'&&typeof p.jobTitle==='string'
    if(!p?.version||!single&&(!validCompany(p)||p.jobId!=null&&(!job||!hasJob)))throw Error('Invalid company lookup')
    return p
  }
  // Start the results page with the company as a real filter. A job id
  // is only meaningful in its original edition, even on a direct paste.
  function showCompany(p,filters=companyFilters(p),job){
    if(dialog.open)dialog.close()
    if(p.version&&mapConfig.version&&(mapConfig.version!==p.version||newerProfiles(p.profile?.index))){
      if(job){
        location.assign(mapPath({...empty(),...filters},{meta:{version:p.version}},'jobs',{id:job}))
        return
      }
      if(sharedReader)return mapConfig.reopenCatalog(p.version,{...filters,view:'jobs'})
      history.replaceState(null,'','/map#explore?'+new URLSearchParams({...filters,view:'jobs'}))
      location.reload()
      return
    }
    if(typeof selected==='function'&&selected())
      return load({...empty(),...filters},true,{tab:'jobs',personal:true,job,openResults:true})
    if(job)return explore(filters,'jobs',true,job)
    return explore(filters,'jobs')
  }
  // For a new contribution preserve the visitor's location and other
  // constraints as an option, but never save these in a company receipt.
  function matchingFilters(p,scope){
    return scope&&Object.keys(scope).length?{...scope,...companyFilters(p)}:null
  }
  function shareCompany(p,back){
    const profile=validProfile(p)
    if(!profile)return
    const company={id:p.org,name:p.name,path:profile.path,total:p.matches,markets:p.countries,
      remote:profile.remote,community:!!p.added}
    sharePanel({filters:companyFilters(p),data:{meta:{version:p.version}},company,tab:'jobs'},null,back)
  }
  // Keep the story's contributor animation and fallback in place. Fetch
  // a verified example only as the reader approaches the sharing scene.
  // Never identify a contributor or hardcode a count in the landing page.
  function communityExample(){
    const scene=document.getElementById('shared')
    const wrap=scene?.querySelector('#boardCount')
    if(!tracking||!wrap||typeof IntersectionObserver!=='function')return
    const observer=new IntersectionObserver(entries=>{
      if(!entries.some(entry=>entry.isIntersecting))return
      observer.disconnect()
      fetch('/map/intake/highlight',{cache:'no-store',credentials:'omit',referrerPolicy:'no-referrer',
        redirect:'error',priority:'low',signal:globalThis.AbortSignal?.timeout?.(4500)})
        .then(res=>res.ok?res.json():null).then(data=>{
          const p=data?.company
          const profile=validCompany(p)&&validProfile(p)
          if(!profile||p.version!==mapConfig.version||!(p.countries>1)||
             !/^\/map-assets\/[a-f0-9]{24}-logo\.webp$/.test(profile.logo))return
          const button=action('',()=>showCompany(p),'communityExample')
          const logo=node('img','',profile.inset?'logoInset':'')
          logo.alt='';logo.width=38;logo.height=38;logo.src=profile.logo
          logo.onerror=()=>logo.remove()
          const copy=node('span','')
          const title=node('span','Someone shared a link to ')
          title.append(node('bdi',p.name),'.')
          copy.append(title,node('span','Explore '+amount(p.matches)+' across '+p.countries+' countries →','communityJobs'))
          button.append(logo,copy)
          const line=scene.querySelector('.wrap > p')
          if(line)line.textContent='The job you pass up could be someone else’s first choice.'
          wrap.replaceChildren(button)
          if(typeof measureStory==='function')measureStory()
        }).catch(()=>{}) // A slow or offline map keeps the original story.
    },{rootMargin:'90% 0px'})
    observer.observe(scene)
  }
  // Native submission can happen before the dictionary has initialized.
  // A slow first visit must still keep addresses out of keyword history.
  function intercept(value){
    const link=searchLink(value)
    if(!link)return false
    if(!dialog.open)openIntake({initial:link.board})
    return true
  }
  // Never send a publisher ticket to a replica, even after a mode switch
  // on the same origin. History contains no copy of an edition's result.
  const historyKey=pilot?'career-ops.map.pilot-receipts.v1':'career-ops.map.company-receipts.v1'
  const validTicket=value=>typeof value==='string'&&/^[\w-]{32}$/.test(value)
  const working=['queued','finding','checking','branding','mapping','indexing']
  const states=[...working,'review','empty','publishing','ready','paused','excluded']
  // The replica can still be catching up after Studio has published.
  const canFollow=state=>working.includes(state)||pilot&&state==='publishing'
  // Twelve starts from 4s to 114s cover both publication and replication.
  const checkLimit=12,firstCheckDelay=4000,checkInterval=10000
  const amount=n=>n.toLocaleString('en-US')+(n===1?' job':' jobs')
  const lifetime=30*86400000
  const copyProfile=p=>copy(socialLinks(new URL(p.profile.path,location.origin),p.name).url)
  const receiptHost=(host,ticket)=>typeof host==='string'&&host.length<=253&&
    companyURL(host)?.hostname===host&&!host.includes(ticket)
  // A receipt is resolved against the served edition, including when
  // consolidation emptied the community index. Project only public fields.
  function pilotProgress(p,previous){
    if(!validTicket(p?.ticket)||!states.includes(p.state))return
    const {ticket,state}=p,hasHost=Object.hasOwn(p,'host')
    // The host API supplies the label at submission only. A later read
    // cannot replace it. The original pilot also accepts a validated host.
    if(hostReceipts&&previous&&hasHost)return
    const host=hasHost?p.host:previous?.ticket===ticket?previous.host:undefined
    if(!receiptHost(host,ticket))return
    if(state!=='ready')return {ticket,host,state}
    const {version,name,org,matches,countries}=p
    if(!publicCompany(p)||!validEdition(version)||version.includes(ticket)||
      !profilePath(p.profile?.path)||name.includes(ticket)||p.profile.path.includes(ticket))return
    const {path,logo,inset,accent,index}=p.profile
    const profile={path}
    if(validTile(logo)&&!logo.includes(ticket)){profile.logo=logo;profile.inset=inset===true}
    if(validAccent(accent))profile.accent=accent
    if(validCompanyIndex(index)&&!index.includes(ticket))profile.index=index
    return {ticket,host,state,version,name,org,matches,countries,profile}
  }
  function receipts(){
    try{
      const data=JSON.parse(localStorage.getItem(historyKey)||'[]')
      const now=Date.now()
      const recent=data.filter(r=>validTicket(r?.ticket)&&typeof r.label==='string'&&
        (!pilot||Number.isSafeInteger(r.expires)&&r.expires<=now+lifetime&&Object.keys(r).length===3&&
          receiptHost(r.label,r.ticket))&&r.expires>now).slice(0,4)
      // A returning visitor may never make another submission. Remove stale
      // tickets when they next open the dialog, even if they don't submit.
      if(recent.length!==data.length){
        if(recent.length)localStorage.setItem(historyKey,JSON.stringify(recent))
        else localStorage.removeItem(historyKey)
      }
      return recent
    }catch{return []}
  }
  const hasReceipt=ticket=>receipts().some(r=>r.ticket===ticket)
  function remember({ticket,name,host},owner){
    const rows=receipts(),previous=rows.find(r=>r.ticket===ticket)
    const row={ticket,label:pilot?host:(name||host).slice(0,96),
      expires:pilot&&previous?previous.expires:Date.now()+lifetime}
    if(owner||previous?.owner===true)row.owner=true
    try{
      localStorage.setItem(historyKey,JSON.stringify([row,...rows.filter(r=>r.ticket!==ticket)].slice(0,4)))
      return true
    }catch{return false}
  }
  function validProgress(p){
    return validTicket(p?.ticket)&&states.includes(p.state)&&typeof p.host==='string'&&
      (p.state!=='ready'||validCompany(p))
  }
  function paintSymbol(mark,profile,icon){
    const tile=validTile(profile?.logo)?profile.logo:null
    const privateIcon=tracking&&/^[a-f0-9]{24}$/.test(icon)
    if(tile||privateIcon){
      const img=node('img','')
      img.alt=''
      if(tile&&profile.inset)img.className='logoInset'
      if(sharedReader)img.setAttribute('referrerpolicy','no-referrer')
      img.onerror=()=>img.remove()
      img.src=privateIcon&&(!tile||tile.endsWith('-initials.webp'))?'/map/intake/'+icon+'.webp':tile
      mark.querySelector('img')?.remove()
      mark.append(img)
    }
  }
  // Give long tenant names natural wrap points inside the text column.
  function hostLabel(host){
    const label=node('bdi','')
    host.replace(/^www\./,'').split('.').forEach((part,i)=>{
      if(i)label.append('.',node('wbr',''))
      label.append(part)
    })
    return label
  }
  function viewProgress(p,{saved,show,refresh,another,share,owner,wasImporting,scope,watching}){
    const {state,found,host,boardHost,name,icon,matches,countries}=p
    const ready=state==='ready',busy=working.includes(state),review=state==='review',paused=state==='paused'
    const indexing=state==='indexing'
    const contributed=ready&&owner&&p.added&&p.imported===true
    // Older publishers can report that jobs were added, but cannot tell us
    // who contributed the link. Keep that phrasing impersonal.
    const observed=p.added&&p.imported==null&&wasImporting
    const provider=providerName(p.ats)
    const foundJobs=Number.isSafeInteger(p.foundJobs)&&p.foundJobs>0?amount(p.foundJobs):''
    const text={
      queued:pilot?'Link saved. Waiting for a check':'Link saved. Checking the company…',
      finding:'Looking for the careers page…',
      checking:provider?'Checking jobs on '+provider+'…':'Checking job listings…',branding:'Preparing the company profile…',
      mapping:'Locating jobs on the map…',indexing:'Preparing the updated map…',publishing:'Waiting for the next map update',
      review:'Saved for review',empty:'No open jobs in this catalog',paused:'Check paused',
      excluded:'This link isn’t eligible',
      ready:sharedReader?(countries>1?'Listed in '+countries+' markets':'On the map'):
        contributed?'Your link put '+amount(matches)+' on the map.':
        ready?amount(matches)+(observed?' added':countries>1?'':' on the map')+
        (countries>1?' across '+countries+' markets':''):''
    }[state]
    const sub=pilot?{
      indexing:'We’re checking that the jobs appear in search.',
      review:'You don’t need to send this link again.',
      empty:'You can check again after a map update.',
      paused:'You can check for updates without sending the link again.'
    }[state]:{
      indexing:'We’ve saved the jobs. We’re checking that they appear in search.',
      review:provider?'We’ll review the '+provider+' link before listing jobs. You don’t need to send it again.':
        found?'We found a careers page. We’ll check that it belongs to this company before listing any jobs.':
        'We’ll look for the company’s job board. You don’t need to send another link.',
      empty:'We found the company. Its jobs will appear here when the catalog has open listings.',
      publishing:'The shared catalog has jobs for this company. We’ll show them as soon as the map includes them.',
      paused:'The link is safe. You can resume the check without sending it again.',
      excluded:'Try the employer’s own website or a public careers page.'
    }[state]
    const section=node('section','','boardProgress')
    section.dataset.stage=state
    const header=node('div','','boardCompany')
    const initials=(name||host).replace(/^www\./,'').trim().split(/\s+/).slice(0,2)
      .map(word=>word.match(/^[\p{L}\p{N}]/u)?.[0]||'').join('').toUpperCase()||'·'
    const mark=node('span',initials,'boardSymbol')
    mark.setAttribute('aria-hidden','true')
    if((busy||review)&&!icon){
      mark.replaceChildren(controlIcon(review?'link':'briefcase'))
    }
    const profile=ready&&validProfile(p)
    paintSymbol(mark,profile,icon)
    const label=node('div','')
    const shown=pilot&&ready?displayName(name):name
    const title=name?node('bdi',shown):hostLabel(host)
    if(!name)title.className='boardDomain'
    label.append(title)
    if(shown!==name)label.append(node('span',name.slice(shown.length),'countryAnnounce'))
    label.append(node('strong',text))
    if(profile&&validAccent(profile.accent))header.style.setProperty('--company-accent',profile.accent)
    header.append(mark,label)
    section.append(header)
    if(pilot&&canFollow(state)&&!watching)section.append(node('p','Automatic checks have stopped. Check again when you’re ready.','boardReason'))
    else if(sub)section.append(node('p',sub,'boardReason'))
    if(contributed){
      const where=countries>1?' across '+countries+' countries and territories':''
      section.append(node('p','Anyone can now find these jobs'+where+'.','boardAvailable'))
    }
    if(ready&&Array.isArray(p.examples)&&p.examples.length){
      // After verification, show the outcome instead of a second checklist.
      // Examples belong to this exact edition. Keep them out of receipts
      // saved to the device and never turn a source string into HTML.
      const list=node('ul','','boardExamples')
      list.setAttribute('aria-label','Open jobs')
      for(const row of p.examples.slice(0,2)){
        if(typeof row?.title!=='string')continue
        const li=node('li','')
        li.append(node('bdi',row.title))
        if(typeof row.location==='string'&&row.location)
          li.append(node('bdi',row.location,'boardLocation'))
        list.append(li)
      }
      if(list.childElementCount)section.append(list)
    }else if(review){
      // A review is a completed contribution, not a stalled progress bar.
      // Show only a verified public hostname, never the submitted path.
      if(found&&boardHost&&boardHost!==host){
        const evidence=node('p','Careers page found · ','boardAvailable')
        evidence.append(node('bdi',boardHost))
        section.append(evidence)
      }
    }else if(!sharedReader&&!['excluded','paused'].includes(state)){
      const list=node('ol','','boardTrack')
      const row=(status,title,detail,titles)=>{
        const li=node('li','')
        li.dataset.step=status
        const dot=node('span',status==='done'?'✓':status==='wait'?'·':status==='skip'?'–':'','boardDot')
        dot.setAttribute('aria-hidden','true')
        const line=node('span',title)
        if(detail)line.append(node('small',detail))
        // Only confirmed, public titles supplied by the registry. Never
        // interpret job text as markup or link to a not-yet-active index.
        if(Array.isArray(titles))for(const label of titles.slice(0,2))
          if(typeof label==='string')line.append(node('bdi',label,'boardJob'))
        if(status==='current')li.setAttribute('aria-current','step')
        li.append(dot,line)
        list.append(li)
      }
      const checked=['publishing','branding','mapping','indexing','ready','empty'].includes(state)
      const branded=state==='mapping'||indexing||ready
      row(found?'done':'current',found?'Careers page found':'Looking for the careers page',found?boardHost:'')
      row(checked?'done':state==='checking'?'current':'next',
        checked?(foundJobs?foundJobs+' verified':'Job listings checked'):'Check open jobs',null,p.titles)
      if(state!=='empty'){
        row(branded?'done':state==='branding'?'current':'next',branded?icon?'Company logo matched':'Company profile created':'Build the company profile')
        row(ready?'done':state==='mapping'||indexing?'current':state==='publishing'?'wait':'next',
          ready?'Jobs available on the map':indexing?'Check the updated search index':'Show jobs on the map')
      }
      section.append(list)
    }
    if(ready){
      const label='View '+amount(matches)
      const explore=action(label+(sharedReader?' →':' on the map →'),()=>show(),'primary boardExplore')
      if(sharedReader)explore.setAttribute('aria-label',label+' at '+name)
      section.append(explore)
      // The public index only proves a worldwide count. Applying the
      // visitor's filters is a separate choice, never a background search.
      // Apply the same address boundary as search to restored filters too.
      const scoped=scope&&!Object.entries(scope).some(([key,value])=>searchLink(value)||
        p.ticket&&(key.includes(p.ticket)||String(value).includes(p.ticket)))&&matchingFilters(p,scope)
      if(scoped)section.append(action('Search with my filters →',()=>show(scoped),'quiet boardScope'))
    }
    else if(pilot){
      if(state!=='excluded'&&(!watching||state==='publishing'))section.append(action('Check progress',refresh,'quiet boardCheck'))
    }else if(!busy&&!review&&state!=='excluded')section.append(action(paused?'Resume check':'Check progress',refresh,'quiet'))
    if(!ready&&state!=='excluded')section.append(node('p',saved?
      review?'Check back under Recent submissions in Add a company.':
      'You can close this window. Come back to Add a company to check progress.':
      pilot?'This receipt isn’t saved on this device. Keep this window open to check progress.':
      'Device storage is unavailable. Use the same public link to check again.','boardTip'))
    const add=action('Add another company',another,'textLink boardAnother')
    if(profile){
      const links=node('div','','boardLinks')
      const detail=node('a','Company profile →','textLink')
      detail.href=profile.path
      links.append(detail)
      if(p.added||pilot){
        const label=sharedReader?'Copy jobs link':'Share jobs'
        const send=action(label,share,'textLink boardShare')
        send.setAttribute('aria-label',label+' at '+name)
        links.append(send)
      }
      links.append(add)
      section.append(links)
    }else section.append(add)
    return section
  }
  function openIntake({initial='',scope,receipt,entry='other'}={}){
    panel('Add a company',null,{compact:true,editable:true})
    const form=node('form','','boardForm'),url=node('input','')
    url.type='text';url.inputMode='url';url.id='boardLink';url.autocomplete='off'
    url.enterKeyHint='send'
    url.spellcheck=false;url.autocapitalize='none';url.placeholder='company.com';url.maxLength=4096
    const intro=node('p',tracking?
      'A website is enough. We’ll look for open jobs and add verified listings to the map.':
      'Know a company that’s hiring? Share its website, careers page or a job posting.','boardIntro')
    const label=node('label','Company website, careers page or job link')
    const field=node('div','','boardLinkField')
    field.innerHTML='<svg aria-hidden="true"><use href="#link"/></svg>'
    field.append(url)
    label.htmlFor=url.id
    const address=node('output','')
    address.id='boardAddress'
    address.setAttribute('for',url.id)
    url.setAttribute('aria-describedby',address.id)
    const submitText=tracking?'Find and add jobs →':'Share this link →'
    const submit=node('button',submitText,'primary')
    submit.type='submit';submit.disabled=true
    const reply=node('div','','boardReply')
    reply.setAttribute('role','status')
    // A long listing or an account-specific path need not lose the company.
    // Offer a local edit to the bare website. It never submits the original
    // path, and still needs an explicit Share gesture after the edit.
    const site=action('',()=>{
      if(!root||busy)return
      url.value=root
      update()
      url.focus()
    },'boardSite')
    site.type='button'
    site.hidden=true
    let busy=false,request,shown='',root=''
    function update(){
      if(busy)return
      const clean=boardAddress(url.value)
      const source=!clean&&companyURL(url.value)
      root=source&&source.pathname!=='/'?boardAddress('https://'+source.hostname+'/'):''
      site.hidden=!root
      submit.hidden=!!root
      site.textContent=root?'Use only '+source.hostname+' →':''
      shown=clean
      address.textContent=clean?clean===url.value.trim()?'':'Link to share · '+clean:
        root?'This path is too long or may contain private details. You can share just the website.':
        url.value?'Enter a public web address without private details.':''
      url.setAttribute('aria-invalid',String(!!url.value&&!clean))
      submit.disabled=!clean||busy
      reply.removeAttribute('data-state')
      submit.textContent=submitText
      reply.replaceChildren()
    }
    url.oninput=update
    if(initial){url.value=boardAddress(initial);update()}
    form.append(label,field,address,submit,site)
    const note=node('p','Only the public link is sent for review. Leave out personal details.','boardNote')
    const help=external('How to add a company ↗',guide)
    contents.append(intro,form,reply,note,help)
    const historyList=node('section','','boardHistory')
    let polling,check,session=0,last,attempt=0,auto=false,importing=false,owner=false,counts
    let observing=false,artChecks=0,automaticChecks=0,nextCheck=0
    // Measure this visit to the receipt, never the age of the job or its
    // place in the queue. Only the server can advance a stage. A long pause
    // animates the current phase without promising a deadline or percentage.
    let waitBar,waitClock,waitTimer,waitStarted=null
    function tickWait(){
      clearTimeout(waitTimer)
      if(!waitBar?.isConnected||!dialog.open)return endWait()
      if(document.hidden)return
      const seconds=Math.max(0,Math.floor((performance.now()-waitStarted)/1000))
      const value=Math.floor(seconds/60)+':'+String(seconds%60).padStart(2,'0')
      if(waitClock.textContent!==value)waitClock.textContent=value
      waitTimer=setTimeout(tickWait,1000)
    }
    function endWait(){
      clearTimeout(waitTimer)
      document.removeEventListener('visibilitychange',tickWait)
      waitBar?.remove()
      waitStarted=waitClock=waitBar=null
    }
    function showWait(phase){
      const hint={
        sending:'Sending your link…',refreshing:'Checking for updates…',
        queued:'Checking for updates automatically',finding:'Careers page',
        checking:'Open jobs',branding:'Company profile',mapping:'Job locations',
        indexing:'Search index',publishing:'Checking for updates automatically'
      }[phase]
      if(!hint)return endWait()
      waitStarted??=performance.now()
      // Move the same element across receipt renders so the clock and the
      // visual signal survive identical responses, slow networks and retries.
      if(!waitBar){
        waitBar=node('div','','boardWait')
        const track=node('div','','boardWaitTrack')
        track.setAttribute('role','progressbar')
        const fill=node('span','','boardWaitFill')
        fill.setAttribute('aria-hidden','true')
        track.append(fill)
        const info=node('div','','boardWaitInfo')
        waitClock=node('span','','boardWaitClock')
        // The enclosing status region announces the actual stage once.
        // Suppress a screen reader announcement for every elapsed second.
        waitClock.setAttribute('aria-hidden','true')
        waitClock.setAttribute('aria-live','off')
        info.append(node('span','','boardWaitHint'),waitClock)
        waitBar.append(track,info)
        document.addEventListener('visibilitychange',tickWait)
      }
      waitBar.dataset.phase=phase
      waitBar.querySelector('.boardWaitTrack').setAttribute('aria-label',hint)
      waitBar.querySelector('.boardWaitHint').textContent=hint
      const header=reply.querySelector('.boardCompany, .boardReceipt')
      if(header)header.after(waitBar)
      else reply.append(waitBar)
      tickWait()
    }
    const autoLabel=node('label','','boardAuto')
    const autoOpen=node('input','')
    autoOpen.type='checkbox'
    autoLabel.append(autoOpen,node('span','Open jobs on the map when ready'))
    function historyRows(){
      const rows=receipts()
      historyList.replaceChildren()
      historyList.hidden=!rows.length
      if(!rows.length)return
      const head=node('header','')
      // Page headers float above the map. A history header must stay in
      // flow so Clear never intercepts the dialog's close button.
      Object.assign(head.style,{position:'static',display:'flex',width:'auto',height:'auto',padding:'0',
        background:'none',border:'0'})
      const clear=action('Clear',()=>{
        try{localStorage.removeItem(historyKey)}catch{}
        historyRows()
        url.focus()
      },'textLink')
      clear.setAttribute('aria-label','Clear company receipts on this device')
      clear.style.minWidth='44px'
      const title=node('span','Recent submissions')
      title.id='recentSubmissions'
      historyList.setAttribute('aria-labelledby',title.id)
      head.append(title,clear)
      historyList.append(head)
      for(const row of rows){
        const button=action('',()=>{
          if(!button.isConnected||historyList.hidden)return
          if(pilot&&!hasReceipt(row.ticket)){
            historyRows()
            reply.textContent='This receipt is no longer available here.'
            url.focus()
            return
          }
          resume({ticket:row.ticket,host:row.label})
        },'boardRecent')
        button.append(node('bdi',row.label),node('span','Check status →'))
        historyList.append(button)
      }
    }
    if(tracking||pilot){
      if(tracking)form.insertBefore(autoLabel,submit)
      note.textContent=pilot?'Share public links only. You can check your last four receipts on this device for up to 30 days.':
        'Share public links only. If we can’t verify the jobs, we’ll save the link for review. Your last four receipts stay on this device for 30 days.'
      contents.append(historyList)
      historyRows()
    }
    function stop(){
      session++
      endWait()
      importing=owner=observing=false
      artChecks=0
      counts?.abort()
      counts=null
      clearTimeout(polling)
      check?.abort()
      check=null
      reply.removeAttribute('aria-busy')
      document.removeEventListener('visibilitychange',visible)
    }
    function another(){
      stop()
      // Only opening a receipt anew gets a fresh budget. A manual retry
      // on the same screen must not restart automatic checks indefinitely.
      automaticChecks=nextCheck=0
      intro.hidden=form.hidden=note.hidden=help.hidden=false
      last=null
      autoOpen.checked=auto=false
      url.value=''
      update()
      if(tracking||pilot)historyRows()
      url.focus()
      dialog.scrollTop=0
    }
    // Late artwork must not delay the result, take focus from an action
    // or turn a verified answer into an error. Read at most three times
    // while the same receipt is on screen and showing a fallback tile.
    function waitForLogo(){
      if(last?.state!=='ready'||!last.preparingProfile||last.icon||
         last.profile?.logo?.endsWith('-logo.webp')||artChecks>=3)return
      if(!document.hidden)polling=setTimeout(()=>poll(last,false,true),[1400,3200,6500][artChecks])
    }
    function visible(){
      clearTimeout(polling)
      if(pilot&&document.hidden&&check){
        // A cancelled read still counts. Ignore late replies even if the
        // transport finishes after the tab has become visible again.
        session++
        check.abort()
        check=null
        if(automaticChecks>=checkLimit&&dialog.open&&reply.isConnected)render(last)
      }
      if(document.hidden||check||!last)return
      if(pilot)schedulePilot(last.ticket)
      else if(working.includes(last.state))follow(last.ticket)
      else waitForLogo()
    }
    // On return, take at most one overdue reading. Never replay missed
    // intervals or speed up because the publisher changed stages.
    function schedulePilot(ticket){
      if(document.hidden)return
      const delay=nextCheck-performance.now()
      if(delay<=0&&!check)return follow(ticket)
      polling=setTimeout(()=>follow(ticket),Math.max(0,Math.ceil(delay)))
    }
    function follow(ticket){
      if(document.hidden||check||last?.ticket!==ticket||!canFollow(last.state))return
      if(pilot){
        if(automaticChecks>=checkLimit||!dialog.open||!reply.isConnected)return
        automaticChecks++
        // Measure from the request start so a slow response doesn't add
        // its latency to every interval. Only one request can be in flight.
        nextCheck=performance.now()+checkInterval
      }
      return poll(last)
    }
    function resume(previous){
      if(pilot&&(busy||check||!dialog.open||!reply.isConnected))return
      stop()
      owner=tracking&&receipts().some(r=>r.ticket===previous.ticket&&r.owner===true)
      auto=false
      last=null
      historyList.hidden=intro.hidden=form.hidden=note.hidden=help.hidden=true
      reply.replaceChildren()
      showWait('refreshing')
      if(pilot){
        shown=root=url.value=address.textContent=''
        reply.removeAttribute('data-state')
        reply.setAttribute('aria-busy','true')
        reply.tabIndex=-1
        reply.focus({preventScroll:true})
        dialog.scrollTop=0
      }
      poll(previous)
    }
    function render(p){
      if(!validProgress(p))throw Error()
      // The durable receipt proves the exact board reached this catalog.
      // Only the browser that created the receipt may claim the addition.
      if(p.fresh!==undefined)owner=p.fresh===true
      // An observed confirmation counts once in the open form. Returning
      // to a receipt or sharing it later cannot manufacture another event.
      if(observing&&p.state==='ready'&&p.added&&p.imported===true){
        observing=false
        impact(entry+'_published')
      }
      if(p.state==='indexing'||p.state==='mapping'&&p.titles?.length)importing=true
      historyList.hidden=intro.hidden=form.hidden=note.hidden=help.hidden=true
      const watching=canFollow(p.state)&&(!pilot||automaticChecks<checkLimit)
      if(pilot&&watching&&!last)nextCheck=Math.max(nextCheck,performance.now()+firstCheckDelay)
      const changed=!last||last.state!==p.state||last.found!==p.found||last.name!==p.name||
        last.version!==p.version||last.icon!==p.icon||last.profile?.index!==p.profile?.index||
        pilot&&(!watching||last.host!==p.host)
      const show=scoped=>{
        stop()
        const filters=scoped||companyFilters(p)
        if(!scoped&&p.added&&/^[A-Z]{2}$/.test(p.country)){
          filters.country=p.country
          if(Number.isSafeInteger(p.city?.id)&&p.city.id>0)filters.city=String(p.city.id)
        }
        showCompany(p,filters)
      }
      const share=pilot?()=>copyProfile(p):()=>{
        // Re-use the existing panel. The return action restores the receipt
        // without submitting again, even if local storage is unavailable.
        const receipt={...p,fresh:owner}
        cleanup()
        shareCompany(p,()=>openIntake({scope,receipt}))
      }
      if(changed||!reply.querySelector('.boardProgress')){
        const saved=pilot?hasReceipt(p.ticket):remember(p,owner)
        const active=document.activeElement,focus=reply.contains(active)
        reply.dataset.state=p.state
        const refresh=()=>{
          if(pilot)return resume(p)
          auto=false
          reply.replaceChildren()
          showWait('refreshing')
          poll(p,p.state==='paused')
        }
        reply.replaceChildren(viewProgress(p,{saved,show,another,share,owner,watching,refresh,
          scope:pilot?scope:null,wasImporting:importing}))
        if(watching)showWait(p.state)
        else endWait()
        if(tracking&&p.state==='ready'&&!auto)offerMatches(p,show)
        if((!last||focus)&&(!pilot||active?.id!=='dismiss')){
          reply.tabIndex=-1
          const keep=pilot&&active?.classList.contains('boardAnother')
          const target=pilot&&reply.querySelector(keep?'.boardAnother':'.boardExplore, .boardCheck')
          if(!keep)dialog.scrollTop=0
          // A long company name can push the next action below the fold
          // at larger text sizes. Keep keyboard focus in the visible area.
          if(target)target.focus()
          else reply.focus({preventScroll:true})
        }
      }
      last=p
      if(watching){
        document.addEventListener('visibilitychange',visible)
        if(pilot)return schedulePilot(p.ticket)
        attempt=changed?0:attempt+1
        // A short final handover is common. Check it promptly, then
        // back off normally on a longer build or a temporary failure.
        const cap=p.state==='indexing'&&attempt<8?1500:4000
        if(!document.hidden)polling=setTimeout(()=>follow(p.ticket),Math.min(cap,400*2**attempt))
      }else{
        document.removeEventListener('visibilitychange',visible)
        if(p.state==='ready'&&auto&&!document.hidden)show()
        else if(p.state==='ready'&&p.preparingProfile){
          document.addEventListener('visibilitychange',visible)
          waitForLogo()
        }
        auto=false
      }
    }
    async function offerMatches(p,show){
      const filters=matchingFilters(p,scope)
      if(!filters)return
      counts?.abort()
      const control=counts=new AbortController()
      const target=reply.querySelector('.boardExplore')
      try{
        await mapConfig.checkAdditions?.()
        if(control.signal.aborted||!target?.isConnected)return
        // Never present an old edition's zero as a result for the new one.
        if(p.version&&p.version!==(mapConfig.newIndex?.version||mapConfig.version))return
        const {matches}=await mapData({...filters,count:1},control.signal)
        if(control.signal.aborted||!target.isConnected||!Number.isSafeInteger(matches))return
        if(matches>0){
          target.before(action('View '+amount(matches)+' with your filters →',()=>show(filters),'primary'))
          target.textContent='See all '+amount(p.matches)+' worldwide →'
          target.classList.replace('primary','quiet')
        }else target.before(node('p','None match your current filters. You can still explore all the company’s jobs.','boardReason'))
      }catch{ /* The verified worldwide count remains usable. */ }
    }
    async function poll(previous,retry=false,artOnly=false){
      if(!previous||check||!reply.isConnected||pilot&&!dialog.open||artOnly&&document.hidden)return
      // Keep the label with this read and its retry, even without storage.
      // Only the ticket crosses the public progress endpoint.
      const {ticket}=previous
      if(artOnly)artChecks++
      const current=session
      const active=()=>current===session&&reply.isConnected&&(!pilot||dialog.open)
      const control=check=new AbortController()
      const timer=setTimeout(()=>control.abort(),8000)
      try{
        const res=await fetch(progressPath,{method:'POST',mode:'same-origin',credentials:'omit',
          headers:{'Content-Type':'application/json'},cache:'no-store',referrerPolicy:'no-referrer',redirect:'error',
          signal:control.signal,body:JSON.stringify(tracking&&retry?{ticket,retry:true}:{ticket})})
        if(!res.ok)throw Error()
        const data=await res.json()
        if(!active())return
        if(control.signal.aborted||data?.progress?.ticket!==ticket||pilot&&data.paused)throw Error()
        const progress=pilot?pilotProgress(data.progress,previous):data.progress
        if(artOnly){
          if(!validProgress(progress)||progress.state!=='ready'||progress.version!==last.version||
             progress.org!==last.org||progress.name!==last.name||progress.matches!==last.matches)return
          const profile=validProfile(progress)
          if(!progress.icon&&!profile?.logo?.endsWith('-logo.webp'))return
          last.icon=progress.icon
          if(profile)last.profile=profile
          paintSymbol(reply.querySelector('.boardSymbol'),profile,last.icon)
          if(validAccent(profile?.accent))
            reply.querySelector('.boardCompany').style.setProperty('--company-accent',profile.accent)
          return
        }
        render(progress)
      }catch{
        if(artOnly||!active())return
        endWait()
        auto=false
        last=null
        const again=action('Check again',()=>resume(previous),'quiet boardCheck')
        const add=action('Add another company',another,'textLink boardAnother')
        const focus=document.activeElement
        reply.removeAttribute('data-state')
        reply.replaceChildren(node('p',pilot?'We couldn’t check this receipt. Check again later without sending the link again.':
          'We couldn’t refresh the status. Your original link was already received.'),again,add)
        if(pilot){
          document.removeEventListener('visibilitychange',visible)
          if(focus?.classList.contains('boardAnother'))add.focus()
          else if(focus===reply)again.focus()
        }
      }finally{
        clearTimeout(timer)
        if(check===control){
          check=null
          reply.removeAttribute('aria-busy')
          if(artOnly&&current===session&&reply.isConnected)waitForLogo()
        }
      }
    }
    function done(message,description,jobs,eligible=true){
      endWait()
      intro.hidden=form.hidden=note.hidden=help.hidden=true
      reply.dataset.state=eligible?'received':'excluded'
      const again=action('Add another company',another,'textLink')
      const receipt=node('div','','boardReceipt')
      if(shown){
        const host=node('div','','boardHost')
        host.append(hostLabel(new URL(shown).hostname))
        receipt.append(host)
      }
      receipt.append(node('strong',message))
      if(description)receipt.append(node('p',description))
      reply.replaceChildren(receipt,...[jobs,again].filter(Boolean))
      ;(jobs||again).focus({preventScroll:true})
      dialog.scrollTop=0
      return receipt
    }
    function reviewPublic(identity){
      const button=action('Check for jobs →',verify,'primary boardCheck')
      const receipt=done('Thanks. Your link is saved for review.',
        'You can check the map here without sending the link again.',button)
      const status=receipt.querySelector('p')
      // Keep just the matching key for this open form. A company website
      // needs no path, and neither kind of submission creates a receipt.
      shown=root=url.value=''
      async function verify(){
        if(check||!dialog.open||!button.isConnected)return
        const control=check=new AbortController()
        const active=()=>check===control&&dialog.open&&button.isConnected
        const timer=setTimeout(()=>control.abort(),8000)
        button.setAttribute('aria-disabled','true')
        button.setAttribute('aria-busy','true')
        // This is a one-off public index lookup, not a tracked ingestion.
        // The busy button already signals that this check is in flight.
        status.textContent='Checking the latest map…'
        try{
          // A manual retry must see the latest edition, independent of
          // the short-lived search cache. Never update a later dialog.
          const current=await publicFile('/map-version.json',control.signal)
          if(!active())return
          if(!validEdition(current?.version)||
             current.entities!==undefined&&!validEntityIndex(current.entities)||
             current.companies!==undefined&&!validCompanyIndex(current.companies))throw Error('Invalid map version')
          // A first edition can explicitly report no published companies.
          // An absent or invalid path cannot establish that fact.
          let p
          if(current.community!==null){
            if(typeof current.community!=='string'||!/^\/map-assets\/[a-f0-9]{24}-community\.json$/.test(current.community))
              throw Error('Missing public company index')
            const data=await publicFile(current.community,control.signal)
            if(!active())return
            p=publishedCompany(current,data,identity)
          }
          if(!p){
            status.textContent='No confirmed match on this map yet. Check again later.'
            return
          }
          // A canonical public profile carries neither the submission nor
          // local filters. The index supplies no remote count for a poster.
          const share=()=>copyProfile(p)
          const show=filters=>showCompany(p,filters)
          const focus=document.activeElement
          const target=focus===button?'.boardExplore':reply.contains(focus)?'.boardAnother':null
          reply.dataset.state='ready'
          reply.replaceChildren(viewProgress(p,{show,share,another,scope}))
          if(focus===button)dialog.scrollTop=0
          if(target)reply.querySelector(target).focus()
        }catch{
          if(active())status.textContent='We couldn’t check the map. Try again later.'
        }finally{
          clearTimeout(timer)
          if(check===control)check=null
          if(button.isConnected){
            button.removeAttribute('aria-disabled')
            button.removeAttribute('aria-busy')
            button.textContent='Check again →'
          }
        }
      }
    }
    function cleanup(){
      // A native close event may still be queued when the same dialog
      // opens another form. Only the detached or closed form has ended.
      if(sharedReader&&dialog.open&&form.isConnected)return
      dialog.removeEventListener('close',cleanup)
      stop()
      request?.abort()
      shown=root=url.value=address.textContent=''
      if(sharedReader)reply.replaceChildren()
    }
    dialog.addEventListener('close',cleanup)
    if(tracking&&receipt)render(receipt)
    if(initial)url.focus({preventScroll:true})
    form.onsubmit=async event=>{
      event.preventDefault()
      const board=boardAddress(url.value)
      if(!board||busy||submit.disabled||form.hidden)return
      if(board!==shown){update();return}
      url.value=board
      address.textContent=''
      busy=url.readOnly=submit.disabled=true
      historyList.hidden=true
      url.blur()
      submit.textContent='Sending…'
      request=new AbortController()
      const timer=setTimeout(()=>request.abort(),10000)
      const current=session
      const active=()=>current===session&&form.isConnected&&(!sharedReader||dialog.open)
      reply.textContent=''
      reply.removeAttribute('data-state')
      form.setAttribute('aria-busy','true')
      showWait('sending')
      let complete=false
      try{
        // Request a receipt only on this single-board submission, never on a read.
        const headers={'Content-Type':'application/json'}
        if(hostReceipts)headers['X-Career-Ops-Receipt']='1'
        const res=await fetch(tracking?'/map/intake/submit':'/api/v1/companies',{
          method:'POST',mode:'same-origin',credentials:'omit',cache:'no-store',
          headers,referrerPolicy:'no-referrer',redirect:'error',
          signal:request.signal,body:JSON.stringify({boards:[board]})})
        if(!active())return
        if(res.status===429){
          reply.textContent='Too many requests. Wait a moment and try again.'
          return
        }
        if(!res.ok)throw Error()
        const data=await res.json(),result=data.results?.[0]
        if(!active())return
        if(request.signal.aborted||data.paused||!result||sharedReader&&(!Array.isArray(data.results)||data.results.length!==1))throw Error()
        // On the host, recognition may still be pending for an unreadable
        // website. Only the validated receipt can establish publication.
        const eligible=result.status==='saved'||
          result.status==='unreadable'&&(hostReceipts||result.progress?.state==='review')
        const progress=pilot&&eligible&&pilotProgress(result.progress)
        if(tracking&&result.progress){
          auto=autoOpen.checked
          if(result.progress.fresh===true&&validProgress(result.progress)){
            impact(entry+'_sent')
            observing=true
          }
          render(result.progress)
          complete=true
        }else if(progress){
          shown=root=url.value=address.textContent=''
          // A status read must never recreate a receipt cleared in another tab.
          remember(progress)
          render(progress)
          complete=true
        }else if(result.status==='known'&&typeof result.name==='string'&&result.name){
          if(pilot&&(result.progress!=null||!publicName(result.name)))throw Error()
          // The registry confirms only the careers page. Search by name without echoing the submitted link.
          const employer=result.name
          shown=root=url.value=address.textContent=''
          done('Good news! We already have the careers page for '+employer+'.','',
            action('Search for jobs →',()=>{dialog.close();explore({employer,exact:'1'},'jobs')},'primary'))
          complete=true
        }else if(result.status==='saved'||result.status==='unreadable'){
          // For a sanitized HTTP(S) URL the intake route commits the lead
          // before replying. 'unreadable' means its ATS wasn't recognized,
          // not that persistence failed. Do not ask for a second submission.
          if(sharedReader)reviewPublic(contribution(board))
          else done('Thanks. Your link is saved for review.',result.status==='unreadable'?
            'We’ll look for this company’s job board. You don’t need to send another link.':
            'We’ll check this job board before adding it to the map.')
          complete=true
        }else if(result.status==='not_accepted'){
          // Rejected sources can be recorded without being admitted as boards.
          done('Link received. This job board isn’t eligible.',
            'You can share the employer’s own website so we can look for its job listings.',null,false)
          complete=true
        }else throw Error()
      }catch{
        if(active())reply.textContent='We couldn’t confirm this link. Try again later or use the guide below.'
      }finally{
        clearTimeout(timer)
        if(!complete&&active())endWait()
        form.removeAttribute('aria-busy')
        busy=url.readOnly=false
        submit.textContent=complete?submitText:'Try again →'
        submit.disabled=complete||!boardAddress(url.value)
        if((tracking||pilot)&&!complete&&active())historyRows()
      }
    }
  }
  if(typeof mapConfig!=='undefined')mapConfig.companyLinks={
    inspect:searchLink,intercept,open:openIntake,lookup:tracking?lookup:null,show:showCompany,filters:companyFilters,matchingFilters,
    ...(pilot?{displayName}:{}),
    opened:()=>impact('added_job_open')
  }
  communityExample()
  // A direct link can open the form but never prefill or submit a URL.
  if(location.hash==='#add-company')window.addEventListener('load',()=>openIntake(),{once:true})
  document.addEventListener('click',event=>{
    if(event.defaultPrevented||event.ctrlKey||event.metaKey||event.altKey||event.shiftKey)return
    if(!event.target.closest?.('[data-add-board]'))return
    event.preventDefault()
    openIntake({entry:event.target.closest('#shared')?'story':'other'})
  })
})()
