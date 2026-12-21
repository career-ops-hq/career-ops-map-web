'use strict'
// Only the grip changes the sheet. Results keep native scrolling, and the
// map owns its gestures only in the dedicated explorer.
const grip=$('#grip'),globeDescription=$('#globeCanvas').getAttribute('aria-label')
const narrowCompanySearch=matchMedia('(max-width:479px)')
const sheetState=()=>app.classList.contains('expanded')?'list':app.classList.contains('mapOnly')?'map':'split'
// One sheet state drives layout, map controls and accessibility. A map-only view
// remains a mode of this explorer, with its search intact.
function setSheet(mode){
  if(atlas.flat()&&sheetState()!==mode&&!restoring&&!paused&&grip.animate){
    // Animate the sheet contents independently. A transform on #explorer
    // would move the search field and change its containing block.
    const direction=mode==='map'||sheetState()==='list'?-1:1
    for(const el of [$('#sheetBar'),$('#resultPane')])el.animate(
      [{transform:'translateY('+direction*14+'px)',opacity:.65},{transform:'none',opacity:1}],
      {duration:185,easing:'ease-out'})
  }
  app.classList.toggle('expanded',mode==='list')
  app.classList.toggle('mapOnly',mode==='map')
  for(const name of ['map','list']){
    const b=$('#'+name+'View')
    b.setAttribute('aria-pressed',String(mode===name))
    b.setAttribute('aria-label',mode===name?'Show map and list':'Full '+name)
  }
  grip.setAttribute('aria-expanded',String(mode==='list'))
  grip.setAttribute('aria-label',mode==='split'?'Expand results':'Show map and list')
}
function expandSheet(on){setSheet(on?'list':'split')}
expandSheet(false)
for(const name of ['map','list'])$('#'+name+'View').onclick=()=>setSheet(sheetState()===name?'split':name)
let sheetDrag,blockTap=false
function cancelSheet(){
  sheetDrag=null
  $('#home').style.removeProperty('--mapDrag')
}
// Capture the pointer on the grip. Track the distance from the original press, then
// choose the destination once on release.
grip.onpointerdown=e=>{
  if(!e.isPrimary||e.button!==0)return
  blockTap=false
  const side=innerWidth>=480&&innerWidth>innerHeight&&innerHeight<=620
  const h=$('.planet').getBoundingClientRect().height
  sheetDrag={y:e.clientY,id:e.pointerId,h,live:!side&&sheetState()==='split'}
  grip.setPointerCapture(e.pointerId)
}
grip.onpointermove=e=>{
  if(!sheetDrag?.live||sheetDrag.id!==e.pointerId)return
  const dy=e.clientY-sheetDrag.y
  if(Math.abs(dy)>5)$('#home').style.setProperty('--mapDrag',Math.max(140,Math.min(innerHeight-214,Math.round(sheetDrag.h+dy)))+'px')
}
grip.onpointerup=e=>{
  if(sheetDrag?.id!==e.pointerId)return
  const dy=e.clientY-sheetDrag.y
  cancelSheet()
  if(Math.abs(dy)<20)return
  blockTap=true
  const modes=['map','split','list']
  setSheet(modes[Math.max(0,Math.min(2,modes.indexOf(sheetState())-Math.sign(dy)))])
}
grip.onlostpointercapture=grip.onpointercancel=cancelSheet
grip.onclick=e=>{
  const dragged=blockTap&&e.detail
  blockTap=false
  if(dragged)return
  if(sheetState()==='map'&&cityControls.vicinity?.radius!=null)return cityControls.vicinity.showJobs(e)
  expandSheet(sheetState()==='split')
}
$('#fitMap').onclick=()=>visibleMap().reset()

// Labels are explicit targets. Avoid guessing between adjacent cities or small
// countries when several centers fall under the same fingertip.
function chooseTouchPoint(x,y,label,marks,land,choose){
  if(label){choose(label);return true}
  const near=[]
  for(const p of marks){
    const d=Math.hypot(p.x-x,p.y-y)
    if(d<=18)near.push({p,d})
  }
  near.sort((a,b)=>a.d-b.d)
  if(land&&!near.some(({p})=>p.code===land.code))near.push({p:land,d:18})
  if(!near.length)return false
  if(near.length===1||near[0].d<5&&near[1].d-near[0].d>6){
    choose(near[0].p)
    return true
  }
  const countries=!!near[0].p.code
  panel(countries?'Choose a country':'Choose a city',null,{compact:true})
  const box=node('div','','touchChoices')
  for(const {p} of near){
    const b=action('',()=>{dialog.close();choose(p)})
    flagLabel(b,countries?p.code:p.country,countries?p.name:cityLabel(p))
    b.append(node('span',fmt(p.n)))
    box.append(b)
  }
  contents.append(box)
  return true
}

