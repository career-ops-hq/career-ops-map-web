'use strict'
// Explorer controller. These classic scripts share a lexical scope in the order
// declared in index.html. Story and entity extensions install their handlers before
// DOMContentLoaded.
const $=s=>document.querySelector(s)
// Reuse the locale data across rows and previews. Posting dates are calendar
// dates, so an American time zone must not display the previous day.
const fmt=new Intl.NumberFormat('en-US').format
const dateFormat=new Intl.DateTimeFormat('en-GB',{day:'numeric',month:'long',year:'numeric',timeZone:'UTC'})
function date(s){
  const value=new Date(s)
  return Number.isNaN(value.getTime())?'Invalid Date':dateFormat.format(value)
}
// An addition advances the search window without rechecking the base catalog.
// Compare the visible UTC days only for display. Searches keep the full instant.
const catalogDate=meta=>meta.asOf??meta.built
const shortDateFormat=new Intl.DateTimeFormat('en-GB',{day:'numeric',month:'short',year:'numeric',timeZone:'UTC'})
function catalogStamp(meta,prefix='',compact=false){
  const end=catalogDate(meta)
  const short=s=>shortDateFormat.format(new Date(s))
  if(end!==meta.built&&date(end)!==date(meta.built))
    return 'Base '+short(meta.built)+' · Additions through '+short(end)
  return prefix+(compact?short(end):date(end))
}
// The dot reports the last observable state of this map. The link opens
// the independent MCP status page. No health poll or extra visitor data.
mapHealth=state=>{
  if(navigator.onLine===false)state='offline'
  if(document.body.dataset.mapHealth===state)return
  document.body.dataset.mapHealth=state
  const description={ready:'Map catalog loaded',busy:'Map search temporarily unavailable',
    offline:'Device offline',unknown:'Map connection not yet checked'}[state]
  for(const link of document.querySelectorAll('.serviceStatus')){
    link.title=description+' · Open MCP server status'
    link.setAttribute('aria-label',link.title)
  }
}
addEventListener('offline',()=>mapHealth('offline'))
addEventListener('online',()=>mapHealth('unknown'))
const motion=matchMedia('(prefers-reduced-motion: reduce)')
const app=document.body, field=$('#find input')
const node=(tag,text,cls)=>{const el=document.createElement(tag);el.textContent=text;if(cls)el.className=cls;return el}
const employerLabel=name=>mapConfig.companyLinks?.displayName?.(name)??name
const pilotOrg=s=>!!(s.org&&s.exact==='1'&&mapConfig.companyLinks?.displayName)
// Job rows and the detail panel share this label. Keep the suffix in the
// accessible text even on a plain span or bdi, which cannot take an ARIA name.
function postingEmployer(el,name=el.textContent){
  const label=employerLabel(name)
  if(label!==name)el.replaceChildren(label,node('span',name.slice(label.length),'countryAnnounce'))
  return el
}
const sharedMeta=$('meta[name="map-state"]')
// A server-rendered share can start in a search without a hash. Preserve local
// comparison flags when building the return link to the story.
const landing=sharedMeta?JSON.parse(sharedMeta.content):null
const horizon=new URLSearchParams(location.search).get('camera')==='horizon'
const mapRoot=horizon?'/map?camera=horizon':new URLSearchParams(location.search).get('search')==='classic'?'/map?search=classic':'/map'
if(horizon){
  app.classList.add('horizon')
  const invite=$('#expandMap')
  invite.classList.add('exploreInvite')
  invite.setAttribute('aria-controls','explorer')
  $('main').append(invite)
}
let incoming=!!landing
const shareSource=new URLSearchParams(location.search).get('utm_source')
if(!location.hash&&!landing)app.classList.add('opening')
// Create both canvases once. The story and explorer reuse these instances so a
// handoff keeps the active projection and camera.
const atlas=makeEarth($('#globeCanvas'),selectCountry)
const empty=()=>({q:'',entities:'',scope:'',city:'',radius:'',drive:'',country:'',week:'',remote:'',offset:0,compare:'',employer:'',org:'',from:'',since:'',exact:''})
let state=empty(),full,last,pending,paused=motion.matches,timer,hoverTimer
// Kept in history.state only. Never infer a visitor's own search from a
// shared URL, an automatic example, or a request for the next page.
let ownSearch=false
const cityControls={
  button:$('#nearby'),links:$('#neighbors'),fit:$('#regionFit'),
  go:country=>selectCountry(country,view==='cities'?'cities':'jobs')
}
const regional=cityMap($('#cityCanvas'),chooseCity,false,atlas,()=>selectCountry(''),cityControls)
let shapes,view='jobs',placeRows=[],cityRequest,shownRows=0
const cityLabel=p=>p.name+(p.country==='US'?', '+p.region:'')
const folded=s=>s.normalize('NFD').replace(/\p{M}/gu,'').toLowerCase()
function chooseCity(p){
  if(!selected())return explore({...storyModel.filters,country:p.country,city:String(p.id),compare:''},'jobs')
  load({country:p.country,city:String(p.id)},true,{tab:'jobs'})
}
function visibleMap(){
  return !$('.regional').hidden?regional:atlas
}
function hideRegional(animate=false){
  const done=()=>{
    if(document.activeElement===$('#cityCanvas'))$('#globeCanvas').focus({preventScroll:true})
    $('.regional').hidden=true
  }
  if(animate&&!$('.regional').hidden)regional.leave(done)
  else{regional.hide();done()}
}
// Loading land is asynchronous. Only show the region if the user still has a country
// selected when the geometry is ready.
async function refreshRegion(pose){
  if(!last||!selected()||!state.country||state.country==='XX'||(!last.local?.places?.length&&!last.city&&!last.countryCount)){
    hideRegional(selected()&&!pose)
    if(pose)atlas.pose(pose)
    return
  }
  const data=last,cc=state.country
  try{shapes=await cityShapes()}catch{hideRegional();toast('City map unavailable. Use the Cities list.');return}
  if(last!==data||!selected())return
  const name=full.countries.find(p=>p.code===cc)?.name||cc
  // A phone can abbreviate the country beside the flag. Keep the full
  // country in the DOM and truncate only the city name, never its clear action.
  flagLabel($('#countryHome'),cc,name).dataset.market=cc
  const clear=$('#clearCity')
  clear.hidden=!data.city
  if(data.city){
    const label=(data.city.originOnly?'From ':'')+cityLabel(data.city)
    clear.replaceChildren(node('span',label),' ×')
    clear.setAttribute('aria-label',label+' · Clear city and keep this view')
  }else{
    clear.replaceChildren()
    clear.removeAttribute('aria-label')
  }
  clear.title='Clear city and keep this view'
  $('#countryHome').title=data.city?'Show jobs across '+name+' and keep this view':'Fit '+name+' on the map'
  const fitText=data.city?'Center on '+cityLabel(data.city):'Fit country'
  $('#regionFit span').textContent=fitText
  $('#regionFit').title=fitText
  $('#regionFit').setAttribute('aria-label',fitText)
  $('#coverage').textContent=fmt(data.local.mapped)+' of '+fmt(data.countryCount)+' mapped to cities'
  $('#coverage').title='Gold areas have matching jobs mapped to a city. Some jobs list only a country.'
  const focus=document.activeElement===$('#globeCanvas')
  $('.regional').hidden=false
  if(view==='compare'&&data.comparison){
    $('#coverage').textContent='Same filters · Remote includes location labels'
    $('#countryHome').textContent='Comparison'
    $('#clearCity').hidden=true
  }
  regional.set(data,cc,shapes)
  if(pose)regional.pose(pose)
  if(focus)$('#cityCanvas').focus({preventScroll:true})
}
$('#world').onclick=()=>selectCountry('')
$('#countryHome').onclick=()=>state.city?load({city:''},true):regional.reset()
$('#clearCity').onclick=()=>load({city:''},true)
$('#regionFit').onclick=()=>{
  $('#cityCanvas').focus({preventScroll:true})
  regional.reset()
}
function listScroller(){
  return getComputedStyle($('.results')).overflow==='visible'?$('#explorer'):$('.results')
}
// Render a bounded slice of the sorted location list. Loading more should append
// rows without rebuilding a long list on each scroll.
function renderCities(more=false){
  const list=$('#cityList')
  const search=folded($('#cityFind input').value.trim())
  const rows=search?placeRows.filter(p=>folded(cityLabel(p)+' '+p.country).includes(search)):placeRows
  if(!more){list.replaceChildren();shownRows=0;$('.results').scrollTop=0}
  const current=rows.slice(shownRows,shownRows+100)
  $('#cityFind span').textContent=fmt(rows.length)+(rows.length===1?' city':' cities')
  if(!rows.length)list.append(node('p','No cities found. Try fewer filters.','listNote'))
  for(const p of current){
    const btn=node('button','','market')
    btn.append(flagLabel(node('small',''),p.country,p.country),node('span',cityLabel(p)),node('b',fmt(p.n)))
    btn.style.setProperty('--share',p.n/rows[0].n*100+'%')
    if(p.id===last.city?.id)btn.setAttribute('aria-current','true')
    btn.onclick=()=>chooseCity(p)
    markOnHover(btn,p.country,p.id)
    list.append(btn)
  }
  shownRows+=current.length
  if(rows.length>shownRows){
    const next=node('button','More cities ↓','quiet')
    next.onclick=()=>{next.remove();renderCities(true)}
    list.append(next)
  }
}
$('#cityFind input').oninput=()=>renderCities()
// Country results already carry their own cities. Only the worldwide tab needs the
// separate city aggregation.
async function citiesMode(){
  listMode('cities')
  $('#cityFind input').value=''
  $('#cityFind input').placeholder=state.country&&state.country!=='XX'?'Find a city in '+(full.countries.find(p=>p.code===state.country)?.name||state.country):'Find a city worldwide'
  if(state.country&&state.country!=='XX'){
    placeRows=last.local.places
  }else{
    $('#cityList').replaceChildren(node('p','Loading cities…','listNote'))
    $('#cityFind span').textContent=''
    placeRows=[]
    const ctl=cityRequest=new AbortController()
    try{
      const data=await mapData({...state,cities:'world'},ctl.signal)
      if(ctl.signal.aborted)return
      placeRows=data.places
    }catch{
      if(!ctl.signal.aborted)$('#cityList').textContent='Could not load cities.'
      return
    }
  }
  renderCities()
}
$('#cityTab').onclick=()=>switchView('cities')

