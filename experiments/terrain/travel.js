// Try a few slopes for each diagonal. A long label can then stay above
// its pin without having to travel equally far to the left or right.
// Build at most 16 small lists for the four quadrants and two sizes.
const areaSlots=new Map()
function areaLabelSlots(sign,up,near,small){
  const key=(sign>0?1:0)+(up>0?2:0)+(near===16?4:0)+(small?8:0)
  if(areaSlots.has(key))return areaSlots.get(key)
  const slots=[],sides=[[sign,up],[sign,-up],[0,up],[0,-up],[-sign,up],[-sign,-up],[sign,0],[-sign,0]]
  for(const gap of small?[near,27,42,58,77,93]:[near,27,46,66,85]){
    for(const [x,y] of sides)slots.push([x,y,gap,small])
    if(gap>near)for(const [x,y] of sides){
      if(!x||!y)continue
      slots.push([x,y,gap,small,near],[x,y,near,small,gap])
    }
  }
  // A compact caption may also attach partway along an edge. This
  // lets the card clear a neighbouring pin without a long diagonal.
  if(small)for(const d of [near,21,34]){
    for(const h of [-.5,.5])for(const v of [-1,1])slots.push([h,v,d,true],[v,h,d,true])
  }
  areaSlots.set(key,slots)
  return slots
}

// The text box stops at the frame edge while its pin keeps moving.
// Require a second caption beside a clamped neighbour to fit after
// a small pan too. Test the actual connector as well as both rectangles.
function fitsShifted(candidate,placed,dx,dy,right,floor,top){
  function project(p){
    const [h,v,d,,dySlot=d]=p.slot
    const px=p.m.x+dx,py=p.m.y+dy
    const {width,height}=p
    const x=Math.max(6,Math.min(right-width,px+h*d-width*(1-h)/2))
    const y=Math.max(top+4,Math.min(floor-height-3,py+v*dySlot-height*(1-v)/2))
    return {x,y,width,height,px,py}
  }
  const first=project(placed)
  first.leader=labelLeader(first.px,first.py,first,8,[])
  const next=project(candidate)
  return !!(first.leader&&labelLeader(next.px,next.py,next,8,[first]))
}

// An unrelated pin touching the caption can look like its destination.
// The grid includes a 3 px margin. Only inspect the cells around the
// label. A bad fit next to another label can rule out a slot. The
// proximity of other points only changes the relative score.
function areaLabelSpacing(box,grid,important,span,{right,floor,top},originX,originY,occupied){
  const {x,y,width,height,m}=box
  const pan=19
  const atEdge=b=>b.x<6+pan||b.x+b.width>right-pan||b.y<top+4+pan||b.y+b.height>floor-3-pan
  const sticky=atEdge(box)
  const reach=sticky?20:Math.min(18,span*.61),pad=reach-3
  let nearest=reach*reach
  grid.obscured({x:x-pad,y:y-pad,width:width+2*pad,height:height+2*pad},p=>{
    if(p===m||!important(p))return false
    const dx=Math.max(0,x-p.x,p.x-x-width),dy=Math.max(0,y-p.y,p.y-y-height)
    nearest=Math.min(nearest,dx*dx+dy*dy)
    return false
  })
  // A label can look clear at rest but already sit against a fixed
  // edge. Give it room for a small drag (19 CSS px) before the clamp
  // pushes it onto its own pin. We need 7 px of clearance along just
  // one axis. A penalty leaves the slot available as a last resort.
  const dx=Math.min(Math.max(x-m.x,m.x-x-width),x>m.x?right-width-m.x-pan:m.x-6-width-pan)
  const dy=Math.min(Math.max(y-m.y,m.y-y-height),y>m.y?floor-3-height-m.y-pan:m.y-top-4-height-pan)
  // Losing the slot during a drag is worse than a long leader or
  // crossing a side road. A well-separated fallback can still win.
  const edge=Math.max(dx,dy)<7?160:0
  // A clamped label will move relative to the origin and other
  // captions during a drag. Prefer a slot with a little travel left.
  let risk=0
  if(sticky){
    const u=Math.max(x-originX,originX-x-width,0),v=Math.max(y-originY,originY-y-height,0)
    if(u*u+v*v<(pan+13)**2)risk=49
  }
  for(const other of occupied){
    if(!other.m&&other.y>=floor)continue
    const u=Math.max(x-other.x-other.width,other.x-x-width)
    const v=Math.max(y-other.y-other.height,other.y-y-height)
    if(other.m&&!sticky&&!atEdge(other))continue
    if(u<=pan+5&&v<=pan+5)risk=49
    if(!other.m||!other.slot||!box.slot)continue
    // A leader can reach a neighbour even when the boxes are apart.
    const length=other.leader?Math.hypot(other.leader.x-other.m.x,other.leader.y-other.m.y):0
    const check=pan+5+Math.max(span,length)
    if(u>check||v>check)continue
    if(!fitsShifted(box,other,-pan,0,right,floor,top)||!fitsShifted(box,other,pan,0,right,floor,top)||
       !fitsShifted(box,other,0,-pan,right,floor,top)||!fitsShifted(box,other,0,pan,right,floor,top))return Infinity
  }
  return risk+edge+Math.round((reach-Math.sqrt(nearest))*11)
}