// Reconcile the mobile controls with the active canvas, result count and sheet mode
// after a resize or completed search.
function syncMobile(){
  const phone=atlas.flat()
  // The sheet already names the company. Restore the longer prompt on rotation.
  if(pilotOrg(state)){
    const label=employerLabel(state.employer),brief=phone&&narrowCompanySearch.matches
    field.placeholder=brief?'Search jobs':'Search jobs at '+label
    field.ariaDescription=brief||label!==state.employer?'Search jobs at '+state.employer:null
  }
  $('#globeCanvas').setAttribute('aria-label',phone?'World job map. Use arrows to pan, plus and minus to zoom, or choose from Countries.':globeDescription)
  mobileKeyboard()
  $('#save').setAttribute('aria-label',$('#save').textContent.trim())
  if(!phone||!last)return
  $('#sheetTotal').textContent=$('#explorer').hasAttribute('aria-busy')?'Searching…':resultTotal(state,last.matches)
  const scope=$('#sheetScope')
  const code=state.country
  const name=last.city?cityLabel(last.city):code==='XX'?'Country unknown':full.countries.find(p=>p.code===code)?.name
  const place=[name,reachLabel(state)].filter(Boolean).join(' · ')
  const rest=[...last.entityLabels||[],state.q,state.week&&'7 days',state.scope&&'Title only',state.from&&'From '+countryName(state.from),state.since&&'New'].filter(Boolean).join(' · ')
  const label=[place,state.employer,rest].filter(Boolean).join(' · ')
  scope.hidden=!label
  scope.title=label
  const company=filterEmployer(state)
  if(company){
    flagLabel(scope,code,place?place+' · ':'')
    scope.append(company)
    if(rest)scope.append(' · '+rest)
  }else flagLabel(scope,code,label)
  const strip=$('#explorer .entityStrip')
  const n=strip?strip.querySelectorAll('.entityChip').length:[code,state.scope,state.remote,state.week,state.employer,state.since,state.from].filter(Boolean).length+(last.entityLabels?.length||0)
  const badge=$('#openFilters span')
  badge.textContent=String(n);badge.hidden=!n
  $('#openFilters').setAttribute('aria-label','Filters'+(n?', '+n+' active':''))
  $('#fitMap').setAttribute('aria-label',last.city?'Center on '+cityLabel(last.city):
    code&&code!=='XX'&&last.local?.places?.length?'Recenter country':'Fit world map')
}
// Keyboard focus can shrink the visible viewport. Keep the search reachable without
// treating the keyboard as a map pan.
function mobileKeyboard(){
  const v=window.visualViewport
  const editing=atlas.flat()&&document.activeElement?.matches('#find input,#cityFind input,#selectors input')
  const typing=!!editing&&(!v||v.scale===1&&(v.height<innerHeight-90||v.height<480))
  app.classList.toggle('typing',typing)
  app.classList.toggle('shortKeyboard',!!(typing&&v&&v.height<310))
  if(typing&&v&&v.scale===1){
    app.style.setProperty('--viewHeight',Math.round(v.height)+'px')
    app.style.setProperty('--viewTop',Math.round(v.offsetTop)+'px')
  }else{
    app.style.removeProperty('--viewHeight')
    app.style.removeProperty('--viewTop')
  }
}
document.addEventListener('focusin',mobileKeyboard)
document.addEventListener('focusout',()=>requestAnimationFrame(mobileKeyboard))
window.visualViewport?.addEventListener('resize',mobileKeyboard)
window.visualViewport?.addEventListener('scroll',mobileKeyboard)
window.addEventListener('resize',()=>{cancelSheet();syncMobile()})
$('#cityFind input').addEventListener('keydown',e=>{
  if(atlas.flat()&&e.key==='Enter'){e.preventDefault();e.target.blur()}
})

