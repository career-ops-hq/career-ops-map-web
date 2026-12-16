'use strict'
// The trial and release reuse the existing controls so that audio, pause,
// navigation, focus and search history have a single owner.
;(()=>{
  const mobile=matchMedia('(max-width: 999px)')
  const stacked=matchMedia('(orientation: portrait), (max-width: 479px)')
  const journey=$('.journey'),head=$('header'),invite=$('#expandMap')
  const progress=$('.progress'),resume=$('#resume'),cityJobs=$('#cityJobs')
  const originalFrame=globeFrame,originalInvite=invite.onclick
  const originalCopy=animateCopy,originalCompose=atlas.compose
  const rate=new URLSearchParams(location.search).get('fps')==='1'?frameMeter():null
  const heroText=$('#heroForm .primary').firstChild
  const roleText=$('#roleForm .primary').firstChild
  const originalText=heroText.parentNode.dataset.fullLabel||heroText.data,originalRoleText=roleText.data
  // A device can rotate between the first paint and the deferred app.
  if(!mobile.matches&&app.classList.contains('firstVisit')){
    heroText.data=originalText
    app.classList.remove('sceneTrial')
    $('#story').before(stage)
  }
  const tools=node('div','','sceneTools')
  const dock=node('div','','sceneDock')
  const menu=action('',openOptions,'quiet')
  menu.id='storyMenu'
  menu.setAttribute('aria-label','Story options')
  menu.setAttribute('aria-haspopup','dialog')
  menu.innerHTML='<svg viewBox="0 0 24 24" aria-hidden="true"><path stroke-width="3.5" d="M5 12h.1m6.9 0h.1m6.9 0h.1"/></svg>'
  const caption=node('span','Explore map')
  const shareLinks=[$('#roleShare'),$('#cityShare')]
  const resetIcon=document.createElementNS('http://www.w3.org/2000/svg','svg')
  resetIcon.setAttribute('viewBox','0 0 24 24')
  resetIcon.setAttribute('aria-hidden','true')
  resetIcon.innerHTML='<path d="M4 5v6h6M4 11a8 8 0 1 1 2 7"/>'
  let active=false,previousLabel='',lastStack,previousProgress
  const destinations=[...chapters,$('#open')]
  const hashTarget=()=>location.hash==='#alone'?'#shared':location.hash
  let startAt=destinations.findIndex(el=>'#'+el.id===hashTarget())
  // The hero and the job sample acquire their size after the catalog loads.
  // Honor a direct chapter link once, unless the visitor has already acted.
  const cancelStart=()=>{startAt=-1}
  if(startAt>0)for(const type of ['pointerdown','keydown','wheel','touchstart'])
    addEventListener(type,cancelStart,{once:true,passive:true})
  const slots=[]
  function move(el,to,before=null){
    const place=document.createComment(el.id||el.className)
    el.before(place)
    slots.push(()=>place.replaceWith(el))
    to.insertBefore(el,before)
  }

  function openOptions(){
    panel('Story options')
    const box=node('div','','touchChoices')
    const run=fn=>()=>{dialog.close();fn()}
    if(stacked.matches)box.append(action(mapFolded?'Show map':'Hide map',run(()=>fold.click())))
    if(manual)box.append(action('Reset view',run(()=>resume.click())))
    box.append(action('Search from your AI agent ↗',run(()=>$('nav [data-agent]').click())))
    box.append(action('Get career-ops 2.0 →',()=>$('#coreSetup').click(),'primary'))
    const title=node('h3','Chapters')
    const list=node('div','','sceneIndex')
    chapters.forEach((section,i)=>{
      const b=action(chapterName(i),run(()=>goToChapter(i,true)),'sceneLink')
      b.prepend(node('small',String(i+1).padStart(2,'0')))
      if(i===currentChapter)b.setAttribute('aria-current','step')
      list.append(b)
    })
    contents.append(box,title,list)
    if(full?.meta?.built){
      const {built,total,boards}=full.meta
      contents.append(node('p','Map snapshot · '+date(built)+' · '+built.slice(11,16)+' UTC\n'+fmt(total)+' postings from '+fmt(boards)+' job boards.'))
    }
  }

  // The paint layer bleeds into the copy. The interactive canvas, flags and
  // callouts stay in the unobstructed area between the header and the title.
  globeFrame=function(w,h,region,t,scene){
    const frame=originalFrame(w,h,region,t,scene)
    if(selected()||region.horizon)return frame
    // The camera can move off center without resizing the interactive area.
    frame.stageWidth=region.width
    if(active&&stacked.matches){
      frame.radius=blend(Math.min(w*.50,h*.74)*(1+.18*(1-ease(scene))),frame.radius,t)
      frame.y=blend(h*(.61+.12*(1-ease(scene))),h*.5,t)
    }
    if(scene>3.38){
      const u=ease((scene-3.38)/.62)*(1-ease((scene-4.26)/.54))
      frame.x=blend(frame.x,frame.left+region.width/2,u)
      frame.y=blend(frame.y,frame.top+region.height/2,u)
      frame.radius=blend(frame.radius,Math.min(region.width*.374,region.height*.44),u)
    }
    return frame
  }
  function contextAction(){
    if(chapters[currentChapter]?.id==='career')return $('#career .installOps')
    if(chapters[currentChapter]?.id==='city'&&cityJobs.onclick)return cityJobs
    if(chapters[currentChapter]?.id==='opportunity'&&$('#roleJobs').onclick)return $('#roleJobs')
    return null
  }
  function openCurrent(e){
    const target=contextAction()
    if(target)return target.click()
    if(currentChapter===0&&$('#heroForm input').value.trim())return $('#heroForm').requestSubmit()
    return originalInvite.call(invite,e)
  }
  // Optional on-device diagnostic. Sample rAF only during a scroll burst,
  // leave the last reading on screen and never send measurements anywhere.
  function frameMeter(){
    const label=node('span','– fps','sceneRate')
    label.setAttribute('aria-hidden','true')
    let request=0,lastMove=0,start,previous,count,slowest
    function tick(now){
      if(!active||selected()||document.hidden){request=0;return}
      if(previous===undefined)start=now
      else{
        slowest=Math.max(slowest,now-previous)
        count++
      }
      previous=now
      const done=now-lastMove>90
      if(now-start>=500||done&&count>=4){
        label.textContent=Math.round(1000*count/(now-start))+' fps · '+Math.round(slowest)+' ms'
        start=now;count=slowest=0
      }
      request=done?0:requestAnimationFrame(tick)
    }
    return {
      label,
      moved(){
        lastMove=performance.now()
        if(request)return
        previous=undefined;count=slowest=0
        request=requestAnimationFrame(tick)
      },
      stop(){cancelAnimationFrame(request);request=0;label.remove()}
    }
  }
  function updateAction(){
    if(selected())return
    // The final chapter follows a variable-height dashboard. Wait until it
    // has real rows or an empty state before resolving the deep link.
    if(startAt>0&&storyModel&&(startAt<3||$('#career .matchRow,#career .matchEmpty'))){
      const index=startAt
      document.fonts.ready.then(()=>{
        if(startAt!==index||selected()||hashTarget()!=='#'+destinations[index].id)return
        cancelStart()
        measureStory()
        if(destinations[index].id==='open')destinations[index].scrollIntoView({block:'start'})
        else scrollTo(0,anchors[index])
        drawStory()
      })
    }
    if(!active)return
    const label=contextAction()?.textContent.replace(/\s*[↗→]$/,'')||'Explore map'
    if(previousLabel!==label){
      caption.textContent=label
      invite.querySelector('use').setAttribute('href',label==='Explore jobs'?'#briefcase':chapters[currentChapter]?.id==='career'?'#arrow':'#expand')
      previousLabel=label
    }
  }
  // Called by the map's existing animation frame. Keep scroll out of the
  // event handler and write only the progress bar, not its former parent.
  function mobileCopy(y){
    const position=chapterPosition(y)
    const past=position>=lastChapter
    if(rate&&!past&&y!==rate.y){rate.y=y;rate.moved()}
    if(storySteps.hidden!==past)storySteps.hidden=past
    if(app.classList.contains('sceneEnded')!==past)app.classList.toggle('sceneEnded',past)
    showChapter(Math.min(lastChapter,Math.round(position)))
    const value=Math.min(1,(1+position)/chapters.length)
    if(value!==previousProgress){
      progress.style.setProperty('--progress',value)
      previousProgress=value
    }
  }
  // At full country zoom the map stays in place while the report fades in.
  // Keep the frame identity stable so regional.scrub reuses its geography.
  atlas.compose=function(t,s=0,spark=0,progress=s,handoff){
    const frame=originalCompose(t,s,spark,progress,handoff)
    if(frame){
      if(!selected())mapCoasts.prepare(shapes)
      showStoryScene(frame,progress)
    }
    return frame
  }
  const changes=new MutationObserver(updateAction)
  function placeStage(){
    if(stacked.matches)journey.prepend(stage)
    else $('#story').before(stage)
    lastStack=stacked.matches
  }
  function finishEditing(e){
    if(e.target.matches('#roleForm,#heroForm')&&e.target.contains(document.activeElement))
      document.activeElement.blur()
  }
  // Keep the original form, its suggestions and the real buttons together.
  // The slot stack restores the desktop DOM, including the keyboard order.
  function compactSearch(){
    const query=$('#explorer .query'),back=$('#back'),more=$('#moreMap')
    const input=$('#find input'),submit=$('#find .primary use')
    const placeholder=input.placeholder
    const arrow=$('#find .primary svg').cloneNode(true)
    arrow.setAttribute('aria-hidden','true')
    move(query,$('#explorer'),$('#sheetBar'))
    move(back,query,query.firstChild)
    move(more,query)
    back.prepend(arrow)
    back.setAttribute('aria-label','Back to story')
    more.setAttribute('aria-label','Map options, sharing and saved searches')
    input.placeholder='Search jobs'
    submit.setAttribute('href','#lens')
    slots.push(()=>{
      arrow.remove()
      back.removeAttribute('aria-label')
      more.setAttribute('aria-label','Saved searches and more')
      input.placeholder=placeholder
      submit.setAttribute('href','#arrow')
    })
  }
  function enable(){
    active=true
    app.classList.add('sceneTrial')
    compactSearch()
    placeStage()
    animateCopy=mobileCopy
    for(const section of chapters)section.style.removeProperty('--story-ink')
    move(progress,head)
    if(rate)head.append(rate.label)
    head.append(tools)
    move(resume,tools)
    resume.setAttribute('aria-label','Reset view')
    resume.append(resetIcon)
    move($('#sound'),tools)
    move($('#pauseMap'),tools)
    tools.append(menu)
    journey.after(dock)
    move(storySteps,dock)
    move(invite,storySteps,nextChapter)
    for(const link of shareLinks)move(link,link.closest('.wrap').querySelector('.number'))
    invite.lastChild.remove()
    invite.append(caption)
    invite.onclick=openCurrent
    heroText.data=roleText.data='Search '
    journey.addEventListener('submit',finishEditing,true)
    changes.observe($('#storyCount'),{childList:true})
    changes.observe($('#roleText'),{childList:true})
    changes.observe(cityJobs,{childList:true})
  }
  function disable(){
    changes.disconnect()
    rate?.stop()
    if(mapFolded)foldStage(false)
    active=false
    animateCopy=originalCopy
    invite.onclick=originalInvite
    invite.querySelector('use').setAttribute('href','#expand')
    journey.removeEventListener('submit',finishEditing,true)
    caption.replaceWith('Explore map')
    heroText.data=originalText
    roleText.data=originalRoleText
    previousLabel=''
    previousProgress=undefined
    resetIcon.remove();resume.removeAttribute('aria-label')
    while(slots.length)slots.pop()()
    tools.remove();dock.remove()
    $('#story').before(stage)
    progress.style.removeProperty('--progress')
    app.classList.remove('sceneTrial','sceneEnded')
  }
  function configure(){
    if(mobile.matches!==active){
      if(mobile.matches)enable()
      else disable()
    }else if(active&&stacked.matches!==lastStack){
      if(mapFolded)foldStage(false)
      placeStage()
    }else return
    // On a cold visit the deferred scripts are still assembling the hero.
    // app.js measures the finished DOM before the first frame.
    if(!app.classList.contains('firstVisit'))measureStory()
    updateAction()
  }
  mobile.addEventListener('change',configure)
  stacked.addEventListener('change',configure)
  if(startAt>0)addEventListener('storycomparison',updateAction,{once:true})
  configure()
})()