function toast(text){
  const el=$('#panel').open?$('#notice'):$('#toast')
  clearTimeout(timer);$('#toast').textContent=$('#notice').textContent=''
  el.textContent=text
  timer=setTimeout(()=>el.textContent='',2500)
}
async function copy(text,{quiet=false}={}){
  // A control with its own status should not add a toast that shifts the dialog.
  try{await navigator.clipboard.writeText(text);if(!quiet)toast('Copied');return true}
  catch{
    // HTTP previews may lack the Clipboard API. Keep the selection inside the active dialog.
    const active=document.activeElement
    const field=node('textarea','')
    field.value=text;field.readOnly=true
    field.style.cssText='position:fixed;top:0;left:0;opacity:0;font-size:16px'
    const container=$('#panel').open?$('#panel'):document.body
    container.append(field)
    let copied=false
    try{
      field.focus({preventScroll:true});field.select()
      copied=document.execCommand?.('copy')
    }catch{}finally{
      field.remove();active?.focus({preventScroll:true})
    }
    if(copied){if(!quiet)toast('Copied');return true}
    prompt('Copy this text',text)
    return false
  }
}
let storyScroll=0,restoring=false
let entrance=[]
let returnFocus,storyTransition,restoringStoryFocus=false
function finishEntrance(){
  for(const animation of entrance)animation.cancel()
  if(entrance.length)atlas.deferLabels(-1000)
  entrance=[]
}
// Capture the story view before changing layout. Back can restore the exact scroll
// position and the entry animation can use both sets of bounds.
function openMap(filters){
  if(selected())return
  stopReturn()
  returnFocus=!restoring&&document.activeElement?.closest?.('button,a')
  storyRequest?.abort()
  storyScroll=scrollY
  if(!restoring){
    history.replaceState({story:scrollY},'',location.href)
    history.pushState({},'',mapRoot+'#explore?')
  }
  const keepRegion=!!filters?.country&&!$('.regional').hidden&&filters.country===storyModel?.filters.country
  const surface=$(keepRegion?'#cityCanvas':'#globeCanvas')
  const animate=!restoring&&!paused&&!motion.matches&&!mapFolded&&surface.animate
  const before=animate&&(keepRegion?regional.bounds():atlas.bounds(true))
  const entry=!restoring&&innerWidth<1000&&storyModel&&!mapFolded?
    atlas.worldEntry(keepRegion?regional.snapshot():undefined):undefined
  const tint=animate&&!keepRegion&&getComputedStyle(surface).filter
  stopStory(keepRegion)
  if(last)atlas.set(state.country==='XX'?[]:last.countries,state.country,false)
  const planet=$('.planet')
  $('#story').hidden=true
  $('#explorer').before(planet)
  app.classList.remove('opening')
  $('#explorer').hidden=false
  expandSheet(false)
  $('#back').hidden=false
  app.classList.add('exploring')
  syncMobile()
  if(atlas.flat())atlas.restoreWorld(entry,!keepRegion&&entry?before?.radius:0)

  $('#home').style.opacity=1
  window.scrollTo(0,0)

  if(animate&&atlas.flat()&&!keepRegion){
    // Scale is driven by the projection itself so the first gesture
    // can interrupt the transition at the exact visible coordinates.
    const fade=[{opacity:0},{opacity:1}]
    entrance=[
      planet.animate([{opacity:.74},{opacity:1}],{duration:400,easing:'ease-out'}),
      $('#explorer').animate(fade,{duration:300,easing:'ease-out'})
    ]
    return
  }
  if(before&&before.radius>0&&before.y+before.radius>0&&before.y-before.radius<innerHeight){
    const after=surface.getBoundingClientRect()
    // Measure both projections. During the world-to-country handoff both
    // canvases can be visible, so move them together around the same point.
    const cx=after.left+after.width/2,cy=after.top+after.height/2
    const target=keepRegion?regional.bounds(true):{x:cx,y:cy,radius:globeRadius(after.width,after.height)*atlas.snapshot().z}
    if(!target?.radius)return
    const scale=before.radius/target.radius
    const x=before.x-cx-(target.x-cx)*scale,y=before.y-cy-(target.y-cy)*scale
    const start={transform:'translate('+x+'px,'+y+'px) scale('+scale+')'}
    const frames=[start,{transform:'none'}]
    if(tint&&tint!=='none'&&(!horizon||Number(planet.style.getPropertyValue('--saturation'))<1)){
      start.filter=tint
      frames[1].filter='hue-rotate(0deg) saturate(1)'
      if(horizon)frames.splice(1,0,{filter:'hue-rotate(178deg) saturate(0)',offset:.39},
        {filter:'hue-rotate(0deg) saturate(0)',offset:.4})
    }
    const easing='cubic-bezier(.22,.72,.24,1)'
    const distance=Math.hypot(x,y)/Math.max(1,innerHeight)+Math.abs(Math.log(scale))
    const timing={duration:horizon?740:Math.round(500+300*clamp(distance)),easing}
    atlas.deferLabels(timing.duration*.46)
    const slide=innerWidth>=1000?'translateX(-32px)':'translateY(24px)'
    entrance=[
      surface.animate(frames,timing),
      $('#explorer').animate([{opacity:0,transform:slide},{opacity:1,transform:'none'}],{duration:420,easing}),
      $('.planetTools').animate([{opacity:0},{opacity:1}],{duration:350,easing})
    ]
    if(keepRegion)entrance.push($('#globeCanvas').animate(frames,timing))
  }
}
// The browser captures the old map once. Let the results leave independently
// while the same two live canvases move back to the sticky stage. Do not copy
// the backing surfaces into JS or keep a second map alive for the exit.
function stopReturn(){
  storyFlight=null
  const task=storyTransition
  if(!task)return
  storyTransition=null
  document.documentElement.classList.remove('storyReturn')
  task.animation?.skipTransition()
  task.fade?.cancel()
}
function backToStory(){
  if(!selected()||storyTransition)return
  if(paused||motion.matches||document.hidden)return exitMap()
  finishEntrance()
  const task=storyTransition={}
  const done=()=>{
    if(storyTransition!==task)return
    storyTransition=null
    document.documentElement.classList.remove('storyReturn')
  }
  const change=()=>{
    // History navigation can supersede an update before its snapshot.
    if(storyTransition===task&&selected()){
      const layer=visibleMap(),bounds=layer===atlas?atlas.bounds(true):layer.bounds()
      const pose=layer===atlas&&atlas.flat()?atlas.flatCamera():layer.snapshot()
      const start=bounds?.radius>0&&pose&&{bounds,pose,regional:layer===regional}
      exitMap('',storyScroll,start)
    }
  }
  if(document.startViewTransition){
    document.documentElement.classList.add('storyReturn')
    try{
      task.animation=document.startViewTransition(change)
      // A skipped animation still runs the update. Never push history twice.
      task.animation.ready.catch(()=>{})
      task.animation.finished.then(done,done)
      return
    }catch{document.documentElement.classList.remove('storyReturn')}
  }
  change()
  const surface=reachedChapter(scrollY,lastChapter)?$('#afterStory'):$('.journey')
  if(!surface.animate)return done()
  task.fade=surface.animate([{opacity:.4},{opacity:1}],{duration:270,easing:'ease-out'})
  task.fade.finished.then(done,done)
}
// History traversal already has a browser transition. Restore it synchronously,
// including the saved scroll offset, without scheduling another navigation.
function exitMap(id='',y=storyScroll,start){
  finishEntrance()
  document.title=mapTitle(full?.total)
  pending?.abort();cityRequest?.abort()
  $('#explorer').removeAttribute('aria-busy')
  if(!restoring&&selected()){
    remember()
    history.pushState({story:id?0:y},'',mapRoot+(id?'#'+id:''))
  }
  const flight=start&&storyModel&&!mapFolded&&!paused&&!motion.matches&&start
  if(!flight?.regional)hideRegional()
  $('.stage').prepend(planet)
  app.classList.remove('exploring')
  expandSheet(false)
  syncMobile()
  $('#story').hidden=false
  $('#explorer').hidden=true
  $('#back').hidden=true
  if(state.org){
    state=empty()
    incoming=false
    sync()
    show(full,false,'countries')
  }
  if(full){atlas.set(full.countries,'',false);globeData=full}
  measureStory()
  if(id)document.getElementById(id)?.scrollIntoView()
  else window.scrollTo(0,y)
  const trigger=!id&&returnFocus?.isConnected&&!returnFocus.disabled&&returnFocus.getClientRects().length&&returnFocus
  returnFocus=null
  const target=trigger||(id?document.getElementById(id):chapters[Math.round(chapterPosition(scrollY))])||$('#home')
  if(!trigger)target?.setAttribute('tabindex','-1')
  restoringStoryFocus=true
  try{target?.focus({preventScroll:true})}finally{restoringStoryFocus=false}
  updateStory()
  measureStory()
  if(flight)resumeStoryFlight(flight)
}
function selected(){return app.classList.contains('exploring')}
function params(s){return new URLSearchParams(Object.entries(s).filter(([,v])=>v)).toString()}
const views=['jobs','cities','countries','compare','discover']
// Keep the list position and camera in history state. Only the public search
// parameters belong in the address shared with someone else.
function remember(){
  if(!selected()||restoring)return
  history.replaceState({returnJob:!!history.state?.returnJob,filters:{...state},ownSearch,view,sheet:sheetState(),world:atlas.worldPose(),pose:visibleMap().snapshot(),scroll:listScroller().scrollTop,
    cityQuery:$('#cityFind input').value,limit:shownRows,draft:state.q,expanded:app.classList.contains('expanded'),
    companyOpen:!!$('#orgPane .orgMore')?.open,grouped:!!$('#items .result[hidden]'),focus:document.activeElement?.id||'',storyScroll},'',location.href)
}
function pushContext(){
  if(!selected()||restoring)return
  remember()
  history.pushState({},'',mapRoot+'#explore?')
}
function syncURL(){
  if(!selected()||restoring)return
  const path=state.org&&activeCompany?.id===state.org?activeCompany.path:mapRoot
  const url=orgHome(state)&&view==='jobs'?path:path+'#explore?'+params({...state,view})
  history.replaceState({returnJob:!!history.state?.returnJob,filters:{...state},ownSearch,view,sheet:sheetState(),storyScroll},'',url)
}
function sync(){
  field.value=state.q
  for(const [id,val] of [['titleOnly',state.scope],['remote',state.remote],['week',state.week]])
    $('#'+id).setAttribute('aria-pressed',String(!!val))
  syncURL()
}
function markOnHover(el,code,city,posting){
  const on=()=>{
    clearTimeout(hoverTimer)
    hoverTimer=setTimeout(()=>{
      if(visibleMap()===regional){
        regional.highlight(city)
        if(posting)cityControls.vicinity?.preview(posting)
      }else atlas.highlight(code)
    },160)
  }
  const off=()=>{
    clearTimeout(hoverTimer);visibleMap().highlight('')
    if(posting)cityControls.vicinity?.preview(null)
  }
  el.addEventListener('mouseenter',on)
  el.addEventListener('focus',on)
  el.addEventListener('mouseleave',off)
  el.addEventListener('blur',off)
}
// List modes share the map. A change of tab can reuse the current results without
// resetting filters or fetching the first page again.
function listMode(which,resetScroll=true){
  cityRequest?.abort()
  view=which===true?'countries':which===false?'jobs':which
  syncURL()
  const countries=view==='countries'
  for(const name of ['compare','discover']){
    $('#'+name).hidden=view!==name
    $('#'+name+'Tab').setAttribute('aria-pressed',String(view===name))
  }
  $('#cityFind').hidden=$('#cityList').hidden=view!=='cities'
  $('#cityTab').setAttribute('aria-pressed',String(view==='cities'))

  // A new search may update hundreds of countries while the Jobs tab is
  // open. Build those rows once, on a visit to Countries for this result.
  if(countries&&last&&!$('#countryList').hasChildNodes())countryList(last)
  $('#countryList').hidden=!countries
  $('#items').hidden=view!=='jobs'
  $('.pages').hidden=view!=='jobs'||!last.matches
  $('#orgPane').classList.toggle('compactCompany',view!=='jobs'||!!state.offset)
  $('#jobsTab').setAttribute('aria-pressed',String(view==='jobs'))
  $('#countryTab').setAttribute('aria-pressed',String(countries))
  if(resetScroll)listScroller().scrollTop=0
}
function switchView(tab){
  if(view===tab)return
  if(state.compare||tab==='compare'||(view==='compare'&&state.city&&cityControls.vicinity))
    return load({compare:'',offset:state.offset,...(last?.city?.originOnly&&tab==='compare'?{city:'',offset:0}:{})},false,{tab})
  pushContext()
  if(tab==='cities')citiesMode()
  else{
    listMode(tab)
    if(tab==='discover')discover()
  }
}
for(const [id,tab] of [['jobs','jobs'],['country','countries'],['compare','compare'],['discover','discover']])
  $('#'+id+'Tab').onclick=()=>switchView(tab)
