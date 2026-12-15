'use strict'
// Country and profession controls for the story. Keep the example isolated from the
// visitor’s own filters and the full explorer state.
const marketNames=new Intl.DisplayNames('en',{type:'region'})
const countryName=cc=>cc==='XX'?'Unknown country':cc?marketNames.of(cc):'Worldwide'
let marketIndex,marketFlight,locationRun=0,storyChoice
const choice=$('#countryChoice')
for(const code of mapConfig.codes.slice().sort((a,b)=>countryName(a).localeCompare(countryName(b))))
  choice.add(new Option(flagText(code,countryName(code)),code))
choice.onchange=()=>{
  locationRun++
  $('#locate').disabled=false
  updateStory(undefined,{cc:choice.value,chosen:true})
}
const professionGroups=mapConfig.professions||[]
const roleChoices=professionGroups.flatMap(group=>group.roles)
// The same small line drawing identifies a field in the strip and the picker.
const fieldPaths={
  'Software & data':'M7 6 2 12l5 6m10-12 5 6-5 6M14 3l-4 18',
  'Product & design':'M3 3l14 3 2 9-4 4-9-2zM3 3l7 7m3.5 2a2 2 0 1 1-4 0 2 2 0 1 1 4 0M14 21l7-7',
  'Health & care':'M3 10a5.3 5.3 0 0 1 9-5 5.3 5.3 0 0 1 9 5M5 15l7 6 7-6M2 12h6l2-4 3 8 2-4h7',
  'Sales & marketing':'M3 9h5l12-5v14L8 13H3zM8 9v4m-3 0 2 7h3l-2-7',
  'Engineering & trades':'M14 6a5.5 5.5 0 0 0-1 5L4 18a2 2 0 0 0 3 3l7-9a5.5 5.5 0 0 0 7-7l-4 4-3-3 3-3a5 5 0 0 0-3 3Z',
  'Finance & business':'M3 3v18h18M8 16v-5m5 5V6m5 10V9',
  'Operations & logistics':'M3 17H2V5h12v12H9m5-9h4l4 5v4h-1m-7 0h1M9 17.5a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0m11 0a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0',
  'Education & people':'M2 9l10-5 10 5-10 5zM6 11v6q6 5 12 0v-6m4-2v7',
  'Retail & hospitality':'M3 10l2-6h14l2 6q0 5-6 2-3 3-6 0-6 3-6-2ZM5 14v6h14v-6m-9 6v-4h4v4'
}
function fieldIcon(field){
  const ns='http://www.w3.org/2000/svg'
  const icon=document.createElementNS(ns,'svg'),path=document.createElementNS(ns,'path')
  icon.setAttribute('viewBox','0 0 24 24')
  icon.setAttribute('aria-hidden','true')
  icon.setAttribute('class','fieldIcon')
  path.setAttribute('d',fieldPaths[field]||'M3 6h18v14H3zM9 6V3h6v3')
  icon.append(path)
  return icon
}
// Build both the short list and the extended picker from the role groups in this
// catalog. Counts come from the same title-only query as the map.
function professionChip(title,extra=false){
  const chip=action(title,()=>chooseProfession(title),extra?'idea extraRole':'idea')
  const field=professionGroups.find(g=>g.roles.some(r=>r.title===title))?.field
  if(field){
    chip.dataset.field=field
    chip.setAttribute('aria-label',title+' · '+field)
    chip.prepend(fieldIcon(field))
  }
  return chip
}
const roleStrip=node('div','','roleStrip')
const roleIdeas=$('#roleIdeas')
roleIdeas.setAttribute('role','group')
roleIdeas.setAttribute('aria-label','Popular professions')
roleIdeas.append(roleStrip)
function chooseProfession(title){
  if(dialog.open)dialog.close()
  updateStory(title)
}
function updateProfessionChips(query){
  const selected=roleChoices.find(r=>r.title.toLowerCase()===query.toLowerCase())
  const extra=roleStrip.querySelector('.extraRole')
  if(extra&&extra.textContent!==selected?.title)extra.remove()
  if(selected&&!suggestedRoles.includes(selected.title)&&!roleStrip.querySelector('.extraRole')){
    roleStrip.prepend(professionChip(selected.title,true))
    roleStrip.scrollLeft=0
  }
  for(const button of roleStrip.children)
    button.setAttribute('aria-pressed',String(button.textContent.toLowerCase()===query.toLowerCase()))
}
// The picker groups the additional examples by field. A visitor can still search a
// title outside the curated examples.
function browseProfessions(){
  panel('Explore popular roles')
  const field=node('select','','professionField')
  field.setAttribute('aria-label','Filter by field')
  field.add(new Option('All fields',''))
  for(const group of professionGroups)field.add(new Option(group.field,group.field))
  const list=node('div','','professionList')
  function render(){
    list.replaceChildren()
    for(const group of professionGroups){
      if(field.value&&field.value!==group.field)continue
      const heading=node('h3',group.field)
      heading.prepend(fieldIcon(group.field))
      list.append(heading)
      for(const {title,total,markets} of group.roles){
        const row=action('',()=>chooseProfession(title),'professionRow')
        row.setAttribute('aria-pressed',String(storyModel?.global.q?.toLowerCase()===title.toLowerCase()))
        const name=node('span',title)
        name.append(node('small',fmt(markets)+' countries and territories'))
        row.append(name,node('span',jobCountText(total),'professionTotal'))
        list.append(row)
      }
    }
  }
  field.onchange=render
  render()
  contents.append(field,list)
}
const suggestedRoles=['Data scientist','Nurse','Product designer','Accountant','Teacher','Chef','Software engineer']
for(const title of suggestedRoles){
  if(roleChoices.length&&!roleChoices.some(role=>role.title===title))continue
  roleStrip.append(professionChip(title))
}
if(roleChoices.length){
  const more=action('More roles',browseProfessions,'idea moreRoles')
  more.setAttribute('aria-haspopup','dialog')
  more.setAttribute('aria-controls','panel')
  roleIdeas.append(more)
}

