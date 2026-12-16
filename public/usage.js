// The only preference stored here is an explicit opt-out. The search
// request goes to the same API with or without it. No user key, visit id,
// timer, beacon or analytics endpoint is involved.
const searchCounts=(()=>{
  const preference='career-ops.map.excludeSearches'
  let excluded=false
  try{excluded=window.localStorage.getItem(preference)==='yes'}catch{/* Tab-only preference. */}
  let hostBlocked=window.careerOpsMapAnalytics===false
  const blocked=()=>hostBlocked||navigator.globalPrivacyControl===true||
    navigator.doNotTrack==='1'||window.doNotTrack==='1'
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
    note.textContent='To improve job coverage, the map can count searches by category, results and response time. Only weekly groups of five or more are saved. These statistics exclude typed text, IP addresses and visitor IDs.'
    // Link to the public explanation beside every copy of the setting.
    // The destination is static. Never send the search or the current URL.
    const details=document.createElement('a')
    details.href='https://github.com/career-ops-hq/career-ops-map-web/blob/main/README.md#privacy-and-data'
    details.target='_blank'
    details.rel='noopener noreferrer'
    details.textContent='How we count searches · GitHub ↗'
    note.append(' ',details)
    const label=document.createElement('label')
    label.className='insightsChoice'
    const box=document.createElement('input')
    box.type='checkbox'
    label.append(box,' Exclude my searches from these counts')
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
  return {allowed:()=>!excluded&&!blocked(),preferenceUI}
})()
