'use strict'
// The first sentence gets its own beat. Start a second hold only after
// the entire headline can be read, even if a slow scroll stopped halfway.
// Reversing the camera still reverses the opacity of each group.
const closingTiming={alone:1650,headline:600,together:1200,fade:540,stagger:160}
const headlineStarts=.55,invitationStarts=.64,headlineReady=.72
function closingWords(progress,age,together=age-closingTiming.alone-closingTiming.headline){
  const t=closingTiming
  const headline=ease((progress-headlineStarts)/(headlineReady-headlineStarts))
  const title=Math.min(headline,ease((age-t.alone)/t.headline))
  const invitation=Math.min(title,ease((progress-invitationStarts)/(headlineReady-invitationStarts)))
  return {
    title,
    action:Math.min(invitation,ease((together-t.together)/t.fade)),
    links:Math.min(invitation,ease((together-t.together-t.stagger)/t.fade))
  }
}
// Keep the incoming globe's orientation through the horizon shot. A single
// visible canvas owns the approach, the last frame and the continuing turn.
;(()=>{
  // The cover build reuses closingPlanet with a fixed clock, without a DOM.
  if(typeof document==='undefined')return
  const section=$('#close'),wrap=section.querySelector('.wrap')
  const controls=node('div','','closingActions')
  const install=action('Get career-ops 2.0',()=>$('#coreSetup').click(),'primary')
  install.setAttribute('aria-haspopup','dialog')
  const agent=section.querySelector('[data-agent]')
  agent.textContent='Connect my agent'
  controls.append(install,agent)
  const add=$('#open .insideLinks a').cloneNode(true)
  add.className='textLink'
  const status=node('div','','closingStatus')
  const catalog=node('span','')
  // Let two dates wrap between the links. Moving a link to a second row
  // can push the explorer button below a short viewport.
  status.style.flexWrap='nowrap'
  add.style.flexShrink='0'
  catalog.style.textWrap='balance'
  status.append(add,catalog,$('.serviceStatus').cloneNode(true))
  function updateStamp(){
    if(!full?.meta?.built)return
    catalog.textContent=catalogStamp(full.meta,'Catalog · ')
    stamp.disconnect()
  }
  const stamp=new MutationObserver(updateStamp)
  stamp.observe($('#metrics'),{childList:true})
  updateStamp()
  const links=recognition()
  wrap.append(controls,links,status)

  const sky=node('div','','closingSky'),tools=node('div','','closingTools')
  const pause=$('#pauseMap').cloneNode(true)
  pause.id='pauseOrbit'
  pause.onclick=()=>toggle(!paused)
  const again=$('#again')
  again.className='quiet'
  // A small first row signals the end without covering the horizon with
  // a full footer. Leave the actual notes in normal flow for native scrolling.
  function insideLink(label,id,cls){
    const link=node('a','','insideCue '+cls)
    if(id==='insideTitle'){
      const about=node('b',label)
      about.append(node('span',' the map'))
      link.append(about)
      link.setAttribute('aria-label','About the map')
    }else link.textContent=label
    link.href='#open'
    const target=document.getElementById(id)
    link.setAttribute('aria-controls',id)
    const arrow=document.createElementNS('http://www.w3.org/2000/svg','svg')
    arrow.setAttribute('aria-hidden','true')
    arrow.innerHTML='<use href="#down"></use>'
    link.append(arrow)
    link.onclick=event=>{
      // Preserve the browser’s native open-in-a-new-tab gestures.
      if(event.metaKey||event.ctrlKey||event.shiftKey||event.altKey||event.button)return
      event.preventDefault()
      const summary=target.querySelector('summary')
      if(summary)target.open=true
      ;(summary||target).focus({preventScroll:true})
      $('#open').scrollIntoView({block:'start',behavior:paused||motion.matches?'instant':'smooth'})
    }
    return link
  }
  tools.append(insideLink('How the map works','mapGuide','insideGuide'),again,pause,
    insideLink('Code and licenses','mapCode','insideCode'),insideLink('About','insideTitle','insideAbout'))
  sky.append(tools)

  let visible=false,width=0,height=0,paint,raf=0,previous,seconds=0
  // The anchor stays in document flow. Pin only the picture and copy while
  // crossing the last chapter, so reversing a swipe retraces the same shot.
  const scene=node('div','','closingScene')
  const flight=node('canvas','','closingFlight')
  flight.setAttribute('aria-hidden','true')
  scene.append(flight,wrap,sky)
  section.append(scene)
  const shared=$('#shared .wrap'),globe=$('#globeCanvas')
  const illuminateShare=createSharePulse()
  let heading,traveling=false,flightHeight=0
  let shot,cut,prepared,lights,geometry
  // Read the pinning geometry once for a camera pass. Subsequent animation
  // frames write opacity and transforms, which must not force another
  // layout read. A resize (including mobile browser chrome) invalidates it.
  function flightGeometry(){
    return geometry??={
      w:sky.clientWidth,h:sky.clientHeight,H:scene.offsetHeight,
      globe:globe.clientHeight,stage:stage.offsetHeight
    }
  }
  const identity=wrap.querySelector('.brand')
  let readingSince,togetherSince,copyPosition=0,copyFrame=0,nearby=false
  function finishWords(reset=true){
    if(copyFrame)cancelAnimationFrame(copyFrame)
    copyFrame=0
    if(reset)readingSince=togetherSince=undefined
    if(!copyPosition)return
    copyPosition=0
    scene.classList.remove('closingRead')
    for(const name of ['title','action','links'])scene.style.removeProperty('--'+name)
    identity.inert=controls.inert=links.inert=status.inert=tools.inert=false
  }
  function revealWords(now){
    if(paused||motion.matches||selected()||document.hidden)return finishWords()
    const age=readingSince===undefined?0:Math.max(0,now-readingSince)
    const together=togetherSince===undefined?0:Math.max(0,now-togetherSince)
    const words=closingWords(copyPosition,age,together)
    if(words.title>=.999)togetherSince??=now
    if(copyPosition===1&&words.links===1)return finishWords(false)
    for(const [name,value] of Object.entries(words)){
      const key='--'+name
      if(scene.style.getPropertyValue(key)!==String(value))scene.style.setProperty(key,value)
    }
    // Opacity preserves layout. Inert also prevents a keyboard user from
    // focusing an invisible control. Do not write attributes on every tick.
    if(controls.inert!==(words.action<.35))identity.inert=controls.inert=words.action<.35
    if(links.inert!==(words.links<.35))tools.inert=links.inert=status.inert=words.links<.35
    if(copyFrame||readingSince===undefined)return
    // Below the readable position only the headline can advance by time.
    // Wait for a new scroll sample once it reaches that ceiling.
    const limit=closingWords(copyPosition,Infinity,togetherSince===undefined?0:Infinity)
    if(words.title<limit.title||words.links<limit.links){
      copyFrame=requestAnimationFrame(time=>{copyFrame=0;revealWords(time)})
    }
  }
  function readClosing(p,now,echo){
    if(echo<.1)readingSince=undefined
    if(p<=headlineStarts)togetherSince=undefined
    if(echo>=.95)readingSince??=now
    copyPosition=p
    scene.classList.add('closingRead')
    revealWords(now)
  }
  // Size the backing surfaces on viewport changes. Repeated scroll samples reuse
  // those buffers and the measured text clearance.
  function prepare(w,h,H){
    if(w===width&&h===height&&flightHeight===H&&paint)return
    width=w;height=h;flightHeight=H
    paint=closingPlanet(flight,w,h,H)
    previous=undefined
  }
  function land(arrived=false){
    if(!traveling)return
    traveling=false
    geometry=null
    shot=null
    if(!arrived){
      stop()
      flight.width=flight.height=0
      paint=null
    }
    app.classList.remove('closingPass','closingCut')
    app.style.removeProperty('--final-cut')
    section.style.removeProperty('height')
    scene.removeAttribute('style')
    scene.inert=false
    shared.style.removeProperty('opacity')
    stage.style.removeProperty('--counter')
    refresh()
  }
  function moving(){
    return !paused&&!motion.matches&&!dialog.open
  }
  function stop(){
    if(raf)cancelAnimationFrame(raf)
    raf=0
    previous=undefined
  }
  function advance(now){
    const dt=previous&&moving()?Math.max(0,(now-previous)/1000):0
    previous=now
    if(!dt||dt>.25)return 0
    seconds+=dt
    atlas.advanceOrbit(dt)
    return dt*storyOrbitRate
  }
  function frame(now){
    raf=0
    if(document.hidden||selected()||(traveling?!shot:!visible))return stop()
    if(moving())mapMotion.sample(now)
    // The idle callback can run before the queued camera update. On slower
    // displays the elapsed-time test alone would draw the old pose and the new
    // one on every tick. Let the story paint once, then resume idle rotation.
    if(!(shot&&storyPaintPending())&&(!previous||now-previous>=(shot?40:32))){
      const turn=advance(now)
      if(shot)shot.lon+=turn
      paint(seconds,heading,shot)
    }
    if(moving())raf=requestAnimationFrame(frame)
  }
  storyFinale=(p,pose,view,now,spark)=>{
    const active=view&&!motion.matches&&!paused&&!horizon&&!mapFolded
    illuminateShare(spark,active&&p<=.02&&!manual,view)
    if(p<=0){
      heading=undefined
      nearby=active&&p>-.25
    }
    if(p<=0||p>=1||!active){
      atlas.cover(!!active&&p>=1)
      // The final camera pose is painted on the existing surface. Keep
      // both the phase of the lights and the clock through the last step.
      if(p>=1&&shot){
        advance(now)
        paint(seconds,heading)
      }
      // A fast fling can skip every intermediate scroll sample. Preserve
      // the reading sequence when it lands directly from the shared globe.
      const continueReading=active&&p>=1&&p<=1.05&&(traveling||nearby)
      if(p>=1){
        nearby=false
        // Only the inner scene is adjusted. The section remains the stable
        // document anchor on the last fractional step of an iPad scroll.
        const residue=scrollY-anchors[lastChapter]
        section.style.setProperty('--rest-y',(Math.abs(residue)<=1?residue:0)+'px')
      }
      land(p>=1)
      if(continueReading)readClosing(1,now,1)
      else if(!active||p<1||p>1.05)finishWords()
      // Build the dot sprites and the static rim while the story is still
      // visible, outside the first moving frame of the camera pass.
      if(active&&p===0&&!prepared&&!paint){
        prepared=requestAnimationFrame(()=>{
          prepared=0
          if(selected()||traveling||currentChapter!==lastChapter-1)return
          const w=sky.clientWidth,h=sky.clientHeight,H=scene.offsetHeight
          if(w&&h&&H)prepare(w,h,H)
        })
      }
      return
    }
    const layout=flightGeometry(),{w,h,H}=layout
    if(!w||!h||!H){geometry=null;atlas.cover(false);return land()}
    const distance=anchors[lastChapter]-(paintedStoryY??scrollY)
    const cap=rail?rail-layout.globe:0
    const shift=Math.max(0,layout.stage-distance)
    if(!traveling){
      // Read visible faces once. The same paths run in reverse on scroll up.
      lights=Array.from(shared.querySelectorAll('.portrait'),el=>el.getBoundingClientRect())
        .filter(r=>r.width&&r.bottom>0&&r.top<innerHeight)
        .map(r=>[r.left+r.width/2,r.top+r.height/2])
      traveling=true
      stop()
      // A quick advance from the neighbourhood must complete the spark.
      // An already revealed globe is ready to move with the outgoing text.
      cut=spark>=2.8 ? .12 : .37
      app.classList.add('closingPass')
    }
    if(p<.035&&spark>=2.8)cut=.12
    const dissolve=ease((p-cut+.085)/.085)
    const move=chapterEase(clamp((p-cut)/(1-cut)))
    const settle=ease((p-.88)/.1)
    stage.style.setProperty('--counter',shift+'px')
    shared.style.opacity=1-ease(p/cut)
    section.style.height=H+'px'
    scene.style.opacity=dissolve
    app.style.setProperty('--final-cut',dissolve)
    const covered=p>=cut
    app.classList.toggle('closingCut',covered)
    atlas.cover(covered)
    if(scene.inert!==(p<=invitationStarts))scene.inert=p<=invitationStarts
    const echo=ease((p-cut+.015)/.135)
    scene.style.setProperty('--echo',echo)
    readClosing(p,now,echo)
    scene.style.setProperty('--landed',settle)
    if(!covered&&shot){shot=null;stop()}
    if(!dissolve)return
    prepare(w,h,H)
    seconds=Math.max(4,seconds)
    const lon=pose.x+(covered?advance(now):0)
    heading=lon+3-seconds*storyOrbitRate
    const camera={move,lights,transfer:clamp((p-cut+.05)/.43),x:view.x,y:view.y+cap,
      radius:view.radius*pose.z,lon,lat:pose.y}
    paint(seconds,heading,camera)
    if(covered){
      shot=camera
      if(!raf&&moving())raf=requestAnimationFrame(frame)
    }
  }
  // Re-evaluate the closing frame after layout changes, including mobile toolbar
  // movement and returning from the explorer.
  function refresh(){
    pause.hidden=motion.matches
    pause.setAttribute('aria-label',paused?'Play motion':'Pause motion')
    pause.querySelector('use').setAttribute('href',paused?'#play':'#pause')
    if(document.hidden||selected()||(traveling?!shot:!visible))return stop()
    if(traveling){
      if(!moving())stop()
      else if(!raf)raf=requestAnimationFrame(frame)
      return
    }
    const w=sky.clientWidth,h=sky.clientHeight,H=scene.offsetHeight
    if(!w||!h||!H)return stop()
    prepare(w,h,H)
    if(!moving()){stop();seconds=Math.max(4,seconds);paint(seconds,heading);return}
    if(!raf)raf=requestAnimationFrame(frame)
  }
  new IntersectionObserver(([entry])=>{
    visible=entry.isIntersecting&&entry.intersectionRatio>=.12
    refresh()
  },{threshold:.12}).observe(sky)
  const dimensions=new ResizeObserver(()=>{
    geometry=null
    if(traveling)drawStory()
    refresh()
  })
  dimensions.observe(sky)
  dimensions.observe(scene)
  dimensions.observe(globe)
  dimensions.observe(stage)
  new MutationObserver(refresh).observe(app,{attributes:true,attributeFilter:['class']})
  new MutationObserver(refresh).observe(dialog,{attributes:true,attributeFilter:['open']})
  document.addEventListener('visibilitychange',refresh)
  motion.addEventListener('change',refresh)
  refresh()
})()