function distanceTo(a,b){
  const rad=Math.PI/180
  return Math.sin((b.lat-a.lat)*rad/2)**2+Math.cos(a.lat*rad)*Math.cos(b.lat*rad)*Math.sin((b.lon-a.lon)*rad/2)**2
}
function nearMarkets(place,rows){
  return rows.filter(r=>r.code!==place.code).sort((a,b)=>distanceTo(place,a)-distanceTo(place,b)).slice(0,2)
}
// Only request device coordinates after an explicit action. Resolve the country on
// the local land mesh and use the point to choose a nearby city.
$('#locate').onclick=async()=>{
  const run=++locationRun
  $('#locate').disabled=true
  $('#marketSource').textContent='Checking location on this device…'
  try{
    const {coords}=await new Promise((ok,fail)=>navigator.geolocation.getCurrentPosition(ok,fail,
      {maximumAge:300000,timeout:8500,enableHighAccuracy:false}))
    const cc=countryAt(await cityShapes(),[coords.longitude,coords.latitude])
    if(!mapConfig.codes.includes(cc))throw Error()
    if(run===locationRun&&!selected())await updateStory(undefined,{cc,chosen:true,point:{lat:coords.latitude,lon:coords.longitude}})
  }catch{
    if(run===locationRun)$('#marketSource').textContent='Location unavailable. Choose a country above or browse cities.'
  }finally{if(run===locationRun)$('#locate').disabled=false}
}

// Resolve the market independently of the visible text. Only a built-in example can
// widen to other roles when the requested country has no matches.
async function localExample(world,global,example,opts,get,signal){
  let cc=opts.cc||storyChoice?.cc||device.country,market
  let source=''
  if(!cc&&mapConfig.hint){
    try{
      const hint=await readJSON('/map-country.json',signal)
      if(mapConfig.codes.includes(hint.country)){cc=hint.country;market=hint.place?hint:null;source='Approximate country from your network'}
    }catch{}
  }
  // The trusted edge may be absent on local servers and VPNs. Never ask
  // for GPS or look up an IP to choose the first example. Keep the time
  // zone in the tab and don't promote a guess into a saved preference.
  if(!cc){
    const suggested=timeZoneMarket()
    if(mapConfig.codes.includes(suggested)){
      cc=suggested
      source='Country estimated from your time zone'
    }
  }
  if(!cc){
    cc=example?mapConfig.country:world.countries[0]?.code||mapConfig.country
    source=world.countries.length?'Top market by listings':'Example country'
  }
  let place=full.countries.find(p=>p.code===cc)
  const role=world.countries.find(p=>p.code===cc)
  const widen=example&&!role&&!!place
  const filters=widen?empty():global
  const base=widen?full:world
  const count=(widen?place:role)?.n||0
  let data
  if(!market&&(!place||example&&(cc!==mapConfig.country||opts.point))){
    marketIndex??=await readJSON(mapConfig.markets,signal)
    market=await readJSON(marketIndex[cc],signal)
  }
  if(market)place=market.place
  if(example&&market||!count){
    data={...base,cards:[],local:{places:example?market?.places||[]:[]},countryCount:count,matches:count,city:null}
  }else data=await get({...filters,country:cc})
  const cities=data.local.places
  const wanted=opts.city||(!opts.chosen&&cc===storyChoice?.cc?storyChoice.city:'')
  const city=opts.point?cities.reduce((p,c)=>!p||distanceTo(opts.point,c)<distanceTo(opts.point,p)?c:p,null):
    cities.find(c=>String(c.id)===wanted)||cities[0]
  const local={...filters,country:cc,city:city?String(city.id):''}
  if(city){
    if(example&&market)data={...data,matches:city.n,city}
    else data=await get(local)
  }
  if(opts.point)source=city?'Nearest city with matches · location stays on device':'Located on this device'
  return {place,city:city||null,local,data,widen,source,titles:market?.titles||[]}
}

