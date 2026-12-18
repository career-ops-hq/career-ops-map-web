// Optional, same-origin layer. A missing road can only be a dotted ruler
// in Distance. It must never become an animated route or change the search.
function valid(ok){
  if(!ok)throw new Error('Invalid driving route data')
}

// RTE1 is the optional binary representation of one JSON road file.
// Restore the same integer arrays before applying the common topology,
// origin and time checks. The browser never has to decompress by hand.
export function readRoadFile(data){
  const bytes=new Uint8Array(data.buffer??data,data.byteOffset??0,data.byteLength)
  valid(bytes.length>0&&bytes.length<=8*1024*1024)
  if(bytes[0]!==82)return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes))
  valid(bytes[1]===84&&bytes[2]===69&&bytes[3]===49&&bytes[4]<=2)
  let pos=5
  const get=()=>{
    let n=0
    for(let k=0;k<35&&pos<bytes.length;k+=7){
      const v=bytes[pos++]
      n+=(v&127)*(1<<k)
      if(v<128)return n
    }
    throw Error('Invalid road integer')
  }
  const signed=n=>n&1?-(n+1)/2:n/2
  // Most changes are smaller than 120 units (about 130 m in latitude).
  // Prefixes 240..254 extend a change by one byte. 255 escapes to a
  // regular variable-length integer, including across the date line.
  const delta=()=>{
    const n=bytes[pos++]
    return signed(n<240?n:n===255?4080+get():240+(n-240)*256+bytes[pos++])
  }
  const arcs=[],trips=[],row={schema:1,origin:get(),arcs,trips}
  if(bytes[4]===1){
    valid(pos+12<=bytes.length)
    row.more=''
    for(let i=0;i<12;i++)row.more+=bytes[pos++].toString(16).padStart(2,'0')
  }else if(bytes[4]===2)row.offset=get()
  const count=get()
  valid(count<=20000)
  const ends=new Int32Array(count*2)
  let x=0,y=0,budget=1000000
  for(let i=0;i<count;i++){
    const header=get(),size=4+header-(header&1)
    valid((budget-=size)>=0&&size-2<=bytes.length-pos)
    if(header&1){
      const ref=get()
      valid(ref<=i)
      if(ref){
        x=ends[2*ref-2];y=ends[2*ref-1]
      }else{
        x+=signed(get());y+=signed(get())
      }
    }
    const a=new Array(size)
    a[0]=x;a[1]=y
    for(let j=2;j<size;j+=2){
      a[j]=delta();a[j+1]=delta()
      x+=a[j];y+=a[j+1]
    }
    valid(Math.abs(x)<=18000000&&Math.abs(y)<=9000000)
    ends[i*2]=x;ends[i*2+1]=y
    arcs.push(a)
  }
  const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength)
  const total=get()
  valid(total<=2000)
  let id=0
  for(let i=0;i<total;i++){
    id+=signed(get())
    const band=get(),path=[],trip=[id,band?band*5:null,path]
    if(!band){
      trip.push([view.getFloat64(pos,true),view.getFloat64(pos+8,true)])
      pos+=16
    }
    const steps=get()
    valid((budget-=steps)>=0&&steps<=bytes.length-pos)
    let ref=0
    for(let j=0;j<steps;j++)path.push(ref+=signed(get()))
    trips.push(trip)
  }
  valid(pos===bytes.length)
  return row
}