// Keep the end of the road visible in a cluster of gold city lights.
// The last short connector to the text is separate from the route.
function areaDestination(g,p,gain,included){
  g.strokeStyle='#130d09c9';g.lineWidth=3.5;g.stroke()
  g.strokeStyle=included?'#bfae9079':gain?'#9cfbe0':'#ffe2a5';g.lineWidth=1.2;g.stroke()
  g.beginPath();g.arc(p.x,p.y,5.2,0,Math.PI*2)
  g.strokeStyle='#101717';g.lineWidth=3.5;g.stroke()
  g.strokeStyle=included?'#ffcf8899':'#96edd6';g.lineWidth=1.6;g.stroke()
}

// Score in CSS pixels. A second prominent pin or a crossed connector
// makes a connector ambiguous even if the second pass can hide a few
// faint background dots. Keep these out of the compact pass as well.
function areaLeaderPenalty(leader,grid,important,occupied){
  const {px,py,x,y}=leader
  const dx=x-px,dy=y-py,span=dx*dx+dy*dy
  if(span<64)return 0
  let cost=0
  // The grid already adds 3px. Query a 7px band around the line, then
  // check the perpendicular distance. Exclude the pin's own 8px halo.
  const box={x:Math.min(px,x)-4,y:Math.min(py,y)-4,width:Math.abs(dx)+8,height:Math.abs(dy)+8}
  grid.obscured(box,p=>{
    const a=p.x-px,b=p.y-py,t=a*dx+b*dy
    if(t<=0||t>=span||a*a+b*b<64||(a*dy-b*dx)**2>49*span)return false
    // The grid stops after seven matches. Count only blockers as matches.
    // In Paris a line can pass seven faint dots before a busy suburb.
    cost+=important(p)?Infinity:21
    return cost===Infinity
  })
  for(const {leader:other} of occupied){
    if(!other)continue
    const a=other.x-other.px,b=other.y-other.py
    const u=other.px-px,v=other.py-py
    // Each line must separate the endpoints of the other to cross.
    const side=dx*v-dy*u,back=b*u-a*v,det=dx*b-dy*a
    if(side*(side+det)<0&&back*(back-det)<0)return Infinity
  }
  return cost
}

// Keep time and distance bands separate. A multi-office job's foremost
// town by distance can be different from the first town by drive time.
function addsInBand(town,low,high,timed){
  const value=timed?town.time:town.km
  return value>low&&value<=high&&(timed?town.timeExtra:town.extra)>0
}

