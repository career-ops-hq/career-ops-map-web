// This runs with the small, deferred opening deck. Reserve the actual hero
// layout while the map engine is still on the wire. Shared searches, company
// pages and the alternate camera use their own entry paths.
;(()=>{
  if(typeof document==='undefined'||location.hash||document.querySelector('meta[name="map-state"],#company-fallback'))return
  const params=new URLSearchParams(location.search)
  if(params.get('camera')==='horizon'||typeof mapOpenings!=='undefined'&&!mapOpenings.openingJobs?.length)return
  const body=document.body,stage=document.querySelector('.stage')
  const form=document.querySelector('#heroForm')
  if(!stage||!form||form.onsubmit)return
  const input=form.querySelector('input'),submit=form.querySelector('button')
  const mobile=matchMedia('(max-width:999px)')
  // Give the heading and form a paint before laying out the remaining copy.
  // Never leave the lower chapters masked while waiting for the engine.
  body.classList.add('orbital','opening','firstVisit','heroPaint')
  const revealStory=()=>body.classList.remove('heroPaint')
  requestAnimationFrame(()=>requestAnimationFrame(revealStory))
  stage.classList.add('firstSky')
  if(mobile.matches){
    body.classList.add('sceneTrial')
    if(matchMedia('(orientation:portrait),(max-width:479px)').matches)stage.parentNode.prepend(stage)
    submit.dataset.fullLabel=submit.firstChild.data
    submit.firstChild.data='Search '
  }
  if(document.querySelector('meta[name="entity-search"]'))document.querySelector('#heroOptions').hidden=false

  // Paint only a rim while the application is in flight. Its dimensions
  // match the first camera in orbit.js. No extra image or animation loop.
  const dawn=document.createElement('div')
  dawn.className='daybreak'
  dawn.setAttribute('aria-hidden','true')
  body.prepend(dawn)
  const hero=form.closest('.hero')
  function position(){
    const stacked=mobile.matches&&matchMedia('(orientation:portrait),(max-width:479px)').matches
    const w=dawn.clientWidth,h=stacked?stage.querySelector('.planet').clientHeight:dawn.clientHeight
    const top=hero.offsetTop+hero.offsetHeight
    const drop=stacked?Math.max(innerHeight-stage.offsetHeight-82,top-48,0)+stage.offsetHeight-h:0
    const edge=stacked?drop+h*.09:Math.min(h*.68,Math.max(top+16,h*.49))
    const radius=stacked?Math.max(h*.82,w*.63):Math.min(w*.8,Math.max(w*.53,h*.83))
    dawn.style.setProperty('--limb',Math.round(edge+radius)+'px')
    dawn.style.setProperty('--size',Math.round(radius)+'px')
  }
  const resize=new ResizeObserver(position)
  resize.observe(hero)
  resize.observe(stage)

  // Keep one intent in memory. An edit cancels it. Only the normal search
  // controller resolves entities and submits queries, after initialization.
  let pending
  function cancel(){
    pending=null
    form.removeAttribute('aria-busy')
  }
  function wait(event){
    const action=event.type==='submit'?form:event.target.closest('.tries button,#heroOptions')
    if(!action)return
    event.preventDefault()
    event.stopImmediatePropagation()
    pending={action,value:input.value}
    form.setAttribute('aria-busy','true')
  }
  // Capture through the handoff. A browser can paint and process a gesture
  // between the deferred scripts and the initial catalog being ready.
  form.addEventListener('submit',wait,true)
  hero.addEventListener('click',wait,true)
  input.addEventListener('input',cancel,true)
  function detach(){
    form.removeEventListener('submit',wait,true)
    hero.removeEventListener('click',wait,true)
    input.removeEventListener('input',cancel,true)
    body.removeEventListener('mapunavailable',retry)
    body.removeEventListener('mapready',handoff)
  }
  function retry(){
    detach()
    cancel()
    form.setAttribute('aria-busy','false')
    submit.firstChild.data='Reload '
    submit.type='button'
    submit.onclick=()=>location.reload()
    form.onsubmit=event=>{event.preventDefault();location.reload()}
  }
  window.addEventListener('DOMContentLoaded',()=>{
    // A cached engine can be ready sooner than the first frame.
    revealStory()
    if(!form.onsubmit)retry()
  },{once:true})
  body.addEventListener('mapunavailable',retry)
  body.addEventListener('mapready',handoff)
  function handoff(){
    detach()
    requestAnimationFrame(()=>{
      resize.disconnect()
      body.classList.remove('firstVisit')
      if(matchMedia('(prefers-reduced-motion: reduce)').matches)dawn.remove()
      else setTimeout(()=>dawn.remove(),340)
    })
    if(!pending)return
    const {action,value}=pending
    cancel()
    if(location.hash||value!==input.value)return
    if(action===form)form.requestSubmit()
    else if(action.isConnected)action.click()
  }
})()