// A posting can name several cities or none. Compare each city's own
// count to the national total. Subtraction would invent a location for
// the unplaced listings and miss multi-location employers.
function cityInsight(caption,city,places,total){
  const other=places.find(p=>p.id!==city.id)
  const lead=city.n>=(other?.n||0)
  const share=Math.round(100*city.n/total)
  const percent=total>=10&&share>0&&share<100?' ('+share+'%)':''
  const location=flagLabel(node('strong',''),city.country,cityLabel(city))
  if(total===1)caption.append('The only posting lists ',location,'.')
  else if(city.n===total)caption.append('All '+fmt(total)+' postings list ',location,'.')
  else caption.append(location,' is listed in ',node('strong',fmt(city.n)+' of '+fmt(total)+' postings'),percent,'.')
  if(!other){
    const rest=total-city.n
    if(rest>0)caption.append(rest===1?' One has no mapped city.':' The other '+fmt(rest)+' have no mapped city.')
    return
  }
  const km=Math.round(12742*Math.asin(Math.sqrt(Math.min(1,distanceTo(city,other)))))
  const distance=km?', about '+fmt(km)+' km away,':''
  const name=cityLabel(other)
  const relation=!lead?' leads with ':other.n===city.n?' also has ':' is next with '
  const alternative=node('span',' '+name+distance+relation+fmt(other.n)+'.')
  if(km)alternative.title='Straight-line distance between city centers'
  caption.append(alternative)
}

// Keep empty markets, explicit searches and example fallbacks distinct in the copy
// so visitors know which filters a button will carry forward.
function cityCopy(model){
  const {place,city,filters,world,global,data,source,widen,titles,ctx}=model
  const cc=place.code,count=data.countryCount
  choice.value=cc
  const places=data.local.places
  const detail=city?fmt(places.length)+(places.length===1?' city':' cities')+' with postings':''
  $('#marketSource').textContent=[source,detail].filter(Boolean).join(' · ')
  const topic=[global.q,global.employer,...world.entityLabels||[],global.remote&&'remote',global.week&&'posted 7d',global.from&&'remote from '+countryName(global.from)].filter(Boolean).join(' · ')||'All roles'
  const caption=$('#cityText')
  caption.replaceChildren()
  if(!city)caption.append(flagLabel(node('bdi',''),cc,place.name),' · ')
  if(!place.n)caption.append('No postings in this catalog yet. Try a nearby market or help add an employer.')
  else if(!count)caption.append('No matches for “'+topic+'”. Your filters are still active.')
  else{
    if(widen)caption.append('No Data scientist titles here. Showing all roles. ')
    if(city)cityInsight(caption,city,places,count)
    else caption.append(fmt(count)+(count===1?' posting':' postings')+' nationwide. No city information available.')
  }
  const options=$('#options')
  options.replaceChildren()
  const offer=(text,fn)=>options.append(action(text,fn,'idea'))
  if(widen)for(const {title} of titles)offer(title,()=>updateStory(title,{cc}))
  if(count<10||widen){
    if(!widen&&place.n>count)offer('All roles here',()=>explore({...empty(),country:cc},'jobs'))
    if(world.total&&count)offer((widen?'Data scientist worldwide':'Worldwide')+' · '+fmt(world.total),()=>explore(global,'jobs'))
    if(!global.from)offer('Remote from '+place.name,()=>explore({...global,from:cc},'jobs'))
    if(!count)for(const p of nearMarkets(place,world.countries))offer(flagText(p.code,p.name),()=>updateStory(undefined,{cc:p.code,chosen:true}))
    if(!place.n){
      const add=external('Add a company →','https://career-ops.org/docs/introduction/guides/add-your-company','idea')
      add.setAttribute('data-add-board','')
      options.append(add)
    }
  }
  $('#cityJobs').textContent=count?'Explore jobs →':world.total?'Search worldwide →':'Change search →'
  $('#cityJobs').onclick=()=>count?explore(filters,'jobs'):world.total?explore(global,'jobs'):goToChapter(chapters.indexOf($('#opportunity')),true)
  $('#storyCompare').hidden=!city
  $('#storyCompare').onclick=()=>explore(filters,'compare')
  $('#browseCities').hidden=!city
  $('#browseCities').onclick=()=>explore({...filters,city:''},'cities')
  $('#cityShare').onclick=()=>sharePanel(ctx)
  $('#cityShare').hidden=!count
  $('#cityShare').textContent=city?'Share city ↗':'Share country ↗'
}

// Reframe the existing projection over the shortest arc, pulling back for
// long journeys. A gesture or a chapter change hands control back immediately.
function marketCamera(now,t){
  if(!marketFlight)return
  const {start,from}=marketFlight
  const u=ease((now-start)/1050)
  if(paused||motion.matches||manual||t<.96||u===1){marketFlight=null;return}
  drawStory()
  return to=>{
    const dx=((to.x-from.x)%360+540)%360-180
    const far=clamp(Math.hypot(dx,to.y-from.y)/55)
    const z=from.z*(to.z/from.z)**u
    return {x:from.x+dx*u,y:blend(from.y,to.y,u),z:z**(1-far*Math.sin(Math.PI*u)**2)}
  }
}
