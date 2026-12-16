'use strict'
// A narrow mint ring distinguishes a bookmarked location from the amber
// results currently being explored. Rings never take part in hit testing.
function selectionRing(g,x,y,r){
  g.save()
  g.beginPath()
  g.arc(x,y,r,0,Math.PI*2)
  g.lineWidth=3.5
  g.strokeStyle='#091511b8'
  g.stroke()
  g.strokeStyle='#9af5d6'
  g.lineWidth=1.6
  g.stroke()
  g.restore()
}

// A nearby group needs room between its cities. Fit them around the active
// point at a legible scale, using the shortest arc across the antimeridian.
function selectionExtent(focus,places){
  let span=0
  for(const p of places){
    const dx=Math.abs(((p.lon-focus.lon+540)%360)-180)
    span=Math.max(span,dx*Math.cos(focus.lat*Math.PI/180),Math.abs(p.lat-focus.lat))
  }
  return span
}

// The review is read-only with respect to the underlying explorer. A still
// renderer supplies its actual sphere without any of the current search's
// posting lights. Existing land data is reused if available. No search runs.
function selectionMap(places,jobs,select,prior){
  const root=node('section','','selectedMap')
  root.setAttribute('aria-label','Shortlisted locations')
  // A phone can keep the previous composited bitmap for a frame when
  // toggling instructions or resizing browser chrome. Measure a separate,
  // clipped row so its caption never shares the canvas's paint or hit area.
  const surface=node('div','','selectedSurface')
  const canvas=node('canvas','','selectedGlobe')
  canvas.setAttribute('aria-hidden','true')
  const still=makeEarth(document.createElement('canvas'),null,true)
  const g=canvas.getContext('2d')
  const controls=node('div','','selectedPlaces')
  const caption=node('div','','placeCaption')
  caption.setAttribute('role','status')
  caption.setAttribute('aria-atomic','true')
  const step=d=>choose((index+places.length+d)%places.length,true)
  const prev=action('←',()=>step(-1),'placePrev')
  prev.setAttribute('aria-label','Previous location')
  const next=action('→',()=>step(1),'placeNext')
  next.setAttribute('aria-label','Next location')
  prev.hidden=next.hidden=places.length<2
  controls.append(prev,caption,next)
  const zoom=action('',()=>{
    close=!close
    update(false)
  },'placeZoom')
  surface.append(canvas,zoom)
  root.append(surface,controls)
  // Edits can reorder places or remove a city altogether. Prefer the
  // same geographic ID, then its successor, then the last remaining pin.
  let index=places.findIndex(p=>p.id===prior?.id)
  if(index<0)index=Math.min(prior?.index??0,places.length-1)
  const initial=selectionExtent(places[index],places)
  let close=prior?.close??(initial>0&&initial<24)
  let camera,flight,raf=0,dead=false,shapes,hit=[]
  let width=0,height=0
  function redraw(now){
    raf=0
    if(dead||!width||!height)return
    if(flight){
      const u=paused||motion.matches?1:Math.min(1,(now-flight.start)/520)
      camera=cameraBetween(flight.from,flight.to,u*u*(3-2*u))
      if(u===1)flight=null
      else request()
    }
    const p=places[index]
    const x=width/2,y=height/2,r=globeRadius(width,height)
    g.clearRect(0,0,width,height)
    let project
    if(close){
      const frame=worldViewport(width,height,{x:p.lon,y:p.lat,z:1},
        {x:camera.x,y:camera.y,z:camera.z,offset:0})
      drawWorld(g,frame,shapes,p.country)
      project=frame
    }else{
      project=globeProjection(camera.x,camera.y,r,x,y)
      still.paintOrbit(g,project,x,y,r,width,height)
    }
    hit=[]
    for(const [i,point] of places.entries()){
      const [a,b,z]=project.at(point.lon,point.lat)
      if(z<=.02||a<0||a>width||b<0||b>height)continue
      hit.push({i,a,b})
      g.beginPath()
      g.arc(a,b,i===index?4:3,0,Math.PI*2)
      g.fillStyle=i===index?'#fff9e6':'#ffc769'
      g.fill()
      if(i===index)selectionRing(g,a,b,10)
    }
  }
  function request(){
    if(!raf&&!dead)raf=requestAnimationFrame(redraw)
  }
  function resize(){
    const w=surface.clientWidth,h=surface.clientHeight
    if(!w||!h||w===width&&h===height)return
    width=w;height=h
    sizeSurface(canvas,Math.min(devicePixelRatio||1,2),{width:w,height:h})
    orient(false)
  }
  function orient(turn){
    const p=places[index],span=selectionExtent(p,places)
    // Keep an explicit country-only location regional, even if it is the
    // only entry. A marker at the country's centre is not an office.
    const z=close?Math.max(3,Math.min(p.market?5:72,48/Math.max(.5,Math.min(12,span||5)))):1
    const to={x:p.lon,y:p.lat,z}
    if(turn&&camera&&!paused&&!motion.matches&&(!close||selectionExtent(p,[{lon:camera.x,lat:camera.y}])<24)){
      flight={from:camera,to,start:performance.now()}
    }else{camera=to;flight=null}
    if(close&&!shapes){
      shapes=[]
      cityShapes().then(parts=>{if(!dead){shapes=parts;request()}}).catch(()=>{})
    }
    request()
  }
  function update(turn){
    const p=places[index]
    const label=flagLabel(node('strong',''),p.country,p.name+(p.market?' · Country only':', '+p.country))
    label.title=label.textContent
    // The arrows advance through unique places. The numbered cards are
    // jobs, and a place may refer to several of them at the same time.
    const numbers=jobs.flatMap((job,i)=>p.jobs.has(job)?[i+1]:[])
    const all=numbers.length===jobs.length
    const who=jobs.length===1?'1 job':all?'All '+jobs.length+' jobs':
      numbers.length===1?'Job '+numbers[0]:numbers.length<=3?'Jobs '+numbers.join(', '):numbers.length+' jobs here'
    const status=node('small','')
    if(places.length>1)status.append('Location '+(index+1)+' of '+places.length+' · ')
    const matching=node('span',who,'matchingJobs')
    matching.title='Jobs at this location: '+numbers.join(', ')
    status.append(matching)
    caption.replaceChildren(label,status)
    zoom.textContent=close?'View globe':'Closer look'
    zoom.setAttribute('aria-pressed',String(close))
    orient(turn)
  }
  function choose(i,fromMap=false){
    index=i
    update(true)
    select(places[i],fromMap)
  }
  canvas.onclick=e=>{
    let best=null,dist=21
    for(const point of hit){
      const d=Math.hypot(point.a-e.offsetX,point.b-e.offsetY)
      if(d<dist){best=point;dist=d}
    }
    if(best)choose(best.i,true)
  }
  const ro=new ResizeObserver(resize)
  return {root,choose,
    view(){return {id:places[index].id,index,close}},
    mount(){update(false);ro.observe(surface);resize();select(places[index],false)},
    destroy(){dead=true;ro.disconnect?.();cancelAnimationFrame(raf)}
  }
}
