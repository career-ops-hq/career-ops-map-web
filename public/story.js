'use strict'
// Coordinate native scrolling, chapter navigation and the story camera. Each chapter
// reads the same document position. The explorer temporarily takes ownership of the
// canvases when opened.
let shownPulses=[],storyModel,storyRequest,loadingShapes=false,manual=false,raf=0,anchors=[],storyRegion,globeData,homePose
const clamp=v=>Math.min(1,Math.max(0,v))
const ease=v=>clamp(v)**2*(3-2*clamp(v))
const blend=(a,b,t)=>a+(b-a)*t
const planet=$('.planet'),stage=$('.stage')
const fold=$('#fold')
const chapters=[$('#home'),...document.querySelectorAll('#story .chapter'),$('#close')]
const storySteps=$('.storySteps'),prevChapter=$('#storyPrev'),nextChapter=$('#storyNext')
const lastChapter=chapters.length-1
const ends=[],holds=[]
let currentChapter=-1,guided=false,settleTimer,scrollIntent=0,touchY
let rail=0,mapFolded=false
let wheel=null,nativeMotion=null,fineUntil=0,storyFlight=null
function cancelWheel(){
  clearTimeout(settleTimer)
  scrollIntent=0
  if(wheel)cancelAnimationFrame(wheel.id)
  wheel=nativeMotion=null
}
// Ease both ends, keeping most of a chapter flight at a constant pace.
// The camera and text already have their own easing on the page timeline.
function chapterEase(t){
  if(t>.5)return 1-chapterEase(1-t)
  const ramp=.2
  return (t<ramp?t*t/(2*ramp):t-ramp/2)/(1-ramp)
}
// Ease a wheel notch over several frames. Repeated notches add distance
// to the current destination. Reversing immediately discards the old tail.
function advanceWheel(now){
  if(!wheel||selected()||dialog.open)return cancelWheel()
  const flight=wheel.chapter!=null
  // iPad Safari can report an older scroll offset for a frame. A chapter
  // has an explicit destination. Only real input should interrupt it.
  // Keep the drift guard for ordinary mouse wheel smoothing.
  if(!flight&&(paused||motion.matches||Math.abs(scrollY-wheel.position)>1))return cancelWheel()
  const t=paused||motion.matches?1:clamp((now-wheel.start)/wheel.duration)
  if(flight){
    if(t===1)measureStory()
    wheel.to=(wheel.toEnd?ends:anchors)[wheel.chapter]
  }
  const {from,to,duration,slope}=wheel
  const y=blend(from,to,flight?chapterEase(t):ease(t)+slope*t*(1-t)**2)
  if(!flight)wheel.speed=(to-from)/duration*(1-t)*(6*t+slope*(1-3*t))
  wheel.last=now
  window.scrollTo(0,y)
  wheel.position=scrollY
  if(t===1||(!flight&&scrollY===wheel.to)){
    const finished=wheel
    wheel=null
    if(flight)arrive(finished.chapter,finished.focus)
    else scheduleSettle()
  }
  else wheel.id=requestAnimationFrame(advanceWheel)
}
function easeWheel(event){
  const {deltaMode,deltaY,deltaX}=event
  if(wheel?.chapter!=null)cancelWheel()
  // Keep fine trackpad deltas, pinch, browser shortcuts and nested scroll
  // surfaces native. The explorer has its own zoom and list interactions.
  if(paused||motion.matches||selected()||dialog.open||event.defaultPrevented||
    event.ctrlKey||event.metaKey||event.shiftKey||event.altKey||!deltaY||Math.abs(deltaX)>Math.abs(deltaY)||
    event.target.closest?.('dialog,select,textarea,[contenteditable]'))return cancelWheel()
  // Once a trackpad gesture starts, keep its faster integer deltas in
  // the same native scroll stream until the gesture has gone quiet.
  const now=performance.now()
  if(!event.cancelable||Math.abs(deltaX)>1||!deltaMode&&(now<fineUntil||!Number.isInteger(deltaY)||Math.abs(deltaY)<32)){
    fineUntil=now+150
    if(wheel)cancelWheel()
    // A small mouse step looks like a trackpad delta. Leave page scrolling
    // native and soften just the camera over the next few frames.
    nativeMotion??={y:scrollY,time:now}
    scrollGesture(deltaY)
    return
  }
  const max=document.documentElement.scrollHeight-innerHeight
  if(max<=0)return
  const distance=deltaY*(deltaMode===1?18:deltaMode===2?innerHeight:1)
  const continuing=wheel&&(wheel.to-scrollY)*distance>0
  const to=Math.min(max,Math.max(0,(continuing?wheel.to:scrollY)+distance))
  if(to===scrollY)return cancelWheel()
  const speed=continuing?wheel.speed:0
  const start=continuing?wheel.last:now
  const pendingFrame=wheel?.id
  clearTimeout(settleTimer)
  nativeMotion=null
  event.preventDefault()
  scrollGesture(deltaY)
  const duration=Math.min(360,210+Math.abs(to-scrollY)*.38)
  // Carry velocity across notches. Bounding the tangent keeps this
  // cubic monotonic, even when the last step reaches the page edge.
  const slope=Math.min(3,Math.max(0,speed*duration/(to-scrollY)))
  wheel={position:scrollY,from:scrollY,to,start,last:start,duration,slope,speed}
  wheel.id=pendingFrame??requestAnimationFrame(advanceWheel)
}
function cameraScroll(now){
  if(!nativeMotion)return scrollY
  const {y,time}=nativeMotion
  if(paused||Math.abs(y-scrollY)<.25||now-time>160){
    nativeMotion=null
    return scrollY
  }
  nativeMotion={y:blend(y,scrollY,1-Math.exp(-Math.max(1,now-time)/44)),time:now}
  drawStory()
  return nativeMotion.y
}
addEventListener('wheel',easeWheel,{passive:false})
// The address bar can collapse during an arrow tap. measureStory will
// update the destination for the next frame, without cancelling the trip.
addEventListener('resize',()=>{if(wheel&&wheel.chapter==null)cancelWheel()})
for(const name of ['pointerdown','touchstart','keydown','pagehide','popstate','hashchange'])
  addEventListener(name,event=>{if(!event.repeat)cancelWheel()},{capture:true,passive:true})
