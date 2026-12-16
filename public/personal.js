'use strict'
// Device-local saved searches and catalog baselines. All functionality must remain
// usable when browser storage is disabled or full.
const deviceKey='career-ops.map.v1'
const freshDevice=()=>({saved:[],country:'',recent:null})
let device=freshDevice(),storageOK=true
const catalogTime=()=>Math.floor(Date.parse(full.meta.built)/1000)
const savedLimit=16
function persist(){
  try{localStorage.setItem(deviceKey,JSON.stringify(device));storageOK=true}
  catch{storageOK=false}
}
const stableFilters=f=>({...parseFilters(f),offset:0,since:''})
const searchId=f=>mapKey(stableFilters(f))
const findSaved=f=>device.saved.find(e=>searchId(e.filters)===searchId(f))
const seenJobs=new Set(),distinctSearches=new Set()
// Read the device state once. Count visits before any async job request so
// early exits are included. Blocked storage cannot tell first visits apart.
let priorDevice
try{priorDevice=JSON.parse(localStorage.getItem(deviceKey))}catch{storageOK=false}
const ownJobOpened=measureMapVisit({
  doc:document,now:()=>performance.now(),emit:metric,device:innerWidth<1000?'mobile':'desktop',
  entry:entryType({path:location.pathname,shared:!!landing||location.hash.startsWith('#explore?'),job:landing?.job}),
  history:!storageOK?'unavailable':priorDevice?.visit?'returning':'first'
})
// Storage can outlive a schema or catalog update. Validate rows, cap the saved list
// and normalize each filter before it re-enters the explorer.
function startPersonal(){
  try{
    const old=priorDevice
    priorDevice=null
    const valid=e=>e&&e.filters&&typeof e.label==='string'&&Number.isInteger(e.seen)&&e.seen>0&&e.seen<=catalogTime()
    if(old&&Array.isArray(old.saved)){
      device={...freshDevice(),...old,saved:old.saved.filter(valid).slice(0,savedLimit),recent:valid(old.recent)?old.recent:null}
      if(!mapConfig.codes.includes(device.country))device.country=''
      for(const row of [device.recent,...device.saved].filter(Boolean))row.filters=stableFilters(row.filters)
      if(Date.now()>device.visit&&Date.now()-device.visit<=7*86400000)metric('return_within_7_days')
    }
  }catch{storageOK=false}
  device.visit=Date.now()
  persist()
  updateWelcome()
  checkUpdates()
}
function searchLabel(f,data){
  const area=data.comparison?.map(p=>p.name).join(' vs ')||[data.city?.name,f.country&&countryName(f.country)].filter(Boolean).join(', ')
  return [f.q||f.employer||(!f.entities&&'All roles'),...data.entityLabels||[],f.q&&f.employer,area,+f.radius?f.radius+' km':'',f.scope&&'Title only',f.remote&&'Remote',
    f.from&&'Remote from '+countryName(f.from),f.week&&'Posted 7d'].filter(Boolean).join(' · ')
}
// Keep a recent search separately from explicit bookmarks. Returning to the site
// should not change what the visitor chose to follow.
function rememberSearch(f,data){
  const key=searchId(f)
  if(!key)return
  searched()
  if(!distinctSearches.size)metric('first_personalized_search')
  if(!distinctSearches.has(key)&&distinctSearches.size===1)metric('second_search')
  distinctSearches.add(key)
  if(mapConfig.codes.includes(f.country))device.country=f.country
  const row=findSaved(f)
  const prior=row||(device.recent&&searchId(device.recent.filters)===key?device.recent:null)
  const recent={filters:stableFilters(f),label:searchLabel(f,data),seen:catalogTime(),count:data.matches}
  if(!f.since&&prior?.count!=null&&prior.seen<catalogTime())recent.delta=data.matches-prior.count
  else recent.delta=prior?.delta
  if(f.since)recent.count=prior?.count
  if(row)Object.assign(row,recent,{newCount:0})
  device.recent=recent
  persist()
  updateWelcome()
}
function updateWelcome(){
  const el=$('#welcome'),recent=device.recent
  el.replaceChildren()
  el.hidden=!recent&&!device.saved.length&&!device.country
  if(recent){
    const resume=action('Resume · '+recent.label,()=>resumeEntry(recent),'resumeEntry')
    resume.title=recent.label
    el.append(resume)
    if(recent.seen<catalogTime())el.append(action((recent.newCount??'See')+' new',()=>resumeEntry(recent,true),'idea'))
  }
  const unseen=device.saved.filter(row=>row.alert&&row.newCount>0).length
  const title='Saved'+(unseen?' · '+unseen+' updated':device.saved.length?' ('+device.saved.length+')':'')
  el.append(action(title,openLibrary,'idea'))
  $('#library').textContent=unseen?'Saved •':'Saved'
  if(last)syncBookmark()
  for(const button of document.querySelectorAll('.follow'))button.refreshFollow?.()
  if(!selected())measureStory()
}
// A "new since" request uses the visit baseline captured before refreshing the saved
// entry. Posting dates and catalog arrival dates can differ.
function resumeEntry(row,onlyNew=false){
  const filters={...row.filters,since:onlyNew?String(row.seen):''}
  if(dialog.open)dialog.close()
  metric(onlyNew?'open_new_matches':'resume_search')
  const tab=filters.compare?'compare':'jobs'
  if(selected())load(filters,true,{tab})
  else explore(filters,tab,true)
}
function addSaved(filters,label,company=false,count){
  if(device.saved.length>=savedLimit){toast('Remove a saved search first. You can keep up to '+savedLimit+'.');return}
  const row={filters:stableFilters(filters),label,company,seen:catalogTime(),count,alert:false}
  device.saved.unshift(row)
  persist();updateWelcome()
  metric(company?'company_followed':'search_saved')
  if(!storageOK)toast('Device storage unavailable. Saved for this tab only.')
  return row
}
function removeSaved(row){
  device.saved=device.saved.filter(e=>e!==row)
  persist();updateWelcome()
}
function alertToggle(row){
  const btn=action('',()=>{
    row.alert=!row.alert
    persist();syncAlert()
    if(row.alert){metric('alerts_enabled');checkUpdates()}
  },'idea')
  function syncAlert(){
    btn.setAttribute('aria-pressed',String(row.alert))
    btn.textContent=row.alert?'Visit alerts on':'Alert on return'
    btn.hidden=!storageOK
  }
  syncAlert()
  return btn
}
// Following an employer creates a reusable company filter. Prefer the verified id
// when available so similarly named employers stay distinct.
function followButton(name,org=''){
  const filters={...empty(),employer:name,org,exact:'1'}
  const btn=action('',()=>{
    const row=findSaved(filters)
    if(row)removeSaved(row)
    else if(addSaved(filters,name,true))toast(storageOK?'Following in Saved':'Following for this tab only')
    syncFollow()
  },'idea follow')
  function syncFollow(){
    const active=!!findSaved(filters)
    btn.textContent=active?'Unfollow':'Follow'
    btn.setAttribute('aria-label',btn.textContent+' '+name)
    btn.setAttribute('aria-pressed',String(active))
  }
  btn.refreshFollow=syncFollow
  syncFollow()
  return btn
}
// Rebuild the library from the current device state each time it opens. The library
// stores searches, not copies of a changing job list.
function openLibrary(){
  panel(storageOK?'Saved on this device':'Saved for this tab',null,{compact:true})
  contents.append(node('p',storageOK?'Visit alerts check your filters when you return to a newer catalog. New means first seen by the map and still open.':'Storage unavailable. Changes last only in this tab.'))
  for(const row of device.saved){
    const group=node('section','','savedRow')
    group.append(node('small',row.company?'Company':'Search'),node('h3',row.label))
    if(row.delta!=null)group.append(node('p',(row.delta>0?'+':'')+fmt(row.delta)+' open postings since the previous check'))
    const bar=node('div','','ideas')
    bar.append(action('Open →',()=>resumeEntry(row),'idea'))
    if(row.seen<catalogTime())bar.append(action((row.newCount??'See')+' new',()=>resumeEntry(row,true),'idea'))
    bar.append(alertToggle(row),action('Remove',()=>{removeSaved(row);openLibrary()},'idea'))
    group.append(bar);contents.append(group)
  }
  if(!device.saved.length)contents.append(node('p','Save a search or follow an employer to find them here.'))
  const clear=action('Clear searches and location',()=>{
    if(!window.confirm('Remove all saved searches, follows, visit alerts and country preferences on this device?'))return
    device=freshDevice()
    storyChoice=undefined
    try{localStorage.removeItem(deviceKey)}catch{}
    updateWelcome();dialog.close()
    if(!selected()){state=empty();updateStory()}
  },'textLink')
  contents.append(clear)
}
$('#library').onclick=openLibrary
function syncBookmark(){
  const saved=findSaved(state)
  const button=$('#bookmark'),mobile=$('#phoneBookmark')
  button.textContent=saved?'Unsave':'Save'
  button.title=saved?'Remove saved search':'Save this search'
  button.setAttribute('aria-label',button.title)
  if(mobile)mobile.textContent=saved?'Saved · Manage →':'Save this search'
}
$('#bookmark').onclick=()=>{
  const existing=findSaved(state)
  if(existing){removeSaved(existing);toast('Removed from Saved');return}
  const ctx={filters:stableFilters(state),data:last}
  const row=addSaved(state,searchLabel(state,last),false,state.since?undefined:last.matches)
  if(!row)return
  panel(storageOK?'Search saved':'Saved for this tab',null,{compact:true})
  contents.append(node('p',row.label),alertToggle(row),
    node('p',storageOK?'Check for new matches when you return. No email or account needed.':'Device storage is unavailable. This search will be lost on reload.'),
    action('Rank these jobs with career-ops →',()=>integratedSearch(ctx),'primary'),
    action('Manage saved searches',openLibrary,'textLink'))
}

