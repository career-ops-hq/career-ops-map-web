'use strict'
// Bookmark buttons are siblings of job buttons, so a tap has exactly one
// meaning. The same store feeds these controls, the map rings and the review.
const shortlist=(()=>{
  const store=selectionStore(()=>window.localStorage)
  const chosen=store.jobs
  const box=$('#items'),shortcut=$('#selectionButton'),more=$('#moreMap')
  let rows=[],bar,detailControl,review,closeMap

  const mark=(id='shortlist-mark')=>controlIcon(id)
  function toggle(card){
    const added=!chosen.has(selectionSource(card.url)?.key)
    if(!store.toggle(card)){
      refresh()
      return toast(chosen.size===selectionLimit?'Shortlist full':'This link could not be saved')
    }
    if(added)metric('compare_job_added')
    refresh()
    const label=added?'Added to your shortlist':'Removed from your shortlist'
    toast(store.persistent?label:label+' · Changes are only in this tab')
  }

  function pickButton(row,card,key){
    const wrap=node('div','','pickRow')
    const pick=action('',()=>toggle(card),'pickJob')
    pick.append(mark())
    row.before(wrap)
    wrap.append(row,pick)
    return {row,pick,key,update(){
      const active=chosen.has(key),limit=!active&&chosen.size>=selectionLimit
      pick.setAttribute('aria-pressed',String(active))
      const purpose=limit?'Shortlist full':active?'Remove from shortlist':'Shortlist for career-ops'
      pick.title=purpose+' · '+card.title+' · '+card.company
      pick.setAttribute('aria-label',pick.title)
      pick.disabled=limit
      wrap.classList.toggle('picked',active)
    }}
  }
  function controls(){
    const el=node('div','','pickBar')
    const label=node('span','','pickLabel')
    label.setAttribute('role','status')
    const button=action('Review →',()=>show(),'reviewSelection')
    button.setAttribute('aria-haspopup','dialog')
    // Both copy controls use the same URL-only data and review instructions.
    // Snapshot synchronously on the click. A slow clipboard write may resolve
    // after another tab has edited the shortlist or a new page has rendered.
    let revision=0,reset
    const caption=node('span','Copy for career-ops')
    const send=action('',async()=>{
      const current=++revision
      const jobs=[...chosen.values()]
      if(!jobs.length||!await copy(selectionBrief(jobs),{quiet:true}))return
      metric('comparison_copied')
      if(current!==revision||!el.isConnected||dialog.open)return
      const copied='Copied '+jobs.length+(jobs.length===1?' job':' jobs')
      caption.textContent=copied+' ✓'
      toast(copied+'. Paste into your AI agent in career-ops.')
      clearTimeout(reset)
      reset=setTimeout(()=>{caption.textContent='Copy for career-ops'},2800)
    },'copySelected')
    send.append(mark('copy'),caption)
    el.append(label,button,send)
    box.prepend(el)
    return {el,update(){
      const n=chosen.size
      revision++
      label.textContent=n===selectionLimit?'Full · '+n:n+' shortlisted'
      button.setAttribute('aria-label','Review '+n+' shortlisted '+(n===1?'job':'jobs'))
      caption.textContent='Copy for career-ops'
      send.title='Copy '+n+(n===1?' job link':' job links')+' and instructions for career-ops'
      send.setAttribute('aria-label',send.title)
    }}
  }
  function refresh(updateMap=true){
    if(!bar?.el.isConnected)bar=null
    if(chosen.size){
      bar??=controls()
      bar.update()
      more.dataset.shortlist=chosen.size
      shortcut.querySelector('span').textContent=chosen.size
      shortcut.setAttribute('aria-label','My shortlist · '+chosen.size)
    }else{
      bar?.el.remove()
      bar=null
      delete more.dataset.shortlist
    }
    shortcut.hidden=!chosen.size
    for(const entry of rows)entry.update()
    const hint=$('#rankJobs')
    if(hint)hint.hidden=!!chosen.size
    if(!detailControl?.pick.isConnected)detailControl=null
    detailControl?.update()
    // Paging replaces the buttons but does not change any saved location.
    if(!updateMap)return
    const markets=new Set(),cities=new Set()
    for(const job of chosen.values()){
      for(const country of job.geo.split(' '))if(country)markets.add(country)
      for(const place of job.locations)cities.add(place.id)
    }
    atlas.saved(markets)
    regional.saved(cities)
  }
  function attach(elements,cards){
    rows=[]
    for(const [i,row] of elements.entries()){
      const source=selectionSource(cards[i].url)
      if(source&&cards[i].title)rows.push(pickButton(row,cards[i],source.key))
    }
    refresh(false)
  }
  function start(){
    remaining()?.pick.focus()
  }
  function remaining(){
    return rows.find(({row,key})=>row.isConnected&&!row.hidden&&!chosen.has(key))
  }
  // The job dialog may own a history entry. Restore that entry before
  // focusing the next choice. Closing with Back/Escape keeps the old sheet.
  function another(){
    dialog.addEventListener('close',async()=>{
      if(dialog.open||!selected())return
      if(atlas.flat())setSheet('list')
      if(view!=='jobs')await switchView('jobs')
      if(dialog.open||!selected())return
      const option=remaining()
      if(option)return option.pick.focus()
      if(!$('#next').disabled)return $('#next').focus()
      if(!$('#prev').disabled)return $('#prev').focus()
      if(field.hasAttribute('aria-haspopup'))field.click()
      else field.focus()
    },{once:true})
    dismissPanel()
  }

  // Keep the original above the fold, including jobs that cannot safely be
  // saved (for example a one-time link with a credential in its query).
  function actions(card,back){
    const actions=node('div','','postingActions')
    const link=external('View original',card.url,'textLink originalPosting')
    link.setAttribute('aria-label','View original posting')
    link.append(mark('out'))
    link.onclick=()=>metric('original_posting_intent')
    actions.append(link)
    const source=selectionSource(card.url)
    if(!source||!selected())return actions
    // Saving must not add another row or move the evaluation button. The
    // same control now opens the list. Removal lives there and in the results.
    const pick=action('',()=>{
      if(chosen.has(source.key)||chosen.size>=selectionLimit)return show(returnToStep(back,'.addToComparison'))
      toggle(card)
    },'addToComparison')
    actions.append(pick)
    detailControl={pick,update(){
      const saved=chosen.has(source.key),full=chosen.size>=selectionLimit
      pick.classList.toggle('isShortlisted',saved)
      pick.textContent=saved?'View list':full?'List full':'Shortlist'
      pick.prepend(mark())
      if(saved||full){
        pick.append(node('span',String(chosen.size),'shortlistCount'))
        pick.setAttribute('aria-haspopup','dialog')
        pick.title=(saved?'Shortlisted':'Shortlist full')+' · View list ('+chosen.size+')'
      }else{
        pick.removeAttribute('aria-haspopup')
        pick.title='Shortlist for career-ops'
      }
      pick.setAttribute('aria-label',pick.title)
    }}
    detailControl.update()
    return actions
  }

  // A location is a view of the shortlist, never a filter on the handoff.
  // Show short lists directly. Longer postings can span 128 cities, so
  // create the extra buttons only when this job's disclosure is opened.
  function locationButtons(info,job,points,index,choose,expanded,reveal){
    const group=node('div','','jobPlaces')
    group.setAttribute('role','group')
    group.setAttribute('aria-label','Locations for '+job.title+' at '+job.company)
    let current=null,more,rest
    function label(b,p){
      flagLabel(b,p.country,p.name)
      b.title='Show '+p.name+(p.market?' (country only)':', '+p.country)+' on map'
      b.setAttribute('aria-label',b.title)
    }
    function button(point){
      const b=action('',()=>choose(point),'locatePick')
      label(b,point)
      return b
    }
    let primary=points[0]
    const first=action('',()=>choose(primary),'locatePick')
    label(first,primary)
    group.append(first)
    const others=points.slice(1)
    const extra=()=>others.map(button)
    if(points.length<=3)group.append(...extra())
    else{
      rest=node('div','','otherPlaces')
      rest.id='job-places-'+index
      more=action('',()=>{
        expanded=!expanded
        update()
        if(expanded)reveal()
      },'moreJobPlaces')
      more.setAttribute('aria-controls',rest.id)
      group.append(more,rest)
    }
    function update(){
      // Keep the map's active place visible even in a collapsed card.
      const shown=rest&&!expanded&&current?current:points[0]
      if(primary!==shown){
        primary=shown
        label(first,primary)
      }
      if(rest){
        if(expanded&&!rest.childElementCount)rest.append(...extra())
        rest.hidden=!expanded
        more.setAttribute('aria-expanded',String(expanded))
        const countries=points.every(p=>p===primary||p.market)
        more.textContent=expanded?'Show less':'+'+others.length+(countries?' countries':' more')
        more.title=expanded?'Show fewer locations':'Show all '+points.length+' locations'
      }
      const buttons=group.querySelectorAll('.locatePick')
      for(const [i,b] of buttons.entries()){
        if(current===(i?points[i]:primary)&&(!i||!rest?.hidden))b.setAttribute('aria-current','location')
        else b.removeAttribute('aria-current')
      }
    }
    info.append(group)
    update()
    return {
      get expanded(){return expanded},
      locate(place){
        const next=place.jobs.has(job)?place:null
        if(next===current)return
        current=next
        update()
      }
    }
  }

  function teardown(){
    closeMap?.()
    closeMap=null
    review=null
    const heading=dialog.querySelector('.dialogBar #panelTitle')
    if(heading)contents.prepend(heading)
    dialog.classList.remove('shortlistPanel')
  }
  // All steps reuse the existing modal. Closing returns to exactly the same
  // map pose, page and filters. No history entry encodes the selected links.
  function show(back,record=true,focusIndex,restore){
    if(!chosen.size)return back?back():dismissPanel()
    // Capture before panel() tears down the old canvas. An edit should not
    // teleport the visitor to the first job or the top of a long list.
    const previous=review?.snapshot()||restore
    const jobs=[...chosen.values()]
    const {places,unmapped}=selectionPlaces(jobs,full?.countries||[])
    if(record)metric('comparison_viewed')
    panel('My shortlist',back)
    dialog.classList.add('shortlistPanel')
    const heading=$('#panelTitle')
    heading.prepend(mark())
    $('#dismiss').before(heading)
    heading.focus({preventScroll:true})
    const intro=node('div','','chosenSummary')
    const count=jobs.length+(jobs.length===1?' job':' jobs')
    const summary=node('span',count+(store.persistent?' saved':'')+(places.length?' · '+places.length+(places.length===1?' location':' locations'):''))
    const clear=action('Clear all',()=>{
      if(!window.confirm('Clear your shortlist ('+count+')?'))return
      store.clear()
      refresh()
      show(back,false)
    },'clearSelection')
    // A single card already has its own Remove button. Replace the duplicate
    // destructive action with the quickest way to find a second job.
    const single=jobs.length===1
    const moreJobs=action('Find another job →',another,'addAnother')
    intro.append(summary)
    if(!single)intro.append(clear)
    const list=node('ol','','chosenJobs')
    const map=places.length?selectionMap(places,jobs,selectPlace,previous?.view):null
    const entries=[]
    review={back,snapshot:()=>({view:map?.view(),list:list.scrollTop,panel:dialog.scrollTop,
      expanded:new Set(entries.filter(e=>e.controls?.expanded).map(e=>e.job.url))})}
    if(map)closeMap=map.destroy
    // Scroll only the inner job list. A document-level scroll would move
    // the map out of reach when the keyboard or a phone toolbar is open.
    function reveal(first,last=first){
      const top=first.offsetTop,bottom=last.offsetTop+last.offsetHeight
      if(top<list.scrollTop)list.scrollTop=top
      else if(bottom>list.scrollTop+list.clientHeight)list.scrollTop=Math.min(top,bottom-list.clientHeight)
    }
    function selectPlace(place,scroll){
      let first,last
      for(const {job,row,controls} of entries){
        const here=place.jobs.has(job)
        row.classList.toggle('inPlace',here)
        if(here){first??=row;last=row}
        controls?.locate(place)
      }
      if(scroll&&first)reveal(first,last)
    }
    for(const [i,job] of jobs.entries()){
      const row=node('li','')
      const brand=node('span',job.company.slice(0,2).toUpperCase(),'chosenMark')
      if(job.logo){
        const icon=node('img','')
        icon.src=job.logo
        icon.alt=''
        icon.onerror=()=>icon.remove()
        brand.append(icon)
      }
      brand.setAttribute('aria-hidden','true')
      const info=node('div','','chosenInfo')
      const link=external(job.title,job.url,'chosenLink')
      link.append(mark('out'))
      link.onclick=()=>metric('original_posting_intent')
      const company=node('span',job.company,'chosenEmployer')
      if(!single&&map){
        const ordinal=node('span',String(i+1),'jobNumber')
        ordinal.setAttribute('aria-hidden','true')
        row.setAttribute('aria-label','Job '+(i+1)+' · '+job.company)
        company.prepend(ordinal)
      }
      const when=[job.remote?'Remote':'',job.posted?'Posted '+date(job.posted):''].filter(Boolean).join(' · ')
      info.append(company,link)
      if(when)info.append(node('span',when,'chosenWhen'))
      const points=places.filter(p=>p.jobs.has(job))
      const entry={job,row}
      if(points.length){
        entry.controls=locationButtons(info,job,points,i+1,p=>map.choose(places.indexOf(p)),
          previous?.expanded.has(job.url)??false,()=>reveal(row))
      }else info.append(node('span',job.location||'Location not mapped','missingPlace'))
      const remove=action('×',()=>{
        toggle(job)
        show(back,false,i)
      },'removeChosen')
      remove.setAttribute('aria-label','Remove '+job.title+' at '+job.company)
      row.append(brand,info,remove)
      list.append(row)
      entry.remove=remove
      entries.push(entry)
    }
    const overview=node('div','','shortlistGrid')
    overview.classList.toggle('oneJob',single)
    if(map)overview.append(map.root)
    else overview.classList.add('noPlaces')
    const stack=node('div','','shortlistStack')
    stack.append(list)
    if(single)stack.append(moreJobs)
    overview.append(stack)
    const foot=node('div','','takeToCareer')
    const caption=node('div','','shortlistGuide')
    const status=node('p',single?
      'Paste into your AI agent in career-ops. It checks that the job is open, then asks whether to score it.':
      'Paste into your AI agent in career-ops. It checks for closed jobs and duplicates. You choose what to score.','shortlistHelp')
    status.setAttribute('role','status')
    caption.append(node('strong',single?'Review this job in career-ops':'Compare these jobs in career-ops'),status)
    const copyLabel=single?'Copy for career-ops':'Copy all '+count+' for career-ops'
    const take=action(copyLabel,async()=>{
      if(await copy(text,{quiet:true})&&take.isConnected){
        metric('comparison_copied')
        take.textContent='Copied ✓'
        status.textContent='Copied. Open your career-ops project and paste the instructions into your AI agent.'
      }
    },'primary copyComparison')
    take.prepend(mark('copy'))
    take.setAttribute('aria-label',single?'Copy 1 job for career-ops':copyLabel)
    const text=selectionBrief(jobs)
    const preview=node('details','','comparisonText')
    const label=node('summary','Preview instructions')
    label.append(node('span',' and '+jobs.length+(single?' link':' links'),'linkCount'))
    preview.append(label,node('pre',text))
    // Keep a regular guide link on the standalone explorer. The story edition
    // can open setup in this same dialog and return to the exact shortlist.
    const install=typeof showCareerSetup==='function'
      ?action('Get career-ops 2.0 →',()=>{
        const restore=review.snapshot()
        showCareerSetup({saved:jobs,back:returnToStep(()=>show(back,false,undefined,restore),'.shortlistOptions .textLink')})
      },'textLink')
      :external('Get career-ops 2.0 ↗',github,'textLink')
    if(install.tagName==='A')install.onclick=()=>metric('github_install_intent')
    else install.setAttribute('aria-haspopup','dialog')
    const more=node('div','','shortlistOptions')
    more.append(preview,install)
    foot.append(caption,take)
    contents.append(intro,overview,foot,more)
    const notes=[store.persistent?'Saved in this browser.':'Storage unavailable. Changes are only in this tab.']
    if(unmapped)notes.push(unmapped+(unmapped===1?' job has':' jobs have')+' no mapped location.')
    if(places.some(p=>p.market))notes.push('Country markers mean the posting doesn’t specify a city there.')
    contents.append(node('p',notes.join(' '),'comparePrivacy'))
    map?.mount()
    if(previous){
      list.scrollTop=previous.list
      dialog.scrollTop=previous.panel
    }
    if(focusIndex!=null)entries[Math.min(focusIndex,jobs.length-1)].remove.focus()
  }
  shortcut.onclick=()=>show()
  dialog.addEventListener('close',()=>{if(!dialog.open)teardown()})
  window.addEventListener('storage',e=>{
    if(e.key!==selectionKey&&e.key!==null)return
    if(!store.sync())return
    refresh()
    if(review)show(review.back,false)
  })
  // A return visit can open a country or company directly with no job rows.
  if(chosen.size)refresh()
  return {attach,start,actions,show,teardown,snapshot:()=>[...chosen.values()],get active(){return !!chosen.size},get count(){return chosen.size}}
})()