// A drag takes over the story camera temporarily. Never count time with a
// finger down, a dialog open or the page hidden as visitor inactivity.
const storyInvitation=$('#expandMap')
let heldPointer,returnTimer
function offerStoryReturn(){
  clearTimeout(returnTimer)
  if(!manual)return
  const auto=!paused&&!motion.matches
  $('#resume').hidden=auto
  if(!auto||heldPointer!=null||dialog.open||document.hidden||selected())return
  returnTimer=setTimeout(()=>{
    if(!manual||heldPointer!=null||dialog.open||document.hidden||selected()||paused||motion.matches)return
    manual.returnAt=performance.now()
    drawStory()
  },4200)
}
function resetControl(){
  clearTimeout(returnTimer)
  manual=false
  storyInvitation.classList.remove('mapReady')
  $('#resume').hidden=true
}
function foldStage(yes){
  const pos=chapterPosition(scrollY),index=Math.floor(pos)
  const readingOffset=scrollY-anchors[index]
  mapFolded=yes
  stage.classList.toggle('folded',yes)
  fold.firstChild.data=yes?'Show':'Hide'
  fold.setAttribute('aria-label',fold.firstChild.data+' map')
  fold.setAttribute('aria-expanded',String(!yes))
  resetControl()
  measureStory()
  // Folding changes the height of every previous chapter on mobile.
  if(index>0&&index<=lastChapter){
    const target=pos===index?Math.min(anchors[index]+readingOffset,ends[index]):
      blend(ends[index],anchors[index+1],pos-index)
    window.scrollTo(0,target)
  }
}
fold.onclick=()=>foldStage(!mapFolded)
function stopStory(keepRegion){
  paintedStoryY=undefined
  storyFlight=null
  cancelWheel()
  resetControl()
  heldPointer=undefined
  storyRegion=globeData=null
  planet.style.removeProperty('--chill')
  if(!keepRegion&&!$('.regional').hidden)hideRegional()
  atlas.opening?.reset()
  storyFinale?.(0)
  sparkStart=undefined
  atlas.compose(0,1)
  atlas.lighting()
}
function takeControl(e){
  if(selected()||e.type==='keydown'&&!/^(Arrow|Home|[+-])/.test(e.key))return
  // Only release the camera. The light, markers and card stay tied to the scene.
  storyFlight=null
  manual={y:scrollY,layer:visibleMap()}
  app.classList.remove('opening')
  storyInvitation.classList.add('mapReady')
  offerStoryReturn()
  if(manual.layer===regional)regional.takeOver()
  drawStory()
}
for(const el of [$('#globeCanvas'),$('#cityCanvas')]){
  el.addEventListener('pointerdown',e=>{
    if(selected()||!e.isPrimary)return
    heldPointer=e.pointerId
    clearTimeout(returnTimer)
    if(manual?.returnAt!=null)takeControl(e)
  },{passive:true,capture:true})
  el.addEventListener('mapgesture',takeControl)
  el.addEventListener('keydown',takeControl,true)
  el.addEventListener('pointermove',()=>{if(manual)drawStory()},{passive:true})
}
function endMapHold(e){
  if(heldPointer==null||e.pointerId!=null&&heldPointer!==e.pointerId)return
  heldPointer=undefined
  offerStoryReturn()
}
for(const type of ['pointerup','pointercancel','lostpointercapture','blur'])
  addEventListener(type,endMapHold,{passive:true,capture:type!=='blur'})
$('#resume').onclick=()=>{resetControl();drawStory()}