// No polling in the background. Check each subscribed query at most once
// per catalog, sequentially, and leave the baseline intact until opened.
let checking=false,versionChecked=0
async function checkUpdates(){
  if(checking)return
  checking=true
  try{
    const entries=[device.recent,...device.saved.filter(e=>e.alert)]
    for(const row of entries){
      if(!row||row.seen>=catalogTime()||row.checked===catalogTime())continue
      const since=row.seen
      try{
        const data=await mapData({...row.filters,since,count:1})
        if(row.seen!==since||row!==device.recent&&!device.saved.includes(row))continue
        row.newCount=data.matches
        row.checked=catalogTime()
        persist();updateWelcome()
      }catch{} // A failed check remains retryable.
    }
  }finally{checking=false}
}
// Returning to a visible tab is an opportunity to check the lightweight version
// endpoint. Let the visitor choose when to reload the map.
document.addEventListener('visibilitychange',async()=>{
  if(document.hidden||!full||!device.recent&&!device.saved.length||Date.now()-versionChecked<300000)return
  versionChecked=Date.now()
  try{
    const {version}=await readJSON('/map-version.json')
    if(version!==mapConfig.version)$('#reloadCatalog').hidden=false
    else checkUpdates()
  }catch{}
})
$('#reloadCatalog').onclick=()=>location.reload()