export function decodeRoads(data,origin,previous){
  if(data instanceof ArrayBuffer)data=readRoadFile(data)
  valid(data?.schema===1&&data.origin===origin&&Number.isSafeInteger(origin))
  const offset=previous?.arcs.length??0
  if(previous)valid(previous.origin===origin&&previous.more&&data.offset===offset&&data.more===undefined)
  else valid(data.offset===undefined&&(data.more===undefined||
    (typeof data.more==='string'&&/^[a-f0-9]{24}$/.test(data.more))))
  valid(Array.isArray(data.arcs)&&offset+data.arcs.length<=20000&&
    Array.isArray(data.trips)&&(previous?.trips.size??0)+data.trips.length<=2000)
  // Validate a supplement in isolation. If it is incomplete or inconsistent,
  // keep every previously decoded branch intact and usable.
  let budget=previous?.budget??1000000
  const added=data.arcs.map(values=>{
    valid(Array.isArray(values)&&values.length>=4&&values.length%2===0&&(budget-=values.length)>=0)
    const coords=new Float64Array(values.length)
    let lon=0,lat=0
    for(let i=0;i<values.length;i+=2){
      valid(Number.isSafeInteger(values[i])&&Number.isSafeInteger(values[i+1]))
      lon+=values[i];lat+=values[i+1]
      valid(Math.abs(lon)<=18000000&&Math.abs(lat)<=9000000)
      coords[i]=lon/100000;coords[i+1]=lat/100000
    }
    return coords
  })
  const arcs=previous?previous.arcs.concat(added):added
  const trips=new Map(previous?.trips)
  for(const [id,minutes,ids,centre] of data.trips){
    if(previous)valid(minutes===null)
    if(data.more)valid(minutes!==null)
    valid(Number.isSafeInteger(id)&&id>0&&id!==origin&&!trips.has(id)&&
      Array.isArray(ids)&&ids.length&&(budget-=ids.length)>=0)
    if(minutes===null){
      valid(Array.isArray(centre)&&centre.length===2&&Number.isFinite(centre[0])&&Math.abs(centre[0])<=180&&
        Number.isFinite(centre[1])&&Math.abs(centre[1])<=90)
    }else valid(Number.isInteger(minutes)&&minutes>0&&minutes<=60&&minutes%5===0)
    let last
    for(const n of ids){
      valid(Number.isSafeInteger(n)&&arcs[n])
      if(last)valid(last.at(-2)===arcs[n][0]&&last.at(-1)===arcs[n][1])
      last=arcs[n]
    }
    trips.set(id,{minutes,ids,centre})
  }
  return {origin,arcs,trips,budget,more:data.more}
}

// The offline router stores a null band and the verified destination
// centre for drives over one hour. A missing or stale line says nothing
// about duration. Apply the same check to the map and its hover label.
export function beyondHour(roads,id,town){
  const trip=roads.trips.get(id)
  return !!town&&!town.time&&trip?.minutes===null&&town.lon===trip.centre[0]&&town.lat===trip.centre[1]
}

// Distance keeps its search circle and just the inspected city or current
// posting. Time has no circle. A few labelled journeys reveal its extent.
// Inspecting a pin takes priority over both and never changes the results.
export function destinations(roads,view,pointed,workplace){
  const {places,tags,timed,timeLimit,frame}=view
  function eligible(id){
    const trip=roads.trips.get(id),town=places.get(id)
    if(!trip||!town)return false
    if(trip.minutes!==null)return trip.minutes===town.time
    return !timed&&beyondHour(roads,id,town)
  }
  if(pointed)return eligible(pointed)?[pointed]:[]
  if(view.looking&&(!timed||!timeLimit))return []
  const ids=[]
  if(eligible(workplace)&&(!timed||places.get(workplace).time<=timeLimit))ids.push(workplace)
  if(timed){
    for(const id of tags){
      if(eligible(id)&&places.get(id).time<=timeLimit&&!ids.includes(id))ids.push(id)
      if(ids.length>=(frame.roadLimit??(frame.narrow?3:6)))break
    }
  }
  return ids
}

// An arc can occur on several journeys. Connect it only to the next
// actual road on each itinerary. Equal screen coordinates can belong to
// a flyover, a return leg or a second trip through the same roundabout.
function schedule(arcs){
  // Two itineraries may cross the same roads in opposite order. Walk
  // iteratively to bound call-stack use even on a long route. Close a
  // loop once, without launching a second crest into an earlier arc.
  // The cursor is zero before visiting a road, positive while descending
  // into its exits and negative once the road is in the topological order.
  const queue=[]
  for(const arc of arcs){
    if(arc.cursor)continue
    const path=[arc]
    while(path.length){
      const a=path.at(-1),next=a.out[a.cursor]
      if(!next){
        queue.push(a)
        path.pop()
        a.cursor=-1
      }else if(next.cursor>0||next===a){
        a.out.splice(a.cursor,1)
      }else{
        a.cursor++
        if(!next.cursor)path.push(next)
      }
    }
  }
  queue.reverse()
  for(const a of queue){
    for(const next of a.out){
      next.offset=Math.max(next.offset,a.offset+a.length)
      next.previous=next.previous===undefined?a:null
    }
  }
  // The longest approach sets the departure time of a shared road.
  // Synchronise shorter approaches over their entire branch, so the
  // front doesn't stall on a short slip road just before the merge.
  // If a detour rejoins the same fork, follow it to the later departure.
  for(const a of queue){
    if(!a.out.length)continue
    let arrival=Infinity
    for(const next of a.out)arrival=Math.min(arrival,next.offset)
    if(arrival<=a.offset+a.length)continue
    let head=a,length=a.length
    while(head.previous?.out.length===1){
      head=head.previous
      length+=head.length
    }
    const scale=(arrival-head.offset)/length
    for(let b=a;;b=b.previous){
      b.span=b.length*scale
      b.offset=head.offset+(b.offset-head.offset)*scale
      if(b===head)break
    }
  }
  return arcs
}