function countryList(data){
  const list=document.createDocumentFragment()
  for(const p of [...data.countries,{code:'XX',name:'Country unknown',n:data.unplaced}]){
    if(!p.n)continue
    const btn=node('button','','market')
    btn.append(node('small',p.code),flagLabel(node('span',''),p.code,p.name),node('b',fmt(p.n)))
    btn.style.setProperty('--share',p.n/data.total*100+'%')
    btn.onclick=()=>selectCountry(p.code)
    markOnHover(btn,p.code)
    list.append(btn)
  }
  if(!data.total)list.append(node('p','No matches. Try fewer words.'))
  $('#countryList').replaceChildren(list)
}
// Preserve the employer's free-form location. Decorate only country names
// or codes also present in the posting's country metadata.
function postingLocation(c,place,tag='span'){
  const el=node(tag,c.company||'')
  if(c.brand&&c.company)el.replaceChildren(postingEmployer(node('bdi',c.company,'employerName')))
  else if(c.company)postingEmployer(el,c.company)
  if(c.company&&place)el.append(' · ')
  const names=new Map()
  for(const code of (c.geo||'').split(' ').filter(hasFlag)){
    names.set(code,code)
    names.set(marketByCode.get(code)?.name,code)
  }
  for(const part of place.split(/(\s*[,·;|/]\s*)/)){
    if(names.has(part))el.append(flagLabel(node('bdi',''),names.get(part),part))
    else el.append(part)
  }
  return el
}
// An older edition, a small source or a fine glyph can lack a thumbnail.
// Resolve it locally so neither a list nor a pin requests both versions.
function companyTile(card){
  return /^\/map-assets\/[a-f0-9]{24}-orbit\.webp$/.test(card.thumb||'')?card.thumb:card.logo
}
function companyImage(size,inset,cls=''){
  const img=node('img','',cls)
  img.width=img.height=size
  img.alt=''
  if(inset)img.classList.add('logoInset')
  return img
}
// Shared between a search result and its detail. The classic build does
// not load the optional entity dictionary.
function relatedTitle(card,query){
  if(!query?.entities||typeof EntitySearch==='undefined')return
  return EntitySearch.separatedTitle(card.title,query.entities,titlePairs)
}
// Posting fields originate on external job boards. Use text nodes and keep the
// original link separate from actions that open a company or a panel.
function cardView(c,context){
  const el=node('button','','result')
  el.innerHTML='<svg><use href="#arrow"/></svg>'
  if(!context)el.id='posting-'+c.id
  el.onclick=()=>detail(c,context)
  if(c.brand){
    el.style.setProperty('--brand',c.brand.accent)
    el.classList.add('branded')
  }
  // Only an explicit exploration may request a new logo. The default story
  // is offline-capable and uses only images already bundled on publication.
  if(!context||c.logo?.startsWith('/map-assets/')){
    const initials=employerLabel(c.company||'?').trim().split(/\s+/).slice(0,2).map(s=>Array.from(s)[0]).join('').toUpperCase()
    const badge=node('bdi',initials,'companyIcon')
    badge.setAttribute('aria-hidden','true')
    const logo=companyTile(c)
    if(logo){
      const img=companyImage(32,c.brand?.inset)
      img.loading='lazy';img.decoding='async'
      img.onload=()=>{badge.replaceChildren(img);img.classList.add('loaded')}
      img.src=(logo.startsWith('/map-icons/')?mapConfig.api:'')+logo
      // An unattached lazy image never intersects the viewport.
      img.onerror=()=>img.remove()
      badge.append(img)
    }
    el.classList.add('withIcon')
    el.append(badge)
  }
  const valid=/^https?:\/\//i.test(c.url)
  const place=c.location.split(' · ').map(part=>part.split(',').map(p=>p.trim()).filter(Boolean).join(', ')).filter(Boolean).join(' · ')
  const many=!context&&last.city&&(c.cities?.length>1||c.geo.includes(' '))
  const nearby=!context&&typeof nearbyWorkplace==='function'&&nearbyWorkplace(c,last)
  const town=nearby?.place||(many&&c.cities?.includes(last.city.id)&&last.city)
  const label=many&&town?cityLabel(town)+' · Multiple locations':place
  const line=postingLocation(c,label)
  if(nearby){
    const tag=node('bdi',nearby.label,'areaMeasure')
    tag.title=last.city.name+' → '+town.name+' · Town centres · '+
      (last.vicinity.minutes?'Estimated drive without traffic':'Straight line')
    line.append(' · ',tag)
  }
  el.append(node('strong',c.title),line)
  const related=!context&&relatedTitle(c,state)
  if(related)el.append(node('span','Related title · Words appear separately','titleNote'))
  if(many)el.title=place
  let host=''
  try{if(valid)host=new URL(c.url).hostname.replace(/^www\./,'')}catch{}
  el.append(node('small',[c.availability?'Check availability':'',host,c.posted?'posted '+date(c.posted):''].filter(Boolean).join(' · ')))
  if(!context&&c.geo)markOnHover(el,c.geo.split(' ').includes(state.country)?state.country:c.geo.split(' ')[0],nearby?.place.id??(c.cities?.includes(last.city?.id)?last.city.id:c.cities?.[0]),c)
  return el
}
function resultTotal(s,n){
  return jobCountText(n,s.remote)
}
function compactEmployer(name,exactOrg=false){
  const label=exactOrg?employerLabel(name):name
  if(label!==name)return label
  return name.replace(/, S\.A\.$/i,'')||name
}
function resultHeading(s,n){
  if(!s.remote&&!s.employer)return fmt(n)+(n===1?' job posting':' job postings')
  return resultTotal(s,n)+(s.employer?' at '+compactEmployer(s.employer):'')
}
// Only the active organization can use a board label. Keep the original text
// in live announcements and never replace matching words in a query or place.
function filterEmployer(s){
  if(pilotOrg(s)&&employerLabel(s.employer)!==s.employer)
    return postingEmployer(node('bdi',s.employer))
}
function showResultHeading(){
  const found=$('#found'),company=filterEmployer(state)
  if(company)found.replaceChildren(resultTotal(state,last.matches)+' at ',company)
  else found.textContent=resultHeading(state,last.matches)
}
// A card can be valid even when it has no country. In that case the list
// is the useful destination. Never place a marker at a fabricated location.
function explainMap(data){
  const box=$('#mapExplanation')
  const missing=data.matches>0&&(state.country==='XX'||!data.countries.length)
  const empty=!data.matches&&!data.city&&!data.total
  box.hidden=!missing&&!empty
  if(box.hidden)return
  const single=missing&&data.matches===1&&data.cards[0]
  box.querySelector('strong').textContent=missing?resultTotal(state,data.matches):'No matches'
  box.querySelector('span').textContent=missing?'Location not mapped':'Try changing one filter'
  const button=box.querySelector('button')
  button.textContent=single?'View job →':missing?'Show jobs →':'Edit search →'
  button.onclick=()=>{
    if(data!==last||$('#explorer').hasAttribute('aria-busy'))return
    if(single)return detail(single)
    if(!missing){
      if(field.hasAttribute('aria-haspopup'))field.dispatchEvent(new Event('editfilters'))
      else field.focus()
      return
    }
    if(atlas.flat())setSheet('list')
    switchView('jobs')
    listScroller().scrollTop=0
    $('#items .result')?.focus()
  }
}
// Compact responses for the same city reuse the original countries
// array. Changing the commute can then update a single option rather
// than throwing away up to 200 native options on every tap.
function updateLocationChoices({city,countries,total,unplaced}){
  const where=$('#where'),reach=city&&reachLabel(state)
  const label=city?.originOnly?flagText(state.country,'From '+cityLabel(city)):
    city&&flagText(state.country,cityLabel(city))+' · '+state.country+(reach?' · '+reach:'')
  if(city&&last?.city?.id===city.id&&last.countries===countries&&last.total===total&&
      last.unplaced===unplaced&&where.firstElementChild?.value==='city'){
    where.firstElementChild.textContent=label
  }else{
    const counts=new Map(countries.map(p=>[p.code,p.n]))
    const options=[new Option('Worldwide · '+fmt(total),''),new Option('Country unknown · '+fmt(unplaced),'XX')]
    for(const p of marketsByName){
      const n=counts.get(p.code)||0
      if(n||state.country===p.code)options.push(new Option(flagText(p.code,p.name)+' · '+fmt(n),p.code))
    }
    if(city)options.unshift(new Option(label,'city'))
    where.replaceChildren(...options)
  }
  where.value=city?'city':state.country
}
// Commit a search consistently across the map, the result heading and the active
// list. Restore scroll only after laying out the requested tab.
async function show(data,center,tab,restore){
  updateLocationChoices(data)
  last=data
  clearTimeout(hoverTimer)
  const {meta,countries,total,matches,offset,unplaced,cards}=data
  $('#countryList').replaceChildren()
  const target=views.includes(tab)?tab:!state.country&&!state.q&&!state.entities&&!state.remote&&!state.week&&!state.offset&&!state.employer&&!state.from&&!state.since?'countries':'jobs'
  companyHeader(state.org?orgCache.get(state.org):null)
  // When the employer has no jobs in this location, show the next
  // possible searches before the company profile, including for keyboard
  // users. Restore the normal reading order on the next nonempty search.
  const items=$('#items'),before=state.org&&!matches?$('#orgPane'):$('.pages')
  if(items.nextElementSibling!==before)before.before(items)
  if(!pilotOrg(state)){
    field.placeholder=state.org?'Search jobs at '+state.employer:'Job title, company or place'
    if(mapConfig.companyLinks?.displayName)field.ariaDescription=null
  }
  $('#save').lastChild.textContent=state.org?' Share search':' Share map'
  // Reset scroll once the new rows are in place. Reading the scroller's
  // computed overflow now would lay out the old results before removal.
  listMode(target,false)
  $('#employer').hidden=!state.employer
  const company=filterEmployer(state)
  if(company)$('#employer').replaceChildren('Company · ',company,' ×')
  else $('#employer').textContent='Company · '+state.employer+' ×'
  $('#remix').hidden=!incoming||!!state.org
  $('#cityTab').disabled=state.country==='XX'
  $('#asof').textContent=catalogStamp(meta,'Local · ',true)
  $('#save').disabled=!matches&&!data.comparison
  showResultHeading()
  $('#method').textContent='Map catalog · '+catalogStamp(meta)+'. '+fmt(total-unplaced)+' of '+fmt(total)+' matching cards have a country. A card can appear in several countries. Remote includes explicit remote labels and location text. Posted 7d includes only cards with an employer posting date in the seven days through the latest catalog date. The arcs illustrate connections. Exact titles rank first, followed by title phrases, other title matches and company or location matches. Search includes common abbreviations. A final word with no matches can match the start of a longer word. Use engineer* to request this explicitly. Your filters are sent to the map server.'
  $('#method').textContent+=' Remote from uses explicit country or region labels. Check eligibility on the original posting. New means first seen in the catalog and still listed. We infer cities from posting locations. Points mark city centers. Matches can be wrong. A posting can appear in several cities but counts once toward the mapped total. Ambiguous or missing cities stay in the country list.'
  searchCounts.preferenceUI($('#method'))
  renderJobRows(cards,restore?.grouped)
  explainMap(data)
  renderSearchTools(data)
  app.dispatchEvent(new CustomEvent("mapresults"))
  syncMobile()
  listScroller().scrollTop=0
  $('#range').textContent=cards.length?fmt(offset+1)+'–'+fmt(offset+cards.length):''
  $('#prev').disabled=!offset
  $('#next').disabled=offset+cards.length>=matches
  const navigating=!$('.regional').hidden||data.local.places.length||data.city
  atlas.set(state.country==='XX'?[]:countries,state.country,center&&!navigating)
  if(!selected())return
  const region=refreshRegion(restore?.pose)
  if(view==='cities')await citiesMode()
  if(view==='compare')compareCities()
  if(view==='discover')await discover()
  await region
  if(restore&&last===data){
    if(view==='cities'){
      $('#cityFind input').value=restore.cityQuery||''
      renderCities()
      while(shownRows<Math.min(restore.limit||0,placeRows.length)&&$('#cityList .quiet'))$('#cityList .quiet').click()
    }
    if(restore.companyOpen&&$('#orgPane .orgMore'))$('#orgPane .orgMore').open=true
    field.value=restore.draft??state.q
    listScroller().scrollTop=restore.scroll||0
    document.getElementById(restore.focus)?.focus({preventScroll:true})
  }
  if(state.org&&center&&!state.country&&!restore?.pose&&countries[0])atlas.focusMarket(countries[0])
  else if(!restore&&center&&!navigating&&!state.country&&(state.q||state.entities)&&countries[0])atlas.highlight(countries[0].code,true)
}
// A failed area change leaves the previous route and results in place.
// Only name the two limits if the rest of the search really is identical.
// Never label a failed role, location or company change as a radius retry.
function areaRetry(next){
  if(!last?.vicinity||!state.city||state.city!==next.city||next.offset)return
  const label=({drive,radius})=>drive?drive+' min':Number(radius)?radius+' km':'city only'
  const current=label(state),target=label(next)
  if(current===target||mapKey(next)!==mapKey({...state,offset:0,drive:next.drive,radius:next.radius}))return
  return {current,target}
}
// Hold on to the attempted filters while the existing result stays visible.
// Retrying is an explicit action. Do not replay abandoned keystrokes or create
// a synchronized burst of automatic retries when the limit expires.
function offerSearchRetry(controller,until,retry,reload=false,area){
  const label=reload?'Reload':area?'Retry '+area.target:'Retry search'
  const showing=area?'Showing '+area.current:''
  const button=action(label,retry,'textLink')
  // The desktop summary is hidden on phones. Put the retry in the live
  // toolbar area as well, including when the results sheet is collapsed.
  const mobile=button.cloneNode(true)
  mobile.onclick=retry
  const recovery=$('#searchRecovery')
  recovery.replaceChildren(node('span',showing||(reload?'Catalog updated':last?'Showing previous results':'Search unavailable')),mobile)
  recovery.hidden=false
  const clear=()=>{recovery.hidden=true;recovery.replaceChildren()}
  if(area){
    // A visitor can keep exploring the previous route without leaving a
    // retry above the map. Dismissing it never issues another search.
    const keep=action('×',event=>{
      clear()
      showResultHeading()
      if(!event.detail)$('.areaOption[aria-pressed=true]')?.focus({preventScroll:true})
    },'keepArea')
    keep.setAttribute('aria-label','Keep '+area.current+' and dismiss')
    recovery.append(keep)
  }
  controller.signal.addEventListener('abort',clear,{once:true})
  const ready=()=>{
    if(controller.signal.aborted||!button.isConnected)return
    const remaining=until-Date.now()
    mobile.disabled=button.disabled=remaining>0
    if(remaining>0){
      mobile.textContent=button.textContent='Please wait…'
      const timer=setTimeout(ready,Math.min(remaining,2147483647))
      controller.signal.addEventListener('abort',()=>clearTimeout(timer),{once:true})
    }else mobile.textContent=button.textContent=label
  }
  $('#found').replaceChildren(node('span',showing||(reload?'Catalog updated. ':last?'Previous results. ':'')),button)
  ready()
}
// Single entry point for filter changes. Build a candidate state, cancel the
// previous request, then commit only the still-current result. Failed searches must
// leave a usable previous view.
async function load(change={},center=false,{push=true,tab,restore,job,personal,openResults}={}){
  if(change.q&&mapConfig.companyLinks?.intercept(change.q))return
  if(!full&&initializing){
    await initializing
    if(!full){
      initializing=null
      initializing=load({},false,{push:false})
      await initializing
      if(!full)return
    }
  }
  if(!restore&&selected()&&view==='compare'&&!('country' in change||'city' in change))tab??='compare'
  if(!restore&&view==='discover'&&!('country' in change||'city' in change))tab??='discover'
  pending?.abort()
  const controller=pending=new AbortController()
  const s={...state,offset:0,...change}
  // Map gestures and the legacy quick filters replace their own dimension.
  // Full searches, history restores and shared links already carry a complete set.
  if(!restore&&state.entities&&s.entities===state.entities){
    const changingArea=s.country!==state.country||s.city!==state.city
    const keep=JSON.parse(state.entities).filter(([type])=>{
      if(changingArea&&['country','region','city'].includes(type))return false
      if(s.week&&type==='age'||s.remote&&type==='mode')return false
      return true
    })
    s.entities=keep.length?JSON.stringify(keep):''
  }
  if(!s.city||s.compare||tab==='compare'||(s.city!==state.city&&!('radius' in change)))s.radius=''
  if(!s.city||s.compare||tab==='compare'||s.city!==state.city&&!('drive' in change)||change.radius&&!change.drive)s.drive=''
  if(s.drive)s.radius=''
  if('employer' in change&&!('org' in change))s.org=''
  if(tab!=='compare')s.compare=''
  if(s.country==='XX'&&tab==='cities')tab='jobs'
  // A new addition changes the immutable dictionaries and the id space.
  // Reopen the exact submitted filter set once. Do not copy a row number
  // across editions or navigate away while the user is still editing.
  const shared=mapConfig.reopenCatalog&&selected()&&!job
  const reopen=(manual=false)=>{
    if(!mapConfig.newIndex||!selected()||job||controller.signal.aborted)return false
    const filters={...s,view:tab||view}
    if(shared){
      // One automatic jump per restoration, even if the CDN still serves
      // the previous document. A later explicit search is a new intent.
      if(restore&&mapConfig.editionJump&&!manual)return false
      return mapConfig.reopenCatalog(mapConfig.newIndex.version,filters)
    }
    if(restore)return false
    history.replaceState(null,'',mapRoot+'#explore?'+params(filters))
    location.reload()
    return true
  }
  // Enter can beat the dictionary check or an earlier search's 410 check.
  // Share the hint, but give navigation only to the latest active search.
  const checking=mapConfig.checkingIndex||shared&&mapConfig.checkingEdition
  if(checking&&(!restore||shared)&&!job){
    await checking
    if(controller.signal.aborted)return
  }
  if(reopen())return
  $('#found').textContent='Searching…'
  if(atlas.flat())$('#sheetTotal').textContent='Searching…'
  $('#save').disabled=true
  $('#bookmark').disabled=true
  $('#explorer').setAttribute('aria-busy','true')
  let rechecked=false
  try{
    // On a cache miss the requested edition can differ from the HTML. Do
    // not replay a known-expired snapshot or trust a visitor-supplied ID.
    if(shared&&mapConfig.editionJump&&mapConfig.editionJump!==mapConfig.version){
      rechecked=true
      const current=await mapConfig.checkAdditions(true)
      if(controller.signal.aborted)return
      if(current?.version!==mapConfig.version)throw Error('catalog-changed')
    }
    // Resolve a stable company identity before querying. The visible employer label
    // is presentation, while the id distinguishes similar names.
    if(s.org){
      const bundle=await orgInfo(s.org,controller.signal)
      if(controller.signal.aborted)return
      s.employer=bundle.profile.name;s.exact='1'
    }
    const request=job?{...s,job,v:full.meta.version}:s
    // Request neighborhood counts only in the interactive city explorer.
    const nearby=cityControls.vicinity&&selected()&&s.city&&!s.compare&&tab!=='compare'
    // Count only an intentional first results request. Opening a shared
    // URL, restoring history, reading a card and paging are not new demands.
    const changed=Object.keys(change).some(k=>k!=='offset'&&s[k]!==state[k])
    const confirmed=selected()&&!restore&&!job&&!s.offset&&(personal??changed)
    let data,unavailable=restore?.driveUnavailable
    try{
      data=await mapData(nearby?{...request,radius:s.radius||'0'}:request,controller.signal,confirmed)
    }catch(error){
      if(controller.signal.aborted||!s.drive||error.message!=='drive-unavailable')throw error
      // An old link or a saved filter can refer to an origin no longer
      // served. Reuse the right city, employer and role on the first page.
      unavailable=true
      s.drive=''
      s.offset=0
      data=await mapData({...request,drive:'',offset:0,radius:nearby?'0':''},controller.signal)
    }
    // The first result is embedded in the HTML. Separate populating the
    // explorer from script evaluation on browsers that can yield to input.
    if(!full&&app.classList.contains('firstVisit')&&globalThis.scheduler?.yield)await scheduler.yield()
    if(controller.signal.aborted)return
    if(!full){
      full=data
      marketsByName=[...data.countries].sort((a,b)=>a.name.localeCompare(b.name))
      marketByCode=new Map(data.countries.map(p=>[p.code,p]))
      mapHealth('ready')
      $('#catalog').textContent=fmt(data.countries.length)+' countries and territories'
      if(!$('#boardCount').firstElementChild)$('#boardCount').textContent=fmt(data.meta.boards)+' employers’ job boards'
      // total counts postings. unique counts distinct posting URLs. Both
      // display values below are strings, including the optional M suffix.
      for(const [value,label] of [[postingCount(data.meta.total,true),'job postings'],[fmt(data.meta.boards),'job boards']]){
        const span=node('span','')
        span.append(node('strong',value),' '+label)
        $('#metrics').append(span)
      }
    }
    if(!$('#stamp')){const stamp=node('span',catalogStamp(data.meta,'as of '));stamp.id='stamp';$('#metrics').append(stamp)}
    const keepCities=!tab&&view==='cities'&&!('country' in change)&&!('city' in change)
    if(push&&selected())pushContext()
    const newQuery=!restore&&state.q!==s.q&&s.q
    if(incoming&&newQuery&&!counters.new_search_from_share)metric('new_search_from_share')
    // A map tap changes the search area without opening the results sheet.
    if(!restore&&atlas.flat()&&sheetState()==='map'&&(openResults||'q' in change&&s.q!==state.q))setSheet('split')
    ownSearch=!!(selected()&&searchId(s)&&(restore?restore.ownSearch:personal??(changed||ownSearch)))
    state=s
    sync()
    await show(data,center,tab??(keepCities?'cities':undefined),restore)
    if(controller.signal.aborted)return
    // Future Back/Forward entries can cross a new edition independently.
    if(shared)delete mapConfig.editionJump
    if(unavailable){
      toast('Drive time unavailable here. Showing jobs in '+data.city.name+' only.')
      if(restore){
        // Keep Back on the same step. A reload should open this city
        // without requesting the unavailable limit a second time.
        const url=new URL(location.href)
        const query=url.hash.startsWith('#explore?')?new URLSearchParams(url.hash.slice(9)):url.searchParams
        query.delete('drive')
        query.delete('offset')
        if(query!==url.searchParams)url.hash='explore?'+query
        const previous=history.state
        history.replaceState(previous?.filters?{...previous,filters:{...state}}:previous,'',url)
      }
    }
    if(ownSearch&&!restore&&!s.offset)rememberSearch(s,data)
    if(data.job){
      let alternative
      if(restore?.detail&&restore.related){
        // Keep Back usable if recommendations have changed or are unavailable.
        const result=await readRelated(data.job.id).catch(()=>null)
        if(controller.signal.aborted)return
        alternative=result?.cards.find(row=>row.id===restore.related)
      }
      overlayStep=!!restore?.detail
      if(alternative){
        const context={filters:state,data,tab:view}
        relatedDetail(data.job,alternative,id=>detail(data.job,context,false,undefined,id),false)
      }else detail(data.job,undefined,false)
      if(!overlayStep)openedJob(data.job)
    }
    if(!restore&&selected()&&(newQuery||s.remote||s.week||s.employer))searched()
  }catch(e){
    if(controller.signal.aborted)return
    if(e.message==='catalog-changed'&&mapConfig.checkAdditions&&!rechecked&&(!restore||shared)&&!job){
      const current=await mapConfig.checkAdditions(true)
      if(controller.signal.aborted||current&&reopen())return
    }
    $('#found').textContent='Search unavailable'
    if(e.message==='catalog-changed')$('#reloadCatalog').hidden=false
    const reload=e.message==='catalog-changed'
    // One status message is enough. An extra toast would cover the
    // selected time and its job count at the bottom of a phone.
    const area=selected()&&!reload&&!restore&&!job&&areaRetry(s)
    if(!area)toast(e.retryAt?'Search is busy. '+e.message:
      reload?'New catalog available. Reload the page.':'Try another search in a moment.')
    if(last){
      sync();showResultHeading()
      $('#save').disabled=!last.matches&&!last.comparison
      // Reinstalling an unchanged region also resets the job carousel,
      // route highlights and label layout. Only clear the attempted preview.
      if(area)cityControls.vicinity?.cancelPreview?.()
      else if(visibleMap()===regional)refreshRegion()
    }
    if(selected()){
      const retry=async()=>{
        if(controller.signal.aborted)return
        if(reload&&!shared)return location.reload()
        if(reload){
          const current=mapConfig.newIndex||await mapConfig.checkAdditions(true)
          if(controller.signal.aborted)return
          if(!current)return toast('Could not check the catalog. Try again.')
          if(reopen(true))return controller.abort()
          delete mapConfig.editionJump
        }
        return load(s,center,{push,tab,restore,job,personal,openResults})
      }
      if(reload&&shared){
        mapConfig.retryCatalog=retry
        controller.signal.addEventListener('abort',()=>{
          delete mapConfig.retryCatalog
          $('#reloadCatalog').hidden=true
        },{once:true})
      }
      offerSearchRetry(controller,e.retryAt||0,retry,reload,area)
    }
  }finally{
    if(!controller.signal.aborted){
      $('#explorer').removeAttribute('aria-busy')
      $('#bookmark').disabled=!last
      syncMobile()
    }
  }
}
// A country change invalidates city-specific filters. Keep this transition shared by
// the map labels, dropdown and country list.
function selectCountry(code,tab){
  if(!selected()){
    if(storyModel&&storyScope())return explore({...storyScope(),country:code,city:'',compare:''},tab||'jobs')
    openMap()
  }
  if(code===state.country&&last&&!state.city){sync();refreshRegion();if(code)listMode(false);return}
  load({country:code,city:''},true,{tab})
}
function searchFor(q){
  if(mapConfig.companyLinks?.intercept(q))return
  if(!q.match(/[\p{L}\p{N}]/u)&&q.trim()){toast('Use letters or numbers.');return}
  if((q.match(/[\p{L}\p{M}\p{N}]+/gu)||[]).length>24){toast('Try up to 24 words.');return}
  if(showProfession(q.trim(),{q:q.trim(),scope:''}))return
  openMap()
  load({...empty(),q:q.trim()},true,{push:false,tab:'jobs'})
}
$('#heroForm').onsubmit=e=>{e.preventDefault();searchFor($('#heroForm input').value)}
$('.tries').onclick=e=>{if(e.target.tagName==='BUTTON'&&!showProfession(e.target.textContent,undefined,e.detail===0))searchFor(e.target.textContent)}
$('#find').onsubmit=e=>{
  e.preventDefault()
  const q=field.value.trim()
  if(mapConfig.companyLinks?.intercept(q))return
  if((q.match(/[\p{L}\p{M}\p{N}]+/gu)||[]).length>24){toast('Try up to 24 words.');return}
  if(atlas.flat())field.blur()
  load({q})
}
$('#where').onchange=e=>selectCountry(e.target.value)
$('#titleOnly').onclick=()=>load({scope:state.scope?'':'title',q:field.value.trim()})
for(const id of ['week','remote'])$('#'+id).onclick=()=>load({[id]:state[id]?'':'1',q:field.value.trim()})
$('#reset').onclick=()=>activeCompany?load(orgFilters(activeCompany),true,{tab:'jobs'}):load(empty(),true,{tab:'countries'})
$('#prev').onclick=()=>load({offset:Math.max(0,state.offset-10)})
$('#next').onclick=()=>load({offset:state.offset+10})
$('#employer').onclick=()=>load({employer:'',exact:''})
$('#zoomOut').onclick=()=>visibleMap().zoom(.8)
$('#zoomIn').onclick=()=>visibleMap().zoom(1.25)
function toggle(v){
  if(v){
    finishEntrance()
    // If motion is disabled between capture and update, still honor Back.
    if(storyTransition&&selected())exitMap()
    stopReturn()
    cancelWheel()
  }
  paused=v;app.classList.toggle('paused',v);atlas.pause(v);regional.pause(v)
  if(typeof offerStoryReturn==='function')offerStoryReturn()
  $('#pauseMap use').setAttribute('href',v?'#play':'#pause')
  $('#pauseMap').setAttribute('aria-label',v?'Play motion':'Pause motion')
  drawStory()
}
$('#pauseMap').onclick=()=>toggle(!paused)
motion.addEventListener('change',()=>toggle(motion.matches))