// Select mapped examples from the actual query. Later product scenes can retain the
// chosen city without another global search.
function strongestCities(places){
  return places.slice().sort((a,b)=>b.n-a.n).slice(0,40)
}
function storyScope(){
  const chapter=chapters[Math.round(chapterPosition(scrollY))]?.id
  if(chapter==='opportunity')return storyModel.global
  if(chapter==='city'||chapter==='career'||chapter==='search'||(storyModel.custom&&['shared','close'].includes(chapter)))return storyModel.filters
}
// Keep the last usable story while a new query is pending. A superseded search must
// not reset the shared globe or introduce a stale country.
async function updateStory(custom,opts={}){
  if(!full||selected())return
  storyRequest?.abort()
  const controller=storyRequest=new AbortController()
  const previous=opts.cc&&storyModel
  const job=opts.posting,point=job?.locations[0]
  if(opts.reveal)$('#heroForm').setAttribute('aria-busy','true')
  const example=!custom&&(previous?previous.example:!state.q&&!state.entities&&!state.employer&&!state.remote&&!state.week&&!state.from&&!state.since)
  const filters=custom?{...empty(),q:custom,scope:'title',...opts.filters}:previous?previous.global:
    example?{...empty(),q:'Data scientist',scope:'title'}:{...state,offset:0,compare:''}
  const global={...filters,country:'',city:'',radius:'',drive:''}
  if(custom){
    roleEntry.value=custom
    roleForm.setAttribute('aria-busy','true')
    roleMode.textContent='Updating map…'
  }
  const get=s=>mapData(s,controller.signal,false,true)
  try{
    // Only the requested role is deliberate. Example cities, glow data and
    // the local story below can all be fetched automatically.
    const world=await mapData(global,controller.signal,!!custom,true)
    if(!custom&&!opts.cc&&mapConfig.codes.includes(state.country)&&(!storyChoice||storyChoice.cc===state.country))opts={cc:state.country,city:state.city}
    const destination=point&&!storyChoice?{cc:point.country,city:String(point.id)}:opts
    // Prepare new city lights alongside the market, keeping the previous
    // results visible until the replacement is ready. Countries can stand alone.
    const refresh=!!(custom&&currentChapter===1&&!opts.cc&&atlas.opening)
    // An older origin can ignore pulses and still return the complete
    // list. Keep the local cap and an independent array for the focus city.
    const cityLights=()=>get({...global,cities:'world',pulses:1}).then(result=>strongestCities(result.places)).catch(()=>[])
    const [market,ready]=await Promise.all([
      localExample(world,global,example,destination,get,controller.signal),
      refresh&&world.total?cityLights():null
    ])
    if(controller.signal.aborted||selected())return
    const {local,data,city,place}=market
    if(opts.chosen){
      // Only a deliberate change in chapter three overrides the rest of
      // this story. Discard precise coordinates as soon as the city is known.
      storyChoice={cc:place.code,city:opts.point&&city?String(city.id):''}
      device.country=place.code;persist();updateWelcome()
    }
    if(custom){searched();rememberSearch(global,world)}
    const query=[filters.q,filters.employer,...world.entityLabels||[]].filter(Boolean).join(' · ')||'All roles'
    const ctx={data,filters:local,tab:'jobs'}
    // These are actual city counts for this profession. The preview ships
    // them with the snapshot, so the first scroll needs no extra request.
    const focus=point&&point.id===city?.id&&data.matches?job:null
    const pulses=example?mapConfig.pulses||[]:ready||[]
    if(focus&&!pulses.some(p=>p.id===city.id))pulses.push(city)
    if(!$('.regional').hidden&&storyModel?.place.code!==place.code)
      marketFlight={from:regional.snapshot()}
    const inPlace=refresh&&currentChapter===1&&!!globeData
    if(!inPlace)resetControl()
    storyModel={...market,world,global,focus,example,filters:local,pulses,ctx,custom:!example}
    // Keep an explicitly chosen posting on the visible hemisphere. A role
    // with only one market can otherwise light up behind the globe.
    const anchor=point||(world.countries.length===1?place:null)
    if(!previous&&!inPlace){
      const localView=atlas.opening&&anchor&&Number.isFinite(anchor.lon)&&Number.isFinite(anchor.lat)
      atlas.opening?.aim(localView?anchor.lon:null)
      homePose=localView?{x:anchor.lon,y:anchor.lat,z:1}:{x:-28,y:9,z:1}
    }
    if(inPlace)atlas.opening.changeResults(world.countries.length>0)
    else globeData=null
    storyRegion=null
    presentSearch(query,storyModel)
    updateProfessionChips(global.scope?global.q||'':'')
    cityCopy(storyModel)
    $('#roleJobs').onclick=()=>explore(global,'jobs')
    $('#roleShare').onclick=()=>sharePanel({data:world,filters:global,tab:'jobs'})
    measureStory()
    // The visitor may have returned to a field before opening the next dialog.
    if(opts.reveal&&currentChapter===0&&!dialog.open&&!document.activeElement?.matches('.sceneTrial .journey input'))
      goToChapter(1,opts.keyboard)
    if(!ready&&!example&&world.total&&(global.q||global.entities||global.employer)){
      cityLights().then(places=>{
        if(controller.signal.aborted||selected()||storyModel?.world!==world)return
        if(focus&&!places.some(p=>p.id===city.id))places.push(city)
        storyModel.pulses=places
        drawStory()
      })
    }
  }catch(error){
    if(controller.signal.aborted)return
    // A company may have gone live after this search dialog opened.
    // Retry once with a fresh manifest. Never replay a previous job ID or
    // a search the visitor already replaced while the manifest was loading.
    if(error.message==='catalog-changed'&&mapConfig.checkAdditions&&custom&&!job&&!opts.rechecked){
      const current=await mapConfig.checkAdditions()
      if(controller.signal.aborted||selected())return
      if(current&&mapConfig.newIndex)return updateStory(custom,{...opts,rechecked:true})
    }
    if(storyModel){
      choice.value=storyModel.place.code
      syncCountrySearch()
      restoreRole()
    }
    $('#marketSource').textContent=error.retryAt?'Search is busy. '+error.message:'Map update failed. Please try again.'
    toast(error.retryAt?'Search is busy. '+error.message:'Could not load this story. Try another search.')
  }finally{
    if(storyRequest===controller){
      storyRequest=null
      $('#heroForm').removeAttribute('aria-busy')
      roleForm.removeAttribute('aria-busy')
    }
  }
}
for(const button of document.querySelectorAll('.storyBridge'))
  button.onclick=()=>goToChapter(chapters.findIndex(section=>section.id===button.dataset.next),true)
