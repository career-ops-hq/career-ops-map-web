// The only preference stored here is an explicit opt-out. Keep the original
// key so people who already opted out are excluded from both measurements.
const searchCounts=(()=>{
  const preference='career-ops.map.excludeSearches'
  let excluded=false
  try{excluded=window.localStorage.getItem(preference)==='yes'}catch{/* Tab-only preference. */}
  let hostBlocked=window.careerOpsMapAnalytics===false
  let headerCheck,headerBlocked=false
  const blocked=()=>hostBlocked||headerBlocked||navigator.globalPrivacyControl===true||
    navigator.doNotTrack==='1'||window.doNotTrack==='1'
  function allowed(){
    if(excluded||blocked())return false
    // Another tab can save an opt-out before its storage event arrives here.
    // Keep the tab-local choice authoritative if storage is unavailable.
    try{return window.localStorage.getItem(preference)!=='yes'}catch{return false}
  }
  const publicMap=window.location.origin==='https://career-ops.org'
  // Reuse the private country request without reading its body. Some browsers
  // and extensions send DNT or GPC only over HTTP. Never infer permission
  // from a missing header, a failed request or a cached public document.
  function observeHint(request){
    if(!publicMap||headerCheck)return
    headerCheck=request.then(response=>{
      const value=response.headers.get('X-Map-Allow-Counts')
      if(value==='0'){
        headerBlocked=true
        refresh()
      }
      return response.ok&&value==='1'&&/\bno-store\b/i.test(response.headers.get('Cache-Control')||'')
    }).catch(()=>false)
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
      }catch{feedback.textContent=' Applies in this tab only.'}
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
      if(!allowed())return false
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
      // A saved country or a shared search can skip the initial hint. In that
      // case ask for headers only, after load and off the rendering path.
      if(!headerCheck){
        try{
          observeHint(fetch('/map-country.json',{method:'HEAD',credentials:'omit',
            cache:'no-store',redirect:'error',referrerPolicy:'no-referrer',priority:'low'}))
        }catch{return}
      }
      if(await headerCheck)whenVisible(load)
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
    if(document.readyState==='complete')whenVisible(start)
    else window.addEventListener('load',()=>whenVisible(start),{once:true})
  }
  return {allowed,preferenceUI,observeHint}
})()
