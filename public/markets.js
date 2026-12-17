'use strict'
// Country and profession controls for the story. Keep the example isolated from the
// visitor’s own filters and the full explorer state.
const marketNames=new Intl.DisplayNames('en',{type:'region'})
// Sort and render the same labels in several places. Translate a region
// once per page instead of calling Intl for every sort comparison.
const regionLabels=new Map([['XX','Unknown country']])
function countryName(cc){
  if(!cc)return 'Worldwide'
  if(!regionLabels.has(cc))regionLabels.set(cc,marketNames.of(cc))
  return regionLabels.get(cc)
}
let marketIndex,marketFlight,locationRun=0,storyChoice
const choice=$('#countryChoice')
choice.append(...mapConfig.codes.slice().sort((a,b)=>countryName(a).localeCompare(countryName(b)))
  .map(code=>new Option(flagText(code,countryName(code)),code)))
choice.onchange=()=>{
  locationRun++
  $('#locate').disabled=false
  updateStory(undefined,{cc:choice.value,chosen:true})
}

// Build this small dictionary only when the country field is first opened.
// Counts are attached per opening so a new role never shows a previous total.
function countryDictionary(codes,labels,names,normalize){
  return codes.map(code=>{
    const name=labels[0].of(code)
    const keys=new Set(names({type:'country',name}))
    for(const language of labels)keys.add(normalize(language.of(code)))
    return {code,name,keys:[...keys].filter(Boolean)}
  })
}
function filterCountries(countries,query,selectedCode){
  const rank=item=>{
    if(!query)return item.code===selectedCode?0:1
    if(item.code.toLowerCase()===query||item.keys.includes(query))return 0
    if(item.keys.some(k=>k.startsWith(query)))return 1
    if(item.keys.some(k=>k.includes(' '+query)))return 2
    return query.length>=3&&item.keys.some(k=>k.includes(query))?3:-1
  }
  // Prefer a complete country name or ISO code to a partial match in a
  // bigger market. Use job volume only to break ties of equal quality.
  return countries.map(item=>({...item,rank:rank(item)})).filter(item=>item.rank>=0)
    .sort((a,b)=>a.rank-b.rank||b.n-a.n||a.name.localeCompare(b.name))
}