// Project the existing Natural Earth mesh onto a rotating sphere. Cache the
// atmosphere and dot sprites. Only the land, routes and sparks move.
function closingPlanet(earth,w,h,H){
  const ratio=Math.min(devicePixelRatio||1,2,Math.sqrt(2200000/(w*H)))
  sizeSurface(earth,ratio,{width:w,height:H})
  const tau=Math.PI*2,rad=tau/360
  const rise=Math.min(w*.38,h*.88)
  const radius=Math.max(h*.97,(w*w/4+rise*rise)/(2*rise))
  const cx=w/2,cy=H-h+radius+Math.min(46,h*.095)
  const size=Math.max(1.3,Math.min(w<600?2.45:5.2,radius*.0049))
  const sx=w*.91,sy=cy-Math.sqrt(radius**2-(sx-cx)**2)
  // Cache only the rows containing the rim, including its whole halo.
  // Keep the 8-pixel pattern of the gradient dither in phase with the
  // moving shot. Offsetting the rows can make the sky shimmer at rest.
  const start=Math.min(cy-1.1*radius,sy-32*size,H-h-40)
  const top=Math.max(0,8*Math.floor((start*ratio-2)/8))
  const rim=node('canvas','','closingRim')
  rim.width=earth.width
  rim.height=earth.height-top
  const base=rim.getContext('2d'),g=earth.getContext('2d')
  base.setTransform(ratio,0,0,ratio,0,-top)
  function disk(ctx,x,y,r,ink){
    ctx.fillStyle=ink
    ctx.beginPath();ctx.arc(x,y,r,0,tau);ctx.fill()
  }
  function glow(ctx,x,y,r,color){
    const fill=ctx.createRadialGradient(x,y,0,x,y,r)
    fill.addColorStop(0,color);fill.addColorStop(1,'#ffb25000')
    disk(ctx,x,y,r,fill)
  }
  const stops=[[0,'#080707'],[.76,'#0e0b09'],[.94,'#1c150f'],[.99,'#2c2118'],
    [.998,'#795939'],[1,'#ffe1ac'],[1.002,'#ffcc887d'],[1.014,'#fab25d29'],[1.06,'#da833008'],[1.1,'#ff930000']]
  const sunAngle=Math.asin(.41*w/radius)
  const sunlight=[[32,'#ef8b373d'],[11,'#ffbc5f83'],[3,'#ffdfa8'],[1.25,'#ffffff']]
  // Blend the lights directly over this atmosphere. A separate DOM layer
  // would darken them as the flight settles into its resting position.
  function atmosphere(ctx,x,y,r,sunX,sunY,scale,warmth,flare){
    ctx.globalCompositeOperation='source-over'
    ctx.globalAlpha=warmth
    const fill=ctx.createRadialGradient(x,y,0,x,y,r*1.1)
    for(const [p,color] of stops)fill.addColorStop(p/1.1,color)
    ctx.fillStyle=fill
    ctx.fillRect(0,0,w,H)
    ctx.globalAlpha=1-(1-warmth)**2
    ctx.globalCompositeOperation='lighter'
    for(const [radius,ink] of sunlight)glow(ctx,sunX,sunY,radius*scale*(1+.58*flare),ink)
    if(flare>.01){
      ctx.globalAlpha=flare*.68
      glow(ctx,sunX,sunY,Math.min(w,H)*.26,'#ffb23992')
    }
    ctx.globalAlpha=1
  }
  atmosphere(base,cx,cy,radius,sx,sy,size,1,0)
  const sprites=node('canvas','')
  sprites.width=4*48;sprites.height=48
  const stamp=sprites.getContext('2d')
  ;['#bd8e56','#edbd7e','#ffd18a','#fffae4'].forEach((ink,i)=>{
    glow(stamp,24+i*48,24,24,['#c992341c','#ff9d392e','#ffad4944','#ff9e4388'][i])
    disk(stamp,24+i*48,24,i===3?5:6,ink)
  })
  const vector=(lat,lon)=>{
    const c=Math.cos(lat*rad)
    return [c*Math.sin(lon*rad),Math.sin(lat*rad),c*Math.cos(lon*rad)]
  }
  // Match the source globe exactly, reusing its immutable geographic
  // vectors instead of rebuilding thousands of points at the transition.
  const land=(globeGeometry??=prepareGlobeGeometry()).land
  // Illustrative connections between cities, independent of job counts.
  const hubs=[[40.42,-3.7],[51.51,-.13],[48.86,2.35],[30.04,31.24],[25.2,55.27],[19.08,72.88],
    [28.61,77.21],[41.01,28.98],[52.52,13.4],[6.52,3.38],[35.68,139.69],[31.23,121.47],
    [40.71,-74],[43.65,-79.38],[34.05,-118.24],[19.43,-99.13],[1.35,103.82],[35.68,51.39],
    [-1.28,36.82],[14.60,120.98],[37.56,126.98],[45.5,-73.56],[52.37,4.90],[38.72,-9.14]].map(p=>vector(...p))
  const paths=[[23,1],[0,9],[2,7],[8,3],[7,4],[4,5],[17,6],[3,18],[5,16],[6,11],
    [11,10],[19,20],[12,22],[12,15],[15,14],[14,13],[13,21],[14,10],[21,1]].map(([i,j])=>{
    const a=hubs[i],b=hubs[j]
    return Array.from({length:41},(_,k)=>{
      const t=k/40,v=a.map((n,d)=>blend(n,b[d],t))
      const scale=(1+.05*Math.sin(t*Math.PI))/Math.hypot(...v)
      return v.map(n=>n*scale)
    })
  })
  // Inline the rotation for thousands of dots without allocating a new
  // point per dot or sampling the DOM on animation frames.
  let lastDawn,wasFlying=true
  function draw(time,origin,shot){
    const t=shot?.move??1
    const lat=shot?blend(shot.lat,-9,t):-9
    const tilt=lat*rad,st=Math.sin(tilt),ct=Math.cos(tilt)
    const heading=(origin??storyModel?.city?.lon??storyModel?.place?.lon??23)+time*storyOrbitRate
    const lon=(shot?shot.lon+(((heading-shot.lon)%360+540)%360-180)*t:heading)*rad
    const s=Math.sin(lon),c=Math.cos(lon)
    const x0=shot?blend(shot.x,cx,t):cx
    const R=shot?shot.radius*(radius/shot.radius)**t:radius
    const y0=shot?R+blend(shot.y-shot.radius,cy-radius,t):cy
    const scale=shot?blend(Math.min(2.2,shot.radius*.006),size,t):size
    render(time,g,H,x0,y0,R,scale,s,c,st,ct,shot)
  }
  function render(time,g,h,cx,cy,radius,size,s,c,st,ct,shot){
    const dawn=ease(time/4)
    const connections=shot?ease((shot.move-.08)/.72):ease((time-1.25)/2.45)
    // A direct visit can start the dawn without playing the story flight.
    if(dawn!==lastDawn){
      lastDawn=dawn
      earth.style.transformOrigin='50% 100%'
      earth.style.transform=dawn===1?'':'scale('+(1+.11*(1-dawn))+')'
    }
    const project=point=>project.into(point,[])
    // paintSphere supplies reusable storage for the dense grid and land dots.
    // The sparse routes below still need independent start/end positions.
    project.into=(point,out)=>{
      const x=point[0],y=point[1],z=point[2],v=x*s+z*c
      out[0]=cx+radius*(x*c-z*s)
      out[1]=cy-radius*(y*ct-v*st)
      out[2]=y*st+v*ct
      return out
    }
    const flying=!!shot&&shot.move<1
    // Clear the upper sky only when it can have changed. The cached rim
    // and all light sprites are composited onto this one visible surface.
    g.save()
    g.setTransform(1,0,0,1,0,0)
    const first=flying||wasFlying?0:top
    g.clearRect(0,first,earth.width,earth.height-first)
    if(!flying){
      g.globalCompositeOperation='source-over'
      g.globalAlpha=.42+.58*dawn
      g.drawImage(rim,0,top)
    }
    g.restore()
    wasFlying=flying
    if(flying){
      g.globalCompositeOperation='source-over'
      // Project both sets of lights with identical axes on every frame.
      // Keep the story grid, glow, routes and live pulses at departure.
      // The new light follows camera distance, never the canvas handoff.
      const u=shot.move,flare=Math.sin(u*Math.PI)**4
      const angle=blend(Math.asin(.654),sunAngle,u)
      const sunX=Math.sin(angle),sunY=Math.cos(angle)
      const warmth=ease(u/.84)
      if(warmth<1)atlas.paintOrbit(g,project,cx,cy,radius,w,h,{
        tracks:1-warmth,sunX,sunY
      })
      if(!u){
        tracePeople(g,shot,cx,cy,radius)
        return
      }
      atmosphere(g,cx,cy,radius,cx+radius*sunX,cy-radius*sunY,size,warmth,flare)
    }
    g.globalCompositeOperation='lighter'
    const onset=shot?.move??1
    for(let i=0;i<land.length;i++){
      const pt=land[i],x=pt[0],y=pt[1],z=pt[2]
      const v=x*s+z*c,depth=y*st+v*ct
      if(depth<.02)continue
      const u=cx+radius*(x*c-z*s),p=cy-radius*(y*ct-v*st)
      if(p>h+32||p< -32||u< -32||u>w+32)continue
      const light=pt[3],seed=((i*73)%101)/101
      const level=light>.5?3:light>.27?2:light>.22?1:0
      // A soft wave starts on the sunlit side of the visible hemisphere.
      // The seed varies the onset without flicker when scrolling backwards.
      const wave=shot?ease((onset-.21*(1-(x*c-z*s))-.08*seed)/.49):1
      if(!wave)continue
      const r=size*(.35+.72*Math.sqrt(depth))*(level===3?5.8:4)
      g.globalAlpha=clamp(wave*Math.min(1,depth*5)*(.36+.51*seed+(level===3?.28:0))*(.22+.78*clamp((dawn-seed*.72)*4)))
      g.drawImage(sprites,level*48,0,48,48,u-r,p-r,r*2,r*2)
    }
    g.lineWidth=Math.max(.85,size*.3)
    for(const [i,path] of paths.entries()){
      const a=project(path[0]),b=project(path[40])
      const alpha=connections*clamp(Math.min(a[2],b[2])*4)
      if(!alpha)continue
      const phase=(time*(.095+.017*(i%4))+i*.381)%1
      g.globalAlpha=alpha
      g.beginPath()
      for(const point of path){
        const [x,y]=project(point)
        g.lineTo(x,y)
      }
      g.strokeStyle='#ffce8b66';g.stroke()
      const k=phase*40,j=Math.floor(k)
      const [x,y]=project(path[j].map((n,d)=>blend(n,path[j+1][d],k-j)))
      g.globalAlpha=alpha*Math.sin(phase*Math.PI)
      const r=size*7
      g.drawImage(sprites,144,0,48,48,x-r,y-r,r*2,r*2)
    }
    for(const [i,point] of hubs.entries()){
      const [x,y,z]=project(point)
      if(z<=0||x< -32||x>w+32||y>h+32)continue
      const pulse=(time*.36+i*.38)%1,r=size*9
      g.globalAlpha=connections*clamp(z*4)
      g.drawImage(sprites,144,0,48,48,x-r,y-r,r*2,r*2)
      g.globalAlpha*=.72*(1-pulse)
      g.beginPath();g.arc(x,y,size*(2+5*pulse),0,tau)
      g.strokeStyle='#ffd38d';g.stroke()
    }
    if(shot)tracePeople(g,shot,cx,cy,radius)
    g.globalAlpha=1
  }
  // Each spark joins the rim as the camera moves. These are symbolic paths,
  // independent of job locations or the contributors' own whereabouts.
  // Connect the local contributor portraits to the closing scene. The illustrated
  // lights represent contributors, independent of job counts.
  function tracePeople(ctx,{lights,transfer},x,y,r){
    if(!lights?.length||transfer<=0||transfer>=1)return
    ctx.save()
    ctx.globalCompositeOperation='lighter'
    for(const [i,[a,b]] of lights.entries()){
      const side=i-(lights.length-1)/2
      const angle=side*.21+.21
      const endX=x+Math.sin(angle)*r*.85,endY=y-Math.cos(angle)*r*.76
      const phase=(transfer-i*.025)/.86
      if(phase<=0||phase>=1)continue
      const bend=Math.min(r*.32,125)
      ctx.beginPath()
      for(let j=5;j>=0;j--){
        const u=ease((phase-j*.012)/.94)
        const arc=Math.sin(u*Math.PI)
        const px=blend(a,endX,u)+arc*bend*(.68+side*.22)
        const py=blend(b,endY,u)-arc*bend*(1.15-side*.15)
        ctx.lineTo(px,py)
        if(j===0){
          ctx.globalAlpha=Math.sin(Math.PI*u)**.5
          ctx.strokeStyle='#ffcd817a'
          ctx.lineWidth=1.2
          ctx.stroke()
          ctx.drawImage(sprites,144,0,48,48,px-14,py-14,28,28)
        }
      }
    }
    ctx.restore()
  }
  return draw
}
