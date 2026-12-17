// Drive the enhanced search through real DOM events in the story test harness. The
// caller supplies the document, transport and geometry implementation.
import assert from 'node:assert/strict'
import {setTimeout as delay} from 'node:timers/promises'

// Reproduce a busy search without changing server-wide quotas. A failed
// selection must leave the previous list in place and retry only on intent.
export async function checkRetry({w,$,js,wait,origin,errors}){
  await js('explore')({},'jobs')
  const native=w.fetch,previous=js('last'),query={q:'engineer',country:'ES',remote:'1'}
  let attempts=0
  w.fetch=(path,...args)=>{
    const url=new URL(path,origin)
    if(args[0]?.body)url.search=args[0].body
    if(url.pathname==='/api/map'&&url.searchParams.get('q')===query.q){
      attempts++
      if(attempts===1)return Promise.resolve(new Response('',{status:429,headers:{'Retry-After':'1'}}))
    }
    return native(path,...args)
  }
  await js('load')(query,true,{tab:'jobs'})
  assert.equal(js('last'),previous)
  const retry=$('#found button')
  assert(retry?.disabled)
  const phone=$('#searchRecovery button')
  assert(phone?.disabled&&!$('#searchRecovery').hidden)
  assert.match($('#searchRecovery').textContent,/previous results/i)
  assert.equal($('#explorer').getAttribute('aria-busy'),null)
  assert.match($('#toast').textContent,/Search is busy/)
  await wait(()=>!retry.disabled,'End of search cooldown')
  assert.equal(attempts,1)
  assert(!phone.disabled)
  ;(w.innerWidth<1000?phone:retry).click()
  await wait(()=>js('state.q')===query.q&&!$('#explorer').hasAttribute('aria-busy'),'Retry submitted filters')
  assert.equal(attempts,2)
  assert.equal(js('state.country'),query.country)
  assert.equal(js('state.remote'),query.remote)
  assert(!$('#found button'))
  assert($('#searchRecovery').hidden)
  // An offline failure has no retry-after. Keep the confirmed list and
  // make the next attempt an explicit action on both screen sizes.
  const current=js('last')
  let broken=true
  w.fetch=(path,...args)=>{
    if(broken&&(args[0]?.body||String(path)).includes('q=accountant'))return Promise.reject(Error('offline'))
    return native(path,...args)
  }
  await js('load')({q:'accountant'},true,{tab:'jobs'})
  assert.equal(js('last'),current)
  const online=$('#searchRecovery button')
  assert(online&&!online.disabled)
  broken=false
  online.click()
  await wait(()=>js('state.q')==='accountant'&&!$('#explorer').hasAttribute('aria-busy'),'reconnected')
  assert($('#searchRecovery').hidden)
  assert(js('state.remote&&state.country==="ES"'))
  // Reproduce a throttled first Enter before autocomplete has arrived. A
  // literal retry after closing the dialog would lose the Madrid filters.
  const phrase='ingeniero de datos en Madrid'
  const start=async value=>{
    $('#find input').click()
    await wait(()=>$('#panel').open&&$('.entityInput'),'editable search')
    $('.entityClear').click()
    const input=$('.entityInput')
    input.value=value
    input.dispatchEvent(new w.Event('input',{bubbles:true}))
    return input
  }
  const press=el=>el.dispatchEvent(new w.KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}))
  let submissions=0,previews=0
  w.fetch=(path,...args)=>{
    const url=new URL(path,origin)
    if(args[0]?.body)url.search=args[0].body
    if(url.pathname==='/api/map'){
      const q=url.searchParams.get('q')
      if(q===phrase&&++submissions===1)return Promise.resolve(new Response('',{status:429,headers:{'Retry-After':'1'}}))
      if(q==='designer in Paris'&&++previews===1)return Promise.resolve(new Response('',{status:503,headers:{'Retry-After':'1'}}))
    }
    return native(path,...args)
  }
  const input=await start(phrase)
  press(input)
  const cta=$('.entitySubmit')
  await wait(()=>cta.getAttribute('aria-disabled')==='true','busy form')
  assert.match(cta.textContent,/Retry in/)
  assert.equal(input.value,phrase)
  assert.equal(js('state.q'),'accountant')
  press(input)
  cta.click()
  await wait(()=>cta.textContent==='Retry search →','ready for an explicit retry')
  assert.equal(submissions,1)
  assert(!cta.hasAttribute('aria-disabled'))
  assert($('#panel').open)
  cta.click()
  await wait(()=>!$('#panel').open&&js('state.city')==='3117735'&&!$('#explorer').hasAttribute('aria-busy'),'recovered search')
  assert.equal(submissions,2)
  assert.equal(js('state.entities'),'[["role","Data engineer"]]')
  assert(js('last.matches>0'))
  const next=await start('designer in Paris')
  await wait(()=>$('.entitySubmit').getAttribute('aria-disabled')==='true','preview cooldown')
  // A new draft can still use the cached result. A timer from a previous
  // query may never overwrite its count or relaunch the failed request.
  next.value=phrase
  next.dispatchEvent(new w.Event('input',{bubbles:true}))
  await wait(()=>$('.firstPlan')?.dataset.count>0,'available cached draft')
  await delay(1050)
  assert.equal(previews,1)
  assert.equal(submissions,2)
  assert(!$('.entitySubmit').hasAttribute('aria-disabled'))
  assert.match($('.entitySubmit').textContent,/Show [0-9,]+ jobs/)
  // The words may legitimately return zero just before the optional
  // count is throttled. Retry the count while keeping the city choice.
  let words=0,counts=0
  const radius='data engineer Madrid 25 km'
  w.fetch=(path,...args)=>{
    const url=new URL(path,origin)
    if(args[0]?.body)url.search=args[0].body
    if(url.pathname==='/api/map'){
      const p=url.searchParams
      if(p.get('q')===radius)words++
      if(p.get('count')==='1'&&p.get('radius')==='25'&&++counts===1)
        return Promise.resolve(new Response('',{status:429,headers:{'Retry-After':'1'}}))
    }
    return native(path,...args)
  }
  next.value=radius
  next.dispatchEvent(new w.Event('input',{bubbles:true}))
  press(next)
  await wait(()=>$('.entitySubmit').textContent==='Retry search →','limited location count')
  assert.equal(words,1)
  assert.equal(counts,1)
  assert.equal(next.value,radius)
  press(next)
  await wait(()=>$('.firstPlan')?.getAttribute('aria-selected')==='true','explicit radius choice')
  assert.equal(words,1)
  assert.equal(counts,2)
  assert.match($('.firstPlan').title,/Madrid \+25 km.*Spain/)
  press(next)
  await wait(()=>!$('#panel').open&&!$('#explorer').hasAttribute('aria-busy'),'recovered radius')
  assert(js('state.country==="ES"&&state.city==="3117735"&&String(state.radius)==="25"&&last.matches>0'))
  w.fetch=native
  assert.deepEqual(errors,[])
  console.log('Previous results, explicit retry, immediate Enter and editing during cooldown passed',w.innerWidth)
}

