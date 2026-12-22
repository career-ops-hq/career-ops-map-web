// Render only same-origin artwork the catalog explicitly associates
// with an employer. A short monogram is also the network-failure state.
function cityBadge(job,allowImage=true){
  const badge=node('span','','sampleLogo')
  const name=job.company||'Employer',accent=job.brand?.accent
  badge.setAttribute('aria-hidden','true')
  badge.title=name
  badge.style.setProperty('--tone',/^#[\da-f]{6}$/i.test(accent)?accent:'#ffcf88')
  badge.append(node('bdi',name.split(/\s+/).slice(0,2).map(s=>Array.from(s)[0]).join('').toUpperCase()))
  const logo=companyTile(job)
  if(allowImage&&/^\/(?:map-(?:assets|icons)\/|map\/intake\/[a-f0-9]{24}\.webp$)/.test(logo||'')){
    const img=companyImage(34,job.brand?.inset)
    img.decoding='async'
    img.onload=()=>img.classList.add('loaded')
    img.onerror=()=>img.remove()
    img.src=(logo.startsWith('/map-icons/')?mapConfig.api:'')+logo
    badge.append(img)
  }
  return badge
}

// One posting may name the origin as well as a neighbouring town.
function townEmployer(example,model){
  if(!example.inResults)return example.company
  const where=model.vicinity.radius||model.vicinity.minutes?'In results':'Also in '+model.city.name
  return example.company+' · '+where
}
// One explicit click opens a public posting. A neighbouring town can
// have a different result set, so fetch the card in that town's scope.
// The user's filters, pagination and camera stay where they were.
function cityReader(button){
  let reading
  function cancel(){
    reading?.abort()
    reading=null
    button.removeAttribute('aria-busy')
  }
  async function open(original,city,model){
    if(!original||model!==last||!city||reading||dialog.open||$('#explorer').hasAttribute('aria-busy'))return
    const controller=reading=new AbortController()
    button.setAttribute('aria-busy','true')
    try{
      const filters={...state,city:String(city.id),country:city.country,radius:'',drive:'',offset:0,compare:''}
      if(filters.entities){
        const kept=JSON.parse(filters.entities).filter(([type])=>!['city','country','region'].includes(type))
        filters.entities=kept.length?JSON.stringify(kept):''
      }
      const res=original.url?model:await mapData({...filters,job:String(original.id),
        v:mapConfig.version||model.meta.version},controller.signal,false)
      if(controller.signal.aborted||model!==last||!selected()||dialog.open||$('#explorer').hasAttribute('aria-busy'))return
      const card=original.url?original:res.job
      if(!card||card.id!==original.id||!card.cities?.includes(city.id))throw Error()
      detail(card,{data:res,filters,tab:'jobs'})
    }catch{
      if(!controller.signal.aborted)toast('Could not open this posting. Try the city’s job list.')
    }finally{
      if(controller===reading)cancel()
    }
  }
  return {open,cancel}
}

// The first page in a busy city can be entirely local. Keep its leading
// job, then sample reachable towns before returning to the rest of the
// page. Both sets already belong to this response. The list and its
// pagination keep their original order, and logos never affect selection.
function commutePreviews(data){
  const area=data.vicinity
  const {minutes,radius}=area
  const names=new Set(),ids=new Set(area.skipPreviews),links=new Set()
  const queue=[]
  function add(job){
    if(ids.has(job.id)||names.has(job.company)||job.url&&links.has(job.url))return
    ids.add(job.id)
    names.add(job.company)
    if(job.url)links.add(job.url)
    queue.push(job)
    return true
  }
  const cards=data.cards||[]
  for(const card of cards)if(add(card))break
  if((minutes||radius)&&area.examples?.length){
    // inResults describes a posting, not every office on it. Check the
    // town itself, or a distant office on a shared job can sneak in.
    const options=new Map(area.examples.filter(p=>p.inResults).map(p=>[p.city,p]))
    const nearby=new Map()
    for(const place of data.local.places)if(options.has(place.id))nearby.set(place.id,place)
    const limit=minutes||radius
    const trips=minutes?area.drive.map(([id,time])=>[id,time]):area.towns.map(t=>[t.id,t.km])
    const firstTown=queue[0]&&nearbyWorkplace(queue[0],data)?.place.id
    let sampled=0
    for(const [id,value] of trips.filter(([id,v])=>v>0&&v<=limit&&id!==data.city.id&&id!==firstTown&&nearby.has(id))
      .sort((a,b)=>a[1]-b[1]||a[0]-b[0])){
      const example=options.get(id)
      const place=nearby.get(id)
      const label=minutes?'~'+value+' min by car':(value<1?'<1':Math.round(value))+' km'
      // A matching full card can open instantly. Other samples carry
      // only a title and an employer until the visitor opens the job.
      const source=cards.find(c=>c.id===example.id)
      if(add({...source,...example,previewTrip:{place,label,source}})&&++sampled===6)break
    }
  }
  for(const card of cards)add(card)
  return queue
}

// An explorer-only enhancement. No third-party logo lookup, sponsored
// ranking, autoplay or search on hover.
function cityDiscovery({layer,card,picker,jobCount}){
  const travel=typeof cityTravel==='function'?cityTravel({layer,picker}):null
  let model,examples=[],index=0,expanded=false,drawn
  let samples=new Map(),assets=new Map(),refresh,workplace=0
  const strip=node('div','','citySample')
  strip.hidden=true
  // Let a city answer "what is there?" before a tap commits the map
  // to a new search. The suggestion touches the original tag so the
  // pointer can move to the posting without falling through a gap.
  const peek=action('',event=>{
    if(!spot||last!==model||!selected()||dialog.open||$('#explorer').hasAttribute('aria-busy'))return
    const sample=samples.get(spot.id)
    if(sample)return reader.open(sample,spot,model)
    // An unlabelled pin may be outside the bounded sample list. Only
    // this deliberate action may run a search, exactly like a pin tap.
    if(event.detail===0)$('#cityCanvas').focus({preventScroll:true})
    chooseCity(spot)
  },'townPeek')
  const reader=cityReader(peek)
  const dismiss=action('×',()=>regional.highlight(''),'townDismiss')
  dismiss.setAttribute('aria-label','Close job preview')
  let spot=null,delay,approach,updateJourney
  peek.hidden=dismiss.hidden=true
  layer.append(peek,dismiss)
  peek.onpointerleave=event=>{
    if(event.pointerType==='mouse'&&event.relatedTarget!==$('#cityCanvas')&&event.relatedTarget!==dismiss)regional.highlight('')
  }
  peek.onkeydown=event=>{
    if(event.key==='Escape'){
      event.preventDefault();event.stopPropagation()
      regional.highlight('')
      $('#cityCanvas').focus({preventScroll:true})
    }
  }
  function clearPeek(){
    if(!spot)return
    clearTimeout(delay)
    spot=approach=updateJourney=null
    peek.hidden=dismiss.hidden=true
    card.inert=strip.inert=false
  }
  function approaching(x,y){
    return !peek.hidden&&approach&&containsPoint(approach,x,y,6)
  }
  function inspect(point,anchor,frame,occupied,held,town){
    const example=point&&samples.get(point.id)
    if(!model||!frame||!point||(!example&&(!town||!point.n)))return clearPeek()
    // On touch or in a dense cluster, reuse the existing card. Hovering
    // one town should never block a neighbouring pin. The full header
    // keeps the name visible even when the map cannot fit another label.
    // Reserve the same row for a possible long drive. Loading a road
    // updates the text in place, keeping the finger and keyboard target.
    const mayHaveRoad=!!travel&&!travel.active&&!!model.vicinity.routes
    const paired=(town?.time>0||mayHaveRoad)&&Number.isFinite(town?.km)
    // A river or motorway can make nearby towns surprisingly far apart.
    // Explain the difference on inspection only. Keep the smaller popup
    // if the extra line would obstruct another town or the selector.
    const adjacentBox=anchor&&!frame.compactTags&&!(held&&frame.dock)&&(
      (paired&&adjacent(point,anchor,frame,occupied,96))||adjacent(point,anchor,frame,occupied,76))
    const dock=!adjacentBox&&expanded&&!card.hidden&&occupied[0]
    const box=adjacentBox||dock
    if(!box)return clearPeek()
    peek.style.transform='translate3d('+box.x+'px,'+box.y+'px,0)'
    peek.style.width=box.width+'px'
    peek.style.height=box.height+'px'
    if(dock)dismiss.style.transform='translate3d('+(box.x+box.width-44)+'px,'+box.y+'px,0)'
    const detail=!!(paired&&!dock)
    const tight=detail&&box.height===76
    if(spot?.id===point.id&&peek.classList.contains('heldPreview')===!!dock&&
      peek.classList.contains('pairedPreview')===detail&&peek.classList.contains('tightPreview')===tight){
      updateJourney?.()
      return
    }
    clearPeek()
    spot=point
    const x0=Math.min(point.x,anchor?.x??point.x,box.x),y0=Math.min(point.y,anchor?.y??point.y,box.y)
    approach={x:x0,y:y0,width:Math.max(point.x,box.x+box.width,anchor?anchor.x+anchor.width:0)-x0,
      height:Math.max(point.y,box.y+box.height,anchor?anchor.y+anchor.height:0)-y0}
    peek.classList.toggle('heldPreview',!!dock)
    peek.classList.toggle('pairedPreview',detail)
    peek.classList.toggle('tightPreview',tight)
    const show=()=>{
      if(spot!==point||last!==model)return
      const copy=node('span','','sampleCopy')
      peek.classList.toggle('cityOnlyPeek',!example)
      if(example){
        copy.append(node('bdi',townEmployer(example,model),'sampleEmployer'),node('bdi',example.title,'sampleTitle'))
        // Reuse a decoded badge when available. Moving over an unlabelled
        // town must never start a logo lookup or a search.
        peek.replaceChildren(cityBadge(example,!!assets.get(example.logo)?.naturalWidth),copy)
      }else{
        const marker=node('span','','sampleLogo')
        marker.setAttribute('aria-hidden','true')
        marker.innerHTML='<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M20 10c0 5-8 12-8 12S4 15 4 10a8 8 0 0 1 16 0Z"/><circle cx="12" cy="10" r="2.8"/></svg>'
        if(!dock)copy.append(node('bdi',point.name,'sampleEmployer'))
        copy.append(node('span',dock?'Explore jobs here':'Explore '+jobCount(point.n),'sampleTitle'))
        peek.replaceChildren(marker,copy)
      }
      const km=town?.km??citySeparationKm(model.city,point)
      const distance=(km<1?'<1':fmt(Math.round(km)))+' km'
      const direct=distance+' straight line'
      const line=paired&&(detail||dock)?node('span','','townJourney'):null
      if(detail)peek.append(line)
      if(dock){
        const hint=travel?.active?'No estimate':distance
        const details=(paired?'':hint+' · ')+jobCount(point.n)
        const header=node('span','','heldTown')
        header.append(node('bdi',point.name),node('span',details))
        if(paired){
          header.classList.add('withJourney')
          header.append(line)
        }
        peek.prepend(header)
        card.inert=strip.inert=true
        dismiss.hidden=false
      }
      const describe=drive=>{
        const journey=drive?(travel?.active?[drive,direct]:[direct,drive]).join(' · '):direct
        if(line)line.textContent=journey
        const action=example?'Open '+example.title+' at '+example.company:'Explore jobs'
        peek.setAttribute('aria-label',action+' in '+point.name+
          ' · '+jobCount(point.n)+' · '+journey+(example?.inResults?' · Already in your results':''))
      }
      describe(paired&&town.time?'~'+town.time+' min by car':'')
      if(paired&&!town.time){
        updateJourney=()=>{
          if(!travel.beyondHour(point.id,town))return
          describe('>60 min by car')
          updateJourney=null
        }
        updateJourney()
      }
      peek.hidden=false
    }
    if(held)show()
    else delay=setTimeout(show,165)
  }
  function adjacent(point,anchor,frame,occupied,heightPx){
    // Never push persistent labels around as a side effect of hover.
    // Try adjoining the visible tag while leaving other pins accessible.
    const {x,y,width,height}=anchor
    const widthPx=Math.min(frame.narrow?223:248,frame.right-16)
    const middle=x+width/2
    const left=Math.round(Math.max(8,Math.min(frame.right-widthPx-3,middle-widthPx/2)))
    const alternatives=[]
    for(const offset of [0,-65,65]){
      const x0=Math.max(7,Math.min(frame.right-widthPx,left+offset))
      const below=[x0,Math.floor(y+height)],above=[x0,Math.ceil(y-heightPx)]
      if(point.y>=y+height/2)alternatives.push(above,below)
      else alternatives.push(below,above)
    }
    const mid=Math.round(y+height/2-heightPx/2)
    alternatives.push([Math.floor(x+width),mid],[Math.ceil(x-widthPx),mid])
    const other=occupied.filter(box=>box!==anchor&&box.width>8)
    // A leader crossing the transient popover is acceptable in a dense
    // cluster. Persistent tags and the search card remain readable.
    const solid=other.map(({x,y,width,height})=>({x,y,width,height}))
    const fit=avoid=>alternatives.find(([u,v])=>{
      if(u<5||v<frame.top+2||u+widthPx>frame.right||v+heightPx>frame.floor)return false
      const box={x:u,y:v,width:widthPx,height:heightPx}
      return !frame.grid?.covers(u,v,widthPx,heightPx,true,6)&&!containsPoint(box,point.x,point.y,10)&&
        (!anchor.leader||!containsPoint(box,anchor.leader.px,anchor.leader.py,8))&&labelFits(box,avoid)
    })
    const position=fit(other)||fit(solid)
    if(!position)return
    return {x:position[0],y:position[1],width:widthPx,height:heightPx}
  }
  let logo=node('span','','sampleLogo')
  const company=node('bdi','','sampleEmployer'),role=node('bdi','','sampleTitle')
  const open=action('',()=>{
    if(!drawn||last!==model||$('#explorer').hasAttribute('aria-busy'))return
    const trip=drawn.previewTrip
    if(trip&&!trip.source)return sampleReader.open(drawn,trip.place,model)
    detail(trip?.source||drawn)
  },'sampleOpen')
  const sampleReader=cityReader(open)
  open.id='citySampleOpen'
  const next=action('',()=>change(1),'sampleNext')
  next.innerHTML='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 6 6 6-6 6"/></svg>'
  const more=node('span','','sampleMore')
  const advance=node('span','Next','sampleAdvance')
  advance.append(next.firstElementChild)
  next.append(more,advance)
  const text=node('span','','sampleCopy')
  // A phone has no hover tooltip. Give the qualifying town its own
  // line so a long company name can't hide the travel estimate.
  const trip=node('span','','sampleJourney'),town=node('bdi',''),measure=node('span','')
  trip.append(town,measure)
  text.append(company,role,trip)
  open.append(logo,text)
  strip.append(open,next)
  card.after(strip)
  strip.addEventListener('keydown',e=>{
    if(!['ArrowLeft','ArrowRight'].includes(e.key))return
    e.preventDefault()
    change(e.key==='ArrowRight'?1:-1)
  })
  function set(data,redraw){
    clearPeek()
    reader.cancel()
    sampleReader.cancel()
    model=data
    refresh=redraw
    samples=new Map((data.vicinity.examples||[]).map(example=>[example.city,example]))
    assets.clear()
    examples=commutePreviews(data)
    index=0;drawn=null;workplace=0
    if(!examples.length)strip.hidden=true
  }
  // Only the handful of labels which fit ask for artwork. A logo is a
  // preview of a posting in that town, never a pin at a company address.
  function badge(g,id,x,y){
    const example=samples.get(id)
    if(!example)return
    const {logo,company,brand}=example
    let img=assets.get(logo)
    if(!img&&/^\/(?:map-(?:assets|icons)\/|map\/intake\/[a-f0-9]{24}\.webp$)/.test(logo||'')){
      img=new Image()
      img.decoding='async'
      img.onload=()=>{if(assets.get(logo)===img)refresh?.()}
      img.src=(logo.startsWith('/map-icons/')?mapConfig.api:'')+logo
      assets.set(logo,img)
    }
    const ready=img?.complete&&img.naturalWidth
    g.save()
    g.beginPath();g.roundRect(x,y,23,23,6);g.clip()
    g.fillStyle=ready?'#fff':'#3e3021';g.fillRect(x,y,23,23)
    if(ready){
      const gap=brand?.inset?2:0
      const k=(23-2*gap)/Math.max(img.naturalWidth,img.naturalHeight)
      const w=k*img.naturalWidth,h=k*img.naturalHeight
      g.drawImage(img,x+(23-w)/2,y+(23-h)/2,w,h)
    }else{
      g.font='600 10px Inter, sans-serif';g.textAlign='center'
      g.fillStyle='#ffdc9b'
      g.fillText((company||'?').split(/\s+/).slice(0,2).map(s=>Array.from(s)[0]).join('').toUpperCase(),x+11.5,y+12,20)
    }
    g.restore()
  }
  function change(step){
    if(examples.length<2)return
    index=(index+step+examples.length)%examples.length
    present(examples[index],true)
  }
  function present(job,manual=false){
    if(!job||drawn===job)return
    sampleReader.cancel()
    drawn=job
    const name=job.company||'Employer'
    const icon=cityBadge(job)
    logo.replaceWith(icon);logo=icon
    const nearby=job.previewTrip||nearbyWorkplace(job,model)
    workplace=nearby?.place.id||0
    company.textContent=name
    role.textContent=job.title
    trip.hidden=!nearby
    town.textContent=nearby?.place.name||''
    measure.textContent=nearby?.label.replace(/ by car$/,'')||''
    open.title=job.title+' · '+name+(nearby?' · '+nearby.place.name+' · '+nearby.label:'')
    open.setAttribute('aria-label','Open '+open.title)
    next.hidden=examples.length<2
    const queue=[...examples.slice(index+1),...examples.slice(0,index)].slice(0,2)
    more.replaceChildren(...queue.map(job=>cityBadge(job)))
    const upcoming=queue[0]
    const destination=upcoming&&(upcoming.previewTrip||nearbyWorkplace(upcoming,model))
    next.title=upcoming?'Next job · '+upcoming.company+
      (destination?' · '+destination.place.name+' · '+destination.label:''):''
    next.setAttribute('aria-label',next.title||'Next job')
    if(manual)refresh?.()
    if(manual&&!motion.matches&&!paused){
      text.animate?.([{opacity:.32},{opacity:1}],{duration:180,easing:'ease-out'})
    }
  }
  function preview(job){
    if(!expanded||strip.hidden||!model||strip.contains(document.activeElement))return
    if(job&&!model.cards.includes(job))return
    present(job||examples[index])
  }
  function layout(w,h,room){
    expanded=!!examples.length&&room>=158&&w>=560
    // On a portrait tablet the sidebar can consume half the map. A
    // bottom card leaves the wider dimension available to the route.
    const dock=!!examples.length&&room>=300&&(w<560||w<1000&&room>w)
    expanded=expanded||dock
    card.classList.toggle('sampleHeader',expanded)
    if(!expanded)strip.hidden=true
    return expanded?{dock,width:dock?Math.min(w-22,370):Math.min(300,Math.floor(w*.4)),height:dock?114:130}:null
  }
  function show(box,moving){
    strip.hidden=!box||!expanded
    if(strip.hidden)return
    if(!drawn)present(examples[index])
    strip.style.width=box.width+'px'
    strip.style.height=box.height-44+'px'
    strip.style.transform='translate3d('+box.x+'px,'+(box.y+44)+'px,0)'
    strip.classList.toggle('inMotion',moving)
  }
  function hide(){
    clearPeek()
    reader.cancel()
    sampleReader.cancel()
    travel?.hide()
    strip.hidden=true;model=drawn=refresh=null;examples=[];samples.clear();assets.clear()
  }
  return {set,layout,show,hide,preview,inspect,approaching,travel,badge,sample:id=>samples.get(id),
    get workplace(){return strip.hidden?0:workplace},
    get inspecting(){return !peek.hidden}}
}