export function projectRoads(roads,targets,project){
  const segments=new Map()
  for(const target of targets){
    let previous
    for(const id of roads.trips.get(target).ids){
      let arc=segments.get(id)
      if(!arc){
        const coords=roads.arcs[id],points=[]
        let length=0
        for(let i=0;i<coords.length;i+=2){
          const [x,y,z]=project.at(coords[i],coords[i+1])
          if(z<=0||!Number.isFinite(x+y))return []
          const last=points.at(-1)
          if(last){
            const dx=Math.hypot(x-last.x,y-last.y)
            if(!dx)continue
            length+=dx
          }
          points.push({x,y,d:length})
        }
        arc={id,points,length,offset:0,span:length,cursor:0,out:[]}
        segments.set(id,arc)
      }
      if(!arc.length)continue
      if(previous&&!previous.out.includes(arc))previous.out.push(arc)
      previous=arc
    }
  }
  return schedule([...segments.values()].filter(arc=>arc.length>0))
}

// Keep stable city and road captions off the route where possible.
// Test the actual segments, including the middle of a long straight road.
// For an axis-aligned box the only separating axes are x, y and the
// segment normal. This work runs during layout, never on a pulse tick.
export function crossesRoad(segments,box){
  const w=box.width/2,h=box.height/2,x=box.x+w,y=box.y+h
  const mx=w+4,my=h+4
  for(const {points} of segments){
    for(let i=1;i<points.length;i++){
      const a=points[i-1],b=points[i]
      const dx=(b.x-a.x)*.5,dy=(b.y-a.y)*.5
      const u=a.x+dx-x,v=a.y+dy-y
      if(Math.abs(u)<=mx+Math.abs(dx)&&Math.abs(v)<=my+Math.abs(dy)&&
          Math.abs(dx*v-dy*u)<=mx*Math.abs(dy)+my*Math.abs(dx))return true
    }
  }
  return false
}

// Clip a moving interval to the road itself. Speed follows projected
// arclength, not vertex count. All the branches of a band are stroked in
// one path so the translucent glow cannot build up at shared junctions.
export function pulsePath(path,arcs,tail,head){
  if(head<=tail)return false
  let ink=false
  for(const {points,length,offset,span} of arcs){
    if(head<=offset||tail>=offset+span)continue
    const start=Math.max(0,(tail-offset)*length/span)
    const end=Math.min(length,(head-offset)*length/span)
    let i=1
    while(points[i].d<start)i++
    const a=points[i-1],b=points[i],u=(start-a.d)/(b.d-a.d)
    path.moveTo(a.x+(b.x-a.x)*u,a.y+(b.y-a.y)*u)
    while(points[i].d<end){
      path.lineTo(points[i].x,points[i].y)
      i++
    }
    const p=points[i-1],q=points[i],v=(end-p.d)/(q.d-p.d)
    path.lineTo(p.x+(q.x-p.x)*v,p.y+(q.y-p.y)*v)
    ink=true
  }
  return ink
}

// A straight measurement only makes sense in the distance tab, for one
// explicit destination. It has no pulse, even when motion is enabled.
export function measurement(view,id){
  const town=view.places.get(id)
  if(view.timed||view.looking||!town||!Number.isFinite(town.lon+town.lat))return
  const points=[view.origin,town].map(p=>{
    const [x,y,z]=view.project.at(p.lon,p.lat)
    return {x,y,z}
  })
  if(points.every(p=>p.z>0&&Number.isFinite(p.x+p.y)))return {points}
}

// Keep the existing branches quiet while previewing a longer drive.
// A shared stem belongs to the moving branch if any new trip uses it.
export function previewArcs(roads,ids,view,pointed){
  if(pointed||!view.timed||!view.looking||view.timeLimit<=view.applied)return null
  const moving=new Set()
  for(const id of ids){
    const town=view.places.get(id)
    if(town.time>view.applied&&town.timeExtra>0){
      for(const arc of roads.trips.get(id).ids)moving.add(arc)
    }
  }
  return moving
}