// Re-entering from a story action can reuse its search. Keep this boundary separate
// from changing tabs inside an already open explorer.
function explore(filters,tab,personal,job){
  if(!filters&&storyModel&&horizon&&!$('.regional').hidden){
    filters={...storyModel.filters}
    tab='jobs'
  }else if(!filters&&storyModel&&storyScope()){
    filters={...storyScope()}
    tab='jobs'
  }
  // Keep the orientation if the explorer opens on the results already
  // being shown. A response (even a cached one) must not pull the globe
  // away from a manual rotation or interrupt the mobile projection.
  const sameWorld=!selected()&&!mapFolded&&filters&&!filters.country&&storyModel&&
    mapKey(filters)===mapKey(storyModel.global)
  openMap(filters)
  if(filters){
    const example=storyModel?.example&&[storyModel.filters,storyModel.global].some(sample=>mapKey(sample)===mapKey(filters))
    return load({...empty(),...filters},!sameWorld,{push:false,tab,personal:personal??!example,job})
  }
  sync();refreshRegion()
  if(innerWidth>=1000)field.focus()
}
for(const el of document.querySelectorAll('#expandMap,#again,[data-explore]'))el.onclick=()=>explore()
$('#back').onclick=backToStory
document.addEventListener('keydown',e=>{
  if(e.key==='Escape'&&!$('#panel').open&&selected()&&!regional.dismissHint()&&!cityControls.vicinity?.dismissTime?.())backToStory()
})

