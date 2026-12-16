'use strict'
// Share the story's projection, animation clock and gesture handling. The
// DOM tiles and their leader lines sample the very same painted frame.
;(()=>{
  if(horizon||!openingJobs.length)return
  const hero=$('#home .hero'),canvas=$('#globeCanvas')
  const layer=node('div','','orbitJobs')
  layer.setAttribute('role','group')
  layer.setAttribute('aria-label','Featured job postings')
  canvas.after(layer)
  app.classList.add('orbital')
  const frameFor=globeFrame
  const sharing=sharedCompanies()
  // Wait for the first composed camera before filling any of the lanes.
  let scene=1,velocity=storyOrbitRate,accumulated=0,elapsed=0,locked,slots=[],geometry='',top=0
  let longitude=32,travelled=0,span=0,drop=0
  // Track the distance actually rotated, independent of frame rate, hover,
  // focus and scroll. A sparse lane can rest until a new city comes into view.
  const seen=new Map(),cities=new Map()
  function measure(){
    top=hero.offsetTop+hero.offsetHeight
    // On stacked layouts the sticky rail starts above the reading column.
    // Slide it into that space as the reader moves on to the next chapter.
    drop=Math.max(0,innerHeight-stage.offsetHeight-Math.max(82,($('.sceneDock')?.offsetHeight||0)+8))
    if(rail)drop=Math.max(drop,top-48)
    if(selected())return
    geometry=''
    atlas.refreshFrame()
    drawStory()
  }
  const resize=new ResizeObserver(measure)
  resize.observe(hero);resize.observe(stage)
  addEventListener('resize',measure)
  // Read alongside the completed chapter layout before the camera paints.
  // Deep links can already be mid-scroll and need the synchronous path.
  if(app.classList.contains('firstVisit'))requestAnimationFrame(measure)
  else measure()

  globeFrame=function(w,h,region,t,s){
    if(!region.story||selected())return frameFor(w,h,region,t,s)
    const wide=w>region.width+1
    // Preserve the established right-hand camera for all later chapters,
    // but give the opening the entire viewport without resizing mid-flight.
    const previous=wide?Math.min(region.width*1.44,Math.max(region.width*1.15,region.width+w*.5-h*.54)):w
    const frame=frameFor(previous,h,region,t,s)
    frame.x+=w-previous
    frame.left+=w-previous
    if(s>=1)return frame
    const mix=ease(s)
    const edge=wide?Math.min(h*.68,Math.max(top+16,h*.49)):h*.09
    const radius=wide?Math.min(w*.8,Math.max(w*.53,h*.83)):Math.max(h*.82,w*.63)
    frame.radius=blend(radius,frame.radius,mix)
    frame.y=blend(edge+radius,frame.y,mix)
    frame.x=blend(w*.5,frame.x,mix)
    return frame
  }
  function release(){
    if(!locked)return
    locked.el.classList.remove('pinned')
    locked.button.setAttribute('aria-expanded','false')
    locked=null
  }
  function pin(slot){
    if(locked===slot)return
    release()
    locked=slot
    slot.el.classList.add('pinned')
    slot.button.setAttribute('aria-expanded','true')
  }
  function tile(index){
    const el=node('div','','orbitJob')
    const image=node('img','')
    image.alt='';image.decoding='async'
    const title=node('bdi',''),company=node('bdi',''),place=node('bdi','')
    const text=node('span','','orbitInfo')
    text.append(title,company,place)
    const button=action('',()=>pin(slot),'orbitSelect')
    button.setAttribute('aria-expanded','false')
    button.append(image,text)
    const actions=node('div','','orbitActions')
    const slot={el,index,button,image,title,company,place}
    actions.append(action('View job →',()=>{
      detail(slot.job,{data:full,filters:empty(),tab:'jobs'})
    },'orbitAction'),action('More like this →',()=>{
      const q=slot.job.title
      release()
      showProfession(q,undefined,true,slot.job)
    },'orbitAction'))
    el.append(button,actions)
    el.onpointerenter=e=>{if(e.pointerType==='mouse')pin(slot)}
    el.onpointerleave=e=>{
      if(e.pointerType==='mouse'&&locked===slot&&!el.contains(document.activeElement))release()
    }
    el.onfocusin=()=>pin(slot)
    el.onfocusout=e=>{if(locked===slot&&!el.contains(e.relatedTarget)&&!dialog.open)release()}
    el.onkeydown=e=>{
      if(e.key==='Escape'){button.focus({preventScroll:true});release()}
    }
    el.hidden=true
    layer.append(el)
    return slot
  }
  document.addEventListener('pointerdown',e=>{
    if(!dialog.open&&!layer.contains(e.target))release()
  },true)
  // The trip and the reveal have different clocks. Keep scrolling native
  // and let the city wave finish once the camera has come to rest.
  const role=$('#opportunity')
  let start,refresh,arrival,fadeTiles=1
  function begin(){
    reset()
    if(!paused&&!motion.matches)start=performance.now()
  }
  function changeResults(hasMatches){
    // A second search can interrupt either half of the previous transition.
    // Fade from the last painted intensity, never relight the outgoing set.
    const level=refresh?.level??1,ink=refresh?.ink??1
    const halo=refresh?.halo??0,wave=refresh?.wave??1
    reset()
    if(!paused&&!motion.matches)refresh={
      start:performance.now(),from:level,fromInk:ink,fromHalo:halo,level,ink,halo,wave,hasMatches
    }
  }
  function reset(){
    start=refresh=arrival=undefined
    fadeTiles=1
    for(const key of ['--query-ink','--query-hits','--role-ink','--question-ink','--choices-ink','--action-hits'])role.style.removeProperty(key)
  }
  function sequence(s,now){
    if(refresh){
      const age=Math.max(0,now-refresh.start)
      if(paused||motion.matches||s<.63||s>=1.38||age>=1460){reset();return}
      const outgoing=age<340
      const fade=1-ease(age/340)
      if(!outgoing)refresh.wave=clamp((age-400)/980)
      refresh.level=outgoing?refresh.from*fade:ease((age-400)/520)
      refresh.ink=outgoing?refresh.fromInk*fade:ease((age-990)/470)
      // One pulse of the rim as the last cities appear. An empty map
      // simply recovers its normal brightness.
      const flash=refresh.hasMatches?ease((age-920)/220)*(1-ease((age-1140)/320)):0
      refresh.halo=outgoing?blend(-.38,refresh.fromHalo,fade):-.38*(1-refresh.level)+flash
      // A replacement search changes the answer, never the question or geography.
      role.style.setProperty('--role-ink',outgoing?0:ease((age-550)/380))
      if(!document.hidden)drawStory()
      return {filtered:true,surface:1,outgoing,results:refresh.level,ink:refresh.ink,halo:refresh.halo,
        wave:refresh.wave}
    }
    // A guided trip can spend its first frames inside the opening hold.
    // A reversal, gesture or jump to another chapter cancels the effect.
    if(paused||motion.matches||manual||s>=1.38||s===0&&(scene>0||now-start>700)){
      if(start!=null)reset()
      return
    }
    if(start==null){
      if(s<.32||scene>=.32)return
      start=now-600
    }
    const age=now-start
    // A wheel may stop halfway through the flight. Wait for the search
    // field to reach the reading column before starting the lights. After
    // that the visitor can stop scrolling and still see the answer.
    if(s>=.74)arrival??=now
    const elapsed=arrival==null?0:Math.max(0,now-arrival)
    if(elapsed>=1700){reset();return}
    const leaving=ease((s-1)/.32)
    const active=ease(s/.34)*(1-leaving)
    const dim=ease((age-440)/660)
    const query=ease((s-.55)/.2)
    const wave=clamp((elapsed-210)/1280)
    const question=ease((elapsed-350)/410)
    const answer=ease((elapsed-790)/370)
    const ink=ease((elapsed-890)/460)
    const actions=ease((elapsed-1130)/330)
    fadeTiles=1-ease(age/620)*ease((s+.1)/.24)
    role.style.setProperty('--query-ink',query)
    role.style.setProperty('--query-hits',query>.35?'auto':'none')
    role.style.setProperty('--question-ink',blend(1,question,active))
    role.style.setProperty('--role-ink',blend(1,answer,active))
    role.style.setProperty('--choices-ink',blend(1,actions,active))
    role.style.setProperty('--action-hits',actions>.35?'auto':'none')
    // No idle RAF loop while the reader is still on the previous chapter.
    if(!document.hidden&&(arrival!=null||age<1120))drawStory()
    return {
      filtered:s>=.52&&(elapsed>=175||leaving>0),
      surface:1-active*dim*.6*(1-ease(wave)),
      wave:blend(wave,1,leaving),ink:blend(ink,1,leaving)
    }
  }
  // The hero and the role reveal share one continuously advancing meridian.
  // Only steer away from it for an explicit destination or the country dive.
  let aimOffset=0,agentTurn=0,sharedTurn=0,drift=0
  const shortest=delta=>((delta%360+540)%360)-180
  function aim(lon){
    aimOffset=lon==null?0:shortest(lon-longitude)
  }
  function compose(pose,s,frame,spark=0){
    scene=s
    if(s>=3.75&&s<5.32)sharing.prepare(storyModel)
    if(s<=4.24)sharedTurn=0
    const fade=(1-ease(s/.52))*fadeTiles
    if(s>0||mapFolded)release()
    layer.hidden=fade===0||mapFolded
    layer.inert=s>.03
    layer.style.opacity=fade
    stage.classList.toggle('firstSky',s<1&&!mapFolded)
    stage.style.setProperty('--drop',(rail&&!mapFolded?drop*(1-ease(s)):0)+'px')
    const night=ease((s-.55)/.4)
    stage.style.setProperty('--night',night)
    stage.style.setProperty('--skyShade',1-night)
    stage.style.setProperty('--skyMid',1-.8*night)
    if(s<1.75){
      const mix=ease(s),dive=ease((s-1)/.75)
      const meridian=longitude+aimOffset*mix
      drift=1-dive
      const target=storyModel?.city||storyModel?.place
      pose.x=meridian+shortest((target?.lon??pose.x)-meridian)*dive
      if(s<1)pose.y=blend(rail?-16:-25,pose.y,mix)
    }else if(s<4.55){
      drift=ease((s-3.45)/.45)*(1-ease((s-4.24)/.31))
      pose.x+=agentTurn*drift
    }else{
      // Start turning as the neighbourhood recedes. On the way back,
      // unwind the orbit before handing the camera to the satellites.
      const share=ease((s-4.55)/.39)
      pose.x+=(sharingTurn(spark,frame)+sharedTurn)*share
      drift=spark>=2.8&&s<5.3?share:0
    }
  }
  function sharingTurn(spark,frame){
    // Hermite interpolation begins at rest and joins the idle orbit at
    // its actual speed. The last part of the spark spans 2.12 → 2.80.
    const t=clamp((spark-2.12)/.68)
    if(!t)return 0
    const speed=storyOrbitRate*sharingLiftMs/1000
    const turn=6*ease(t)+speed*t*t*(t-1)
    if(!frame?.neighborhood)return turn
    // On the sphere, screen travel is radius × cos(latitude) × sin(turn).
    // Cancel the changing radius so the city keeps moving in one direction
    // even while the zoom falls by an order of magnitude.
    const rad=Math.PI/180
    return Math.asin(Math.sin(turn*rad)*frame.neighborhood.globeRadius/frame.radius)/rad
  }
  function turnShared(angle){sharedTurn=shortest(sharedTurn+angle)}
  // Expose the angle still pending on the terrain clock. Small labels
  // follow the display clock without repainting the sphere at 60/120 Hz.
  let substep=0
  function advance(dt){
    substep=0
    if(manual||mapFolded||motion.matches||selected()||dialog.open||document.hidden||
      !drift||refresh||scene>=.63&&scene<1.38&&storyRequest)return 0
    const pinned=scene===0&&start==null&&(locked||hero.contains(document.activeElement))
    const target=pinned?0:storyOrbitRate
    velocity+=(target-velocity)*(1-Math.exp(-dt*(target?2.8:12)))
    if(velocity<.02)velocity=0
    accumulated+=dt
    if(accumulated<1/32){
      substep=velocity*accumulated*drift
      return 0
    }
    const change=velocity*accumulated
    accumulated=0
    if(scene<1.75){
      travelled+=change
      longitude=(longitude+change)%360
    }else if(scene<4.55)agentTurn=shortest(agentTurn+change)
    else turnShared(change)
    return change*drift
  }
  // Choose from the precomputed deck using the current projection. Reserve a city
  // and company only after a tile has a valid position.
  function choose(slot,project,w,topEdge,bottomEdge){
    const center=span*(slot.index+.5)
    let best,score=-Infinity,available=0
    for(const job of openingJobs){
      const previous=seen.get(job.id)
      if(previous!=null&&travelled-previous<360)continue
      const p=job.locations[0], [x,y,z]=project.at(p.lon,p.lat)
      if(slots.some(other=>other.job?.locations[0].id===p.id))continue
      if(z<.13||x<12||x>w-12||y<topEdge||y>bottomEdge)continue
      available++
      const gap=Math.abs(x-center)
      if(gap>span*.63)continue
      // Avoid introducing a tile that will immediately slip over the limb.
      const [nextX,nextY,depth]=project.at(p.lon-6,p.lat)
      const leaving=depth<.04||nextX<6||nextX>w-6||nextY<topEdge+4||nextY>bottomEdge-4||Math.abs(nextX-center)>span*.82
      if(leaving&&elapsed>2&&!manual&&!paused)continue
      const rank=10-gap/span*5+z+Math.min(1,(y-topEdge)/32,(bottomEdge-y)/32)
        -(leaving?12:0)-(previous!=null?4:0)-(elapsed-cities.get(p.id)<35?5:0)
        -job.title.length*.055-(slots.some(other=>other.job?.locations[0].country===p.country)?2:0)
      if(rank>score){best=job;score=rank}
    }
    if(!best)return
    // Over open water, sequence the last few cards instead of spending
    // them all at once. Let the next one fade in just before its neighbour.
    if(available<=2&&!paused&&!motion.matches&&!manual&&elapsed>2&&
      slots.some(other=>other.job&&other.start+other.duration-elapsed>1.3))return
    const city=best.locations[0]
    slot.opacity=null
    slot.job=best
    slot.y=null
    slot.title.textContent=best.title
    slot.company.textContent=best.company
    slot.place.textContent=city.name
    slot.image.classList.toggle('inset',!!best.brand?.inset)
    slot.image.src=best.thumb||best.logo
    slot.button.setAttribute('aria-label',best.title+', '+best.company+', '+city.name)
    slot.el.dataset.posting=best.id
    slot.el.hidden=false
    slot.start=elapsed
    slot.duration=7.2+((best.id+slot.index)%16)/10+(available<=2?5:0)
    seen.set(best.id,travelled)
    cities.set(city.id,elapsed)
  }
  function draw(project,w,h,ctx,dt,dragging){
    if(layer.hidden||scene>=.52||selected())return
    const stopped=start!=null||!dt||paused||motion.matches||!!locked||dialog.open||manual||scene>0||hero.contains(document.activeElement)
    if(!stopped)elapsed+=dt
    const size=w+'x'+h
    const bottom=h-(rail?5:w<1000?75:86),first=rail?3:top+4
    if(size!==geometry){
      geometry=size
      const count=w>=1480?4:w>=1000?3:w>=620?2:1
      span=w/count
      // A toolbar resize must not consume another batch of postings.
      if(!elapsed){seen.clear();cities.clear()}
      if(!elapsed||slots.length!==count){
        release()
        layer.replaceChildren()
        slots=Array.from({length:count},(_,index)=>tile(index))
      }else for(const slot of slots)slot.y=null
      layer.style.setProperty('--tile-width',Math.min(256,span-22)+'px')
    }
    const compact=bottom-first<118
    layer.classList.toggle('compactTiles',compact)
    layer.style.visibility=bottom-first<58?'hidden':''
    if(bottom-first<58)return
    for(const slot of slots){
      if(!slot.job){
        if(dragging||locked||scene>0)continue
        if(!stopped&&elapsed<slot.index*.56)continue
        if(!stopped&&elapsed<(slot.retry||0))continue
        choose(slot,project,w,first,bottom)
        if(!slot.job){slot.retry=elapsed+.42;continue}
      }
      const city=slot.job.locations[0]
      const [x,y,z]=project.at(city.lon,city.lat)
      const age=elapsed-slot.start
      const center=span*(slot.index+.5)
      const off=z<=0||x<0||x>w||y<first||y>bottom||Math.abs(x-center)>span*.86
      if(off&&scene>0){slot.el.hidden=true;continue}
      if(slot.el.hidden)slot.el.hidden=false
      if(off||(!stopped&&age>=slot.duration)){
        slot.job=null;slot.el.hidden=true
        if(locked===slot)release()
        continue
      }
      // Lock a tile to its lane. Only its origin travels across the globe.
      const above=y-first>130&&(bottom-y<140||slot.index%2===0)
      if(slot.y==null)slot.y=Math.max(first,Math.min(bottom-(compact?58:118),y+(above?-143:34)))
      const opacity=stopped?(paused||motion.matches||locked===slot?1:slot.opacity??1):
        ease(age/.5)*ease((slot.duration-age)/.65)*ease(z/.1)*
        ease(Math.min(x,w-x,y-first,bottom-y,span*.86-Math.abs(x-center))/14)
      const left=center-Math.min(256,span-22)*.5
      const transform='translate3d('+left+'px,'+slot.y+'px,0)'
      if(slot.transform!==transform){slot.el.style.transform=transform;slot.transform=transform}
      if(slot.opacity!==opacity){slot.opacity=opacity;slot.el.style.opacity=opacity}
      const endX=center+Math.max(-76,Math.min(x-center,76))
      const endY=y<slot.y?slot.y:slot.y+(compact?56:locked===slot?117:72)
      ctx.save()
      ctx.globalAlpha=opacity*(1-ease(scene/.52))*fadeTiles
      ctx.strokeStyle='#ffdc9eb5';ctx.fillStyle='#ffdda4';ctx.lineWidth=1
      ctx.beginPath();ctx.moveTo(x,y);ctx.lineTo(endX,endY);ctx.stroke()
      ctx.beginPath();ctx.arc(x,y,3,0,Math.PI*2);ctx.fill()
      ctx.beginPath();ctx.arc(x,y,7+(stopped?0:age*8%8),0,Math.PI*2);ctx.stroke()
      ctx.restore()
    }
  }
  atlas.opening={compose,sharing,sharingFront,advance,get substep(){return substep},turnShared,aim,draw,begin,changeResults,reset,sequence}
  drawStory()
})()
