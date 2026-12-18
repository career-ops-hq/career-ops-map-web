// The globe, regional map and closing shot share one display clock. Sample
// their existing rAF timestamps once per tick, never run another animation
// loop. Devices may change refresh rate or slow down mid-session. A short
// window detects pressure, several healthy windows restore detail without
// a visible oscillation. The camera, events and all job data stay unchanged.
function createFramePacer(){
  let last,level=0,healthy=0,interval=1000/60
  let span=0,ticks=0,quick=0,fast=0,late=0,long=0
  function reset(){
    span=ticks=quick=fast=late=long=0
  }
  function sample(now){
    if(!Number.isFinite(now)||last!=null&&now<=last)return
    const dt=now-last
    last=now
    // A resumed tab or a static map is not evidence of a slow renderer.
    if(!dt||dt>200){
      reset()
      healthy=0
      return
    }
    ticks++
    span+=dt
    if(dt<9.8)fast++
    if(dt<12.5)quick++
    if(dt>interval*1.52)late++
    if(dt>Math.max(32,interval*2.35))long++
    if(span<300)return

    // Estimate a sustainable 60/90/120 Hz cadence from real frames. Do
    // not use a model, CPU count, memory hint or a persisted device tier.
    const next=1000/(fast>=ticks*.5?120:quick>=ticks*.5?90:60)
    if((late>=3&&late>=ticks*.13||long>=2)&&next<=interval){
      level=Math.min(2,level+(long>=3?2:1))
      healthy=0
    }else if(!long&&late<=1){
      healthy+=span
      if(healthy>=2700){
        level=Math.max(0,level-1)
        healthy=0
      }
    }else healthy=0
    interval=next
    reset()
  }
  return {sample,get level(){return level},
    report:()=>({level,hz:Math.round(1000/interval)})}
}
const mapMotion=createFramePacer()

// Orthographic camera shared by the world mesh, coastlines and city markers.
function globeProjection(lon,lat,r,cx,cy){
  const rad=Math.PI/180
  const a=Math.sin(lon*rad),c=Math.cos(lon*rad),d=Math.sin(lat*rad),e=Math.cos(lat*rad)
  function project(v){
    return project.into(v,[])
  }
  // Dense geometry consumes each point immediately. Those callers can reuse
  // a scratch vector without allocating thousands of triples every frame.
  project.into=(v,out)=>{
    const t=v[0]*a+v[2]*c
    out[0]=cx+r*(v[0]*c-v[2]*a)
    out[1]=cy-r*(v[1]*e-t*d)
    out[2]=v[1]*d+t*e
    return out
  }
  project.at=(x,y)=>{
    const u=(x-lon)*rad,v=y*rad,f=Math.cos(v),t=f*Math.cos(u)
    return [cx+r*f*Math.sin(u),cy-r*(Math.sin(v)*e-t*d),Math.sin(v)*d+t*e]
  }
  project.inverse=(x,y)=>{
    const u=(x-cx)/r,v=(cy-y)/r
    if(u*u+v*v>1)return null
    const depth=Math.sqrt(1-u*u-v*v)
    const lng=lon+Math.atan2(u,depth*e-v*d)/rad
    return [((lng%360)+540)%360-180,Math.asin(Math.max(-1,Math.min(1,v*e+depth*d)))/rad]
  }
  project.axes={a,c,d,e}
  return project
}

// Both the region and the hover layer must meet the horizon along the
// visible arc. A straight join would cut across the face of the planet.
function traceGlobeRing(b,project,v,r,cx,cy,clip){
  const {a,c,d,e}=project.axes
  let first=-1,startX,startY,lastAngle,behind=false,px,py
  // Keep the entry and exit segments of every visible run. Vertices that
  // stay beyond the same screen edge can be joined outside the canvas
  // without changing the polygon's winding inside, even around islands.
  let outside=0,pending=false
  for(let k=0;k<v.length;k+=3){
    const u=v[k]*a+v[k+2]*c
    if(v[k+1]*d+u*e<0){behind=true;continue}
    const x=(v[k]*c-v[k+2]*a)*r,y=(u*d-v[k+1]*e)*r
    if(first!==-1&&!behind&&Math.abs(x-px)+Math.abs(y-py)<=.6)continue
    // A point beyond a corner has two bits. Only collapse a run if its
    // entire length shares an exterior half-plane. Flush before a limb arc.
    const side=clip?((x<clip.left?1:x>clip.right?2:0)|(y<clip.top?4:y>clip.bottom?8:0)):0
    if(!behind&&(outside&side)){
      outside&=side
      pending=true;px=x;py=y
      continue
    }
    if(pending)b.lineTo(cx+px,cy+py)
    if(first===-1){
      b.moveTo(cx+x,cy+y);first=k;startX=x;startY=y
    }else{
      if(behind){
        lastAngle=Math.atan2(py,px)
        const end=Math.atan2(y,x)
        b.arc(cx,cy,r,lastAngle,end,Math.sin(end-lastAngle)<0)
      }
      b.lineTo(cx+x,cy+y)
    }
    behind=false;px=x;py=y
    outside=side;pending=false
  }
  if(first<0)return
  if(pending)b.lineTo(cx+px,cy+py)
  if(first>0){
    lastAngle=Math.atan2(py,px)
    const startAngle=Math.atan2(startY,startX)
    b.arc(cx,cy,r,lastAngle,startAngle,Math.sin(startAngle-lastAngle)<0)
  }
  // Stroke the seam explicitly. Some canvas implementations recompute
  // the bounds of the entire accumulated path for every closePath call.
  b.lineTo(cx+startX,cy+startY)
}

// Natural Earth groups five overseas departments with France. The catalog
// has separate markets for them. Split only these disjoint rings for ink,
// leaving the source geometry and its geographic lookup untouched.
function marketForRing(shape){
  if(shape.code!=='FR'||shape.south>35)return shape.code
  if(shape.west>50)return 'RE'
  if(shape.west>40)return 'YT'
  if(shape.west<-59)return shape.south>15?'GP':'MQ'
  return 'GF'
}
function paintMarketArea(ctx,parts,project,world,r,cx,cy,opacity){
  if(!opacity||!parts.length)return
  ctx.save()
  ctx.globalAlpha=opacity
  ctx.beginPath()
  if(world)ctx.rect(world.width/2-180*world.unit,0,360*world.unit,world.height)
  else ctx.arc(cx,cy,r,0,Math.PI*2)
  ctx.clip()
  ctx.beginPath()
  for(const s of parts){
    if(world)traceWorldRing(ctx,world,s)
    else traceGlobeRing(ctx,project,s.xyz,r,cx,cy)
  }
  ctx.fillStyle='#ffae4436'
  ctx.strokeStyle='#ffcf80ce'
  ctx.lineWidth=1.15
  ctx.lineJoin='round'
  ctx.fill()
  ctx.stroke()
  ctx.restore()
}

// The closest point on a rounded label lies one corner radius away from
// its inset rectangle. Keep the stroke outside the border, even at corners.
function labelLeader(px,py,box,radius,placed){
  const {x,y,width,height}=box
  const cx=Math.max(x+radius,Math.min(x+width-radius,px))
  const cy=Math.max(y+radius,Math.min(y+height-radius,py))
  const distance=Math.hypot(px-cx,py-cy)
  if(distance<radius+7)return null
  const k=(radius+1)/distance
  const leader={px,py,x:cx+(px-cx)*k,y:cy+(py-cy)*k}
  return labelFits(box,placed,leader)?leader:null
}
function labelFits(box,placed,leader){
  const {x,y,width,height}=box
  // Test both directions. A later card could cover an earlier line, too.
  for(const other of placed){
    if(x<other.x+other.width+5&&x+width+5>other.x&&y<other.y+other.height+5&&y+height+5>other.y)return false
    if(leader&&crossesLabel(leader,other)||other.leader&&crossesLabel(other.leader,box))return false
  }
  return true
}
function crossesLabel({px,py,x,y},box){
  // Separating axes of the segment and the padded rectangle.
  const w=box.width+10,h=box.height+10
  const dx=px-x,dy=py-y
  const u=px+x-2*box.x-box.width,v=py+y-2*box.y-box.height
  return Math.abs(u)<=w+Math.abs(dx)&&Math.abs(v)<=h+Math.abs(dy)&&
    Math.abs(u*dy-v*dx)<=w*Math.abs(dy)+h*Math.abs(dx)
}