// The mobile filter panel edits the same state as the desktop toolbar. Read current
// values on each opening to reflect map selections.
$('#openFilters').onclick=()=>{
  panel('Filters')
  const box=node('div','','touchChoices')
  const where=$('#where').cloneNode(true)
  where.id='draftCountry';where.value=$('#where').value
  const draft={...state}
  if((state.entities||state.q||state.city)&&field.hasAttribute('aria-haspopup')){
    const edit=action('Edit search filters →',()=>{
      dialog.close()
      field.dispatchEvent(new Event('editfilters'))
    },'textLink')
    edit.id='editSearchFilters'
    const summary=node('small',searchLabel(state,last))
    summary.id='draftSummary'
    box.append(edit,summary)
  }
  box.append(node('span','Location'),where)
  function option(key,value,text){
    const b=action(text,()=>{
      draft[key]=draft[key]?'':value
      b.setAttribute('aria-pressed',String(!!draft[key]))
    })
    b.setAttribute('aria-pressed',String(!!draft[key]))
    box.append(b)
  }
  option('scope','title','Search job titles only')
  option('remote','1','Remote')
  option('week','1','Posted in the last 7 days')
  if(state.since)option('since',state.since,'New since '+date(Number(state.since)*1000))
  if(state.from)option('from',state.from,'Remote from '+countryName(state.from))
  if(state.employer)option('employer',state.employer,state.employer)
  box.append(action('Clear filters',()=>{
    where.value=''
    Object.assign(draft,empty())
    box.querySelector('#draftSummary')?.remove()
    box.querySelector('#editSearchFilters')?.remove()
    for(const b of box.querySelectorAll('[aria-pressed]'))b.setAttribute('aria-pressed','false')
  },'textLink'),action('Apply filters',()=>{
    const q=field.value.trim()
    if((q.match(/[\p{L}\p{M}\p{N}]+/gu)||[]).length>24){toast('Try up to 24 words.');return}
    if(where.value!=='city'){draft.country=where.value;draft.city=''}
    if(!draft.employer){draft.org='';draft.exact=''}
    else{draft.org=state.org;draft.exact=state.exact}
    dialog.close()
    load({...draft,q,offset:0,compare:''},state.country!==draft.country||state.city!==draft.city,{tab:'jobs'})
  },'primary'))
  contents.append(box)
}
// The menu reuses the real explorer actions. Build it on demand so the
// labels, sound and selection count describe this search, even on return
// from another sheet. Keep the primary toolbar free of duplicate controls.
function openMapOptions(recenter){
  panel('Map options',null,{compact:true})
  const box=node('div','','touchChoices mapChoices')
  const paths={
    share:'M12 16V3m-5 5 5-5 5 5M6 11H4v10h16V11h-2',
    save:'M18 5a2 2 0 0 0-2-2H8a2 2 0 0 0-2 2v16l6-4 6 4Z',
    saved:'M5 12l5 5L20 6',
    center:'M12 2v4m0 12v4M2 12h4m12 0h4M4 12a8 8 0 1 1 16 0 8 8 0 1 1-16 0M10 12a2 2 0 1 1 4 0 2 2 0 1 1-4 0',
    sound:'M3 9h4l5-4v14l-5-4H3ZM16 9a5 5 0 0 1 0 6m3-9a9 9 0 0 1 0 12',
    muted:'M3 9h4l5-4v14l-5-4H3ZM16 10l5 5m0-5-5 5',
    reset:'M3 5v5h5m-5 0a9 9 0 1 1 2 8',
    agent:'M10 4l2.2 6.8L19 13l-6.8 2.2L10 22l-2.2-6.8L1 13l6.8-2.2ZM19 2v6m-3-3h6',
    info:'M3 12a9 9 0 1 1 18 0 9 9 0 1 1-18 0M12 11v5m0-9v.5'
  }
  function group(label,kind='optionRows'){
    const el=node('div','',kind)
    el.setAttribute('role','group')
    el.setAttribute('aria-label',label)
    box.append(el)
    return el
  }
  function item(parent,name,label,doIt,style=''){
    const el=typeof doIt==='string'?$(doIt):null
    const button=action('',el?()=>{dialog.close();el.click()}:doIt,style)
    if(el)button.disabled=el.disabled
    const ns='http://www.w3.org/2000/svg',svg=document.createElementNS(ns,'svg')
    svg.setAttribute('aria-hidden','true')
    if(paths[name]){
      svg.setAttribute('viewBox','0 0 24 24')
      const path=document.createElementNS(ns,'path')
      path.setAttribute('d',paths[name])
      svg.append(path)
    }else{
      const use=document.createElementNS(ns,'use')
      use.setAttribute('href','#'+name)
      svg.append(use)
    }
    button.append(svg,node('span',label))
    parent.append(button)
    return button
  }
  const quick=group('This search','optionTiles')
  item(quick,'share',$('#save').textContent.trim(),'#save')
  const saved=findSaved(state)
  item(quick,saved?'saved':'save',saved?'Unsave':'Save search','#bookmark',saved?'isSaved':'')
  if(shortlist.active){
    const show=item(quick,'briefcase','My shortlist',()=>shortlist.show(()=>$('#moreMap').click()),'hasJobs')
    show.append(node('small',String(shortlist.count)))
  }
  const map=group('Map and saved searches')
  item(map,'rows','Saved searches','#library','nextOption')
  item(map,'center','Recenter map',()=>{dialog.close();recenter()})
  const sound=$('#soundMini')
  if(!sound.hidden){
    const off=sound.dataset.state==='off'
    item(map,off?'muted':'sound',off?'Turn sound on':'Turn sound off','#soundMini')
  }
  item(map,paused?'play':'pause',paused?'Play motion':'Pause motion','#pauseMap')
  const career=group('Next steps')
  item(career,'briefcase','Evaluate jobs in career-ops','.footnote [data-integrated]','coreOption nextOption')
  item(career,'agent','Search from your AI agent','.footnote [data-agent]','nextOption')
  const bottom=group('Help and reset','optionFooter')
  item(bottom,'info','About these numbers',()=>{
    panel('About these numbers',()=>$('#moreMap').click(),{compact:true})
    contents.append(node('p',$('#method').firstChild?.textContent||''))
    searchCounts.preferenceUI(contents)
  })
  item(bottom,'reset','Reset search','#reset')
  contents.append(box)
}
$('#moreMap').onclick=()=>openMapOptions(()=>visibleMap().reset())