// The same busy suburbs can win every label at all three limits. Keep
// most of them for orientation, but give one slot to a town with additional
// jobs in the outer band. At 60 min or 100 km, also try the middle band.
// Never displace a newly reachable town with one already in the results.
function prioritizeOuterTowns(towns,places,limit,applied,looking,narrow,timed=true){
  if(limit<=(timed?30:25))return
  let slot=0
  const bands=timed?[[45,60],[30,45]]:[[50,100],[25,50]]
  for(const [low,high] of bands){
    if(high>limit||looking&&limit>applied&&high<=applied)continue
    const index=towns.findIndex(p=>addsInBand(places.get(p.id),low,high,timed))
    if(index<0)continue
    if(index!==slot)towns.splice(slot,0,towns.splice(index,1)[0])
    slot++
    if(narrow)break
  }
}

// A corridor with several big employers can fill every slot on a wide
// screen, hiding a second corridor across a bay. Keep the two leaders
// (including any promoted time bands), then favour jobs in uncovered
// parts of the map. This reorders a local label queue, never search hits.
// Each round updates the distance to just one new pin. Work stops after
// at most nine labels and a fixed shortlist of candidates.
function spreadDriveLabels(towns,places,x,y,slots){
  if(slots<3||towns.length<=slots)return
  const queue=towns.slice(2,130).map(p=>({
    p,weight:1+Math.min(3,Math.log2(1+(places.get(p.id).timeExtra||0))*.4),
    nearest:(p.x-x)**2+(p.y-y)**2
  }))
  const selected=new Set()
  let previous=towns[0]
  function update(){
    let best,score=-1
    for(const entry of queue){
      const {p}=entry
      if(selected.has(p))continue
      entry.nearest=Math.min(entry.nearest,(p.x-previous.x)**2+(p.y-previous.y)**2)
      const value=entry.nearest*entry.weight
      if(value>score){best=p;score=value}
    }
    return best
  }
  update()
  previous=towns[1]
  for(let i=2;i<slots;i++){
    previous=update()
    if(!previous)break
    selected.add(previous)
  }
  const rest=towns.slice(2,130).filter(p=>!selected.has(p))
  towns.splice(2,queue.length,...selected,...rest)
}

// The outer town promoted by prioritizeOuterTowns may have no legible slot.
// Give the next towns in the new band a chance before a phone fills both
// labels with close suburbs. Bound the work in dense metro areas. The
// order of pins and the ranking of jobs stay untouched.
function tryOuterTown(towns,places,limit,place,timed=true){
  if(limit<=(timed?30:25))return
  const low=timed?(limit===60?45:30):(limit===100?50:25)
  let attempts=0
  for(let i=0;i<Math.min(40,towns.length);i++){
    const p=towns[i],t=places.get(p.id)
    if(!addsInBand(t,low,limit,timed))continue
    if(place(p)||++attempts===8)break
  }
}