function openedJob(card){
  metric('job_open')
  if(selected()&&card.org&&card.org===state.org)metric('company_job_open')
  if(!seenJobs.size)metric('first_job_open')
  seenJobs.add(card.id)
  rankSuggestion()
}
function rankSuggestion(){
  if(seenJobs.size<3||$('#rankJobs')||!$('#items .result'))return
  const button=action('Bookmark jobs to compare in career-ops →',shortlist.start,'textLink')
  button.id='rankJobs'
  button.hidden=shortlist.active
  const items=$('#items')
  items.insertBefore(button,items.children[3]||null)
}
// Render retention controls only after a successful search. Counters and suggestions
// should describe what is actually visible.
function renderSearchTools(data){
  const extras=$('#extras')
  extras.replaceChildren()
  if(state.since)extras.append(action('New since '+date(Number(state.since)*1000)+' ×',()=>load({since:''}),'idea'))
  if(state.from)extras.append(action('Remote from '+countryName(state.from)+' ×',()=>load({from:''}),'idea'))
  // The phone toolbar hides the desktop bookmark. Place one short action
  // after real results, within the scrolling list and clear of the map.
  if(data.cards.length&&searchId(state)&&!orgHome(state)){
    const button=action('',()=>{
      if($('#bookmark').disabled)return
      if(findSaved(state))openLibrary()
      else $('#bookmark').click()
    },'phoneOnly')
    button.id='phoneBookmark'
    const row=$('#items .result')
    ;(row.closest('.pickRow')||row).after(button)
  }
  syncBookmark()
  rankSuggestion()
  if(data.matches>=10||data.offset)return
  const note=node('div','','alternatives')
  note.append(node('p',data.matches?'More ways to search':'No matches for these filters.'))
  const add=(label,change)=>note.append(action(label,()=>load({...change,compare:''},true,{tab:'jobs'}),'idea'))
  if(activeCompany&&!data.matches){orgAlternatives(note,data);$('#items').append(note);return}
  if(state.since)add('See all dates',{since:''})
  if(state.city)add('Search nationwide',{city:''})
  if(state.country)add('Search worldwide',{country:'',city:''})
  if(state.country&&state.country!=='XX'&&!state.from){
    add('Remote from '+countryName(state.country),{from:state.country,country:'',city:''})
    const place=full.countries.find(p=>p.code===state.country)
    if(place&&!data.matches)for(const p of nearMarkets(place,data.countries))add(flagText(p.code,p.name),{country:p.code,city:''})
  }
  if(state.q||state.entities||state.remote||state.week||state.employer||state.from)
    add(state.country?'All roles in '+countryName(state.country):'All roles',{...(activeCompany?orgFilters(activeCompany):empty()),country:state.country})
  if(!data.matches)note.append(action('Edit search',()=>field.hasAttribute('aria-haspopup')?field.dispatchEvent(new Event('editfilters')):field.focus(),'idea'))
  $('#items').append(note)
}