// A job preview can point at one branch of a larger network. Give the
// branch a stronger *static* stroke without scheduling a second wave
// on it. The shared stem still has just one arclength and one pulse.
function bundle(segments,moving,guide,highlighted){
  const line=new Path2D(),quiet=new Path2D(),arcs=[]
  const branch=highlighted?new Path2D():null
  let reach=0
  for(const arc of segments){
    const {points,offset,span}=arc
    const active=!guide&&(!moving||moving.has(arc.id))
    const path=active?line:quiet
    if(active){
      reach=Math.max(reach,offset+span)
      arcs.push(arc)
    }
    const include=highlighted?.has(arc.id)
    path.moveTo(points[0].x,points[0].y)
    if(include)branch.moveTo(points[0].x,points[0].y)
    for(let i=1;i<points.length;i++){
      path.lineTo(points[i].x,points[i].y)
      if(include)branch.lineTo(points[i].x,points[i].y)
    }
  }
  // One launch until even the farthest pulse has left the screen.
  // This is a direction cue, never a simulation of driving time.
  const trail=Math.min(40,Math.max(14,reach*.18))
  const speed=Math.max(.052,reach/2800)
  const duration=(reach+trail)/speed
  return {arcs,line,quiet,guide,branch,trail,speed,duration,cycle:duration+420}
}