// A coastal drive can have every road north of the origin and open
// water to the south. Bias the settled camera toward the reachable area.
// Use the same orthographic projection as the map, including the wrap at
// 180 degrees. A hover preview never calls this or moves the camera.
function driveFrameOffset(origin,places,minutes,r,width,height,sharedOnly=false,docked=false,fit=false){
  if(!minutes||height<(fit?84:180)||width<(fit?92:176))return [0,0]
  const rad=Math.PI/180
  const s=Math.sin(origin.lat*rad),c=Math.cos(origin.lat*rad)
  let left=0,right=0,top=0,bottom=0
  for(const town of places.values()){
    if(!(town.time>0&&town.time<=minutes&&(fit||sharedOnly||town.timeExtra>0))||
       !Number.isFinite(town.lon)||!Number.isFinite(town.lat))continue
    const lon=(town.lon-origin.lon)*rad,lat=town.lat*rad
    const x=r*Math.cos(lat)*Math.sin(lon)
    const y=r*(s*Math.cos(lat)*Math.cos(lon)-c*Math.sin(lat))
    left=Math.min(left,x);right=Math.max(right,x)
    top=Math.min(top,y);bottom=Math.max(bottom,y)
  }
  if(fit&&(right>left||bottom>top)){
    // Fit the actual destinations together with the departure. On a
    // peninsula a radius centred on the start wastes half the screen.
    // Leave room for captions, plus a cap for very short journeys so a
    // single nearby branch cannot zoom all the way down to a building.
    const insetX=Math.min(86,width*.14),insetY=Math.min(70,height*.145)
    const scale=Math.min(2.85,(width-2*insetX)/Math.max(1,right-left),
      (height-2*insetY)/Math.max(1,bottom-top))
    return [-(left+right)*scale/2,-(top+bottom)*scale/2,scale]
  }
  function offset(lo,hi,room){
    // Leave balanced views alone and keep the starting pin easy to find
    // even if only one remote destination qualifies.
    const span=hi-lo,mid=(lo+hi)/2
    const excess=Math.abs(mid)-Math.max(span*.065,room*.05)
    if(excess<=0)return 0
    return -Math.sign(mid)*Math.min(room/8,excess)
  }
  const dx=offset(left,right,width),dy=offset(top,bottom,height)
  // Prefer 24px of breathing room. A nearby pin can otherwise vanish
  // under the card or the zoom controls on the first few pixels of a pan.
  const inset=24
  const scale=docked&&width>=200?Math.min(1,(width-inset*2)/Math.max(1,right-left),
    (height-inset*2)/Math.max(1,bottom-top)):1
  const low=inset-top*scale-height/2,high=height/2-inset-bottom*scale
  const bestY=Math.max(low,Math.min(dy*scale,high))
  const shiftY=low<=high?Math.max(-height/6,Math.min(height/6,bestY)):dy
  if(docked&&width>=200){
    // Wide phones reserve a column for the zoom controls. Widen the
    // view only when the endpoints span almost the entire free width.
    const center=width*.52
    const shift=Math.max(inset-left*scale-center,Math.min(dx,width-inset-right*scale-center))
    return [shift,shiftY,scale]
  }
  return [dx,shiftY]
}

// The same job may qualify through different towns. Compare the sets of
// postings already counted by search, never the number of matching pins.
// The origin is included in every limit. All drive links are within 100 km.
function commonCommute(area,km,minutes){
  const n=!km||!minutes?area.totals[0]:km===100?area.driveTotals[minutes]:area.driveOverlap?.[km]?.[minutes]
  if(Number.isInteger(n)&&n>=area.totals[0]&&n<=area.totals[km]&&n<=area.driveTotals[minutes])return n
}

// Within one unit the smaller result is always a subset, so equal counts
// prove the result is unchanged. Across units two equal totals can hide
// different jobs on opposite banks. Require a full intersection as well.
function equivalentCommute(data,args){
  const area=data.vicinity
  if(!area.driveTotals||!area.totals||!area.drive||data.offset!==+args.get('offset')||
     String(data.city.id)!==args.get('city')||!Array.isArray(data.cards))return
  const km=args.get('radius')??'0',time=args.get('drive')
  if(!['0','25','50','100'].includes(km)||time!==null&&(km!=='0'||!['30','45','60'].includes(time)))return
  const radius=+km,minutes=+time
  const count=minutes?area.driveTotals[minutes]:area.totals[radius]
  if(count!==data.matches)return

  if(!!area.minutes!==!!minutes&&count!==area.totals[0]&&
     commonCommute(area,radius||area.radius,minutes||area.minutes)!==count)return
  return {...data,vicinity:{...area,radius,minutes}}
}

// A town across a bay might have no neighbours within half an hour.
// Only suggest a first limit when switching units. Explicit limits from
// the user, a shared link or history always win, even with no extra jobs.
function firstCommuteLimit(totals,options,previous){
  if(previous)return previous
  if(totals)for(const limit of options)if(totals[limit]>totals[0])return limit
  return options[1]
}

