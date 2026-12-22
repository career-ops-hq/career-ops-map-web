'use strict'
// City selection links a geographic focus, the current result sheet and one area
// filter. The API owns the totals and de-duplicates multi-location jobs.
// One geographic frame for the ring, the cities, their hit targets and the
// leader to the HTML card. No DOM measurements in the camera animation.
;(()=>{
  const kmEarth=6371,rad=Math.PI/180
  const radii=[0,25,50,100]
  const layer=node('div','','vicinity')
  const card=action('',showJobs,'areaCard')
  card.setAttribute('aria-controls','resultPane')
  const heading=node('strong',''),count=node('span','','areaCount')
  const brands=node('span','','areaEmployers'),cta=node('span','','areaJobs')
  const picker=node('div','','areaPicker')
  // Inspect a different radius without changing the address or asking for
  // new results. Touch still applies a radius with one tap.
  let hover=null,focused=null,invalidate
  function inspect(km,keyboard=false){
    if(keyboard)focused=km
    else hover=km
    invalidate?.()
  }
  const directions=node('div','','areaDirections')
  directions.setAttribute('role','group')
  directions.setAttribute('aria-label','Explore jobs in nearby cities')
  const jobCount=n=>fmt(n)+(n===1?' job':' jobs')
  const limit=(v,min,max)=>Math.max(min,Math.min(v,max))
  picker.setAttribute('role','group')
  const intervals=[0,30,45,60]
  let limits=radii,applied=0,byTime=false
  const hints=new Map()
  const buttons=radii.map((_,i)=>{
    const button=action('',()=>change(limits[i]),'areaOption')
    button.append(node('span',''),node('small','','areaValue'))
    button.addEventListener('pointerenter',e=>{if(e.pointerType==='mouse')inspect(limits[i])})
    button.addEventListener('pointerleave',()=>{if(hover===limits[i])inspect(null)})
    button.addEventListener('focus',()=>{if(button.matches(':focus-visible'))inspect(limits[i],true)})
    button.addEventListener('blur',()=>inspect(null,true))
    picker.append(button)
    return button
  })
  card.append(heading,count,brands,cta)
  layer.hidden=true
  layer.append(card,picker,directions)
  $('.regional').append(layer)
  // The richer neighbourhood view is optional. A standard build still
  // needs only the basic city card and its existing keyboard controls.
  const discovery=typeof cityDiscovery==='function'?cityDiscovery({layer,card,picker,jobCount}):null
  const travel=discovery?.travel

  const sheetCount=$('#sheetTotal'),handle=node('span','','areaTotal'),lift=node('span','↑','areaLift')
  lift.setAttribute('aria-hidden','true')
  sheetCount.before(handle)
  handle.append(lift,sheetCount)
  let origin,range,places,frame,side,preview,previous,painted,cardWidth,cardHeight
  let obstacles=[],opportunities=[],includedTowns,roadView
  const labelSlots=new Map()
  let settledTags,journeys=[]
  let hinted=false
  function hint(){
    if(hinted||!origin||!atlas.flat()||sheetState()!=='map'||restoring||paused||motion.matches||!lift.animate)return
    hinted=true
    lift.animate([{transform:'translateY(0)'},{transform:'translateY(-3px)'},{transform:'translateY(0)'}],
      {duration:520,delay:650,iterations:2,easing:'ease-in-out'})
  }
  // On a phone, activating the already selected city reveals its results without
  // losing the map position. The first tap remains a map action.
  function showJobs(event){
    if(!origin||!selected())return
    const opening=atlas.flat()&&sheetState()==='map'
    switchView('jobs')
    if(opening)setSheet('split')
    const pane=$('#resultPane')
    if(event?.detail===0)pane.focus({preventScroll:true})
    // The results may already be visible. Point them out without resetting
    // the reader's scroll position or fetching the same search again.
    if(!opening&&!paused&&!motion.matches)
      pane.animate?.([{backgroundColor:'#ffcf881f'},{backgroundColor:'transparent'}],{duration:680,easing:'ease-out'})
  }
  function change(value,timed=byTime){
    if(!selected()||!origin||!(timed?intervals:radii).includes(value))return
    if(timed===byTime&&value===applied&&view==='jobs'&&!$('#explorer').hasAttribute('aria-busy')){
      regional.reset()
      return
    }
    const change={radius:!timed&&value?String(value):''}
    if(travel)change.drive=timed&&value?String(value):''
    return load(change,true,{tab:'jobs'})
  }
  function refreshChoices(){
    hover=focused=null
    byTime=!!travel?.active
    hints.clear()
    const totals=byTime?range.driveTotals:range.totals
    limits=byTime?intervals:radii
    applied=byTime?range.minutes||0:range.radius
    const suffix=byTime?' min':' km'
    const scope=(byTime?'Estimated driving time':'Straight-line distance')+' from '+origin.name+' · '+countryName(origin.country)+' only'
    picker.setAttribute('aria-label',scope)
    delete picker.dataset.hint
    // A departure without a local job market can only be searched around.
    // Keep positive budgets, even zero-result ones, so filters are reversible.
    picker.classList.toggle('departure',!!origin.originOnly)
    buttons.forEach((b,i)=>{
      b.hidden=i===0&&!!origin.originOnly
      const value=limits[i],total=totals[value],larger=value>applied
      const extra=total-totals[applied]
      b.firstElementChild.textContent=value?value+suffix:'City'
      // A posting can be listed in several towns. Within one unit
      // catchments are nested, so a zero gain means the exact same jobs,
      // even if more places and roads light up. Across units see compare().
      const gain=larger&&extra>0
      const same=extra===0&&total>0
      b.lastElementChild.textContent=gain?'+'+fmt(extra):larger&&same?'Same':fmt(total)
      if(!gain)b.lastElementChild.append(node('span',total===1?' job':' jobs','areaSuffix'))
      // Format once on selection. A stationary mouse may preview one
      // option for many animation frames without changing the query.
      const unit=value?value+(byTime?' min by car':' km'):'City only'
      const delta=extra?' ('+(extra>0?'+':'−')+fmt(Math.abs(extra))+')':''
      const jobs=same?'Same '+(total===1?'job':jobCount(total)):jobCount(total)+delta
      hints.set(value,unit+' · '+jobs)
      delete b.dataset[byTime?'radius':'minutes']
      b.dataset[byTime?'minutes':'radius']=value
      b.toggleAttribute('data-inspecting',false)
      b.classList.toggle('moreJobs',gain)
      b.classList.toggle('sameJobs',larger&&extra===0)
      b.setAttribute('aria-pressed',String(value===applied))
      const description=jobCount(total)+(larger?' · '+(extra?fmt(extra)+' more':'No additional jobs'):'')
      const area=value?'Within '+value+(byTime?' minutes by car from ':' km of ')+origin.name:origin.name+' city only'
      b.setAttribute('aria-label',area+' · '+description)
    })
    const previewTip=discovery&&range.examples?.length?
      (matchMedia('(hover: none)').matches?'Hold a pin for details':'Hover a pin for details'):''
    const scopeNote=byTime?'Town centres · No live traffic':countryName(origin.country)+' · City centers · Straight line'
    const caption=byTime?(atlas.flat()?scopeNote:'Estimated drive · '+scopeNote+(previewTip?' · '+previewTip:'')):
      previewTip?(atlas.flat()?previewTip+' · Straight line':scopeNote+' · '+previewTip):scopeNote
    // Keep the main qualifier in view next to the scale and source link.
    const short=atlas.flat()&&typeof innerWidth==='number'&&innerWidth<=425
    $('#coverage').textContent=short?(byTime?'No live traffic':previewTip||'Straight line'):caption
    $('#coverage').title=byTime?'Driving times are estimates between town centres. No live traffic.':
      scopeNote+'. Gold areas contain matching city centers in this search. Other pins show nearby options.'
    invalidate?.()
  }
  function employer({company,n,logo,brand}){
    const text=company.split(/\s+/).slice(0,2).map(s=>s[0]).join('').toUpperCase()
    const badge=node('span',text,'areaLogo')
    badge.title=company+' · '+jobCount(n)
    badge.setAttribute('role','img')
    badge.setAttribute('aria-label',badge.title)
    if(/^\/(?:map-(?:assets|icons)\/|map\/intake\/[a-f0-9]{24}\.webp$)/.test(logo||'')){
      const img=companyImage(24,brand?.inset)
      img.onerror=()=>img.remove()
      img.src=logo
      badge.append(img)
    }
    return badge
  }
  // Refresh the city card and radius buttons from the same search response. A stale
  // radius must not remain highlighted after changing cities.
  function set(data,redraw){
    invalidate=redraw
    hover=focused=null
    const same=origin?.id===data.city.id
    // A dotted preview becomes a solid search area on confirmation.
    // Interpolate the actual radius, independently of camera zoom.
    previous=same&&range.radius?painted:0
    origin=data.city
    range=data.vicinity
    labelSlots.clear()
    settledTags=null
    const {radius,minutes,towns,employers}=range
    const next=radii.find(km=>km>radius&&range.totals[km]>data.matches)
    // Fit actual reachable points. Never draw a distance circle to
    // represent a time budget. The outer bound is for the camera only.
    preview=radius||next||25
    // City inside Drive time is the neutral comparison state. Fit the
    // available drives once so all three previews can use a stationary
    // camera. Once applied, zoom to the chosen budget for finer detail.
    const extent=minutes||(!radius&&same&&travel?.active&&range.driveTotals?60:0)
    if(extent){
      const ids=new Set(range.drive.filter(([,t])=>t<=extent).map(([id])=>id))
      preview=towns.reduce((km,t)=>ids.has(t.id)?Math.max(km,t.km):km,12)
    }
    opportunities=nearbyDestinations(origin,data.local.places,preview,data.matches)
    if(directions.contains(document.activeElement))$('#cityCanvas').focus({preventScroll:true})
    directions.replaceChildren()
    places=new Map(towns.slice(1).map(p=>[p.id,p]))
    // Leave the busier side of the city free for nearby markers. Keep the
    // side stable across changes in radius and pagination.
    if(!same){
      let east=0
      for(const p of data.local.places){
        const town=places.get(p.id)
        if(town?.extra&&town.km<=preview)east+=Math.sign(Math.sin((p.lon-origin.lon)*rad))*town.extra/Math.max(1,town.km)
      }
      side=east>0?-1:1
    }
    flagLabel(heading,origin.country,(origin.originOnly?'From ':'')+origin.name)
    heading.title=cityLabel(origin)
    const location=minutes?'within a '+minutes+' min drive of '+origin.name:radius?'within '+radius+' km of '+origin.name:'in '+origin.name
    count.textContent=minutes?minutes+' min by car':radius?'Within '+radius+' km':'City only'
    if(!data.matches)count.textContent=minutes?'No jobs · '+minutes+' min':radius?'No jobs · '+radius+' km':'No jobs in city'
    cta.textContent=data.matches?'View '+jobCount(data.matches):'See alternatives'
    card.setAttribute('aria-label',cta.textContent+' '+location)
    const names=employers.map(p=>p.company).join(' · ')
    brands.title=names
    if(employers.some(p=>p.logo))brands.replaceChildren(...employers.map(employer))
    else brands.replaceChildren(node('span',names,'areaNames'))
    for(const [id,time,extra] of range.drive||[]){
      const town=places.get(id)
      if(town)places.set(id,{...town,time,timeExtra:extra})
    }
    // Distance can inspect roads longer than an hour. Validate those
    // destinations against the current centres before drawing a route.
    if(travel&&(range.driveTotals||range.routes)){
      for(const {id,lat,lon} of data.local.places){
        const town=places.get(id)
        if(town)places.set(id,{...town,lat,lon})
      }
    }
    // Keep out-of-area dots available for exploration, but reserve the
    // brightest markers for towns included in the live result list.
    includedTowns=null
    if(discovery&&(radius||minutes)){
      includedTowns=new Set([origin.id])
      for(const town of places.values()){
        if(minutes?town.time<=minutes:town.km<=radius)includedTowns.add(town.id)
      }
    }
    // Keep an itinerary available while inspecting its middle. Both
    // endpoints may be outside the viewport. Choose once per search,
    // with the same small route budget as the visible captions.
    journeys=minutes?[...places.values()].filter(t=>t.time>0&&t.time<=minutes)
      .sort((a,b)=>b.timeExtra-a.timeExtra||b.time-a.time||a.id-b.id).slice(0,6).map(t=>t.id):[]
    app.classList.add('hasVicinity')
    layer.hidden=false
    discovery?.set(data,redraw)
    travel?.set(data,change,redraw,radii,intervals)
    refreshChoices()
    if(!same)card.hidden=true
    hint()
  }

  // Create at most two keyboard-accessible controls. Actual positions
  // depend on the projected city, labels and available sheet space.
  function showDirections(project,x,y,occupied,marks){
    let count=0
    for(const {place,km} of opportunities){
      const box=destinationBox(frame,x,y,project.at(place.lon,place.lat),occupied,marks)
      if(!box)continue
      occupied.push(box)
      let button=directions.children[count]
      if(button?.dataset.city!==String(place.id)){
        const move=action('',event=>{
          if(!selected()||$('#explorer').hasAttribute('aria-busy'))return
          if(event.detail===0)$('#cityCanvas').focus({preventScroll:true})
          chooseCity(place)
        },'areaFlight')
        const arrow=node('span','→','flightArrow')
        arrow.setAttribute('aria-hidden','true')
        const distance=Math.round(km)+' km'
        const jobs=jobCount(place.n)
        move.append(arrow,node('strong',cityLabel(place)),node('small',distance+' · '+jobs))
        move.title='View '+jobs+' in '+cityLabel(place)+' · '+distance+' from '+origin.name+' in a straight line'
        move.setAttribute('aria-label',move.title)
        move.dataset.city=place.id
        if(button)button.replaceWith(move)
        else directions.append(move)
        button=move
      }
      button.style.width=box.width+'px'
      button.style.transform='translate3d('+box.x+'px,'+box.y+'px,0)'
      button.firstElementChild.style.transform='rotate('+box.angle+'rad)'
      if(++count>=(frame.narrow?1:2))break
    }
    while(directions.children.length>count)directions.lastElementChild.remove()
    directions.hidden=!count
  }

  function focus(w,h,top,bottom,unit,base){
    const phone=atlas.flat()
    const short=phone&&h<248
    const right=w-(phone&&!short?56:8)
    let floor=h-bottom-56
    floor-=travel?.layout(w,floor-top)||0
    const room=floor-top
    const narrow=w<510
    const compact=room<(narrow?122:141)
    // Keep enough width for five-digit totals on narrow phones.
    const sample=discovery?.layout(w,h,room)
    layer.classList.toggle('docked',!!sample?.dock)
    if(sample?.dock)floor-=sample.height+8
    cardWidth=sample?.width||limit(Math.floor(right*.45),140,narrow?154:208)
    cardHeight=sample?.height||(compact?80:narrow?114:136)
    card.classList.toggle('compact',compact)
    card.classList.toggle('narrow',narrow)
    card.style.width=cardWidth+'px'
    card.style.height=cardHeight+'px'
    picker.style.bottom=bottom+6+'px'
    frame={w,h,top,right,floor,narrow,compactTags:compact||right<285,dock:sample?.dock}
    const roomX=right-cardWidth-24
    let x=sample?.dock?right*.52:side>0?roomX*.58:right-roomX*.58
    // On the shortest split maps keep one full label row above the pin.
    let y=top+(floor-top)*(compact&&room<112 ? .71 : .5)
    // Keep room for context outside the ring even on a short phone.
    const size=sample?.dock?Math.min((floor-top)*.48,right*.56):Math.max(22,Math.min(room*.45,roomX*.44,floor-y))
    frame.gap=Math.min(size*.92,roomX*.42+12)
    frame.detail=Math.min(48,size*.64)
    const r=size*(preview===25?.78:preview===50?.9:1)/Math.sin(preview/kmEarth)
    let z=Math.max(base*.85,r/unit)
    if(byTime&&travel?.driveFrameOffset){
      // One posting may name several towns. With no extra job in
      // range, still keep its alternative locations in the frame.
      const duration=range.minutes||60
      const sharedOnly=range.driveTotals[duration]===range.driveTotals[0]
      // Only a confirmed interval frames the network. A preview is an
      // inspection, so it leaves the camera and the pointer target alone.
      const fit=!!range.minutes
      const left=sample?.dock||side>0?6:cardWidth+24
      const width=sample?.dock?right-6:roomX-6
      const [dx,dy,scale]=travel.driveFrameOffset(origin,places,duration,unit*z,
        fit?width:sample?.dock?right:roomX,floor-top,sharedOnly,sample?.dock,fit)
      if(scale)z=Math.max(base*.85,z*scale)
      if(fit&&scale){
        x=left+width/2
        y=(top+floor)/2
        // The job card sits alongside the fitted roads, regardless of
        // how far the departure moved away from the screen centre.
        frame.gap=Math.max(frame.gap,side>0?right-cardWidth-x-dx:x+dx-cardWidth-6)
      }
      x+=dx;y+=dy
    }
    this.zoom=z
    frame.center={x,y,r:unit*z}
    const lat=origin.lat*rad
    const dx=Math.asin(limit((x-w/2)/(unit*z*Math.cos(lat)),-.98,.98))
    const a=Math.sin(lat),b=Math.cos(lat)*Math.cos(dx)
    const dy=(y-(h+top-bottom)/2)/(unit*z)
    return {x:origin.lon-dx/rad,y:limit((Math.atan2(a,b)+Math.asin(limit(dy/Math.hypot(a,b),-1,1)))/rad,-89.5,89.5),z}
  }

  // Project the search radius with the active camera. The decorative ring and the
  // counts below the map refer to the same distance in kilometers.
  function ring(g,project,x,y,pixels,km,proposed=!range.radius){
    // Project a small circle on the sphere, including at high latitudes.
    const lat=origin.lat*rad,a=Math.sin(lat),b=Math.cos(lat)
    const c=Math.cos(km/kmEarth),s=Math.sin(km/kmEarth)
    g.beginPath()
    for(let i=0;i<96;i++){
      const angle=i*Math.PI/48
      const d=a*c+b*s*Math.cos(angle)
      const lon=origin.lon+Math.atan2(Math.sin(angle)*s*b,c-a*d)/rad
      const [u,v]=project.at(lon,Math.asin(limit(d,-1,1))/rad)
      if(i)g.lineTo(u,v);else g.moveTo(u,v)
    }
    g.closePath()
    const light=g.createRadialGradient(x,y,0,x,y,pixels)
    light.addColorStop(0,'#ffb73f29')
    light.addColorStop(.76,'#ffb73f06')
    light.addColorStop(1,'#ffbd5920')
    g.fillStyle=light
    g.fill()
    // The radius must remain readable across dense road grids and water.
    // Draw the same dashes in the casing to preserve preview vs applied.
    if(proposed)g.setLineDash([4,5])
    g.strokeStyle='#1a120bd9';g.lineWidth=3.5;g.stroke()
    g.strokeStyle=proposed?'#ffda9ebd':'#ffd38cf0'
    g.lineWidth=1.7
    g.stroke()
    g.setLineDash([])
  }

  function pin(g,x,y,r,additional=false,opacity=1){
    const alpha=g.globalAlpha
    if(opacity<1)g.globalAlpha*=opacity
    const glow=g.createRadialGradient(x,y,0,x,y,r*4)
    glow.addColorStop(0,'#fff6d8');glow.addColorStop(.26,additional?'#63edc7db':'#ffb439bb');glow.addColorStop(1,'#ff931900')
    g.fillStyle=glow;g.fillRect(x-4*r,y-4*r,r*8,r*8)
    if(opacity<1)g.globalAlpha=alpha
    g.beginPath();g.arc(x,y,r,0,2*Math.PI)
    g.lineWidth=3.1;g.strokeStyle='#211609b3';g.stroke()
    g.strokeStyle=additional?'#9df4d7':'#ffda91';g.lineWidth=1.4;g.stroke()
    g.beginPath();g.arc(x,y,r*.45,0,2*Math.PI)
    g.fillStyle='#fff9df';g.fill()
  }

  function placeCard(x,y){
    const {top,right,floor,narrow}=frame
    if(frame.dock){
      const left=Math.round((frame.w-cardWidth)/2)
      card.hidden=false
      card.style.transform='translate3d('+left+'px,'+(floor+8)+'px,0)'
      return {x:left,y:floor+8,width:cardWidth,height:cardHeight}
    }
    const y0=limit(y-cardHeight*.6,top+3,floor-cardHeight-3)
    const gapMin=narrow?16:30
    let box
    if(y>=top&&y<=floor&&floor-top>=cardHeight+4){
      // A city close to a coast may have room only on the inland side.
      // Keep the preferred side until it no longer fits, then try the other.
      for(const sign of [side,-side]){
        const space=sign>0?right-x-cardWidth:x-cardWidth-6
        if(space<gapMin)continue
        const gap=Math.min(space,Math.max(gapMin,frame.gap))
        const left=sign>0?x+gap:x-gap-cardWidth
        box={x:left,y:y0,width:cardWidth,height:cardHeight}
        break
      }
    }
    if(!box){card.hidden=true;return null}
    const left=box.x
    card.hidden=false
    card.style.transform='translate3d('+left+'px,'+y0+'px,0)'
    return box
  }
  function tag(g,p,town,originX,originY,occupied,grid,moving,first,inspecting,timed,fallback,bright){
    const prior=labelSlots.get(p.id)
    const {top,right,floor,narrow}=frame
    const value=timed?town.time:town.km
    const label=timed?'~'+value+' min':town.km<1?'<1 km':Math.round(town.km)+' km'
    // The label opens one town. The picker de-duplicates the entire area.
    const gain=inspecting&&value>applied&&(timed?town.timeExtra:town.extra)
    const featured=!inspecting&&discovery?.workplace===p.id
    const included=inspecting&&!gain
    const font='600 '+(narrow?12:13)+'px Inter, sans-serif'
    const mono='11px Mono, monospace'
    const sign=p.x<originX?-1:1,up=p.y<originY?-1:1
    const near=frame.compactTags?16:10
    const important=m=>m.n>=50||m.screenIndex<18||bright?.has(m.id)
    function fit(small,cost){
      if(moving&&prior&&Boolean(prior[3])!==small)return
      const detail=label+' · '+(gain?'+'+fmt(gain):included?value<=applied?'in list':'+0':frame.compactTags||small?fmt(p.n):jobCount(p.n))
      const icon=!small&&!frame.compactTags&&(!narrow||first)&&discovery?.sample(p.id)?30:0
      const titleWidth=Math.min(narrow?108:168,frame.textWidth(font,p.name))
      const width=Math.ceil(Math.max(frame.textWidth(mono,detail),titleWidth))+18+icon
      const height=small?38:44
      const options=prior&&Boolean(prior[3])===small?[prior]:[]
      if(!moving||!prior){
        if(travel)options.push(...travel.areaLabelSlots(sign,up,near,small))
        else{
          const sides=[[sign,up],[sign,-up],[0,up],[0,-up],[-sign,up],[-sign,-up],[sign,0],[-sign,0]]
          for(const d of discovery?[near,27,46,66,85]:[near,27,46]){
            for(const [h,v] of sides)options.push([h,v,d,false])
          }
        }
      }
      let best
      for(const slot of options){
        const [h,v,gap]=slot
        const x=limit(p.x+h*gap-width*(1-h)/2,6,right-width)
        const y=limit(p.y+v*(slot[4]??gap)-height*(1-v)/2,top+4,floor-height-3)
        if(x<5||y<top+2||y+height>floor)continue
        const preference=slot===prior?16:0
        // Discard weaker candidates before testing any pins or roads.
        // Rectangle distance bounds the distance to its rounded corners.
        if(cost!==Infinity){
          const dx=limit(p.x,x,x+width)-p.x,dy=limit(p.y,y,y+height)-p.y
          if(cost+preference<=0||dx*dx+dy*dy>=(cost+preference+1)**2)continue
        }
        if(Math.hypot(limit(originX,x,x+width)-originX,limit(originY,y,y+height)-originY)<13)continue
        const box={m:p,x,y,width,height,slot}
        const leader=labelLeader(p.x,p.y,box,8,occupied)
        if(!leader)continue
        box.leader=leader
        const hidden=grid.obscured(box)
        if(discovery?hidden&&(!moving||slot!==prior):hidden>2&&!first){
          if(!small||hidden>(fallback?5:2)||grid.obscured(box,important))continue
        }
        const span=Math.hypot(p.x-leader.x,p.y-leader.y)
        let score=hidden*42+span-preference
        if(score>=cost)continue
        const clashes=travel&&options.length>1?travel.areaLeaderPenalty(leader,grid,important,occupied):0
        score+=clashes
        if(score>=cost)continue
        const overlap=roadView?.plan?.crosses(box)
        if(overlap)score+=72
        if(score>=cost)continue
        const adjacent=travel&&options.length>1?travel.areaLabelSpacing(box,grid,important,span,frame,originX,originY,occupied):0
        if(adjacent===Infinity)continue
        // Keep an otherwise valid slot below the first pass threshold.
        if(adjacent)score+=Math.min(adjacent,Math.max(0,200-score)*.7)
        if(score>=cost)continue
        cost=score;best={box,score,detail,icon,small}
        if(!hidden&&!overlap&&!clashes&&!adjacent&&(slot===prior||gap===near&&!slot[4]))break
      }
      return best
    }
    // Preserve the familiar position on a pan. At rest prefer a shorter
    // compact label to a line through another town. A tiny map gets a
    // second pass if none of the most important towns fit the first.
    const strict=!!travel&&!moving&&!fallback
    let best=fit(fallback,strict?200:Infinity)
    if(strict&&(!best||best.score>55))best=fit(true,(best?.score??200)-16)||best
    if(!best)return
    const {box,small,icon,detail}=best
    const {x,y,width,height,slot,leader}=box
    labelSlots.set(p.id,slot)
    g.beginPath();g.moveTo(p.x,p.y);g.lineTo(leader.x,leader.y)
    if(travel)travel.areaDestination(g,p,gain,included)
    g.strokeStyle=gain||featured?'#96f4d2':included?'#c5b79eab':'#ffd18eae';g.lineWidth=gain||featured?1.6:1
    if(!travel)g.stroke()
    g.beginPath();g.roundRect(x,y,width,height,9)
    g.fillStyle=gain||featured?'#0c2b22fc':'#110e0bfa';g.fill();g.stroke()
    g.textBaseline='middle'
    if(icon)discovery.badge(g,p.id,x+8,y+10.5)
    g.fillStyle='#fff8e9';g.font=font;g.fillText(p.name,x+9+icon,y+(small?13:14),width-18-icon)
    g.fillStyle=gain||featured?'#a4ffdc':included?'#e2d8c6':'#ffd99b';g.font=mono;g.fillText(detail,x+9+icon,y+(small?27:31))
    return box
  }

  // Paint the city card and nearby labels against the current frame. The available
  // rectangle changes as the mobile results sheet expands.
  let browsing=false
  function paint(g,project,r,marks,t,flying,detail=0,gridFor,moving=false,textWidth){
    // Share the map’s bounded, font-aware metrics cache. During a zoom
    // we try many more labels than we end up drawing in a dense city.
    frame.textWidth=textWidth
    roadView=null
    const [x,y,z]=project.at(origin.lon,origin.lat)
    const {w,narrow}=frame
    const u=t*t*(3-2*t)
    // Use the flight for the download. Wait until the map actually
    // moves, with room for destinations, in case the city is replaced.
    if(t>.12&&t<1&&frame.floor>frame.top+70)travel?.approachRoads()
    if(t===1)previous=preview
    painted=previous?previous+(preview-previous)*u:preview
    const reveal=range.radius&&!previous ? .15+.85*u : 1
    const pixels=r*Math.sin(painted/kmEarth)
    // A solid circle is a filter, a dashed circle is only a preview.
    // City-only searches have no geographic radius.
    const inspect=hover??focused
    const looking=!flying&&inspect!==null&&inspect!==applied
    const timed=byTime
    // City is a real zero-minute selection. Only a deliberate preview
    // may show a larger network before a time limit is applied.
    const timeLimit=timed?(looking?inspect:applied):0
    if(looking){
      const caption=hints.get(inspect)
      if(picker.dataset.hint!==caption)picker.dataset.hint=caption
      for(const [i,b] of buttons.entries())b.toggleAttribute('data-inspecting',limits[i]===inspect)
    }else if(picker.hasAttribute('data-hint')){
      delete picker.dataset.hint
      for(const b of buttons)b.removeAttribute('data-inspecting')
    }
    // Keep the country, its context labels and its exposure independent
    // of the detail lens. Cross-fade only the circle around the city.
    obstacles=[]
    // Switch to the normal city labels when the visitor is looking beyond
    // the selected area. Different exit and re-entry thresholds keep a
    // small trackpad wobble from making the card flicker.
    const center=frame.center
    const distance=Math.max(Math.abs(x-center.x)/w,Math.abs(y-center.y)/Math.max(1,frame.floor-frame.top))
    // Panning along a commute does not end it. Keep routes and travel
    // labels independent of the origin card, including a zoom into a
    // stretch of road between two offscreen towns. Only switch back to
    // overview labels when the entire neighbourhood is out of view.
    const visible=z>0&&x>=0&&y>=frame.top&&x<=w&&y<=frame.floor
    const reach=timed&&timeLimit?pixels*1.35:0
    const network=reach>0&&z>0&&x>=-reach&&x<=w+reach&&y>=frame.top-reach&&y<=frame.floor+reach
    browsing=!network&&!flying&&(r<center.r*(browsing?.76:.64)||distance>(browsing?.23:.32))
    if((!network&&!visible)||pixels<=frame.detail*.5){
      directions.hidden=true
      card.hidden=true
      discovery?.show(null)
      return flying?[]:null
    }
    const intensity=limit((pixels/frame.detail-.5)*2,0,1)
    if(range.radius&&!(looking&&byTime)){
      g.save()
      g.globalAlpha*=intensity*(1-detail*.42)
      ring(g,project,x,y,pixels*reveal,painted*reveal)
      g.restore()
    }
    if(looking&&inspect&&!byTime){
      const next=r*Math.sin(inspect/kmEarth)
      g.save()
      ring(g,project,x,y,next,inspect,true)
      g.restore()
    }
    if(browsing){directions.hidden=card.hidden=true;discovery?.show(null);return null}
    const box=intensity===1&&(visible||frame.dock)&&placeCard(x,y)
    discovery?.show(box,moving)
    if(!box){
      directions.hidden=card.hidden=true
      if(!network)return flying?[]:null
    }
    g.save()
    const occupied=obstacles=box?[box]:[],tags=[]
    // The preview caption is a CSS pseudo-element centred just above the
    // picker. Reserve its footprint as we do for the job card. Measuring
    // text here avoids a synchronous DOM layout on each pointer change.
    if(looking&&!frame.dock){
      const width=Math.ceil(textWidth('500 12px Inter,sans-serif',picker.dataset.hint))+34
      occupied.push({x:(w-width)/2,y:frame.floor-36,width,height:44})
    }
    // At country scale there can be thousands of pins. Only index
    // them on a frame that actually has room for a destination.
    const grid=gridFor(marks)
    if(discovery)frame.grid=grid
    const comparing=!!discovery&&looking&&inspect>applied
    // When extending a range, give newly reachable jobs first choice
    // of scarce label slots. A large city already in the list should not
    // crowd out the very places a longer commute would add.
    function priority(p){
      const town=places.get(p.id)
      const extra=timed?town.timeExtra:town.extra
      const newJobs=comparing&&(timed?town.time:town.km)>applied&&extra>0
      return (newJobs?1e9:0)+extra
    }
    const holding=moving&&!flying&&travel&&!looking&&settledTags?.limit===applied
    const towns=marks.filter(p=>{
      const town=places.get(p.id)
      // A caption clamped to the edge of the screen cannot stand in for
      // an endpoint hidden behind the job card, time picker or breadcrumb.
      // During a preview keep the camera fixed and show a visible trip.
      // The toolbar already has a safety margin. Use the last 6px of
      // it on a drag so a marker at the edge can return without a swap.
      const edge=holding&&settledTags.ids.includes(p.id)?frame.right:frame.right-6
      if(travel&&(p.x<6||p.x>edge||p.y<frame.top+6||p.y>frame.floor-6||
        occupied.some(b=>p.x>=b.x-6&&p.x<=b.x+b.width+6&&p.y>=b.y-6&&p.y<=b.y+b.height+6)))return false
      return town&&p.id!==origin.id&&(town.extra||discovery)&&
        (timed?town.time<=timeLimit:town.km<=(looking?inspect:painted*reveal)+.00001)
    }).sort((a,b)=>priority(b)-priority(a)||a.id-b.id)
    const labelLimit=timed?timeLimit:looking?inspect:range.radius
    travel?.prioritizeOuterTowns(towns,places,labelLimit,applied,looking,narrow,timed)
    // Reserve room for the card and controls before adding labels to
    // large displays. Small phones and distance mode keep their budget.
    const available=(frame.right-(frame.dock?0:cardWidth+24))*(frame.floor-frame.top)
    const tallPhone=timed&&frame.dock&&frame.right>=316&&frame.floor-frame.top>=365
    const capacity=narrow?(tallPhone?3:2):timed?limit(Math.floor(available/118000)+2,5,9):5
    frame.roadLimit=capacity+1
    if(timed&&!looking&&travel&&capacity>2)travel.spreadDriveLabels(towns,places,x,y,capacity)
    // Use likely label destinations before placing the text, then pass
    // only the labels which fit to the final projection below.
    if((range.driveTotals||range.routes)&&travel&&!flying){
      roadView={project,frame,places,origin,timed,timeLimit,applied,looking,
        tags:towns.slice(0,capacity).map(p=>p.id)}
      if(!moving)roadView.plan=travel.plan(roadView,discovery.workplace)
    }
    // Each dot is a city, not a route. The ring expresses the radius.
    // Only the focused city and its own card need a connector.
    const featured=towns.slice(0,12)
    for(const p of featured){
      const town=places.get(p.id)
      // Inside the larger origin glow or within a neighbour's halo,
      // shrink just the light. The pin and its hit target remain in place.
      let space=Math.min(1,((p.x-x)**2+(p.y-y)**2)/29**2)
      for(const q of featured)if(q!==p)space=Math.min(space,((p.x-q.x)**2+(p.y-q.y)**2)/18**2)
      const additional=comparing&&(timed?town.time>applied&&town.timeExtra:town.km>applied&&town.extra)
      pin(g,p.x,p.y,2.4+1.4*space,additional,.12+.88*space)
    }
    if(box&&!frame.dock){
      const link=labelLeader(x,y,box,14,[])
      if(link){
        box.leader=link
        g.strokeStyle='#ffdd99a0';g.lineWidth=1;g.beginPath();g.moveTo(x,y);g.lineTo(link.x,link.y);g.stroke()
      }
    }
    if(visible)pin(g,x,y,8)
    // Large metropolitan areas can have hundreds of interactive towns
    // under the same budget. Try the normal labels first. Only if they
    // do not fit, drop their logos and allow a few faint background
    // dots under an opaque label. Keep the 12 emphasized pins, towns
    // with many postings and the highest ranked places accessible.
    const bright=travel?new Set(featured.map(p=>p.id)):null
    // A drag is not a new search. Keep the same targets, their order and
    // compact sizes until a pin or its label stops fitting the viewport.
    if(holding){
      for(const id of settledTags.ids){
        const p=towns.find(t=>t.id===id)
        if(!p)continue
        const small=Boolean(labelSlots.get(id)?.[3])
        const kept=tag(g,p,places.get(id),x,y,occupied,grid,moving,id===settledTags.ids[0],false,timed,small,bright)
        if(kept){tags.push(kept);occupied.push(kept)}
      }
    }
    function captions(small){
      function add(p){
        if(tags.some(t=>t.m===p))return false
        const label=tag(g,p,places.get(p.id),x,y,occupied,grid,moving,!tags.length,comparing,timed,small,bright)
        if(!label)return false
        tags.push(label)
        occupied.push(label)
        return true
      }
      // Prefer a destination with room to pan a few pixels before the
      // toolbar covers it. Edge towns still participate in the normal pass.
      if(travel&&!tags.length)travel.tryOuterTown(towns,places,labelLimit,p=>
        p.x>=18&&p.x<=frame.right-18&&p.y>=frame.top+18&&p.y<=frame.floor-18&&add(p),timed)
      for(const p of towns.slice(0,small?32:18)){
        if(tags.length>=capacity)break
        add(p)
      }
    }
    // A few pixels can briefly open a second slot. Avoid inserting a
    // new destination for one frame in a dense city. A longer drag or
    // a settled camera can choose new destinations as usual.
    const shortPan=holding&&settledTags.ids.length&&Math.hypot(x-settledTags.x,y-settledTags.y)<24
    if(!shortPan){
      captions(false)
      if(travel&&tags.length<capacity)captions(true)
    }
    if(!moving&&travel&&!looking)settledTags={x,y,limit:applied,ids:tags.map(t=>t.m.id)}
    // Keep larger markers clear when positioning captions and edge controls.
    for(const p of towns.slice(0,12)){
      occupied.push({x:p.x-4,y:p.y-4,width:8,height:8})
    }
    if(!timed&&!flying&&box&&!frame.compactTags)showDirections(project,x,y,occupied,marks)
    else directions.hidden=true
    g.restore()
    if(roadView){
      roadView.tags=tags.map(tag=>tag.m.id)
      // A tiny split screen may have no caption space at all. Still
      // connect one visible bright pin. A longer preview should always
      // illustrate a gain if one fits on the map.
      if(timed&&towns.length){
        const gain=id=>places.get(id).time>applied&&places.get(id).timeExtra>0
        if(!roadView.tags.length)roadView.tags.push(towns[0].id)
        if(comparing&&!roadView.tags.some(gain)){
          const extra=towns.slice(0,12).find(p=>gain(p.id))
          if(extra)roadView.tags.unshift(extra.id)
        }
      }
      // Preserve the main branches when panning past a caption or
      // zooming between stops. The renderer deduplicates shared arcs.
      if(timed&&!looking&&journeys.length){
        // Remember the fitted branches, so zooming into a remote part
        // of a route cannot swap it for a busier offscreen destination.
        if(!moving&&t===1&&distance<.01&&Math.abs(center.r-r)<1&&roadView.tags.length){
          journeys=[...new Set([...roadView.tags,...journeys])].slice(0,frame.roadLimit)
        }
        for(const id of journeys){
          if(roadView.tags.length>=frame.roadLimit)break
          if(!roadView.tags.includes(id))roadView.tags.push(id)
        }
      }
      if(visible)obstacles.push({x:x-8,y:y-8,width:16,height:16})
    }
    return tags
  }
  cityControls.boundaries=cityBoundaries
  cityControls.vicinity={
    set,focus,paint,showJobs,hint,
    // Failed interval changes leave the previous workplace selected.
    // Cancel only the tentative keyboard or pointer highlight.
    cancelPreview(){hover=focused=null;invalidate?.()},
    preview(job){discovery?.preview(job)},
    // Use the visible job's town centre. A tiny mint dot mirrors the
    // distance line on the card, including a job with no room for a
    // full name tag. The city still owns the same single tap target.
    markSample(g,marks,pointed,labels){
      const id=discovery?.workplace
      if(!id||pointed&&pointed!==id||roadView?.looking)return
      const p=marks.find(m=>m.id===id)
      if(!p||p.x<7||p.x>frame.right-7||p.y<frame.top+7||p.y>frame.floor-7)return
      const here=marks.find(m=>m.id===origin.id)
      if(here&&Math.hypot(p.x-here.x,p.y-here.y)<15)return
      if((labels||obstacles).some(b=>b.width>8&&containsPoint(b,p.x,p.y,6)))return
      g.beginPath();g.arc(p.x,p.y,5,0,Math.PI*2)
      g.strokeStyle='#101916';g.lineWidth=3.5;g.stroke()
      g.fillStyle='#8ff0d6';g.fill()
    },
    trace(now,shown,pointed,tip,labels,paused){
      if(roadView?.timed&&pointed===origin?.id)pointed=0
      return travel?.trace(shown?roadView:null,pointed,discovery?.workplace,labels||obstacles,tip,now,paused)
    },
    advanceRoads(now,paused){return travel?.tick(now,paused)},
    inspectSpot(point,anchor,held){
      // These are the same centre distances and estimated drive minutes
      // used by the selectors. Hover and hold do no routing or lookups.
      discovery?.inspect(point,anchor,frame,obstacles,held,places?.get(point?.id))
    },
    get inspecting(){return discovery?.inspecting},
    approaching(x,y){return discovery?.approaching(x,y)},
    dismissTime(){return travel?.dismiss()},
    retryRoads:travel?.retryRoads,
    // The full-width mobile card and picker obscure the bottom of the
    // map. Leave a margin beyond the card edge for the worker's 52px fade.
    // Once the visitor pans away from the city the map needs its full height.
    terrainInset(r){
      if(!frame?.dock||browsing||layer.hidden||r<frame.center.r*.76)return 0
      return Math.max(0,frame.h-frame.floor-68)
    },
    get floor(){return frame?.floor},
    get minutes(){return range?.minutes},
    highlighted(r){
      if(includedTowns&&frame&&(range?.minutes||r>=frame.center.r*.64))return includedTowns
    },
    describe(p){
      const km=citySeparationKm(origin,p)
      const distance=km<1?'<1 km':fmt(Math.round(km))+' km'
      const minutes=places.get(p.id)?.time
      const label=byTime?(minutes?'~'+minutes+' min':'No estimate'):distance
      return label+' · '+jobCount(p.n)
    },
    get occupied(){return obstacles},
    get roadPlan(){return roadView?.plan},
    get radius(){return range?.radius},
    hide(){
      discovery?.hide()
      invalidate=null;hover=focused=null;browsing=false
      layer.hidden=true
      delete picker.dataset.hint
      for(const b of buttons)b.removeAttribute('data-inspecting')
      origin=range=includedTowns=roadView=null
      journeys=[]
      obstacles=[]
      directions.replaceChildren()
      app.classList.remove('hasVicinity')
    }
  }
})()