// Only the small rectangle occupied by these roads animates. Map labels,
// landmarks, province boundaries and job pins stay on their cached surface.
// All measurements here use the same local CSS pixels as the city canvas.
export function createRoadLayer(parent,roads){
  const canvas=document.createElement('canvas')
  canvas.className='roadTrace'
  canvas.hidden=true
  canvas.setAttribute('aria-hidden','true')
  const ctx=canvas.getContext('2d')
  if(!ctx)throw new Error('Canvas unavailable')
  parent.prepend(canvas)
  let projection,selection,network,mask,tip,region,phase=0,last=0,painted=0,staticFrame=false
  let cuts=[],atRest=false
  function clear(){
    if(!canvas.hidden)canvas.hidden=true
    projection=selection=network=mask=tip=region=null
    cuts=[]
    last=painted=0
  }
  function fit(view,segments){
    const {w,top,floor}=view.frame
    let x=w,y=floor,right=0,bottom=top
    for(const arc of segments){
      for(const p of arc.points){
        x=Math.min(x,p.x);y=Math.min(y,p.y)
        right=Math.max(right,p.x);bottom=Math.max(bottom,p.y)
      }
    }
    x=Math.max(0,Math.floor(x-6));y=Math.max(top,Math.floor(y-6))
    const width=Math.ceil(Math.min(w,right+6)-x),height=Math.ceil(Math.min(floor,bottom+6)-y)
    if(width<1||height<1)return false
    const scale=Math.min(2,window.devicePixelRatio||1,Math.sqrt(1500000/(width*height)))
    const bw=Math.ceil(scale*width),bh=Math.ceil(scale*height)
    if(canvas.width!==bw)canvas.width=bw
    if(canvas.height!==bh)canvas.height=bh
    canvas.style.width=width+'px';canvas.style.height=height+'px'
    canvas.style.transform='translate3d('+x+'px,'+y+'px,0)'
    ctx.setTransform(bw/width,0,0,bh/height,-x*bw/width,-y*bh/height)
    ctx.lineJoin=ctx.lineCap='round'
    region={x,y,width,height}
    return true
  }
  function drawGroup(group,focus){
    const {arcs,line,quiet,guide,trail,speed}=group
    if(guide){
      ctx.setLineDash([.2,5])
      ctx.strokeStyle='#ffe6b8f5';ctx.lineWidth=2.4
      ctx.stroke(quiet)
      ctx.setLineDash([])
      return
    }
    // Keep the hierarchy when motion is paused. The dark casing separates
    // the route from river crossings and the centres of bright job pins.
    ctx.lineWidth=1.7;ctx.strokeStyle='#97ccbfad'
    ctx.stroke(quiet)
    if(!arcs.length)return
    ctx.strokeStyle='#061314f5'
    ctx.lineWidth=focus?5.4:4.6
    ctx.stroke(line)
    ctx.strokeStyle=focus?'#93ffda':group.branch?'#6ac9afbe':'#67e2bd'
    ctx.lineWidth=focus?2.6:1.95
    ctx.stroke(line)
    if(group.branch){
      ctx.strokeStyle='#acffe1'
      ctx.lineWidth=3
      ctx.stroke(group.branch)
    }
    if(atRest)return
    const head=phase*speed
    // A soft mint trail and a short ivory crest follow the bends. The
    // brightest part is a stroke too, visually distinct from gold job pins.
    const band=(fraction,width,colour)=>{
      ctx.beginPath()
      if(!pulsePath(ctx,arcs,head-trail*fraction,head))return
      ctx.lineWidth=width
      ctx.strokeStyle=colour
      ctx.stroke()
    }
    band(1,9,'#52fdd51f')
    band(.76,5.5,'#4ef3cd55')
    band(.92,2.1,'#64ffd9b8')
    band(.60,2.4,'#98ffe6')
    band(.32,focus?3.2:2.8,'#fbfff6')
  }
  function intersects(box){
    const {x,y,width,height}=region
    return box.x-1<x+width&&box.x+box.width+1>x&&box.y-1<y+height&&box.y+box.height+1>y
  }
  function cut(box){
    ctx.clearRect(box.x-1,box.y-1,box.width+2,box.height+2)
  }
  function paint(now){
    const {x,y,width,height}=region
    ctx.clearRect(x-1,y-1,width+2,height+2)
    atRest=staticFrame||phase>=network.duration
    drawGroup(network,network.solo)
    for(const box of cuts)cut(box)
    painted=now
  }
  function tick(now,paused){
    if(canvas.hidden||!network.arcs.length)return false
    const dirty=staticFrame!==paused
    staticFrame=paused
    if(paused){
      if(dirty)paint(now)
      last=0
      return false
    }
    // Remain independent of display refresh rate. Avoid a sudden jump
    // on tab restoration and cap the small overlay at about 30 paints/s.
    if(last)phase=(phase+Math.min(64,Math.max(0,now-last)))%network.cycle
    last=now
    // Erase the tail once. Repainting an identical empty interval for
    // 420 ms on every wave wastes fills, particularly on high-DPI phones.
    if(dirty||now-painted>=30&&(!atRest||phase<network.duration))paint(now)
    return true
  }
  function plan(view,workplace){
    // Use the resting network, never the transient pointer target. A
    // person moving between labels should not have to chase them.
    const ids=destinations(roads,view,0,workplace)
    if(!ids.length)return
    const segments=projectRoads(roads,ids,view.project)
    return {segments,key:ids.sort((a,b)=>a-b).join(','),crosses:box=>crossesRoad(segments,box)}
  }
  function show(view,pointed,workplace,boxes,label,now,paused){
    const ids=destinations(roads,view,pointed,workplace)
    const target=pointed||workplace
    const guide=!ids.length&&measurement(view,target)
    if(!ids.length&&!guide){clear();return false}
    const moving=previewArcs(roads,ids,view,pointed)
    const order=ids.sort((a,b)=>a-b).join(',')
    const key=guide?'ruler:'+target:order+(moving?':'+view.applied:'')
    const highlight=!pointed&&!view.looking&&ids.length>1&&ids.includes(workplace)?workplace:0
    const changed=projection!==view.project||selection!==key||network?.workplace!==highlight
    if(changed){
      const segments=guide?[guide]:view.plan?.key===order?view.plan.segments:projectRoads(roads,ids,view.project)
      if(!segments.length||!fit(view,segments)){clear();return false}
      const fraction=selection===key?phase/network.cycle:0
      network=bundle(segments,moving,!!guide,highlight?new Set(roads.trips.get(highlight).ids):null)
      network.workplace=highlight
      network.solo=ids.length===1
      phase=fraction*network.cycle
      if(selection!==key)last=0
      projection=view.project;selection=key
      canvas.hidden=false
    }
    if(changed||mask!==boxes||tip!==label){
      mask=boxes;tip=label
      // Most place names and shields are outside this cropped layer.
      // Clip only the ones it can reach and reuse that set for every tick.
      cuts=boxes.filter(intersects)
      if(tip&&intersects(tip))cuts.push(tip)
      staticFrame=paused;paint(now)
    }
    return tick(now,paused)
  }
  return {plan,show,clear,tick,
    beyondHour:(id,town)=>beyondHour(roads,id,town),
    extend(data){roads=decodeRoads(data,roads.origin,roads)},
    destroy(){canvas.remove()}}
}