function containsPoint(box,x,y,pad=0){
  return x>=box.x-pad&&x<=box.x+box.width+pad&&y>=box.y-pad&&y<=box.y+box.height+pad
}
// A transient label gets the remaining space. Never evict a permanent
// label, obscure a nearby dot if avoidable, or run a line through a card.
// Try a transient tooltip around the hovered point without changing the persistent
// label layout. Leave room for both the card and its leader.
function hoverBox(point,width,height,{left,right,top,bottom},placed,points,compactCity=false){
  if(right-left<width||bottom-top<height)return
  let best,score=Infinity
  for(const gap of [16,40,72,112]){
    for(const [sx,sy] of [[0,-1],[0,1],[1,0],[-1,0],[1,-1],[-1,-1],[1,1],[-1,1]]){
      const x=Math.max(left,Math.min(right-width,point.x+sx*gap-width*(1-sx)/2))
      const y=Math.max(top,Math.min(bottom-height,point.y+sy*gap-height*(1-sy)/2))
      const box={x,y,width,height}
      const leader=labelLeader(point.x,point.y,box,7,placed)
      if(!leader)continue
      // In a dense phone view, avoid covering another major hub without
      // sending a city's label across the country to escape a tiny dot.
      let cost=Math.hypot(leader.x-point.x,leader.y-point.y)
      if(compactCity){
        for(const p of points){
          if(!containsPoint(box,p.x,p.y,5))continue
          cost+=p.r>3?86:6
          if(cost>=score)break
        }
      }else if(points.some(p=>containsPoint(box,p.x,p.y,5)))cost+=80
      if(cost<score){score=cost;best={...box,leader}}
    }
    if(score<=gap)break
  }
  if(best)return best
  // In a dense cluster a straight connector may be impossible. Keep
  // the marker ring and use the nearest open space without a line.
  for(let y=top;y+height<=bottom;y+=height/2){
    for(let x=left;x+width<=right;x+=width/4){
      const box={x,y,width,height}
      const distance=Math.hypot(x+width/2-point.x,y+height/2-point.y)
      if(distance>=score||containsPoint(box,point.x,point.y,12))continue
      if(!labelFits(box,placed))continue
      score=distance;best=box
    }
  }
  return best
}

// In the story the browser owns vertical scroll and page magnification.
// Both render layers use the same threshold before changing the camera.
function storyCanvas(canvas){return !!canvas.closest?.('.stage')}
// The static paint layer can extend behind the story. Keep all projections,
// pins and pointer coordinates relative to the original interactive canvas.
function mountScenery(canvas,layer){
  if(!storyCanvas(canvas))return
  layer.className='scenery'
  layer.setAttribute('aria-hidden','true')
  canvas.parentElement.prepend(layer)
}
function surfaceFrame(layer,w,h){
  const wide=!!layer.clientWidth
  const width=wide?layer.clientWidth:w,height=wide?layer.clientHeight:h
  return {wide,width,height,x:w-width,y:wide?layer.offsetTop:0}
}
function sizeSurface(surface,ratio,{width,height,x=0,y=0}){
  surface.width=Math.round(width*ratio);surface.height=Math.round(height*ratio)
  surface.getContext('2d').setTransform(ratio,0,0,ratio,-x*ratio,-y*ratio)
}
function globeRadius(width,height){return Math.min(width*.443,height*.433)}
// Travel in log scale and inverse distance. A selected point moves
// monotonically on screen and the reverse flight retraces the same path.
// The angular delta always takes the nearer side of the date line.
function cameraBetween(from,to,u){
  if(u<=0)return {...from}
  if(u>=1)return {...to}
  const ratio=from.z/to.z,z=from.z/ratio**u
  const t=Math.abs(1-ratio)<1e-6?u:(1-from.z/z)/(1-ratio)
  const dx=((to.x-from.x)%360+540)%360-180
  return {x:from.x+dx*t,y:from.y+(to.y-from.y)*t,z}
}
// All angles, labels and hit tests use the same local coordinates. Interpolate
// to the country's viewport before the coastline layer begins to appear.
function globeFrame(w,h,region,t,scene=0){
  const left=w-region.width,top=region.top
  const r=globeRadius(w,h)
  if(region.horizon){
    const wide=left>0&&region.top===0
    // Keep an arc on the skyline. Moving the whole sphere down lets the
    // ground reach both edges without hiding the horizon behind the title.
    const mix=(a,b,u)=>a+(b-a)*u
    const channel=keys=>{
      const i=Math.min(Math.floor(scene),keys.length-2)
      const f=Math.min(1,scene-i)
      return mix(keys[i],keys[i+1],f*f*(3-2*f))
    }
    const size=wide?Math.min(h*1.26,Math.max(h*.64,w*.535)):Math.min(w*.57,h*.99)
    const startRadius=size*channel([1,1.3,1.08,1.2,1.2,1.2,1.2,1])
    const edge=wide?channel([.265,.105,.17,.13,.13,.13,.13,.265]):.075
    const x=wide?w*channel([.52,.645,.55,.65,.65,.65,.65,.52]):w/2
    const y=edge*h+startRadius
    const safe=wide?Math.min(w*.49,720):left
    return {x:mix(x,(w+left)/2,t),y:mix(y,top+region.height/2,t),
      radius:startRadius*(globeRadius(region.width,region.height)/startRadius)**t,
      left,safe,top:wide?Math.min(h*.11,105):top,bottom:wide?h-90:top+region.height,
      startRadius,pitch:Math.asin(Math.max(-.8,Math.min(.86,(y-h*.56)/startRadius)))*180/Math.PI}
  }
  // Pull up from a low horizon on the existing side of the hero.
  // Never apply story camera offsets to the explorer or poster renderer.
  const dawn=region.story&&scene<1?1-scene*scene*(3-2*scene):0
  const wideRadius=r*(1+.37*dawn)
  return {x:w/2+left*t/2,y:h/2+(top+(region.height-h)/2)*t+h*.22*dawn,
    radius:wideRadius+(globeRadius(region.width,region.height)-wideRadius)*t,left,top,bottom:top+region.height}
}
// Decide the gesture owner only after enough movement to distinguish a tap from a
// drag. A vertical swipe on the story must still move the page.
function beginMapDrag(canvas,ev,start){
  const dx=ev.clientX-start.x,dy=ev.clientY-start.y
  const touch=ev.pointerType==='touch'&&storyCanvas(canvas)
  if(Math.hypot(dx,dy)<(touch?9:5))return false
  if(touch&&Math.abs(dx)<=Math.abs(dy))return false
  if(storyCanvas(canvas))canvas.dispatchEvent(new Event('mapgesture'))
  return true
}

// Two fingers take over from a drag, without triggering a tap on release.
function mapPinch(canvas,zoom,cancel){
  const touches=new Map()
  let gap=0,mid
  function update(ev){
    if(ev.pointerType!=='touch'||storyCanvas(canvas))return
    touches.set(ev.pointerId,[ev.offsetX,ev.offsetY])
    if(touches.size<2)return
    cancel()
    ev.stopImmediatePropagation()
    const [[x,y],[u,v]]=touches.values()
    const distance=Math.hypot(u-x,v-y)
    const next=[(x+u)/2,(y+v)/2]
    if(gap>5&&distance>5)zoom(distance/gap,...mid,next[0]-mid[0],next[1]-mid[1])
    mid=next
    gap=distance
  }
  canvas.addEventListener('pointerdown',ev=>{
    if(ev.pointerType==='touch'&&!storyCanvas(canvas))canvas.setPointerCapture(ev.pointerId)
    update(ev)
  },true)
  canvas.addEventListener('pointermove',ev=>{if(touches.has(ev.pointerId))update(ev)},true)
  for(const name of ['pointerup','pointercancel','lostpointercapture'])canvas.addEventListener(name,ev=>{
    touches.delete(ev.pointerId)
    if(touches.size<2)gap=0
  },true)
  return ()=>touches.size>=2
}

// Snap the dimensions and the baseline in the local label bitmap. A moving
// bitmap can still travel a fraction of a pixel per frame. Odd-width strokes
// need a half-pixel offset when painting directly onto a static canvas.
function labelGrid(scale){
  const stroke=Math.max(1,Math.round(scale))
  const phase=stroke%2*.5
  const snap=n=>(Math.round(n*scale-phase)+phase)/scale
  const span=n=>Math.round(n*scale)/scale
  return {scale,stroke:stroke/scale,snap,span}
}

// The browser and the poster renderer each build this immutable geometry
// once. Brightness stays attached to the same point during a camera change.
let globeGeometry
function globeVector([y,x,l]){
  const deg=Math.PI/180
  y*=deg;x*=deg
  return [Math.cos(y)*Math.sin(x),Math.sin(y),Math.cos(y)*Math.cos(x),l]
}
function prepareGlobeGeometry(){
  const grid=[]
  for(let i=0;i<2;i++)for(let j=-180;j<180;j+=15){
    if(i&&Math.abs(j)>=90)continue
    const points=[]
    for(let k=i?-180:-90;k<=(i?180:90);k+=3)points.push(globeVector(i?[j,k]:[k,j]))
    grid.push(points)
  }
  let seed=5
  const land=MapEngine.land.map(row=>{
    const v=globeVector(row)
    seed=seed*16807%2147483647
    v.push(seed/2147483647)
    return v
  })
  return {grid,land}
}

// Canvas text metrics are independent of camera position. Cache them by
// font and text until the font loads or a long browsing session fills it.
function mapTextWidths(ctx){
  const cache=new Map()
  function width(font,text){
    const key=font+'\n'+text
    let value=cache.get(key)
    if(value===undefined){
      if(cache.size>=1024)cache.clear()
      ctx.font=font
      value=ctx.measureText(text).width
      cache.set(key,value)
    }
    return value
  }
  width.clear=()=>cache.clear()
  return width
}
const mapNumber=new Intl.NumberFormat('en-US').format
// Degrees of eastward camera movement per second, including the horizon.
const storyOrbitRate=1.5

/* Orthographic view of the regional Natural Earth rings. Country marks are
   aggregate counts. Neither the land texture nor the arcs denote job sites. */