function showProfession(q,filters,keyboard=false,posting){
  if(selected()||!atlas.opening||!q||!full)return false
  updateStory(q,{filters,reveal:true,keyboard,posting})
  return true
}
// Keep the confirmed search separate from the open suggestions. Cancelling
// the dialog or a failed request must leave the field and map in sync.
const roleForm=$('#roleForm'),roleEntry=$('#roleEntry'),roleMode=$('#roleMode')
let roleLabel='',roleCaption=''
function restoreRole(){
  roleEntry.value=roleLabel
  roleEntry.title=roleLabel
  roleMode.textContent=roleCaption
}
roleEntry.onkeydown=e=>{
  if(e.key==='Escape'){restoreRole();roleEntry.blur()}
}
// Countries can overlap and some postings have no mapped country. Count
// distinct mapped cards by subtraction, never by summing the map labels.
function searchFootprint({countries,total,unplaced}){
  if(!countries.length)return ' · No country mapped yet'
  const many=countries.length>1
  const place=many?' across '+fmt(countries.length)+' countries and territories':' in '+countries[0].name
  return unplaced?' · '+fmt(total-unplaced)+' mapped'+place:place
}
// Vary the two examples in the caption without changing any employer
// identity, filter, job count or URL. Keep the actual posting's spelling.
function hiringSample(cards){
  const sample=[],shown=new Set()
  for(const card of cards||[]){
    const name=card.company?.trim()
    if(!name||name.length+sample.join(' and ').length>35)continue
    const key=name.toLowerCase().replace(/,?\s+(?:gmbh|inc|llc|ltd|limited|s\.?a|s\.?l)\.?$/,'').trim()
    if(shown.has(key))continue
    shown.add(key)
    sample.push(name)
    if(sample.length===2)break
  }
  return sample
}
function presentSearch(query,model){
  const {world,global,example,widen}=model
  const qualifiers=[global.remote&&'Remote',global.week&&'Past 7 days',global.from&&'Remote from '+countryName(global.from)].filter(Boolean)
  const kind=global.scope?'Job title':global.entities||global.employer?'Filters':'Keywords'
  roleLabel=[query,...qualifiers].join(' · ')
  roleCaption=example?'Example search':kind
  restoreRole()
  const caption=$('#roleText')
  if(!world.total){
    caption.textContent='No matches for “'+query+'”. Try a broader title or choose a role below.'
  }else{
    const jobs=fmt(world.total)+(world.total===1?' job':' jobs')
    const sample=hiringSample(world.cards)
    caption.replaceChildren(node('strong',jobs),document.createTextNode(searchFootprint(world)+'.'))
    if(sample.length)caption.append(node('span',sample.join(' and ')+(sample.length>1?' are':' is')+' hiring.','roleProof'))
  }
  $('#cityRole').textContent=widen?'All roles':roleLabel
  $('#cityRole').title=$('#cityRole').textContent
  // The actual hand-off and the short quotation have one source of truth.
  $('#agentExample').textContent='“'+currentSearch(model.ctx).replace(/"([^"]+)"/g,'‘$1’')+'. Include the original links.”'

}
roleForm.onsubmit=e=>{
  e.preventDefault()
  const value=$('#roleForm input').value.trim()
  if(mapConfig.companyLinks?.intercept(value))return
  if(value===roleLabel||!value){
    if(roleEntry.hasAttribute('aria-haspopup'))return roleEntry.click()
    roleEntry.focus()
    return roleEntry.select()
  }
  if(value.split(/\s+/).length>24)return toast('Try up to 24 words.')
  updateStory(value)
}
// Read layout at chapter boundaries and after a size change. The scroll loop uses
// these cached offsets instead of forcing a new layout per frame.
let storyWidth,paintedStoryY
function measureStory(){
  if(selected())return
  if(mapFolded&&getComputedStyle(fold).display==='none'){
    foldStage(false)
    return
  }
  // Rotation can resize every preceding chapter. The browser may
  // already have moved scrollY by the time resize fires. For a width
  // change use the position we actually painted. A toolbar or safe-area
  // update alone must never snap a reader mid-scroll or move an input.
  const origin=anchors[currentChapter]
  const parked=currentChapter>0&&!dialog.open&&touchY==null&&!wheel&&
    (Math.abs(scrollY-origin)<=1||storyWidth!==innerWidth&&Math.abs(paintedStoryY-origin)<=1)&&
    !document.activeElement?.matches('input,textarea,select,[contenteditable]')
  storyWidth=innerWidth
  // Only the outer section determines the start. Read the height of
  // the sticky page, whose top changes while the browser pins it.
  rail=getComputedStyle(stage).position==='sticky'&&getComputedStyle($('.journey')).display==='block'?stage.offsetHeight:0
  anchors=chapters.map((section,i)=>{
    const box=section.getBoundingClientRect()
    if(section.id==='close'){holds[i]=0;return ends[i]=box.top+scrollY}
    const start=i?box.top+scrollY-rail:0
    const pageHeight=section.querySelector('.storyPage').getBoundingClientRect().height||box.height
    holds[i]=Math.max(0,box.height-pageHeight)
    const excess=box.top+scrollY+pageHeight-innerHeight-start
    ends[i]=excess>1?start+holds[i]+excess:start
    return start
  })
  anchors.push($('#open').getBoundingClientRect().top+scrollY)
  if(parked&&Math.abs(scrollY-anchors[currentChapter])>1)window.scrollTo(0,anchors[currentChapter])
  drawStory()
}
// Safari can round scrollTo down to an integer even when layout reports
// fractional offsets. Use the same one-pixel tolerance as measureStory,
// so a completed trip leaves transition mode and unlocks the final links.
function reachedChapter(y,index){return y>=anchors[index]-1}
function chapterPosition(y){
  for(let i=0;i<chapters.length;i++){
    if(!reachedChapter(y,i+1))return i+clamp((y-ends[i])/Math.max(1,anchors[i+1]-ends[i]))
  }
  return chapters.length
}
function sceneAt(y){
  const pos=chapterPosition(y),i=Math.floor(pos),t=pos-i
  if(paused)return Math.round(pos)
  return i+(holds[i]>1?clamp(t/.82):clamp((t-.18)/.64))
}
function chapterName(index){
  return chapters[index].querySelector('h1,h2').textContent.replace(/\s+/g,' ').trim()
}
function showChapter(index){
  if(currentChapter===index)return
  currentChapter=index
  const digits=n=>String(n).padStart(2,'0')
  $('#storyCount').textContent=digits(index+1)+' / '+digits(chapters.length)
  for(const [button,offset,label] of [[prevChapter,-1,'Previous chapter'],[nextChapter,1,'Next chapter']]){
    const target=index+offset
    const available=!!chapters[target]
    button.setAttribute('aria-disabled',String(!available))
    button.title=available?label+' · '+chapterName(target):label
    button.setAttribute('aria-label',button.title)
  }
}
// State and accessibility announcements follow arrival. Rapid arrow presses can
// still replace the destination of an in-progress flight.
function arrive(index,focus){
  showChapter(index)
  if(index===lastChapter)$('#close h2').focus({preventScroll:true})
  else if(focus)nextChapter.focus({preventScroll:true})
  $('#storyAnnouncement').textContent='Chapter '+(index+1)+' of '+chapters.length+'. '+chapterName(index)
  drawStory()
}
// Share the camera rhythm between native mobile scrolling and desktop.
function chapterDuration(index,screens,phone=false){
  const normal=phone?Math.min(1120,440+290*screens):Math.min(1550,740+420*screens)
  if(!atlas.opening)return normal+(index===5||currentChapter===5?140:0)
  if(index===1&&currentChapter===0){
    atlas.opening.begin()
    return Math.max(normal,1820)
  }
  const boundary=Math.min(index,currentChapter,reachedChapter(scrollY,lastChapter)?lastChapter:lastChapter-1)
  const beat=[1320,1280,1250,1550,1800,3200][boundary]||1100
  return Math.max(normal,beat*Math.min(1,Math.sqrt(screens)))
}
function goToChapter(index,focus=false,settling=false){
  if(index<0||index>lastChapter||selected()||dialog.open)return
  cancelWheel()
  measureStory()
  if(!settling)guided=true
  app.classList.remove('opening')
  const toEnd=settling&&scrollY>ends[index]
  const to=toEnd?ends[index]:anchors[index],distance=Math.abs(to-scrollY)
  if(paused||motion.matches||distance<2){
    window.scrollTo(0,to)
    arrive(index,focus)
    return
  }
  const screens=distance/Math.max(1,innerHeight-rail)
  // Finish an interrupted horizon pass at the speed of the remaining
  // camera journey. The short chapter snap would rush through the zoom.
  let duration
  if(!settling)duration=chapterDuration(index,screens,app.classList.contains('sceneTrial'))
  else if(atlas.opening&&Math.min(index,chapterPosition(scrollY))>=lastChapter-1){
    const progress=chapterPosition(scrollY)
    duration=Math.min(1100,Math.max(300,chapterDuration(index,1)*Math.abs(index-progress)))
  }else duration=Math.min(460,180+screens*430)
  wheel={position:scrollY,from:scrollY,to,toEnd,chapter:index,focus,start:performance.now(),duration}
  wheel.id=requestAnimationFrame(advanceWheel)
}
function stepChapter(direction){
  const index=Math.min(lastChapter,Math.round(chapterPosition(scrollY)))
  goToChapter(index+direction)
}
prevChapter.onclick=()=>stepChapter(-1)
nextChapter.onclick=()=>stepChapter(1)
$('#home .scroll').onclick=event=>{
  if(event.ctrlKey||event.metaKey||event.shiftKey||event.altKey)return
  event.preventDefault()
  goToChapter(1,true)
}
addEventListener('keydown',event=>{
  if(!guided||selected()||dialog.open||event.defaultPrevented||event.ctrlKey||event.altKey||event.metaKey||event.shiftKey)return
  if(event.key==='Escape'){guided=false;return}
  if(event.target.closest?.('canvas,input,textarea,select,[contenteditable],dialog'))return
  const direction=({ArrowUp:-1,PageUp:-1,ArrowDown:1,PageDown:1})[event.key]
  if(!direction||scrollY>ends[lastChapter]+1)return
  const i=Math.round(chapterPosition(scrollY))
  if(!chapters[i+direction])return
  // Leave native scrolling available inside a tall report or enlarged text.
  if(ends[i]>anchors[i]+1&&(direction>0?scrollY<ends[i]-1:scrollY>anchors[i]+1))return
  event.preventDefault()
  if(!event.repeat)stepChapter(direction)
})
// The reader owns the scroll. Track an actual gesture separately from
// scroll events generated by focus, restored history or our own animation.
let gestureFrom=0,touchFrom=0
function scrollGesture(delta,from=scrollY){
  const direction=Math.sign(delta)
  if(direction!==scrollIntent)gestureFrom=from
  scrollIntent=direction
}
addEventListener('touchstart',event=>{
  touchFrom=scrollY
  touchY=event.touches.length===1?event.touches[0].clientY:null
},{passive:true})
addEventListener('touchcancel',()=>{touchY=null},{passive:true})
addEventListener('touchend',event=>{
  if(touchY==null)return
  const delta=touchY-event.changedTouches[0].clientY
  touchY=null
  if(Math.abs(delta)<12)return
  scrollGesture(delta,touchFrom)
  scheduleSettle()
},{passive:true})

