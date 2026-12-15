'use strict'
// Customize the base chapter navigator on smaller viewports. Keep gesture
// interruption, resize handling and map-only controls in one place.
;(()=>{
  const phone=matchMedia('(max-width: 999px)')
  const originalTravel=goToChapter
  let trip
  function stop(){
    if(trip)cancelAnimationFrame(trip.frame)
    trip=null
  }
  // An iOS toolbar resize or a fractional scroll offset is not an interruption.
  // Keep the destination chapter and resolve its current anchor on each frame.
  // A new gesture, on the other hand, must immediately hand control back.
  for(const type of ['touchstart','pointerdown','wheel','keydown','hashchange','popstate','pagehide'])
    addEventListener(type,stop,{capture:true,passive:true})
  phone.addEventListener('change',stop)
  function advance(now){
    if(!trip||selected()||dialog.open)return stop()
    const {index,from,focus,start,duration}=trip
    const t=paused||motion.matches?1:clamp((now-start)/duration)
    if(t===1){
      stop()
      measureStory()
      scrollTo(0,anchors[index])
      arrive(index,focus)
    }else{
      scrollTo(0,blend(from,anchors[index],chapterEase(t)))
      trip.frame=requestAnimationFrame(advance)
    }
  }
  goToChapter=function(index,focus=false,settling=false){
    stop()
    if(!phone.matches||settling||paused||motion.matches)return originalTravel(index,focus,settling)
    if(!chapters[index]||selected()||dialog.open)return
    cancelWheel()
    guided=true
    app.classList.remove('opening')
    measureStory()
    const distance=Math.abs(anchors[index]-scrollY)
    if(distance<2)return originalTravel(index,focus)
    trip={index,focus,from:scrollY,start:performance.now(),
      duration:chapterDuration(index,distance/Math.max(1,innerHeight-rail),true),
      frame:requestAnimationFrame(advance)}
  }

  // The corners switch between the split and map-only layouts. Recentring
  // is a separate operation and must not discard the user's current zoom.
  const fit=$('#fitMap'),more=$('#moreMap'),symbol=fit.querySelector('use')
  const oldMore=more.onclick,oldSync=syncMobile,oldSheet=setSheet,oldFit=fit.onclick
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
    oldSheet(mode)
    reflect()
    if(mode==='map')cityControls.vicinity?.hint()
  }
  syncMobile=()=>{oldSync();reflect()}
  fit.onclick=()=>setSheet(sheetState()==='map'?'split':'map')
  more.onclick=event=>{
    oldMore(event)
    const box=contents.querySelector('.touchChoices')
    const share=$('#save'),sound=$('#soundMini')
    const send=action(share.textContent.trim(),()=>{dialog.close();share.click()})
    send.disabled=share.disabled
    const audio=action(sound.dataset.state==='off'?'Turn sound on':'Turn sound off',()=>{
      dialog.close()
      sound.click()
    })
    box.prepend(send,action('Recenter map',()=>{
      dialog.close()
      oldFit()
    }),...sound.hidden?[]:[audio])
  }
  reflect()

  // Reserve only the floating control footprint during label placement.
  const originalFits=labelFits
  let exclusion
  const tools=planet.querySelector('.planetTools')
  const size=new ResizeObserver(([entry])=>{
    const {width:w,height:h}=entry.contentRect
    // Leave the first 50px clear for the floating location trail.
    const compact=h<248
    tools.classList.toggle('shortMap',compact)
    const width=compact?136:44,height=compact?44:136
    exclusion={x:w-width-6,y:Math.max(56,(h-height)/2),width,height}
  })
  size.observe(planet)
  labelFits=(box,placed,leader)=>{
    if(exclusion&&atlas.flat()&&!originalFits(box,[exclusion],leader))return false
    return originalFits(box,placed,leader)
  }
})()
