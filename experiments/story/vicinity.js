'use strict'
// City selection links a geographic focus, the current result sheet and one radius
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
  const directions=node('div','','areaDirections')
  directions.setAttribute('role','group')
  directions.setAttribute('aria-label','Explore jobs in nearby cities')
  const jobCount=n=>fmt(n)+(n===1?' job':' jobs')
  const limit=(v,min,max)=>Math.max(min,Math.min(v,max))
  picker.setAttribute('role','group')
  const buttons=radii.map(km=>{
    const button=action('',()=>change(km),'areaOption')
    button.append(node('span',km?km+' km':'City'),node('small','','areaValue'))
    button.dataset.radius=km
    picker.append(button)
    return button
  })
  card.append(heading,count,brands,cta)
  layer.hidden=true
  layer.append(card,picker,directions)
  $('.regional').append(layer)

  const sheetCount=$('#sheetTotal'),handle=node('span','','areaTotal'),lift=node('span','↑','areaLift')
  lift.setAttribute('aria-hidden','true')
  sheetCount.before(handle)
  handle.append(lift,sheetCount)
  let origin,range,places,frame,side,preview,previous,painted,cardWidth,cardHeight
  let obstacles=[],opportunities=[]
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
  function change(km){
    if(!selected()||!origin||!radii.includes(km))return
    if(km===range.radius&&view==='jobs'&&!$('#explorer').hasAttribute('aria-busy')){
      regional.reset()
      return
    }
    load({radius:km?String(km):''},true,{tab:'jobs'})
  }
  function employer({company,n,logo,brand}){
    const text=company.split(/\s+/).slice(0,2).map(s=>s[0]).join('').toUpperCase()
    const badge=node('span',text,'areaLogo')
    badge.title=company+' · '+jobCount(n)
    badge.setAttribute('role','img')
    badge.setAttribute('aria-label',badge.title)
    if(/^\/map-(assets|icons)\//.test(logo||'')){
      const img=companyImage(24,brand?.inset)
      img.onerror=()=>img.remove()
      img.src=logo
      badge.append(img)
    }
    return badge
  }
  // Refresh the city card and radius buttons from the same search response. A stale
  // radius must not remain highlighted after changing cities.
  function set(data){
    const same=origin?.id===data.city.id
    // A dotted preview becomes a solid search area on confirmation.
    // Interpolate the actual radius, independently of camera zoom.
    previous=same&&range.radius?painted:0
    origin=data.city
    range=data.vicinity
    const {radius,totals,towns,employers}=range
    const next=radii.find(km=>km>radius&&totals[km]>data.matches)
    preview=radius||next||25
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
    flagLabel(heading,origin.country,origin.name)
    heading.title=cityLabel(origin)
    const location=radius?'within '+radius+' km of '+origin.name:'in '+origin.name
    count.textContent=radius?'Within '+radius+' km':'City only'
    if(!data.matches)count.textContent=radius?'No jobs · '+radius+' km':'No jobs in city'
    cta.textContent=data.matches?'View '+jobCount(data.matches):'See alternatives'
    card.setAttribute('aria-label',cta.textContent+' '+location)
    const names=employers.map(p=>p.company).join(' · ')
    brands.title=names
    if(employers.some(p=>p.logo))brands.replaceChildren(...employers.map(employer))
    else brands.replaceChildren(node('span',names,'areaNames'))
    const scope='Straight-line distance from '+origin.name+' · '+countryName(origin.country)+' only'
    picker.setAttribute('aria-label',scope)
    picker.title=scope
    buttons.forEach((b,i)=>{
      const km=radii[i],total=totals[km],extra=total-data.matches
      // Only larger areas display a gain, always relative to this search.
      const larger=km>radius
      b.lastElementChild.textContent=larger?'+'+fmt(extra):jobCount(total)
      b.classList.toggle('moreJobs',larger&&extra>0)
      b.classList.toggle('sameJobs',larger&&extra===0)
      b.setAttribute('aria-pressed',String(km===radius))
      b.title=jobCount(total)+(larger?' · '+(extra?fmt(extra)+' more':'No additional jobs'):'')
      b.setAttribute('aria-label',(km?'Within '+km+' km of '+origin.name:origin.name+' city only')+' · '+b.title)
    })
    $('#coverage').textContent=countryName(origin.country)+' · City centers · Straight line'
    $('#coverage').title='Gold areas contain matching city centers in this search. Other pins show nearby options.'
    app.classList.add('hasVicinity')
    layer.hidden=false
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
    const floor=h-bottom-56,room=floor-top
    const narrow=w<510
    const compact=room<122
    // Keep enough width for five-digit totals on narrow phones.
    cardWidth=limit(Math.floor(right*.45),140,narrow?154:208)
    cardHeight=compact?80:narrow?114:136
    card.classList.toggle('compact',compact)
    card.classList.toggle('narrow',narrow)
    card.style.width=cardWidth+'px'
    card.style.height=cardHeight+'px'
    picker.style.bottom=bottom+6+'px'
    frame={w,h,top,right,floor,narrow,compactTags:compact||right<285}
    const roomX=right-cardWidth-24
    const x=side>0?roomX*.58:right-roomX*.58
    // On the shortest split maps keep one full label row above the pin.
    const y=top+room*(compact&&room<112 ? .71 : .5)
    // Keep room for context outside the ring even on a short phone.
    const size=Math.max(22,Math.min(room*.45,roomX*.44,floor-y))
    frame.gap=Math.min(size*.92,roomX*.42+12)
    frame.detail=Math.min(48,size*.64)
    const r=size*(preview===25?.78:preview===50?.9:1)/Math.sin(preview/kmEarth)
    const z=this.zoom=Math.max(base*.85,r/unit)
    const lat=origin.lat*rad
    const dx=Math.asin(limit((x-w/2)/(unit*z*Math.cos(lat)),-.98,.98))
    const a=Math.sin(lat),b=Math.cos(lat)*Math.cos(dx)
    const dy=(y-(h+top-bottom)/2)/(unit*z)
    return {x:origin.lon-dx/rad,y:limit((Math.atan2(a,b)+Math.asin(limit(dy/Math.hypot(a,b),-1,1)))/rad,-89.5,89.5),z}
  }

  // Project the search radius with the active camera. The decorative ring and the
  // counts below the map refer to the same distance in kilometers.
  function ring(g,project,x,y,pixels,km){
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
    light.addColorStop(0,'#ffb73f47')
    light.addColorStop(.76,'#ffb73f08')
    light.addColorStop(1,'#ffbd5924')
    g.fillStyle=light
    g.fill()
    g.strokeStyle=range.radius?'#ffd18ace':'#ffd18a92'
    g.lineWidth=1.3
    if(!range.radius)g.setLineDash([4,5])
    g.stroke()
    g.setLineDash([])
  }

  function pin(g,x,y,r){
    const glow=g.createRadialGradient(x,y,0,x,y,r*4)
    glow.addColorStop(0,'#fff6d8');glow.addColorStop(.26,'#ffb439bb');glow.addColorStop(1,'#ff931900')
    g.fillStyle=glow;g.fillRect(x-4*r,y-4*r,r*8,r*8)
    g.beginPath();g.arc(x,y,r,0,2*Math.PI)
    g.strokeStyle='#ffda91';g.lineWidth=1.4;g.stroke()
    g.beginPath();g.arc(x,y,r*.45,0,2*Math.PI)
    g.fillStyle='#fff9df';g.fill()
  }

  function placeCard(x,y){
    const {top,right,floor,narrow}=frame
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
  function tag(g,p,town,originX,originY,occupied){
    const {top,right,floor,narrow}=frame
    const label=town.km<1?'<1 km':Math.round(town.km)+' km'
    const detail=label+' · +'+(frame.compactTags?fmt(town.extra):jobCount(town.extra))
    const font='600 '+(narrow?11:13)+'px Inter, sans-serif'
    const mono=(narrow?10:11)+'px Mono, monospace'
    g.font=mono
    const countWidth=g.measureText(detail).width
    g.font=font
    const width=Math.ceil(Math.max(countWidth,Math.min(narrow?108:168,g.measureText(p.name).width)))+18,height=44
    const sign=p.x<originX?-1:1,up=p.y<originY?-1:1
    for(const [h,v] of [[sign,up],[sign,-up],[0,up],[0,-up],[-sign,up],[-sign,-up]]){
      const x=limit(p.x+h*10-width*(1-h)/2,6,right-width)
      const gap=frame.compactTags?16:9
      const y=limit(p.y+v*gap-height*(1-v)/2,top+4,floor-height-3)
      if(x<5||y<top+2||y+height>floor||Math.hypot(limit(originX,x,x+width)-originX,limit(originY,y,y+height)-originY)<13)continue
      const box={m:p,x,y,width,height}
      const leader=labelLeader(p.x,p.y,box,8,occupied)
      if(!leader)continue
      box.leader=leader
      g.strokeStyle='#ffcf8899';g.lineWidth=1
      g.beginPath();g.moveTo(p.x,p.y);g.lineTo(leader.x,leader.y);g.stroke()
      g.beginPath();g.roundRect(x,y,width,height,9)
      g.fillStyle='#110e0bf5';g.fill();g.stroke()
      g.textBaseline='middle'
      g.fillStyle='#fff8e9';g.font=font;g.fillText(p.name,x+9,y+14,width-18)
      g.fillStyle='#ffcf88';g.font=mono;g.fillText(detail,x+9,y+31)
      return box
    }
  }

  // Paint the city card and nearby labels against the current frame. The available
  // rectangle changes as the mobile results sheet expands.
  function paint(g,project,r,marks,t,flying){
    const [x,y,z]=project.at(origin.lon,origin.lat)
    const {w,narrow}=frame
    const u=t*t*(3-2*t)
    if(t===1)previous=preview
    painted=previous?previous+(preview-previous)*u:preview
    const reveal=range.radius&&!previous ? .15+.85*u : 1
    const pixels=r*Math.sin(painted/kmEarth)
    // Keep the country, its context labels and its exposure independent
    // of the detail lens. Cross-fade only the circle around the city.
    obstacles=[]
    if(z<=0||x<0||y<frame.top||x>w||y>frame.floor||pixels<=frame.detail*.5){
      directions.hidden=true
      card.hidden=true
      return flying?[]:null
    }
    const intensity=limit((pixels/frame.detail-.5)*2,0,1)
    if(range.radius||range.totals[preview]>range.totals[0]){
      g.save()
      g.globalAlpha*=intensity
      ring(g,project,x,y,pixels*reveal,painted*reveal)
      g.restore()
    }
    const box=intensity===1&&placeCard(x,y)
    if(!box){
      directions.hidden=card.hidden=true
      return flying?[]:null
    }
    g.save()
    const occupied=obstacles=[box],tags=[]
    const towns=marks.filter(p=>{
      const town=places.get(p.id)
      return town?.extra&&town.km<=painted*reveal+.00001
    }).sort((a,b)=>places.get(b.id).extra-places.get(a.id).extra||a.id-b.id)
    g.lineWidth=1.25;g.strokeStyle='#ffd38ca8'
    for(const p of towns.slice(0,12)){
      g.beginPath();g.moveTo(x,y);g.lineTo(p.x,p.y);g.stroke()
      pin(g,p.x,p.y,4)
    }
    if(box){
      const link=labelLeader(x,y,box,14,[])
      if(link){
        box.leader=link
        g.strokeStyle='#ffdd99';g.beginPath();g.moveTo(x,y);g.lineTo(link.x,link.y);g.stroke()
      }
    }
    pin(g,x,y,8)
    for(const p of towns.slice(0,18)){
      const label=tag(g,p,places.get(p.id),x,y,occupied)
      if(label){tags.push(label);occupied.push(label)}
      if(tags.length>=(narrow?2:5))break
    }
    // Keep the spokes legible. Captions and edge buttons rank below
    // the local results and may use a secondary anchor or stay hidden.
    for(const p of towns.slice(0,12)){
      occupied.push({x:p.x,y:p.y,width:0,height:0,leader:{px:p.x,py:p.y,x,y}})
    }
    if(!flying&&box&&!frame.compactTags)showDirections(project,x,y,occupied,marks)
    else directions.hidden=true
    g.restore()
    return tags
  }
  cityControls.boundaries=cityBoundaries
  cityControls.vicinity={
    set,focus,paint,showJobs,hint,
    get occupied(){return obstacles},
    get radius(){return range?.radius},
    hide(){
      layer.hidden=true
      origin=range=null
      obstacles=[]
      directions.replaceChildren()
      app.classList.remove('hasVicinity')
    }
  }
})()