// Only bridge the gap between two reading positions. A long report has
// separate entry and exit offsets. Never move within its readable range.
function landingChapter(y,direction,from){
  const pos=chapterPosition(y),i=Math.floor(pos),part=pos-i
  if(!part||i>=lastChapter||direction*(y-from)<2)return
  const next=direction>0?i+1:i
  const distance=direction>0?anchors[next]-y:y-ends[next]
  if(distance<=1)return
  if((direction>0?part:1-part)>=.4)return next
  // A fast swipe can coast just past a heading. Correct only a small
  // overrun after crossing it, never pull a new gesture back to its start.
  const passed=direction>0?i:i+1
  const edge=anchors[passed]
  if(ends[passed]===edge&&direction*(edge-from)>90&&
    Math.abs(y-edge)<Math.min(64,(anchors[i+1]-ends[i])*.1))return passed
}
function scheduleSettle(){
  if(!scrollIntent||wheel||touchY!=null)return
  clearTimeout(settleTimer)
  // Restart on each momentum frame. A new gesture cancels the timer, or
  // interrupts the short landing animation if it has already started.
  settleTimer=setTimeout(()=>{
    const direction=scrollIntent
    scrollIntent=0
    if(!direction||wheel||paused||motion.matches||document.hidden||selected()||
      dialog.open||!window.getSelection()?.isCollapsed||
      document.activeElement?.matches('input,textarea,select,[contenteditable]'))return
    const target=landingChapter(scrollY,direction,gestureFrom)
    if(target!=null)goToChapter(target,false,true)
  },110)
}
function animateCopy(y){
  const pos=chapterPosition(y),i=Math.floor(pos),t=pos-i
  const pastStory=pos>=lastChapter
  if(storySteps.hidden!==pastStory)storySteps.hidden=pastStory
  showChapter(Math.min(lastChapter,Math.round(pos)))
  stage.style.setProperty('--progress',Math.min(1,(1+pos)/chapters.length))
  // Sticky positioning and document flow own every vertical position.
  // Fading the copy never changes its geometry, even if a frame is late.
  const fading=!paused&&!motion.matches&&i<lastChapter-1&&t>0&&!(rail&&i===0)
  const start=fading?Math.max(ends[i],anchors[i]+holds[i]):0
  const travel=fading?clamp((y-start)/Math.max(1,anchors[i+1]-start)):0
  for(const [j,section] of chapters.entries()){
    if(!fading||(j!==i&&j!==i+1)){
      if(section.style.getPropertyValue('--story-ink'))section.style.removeProperty('--story-ink')
      continue
    }
    const distance=j===i?travel:1-travel
    section.style.setProperty('--story-ink',1-.7*ease((distance-.3)/.55))
  }
}
function releaseCamera(y,now){
  if(!manual)return null
  const distance=Math.abs(y-manual.y)
  const returning=manual.returnAt!=null&&!paused&&!motion.matches
  if(distance<=4&&!manual.pose&&!returning)return null
  // Scroll and the hands-off return share one pose and the same shortest
  // longitude. Scrolling ahead can finish the trip without a second flight.
  const elapsed=returning?(now-manual.returnAt)/880:0
  const t=paused||motion.matches?1:ease(Math.max(elapsed,distance/Math.max(100,(innerHeight-rail)*.35)))
  if(returning&&t<1)drawStory()
  if(t===1){resetControl();return null}
  const p=manual.pose??=manual.layer.snapshot()
  if(!p){resetControl();return null}
  return target=>({
    x:p.x+(((target.x-p.x)%360+540)%360-180)*t,
    y:blend(p.y,target.y,t),z:p.z*(target.z/p.z)**t
  })
}
// The old and new canvases can have very different CSS sizes. Read screen
// space exactly once after the explorer yields its canvas to the story.
function resumeStoryFlight({bounds,pose,regional:local}){
  atlas.syncFrame()
  const rect=$('#globeCanvas').getBoundingClientRect()
  if(!(rect.width&&rect.height)||reachedChapter(scrollY,lastChapter)){
    if(local)hideRegional()
    return
  }
  if(local)regional.releaseTools()
  const ms=Math.round(640+Math.min(520,Math.abs(Math.log(pose.z))*102))
  storyFlight={pose,local,ms,scroll:scrollY,started:null,radius:bounds.radius,
    x:bounds.x-rect.left,y:bounds.y-rect.top}
  drawStory()
}
function returnStep(now){
  if(!storyFlight)return
  const entry=storyFlight
  entry.started??=now
  const u=ease((now-entry.started)/entry.ms)
  if(u>=1||paused||motion.matches||manual||mapFolded||Math.abs(scrollY-entry.scroll)>4){
    storyFlight=null
    return
  }
  drawStory()
  return {...entry,u}
}
function returnPose(step,frame){
  const from={x:step.pose.x,y:step.pose.y,z:step.radius/frame.radius}
  return target=>{
    // For two distant, tightly framed cities pull back first. A linear
    // pan at street scale would sweep the map by several screens per frame.
    const path=Math.min(from.z,target.z)>1.6&&cityFlight(from,target,1.55)
    if(!path)return cameraBetween(from,target,step.u)
    const p=path.at(step.u)
    p.z=Math.max(1,p.z)
    return p
  }
}
// Scroll controls the descent from the satellites. Once the neighbourhood
// fills the view, let the spark spread even when the visitor stops scrolling.
// The first company travels at reading speed. Each relay then takes less
// time. Ease back to the original orbit speed *before* the horizon charges,
// so the wave, portraits and controls keep their own timing.
const sharingSettleMs=1050,sharingFirstMs=2200,sharingRampMs=2400,sharingBrakeMs=800
const sharingLiftMs=2600
const shareStartRate=1.12/6800,shareEndRate=.68/sharingLiftMs
const shareCharge=2.54,shareCoastMs=sharingFirstMs+sharingRampMs+sharingBrakeMs
const sharingDurationMs=sharingSettleMs+shareCoastMs+(2.8-shareCharge)/shareEndRate
// Integrate speed rather than easing phase between stops. The ramp has
// mean gain 1/3 and the smoothstep slowdown 1/2, fixing the peak speed so
// both position and velocity meet at the joins even on a dropped frame.
const sharePeakRate=(shareCharge-1-shareStartRate*(sharingFirstMs+2*sharingRampMs/3)-
  shareEndRate*sharingBrakeMs/2)/(sharingRampMs/3+sharingBrakeMs/2)
