'use strict'
// The story controls use the same chapter navigator at every width.
// Only the mobile explorer needs additional controls.
;(()=>{
  // The corners switch between the split and map-only layouts. Recentring
  // is a separate operation and must not discard the user's current zoom.
  const fit=$('#fitMap'),more=$('#moreMap'),symbol=fit.querySelector('use')
  const oldSync=syncMobile,oldSheet=setSheet,oldFit=fit.onclick
  const shrink=document.createElementNS('http://www.w3.org/2000/svg','symbol')
  shrink.id='restoreSplit'
  shrink.setAttribute('viewBox','0 0 24 24')
  shrink.innerHTML='<path d="M3 9h6V3m6 0v6h6M3 15h6v6m6 0v-6h6"/>'
  $('.defs').append(shrink)
  function reflect(){
    const full=sheetState()==='map'
    const label=full?'Show map and list':'Expand map'
    fit.title=label
    fit.setAttribute('aria-label',label)
    fit.setAttribute('aria-pressed',String(full))
    symbol.setAttribute('href',full?'#restoreSplit':'#expand')
  }
  setSheet=mode=>{
    // The timetable needs a full map on phones. Tapping the list, the
    // resize control or the grip must all put the distance controls back.
    oldSheet(mode)
    reflect()
    if(mode==='map')cityControls.vicinity?.hint()
  }
  syncMobile=()=>{oldSync();reflect()}
  fit.onclick=()=>setSheet(sheetState()==='map'?'split':'map')
  more.onclick=()=>openMapOptions(oldFit)
  reflect()

  // Reserve only the floating control footprint during label placement.
  const originalFits=labelFits
  let exclusion,blocked
  const tools=planet.querySelector('.planetTools'),region=planet.querySelector('.regional')
  const size=new ResizeObserver(([entry])=>{
    const {width:w,height:h}=entry.contentRect
    // Leave the first 50px clear for the floating location trail.
    const compact=h<248
    tools.classList.toggle('shortMap',compact)
    const width=compact?136:44,height=compact?44:136
    exclusion={x:w-width-6,y:Math.max(56,(h-height)/2),width,height}
    blocked=[exclusion]
  })
  size.observe(planet)
  labelFits=(box,placed,leader)=>{
    // On a very short country map the zoom buttons sit in the
    // breadcrumb row, already outside the usable label area.
    if(exclusion&&!originalFits(box,blocked,leader)&&(exclusion.height>44||region.hidden)&&atlas.flat())return false
    return originalFits(box,placed,leader)
  }
})()