function employerRow(container,button,name){
  const row=node('div','','employerRow')
  row.append(button,followButton(name))
  container.append(row)
}
// The trend request is optional. Its failure or a late result must never replace a
// usable job list.
async function renderTrends(box,snapshot){
  box.textContent='Loading recent arrivals…'
  try{
    const {series,periods,employers,built}=await mapData({...state,insights:1})
    if(last!==snapshot||!box.isConnected)return
    box.replaceChildren(node('h3','New to the map'),node('p','Still-open matches by week first seen. Weeks end on the dates below.'))
    const range=node('div','','ideas')
    for(const [i,days] of [1,7,30].entries()){
      const since=String(Math.max(Number(state.since),catalogTime()-86400*days))
      range.append(action((days===1?'24h':days+'d')+' · '+fmt(periods[i]),()=>load({since},true,{tab:'jobs'}),'idea'))
    }
    box.append(range)
    for(const [i,n] of series.entries()){
      const end=new Date(Date.parse(built)-(3-i)*604800000)
      const bar=node('div','','trendBar')
      bar.style.setProperty('--width',n/Math.max(1,...series)*100+'%')
      bar.append(node('span',end.toLocaleDateString('en-GB',{month:'short',day:'numeric',timeZone:'UTC'})),node('b',fmt(n)))
      box.append(bar)
    }
    box.append(node('h3','Top employers for this search'))
    for(const {company,n} of employers){
      const btn=action('',()=>load({employer:company,exact:'1'},true,{tab:'jobs'}),'market')
      btn.append(node('span',company),node('b',fmt(n)))
      employerRow(box,btn,company)
    }
    if(!employers.length)box.append(node('p','No matching employers. Try fewer filters.'))
  }catch{box.replaceChildren(action('Could not load trends. Retry →',()=>renderTrends(box,snapshot),'textLink'))}
}
