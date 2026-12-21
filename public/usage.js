// The only preference stored here is an explicit opt-out. Keep the original
// key so people who already opted out are excluded from both measurements.
const searchCounts=(()=>{
  const preference='career-ops.map.excludeSearches'
  let excluded=false
  try{excluded=window.localStorage.getItem(preference)==='yes'}catch{/* Tab-only preference. */}
  let hostBlocked=window.careerOpsMapAnalytics===false
  let headerCheck,headerBlocked=false,denials=0
  const blocked=()=>hostBlocked||headerBlocked||navigator.globalPrivacyControl===true||
    navigator.doNotTrack==='1'||window.doNotTrack==='1'
  function allowed({requireStorage=false}={}){
    if(excluded||blocked())return false
    // Another tab can save an opt-out before its storage event arrives here.
    // Weekly counts support a tab-only choice. A visit must also rule out
    // a saved exclusion and a previous Analytics identity on this device.
    try{return window.localStorage.getItem(preference)!=='yes'}catch{return !requireStorage}
  }
  const publicMap=window.location.origin==='https://career-ops.org'
  // Reuse the private country request without reading its body. Some browsers
  // and extensions send DNT or GPC only over HTTP. Never infer permission
  // from a missing header, a failed request or a cached public document.
  async function checkHeaders(request){
    const previousDenials=denials
    try{
      const response=await request
      const value=response.headers.get('X-Map-Allow-Counts')
      const permitted=response.ok&&value==='1'&&/\bno-store\b/i.test(response.headers.get('Cache-Control')||'')
      if(value==='0'){
        denials++
        headerBlocked=true
        refresh()
      }else if(permitted&&headerBlocked&&previousDenials===denials){
        // A fresh decision can restore future searches. An older response
        // arriving late cannot undo a denial. The origin rechecks every POST.
        headerBlocked=false
        refresh()
      }
      return permitted
    }catch(error){
      // Changing stories can cancel a country lookup before the server replies.
      // Only a cancellation is eligible for a separate, one-time HEAD check.
      return error?.name==='AbortError'?null:false
    }
  }
  function observeHint(request){
    if(publicMap)headerCheck=checkHeaders(request)
  }
  function refresh(){
    for(const input of document.querySelectorAll('.insightsChoice input')){
      input.disabled=blocked()
      input.checked=excluded||input.disabled
    }
  }
  window.addEventListener('storage',event=>{
    if(event.key===preference||event.key===null){
      excluded=event.newValue==='yes'
      refresh()
    }
  })
  // A host site's privacy signal can further restrict collection. It cannot
  // override the person's browser setting or their choice in the map.
  window.addEventListener('map:consent',event=>{
    if(typeof event.detail!=='boolean')return
    hostBlocked=!event.detail
    refresh()
  })
  function preferenceUI(parent){
    if(!parent||parent.querySelector('.insightsChoice'))return
    const note=document.createElement('span')
    note.className='countsInfo'
    note.textContent='The map can count searches by category, results and response time in weekly groups of five or more. These counts exclude typed text, IP addresses and visitor IDs.'
    if(document.querySelector('meta[name="company-progress"][data-counts="1"]'))
      note.append(' This map also counts company links sent, additions confirmed in the form and views of jobs added by the community. These totals exclude company names and links.')
    if(publicMap)note.append(' Separately, Vercel Web Analytics estimates daily visitors. It counts a page view for /map without your search, filters or shortlist.')
    // Link to the public explanation beside every copy of the setting.
    // The destination is static. Never send the search or the current URL.
    const details=document.createElement('a')
    details.href='https://github.com/career-ops-hq/career-ops-map-web/blob/main/README.md#privacy-and-data'
    details.target='_blank'
    details.rel='noopener noreferrer'
    details.textContent='How the counts work · GitHub ↗'
    note.append(' ',details)
    const label=document.createElement('label')
    label.className='insightsChoice'
    const box=document.createElement('input')
    box.type='checkbox'
    label.append(box,publicMap?' Exclude my future visits and searches':' Exclude my searches from these counts')
    const feedback=document.createElement('span')
    feedback.setAttribute('role','status')
    box.onchange=()=>{
      excluded=box.checked
      try{
        if(excluded)window.localStorage.setItem(preference,'yes')
        else window.localStorage.removeItem(preference)
        feedback.textContent=' Saved on this device.'
      }catch{
        // Browsers can allow reads while refusing a removal. Keep the
        // checkbox in sync with the exclusion we will actually honor.
        if(!excluded){
          try{excluded=window.localStorage.getItem(preference)==='yes'}catch{/* Tab-only choice. */}
        }
        feedback.textContent=excluded&&!box.checked?' Could not remove the saved exclusion. It is still active.':' Applies in this tab only.'
      }
      refresh()
    }
    parent.append(note,label,feedback)
    refresh()
  }
  preferenceUI(document.getElementById('searchPrivacy'))

  // Only measure entries to the interactive map, including a shared search.
  // The directory, employer profiles, local demos and preview hosts stay out.
  // The map's own /api/map requests never pass through Web Analytics.
  if(publicMap&&/^\/map(?:\/(?!company\/)[^/]+\/[^/]+)?\/?$/.test(location.pathname)){
    const sdk='/_vercel/insights/script.js'
    const view={path:'/map',route:'/map'}
    let sent=false
    const visible=()=>document.visibilityState==='visible'&&!document.prerendering
    function whenVisible(run){
      if(visible())return run()
      function resume(){
        if(!visible())return
        document.removeEventListener('visibilitychange',resume)
        document.removeEventListener('prerenderingchange',resume)
        run()
      }
      document.addEventListener('visibilitychange',resume)
      document.addEventListener('prerenderingchange',resume)
    }
    function eligible(){
      // Any denial is final for this document's single page view.
      if(denials||!allowed({requireStorage:true}))return false
      // The SDK handles referrers and stored identity separately from the
      // event URL. Skip referrals carrying extra data and identified sessions.
      try{
        if(localStorage.getItem('__va_attribution')!==null)return false
        if(document.referrer){
          const from=new URL(document.referrer)
          if(!/^https?:$/.test(from.protocol)||from.search||from.hash||
            (from.origin!==location.origin&&from.href!==from.origin+'/'))return false
        }
      }catch{return false}
      return true
    }
    function beforeSend(event){
      // Consent can change between requesting the script and its execution.
      // Construct a fresh URL. Even the pathname can contain a typed search.
      if(sent||event.type!=='pageview'||!eligible())return null
      // The SDK can drain its queue while the tab is hidden. Retry just the
      // fixed view on return, through this same filter and the current opt-out.
      if(!visible()){
        whenVisible(()=>{if(!sent&&eligible())window.va?.('pageview',view)})
        return null
      }
      sent=true
      return {type:'pageview',url:'https://career-ops.org/map'}
    }
    const installed=()=>window.va||window.vaq||window.vai||document.querySelector('script[src="'+sdk+'"]')
    async function start(){
      if(!eligible()||installed())return
      // A saved country or a shared search can skip the initial hint. A
      // cancelled hint also leaves us without a decision. A denial is final.
      let permitted=headerCheck?await headerCheck:null
      if(permitted===null){
        if(!eligible()||installed())return
        try{
          permitted=await checkHeaders(fetch('/map-country.json',{method:'HEAD',credentials:'omit',
            cache:'no-store',redirect:'error',referrerPolicy:'no-referrer',priority:'low'}))
        }catch{return}
      }
      if(permitted)whenVisible(load)
    }
    function load(){
      if(!eligible()||installed())return
      // Use the same-origin HTML integration, with its filter queued first.
      // Manual mode leaves history alone as the explorer changes URLs.
      window.vaq=[['beforeSend',beforeSend],['pageview',view]]
      const script=document.createElement('script')
      script.dataset.disableAutoTrack='1'
      script.referrerPolicy='no-referrer'
      script.fetchPriority='low'
      script.async=true
      script.src=sdk
      document.head.append(script)
    }
    function afterLoad(){
      // Chrome can finish load just before the example starts its GET.
      // Give it an idle turn to share that request before issuing a HEAD.
      if(!headerCheck&&window.requestIdleCallback)
        window.requestIdleCallback(()=>whenVisible(start),{timeout:500})
      else whenVisible(start)
    }
    if(document.readyState==='complete')afterLoad()
    else window.addEventListener('load',afterLoad,{once:true})
  }
  return {allowed,preferenceUI,observeHint}
})()