// The same four controls, result list, pins and job card serve both units.
// Each tab applies its own last positive limit in this city. City clears
// the area in either tab. Minutes never convert to kilometres.
function cityTravel({layer,picker}){
  const modes=node('div','','areaModes')
  modes.setAttribute('role','group')
  modes.setAttribute('aria-label','Compare search areas')
  const distance=action('',()=>select(false),'distanceToggle')
  const time=action('',()=>select(true),'timeToggle')
  const help=action('',()=>explain(notes.hidden),'areaHelp')
  const notes=node('div','','areaNotes')
  const comparison=node('div','','areaComparison')
  notes.append(comparison)
  const symbol=path=>'<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'+path+'</svg>'
  distance.innerHTML=symbol('<circle cx="12" cy="12" r="9" stroke-dasharray="3 3"/><circle cx="12" cy="12" r="2"/><path d="m14 11 6-4"/>')+'<span>Distance</span>'
  time.innerHTML=symbol('<path d="m3 11 2.8-6h12.4l2.8 6m-18 0h18v7H3zM5 18v2m14-2v2M6 14h2m8 0h2"/>')+'<span>Drive time</span>'
  help.innerHTML=symbol('<circle cx="12" cy="12" r="9"/><path d="M12 16v-4m0-4v.35"/>')
  distance.title='Distance in kilometres'
  time.title='Estimated driving time'
  distance.setAttribute('aria-label','Distance')
  time.setAttribute('aria-label','Drive time')
  help.title='How distance and driving time work'
  help.setAttribute('aria-label',help.title)
  help.setAttribute('aria-controls','areaNotes')
  help.setAttribute('aria-expanded','false')
  modes.hidden=notes.hidden=true
  modes.append(distance,time,help)
  notes.id='areaNotes'
  notes.tabIndex=0
  const usage=node('p','')
  notes.append(usage,
    node('p','Distance is a straight line. Drives between town centres within 100 km round up in 5-minute steps. No live traffic, parking or ferries.'),
    node('p','+ counts extra jobs once, even across towns. Check the posting for the work address.'))
  picker.prepend(modes,notes)
  const routeNote=node('p','Hover or hold a pin. Solid lines show example drives. Dots show distance when a route is unavailable.')
  routeNote.hidden=true
  notes.append(routeNote)
  let active=false,model,onchange,redraw,roads,pending,unavailable,extra,missedExtra
  let km,minutes,lastKm,lastMinutes,routeKey,approach
  function resetRoads(){
    pending?.abort()
    pending=unavailable=extra=missedExtra=routeKey=null
    approach=false
    roads?.destroy()
    roads=null
  }
  // A single user retry covers both static layers. A missing archive can
  // leave a perfectly valid dotted fallback on screen. Drop only that
  // fallback. The next paint requests geometry only if a route is visible.
  function retryRoads(){
    if(pending||!model)return
    if(unavailable){
      unavailable=false
      roads?.destroy()
      roads=null
    }
    // A failed extension must not invalidate the main network. Its usual
    // demand check in trace() still applies after the user retries.
    if(missedExtra){extra=missedExtra;missedExtra=null}
  }
  // Geometry is optional and read directly from the pinned static edition.
  // Never send a query or a city name to the static host.
  const archive=mapConfig.terrain?.atlas?atlasReader(mapConfig.terrain.atlas):null
  function readRoads(key,request){
    if(archive)return archive.road(key,request.signal).catch(()=>null)
    return fetch('/map-roads/'+key,{signal:request.signal,credentials:'omit',referrerPolicy:'no-referrer'})
      .then(res=>res.ok?res.arrayBuffer():null).catch(()=>null)
  }
  async function extendRoads(){
    const request=pending=new AbortController()
    const key=extra
    missedExtra=key
    extra=null
    try{
      const data=await readRoads(key,request)
      if(request!==pending||!data)return
      roads.extend(data)
      missedExtra=null
      redraw?.()
    }catch{
      // The short routes are still valid. Keep the dotted measurement.
    }finally{
      if(request===pending)pending=null
    }
  }
  async function loadRoads(key){
    // One static file per departure city. No search terms, employer,
    // address or pointer events go to the server or a routing provider.
    const request=pending=new AbortController()
    const origin=model.city.id
    try{
      const [module,data]=await Promise.all([
        import(mapConfig.terrain.driving.renderer),
        key?readRoads(key,request):null
      ])
      if(request!==pending)return
      let decoded
      if(data){
        try{decoded=module.decodeRoads(data,origin)}
        catch{ /* Keep the straight-line measurement on malformed geometry. */ }
      }
      roads=module.createRoadLayer(layer,decoded||{origin,trips:new Map()})
      unavailable=!!key&&!decoded
      extra=decoded?.more
      pending=null
      redraw?.()
    }catch{
      // Do not retry on each frame. Times and the job list still work.
      if(request===pending)unavailable=true
    }finally{
      if(request===pending)pending=null
    }
  }
  // This is the same origin file the labels will need on arrival.
  // Leave the normal on-demand path in place for City, a distance
  // search, empty catchments, and browsers requesting reduced data.
  function approachRoads(){
    if(!approach)return
    approach=false
    if(!roads&&!pending&&!unavailable&&!navigator.connection?.saveData)loadRoads(routeKey)
  }
  function trace(view,pointed,workplace,boxes,tip,now,paused){
    const key=routeKey
    const inspect=pointed&&pointed!==model?.city.id?pointed:workplace
    if(!view||routeNote.hidden||(!view.places.has(inspect)&&!(key&&view.timed&&view.tags.length))){
      roads?.clear()
      return false
    }
    if(roads){
      // A radius change or preview needs no more geometry. Ask once when
      // inspecting a town outside the time table in the distance view.
      if(extra&&!view.timed&&inspect&&inspect!==model.city.id&&!view.places.get(inspect)?.time)extendRoads()
      return roads.show(view,pointed,workplace,boxes,tip,now,paused)
    }
    if(!pending&&!unavailable)loadRoads(key)
    return false
  }
  function explain(on){
    notes.hidden=!on
    help.setAttribute('aria-expanded',String(on))
    if(on)notes.scrollTop=0
  }
  function dismiss(){
    if(notes.hidden)return false
    explain(false)
    help.focus({preventScroll:true})
    return true
  }
  document.addEventListener('pointerdown',e=>{
    if(!notes.hidden&&!notes.contains(e.target)&&!help.contains(e.target))explain(false)
  },{capture:true,passive:true})
  picker.addEventListener('focusout',e=>{
    if(!notes.hidden&&!notes.contains(e.relatedTarget)&&!help.contains(e.relatedTarget))explain(false)
  })
  async function select(on){
    explain(false)
    if(on===active||modes.hidden)return
    // Commit the controls together with their results and URL via load().
    // A failed request leaves the previous unit and limit selected.
    const button=on?time:distance
    if(button.hasAttribute('aria-busy'))return
    button.setAttribute('aria-busy','true')
    try{await onchange(on?minutes:km,on)}
    finally{button.removeAttribute('aria-busy')}
  }
  // Put the exact switch in the existing help panel and on the inactive
  // button for keyboards and pointers. Reading it leaves the map still.
  function compare(area){
    comparison.hidden=true
    if(!area.driveTotals)return
    const radius=active?km:area.radius,duration=active?area.minutes:minutes
    const both=commonCommute(area,radius,duration)
    if(both===undefined)return
    const near=area.totals[radius],quick=area.driveTotals[duration]
    const added=(active?near:quick)-both,lost=(active?quick:near)-both
    const target=active?km+' km':minutes+' min by car'
    const jobs=fmt(both+added)+(both+added===1?' job':' jobs')
    const summary=node('p','Switching to '+target+' · '+jobs)
    comparison.replaceChildren(summary)
    comparison.hidden=false
    if(!added&&!lost){
      summary.textContent=target+' · '+(both===1?'Same job':both?'Same '+jobs:'No matching jobs')
      return summary.textContent
    }
    const cells=node('dl')
    for(const [text,n] of [['In both',both],['Added',added],['Left out',lost]]){
      const item=node('div')
      item.append(node('dt',text),node('dd',fmt(n)))
      cells.append(item)
    }
    comparison.append(cells)
    return jobs+' · '+fmt(both)+' in both · '+fmt(added)+' added · '+fmt(lost)+' left out'
  }
  function tab(button,label,on,target,detail){
    button.setAttribute('aria-pressed',String(on))
    button.dataset.limit=target
    const name=on?label:label+' · '+target
    button.setAttribute('aria-label',name)
    if(on||!detail){
      button.removeAttribute('aria-description')
      button.title=name
    }else{
      button.setAttribute('aria-description',detail)
      button.title=name+'\n'+detail
    }
  }
  function set(data,refresh,invalidate,radii,intervals){
    const same=model?.city?.id===data.city.id
    if(!same||data.vicinity.routes!==model?.vicinity.routes)resetRoads()
    else roads?.clear()
    redraw=invalidate
    usage.textContent=data.city.originOnly?
      'This town is a starting point. Each tab remembers your last choice here.':
      'City clears the limit. Each tab remembers your last choice here.'
    routeNote.hidden=!mapConfig.terrain?.driving?.renderer||!(data.vicinity.driveTotals||data.vicinity.routes)
    model=data
    onchange=refresh
    const {minutes:limit,radius,driveTotals,routes}=data.vicinity
    routeKey=/^[a-f0-9]{24}$/.test(routes)?routes:null
    approach=!!routeKey&&!routeNote.hidden&&limit>0&&driveTotals?.[limit]>driveTotals?.[0]
    if(!same)lastKm=lastMinutes=0
    if(limit)lastMinutes=limit
    if(radius)lastKm=radius
    minutes=firstCommuteLimit(driveTotals,intervals,lastMinutes)
    km=firstCommuteLimit(data.vicinity.totals,radii,lastKm)
    // An empty search is not a gap in the road network. The unit
    // chooser stays put even if no neighbouring town matches this role.
    modes.hidden=!driveTotals
    picker.classList.toggle('hasTime',!modes.hidden)
    active=!modes.hidden&&(!!limit||same&&!radius&&active)
    explain(false)
    const detail=compare(data.vicinity)
    tab(distance,'Distance',!active,km+' km',detail)
    tab(time,'Drive time',active,minutes+' min',detail)
    picker.classList.toggle('timeUnits',active)
  }
  function layout(w,available){
    // Leave room for the list when the phone is split or horizontal.
    // The full-size buttons stay at least 44px high in both layouts.
    const short=available<170
    layer.classList.toggle('compactModes',short)
    const height=short||modes.hidden?0:44
    notes.style.setProperty('--noteRoom',Math.max(58,available-height-10)+'px')
    return height
  }
  function hide(){
    resetRoads()
    model=onchange=redraw=null
    active=false
    explain(false)
  }
  return {set,layout,hide,dismiss,trace,retryRoads,approachRoads,prioritizeOuterTowns,spreadDriveLabels,tryOuterTown,driveFrameOffset,areaLabelSlots,areaLeaderPenalty,areaLabelSpacing,areaDestination,
    plan:(view,workplace)=>roads?.plan(view,workplace),
    beyondHour:(id,town)=>roads?.beyondHour(id,town),
    tick:(now,paused)=>roads?.tick(now,paused),get active(){return active}}
}