// Restore only known fields and clamp numeric values from URLs or device storage.
// The origin performs the authoritative validation.
function parseFilters(p){
  const filters=empty()
  for(const k of Object.keys(filters))if(p[k])filters[k]=p[k]
  filters.q=mapConfig.companyLinks?.inspect(filters.q)?'':String(filters.q).slice(0,160)
  if(filters.org&&!/^[a-f0-9]{20}$/.test(filters.org))filters.org=''
  filters.employer=String(filters.employer).slice(0,150)
  if(!full.countries.some(v=>v.code===filters.country)&&filters.country!=='XX')filters.country=''
  for(const k of ['city','compare'])if(!/^\d+$/.test(filters[k]))filters[k]=''
  if(!filters.city||filters.compare||!['25','50','100'].includes(filters.radius))filters.radius=''
  if(!filters.city||filters.compare||!['30','45','60'].includes(filters.drive))filters.drive=''
  if(filters.drive)filters.radius=''
  for(const k of ['remote','week','exact'])if(filters[k]!=='1')filters[k]=''
  if(!/^[A-Z]{2}$/.test(filters.from))filters.from=''
  if(!/^\d+$/.test(filters.since)||Number(filters.since)>catalogTime())filters.since=''
  if(filters.scope!=='title')filters.scope=''
  filters.offset=Math.min(full.total,Math.max(0,parseInt(filters.offset)||0))
  return filters
}
let navigation=0
async function restorePage(entry){
  if(!full)return
  stopReturn()
  // A tab restored after a catalog switch may still hold the old numeric rowid.
  if(entry?.detail&&entry.detailVersion!==mapConfig.version){
    const {detail,detailVersion,related,...search}=entry
    entry=search.filters?search:null
  }
  const rev=++navigation
  restoring=true
  try{
    if($('#panel').open)$('#panel').close()
    const hash=location.hash
    const p=entry?.filters?{...entry.filters,view:entry.view}:hash.startsWith('#explore?')?
      Object.fromEntries(new URLSearchParams(hash.slice(9))):location.pathname.startsWith('/map/')?landing:null
    if(p){
      openMap()
      storyScroll=entry?.storyScroll||0
      setSheet(entry?.sheet||(entry?.expanded?'list':'split'))
      if(entry?.world)atlas.restoreWorld(entry.world)
      const restore=entry||{driveUnavailable:p===landing&&p.driveUnavailable}
      // Public paths carry the posting's edition in the query. A fragment
      // or history filter must not silently repin an old ID to this catalog.
      const version=p===landing?new URLSearchParams(location.search).get('v'):p.v
      const job=entry?.detail||(version&&version===mapConfig.version?p.job:undefined)
      await load(parseFilters(p),true,{push:false,tab:p.view,restore,job})
    }else if(selected())exitMap(hash.slice(1),entry?.story||0)
    else if(entry?.story!=null)window.scrollTo(0,entry.story)
  }finally{if(navigation===rev)restoring=false}
}
history.scrollRestoration='manual'
// The browser owns a history traversal. Replaying a saved state must not push
// another entry while the traversal is in progress.
window.addEventListener('popstate',e=>{
  // A detail overlay has its own Back step, without rebuilding the list underneath.
  if(overlayStep&&$('#panel').open&&!e.state?.detail){
    overlayStep=false
    $('#panel').close()
    return
  }
  restorePage(e.state)
})
// The catalog is immutable for the life of this page. Index its labels
// once for the location control and the job cards on every subsequent page.
let initializing,marketsByName,marketByCode
// Wait for the embedded world result before validating country references in
// arriving shares, explorer URLs or saved searches.
window.addEventListener('DOMContentLoaded',async()=>{
  $('#company-fallback')?.remove()
  measureStory();toggle(paused)
  initializing=load({},false,{push:false})
  await initializing
  if(!full){
    app.dispatchEvent(new Event('mapunavailable'))
    return
  }
  startPersonal()
  if(!selected())await restorePage(history.state)
  if(companySeed&&selected()&&state.org)syncURL()
  if(!selected())updateStory()
  else if(incoming){
    metric('shared_visit')
    if(['linkedin','x','whatsapp'].includes(shareSource))metric('shared_visit_'+shareSource)
  }
  // Release any intent captured while the engine was in flight only after
  // the default search has started. A user choice can then supersede it.
  app.dispatchEvent(new Event('mapready'))
})
