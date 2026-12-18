'use strict'
// One dialog, two routes. Build the examples only on demand. The web preview
// is an illustration of the app, not a second form or a live evaluation.
function waitlistLink(languages){
  const supported=['en','es','fr','pt','it','de','tr','zh']
  const locale=languages.map(tag=>tag.toLowerCase().split('-')[0]).find(code=>supported.includes(code))||'en'
  // Only the entry point belongs in the URL. No job IDs, location or searches.
  return 'https://career-ops.org'+(locale==='en'?'':'/'+locale)+'/waitlist?ref=map'
}

function showCareerSetup({saved=[],preview=[],active=0,handoff,explain=false,back}={}){
  metric('integrated_search_intent')
  panel('Get career-ops 2.0',back)
  dialog.classList.add('setupPanel')
  const title=$('#panelTitle'),dismiss=$('#dismiss')
  const mark=node('span','','setupMark')
  mark.setAttribute('aria-hidden','true')
  title.replaceChildren(mark,'Get career-ops',node('small','2.0'))
  dismiss.before(title)
  title.focus({preventScroll:true})
  const command='npx @santifer/career-ops init'
  // Only the story demo has sample scores. Real jobs arrive unscored,
  // including when the preview fits just three of the selected jobs.
  if(saved.length){
    active=0
    preview=[]
    handoff={
      label:saved.length===1?'Take this job to career-ops':'Take '+saved.length+' jobs to career-ops',
      prompt:selectionBrief(saved)
    }
  }
  if(!preview.length){
    preview=saved.length?saved.slice(0,3).map(card=>({card})):
      openingJobs.slice(0,3).map((card,i)=>({card,score:['4.8','4.2','3.2'][i]}))
  }
  const pending=preview.some(row=>row.score==null)
  function icon(id){
    const ns='http://www.w3.org/2000/svg'
    const svg=document.createElementNS(ns,'svg'),use=document.createElementNS(ns,'use')
    svg.setAttribute('aria-hidden','true')
    use.setAttribute('href','#'+id)
    svg.append(use)
    return svg
  }
  function logo(card){
    const initials=(card.company||'').trim().split(/\s+/).slice(0,2).map(s=>Array.from(s)[0]).join('').toUpperCase()
    const tile=node('span',initials||'','matchLogo')
    const src=card.thumb||card.logo
    if(/^\/map-assets\/[a-f0-9]{12,64}-(?:logo|initials|orbit)\.webp$/.test(src||'')){
      const img=companyImage(30,card.brand?.inset)
      img.alt=''
      img.decoding='async'
      img.onerror=()=>img.remove()
      img.src=src
      tile.append(img)
    }
    return tile
  }
  function screenshot(web){
    const frame=node('div','','setupWindow')
    const bar=node('div','','setupWindowBar')
    const dots=node('span','','setupLights')
    dots.append(node('i',''),node('i',''),node('i',''))
    bar.append(dots,node('span',web?'career-ops  /  Today':'career-ops  —  Terminal'))
    const body=node('div','','setupWindowBody')
    const header=node('div','','setupWindowTitle')
    if(web){
      header.append(node('span','','setupMark'),'career-ops')
      body.append(header,node('div',pending?'Ready for review':'Awaiting your decision','setupCaption'))
    }else{
      header.append(node('span','>_'),'Career pipeline')
      const summary=node('div','','setupCaption')
      if(pending)summary.append(node('b','Pending ('+(saved.length||preview.length)+')'))
      else summary.append(node('b','All ('+preview.length+')'),node('span','Evaluated ('+preview.length+')'),
        node('span','Top ≥4 ('+preview.filter(r=>Number(r.score)>=4).length+')'))
      body.append(header,summary)
    }
    const list=node('div','','setupExamples')
    for(const [i,{card,score}] of preview.entries()){
      const row=node('div','','setupExample')
      const details=node('span','','setupIdentity')
      const company=node('bdi',card.company||'Company'),role=node('bdi',card.title)
      const grade=node('b',pending?'—':score,'setupScore')
      grade.append(node('small',' / 5'))
      row.classList.toggle('isPicked',i===active)
      row.dataset.fit=pending?'pending':Number(score)>=4.5?'high':Number(score)>=4?'good':'low'
      if(web){
        details.append(company,role)
        row.append(logo(card),details,grade)
      }else{
        details.append(role,company)
        row.append(grade,details)
      }
      list.append(row)
    }
    if(!preview.length)list.append(node('span','Ready for your first job.'))
    body.append(list)
    if(web){
      const footer=node('div','','setupWebFoot')
      footer.append(node('span','Review'),node('span','Skip'),node('span','Applied'))
      body.append(footer)
    }else body.append(node('div','↑ ↓  Select     ↵  Review','setupKeys'))
    frame.append(bar,body)
    return frame
  }

  function illustration(web){
    const art=node('div','','setupArt')
    // A group of sample controls is drawn as a single, non-interactive image.
    const picture=node('div','','setupPicture')
    picture.setAttribute('role','img')
    picture.setAttribute('aria-label',(web?'Web app preview. ':'Career pipeline in the terminal. ')+
      (pending?'Awaiting evaluation. ':'Example scores out of five. ')+
      preview.map(({card,score})=>card.company+' · '+card.title+(pending?'':' · '+score)).join('. '))
    const frame=screenshot(web)
    frame.setAttribute('aria-hidden','true')
    picture.append(frame)
    art.append(picture,node('small',(web?'Web app':'Terminal')+' preview · '+(pending?'Awaiting evaluation':'Sample scores'),'setupLegend'))
    return art
  }

  function installation(section){
    const heading=node('h3','Find your ')
    heading.append(node('i','best fit.'))
    const text=node('p','Compare jobs against your CV with your AI agent. Run this command in your terminal to get started.')
    const code=node('code',command)
    const start=action('',async()=>{
      if(await copy(command,{quiet:true})){
        metric('setup_command_copied')
        affordance.textContent='Copied'
      }
    },'setupCommand')
    const affordance=node('span','Copy')
    affordance.prepend(icon('copy'))
    affordance.setAttribute('role','status')
    start.setAttribute('aria-label','Copy setup command')
    start.append(code,affordance)
    const guide=external('Installation guide ↗',github,'textLink')
    guide.onclick=()=>metric('github_install_intent')
    const links=node('div','','setupLinks')
    links.append(guide)
    section.append(heading,text,node('small','Free · Open source','setupFacts'),start)
    if(handoff){
      const review=node('details','','setupHandoff')
      const summary=node('summary',handoff.label)
      review.append(summary,node('p','After setup, paste these instructions into your AI agent.'),
        snippet(saved.length?'Copy for career-ops':'Copy evaluation prompt',handoff.prompt,'integrated_prompt_copied'))
      section.append(review)
    }
    section.append(links)
  }
  function browser(section){
    const heading=node('h3','Your shortlist, ')
    heading.append(node('i','in your browser.'))
    const link=external('Join the waitlist',waitlistLink(navigator.languages||[navigator.language||'en']),'primary waitlistLink')
    link.append(icon('out'))
    link.onclick=()=>metric('waitlist_intent')
    section.append(heading,node('p','Compare jobs against your CV and decide where to apply. The web app is coming soon.'),
      node('small','Free for job seekers · No installation','setupFacts'),link,
      node('p','One email when it’s ready.','setupOnce'))
  }
  const tabs=node('div','','setupTabs')
  tabs.setAttribute('role','tablist')
  tabs.setAttribute('aria-label','How to use career-ops')
  const panes=[],buttons=[]
  // Decide once per opening. Rotating a phone or resizing the window
  // must never change a tab chosen by the visitor.
  function select(index,focus){
    for(const [i,button] of buttons.entries()){
      button.setAttribute('aria-selected',String(index===i))
      button.tabIndex=index===i?0:-1
      // Both panes share a grid cell. Keep their intrinsic dimensions, but
      // expose just one copy to keyboard and assistive technology.
      panes[i].inert=index!==i
      panes[i].setAttribute('aria-hidden',String(index!==i))
    }
    if(focus){
      buttons[index].focus({preventScroll:true})
      dialog.scrollTop=0
    }
  }
  for(const [index,name] of ['Install now','Web app'].entries()){
    const web=index===1
    const button=action(name,()=>select(index,true),'setupTab')
    button.id=web?'setupWebTab':'setupLocalTab'
    button.prepend(icon(web?'globe':'laptop'))
    if(web)button.append(node('small','Soon'))
    const pane=node('div','',web?'setupPane setupWeb':'setupPane setupLocal')
    pane.id=web?'setupWebPane':'setupLocalPane'
    pane.setAttribute('role','tabpanel')
    pane.setAttribute('aria-labelledby',button.id)
    button.setAttribute('role','tab')
    button.setAttribute('aria-controls',pane.id)
    button.onkeydown=e=>{
      const target=({ArrowRight:1-index,ArrowLeft:1-index,Home:0,End:1})[e.key]
      if(target===undefined||e.altKey||e.ctrlKey||e.metaKey)return
      e.preventDefault()
      e.stopPropagation()
      select(target,true)
    }
    const section=node('div','','setupCopy')
    if(web)browser(section)
    else installation(section)
    if(explain){
      const demo=action('See how it works',()=>{
        dialog.close()
        goToChapter(chapters.indexOf($('#career')),true)
      },'textLink setupDemo')
      demo.append(icon('down'))
      if(web)section.append(demo)
      else section.querySelector('.setupLinks').append(demo)
    }
    pane.append(illustration(web),section)
    buttons.push(button)
    panes.push(pane)
    tabs.append(button)
  }
  // A visitor bringing jobs needs the usable command and handoff first.
  select(!pending&&matchMedia('(max-width: 760px), (pointer: coarse) and (max-width: 999px)').matches?1:0,false)
  contents.append(tabs,...panes)
  dialog.scrollTop=0
}