// Keep the original country control as the source for programmatic changes.
// Search only edits a draft. Click or Enter is the single point of commitment.
function installCountrySearch(){
  const shell=node('div','','countryPicker')
  const flag=node('span','','countryIcon')
  const touch=action('',()=>open(true),'countryTrigger')
  touch.setAttribute('aria-haspopup','dialog')
  const desktop=field()
  desktop.id='countryInput'
  const lens=document.createElementNS('http://www.w3.org/2000/svg','svg')
  lens.setAttribute('aria-hidden','true')
  lens.innerHTML='<use href="#lens"></use>'
  shell.append(flag,desktop,touch,lens)
  choice.after(shell)
  choice.hidden=true

  let dictionary,session
  function field(){
    const input=node('input','','countryField')
    input.type='text'
    input.placeholder='Search countries'
    input.spellcheck=false
    input.autocomplete='off'
    input.enterKeyHint='go'
    input.maxLength=80
    input.setAttribute('aria-label','Country or territory')
    input.setAttribute('role','combobox')
    input.setAttribute('aria-autocomplete','list')
    input.setAttribute('aria-expanded','false')
    input.setAttribute('aria-haspopup','listbox')
    return input
  }
  function sync(){
    const code=choice.value
    const name=countryName(code)
    flagLabel(flag,code,'')
    touch.textContent=name
    touch.setAttribute('aria-label','Change country, '+name)
    if(!session)desktop.value=name
    else session.refresh()
  }
  function open(sheet){
    if(session||dialog.open)return
    const normalize=typeof EntitySearch==='undefined'?
      text=>text.normalize('NFKD').replace(/\p{M}/gu,'').toLowerCase().trim():EntitySearch.norm
    if(!dictionary){
      const languages=new Set(['en','es',navigator.language||'en'])
      const labels=Array.from(languages,language=>new Intl.DisplayNames(language,{type:'region'}))
      const names=typeof EntitySearch==='undefined'?()=>[]:EntitySearch.names
      dictionary=countryDictionary(mapConfig.codes,labels,names,normalize)
    }
    const input=sheet?field():desktop
    const menu=node('div','','countryMenu')
    const summary=node('div','','countryPrompt')
    const list=node('div','','countryList')
    const live=node('span','','countryAnnounce')
    list.id='countryResults'
    list.setAttribute('role','listbox')
    list.setAttribute('aria-label','Countries and territories')
    live.setAttribute('role','status')
    menu.append(summary,list,live)
    let stopFit,items=[],cursor=-1,rows=[],counts,fillTimer
    const events=new AbortController()
    const listen=(el,name,fn,opts={})=>el?.addEventListener(name,fn,{...opts,signal:events.signal})
    const mine=session={refresh}
    if(sheet){
      dialog.classList.add('countryPanel')
      panel('Choose a country',null,{inBody:true})
      const bar=node('div','','countryBar')
      bar.append(lens.cloneNode(true),input)
      contents.append(bar,menu)
      stopFit=trackSearchViewport()
      listen(dialog,'close',close)
    }else{
      document.body.append(menu)
      // The sticky story page clips overflow. Place the popup in viewport
      // coordinates instead and keep wheel gestures inside the result list.
      const bounds=shell.getBoundingClientRect()
      const above=bounds.top-18,below=innerHeight-bounds.bottom-18
      const up=below<255&&above>below
      const width=Math.min(innerWidth-24,Math.max(344,bounds.width))
      menu.style.width=width+'px'
      menu.style.left=Math.max(12,Math.min(bounds.left,innerWidth-width-12))+'px'
      menu.style[up?'bottom':'top']=(up?innerHeight-bounds.top+6:bounds.bottom+6)+'px'
      menu.style.maxHeight=Math.min(362,up?above:below)+'px'
      listen(menu,'wheel',e=>e.stopPropagation(),{passive:true})
      listen(menu,'mousedown',e=>e.preventDefault())
      listen(document,'pointerdown',e=>{
        if(!menu.contains(e.target)&&!shell.contains(e.target))close()
      },{capture:true})
      listen(window,'scroll',close,{passive:true})
      listen(window,'resize',close)
      listen(input,'blur',close)
    }
    function close(){
      if(session!==mine)return
      events.abort()
      clearTimeout(fillTimer)
      session=null
      menu.remove()
      input.setAttribute('aria-expanded','false')
      input.removeAttribute('aria-controls')
      input.removeAttribute('aria-activedescendant')
      if(sheet){
        stopFit(true)
        dialog.classList.remove('countryPanel')
        if(dialog.open)dialog.close()
      }
      sync()
    }
    function choose(i){
      if(session!==mine||!items[i])return
      const code=items[i].code
      close()
      if(code===choice.value&&storyChoice?.cc===code&&storyModel?.place.code===code&&!$('#locate').disabled)return
      choice.value=code
      sync()
      choice.dispatchEvent(new Event('change',{bubbles:true}))
    }
    function point(i){
      if(!items.length)return
      rows[cursor]?.setAttribute('aria-selected','false')
      cursor=Math.max(0,Math.min(i,items.length-1))
      if(!rows[cursor])appendRows()
      const row=rows[cursor]
      row.setAttribute('aria-selected','true')
      input.setAttribute('aria-activedescendant',row.id)
      // Scroll only the popup. scrollIntoView could move the story camera.
      const y=row.offsetTop
      if(y<list.scrollTop)list.scrollTop=y
      else if(y+row.offsetHeight>list.scrollTop+list.clientHeight)
        list.scrollTop=y+row.offsetHeight-list.clientHeight
    }
    // Keep the first tap and clearing the input cheap on slower phones.
    // Complete the list after typing settles, or as soon as the visitor
    // starts to scroll. All candidates participate in ranking from the start.
    function appendRows(limit=items.length){
      if(rows.length>=limit)return
      const fragment=document.createDocumentFragment()
      for(let i=rows.length;i<limit;i++){
        const {name,code,n}=items[i]
        const row=node('div','','countryOption')
        row.id='market-'+code
        row.dataset.index=i
        row.setAttribute('role','option')
        row.setAttribute('aria-selected','false')
        row.setAttribute('aria-posinset',i+1)
        row.setAttribute('aria-setsize',items.length)
        if(code===choice.value)row.setAttribute('aria-current','true')
        const label=flagLabel(node('span','','countryLabel'),code,name)
        const jobs=node('span',jobCountText(n),'countryJobs')
        const key=node('kbd','Enter ↵')
        key.setAttribute('aria-hidden','true')
        row.append(label,jobs,key)
        rows.push(row)
        fragment.append(row)
      }
      list.append(fragment)
    }
    function render(){
      const query=normalize(input.value)
      items=filterCountries(counts,query,choice.value)
      const total=items.length
      summary.textContent=total?(query?'Matching countries':'Countries by job count'):'No country found'
      live.textContent=total===1?'1 match':fmt(total)+' matches'
      input.removeAttribute('aria-activedescendant')
      cursor=-1
      clearTimeout(fillTimer)
      rows=[]
      list.replaceChildren()
      if(!total){
        list.append(node('div','Try a country name or two-letter code.','countryEmpty'))
        return
      }
      appendRows(Math.min(24,total))
      if(rows.length<total)fillTimer=setTimeout(appendRows,240)
      list.scrollTop=0
      point(0)
    }
    function refresh(){
      const totals=new Map(storyModel?.world.countries.map(p=>[p.code,p.n]))
      counts=dictionary.map(e=>({...e,n:totals.get(e.code)||0}))
      render()
    }
    listen(list,'scroll',()=>{if(list.scrollTop>0)appendRows()},{passive:true})
    listen(list,'click',e=>{
      const row=e.target.closest('[role=option]')
      if(row)choose(Number(row.dataset.index))
    })
    listen(input,'input',render)
    listen(input,'keydown',e=>{
      if(e.isComposing||e.keyCode===229)return
      if(e.key==='Escape'){e.preventDefault();e.stopPropagation();close();return}
      if(e.key==='Enter'){e.preventDefault();choose(cursor);return}
      if(e.key!=='ArrowDown'&&e.key!=='ArrowUp')return
      e.preventDefault()
      point(cursor+(e.key==='ArrowDown'?1:-1))
    })
    input.value=''
    input.setAttribute('aria-expanded','true')
    input.setAttribute('aria-controls',list.id)
    refresh()
    input.focus({preventScroll:true})
  }
  desktop.onfocus=desktop.onclick=()=>open(false)
  desktop.onkeydown=e=>{
    if(session||e.ctrlKey||e.altKey||e.metaKey||e.isComposing)return
    if(e.key.length===1||['Enter','Backspace','ArrowDown','ArrowUp'].includes(e.key)){
      if(e.key.length!==1)e.preventDefault()
      open(false)
    }
  }
  sync()
  return sync
}
const syncCountrySearch=installCountrySearch()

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
// A blocked iframe or header can produce the same PERMISSION_DENIED as a
// visitor declining the prompt. Detect policy first so we don't ask people to
// change their device settings when those settings cannot fix the problem.
function locationBlock(){
  if(window.isSecureContext===false)return 'Location requires HTTPS. Choose a country or browse cities.'
  const policy=document.permissionsPolicy||document.featurePolicy
  if(policy?.allowsFeature?.('geolocation')===false)return 'Location is disabled on this page. Choose a country or browse cities.'
  if(!navigator.geolocation?.getCurrentPosition)return 'Location is unavailable in this browser. Choose a country or browse cities.'
}
function locationError(code){
  if(code===1)return 'Location access is off. Allow it in your browser or choose a country.'
  if(code===3)return 'Location timed out. Try again or choose a country.'
  return 'Location unavailable. Choose a country or browse cities.'
}

