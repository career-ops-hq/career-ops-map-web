// The only preference stored here is an explicit opt-out. Keep the original
// key so people who already opted out are excluded from both measurements.
const searchCounts=(()=>{
  const preference='career-ops.map.excludeSearches'
  let excluded=false
  try{excluded=window.localStorage.getItem(preference)==='yes'}catch{/* Tab-only preference. */}
  let hostBlocked=window.careerOpsMapAnalytics===false
  const blocked=()=>hostBlocked||navigator.globalPrivacyControl===true||
    navigator.doNotTrack==='1'||window.doNotTrack==='1'
  const allowed=()=>!excluded&&!blocked()
  const publicMap=window.location.origin==='https://career-ops.org'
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
    let sent=false
    function eligible(){
      if(!allowed()||document.visibilityState!=='visible'||document.prerendering)return false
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
      sent=true
      return {type:'pageview',url:'https://career-ops.org/map'}
    }
    function start(){
      if(document.visibilityState!=='visible'||document.prerendering)return
      document.removeEventListener('visibilitychange',start)
      document.removeEventListener('prerenderingchange',start)
      if(!eligible()||window.va||window.vaq||window.vai||document.querySelector('script[src="'+sdk+'"]'))return
      // Use the same-origin HTML integration, with its filter queued first.
      // Manual mode leaves history alone as the explorer changes URLs.
      window.vaq=[['beforeSend',beforeSend],['pageview',{path:'/map',route:'/map'}]]
      const script=document.createElement('script')
      script.dataset.disableAutoTrack='1'
      script.referrerPolicy='no-referrer'
      script.fetchPriority='low'
      script.async=true
      script.src=sdk
      document.head.append(script)
    }
    document.addEventListener('visibilitychange',start)
    document.addEventListener('prerenderingchange',start)
    start()
  }
  return {allowed,preferenceUI}
})()