export async function checkEntities({w,d,$,js,wait,origin,request,layout,errors}){
  const events=[],native=w.fetch
  w.fetch=(url,...args)=>{events.push(String(url)+(args[0]?.body?'?'+args[0].body:''));return native(url,...args)}
  const input=()=>$('.entityInput')
  function type(q){
    input().value=q
    input().dispatchEvent(new w.Event('input',{bubbles:true}))
  }
  const press=key=>input().dispatchEvent(new w.KeyboardEvent('keydown',{key,bubbles:true,cancelable:true}))
  const options=()=>[...d.querySelectorAll('#entityOptions .entityOption')]
  const find=(name,hint='')=>options().find(el=>el.querySelector('.entityBody bdi').textContent===name&&el.textContent.includes(hint))
  const ready=async()=>wait(()=>$('#panel').open&&!$('.entityStatus').textContent.includes('Counting')&&options().length,'options')
  const results=async()=>wait(()=>!$('#panel').open&&js('selected()')&&!$('#explorer').hasAttribute('aria-busy'),'results')
  const search=async(q,name,hint='')=>{
    type(q)
    await wait(()=>!!find(name,hint),'Suggestion for '+q+' → '+name)
    find(name,hint).click()
    await ready()
  }
  const hero=$('#heroForm input')
  if(process.env.INTENT)return (await import('../launch/intent.mjs')).checkIntent({
    w,d,$,js,wait,events,type,press,ready,results,errors
  })
  if(process.env.SUBMIT)return (await import('../launch/enter.mjs')).checkEnter({
    w,d,$,js,wait,layout,events,type,press,ready,results,errors
  })
  if(process.env.DECISION)return (await import('../launch/decision.mjs')).checkDecision({
    w,d,$,js,wait,layout,events,type,press,ready,results,errors
  })
  if(process.env.JOURNEY)return (await import('../launch/journey.mjs')).checkJourney({
    w,d,$,js,wait,layout,events,type,press,ready,results,errors
  })
  // The keywords branch checks the free-text escape path, including unusual titles,
  // abbreviations and narrow screens with several existing chips.
  if(process.env.KEYWORDS){
    const calls=()=>events.filter(s=>s.includes('/api/map?'))
    const open=async()=>{
      $('#find input').click();await ready()
      $('.entityClear').click()
    }
    hero.click();await ready()
    for(const text of ['Staf','Staff Data','Staff Data Engin'])type(text)
    assert.equal(calls().length,0)
    assert.match(options()[0].textContent,/Search “Staff Data Engin”/)
    await wait(()=>$('.jobChoice'),'real postings on the landing')
    assert.equal(calls().length,1)
    assert.match($('.jobChoice').textContent,/Staff Data Engin/i)
    assert(d.querySelectorAll('.jobChoice').length<=3)
    if(process.env.ENTITY_LAYOUT){
      const was=[w.innerWidth,w.innerHeight]
      for(const [width,height] of [[320,480],[375,633],[390,350],[430,724],[844,320],[1024,640],[1440,900],was]){
        w.innerWidth=width;w.innerHeight=height
        w.dispatchEvent(new w.Event('resize'))
        await new Promise(resolve=>w.requestAnimationFrame(resolve))
        const {get}=layout(width,height)
        const [x,y,a,b]=get('keepKeywords'),[left,top,wide,tall]=get('entitySubmit')
        assert(x>=0&&y>=0&&x+a<=left+1&&y+b<=height+1&&left+wide<=width+1&&top+tall<=height+1,'Footer '+width+' '+JSON.stringify([get('keepKeywords'),get('entitySubmit')]))
        const [sx,sy,sw,sh]=get('keywordChoice')
        assert(sx>=0&&sx+sw<=width+1&&sy+sh<=top+1,'Keyword action '+width)
        const [jx,,jw]=get('jobChoice')
        assert(jx>=0&&jx+jw<=width+1,'Job preview outside viewport '+width)
      }
    }
    const title=$('.jobChoice bdi').textContent
    $('.jobChoice').click()
    await wait(()=>$('#panel').open&&$('#panel').classList.contains('jobPanel'),'open real job')
    assert.equal($('#panelTitle').textContent,title)
    assert.equal(js('state.q'),'Staff Data Engin')
    assert.equal(calls().length,1,'committing reused the preview')
    assert($('.completionNote'))
    $('#dismiss').click()
    await results()
    await open()
    // A specific job title should remain searchable inside the selected bank.
    // Removing one chip may widen the search without losing the text.
    type('USA Senior Specialist Account Services')
    $('.keepKeywords').click();await ready()
    await search('santa','Banco Santander, S.A.')
    await search('remo','Remote')
    $('.entitySubmit').click();await results()
    assert.equal(js('state.q'),'USA Senior Specialist Account Services')
    assert(js('state.remote&&state.org&&last.matches===1'))
    assert.match($('#items .result').textContent,/USA Sr\. Specialist/)
    assert.equal(d.querySelectorAll('.entityStrip .entityChip').length,3)
    const url=js('mapPath(state,last,view)')
    const share=await request(origin+url)
    assert.equal(share.status,200)
    assert(url.includes('remote')&&url.includes('org='))
    $('#find input').click();await ready()
    $('.entityRail .entityEdit').click()
    type('Staff Data Engineer')
    press('Enter');await results()
    assert.equal(js('last.matches'),0)
    await wait(()=>$('.entityAlternatives b'),'counted alternatives')
    assert(js('state.remote&&state.org'))
    const without=[...d.querySelectorAll('.entityAlternatives button')].find(b=>b.textContent.includes('Without Keywords'))
    assert.match(without.textContent,/1 job$/)
    without.click();await results()
    assert(js('state.org&&state.remote&&!state.q&&last.matches===1'))
    await open()
    type('Staff Data Enginer')
    await wait(()=>find('Did you mean “Staff Data engineer”?'),'spelling suggestion')
    assert.equal(input().value,'Staff Data Enginer')
    press('Enter');await results()
    assert.equal(js('state.q'),'Staff Data Enginer')
    await wait(()=>$('.entityAlternatives .correction'),'confirmed correction')
    $('.entityAlternatives .correction').click();await results()
    assert(js('last.matches>0&&state.q==="Staff Data engineer"'))
    await open()
    type('Data engineer')
    await wait(()=>find('Data engineer','Job title'),'role suggestion')
    const hover=new w.Event('pointermove')
    Object.defineProperty(hover,'pointerType',{value:'mouse'})
    find('Data engineer','Job title').dispatchEvent(hover)
    press('Enter');await results()
    assert(js('state.q==="Data engineer"&&!state.entities'))
    await open()
    type('Staff Data Engineer zzz4590')
    press('Enter');await results()
    await wait(()=>$('.shorterQuery'),'confirmed shorter words')
    assert.equal(js('state.q'),'Staff Data Engineer zzz4590')
    assert.match($('.shorterQuery').textContent,/Staff Data Engineer” · [0-9,]+ jobs/)
    $('.shorterQuery').click();await results()
    assert(js('state.q==="Staff Data Engineer"&&last.matches>0'))
    await open()
    const fetchPreview=w.fetch
    let response,aborted=false
    w.fetch=(url,opts)=>{
      if((opts?.body||String(url)).includes('q=slowpreview')){
        opts.signal.addEventListener('abort',()=>{aborted=true})
        return new Promise(resolve=>{response=resolve})
      }
      return fetchPreview(url,opts)
    }
    type('slowpreview')
    await wait(()=>response,'delayed response')
    type('Staff Data Engineer')
    await wait(()=>aborted&&$('.jobChoice'),'stale preview cancelled')
    response(new Response(JSON.stringify({matches:0,cards:[]})))
    await delay(50)
    assert.match($('.jobChoice').textContent,/Staff Data Engineer/i)
    w.fetch=fetchPreview
    assert.deepEqual(errors,[])
    console.log('Free text, debounced job previews, direct opening, keyboard, company, remote, spelling, counted alternatives and share OK')
    return
  }
  const opened=performance.now()
  hero.click();await ready()
  const initial=performance.now()-opened
  assert.equal(d.activeElement,input())
  assert.equal(input().getAttribute('role'),'combobox')
  const cold=performance.now()
  // Replay a sequence of prefixes to cover stale completions and warm rendering.
  // Keep the separate model benchmark for ranking without DOM work.
  for(const q of ['S','Sa','San','Sant','Santa'])type(q)
  const ambiguous=()=>find('Santander','City')&&find('Banco Santander, S.A.','Company')
  if(!ambiguous())await new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>{observer.disconnect();reject(Error('Ambiguous suggestions'))},5000)
    const observer=new w.MutationObserver(()=>{
      if(ambiguous()){clearTimeout(timer);observer.disconnect();resolve()}
    })
    observer.observe($('#entityOptions'),{childList:true})
  })
  const first=performance.now()-cold
  const timings=[]
  for(let i=0;i<6;i++)for(const q of ['Santa','Santander','santadner','santand','santa']){
    const now=performance.now()
    type(q)
    assert(ambiguous())
    timings.push(performance.now()-now)
  }
  timings.sort((a,b)=>a-b)
  console.log('DOM ms',JSON.stringify({openWithPolling:initial,coldBurst:first,p50:timings[15],p95:timings[28],max:timings[29]}))
  assert.equal(events.filter(x=>x.startsWith('/api/')).length,0)
  assert(find('Banco Santander, S.A.').querySelector('img'))
  assert(find('Santander').querySelector('.countryFlag'))
  // Verify the input, menu and selected filters together. Each individual control
  // can fit its parent while covering another control.
  async function geometry(){
    if(!process.env.ENTITY_LAYOUT)return
    const was=[w.innerWidth,w.innerHeight]
    const sizes=[[320,258],[320,480],[375,633],[390,664],[430,724],[820,1180],[390,350],[720,450],
      [844,215],[844,320],[1024,768],[1280,600],[1440,900]]
    for(const [width,height] of [...sizes,was]){
      w.innerWidth=width;w.innerHeight=height
      w.dispatchEvent(new w.Event('resize'))
      await new Promise(resolve=>w.requestAnimationFrame(resolve))
      const keys=['panel','dismiss','entityBar','entityInput','entityOption','entityList','entitySubmit']
      if($('.entityRail .entityChip')){
        $('.entityRail .entityEdit').classList.add('dialogEdit')
        $('.entityRail .entityRemove').classList.add('dialogRemove')
        keys.push('dialogEdit','dialogRemove')
      }
      const {get}=layout(width,height,height>=650&&width<500?{top:47,bottom:34}:{})
      for(const key of keys){
        const [x,y,a,b]=get(key)||[]
        assert(x>=-1&&y>=-1&&x+a<=width+1&&y+b<=height+1&&a>=32&&b>=36,
          key+' at '+width+'×'+height+' '+JSON.stringify(get(key)))
      }
      const [,y,,h]=get('entityList')
      assert(y+h<=get('entitySubmit')[1]+1,'Results overlap the action')
    }
    console.log(sizes.length,'layouts checked, chips',d.querySelectorAll('.entityRail .entityChip').length)
  }
  await geometry()
  press('ArrowDown')
  assert.equal(input().getAttribute('aria-activedescendant'),options()[0].id)
  press('ArrowUp')
  assert.equal(input().getAttribute('aria-activedescendant'),options().at(-1).id)
  console.log('Santa',options().slice(0,4).map(n=>n.textContent))
  find('Banco Santander, S.A.').click()
  await ready()
  assert.match($('.entityStatus').textContent,/jobs?$/)
  await search('santadner','Santander','City')
  console.log('intersection',$('.entityStatus').textContent)
  // Commit the ambiguous city and employer together. An empty intersection must keep
  // the active chips and offer a way to widen the search.
  $('.entitySubmit').click();await results()
  assert.equal(js('state.city'),'3109718')
  assert.equal(js('state.employer'),'Banco Santander, S.A.')
  if(!js('last.matches'))await wait(()=>d.querySelectorAll('.entityAlternatives button').length===2,'two counted alternatives')
  $('#find input').click();await ready()
  $('.entityClear').click()
  type('data engineer en madrid')
  await wait(()=>!!find('Data engineer · Madrid','Spain'),'job title and city')
  $('.entityCustomize').click()
  await ready()
  assert.equal(d.querySelectorAll('.entityRail .entityChip').length,2)
  await search('Barcelona','Barcelona','Spain')
  await geometry()
  const n=$('.entityStatus').textContent
  console.log('Data engineer in Madrid + Barcelona',n)
  assert.match(n,/jobs$/)
  await search('remo','Remote')
  press('Backspace')
  await ready()
  assert.equal($('.entityStatus').textContent,n)
  $('.entitySubmit').click();await results()
  assert.equal(js('state.country'),'ES')
  assert.equal(js('last.local.places.length'),2)
  assert.equal(js('last.countries.map(p=>p.code).join()'),'ES')
  assert.equal(js('last.matches'),Number(n.split(' ')[0]))
  assert.equal(js('JSON.parse(state.entities).length'),3)
  assert.match(w.location.hash,/entities=/)
  const share=js('mapPath(state,last,view)')
  const response=await request(origin+share)
  assert.equal(response.status,200)
  const html=await response.text()
  assert(html.includes('Barcelona')&&html.includes('Madrid')&&html.includes('Data engineer'))
  const imageURL=html.match(/property="og:image" content="([^"]+)"/)[1].replaceAll('&amp;','&')
  const png=await request(imageURL)
  assert.equal(png.status,200)
  assert.equal(png.headers.get('content-type'),'image/png')
  console.log('Share HTML and OG',share,(await png.arrayBuffer()).byteLength)
  $('#bookmark').click()
  // Replay a saved search and a public company link. Both must restore the state the
  // user sees, including flags omitted from the visible query text.
  assert(js('findSaved(state)?.label.includes("Madrid")'))
  $('#dismiss').click()
  await delay(50)
  await js('chooseCity(last.local.places.find(p=>p.id===3117735))')
  await results()
  assert.equal(js('state.city'),'3117735')
  assert.equal(js('state.entities'),'[["role","Data engineer"]]')
  assert(js('last.vicinity.totals[0]===last.matches'))
  $('#find input').click();await ready()
  // The main field starts over. A new search must not silently combine
  // free text with either of the two visible structured filters.
  assert.equal($('.newQuery').getAttribute('aria-pressed'),'true')
  assert.equal($('.refineQuery').getAttribute('aria-pressed'),'false')
  assert.equal(d.querySelectorAll('.entityRail .entityChip').length,0)
  assert.match($('.refineQuery').getAttribute('aria-label'),/Madrid/)
  assert.match($('.refineQuery').getAttribute('aria-label'),/Data engineer/)
  const before=js('searchId(state)'),originalFilters={...js('state')}
  type('Nurse')
  $('.refineQuery').click()
  assert.equal(input().value,'Nurse')
  assert.equal(d.querySelectorAll('.entityRail .entityChip').length,2)
  $('.newQuery').click()
  assert.equal(input().value,'Nurse')
  assert.equal(d.querySelectorAll('.entityRail .entityChip').length,0)
  assert.equal(js('searchId(state)'),before)
  press('Enter');await results()
  assert.equal(js('state.q'),'Nurse')
  assert(!js('state.country||state.city||state.entities'))
  assert(js('last.matches>0'))
  $('#find input').click();await ready()
  type('Product Manager')
  press('Enter');await results()
  assert.equal(js('state.q'),'Product Manager')
  assert(!js('state.country||state.city||state.entities'))
  assert(js('last.matches>0'))
  // Reopen the original role to exercise the edit/clear path as well.
  await js('load')(originalFilters,true,{tab:'jobs'})
  $('#find input').click();await ready()
  $('.refineQuery').click();await ready()
  $('.entityRail .entityEdit').click()
  assert(input().value)
  $('.entityClear').click()
  await search('Open AI','OpenAI')
  await search('Banco Santander','Banco Santander, S.A.')
  $('.entitySubmit').click();await results()
  assert(js('last.cards.every(c=>["OpenAI","Banco Santander, S.A."].includes(c.company))'))
  assert.equal(js('JSON.parse(state.entities).length'),2)
  const santander='/map/company/banco-santander-s-a'
  const restoreSantander=async()=>{
    w.history.replaceState({},'',santander+'#explore?remote=1&employer=Banco+Santander%2C+S.A.&org=83433831d98eee1ea7a3&exact=1&view=jobs')
    await js('restorePage(null)')
    await results()
  }
  const applied=()=>[...d.querySelectorAll('.entityStrip .entityEdit')].map(b=>b.textContent)
  await restoreSantander()
  assert.deepEqual(applied(),['Banco Santander','Remote'])
  assert.equal($('.entityStrip .entityEdit').title,'Company · Banco Santander, S.A.')
  const count=js('last.matches')
  const total=count.toLocaleString('en-US')+(count===1?' remote job':' remote jobs')
  assert.equal($('#found').textContent,total+' at Banco Santander')
  assert($('#employer').hidden)
  assert($('#orgPane .orgMore .orgStats'))
  if(js('last.matches>0&&!last.countries.length')){
    assert(!$('#mapExplanation').hidden)
    assert.match($('#mapExplanation').textContent,/Location not mapped/)
    if(js('last.matches===1')){
      $('#mapExplanation button').click()
      await wait(()=>$('#panel.jobPanel')?.open,'unmapped job reached')
      assert.equal($('#panelTitle').textContent,js('last.cards[0].title'))
      $('#dismiss').click()
      await results()
    }
  }
  if(w.innerWidth<1000){
    assert.equal($('#sheetTotal').textContent,total)
    assert.equal($('#sheetScope').textContent,'Banco Santander, S.A.')
    assert.equal($('#openFilters').getAttribute('aria-label'),'Filters, 2 active')
    js("setSheet('map')")
    assert.equal($('#sheetTotal').textContent,total)
    assert.equal($('#sheetScope').textContent,'Banco Santander, S.A.')
    js("setSheet('split')")
  }
  console.log('Company link',$('#found').textContent)
  // Measure assembled controls after the asynchronous updates have settled. The
  // drawer has different constraints from the desktop rail.
  if(process.env.ENTITY_LAYOUT){
    const was=[w.innerWidth,w.innerHeight]
    $('.entityStrip .entityChip:last-child').classList.add('modeChip')
    for(const [width,height] of [[320,568],[390,664],[430,724],[844,390],[1024,640],[1440,900],[1842,944],was]){
      w.innerWidth=width;w.innerHeight=height
      w.dispatchEvent(new w.Event('resize'))
      await new Promise(resolve=>w.requestAnimationFrame(resolve))
      const {get}=layout(width,height)
      const [x,y,a,b]=get('entityStrip')||[]
      const [left,top,wide,tall]=get(width<1000?'resultPane':'query')
      console.log('Applied filters',width,height,[x,y,a,b],get('entityChip'),get('modeChip'),get(width<1000?'sheetTotal':'found'))
      assert(x>=left-1&&x+a<=left+wide+1&&y>=top-1&&y+b<=top+tall+1&&b>=36,'Filter strip outside results at '+width)
      const [rx,ry,rw]=get('modeChip')
      assert(rx+rw<=x+a+1&&ry===get('entityChip')[1],'Remote chip clipped at '+width)
      if(width>=1000)assert(y+b<=get('found')[1]+1)
    }
  }
  $('.entityStrip .entityChip:last-child .entityRemove').click();await results()
  assert.deepEqual(applied(),['Banco Santander'])
  assert.equal(w.location.pathname,santander)
  assert.equal(w.location.hash,'')
  assert($('#orgPane > .orgStats'))
  assert(js('state.org&&state.exact&&!state.remote&&last.matches===activeCompany.total'))
  await restoreSantander()
  $('.entityStrip .entityRemove').click();await results()
  assert.deepEqual(applied(),['Remote'])
  assert.equal(w.location.pathname,'/map')
  assert.match(w.location.hash,/remote=1/)
  assert.doesNotMatch(w.location.hash,/org=|employer=|exact=/)
  assert($('#orgPane').hidden)
  $('.entityStrip .entityRemove').click();await results()
  assert(!$('.entityStrip'))
  await delay(50)
  $('#find input').click();await ready()
  $('.entityClear').click()
  type('notexistingjobtext4590')
  $('.entitySubmit').click();await results()
  assert.equal(js('last.matches'),0)
  assert.equal(js('state.q'),'notexistingjobtext4590')
  const field=$('#find input')
  field.value='d'
  field.dispatchEvent(new w.Event('input',{bubbles:true}))
  assert.equal(input().value,'d')
  assert.equal(input().selectionStart,input().selectionEnd)
  type('data engineer')
  press('Enter')
  await results()
  assert.equal(js('state.q'),'data engineer')
  assert(js('last.matches>0'))
  assert.deepEqual(errors,[])
  console.log('Entity UI, extras, saved filters, keyboard, typo, no results OK')
}