// One camera drives two paint layers. Geometry and lighting change with the camera.
// Pulses, labels and moving signals can refresh independently. Still mode also runs
// inside the server poster renderer without a browser event loop.
function makeEarth(canvas, select, still=false) {
  const tau=Math.PI*2, deg=tau/360, clamp=(n,a,b)=>Math.max(a,Math.min(b,n))
  const ctx=canvas.getContext('2d')
  const textWidth=mapTextWidths(ctx)
  const base=document.createElement('canvas')
  if(!still)mountScenery(canvas,base)
  const b=base.getContext('2d')
  let gridForLabels=labelGrid(1)
  let opening,background,region,frameView,returning=false,alignment=0,scene=0,spark=0
  const motion=matchMedia('(prefers-reduced-motion: reduce)')
  let w,h,r,cx,cy,dpr,dirty=true,suspended=false,paused=still||motion.matches
  let lon=-19,lat=25,zoom=1,goal=null,active='',over='',press=null
  // Keep the CSS breakpoint in sync across rotation and split view. A
  // fresh innerWidth after every chip, sheet or camera style write can
  // force a synchronous layout. The live atlas owns one listener, while
  // the shortlist and poster canvases never subscribe.
  const compact=still?null:matchMedia('(max-width:999px)')
  let narrow=compact?.matches
  compact?.addEventListener?.('change',()=>{narrow=compact.matches})
  const flat=()=>!still&&narrow&&document.body.classList.contains('exploring')
  const defaultWorld={x:4,y:18,z:1.75,auto:true}
  let world,coasts,loadingCoasts,worldPose=defaultWorld,worldBridge,unfold,coastFailure=0
  // The regional renderer shares this promise. The opening scene never
  // downloads an extra geometry file just to prepare for a possible hover.
  function loadCoasts(){
    // A disconnected laptop can recover without reloading. Never turn a
    // failed request into a network request on every animation frame.
    if(coasts||loadingCoasts||coastFailure>Date.now())return
    loadingCoasts=cityShapes().then(data=>{
      coasts=data
      if(flat())dirty=true
      start()
    }).catch(()=>{loadingCoasts=null;coastFailure=Date.now()+30000})
  }
  let pointed='',tint=null,savedMarks
  function marketArea(projection,dt,alpha){
    const code=labels&&!press&&alpha>0&&(over||pointed)
    if(!code&&!tint)return
    if(!coasts){if(code)loadCoasts();return}
    if(code&&code!==tint?.code)tint={code,parts:coasts.filter(s=>marketForRing(s)===code),strength:0}
    const target=code?1:0
    const speed=paused||motion.matches?1:Math.min(1,dt/(target ? .14 : .11))
    tint.strength+=Math.sign(target-tint.strength)*Math.min(speed,Math.abs(target-tint.strength))
    if(tint.strength!==target)start()
    if(!target&&!tint.strength){tint=null;return}
    paintMarketArea(ctx,tint.parts,projection,world,r,cx,cy,tint.strength*alpha)
  }
  function moveWorld(pose){
    if(unfold)unfold=worldBridge=null
    worldPose=pose;goal=null;dirty=true;over='';start()
  }
  function flatCamera(width=w,height=h){
    if(unfold&&worldBridge){
      const {x,y,z}=worldBridge
      return {x,y,z:z*globeRadius(w,h)/globeRadius(width,height)}
    }
    return worldCamera(width,height,worldPose)
  }
  // The small-screen explorer uses a flat world camera. Translate pointer
  // coordinates through the same projection used to place the country marks.
  function paintWorld(){
    loadCoasts()
    world=worldViewport(w,h,worldPose,worldBridge)
    r=Math.min(w,h)*.8
    project={at:world.at,inverse:world.inverse}
    b.clearRect(0,0,w,h)
    drawWorld(b,world,coasts,active)
    dots=marks.map(o=>{
      const [x,y,z]=world.at(o.lon,o.lat)
      return {...o,x,y,z,s:clamp(1.2+Math.log10(o.n)*.53,1.3,4.6)}
    }).filter(p=>p.x>1&&p.y>1&&p.x<w-1&&p.y<h-1)
    // Keep individual markers readable in dense regions. Additive blending
    // turns overlapping halos into one white patch at world scale.
    for(const {x,y,s,n} of dots)if(n>800)glow(b,x,y,s*2.7,'#ff963e59')
    for(let i=dots.length-1;i>=0;i--){
      const {x,y,s,n}=dots[i]
      const radius=s*Math.min(.86,.43+world.unit*.065)
      circle(b,x,y,radius+.8,'#24190d')
      circle(b,x,y,radius,n>10000?'#fff5cf':n>800?'#ffc378':'#e59e47')
    }
    hot=[]
  }
  let preview='',marks=[],dots=[],routes=[],hot=[],clock=0,frame,prev=0,visible=true
  const {land,grid}=globeGeometry??=prepareGlobeGeometry()
  // Illustrative routes. The camera must never determine the endpoints,
  // flight phase or altitude. Sample a lifted great circle in world space.
  const links=[
    'US-GB','CA-FR','IE-MX','BR-ES','US-BR','CO-PT','DE-CA','AR-MX',
    'ZA-GB','IT-BR','EG-ES','NG-FR','ZA-AE','KE-DE','MA-SE','TR-GB',
    'DE-IN','GB-AE','SG-EG','IN-ZA','SA-TH','IN-JP','CN-AE','SG-KR',
    'AU-IN','JP-AU','ID-NZ','PH-AU','CN-ID','TH-JP','TW-IN','NZ-SG',
    'JP-US','CA-KR','AU-US','NZ-CL','MX-JP','CA-PH','CL-CA','PE-US'
  ]
  const steps=64
  // Construct the raised arcs in sphere coordinates once for a set of hubs.
  // Interpolating on the sphere keeps routes continuous across the date line.
  function buildRoutes(){
    const hubs=new Map(marks.filter(p=>p.n>=20).map(p=>[p.code,p.v]))
    routes=[]
    links.forEach((key,i)=>{
      const [u,v]=key.split('-').map(code=>hubs.get(code))
      if(!u||!v)return
      const angle=Math.acos(clamp(u[0]*v[0]+u[1]*v[1]+u[2]*v[2],-1,1))
      const height=Math.min(.21,angle*.125)
      const path=Array.from({length:steps+1},(_,j)=>{
        const t=j/steps,lift=(1+height*Math.sin(Math.PI*t))/Math.sin(angle)
        const from=lift*Math.sin((1-t)*angle),to=lift*Math.sin(t*angle)
        return [u[0]*from+v[0]*to,u[1]*from+v[1]*to,u[2]*from+v[2]*to]
      })
      routes.push({path,phase:i*.381,speed:.095+(i%11)*.008})
    })
  }
  let cue
  let project,controlled=false,covered=false,detail=0,light=1,labels=true,pins=[],focusPlace,animateSearch
  // Compose the story pose before either canvas draws. Returning the previous frame
  // avoids invalidating the terrain on an unchanged scroll sample.
  // The fourth argument is chapter progress, consumed by the cinematic wrapper.
  // The classic renderer accepts the same call without interpreting it as a pose.
  function compose(t,s=0,sharing=0,progress=s,handoff){
    if(!region)return
    if(frameView&&!returning&&!handoff&&alignment===t&&scene===s&&sharing===spark)return frameView
    alignment=t;scene=s;spark=sharing
    frameView=globeFrame(w,h,region,t,s)
    if(spark>.24&&spark<2.76){
      const orbit=!!opening&&region.story
      const lens=orbit?opening.sharing?.lens?.():1
      frameView=neighborhoodFrame(frameView,w,spark,orbit,lens)
    }
    // Both layers and all story overlays read this one centre. Discard
    // the interpolated frame at the end so static scenes are cached again.
    returning=!!handoff
    if(handoff){
      frameView.x=handoff.x+(frameView.x-handoff.x)*handoff.u
      frameView.y=handoff.y+(frameView.y-handoff.y)*handoff.u
    }
    cx=frameView.x;cy=frameView.y;dirty=true
    start()
    return frameView
  }
  function size(){
    const width=still?canvas.width:canvas.clientWidth,height=still?canvas.height:canvas.clientHeight
    if(!width||!height)return
    resetNames()
    w=width;h=height
    dpr=still?1:Math.min(devicePixelRatio||1,w<550?1.6:1.75)
    background=surfaceFrame(base,w,h)
    const expanded=background.wide&&canvas.offsetLeft<0
    if(expanded)background.y-=canvas.offsetTop
    region=expanded?{width:canvas.parentElement.clientWidth,height:canvas.parentElement.clientHeight,top:-canvas.offsetTop}:
      {width,height,top:0}
    region.story=!still&&!!canvas.closest?.('.stage')
    region.horizon=!still&&!!canvas.closest?.('.horizon .stage')
    if(opening)dpr=Math.min(dpr,Math.max(1,Math.sqrt(2300000/(w*h))))
    if(region.horizon)dpr=Math.min(dpr,Math.max(1,Math.sqrt(3600000/(w*h))))
    gridForLabels=labelGrid(dpr)
    sizeSurface(canvas,dpr,{width,height})
    sizeSurface(base,dpr,background)
    frameView=null
    compose(alignment,scene,spark)
  }
  function circle(g,x,y,r,color){
    g.beginPath();g.arc(x,y,r,0,tau);g.fillStyle=color;g.fill()
  }
  function glow(g,x,y,r,color){
    const l=g.createRadialGradient(x,y,0,x,y,r)
    l.addColorStop(0,color);l.addColorStop(1,'rgba(248,143,45,0)')
    g.fillStyle=l;g.fillRect(x-r,y-r,r*2,r*2)
  }
  function line(g,points,color,width=1){
    g.strokeStyle=color;g.lineWidth=width;g.beginPath()
    for(const [x,y] of points)g.lineTo(x,y)
    g.stroke()
  }
  function ring(g,x,y,r,color,width=1){
    g.beginPath();g.arc(x,y,r,0,tau);g.lineWidth=width;g.strokeStyle=color;g.stroke()
  }
  function pulseRim(amount){
    // Confine the fade to the atmosphere. Stroke only the annulus so a
    // search never needs to repaint or dim the land underneath it.
    const width=clamp(r*.055,8,26)
    const band=ctx.createRadialGradient(cx,cy,r-1,cx,cy,r+width)
    const lit=amount>0
    band.addColorStop(0,lit?'#ffcd8680':'#100b06')
    band.addColorStop(.24,lit?'#ffad4738':'#100b0699')
    band.addColorStop(1,lit?'#ffad4700':'#100b0600')
    ctx.save()
    ctx.globalAlpha=Math.abs(amount)
    if(lit)ctx.globalCompositeOperation='lighter'
    ring(ctx,cx,cy,r+(width-1)/2,band,width+1)
    if(lit){
      ring(ctx,cx,cy,r,'#ffe7bba6',1.25)
      glow(ctx,cx+r*.654,cy-r*.7565,width*2.7,'#ffb75391')
    }
    ctx.restore()
  }
  // Paint these small overlapping lights into a bounded atlas instead of
  // allocating two new radial gradients per city every camera frame. The
  // pin itself still uses the precise projected radius and coordinates.
  let glowAtlas
  function marketGlow(){
    const atlas=document.createElement('canvas')
    atlas.width=12*64;atlas.height=64
    const paint=atlas.getContext('2d')
    paint.globalCompositeOperation='lighter'
    for(let i=0;i<12;i++){
      const x=32+i*64
      glow(paint,x,32,31,'rgba(255,147,36,'+(.07+(1+i*.42)*.045)+')')
      glow(paint,x,32,31*2.7/5.7,'rgba(255,179,73,.50)')
    }
    return atlas
  }
  function drawMarkets(g,opacity,reach,points=dots){
    const stamp=still?null:glowAtlas??=marketGlow()
    g.globalCompositeOperation='lighter'
    for(let i=0;i<points.length;i++){
      const p=points[points.length-1-i]
      g.globalAlpha=opacity*(reach?clamp(1+reach(p.v)*5,0,1):clamp(light*2-i/points.length,0,1))
      const {x,y,s,n}=p
      if(stamp){
        const index=Math.max(0,Math.min(11,Math.round((s-1)/.42)))
        const radius=s*5.7*32/31
        g.drawImage(stamp,index*64,0,64,64,x-radius,y-radius,radius*2,radius*2)
      }else{
        glow(g,x,y,s*5.7,'rgba(255,147,36,'+(.07+s*.045)+')')
        glow(g,x,y,s*2.7,'rgba(255,179,73,.50)')
      }
      circle(g,x,y,s*.71,n>900?'#fff5cf':'#f9b350')
      if(n>5000)ring(g,x,y,s*1.88,'#ffcc7c80',.75)
    }
  }
  // Refresh the cached terrain only when geometry or lighting is dirty. Drawing the
  // transient layer must not regenerate the land mesh.
  function paint(){
    dirty=false
    if(flat()){
      animateSearch=null
      paintWorld()
      return
    }
    world=null
    r=frameView.radius*zoom
    project=globeProjection(lon,lat,r,cx,cy)
    b.clearRect(background.x,background.y,background.width,background.height)
    animateSearch=null
    const near=frameView.neighborhood
    const origin=focusPlace&&project.at(focusPlace.lon,focusPlace.lat)
    const local=near?.amount&&origin&&origin[2]>0
    if(local&&near.amount===1){
      dots=[];hot=[]
    }else{
      const layer=paintSphere(b,project,cx,cy,r,background,w,h,origin)
      dots=layer.points
      hot=layer.arcs
    }
    if(local){
      const sharing=opening?.sharing
      const layer=sharing?.position(frameView,project,focusPlace)
      animateSearch=paintNeighborhood(b,frameView,origin,background,layer,
        layer&&(()=>sharing.land(b,layer,frameView,project,r,cx,cy)))
    }
  }
  // The closing camera can project the very same sky and market markers
  // into its taller viewport without touching pointer or explorer state.
  function paintSphere(b,project,cx,cy,r,background,w,h,origin,flight){
    const tracks=flight?.tracks??1
    // Slender orbital tracks, tilted independently of the latitude lines.
    b.save();b.globalAlpha=tracks;b.translate(cx,cy)
    for(const [ratio,angle,alpha] of [[1.055,-.29,.21],[1.087,-.29,.08],[1.19,-.49,.14]]){
      b.beginPath();b.ellipse(0,0,r*ratio,r*(ratio>1.1?.71:1.04),angle,0,tau)
      b.strokeStyle='rgba(236,191,126,'+alpha+')';b.lineWidth=.85;b.stroke()
    }
    b.restore()
    const rim=b.createRadialGradient(cx,cy,r*.78,cx,cy,r*1.14)
    for(const [p,v] of [[0,0],[.54,.07],[.608,.4],[.63,.19],[.77,.035],[1,0]])rim.addColorStop(p,'rgba(250,156,61,'+v+')')
    b.globalAlpha=tracks
    circle(b,cx,cy,r*1.14,rim)
    const sunX=cx+r*(flight?.sunX??.654),sunY=cy-r*(flight?.sunY??.7565)
    glow(b,sunX,sunY,r*.43,'rgba(255,160,63,.38)')
    b.globalAlpha=1
    const ocean=b.createRadialGradient(cx-r*.26,cy+r*.33,r*.12,cx,cy,r)
    ocean.addColorStop(0,'#090909');ocean.addColorStop(.76,'#130f0a');ocean.addColorStop(.955,'#24190f');ocean.addColorStop(1,'#674021')
    circle(b,cx,cy,r,ocean)
    b.save();b.beginPath();b.arc(cx,cy,r,0,tau);b.clip()
    b.globalAlpha=tracks
    // Clip each grid line at the limb. A path must never join two visible
    // segments through the far side of the Earth.
    const scratch=[]
    const point=project.into?pt=>project.into(pt,scratch):project
    b.strokeStyle='#ffdea018';b.lineWidth=.65
    for(const segment of grid){
      let drawing=false
      for(const pt of segment){
        const p=point(pt)
        if(p[2]>=0){
          if(!drawing){b.beginPath();drawing=true}
          b.lineTo(p[0],p[1])
        }else if(drawing){b.stroke();drawing=false}
      }
      if(drawing)b.stroke()
    }
    // Continue the local spark across the sphere, independent of how the
    // viewer rotates it. Chord distance on the unit globe ranges from 0 to 2.
    const spreading=origin&&spark>2.22&&spark<2.76
    const wave=spreading?opening?.sharingFront?.(spark,frameView):null
    // The local search starts on the actual city. As the planet turns,
    // bring the wave pole onto the optical axis so it meets the whole
    // horizon at once. Follow the short arc across the date line.
    const centering=wave?.center??0
    const source=spreading?globeVector([
      focusPlace.lat+(lat-focusPlace.lat)*centering,
      focusPlace.lon+(((lon-focusPlace.lon)%360+540)%360-180)*centering
    ]):null
    const front=wave?.chord??2.28*clamp((spark-2.22)/.54,0,1)**1.65
    const radiance=spark>2.3?Math.min(1,(spark-2.3)*4,Math.max(0,(2.8-spark)*5)):0
    const reach=pt=>front-Math.hypot(pt[0]-source[0],pt[1]-source[1],pt[2]-source[2])
    const scale=Math.max(.56,r*(region.horizon?.0034:.0049))
    // Group the dim, small dots into a few paths. The original points
    // and radii never change. Waves, brighter lights and close-ups retain
    // their individual opacity. Keep fallback canvases and posters exact.
    const buckets=!still&&scale<3.75&&typeof Path2D==='function'?[]:null
    let ink
    for(const pt of land){
      const variation=pt[4]
      const p=point(pt),x=p[0],y=p[1],z=p[2]
      if(z<=0||x<background.x-20||x>w+20||y<background.y-20||y>background.y+background.height+20)continue
      const light=pt[3], size=scale*(.42+.64*Math.sqrt(z))
      const distance=source?reach(pt):1
      const flash=Math.max(0,1-Math.abs(distance)*8)
      const shine=distance>0?radiance*light*variation:0
      const opacity=(.16+light*.43+variation*.24)*clamp(1+distance*4,.35,1)
      if(buckets&&!flash&&!shine&&light<=.5){
        const index=Math.round(opacity*32)
        const path=buckets[index]??=new Path2D()
        path.moveTo(x+size,y)
        path.arc(x,y,size,0,tau)
        continue
      }
      b.globalAlpha=opacity
      const color=flash>.45||shine>.34?'#fff5cd':light>.52?'#ffcd85':'#bc9156'
      if(color!==ink)b.fillStyle=ink=color
      b.beginPath();b.arc(x,y,size,0,tau);b.fill()
      if(light>.5||flash>0){ink=null;b.globalAlpha=.16+.3*flash;circle(b,x,y,size*2,'#eeaa47')}
      if(flash>.1&&variation>.68)glow(b,x,y,Math.min(50,size*6),'#ffb34e')
      if(shine>.19){
        ink=null
        b.globalAlpha=shine*.78
        glow(b,x,y,Math.min(34,size*5.5),'#ffb053')
        if(shine>.43)ring(b,x,y,size*2.7,'#ffd895',1)
      }
    }
    if(buckets){
      b.fillStyle='#bc9156'
      buckets.forEach((path,index)=>{b.globalAlpha=index/32;b.fill(path)})
    }
    b.globalAlpha=1
    const points=marks.map(o=>{
      const [x,y,z]=project(o.v)
      return {...o,x,y,z,s:clamp((1.3+Math.log10(o.n)*.63)*Math.min(1,r/285),1,5.6)}
    }).filter(p=>p.z>.045&&p.x>1&&p.y>1&&p.x<w-1&&p.y<h-1)
    if(cue?.results==null)drawMarkets(b,1,source?reach:null,points)
    b.restore()
    b.globalAlpha=tracks
    const edge=b.createLinearGradient(cx-r,cy+r,cx+r,cy-r)
    edge.addColorStop(0,'#4e3922');edge.addColorStop(.63,'#e29a42');edge.addColorStop(.87,'#fff2bb');edge.addColorStop(1,'#fff')
    ring(b,cx,cy,r,edge,1.25)
    b.globalCompositeOperation='lighter'
    glow(b,sunX,sunY,r*.14,'rgba(255,150,41,.65)')
    glow(b,sunX,sunY,r*.037,'#fff1c5')
    b.globalCompositeOperation='source-over'
    b.globalAlpha=1
    // Both endpoints on the front hemisphere imply the whole short arc
    // faces the viewer. Fade the track and its light together at the limb.
    const arcs=[]
    for(const {path,phase,speed} of routes){
      const depth=Math.min(project(path[0])[2],project(path[steps])[2])
      if(depth<=0)continue
      const t=clamp(depth/.25,0,1),alpha=t*t*(3-2*t)*light
      const points=path.map(project)
      if(cue?.results==null){
        b.globalAlpha=alpha
        line(b,points,'#ffce845e',.85)
      }
      arcs.push({points,alpha,phase,speed})
    }
    b.globalAlpha=1
    return {points,arcs}
  }
  function paintOrbit(g,projection,x,y,radius,width,height,flight){
    const layer=paintSphere(g,projection,x,y,radius,{x:0,y:0,height},width,height,null,flight)
    drawSignals(g,layer.arcs,layer.points,1)
  }
  // Remember candidate positions across frames. Trial placements use the same
  // collision checks as the regional renderer.
  function placeLabel(p,previous,temporary=false,anchored=false){
    const left=p.x<cx, side=left?-1:1, small=w<520
    const x=p.x,y=p.y,amount=world&&small&&p.n>=10000?Math.round(p.n/1000)+'k':mapNumber(p.n)
    const name=(small&&p.name.length>(world?14:10))||p.name.length>21?p.code:p.name
    const icon=small?12:16
    const tw=textWidth('500 '+(small?11:13)+'px Inter, sans-serif',name)+icon+6
    const {snap,span}=gridForLabels
    const width=span(tw+textWidth((small?'10':'12')+'px Mono, monospace',amount)+29)
    const H=span(world?34:small?26:32)
    const safe=frameView.safe??frameView.left
    const bounds={left:safe+6,right:w-(world?6:small?20:44),top:frameView.top+4,bottom:frameView.bottom-4}
    const metrics={p,name,amount,small,icon,tw}
    if(temporary){
      const box=hoverBox(p,width,H,bounds,boxes,dots)
      if(!box)return
      box.x=snap(box.x);box.y=snap(box.y)
      box.leader=labelLeader(x,y,box,7,boxes)
      return labelFits(box,boxes,box.leader)?{...box,...metrics}:undefined
    }
    if(x<safe-80||y<frameView.top||y>frameView.bottom)return
    if(width>bounds.right-bounds.left||H>bounds.bottom-bounds.top)return
    const moving=opening&&region.story&&!still&&!world
    function candidate(X,Y,sx,sy,gap){
      const box={x:moving?X:snap(X),y:moving&&follow?Y:snap(Y),width,height:H,side:[sx,sy,gap],...metrics}
      if(moving&&X>bounds.left&&X+width<bounds.right)box.anchorX=X
      box.leader=labelLeader(x,y,box,7,boxes)
      if(!box.leader)return
      // New labels need breathing room. A held label may consume that
      // margin as perspective changes, but cannot cover a visible pin.
      const clearance=world?3:5
      if(!still&&dots.some(q=>containsPoint(box,q.x,q.y,anchored?Math.min(clearance,q.s+.5):clearance)))return
      return box
    }
    const follow=!anchored&&previous&&slowRotation()&&previous.width===width&&previous.height===H&&
      Math.hypot(previous.p.x-x,previous.p.y-y)<3
    if(anchored){
      // Follow the captured pose, never the rounded coordinates from the
      // last frame. The same rule works on a flat map and a rotating globe.
      const [sx,sy,gap=0]=previous.side
      const X=clamp(previous.x+(x-previous.p.x),bounds.left,bounds.right-width)
      const Y=clamp(previous.y+(y-previous.p.y),bounds.top,bounds.bottom-H)
      const fixed=candidate(X,Y,sx,sy,gap)
      if(fixed)return fixed
      // A clamped side can put the line just inside a rounded corner.
      // Give it a little clearance on the other axis, never flip sides.
      if(sy&&(X===bounds.left||X===bounds.right-width)){
        return candidate(X,clamp(Y+sy*3,bounds.top,bounds.bottom-H),sx,sy,gap)
      }
      if(sx&&(Y===bounds.top||Y===bounds.bottom-H)){
        return candidate(clamp(X+sx*3,bounds.left,bounds.right-width),Y,sx,sy,gap)
      }
      // A neighbouring dot can approach from any side of a turning
      // globe. Allow a small local adjustment before retiring the name.
      if(!world){
        for(const [dx,dy] of smallNudges){
          const near=candidate(clamp(X+dx,bounds.left,bounds.right-width),clamp(Y+dy,bounds.top,bounds.bottom-H),sx,sy,gap)
          if(near)return near
        }
      }
      return
    }
    const vert=y>cy?1:-1
    const sides=[[side,vert],[-side,vert],[side,-vert],[-side,-vert]]
    if(!still){
      sides.push([0,vert],[0,-vert],[side,0],[-side,0])
      sides.push(...sides.map(([sx,sy])=>[sx,sy,small?22:34]))
      if(world)sides.push([0,-1,48],[0,1,48],[side,-1,48],[-side,-1,48])
    }
    if(previous)sides.unshift(previous.side)
    for(const [sx,sy,gap=0] of sides){
      const X=clamp(x+sx*((small?13:24)+gap)-width*(1-sx)/2,bounds.left,bounds.right-width)
      const Y=clamp(y+sy*((small?23:37)+gap)-H/2,bounds.top,bounds.bottom-H)
      if(follow){
        // Flex the leader instead of rounding a slow vertical drift every
        // frame. On contact, try the next pixel up or down. Never teleport
        // a visible country to the opposite side of its marker.
        const slack=small?9:14
        const fixed=clamp(previous.y,Y-slack,Y+slack)
        const step=(Y>=fixed?1:-1)/dpr
        for(const y0 of [fixed,fixed+step,fixed-step]){
          if(Math.abs(y0-Y)>slack+1||Math.abs(y0-previous.y)>2)continue
          const box=candidate(X,clamp(y0,bounds.top,bounds.bottom-H),sx,sy,gap)
          if(box){
            // After the slack runs out the row follows the city again.
            // Interpolate this part of the track between terrain paints.
            if(y0===fixed&&fixed!==previous.y&&box.y===fixed)box.anchorY=fixed
            return box
          }
        }
        return
      }
      const box=candidate(X,Y,sx,sy,gap)
      if(box)return box
    }
  }
  function slowRotation(){
    // A scroll can stop on either side of the chapter anchor. Include
    // the whole interval over which the opening camera is rotating.
    return opening&&region.story&&!world&&!controlled&&!press&&!goal&&scene>0&&scene<1.75
  }
  // Paint an entire country tag in local coordinates. Inter and Mono
  // share a baseline, instead of rounding unrelated fractional offsets.
  function paintTag(g,box,highlight,X,Y){
    const {width,height:H,p,name,amount,small,icon,tw}=box
    const middle=Y+H/2
    const baseline=middle+(small?4:4.5)
    g.beginPath();g.roundRect(X,Y,width,H,7)
    g.fillStyle=highlight?'#35230f':'#100f0d';g.fill()
    g.strokeStyle=highlight?'#ffe9b7':'#6d512f';g.lineWidth=gridForLabels.stroke;g.stroke()
    drawFlag(g,p.code,X+9,middle,icon)
    g.textBaseline='alphabetic'
    g.font='500 '+(small?11:13)+'px Inter, sans-serif';g.fillStyle='#fffbf2'
    g.fillText(name,X+16+icon,baseline)
    g.font=(small?'10':'12')+'px Mono, monospace';g.fillStyle='#ffcb7a'
    g.fillText(amount,X+tw+19,baseline)
  }
  // Half-pixel translations soften small lettering. Sample each visible
  // tag twice on both axes to preserve stems and crossbars as it moves.
  // This leaves the much larger globe at its original resolution.
  const labelCache=new Map()
  let labelSource
  function makeLabel(box,highlight,inset){
    const tile=document.createElement('canvas')
    // Keep a transparent pixel around the stroke for fractional positions.
    tile.width=2*(Math.round((box.width+2*inset)*dpr)+2)
    tile.height=2*(Math.round((box.height+2*inset)*dpr)+2)
    labelSource??=document.createElement('canvas')
    labelSource.width=tile.width
    labelSource.height=tile.height
    const g=labelSource.getContext('2d')
    // Start half a sample early, then average adjacent samples once.
    // The total offset is exactly two samples (one output pixel). This
    // keeps narrow strokes from flashing as they cross a pixel boundary.
    g.setTransform(dpr*2,0,0,dpr*2,1.5,1.5)
    paintTag(g,box,highlight,inset,inset)
    const dst=tile.getContext('2d')
    dst.imageSmoothingQuality='medium'
    dst.drawImage(labelSource,.5,.5)
    return tile
  }
  function drawLabel(box,highlight){
    const {x:X,y:Y,width,height:H,leader,p,name,amount,icon}=box
    if(leader)line(ctx,[[p.x,p.y],[leader.x,leader.y]],highlight?'#fff7dd':'#edc7899e')
    if(!opening||!region.story||still||world)return paintTag(ctx,box,highlight,X,Y)
    const key=[p.code,name,amount,icon,dpr,width,H,highlight?1:0].join('|')
    let tile=labelCache.get(key)
    const inset=gridForLabels.stroke/2
    if(!tile){
      tile=makeLabel(box,highlight,inset)
      // Keep at most a few screens of labels, independent of catalogue size.
      if(labelCache.size>=36)labelCache.delete(labelCache.keys().next().value)
      labelCache.set(key,tile)
    }
    ctx.save()
    ctx.setTransform(1,0,0,1,0,0)
    ctx.imageSmoothingEnabled=true
    // The source is already filtered. Keep interpolation for subpixel
    // motion without applying a second reduction filter to the text.
    ctx.imageSmoothingQuality='low'
    ctx.drawImage(tile,(X-inset)*dpr-1,(Y-inset)*dpr-1,tile.width/2,tile.height/2)
    ctx.restore()
  }
  let boxes=[],layoutDots,tip,tipTarget
  const resting=new Map()
  // Capture the country labels, including their order, at the beginning
  // of a gesture. A country that clips or rotates behind the horizon can
  // then come back on the same side if the visitor reverses the motion.
  const smallNudges=[[0,-2],[0,2],[-2,0],[2,0],[0,-4],[0,4],[-4,0],[4,0]]
  let heldNames,refillTimer,pinching=()=>false
  function cancelRefill(){
    if(refillTimer!=null)clearTimeout(refillTimer)
    refillTimer=null
  }
  function resetNames(){
    cancelRefill()
    heldNames=null
  }
  function holdNames(){
    if(!labels||still||controlled)return
    cancelRefill()
    if(!heldNames&&boxes.length)heldNames={anchors:boxes}
    if(heldNames)heldNames.done=false
  }
  function refillNames(){
    if(!heldNames)return
    cancelRefill()
    refillTimer=setTimeout(()=>{
      refillTimer=null
      if(!heldNames||press?.drag||pinching()||goal)return
      heldNames.done=true
      layoutDots=null
      start()
    },150)
  }
  function layoutLabels(){
    const last=boxes
    boxes=[];layoutDots=dots;tip=tipTarget=null
    // Count only the map's usable area, excluding the story copy and controls.
    const safe=frameView.safe??frameView.left
    const area=Math.min(w-safe,2*r)*Math.min(frameView.bottom-frameView.top,2*r)
    const story=storyCanvas(canvas)
    const density=world?17500:w<520?13000:story?52000:36000
    const limit=still?3:Math.max(3,Math.floor(area/density))
    const spacing=world?39:still?r*.50:clamp(Math.min(w,h)*.095,46,story?100:82)
    const held=heldNames
    if(held){
      const live=new Map()
      for(const p of dots)live.set(p.code,p)
      for(const old of held.anchors){
        const p=live.get(old.p.code)
        if(!p||p.z<.18&&p.code!==active)continue
        const fixed=placeLabel(p,old,false,true)
        if(fixed){
          if(old.appeared!=null)fixed.appeared=old.appeared
          boxes.push(fixed)
        }
      }
      // A very long pan can expose an entirely different continent.
      // Refill there without waiting for the end of the drag.
      if(!held.done&&boxes.length>=Math.min(3,held.anchors.length))return
    }
    const previous=new Map(last.map(box=>[box.p.code,box]))
    const selected=dots.find(p=>p.code===active)
    const rotating=slowRotation()&&!paused
    if(!rotating)resting.clear()
    const priority=previous.size&&!world?[...dots.filter(p=>previous.has(p.code)),...dots.filter(p=>!previous.has(p.code))]:dots.slice()
    if(selected)priority.unshift(selected)
    for(const p of priority){
      if(boxes.length>=limit)break
      if(p.z<.18&&p!==selected)continue
      if(boxes.some(({p:q})=>Math.hypot(p.x-q.x,p.y-q.y)<spacing))continue
      const retry=resting.get(p.code)
      if(retry>clock)continue
      const old=previous.get(p.code)
      const box=placeLabel(p,old)
      if(box){
        if(held&&!paused)box.appeared=clock
        else if(rotating&&previous.size)box.appeared=old?old.appeared:clock
        boxes.push(box)
        if(retry!=null)resting.delete(p.code)
      }else if(rotating&&old){
        // A different side can be considered after a short gap.
        resting.set(p.code,clock+.32)
      }
    }
    if(held?.done)resetNames()
    else if(held&&boxes.length)held.anchors=boxes
  }
  function drawSignals(ctx,hot,dots,opacity){
    ctx.globalCompositeOperation='lighter'
    const stride=still?1:1+mapMotion.level
    for(const {points,alpha,phase,speed} of hot){
      if(!alpha)continue
      const t=(clock*speed+phase)%1
      const curve=u=>{
        const s=u*steps,i=Math.min(steps-1,Math.floor(s)),f=s-i
        const p=points[i],q=points[i+1]
        return [p[0]+(q[0]-p[0])*f,p[1]+(q[1]-p[1])*f]
      }
      ctx.globalAlpha=opacity*alpha*Math.min(1,t*20,(1-t)*20)
      const [x,y]=curve(t)
      // Reduce only the number of segments in the fading tail. Preserve
      // both endpoints, the speed of the signal and its apparent length.
      for(let j=0;j<12;j+=stride)line(ctx,[curve(Math.max(0,t-j*.006)),curve(Math.max(0,t-(j+stride)*.006))],'rgba(255,195,102,'+(.64-j*.052)+')',1.45)
      glow(ctx,x,y,7,'#ffb25d88');circle(ctx,x,y,1.6,'#ffe9b3')
    }
    ctx.globalAlpha=1
    ctx.globalCompositeOperation='source-over'
    ctx.globalAlpha=opacity
    for(const p of dots.slice(0,Math.floor((world?0:24)*light))){
      const t=(clock*.44+p.lat*.31+50)%1
      ring(ctx,p.x,p.y,5+t*18,'rgba(255,198,102,'+((1-t)*.58)+')',1)
    }
    ctx.globalAlpha=1
  }
  // Use elapsed seconds for the camera and pulse clock. Cap the first step after a
  // long pause and use the shortest longitude delta across ±180°.
  function render(now){
    frame=0
    if(!still&&!paused)mapMotion.sample(now)
    const elapsed=prev?Math.max(0,(now-prev)/1000):0
    const dt=Math.min(.05,elapsed)
    prev=now
    if(!paused)clock+=dt
    if(unfold&&!controlled){
      unfold.start??=now
      const u=paused||!flat()||motion.matches?1:Math.min(1,(now-unfold.start)/560)
      if(u===1)unfold=worldBridge=null
      else worldBridge=unfoldWorld(w,h,worldPose,unfold.radius,u)
      dirty=true
    }
    if(goal){
      const f=paused?1:1-Math.exp(-dt*6.6)
      const delta=((goal.lon-lon)%360+540)%360-180
      lon+=delta*f;lat+=(goal.lat-lat)*f;zoom+=(goal.zoom-zoom)*f;dirty=true
      if(paused||Math.abs(delta)+Math.abs(goal.lat-lat)+Math.abs(goal.zoom-zoom)*60<.08){
        goal=null
        refillNames()
      }
    }
    const orbit=opening&&region?.story&&!controlled
    let between
    if(orbit&&!press&&!paused&&!goal){
      // A slow paint should not slow the planet. Discard gaps from a
      // suspended tab, but account for dropped frames while scrolling.
      const angle=opening.advance(elapsed>.25?0:elapsed)
      if(angle){lon+=angle;dirty=true}
      else if(labels&&opening.substep&&slowRotation()){
        // Project just the handful of labels on intermediate display frames.
        // Leave the cached terrain and collision layout on their slower clock.
        between=globeProjection(lon+opening.substep,lat,r,cx,cy)
      }
    }
    if(dirty)paint()
    ctx.clearRect(0,0,w,h)
    const surface=cue?.surface??1
    if(!background.wide){
      ctx.globalAlpha=surface
      ctx.drawImage(base,0,0,w,h)
      ctx.globalAlpha=1
    }
    // During a role change the terrain stays on the static surface. Only
    // the outgoing or incoming results need to be drawn on this frame.
    if(cue?.halo)pulseRim(cue.halo)
    const results=cue?.results??1
    // Keep borders below the moving lights and every label. The hover
    // never invalidates cached terrain or the collision layout.
    if(!still)marketArea(between||project,dt,results*(cue?.ink??1)*Math.max(0,1-detail*3))
    if(cue?.results!=null&&results){
      ctx.save()
      ctx.beginPath();ctx.arc(cx,cy,r,0,tau);ctx.clip()
      drawMarkets(ctx,results)
      ctx.restore()
      for(const path of hot){
        ctx.globalAlpha=results*path.alpha
        line(ctx,path.points,'#ffce845e',.85)
      }
      ctx.globalAlpha=1
    }
    if(animateSearch)animateSearch(ctx,clock)
    drawSignals(ctx,hot,dots,surface*results)
    if(savedMarks&&!region.story&&!controlled){
      for(const p of dots)if(savedMarks.has(p.code))selectionRing(ctx,p.x,p.y,Math.max(9,p.s+5))
    }
    // City lights, rings and all travelling signals belong behind the tags.
    // The topmost layer also owns the hit boxes.
    for(const [index,pin] of pins.entries()){
      const [x,y,z]=project.at(pin.lon,pin.lat)
      if(z<=0)continue
      // Preserve catalogue order (strongest first) throughout the reveal.
      // Only repaint the moving layer while the geography is stationary.
      if(cue){
        const delay=.74*index/Math.max(1,pins.length-1)
        const t=clamp((cue.wave-delay)/.26,0,1)
        if(!t)continue
        ctx.globalAlpha=results*Math.min(1,t*4,z*5)
        if(t<1){
          glow(ctx,x,y,12+26*t,'rgba(255,176,62,'+(1-t)+')')
          ring(ctx,x,y,3+t*25,'rgba(255,231,173,'+(1-t)+')',1.5)
        }
      }
      if(pin.n&&region.story){
        const scale=Math.min(1,Math.log2(pin.n+1)/8)
        const pulse=(clock*(.35+.32*scale)+Math.abs(pin.lat))%1
        ctx.globalAlpha=Math.min(ctx.globalAlpha,z*5)
        glow(ctx,x,y,6+scale*12,'#ffb443b0')
        circle(ctx,x,y,1+scale*2,'#fff5d5')
        ring(ctx,x,y,3+pulse*(6+scale*12),'rgba(255,215,132,'+(1-pulse)*.82+')',1)
        ctx.globalAlpha=1
        continue
      }
      glow(ctx,x,y,23,'#ffd989da')
      circle(ctx,x,y,4,'#fff8e4')
      ring(ctx,x,y,9,'#ffdea2',1.5)
      ctx.globalAlpha=1
    }
    if(orbit&&scene<1&&project)opening.draw(project,w,h,ctx,paused||press?0:dt,!!press)
    const focus=dots.find(p=>p.code===(over||preview||active))
    ctx.globalAlpha=(cue?.ink??1)*Math.max(0,1-detail*3)*(paused?1:clamp((now-labelsAfter)/220,0,1))
    // The regional camera takes over input and fades these labels
    // completely at one third of the crossfade. Avoid computing an
    // invisible label layout on every subsequent zoom frame.
    if(labels&&!(controlled&&detail>=1/3)){
      // paint() replaces dots only when the geography changes. Pointer
      // movement can change ink and a single tooltip, never this layout.
      if(layoutDots!==dots)layoutLabels()
      if(focus)ring(ctx,focus.x,focus.y,12,'#fff2ca',1.6)
      const alpha=ctx.globalAlpha
      for(const box of boxes){
        if(between&&(box.anchorX!=null||box.anchorY!=null)){
          // Rebase each time, so 120 Hz displays never accumulate drift.
          const [x,y]=between(box.p.v)
          const nextX=box.anchorX==null?box.x:box.anchorX+(x-box.p.x)
          const nextY=box.anchorY==null?box.y:box.anchorY+(y-box.p.y)
          box.leader.x+=nextX-box.x
          box.leader.y+=nextY-box.y
          box.x=nextX
          box.y=nextY
        }
        const highlighted=box.p===focus||box.p.code===active
        if(!highlighted&&box.appeared!=null&&!paused){
          const reveal=clamp((clock-box.appeared)/.18,0,1)
          ctx.globalAlpha=alpha*reveal
          if(world&&reveal<1)start()
        }
        drawLabel(box,highlighted)
        ctx.globalAlpha=alpha
      }
      if(tipTarget!==focus){
        tipTarget=focus
        tip=focus&&!boxes.some(box=>box.p===focus)?placeLabel(focus,null,true):null
      }
      if(tip)drawLabel(tip,true)
    }else{
      if(heldNames)resetNames()
      boxes=[];layoutDots=tip=tipTarget=null
    }
    ctx.globalAlpha=1
    if((!world&&!paused&&!suspended&&(light>0||animateSearch))||goal||unfold)start()
  }
  // A visibility notification can precede the initial measurement. size()
  // schedules the first paint once a projection with a radius exists.
  function start(){if(frameView&&!covered&&!controlled&&!still&&!frame&&visible&&!document.hidden)frame=requestAnimationFrame(render)}
  // Picking must be a read of the visible frame. A hover should never change the
  // projection, selection or ranking used by the base labels.
  function at(x,y){
    if(storyCanvas(canvas)&&(!labels||cue?.outgoing))return null
    const box=boxes.find(v=>containsPoint(v,x,y))
    if(box)return box.p
    let best=null,dist=17
    for(const p of dots){const n=Math.hypot(x-p.x,y-p.y);if(n<dist){dist=n;best=p}}
    return best||(tip&&containsPoint(tip,x,y)?tip.p:null)
  }
  canvas.onpointerdown=ev=>{
    if(!ev.isPrimary||ev.button!==0)return
    if(unfold&&world)moveWorld(world.pose)
    const px=ev.offsetX,py=ev.offsetY
    press={x:ev.clientX,y:ev.clientY,lat,lon,world,px,py,hit:at(px,py),drag:false}
    canvas.setPointerCapture(ev.pointerId);goal=null
  }
  canvas.onpointermove=ev=>{
    if(!ev.isPrimary)return
    if(!press){
      const next=at(ev.offsetX,ev.offsetY)?.code||''
      if(over!==next){over=next;canvas.style.cursor=over?'pointer':'grab';start()}
      return
    }
    const dx=ev.clientX-press.x,dy=ev.clientY-press.y
    if(!press.drag){
      press.drag=beginMapDrag(canvas,ev,press)
      if(!press.drag)return
      holdNames()
    }
    if(press.world){moveWorld(press.world.change(dx,dy));return}
    lon=press.lon-dx/r*70;lat=clamp(press.lat+dy/r*70,-76,76)
    over='';dirty=true;start()
  }
  canvas.onpointerleave=()=>{over='';start()}
  canvas.onpointerup=ev=>{
    if(!press||!ev.isPrimary)return
    if(!press.drag&&press.world){
      const {px,py,world}=press
      const label=boxes.find(v=>containsPoint(v,px,py))
      const code=coasts&&countryAt(coasts,world.inverse(px,py))
      const land=code&&marks.find(p=>p.code===code)
      chooseTouchPoint(px,py,label?.p,dots,land,p=>select(p.code))
    }else if(!press.drag&&(press.hit||!storyCanvas(canvas)))select(press.hit?.code||'')
    over='';press=null;refillNames();start()
  }
  canvas.onpointercancel=()=>{press=null;refillNames();start()}
  canvas.onlostpointercapture=()=>{press=null;refillNames()}
  canvas.onkeydown=ev=>{
    if(ev.key==='+'||ev.key==='-'){ev.preventDefault();adjustZoom(ev.key==='+'?1.25:.8);return}
    if(ev.key==='Enter'){select(active);return}
    if(!ev.key.startsWith('Arrow'))return
    ev.preventDefault();goal=null
    holdNames();refillNames()
    if(world){
      moveWorld(world.change(ev.key==='ArrowRight'?-65:ev.key==='ArrowLeft'?65:0,
        ev.key==='ArrowUp'?55:ev.key==='ArrowDown'?-55:0))
      return
    }
    const step=frameView?.neighborhood?Math.min(1,globeRadius(w,h)/r):1
    lon+=step*(ev.key==='ArrowRight'?14:ev.key==='ArrowLeft'?-14:0)
    lat=clamp(lat+step*(ev.key==='ArrowUp'?10:ev.key==='ArrowDown'?-10:0),-76,76);dirty=true;start()
  }
  let intent,labelsAfter=-Infinity
  function adjustZoom(f,x=cx,y=cy,dx=0,dy=0){
    if(controlled||document.getElementById('explorer').hasAttribute('aria-busy'))return
    holdNames();refillNames()
    if(flat()){
      if(w&&h)moveWorld((unfold&&world||worldViewport(w,h,worldPose)).change(dx,dy,f,x,y))
      return
    }
    const target=clamp((goal?.zoom||zoom)*f,.78,3.8)
    const now=performance.now()
    // Keep the intended market under a wheel or pinch gesture as it grows.
    if(f<=1)intent=null
    else{
      if(!intent||now-intent.time>520||Math.hypot(x-intent.x,y-intent.y)>36){
        const nearest=at(x,y)||dots.reduce((p,q)=>Math.hypot(q.x-x,q.y-y)<Math.hypot(p.x-x,p.y-y)?q:p,{x:x+r*.13,y})
        intent={x,y,code:nearest.code}
      }
      intent.time=now
      if(target>1.65&&intent.code&&!storyCanvas(canvas)){select(intent.code);intent=null;return}
    }
    const shift=(1-zoom/target)/r/deg
    goal={lat:clamp(lat-(y-cy)*shift,-80,80),lon:lon+(x-cx)*shift/Math.max(.25,Math.cos(lat*deg)),zoom:target}
    start()
  }
  if(!still){
  document.fonts?.ready.then(()=>{textWidth.clear();labelCache.clear();layoutDots=null;start()})
  if(!flagSheet.width)flagSheet.addEventListener('load',()=>{labelCache.clear();start()},{once:true})
  pinching=mapPinch(canvas,adjustZoom,()=>{press=null})
  // Leave wheel input to native page scrolling while the story owns the canvas. The
  // dedicated explorer can translate a wheel gesture to zoom.
  canvas.addEventListener('wheel',ev=>{
    if(storyCanvas(canvas)||(!document.body.classList.contains('exploring')&&!ev.ctrlKey))return
    ev.preventDefault()
    adjustZoom(Math.exp(-clamp(ev.deltaY*(ev.ctrlKey?.009:.0025),-.45,.45)),ev.offsetX,ev.offsetY)
  },{passive:false})
  const observer=new ResizeObserver(size)
  observer.observe(canvas)
  if(base.isConnected)observer.observe(base)
  new IntersectionObserver(([entry])=>{visible=entry.isIntersecting;if(visible)start();else{cancelAnimationFrame(frame);frame=0}}).observe(canvas)
  document.addEventListener('visibilitychange',start)
  }
  // The opening deck and mobile controls are installed by deferred scripts.
  // Wait for their final geometry instead of measuring a provisional canvas,
  // repainting it, and immediately resizing it again before first paint.
  let preparing=!still&&document.body?.classList.contains('firstVisit')&&storyCanvas(canvas)
  if(preparing)window.addEventListener('DOMContentLoaded',()=>{
    preparing=false
    size()
  },{once:true})
  else size()
  return {
    paintOrbit,
    // Once the full-height projection covers the stage, only it needs
    // animation frames. Keep the explorer's observers and pose intact.
    cover(value){
      if(value===covered)return
      covered=value
      if(value){
        if(frame)cancelAnimationFrame(frame)
        frame=0
      }else{
        prev=0
        dirty=true
        start()
      }
    },
    advanceOrbit(dt){
      clock+=dt
      opening?.turnShared(dt*storyOrbitRate)
    },
    get opening(){return opening},
    refreshFrame(){frameView=null;compose(alignment,scene,spark)},
    set opening(value){opening=value;if(!preparing)size()},
    compose,
    flat,
    // Layout can switch from the split explorer to the full-width story
    // before ResizeObserver delivers its next notification.
    syncFrame(){
      if(canvas.clientWidth!==w||canvas.clientHeight!==h||storyCanvas(canvas)!==region?.story)size()
    },
    worldEntry(local){
      // On the horizon shot the globe's centre can be off screen. Retain
      // the actual patch of Earth under the centre of the visible map.
      const point=local?[local.x,local.y]:project?.inverse(w/2,h/2)
      return {...defaultWorld,x:point?.[0]??lon,y:point?.[1]??lat}
    },
    reset(){moveWorld({x:8,y:14,z:1})},
    worldPose:()=>({...worldPose}),
    flatCamera,
    restoreWorld(pose=defaultWorld,radius=0){
      if(!coasts)loadingCoasts=null
      moveWorld(pose)
      if(radius>0&&!paused&&!motion.matches&&!controlled)unfold={radius}
    },
    deferLabels(ms){labelsAfter=performance.now()+ms;start()},
    // Effects drawn in the story work in frame coordinates. Transitions
    // need the radius as seen by the user, including their own zoom.
    bounds(projected=false){
      if(!frameView)return null
      const rect=canvas.getBoundingClientRect()
      if(flat()){
        const view=flatCamera()
        return {x:rect.left+rect.width/2,y:rect.top+rect.height/2,radius:globeRadius(w,h)*view.z*rect.width/w}
      }
      return {x:rect.left+cx*rect.width/w,y:rect.top+cy*rect.height/h,
        radius:frameView.radius*(projected?zoom:1)*rect.width/w}
    },
    set(countries,code,center){
      intent=null
      resetNames()
      resting.clear()
      preview='';over='';pointed='';tint=null
      marks=countries.map(p=>({...p,v:globeVector([p.lat,p.lon])}));active=code
      buildRoutes()
      const p=marks.find(m=>m.code===code)
      if(flat()){
        goal=null
        if(center&&p)moveWorld({x:p.lon,y:p.lat,z:2})
      }else if(p&&center)goal={lon:p.lon,lat:p.lat,zoom:still?1:1.1}
      else if(center)goal={lon:-19,lat:25,zoom:1}
      dirty=true;if(still)render(0);else start()
    },
    focusMarket(p){
      if(flat()){moveWorld({x:p.lon,y:p.lat,z:1.8});return}
      if(paused){lon=p.lon;lat=p.lat;zoom=1;goal=null;dirty=true}
      else goal={lon:p.lon,lat:p.lat,zoom:1}
      start()
    },
    highlight(code,center=false){
      preview=code
      pointed=center?'':code
      const p=center&&marks.find(m=>m.code===code)
      if(p&&!paused&&!dots.some(d=>d.code===code&&d.z>.32)){
        if(flat())moveWorld({x:p.lon,y:p.lat,z:worldPose.z})
        else goal={lat:p.lat,lon:p.lon,zoom}
      }
      start()
    },
    snapshot:()=>flat()?{...worldPose,world:true}:{x:lon,y:lat,z:zoom},
    pose(p){
      if(flat()){moveWorld(p);return}
      if(p.world)p={...p,z:1}
      if(controlled||(!goal&&lon===p.x&&lat===p.y&&zoom===p.z))return
      lon=p.x;lat=p.y;zoom=p.z;goal=null;dirty=true;start()
    },
    locations(points){pins=points;start()},
    saved(ids){savedMarks=ids.size?ids:null;start()},
    lighting(amount=1,showLabels=true,points=[],place,sequence){
      if((cue?.results!=null)!==(sequence?.results!=null))dirty=true
      if(cue?.surface!==sequence?.surface)
        base.style.opacity=sequence&&sequence.surface<1&&background?.wide?String(sequence.surface):''
      cue=sequence
      if(light!==amount||place!==focusPlace)dirty=true
      focusPlace=place
      light=amount;labels=showLabels;pins=points;start()
    },
    zoom:adjustZoom,
    // Regional flights temporarily drive the globe clock and pose. Release returns
    // frame scheduling to the globe when the handoff is complete.
    camera(){
      if(!controlled){
        if(frame)cancelAnimationFrame(frame)
        frame=0;goal=null;press=null;controlled=true
        canvas.inert=true
      }
      return {x:lon,y:lat,z:zoom}
    },
    follow(x,y,z,opacity,now,offset){
      unfold=null
      if(flat()){
        detail=opacity
        canvas.style.visibility=base.style.visibility=opacity>=1?'hidden':''
        if(opacity<1){
          if(w!==canvas.clientWidth||h!==canvas.clientHeight)size()
          worldBridge={x,y,z,offset}
          dirty=true
          render(now)
        }
        return
      }
      if(lon!==x||lat!==y||zoom!==z||cy!==frameView.y+offset||detail>=1)dirty=true
      lon=x;lat=y;zoom=z;detail=opacity;goal=null
      if(opacity>=1){canvas.style.visibility=base.style.visibility='hidden';return}
      // The story's globe and city layers share a ResizeObserver-driven
      // viewport. Only the explorer can change layout in the same gesture.
      if(!region.story&&(w!==canvas.clientWidth||h!==canvas.clientHeight))size()
      cy=frameView.y+offset
      canvas.style.visibility=base.style.visibility=''
      render(now)
    },
    release(){
      if(!controlled)return
      unfold=worldBridge=null
      controlled=false;cy=frameView.y;detail=0;zoom=1;goal=null;dirty=true
      canvas.inert=false;canvas.style.visibility=base.style.visibility=''
      start()
    },
    suspend(v){suspended=v;if(!v){prev=0;start()}},
    pause(v){paused=v;start()}
  }
}