function shareAt(ms){
  if(ms<=sharingFirstMs)return 1+Math.max(0,ms)*shareStartRate
  if(ms>=shareCoastMs)return Math.min(2.8,shareCharge+(ms-shareCoastMs)*shareEndRate)
  const t=(ms-sharingFirstMs)/sharingRampMs
  if(t<=1)return 1+ms*shareStartRate+(sharePeakRate-shareStartRate)*sharingRampMs*t*t*t/3
  const u=(shareCoastMs-ms)/sharingBrakeMs
  return shareCharge-sharingBrakeMs*(shareEndRate*u+(sharePeakRate-shareEndRate)*u*u*u*(1-u/2))
}
let sparkStart,storyFinale,suspendedAt
// Native dialogs make the background inert. Stop ambient paints, while
// allowing one-off highlights and changes requested by a job detail panel.
// Keep this independent of the visitor's pause button and audio preference.
function syncStoryVisibility(){
  const blocked=dialog.open||document.hidden
  if(manual)offerStoryReturn()
  if(blocked===(suspendedAt!=null))return
  const now=performance.now()
  if(blocked)suspendedAt=now
  else{
    if(sparkStart!=null)sparkStart+=now-suspendedAt
    suspendedAt=undefined
  }
  atlas.suspend(blocked)
  regional.suspend(blocked)
  if(!blocked)drawStory()
}
new MutationObserver(syncStoryVisibility).observe(dialog,{attributes:true,attributeFilter:['open']})
document.addEventListener('visibilitychange',syncStoryVisibility)
syncStoryVisibility()
function sharingPhase(s,now,exit=s-5){
  if(s<=4.24){sparkStart=undefined;return 0}
  const arrival=ease((s-4.24)/.7)
  const finish=sharingDurationMs
  if(paused||motion.matches||exit>=.32)sparkStart=now-finish
  if(sparkStart===undefined&&s<4.94)return arrival
  sparkStart??=now
  const age=now-sparkStart
  // Keep the revealed globe on the way back until the satellites return.
  if(age>=finish)return 2.8
  const spark=Math.max(shareAt(age-sharingSettleMs),1+1.8*ease(exit/.32))
  if(!manual&&!document.hidden)drawStory()
  return arrival*spark
}
// Secondary copy follows the existing camera. No extra scroll handler or timer.
// Once an entrance finishes, release the properties so normal reading, links
// and backwards navigation keep their initial layout.
const reveals=new Map()
function presentScene(scene,spark){
  const next=!manual&&scene>1&&scene<5.4?Math.min(5,Math.ceil(scene)):0
  for(const [id] of reveals)if(id!==next||paused||motion.matches||mapFolded){
    for(const key of ['--intro','--proof','--action-hits'])chapters[id].style.removeProperty(key)
    reveals.delete(id)
  }
  if(!next||paused||motion.matches||mapFolded)return
  const p=scene-next+1
  let intro,proof
  if(next===5){
    // One person → first connection → invitation to add a company.
    intro=ease((spark-1)/.15)
    proof=ease((spark-1.11)/.27)
  }else if(next===4){
    intro=ease((p-.46)/.24)
    proof=ease((p-.68)/.25)
  }else{
    intro=ease((p-.36)/.3)
    proof=ease((p-.62)/.28)
  }
  const last=reveals.get(next)
  if(last?.intro!==intro)chapters[next].style.setProperty('--intro',intro)
  if(last?.proof!==proof){
    chapters[next].style.setProperty('--proof',proof)
    chapters[next].style.setProperty('--action-hits',proof>.35?'auto':'none')
  }
  if(!last||last.intro!==intro||last.proof!==proof)reveals.set(next,{intro,proof})
}
// Advance the camera, copy and visual effects from one scroll sample. Individual
// chapters may own a different projection but share the same timeline.
function storyPaintPending(){return !!raf}
function drawStory(){
  if(raf||selected()||suspendedAt!=null)return
  raf=requestAnimationFrame(now=>{
    raf=0
    if(selected()||suspendedAt!=null||!anchors.length)return
    if(!paused&&!motion.matches)mapMotion.sample(now)
    paintedStoryY=scrollY
    animateCopy(paintedStoryY)
    if(!storyModel)return
    const y=cameraScroll(now),s=sceneAt(y)
    stage.style.setProperty('--geography',1-.65*ease(1-Math.abs(s-3)*1.6))
    if(horizon||atlas.opening)stage.style.setProperty('--scene-light',1-ease((s-5.3)/.65))
    if(mapFolded){presentScene(0,0);atlas.opening?.reset();storyFinale?.(0);return}
    const override=releaseCamera(y,now)
    if(s>.03)app.classList.remove('opening')
    const {world,data,city,pulses}=storyModel
    const target=city||storyModel.place
    const home=horizon?{lon:-14,lat:36}:{lon:homePose.x,lat:homePose.y}
    const exit=chapterPosition(y)-lastChapter+1
    const spark=sharingPhase(s,now,exit)
    presentScene(s,spark)
    const chill=ease(spark)*ease(2.2-spark)
    stage.classList.toggle('cold',chill>.4)
    planet.style.setProperty('--chill',chill)
    // Let the first shared company bring its own colour back to the map.
    const muted=atlas.opening?.sharing?chill*(1-ease((spark-1)/.32)):chill
    planet.style.setProperty('--saturation',1-.76*muted)
    const cue=atlas.opening?.sequence(s,now)
    const role=cue?cue.filtered:s>=.52&&s<4.62
    const set=cue?.outgoing?globeData:role?world:full
    if(globeData!==set){atlas.set(set.countries,'',false);globeData=set}
    // Zoom in only for the two local scenes. Retain the same framing on
    // the country and comparison views, including the user's chosen city.
    // Keep one projection across city and dashboard. Only the overlays
    // need fractional progress while the regional frame is cached.
    const t=clamp((Math.min(s-1,4-s)-.09)/.81)
    const lens=t===1?2:s
    const returning=returnStep(now)
    const frame=atlas.compose(horizon?ease(t):ease(t/.45),lens,spark,s,returning)
    const transition=returning&&frame?returnPose(returning,frame):override
    // Orbit over the same market before diving into its neighbourhood.
    const u=atlas.opening?ease((s-1)/.75):ease((s-.85)/.9)
    const pose={
      x:home.lon+(((target.lon-home.lon)%360+540)%360-180)*u,
      y:Math.max(-78,Math.min(78,blend(home.lat,target.lat,u)-(frame?.pitch||0))),
      z:horizon?1:1+(frame?.left ? .04 : .14)*ease(s)*ease(4-s)
    }
    atlas.opening?.compose(pose,s,frame,spark)
    storyFinale?.(exit,pose,frame,now,spark)
    const reveal=(1-ease(spark/.52)+ease((spark-2.16)/.55))*
      (cue?1:.25+.75*ease(Math.abs(s-.52)/.38))
    const showLabels=(s<.42&&!atlas.opening)||(s>=.63&&s<2.35)
    if(!cue?.outgoing)shownPulses=s>=.63&&s<1.38?pulses:[]
    atlas.lighting(reveal,showLabels&&(!cue||cue.ink>0),shownPulses,spark?target:undefined,cue)
    const free=manual&&!override
    if(free&&manual.layer===regional)return
    if(target&&s>.35&&!shapes&&!loadingShapes){
      loadingShapes=true
      cityShapes().then(value=>{shapes=value;drawStory()}).catch(()=>toast('City map unavailable. Explore jobs in the list.'))
        .finally(()=>{loadingShapes=false})
    }
    if(target&&shapes&&t>0&&!free){
      if(storyRegion!==data){
        $('.regional').hidden=false
        flagLabel($('#countryHome'),storyModel.place.code,target.name)
        $('#coverage').textContent=''
        regional.set(data,storyModel.place.code,shapes,storyModel.place,storyModel.alternative,marketFlight)
        storyRegion=data
      }
      regional.scrub(pose,t,transition||marketCamera(now,t),frame,s>1.92&&s<2.2)
    }else if(returning?.local&&!$('.regional').hidden&&!free){
      // Recede from the real city before handing control to the sphere.
      // Using t=0 keeps its destination identical to the next globe frame.
      regional.scrub(pose,0,transition,frame)
    }else{
      if(storyRegion||!$('.regional').hidden){hideRegional();storyRegion=null}
      const camera=free?atlas.snapshot():transition?transition(pose):pose
      if(!free)atlas.pose(camera)
    }
  })
}
// Tab navigation can otherwise land behind the sticky map when going backwards.
$('#story').addEventListener('focusin',event=>{
  if(restoringStoryFocus||!rail||!event.target.matches(':focus-visible'))return
  const top=event.target.getBoundingClientRect().top
  if(top<rail+12)window.scrollBy(0,top-rail-12)
})
addEventListener('scroll',()=>{drawStory();scheduleSettle()},{passive:true})
addEventListener('resize',measureStory)
document.fonts.ready.then(measureStory)
const storySize=new ResizeObserver(measureStory)
for(const element of [stage,...chapters,...document.querySelectorAll('.storyPage')])storySize.observe(element)