// Resolve the country on this device. A country chosen manually while the
// prompt is open takes precedence, even if the request eventually succeeds.
$('#locate').onclick=async()=>{
  const run=++locationRun
  const message=$('#marketSource')
  const block=locationBlock()
  if(block){message.textContent=block;return}
  $('#locate').disabled=true
  message.textContent='Checking location on this device…'
  try{
    const {coords}=await new Promise((ok,fail)=>navigator.geolocation.getCurrentPosition(ok,fail,
      {maximumAge:300000,timeout:8500,enableHighAccuracy:false}))
    if(run!==locationRun||selected())return
    const cc=countryAt(await cityShapes(),[coords.longitude,coords.latitude])
    if(run!==locationRun||selected())return
    if(!mapConfig.codes.includes(cc)){
      message.textContent='No country found at this location. Choose a country or browse cities.'
      return
    }
    await updateStory(undefined,{cc,chosen:true,point:{lat:coords.latitude,lon:coords.longitude}})
  }catch(error){
    if(run===locationRun)message.textContent=locationError(error?.code)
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
    // Prime the country page only. The city below has its own counts
    // and a different set of jobs, even when both totals happen to match.
    if(example&&market&&count&&!signal?.aborted)rememberMarket(market,{...filters,country:cc},data)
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
  const localChoice=!!city&&(!!opts.point||String(city.id)===wanted)
  return {place,city:city||null,local,data,widen,source,localChoice,titles:market?.titles||[],
    ...cityAlternative(city,cities,localChoice)}
}

// The line of copy and the second label on the map must refer to the same
// city. Prefer a nearby option after an explicit choice and volume elsewhere.
function cityAlternative(city,cities,localChoice){
  if(!city)return {}
  const other=cities.find(p=>p.id!==city.id)
  if(!other)return {}
  if(!localChoice)return {alternative:other}
  let nearest=Infinity,alternative=other
  for(const p of cities){
    if(p.id===city.id)continue
    const d=distanceTo(city,p)
    if(d<nearest){nearest=d;alternative=p}
  }
  const distance=12742*Math.asin(Math.sqrt(Math.min(1,nearest)))
  return distance<=100?{alternative,km:Math.round(distance)}:{alternative:other}
}

// The CTA opens the selected city. Lead with its count and name the wider
// market separately. Jobs can list more than one city, so never add the counts.
function cityInsight(caption,model){
  const {place,city,filters,data,alternative,km}=model
  const role=filters.scope==='title'&&filters.q?.length<=30?filters.q:''
  const label=role?fmt(city.n)+' '+role+(city.n===1?' job':' jobs'):jobCountText(city.n)
  caption.append(node('strong',label+' in '+cityLabel(city)))
  const context=node('span','','cityContext')
  context.append(fmt(data.countryCount)+' across ',flagLabel(node('bdi',''),place.code,place.name))
  if(alternative){
    context.append(' · '+fmt(alternative.n)+' in '+cityLabel(alternative))
    if(km){
      context.append(' ('+fmt(km)+' km)')
      context.title='Straight-line distance between city centers'
    }
  }
  caption.append(context)
}

// Keep empty markets, explicit searches and example fallbacks distinct in the copy
// so visitors know which filters a button will carry forward.
function cityCopy(model){
  const {place,city,filters,world,global,data,source,widen,titles,ctx}=model
  const cc=place.code,count=data.countryCount
  choice.value=cc
  syncCountrySearch()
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
    if(city)cityInsight(caption,model)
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

// Stay on the regional projection. At 1x the whole globe is visible, so
// keep at least 3.4x unless one of the countries itself needs a wider view.
// Neighbours barely lift. Crossing an ocean takes longer and opens the view.
function marketPath(from,to){
  const rad=Math.PI/180
  const dx=((to.x-from.x)%360+540)%360-180,dy=to.y-from.y
  const distance=rad*Math.hypot(dx*Math.cos((from.y+to.y)*rad/2),dy)
  const wide=Math.min(from.z,to.z)
  const span=1/wide+distance*(.065+.22*ease(distance/.9))
  const cruise=Math.min(wide,Math.max(3.4,1/span))
  // Spend more of the trip on the side that needs the larger scale change.
  // Interpolating log zoom gives islands and large countries the same easing.
  const up=Math.log(from.z/cruise),down=Math.log(to.z/cruise)
  const travel=distance*cruise
  const side=.5+.28*travel
  const peak=(up+side)/(up+down+2*side)
  const zoom=t=>cruise*Math.exp(t<peak?up*ease(1-t/peak):down*ease((t-peak)/(1-peak)))
  const ms=Math.round(Math.min(3300,Math.max(720,580+300*(up+down)+460*Math.sqrt(travel))))
  // A degree of motion fills more pixels close to the ground. Integrate
  // inverse zoom once per trip so most lateral movement happens at altitude,
  // slowing smoothly on the way in without a last-frame pan.
  const steps=64,pan=new Float64Array(steps+1)
  for(let i=0;i<steps;i++){
    const t=(i+.5)/steps
    pan[i+1]=pan[i]+t*(1-t)/zoom(t)
  }
  return {ms,at(t){
    if(t<=0)return from
    if(t>=1)return to
    const n=t*steps,i=Math.floor(n)
    const u=blend(pan[i],pan[i+1],n-i)/pan[steps]
    return {x:from.x+dx*u,y:from.y+dy*u,z:zoom(t)}
  }}
}
function marketCamera(now,t){
  if(!marketFlight)return
  if(paused||motion.matches||manual||t<.96){marketFlight=null;return}
  // The actual target is known only after the new country is fitted. The
  // first paint starts at the last displayed pose, even on rapid changes.
  const trip=marketFlight
  return to=>{
    trip.start??=now
    trip.path??=marketPath(trip.from,to)
    const progress=(now-trip.start)/trip.path.ms
    if(progress>=1){marketFlight=null;return to}
    drawStory()
    return trip.path.at(progress)
  }
}
