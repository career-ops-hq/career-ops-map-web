// Regression: submitting too fast on the first screen used to open an empty
// keyword search. Dispatch the input and Enter in the same JavaScript turn.
import assert from 'node:assert/strict'
import {setTimeout as delay} from 'node:timers/promises'

export async function checkEnter({w,d,$,js,wait,layout,events,type,press,ready,results,errors}){
  const words='ingeniero de datos en madrid'
  const queries=()=>events.filter(x=>x.includes('/api/map?')).map(x=>new URL(x,w.location.origin).searchParams)
  const open=async()=>{
    $('#find input').click()
    await ready()
    $('.entityClear').click()
  }
  const checkMadrid=async()=>{
    await results()
    assert.equal(js('state.city'),'3117735')
    assert.equal(js('state.entities'),'[["role","Data engineer"]]')
    assert.equal(js('state.q'),'')
    assert.equal(js('state.country'),'ES')
    assert(js('last.matches>0&&last.cards.length>0&&ownSearch'))
    assert($('#items .result'))
    assert($('#mapExplanation').hidden)
    assert($('.entityReading').textContent.includes(words))
    assert(w.location.hash.includes('city=3117735'))
    assert(!w.location.hash.includes('ingeniero'))
    assert(!w.location.search.includes('ingeniero'))
  }
  const hero=$('#heroForm input')
  hero.click()
  type(words)
  const start=performance.now()
  press('Enter')
  press('Enter')
  assert.equal($('.entitySubmit').getAttribute('aria-busy'),'true')
  await checkMadrid()
  const n=js('last.matches')
  console.log('Cold Enter,',w.innerWidth,n,'jobs in',Math.round(performance.now()-start),'ms (test driver)')
  assert.equal(queries().filter(q=>q.get('q')===words).length,1)
  assert.equal(queries().filter(q=>q.get('city')==='3117735').length,1)
  assert.equal(queries().filter(q=>q.has('count')).length,0)
  const width=w.innerWidth,height=w.innerHeight
  for(const [a,b] of [[320,480],[390,664],[430,724],[844,390],[1000,600],[1440,900],[width,height]]){
    const {get}=layout(a,b)
    const [x,y,size,h]=get('exactWords')||[]
    assert(x>=0&&x+size<=a+1&&h>=40,'Literal override at '+a+'×'+b+' '+[x,y,size,h])
  }
  $('.exactWords').click()
  await results()
  assert.equal(js('state.q'),words)
  assert.equal(js('last.matches'),0)
  assert(!$('.entityReading'))
  await wait(()=>$('.useMeaning'),'explicit alternative')
  assert.match($('.useMeaning').textContent,new RegExp(n+' jobs'))
  // On the second search surface, submit after the preview has finished.
  $('#back').click()
  await wait(()=>!js('selected()'),'return to story')
  $('#roleEntry').click()
  await ready()
  type(words)
  await wait(()=>$('.firstPlan')?.dataset.count==n,'second chapter proposal')
  assert.equal($('.entitySubmit').textContent,'Show '+n+' jobs →')
  $('.entitySubmit').click()
  await checkMadrid()
  // Explicit literal and positive literal both keep the original words.
  await open()
  type(words)
  await wait(()=>$('.firstPlan')?.dataset.count==n,'manual option')
  $('.keywordChoice').click()
  await results()
  assert.equal(js('state.q'),words)
  await open()
  type('enfermería en Sevilla')
  press('Enter')
  await results()
  assert(js('state.q==="enfermería en Sevilla"&&!state.city&&last.matches>0'))
  await open()
  type('PM en Madrid')
  press('Enter')
  await wait(()=>$('.entityStatus').textContent==='Choose a search','choose PM')
  assert($('#panel').open)
  assert([...d.querySelectorAll('.entityPlan')].some(e=>e.textContent.includes('Project manager')))
  assert([...d.querySelectorAll('.entityPlan')].some(e=>e.textContent.includes('Product manager')))
  // Both roles are in the Madrid shard, even when Enter wins the race.
  const options=[...d.querySelectorAll('.entityPlan')]
  assert(options.slice(0,2).every(e=>+e.dataset.count>0))
  press('ArrowDown')
  const picked=options[1]
  assert.equal(picked.getAttribute('aria-selected'),'true')
  assert.equal($('.entitySubmit').getAttribute('aria-describedby'),picked.id)
  assert.equal($('.entitySubmit').textContent,'Show '+picked.dataset.count+' jobs →')
  $('.entitySubmit').click()
  await results()
  assert.equal(js('last.matches'),+picked.dataset.count)
  assert(picked.textContent.includes(js('JSON.parse(state.entities)[0][1]')))
  assert.equal(js('state.city'),'3117735')
  await open()
  type('Nurse in Birmingham')
  press('Enter')
  await wait(()=>$('.entityStatus').textContent==='Choose a search'&&$('.firstPlan')?.dataset.count,'choose a place')
  assert([...d.querySelectorAll('.entityPlan')].filter(e=>Number(e.dataset.count)>0).length>=2)
  // A stale or unavailable static table falls back to one real count.
  const native=w.fetch
  for(const [country,term] of [['ES','data engineer in Spain'],['FR','Data engineer in France']]){
    let failed=false
    w.fetch=(url,options)=>{
      if(String(url).endsWith('-role-counts.json')){
        failed=true
        return Promise.resolve(country==='ES'?new Response('',{status:404}):
          Response.json({version:'old',stamp:'other',records:{FR:{0:7}}}))
      }
      return native(url,options)
    }
    const before=queries().length
    type(term)
    press('Enter')
    await results()
    assert(failed)
    assert.equal(js('state.country'),country)
    assert.equal(js('state.entities'),'[["role","Data engineer"]]')
    assert(js('last.matches>0'))
    assert.equal(queries().slice(before).filter(q=>q.has('count')).length,1)
    w.fetch=native
    await open()
  }
  // Ignore a late response from a transport that does not honor cancellation.
  let release,aborted=false
  w.fetch=(url,options)=>{
    if((options?.body?new URLSearchParams(options.body):new URL(url,w.location.origin).searchParams).get('q')==='Data engineer in London'){
      options.signal.addEventListener('abort',()=>{aborted=true})
      return new Promise(resolve=>{release=resolve})
    }
    return native(url,options)
  }
  type('Data engineer in London')
  press('Enter')
  await wait(()=>!!release,'pending decision')
  press('ArrowDown')
  assert(!$('.entitySubmit').hasAttribute('aria-busy'))
  assert.notEqual($('.entitySubmit').textContent,'Searching…')
  assert.notEqual($('.entityStatus').textContent,'Searching…')
  await wait(()=>aborted,'cancel first intent')
  type(words)
  press('Enter')
  await checkMadrid()
  release(new Response(JSON.stringify({matches:99,cards:[]})))
  await delay(50)
  await checkMadrid()
  w.fetch=native
  // Autofill, keyboard suggestions or an IME can submit a native form
  // without the click/input pair that normally opens the rich dialog.
  $('#back').click()
  await wait(()=>!js('selected()'),'native form return')
  hero.value=words
  $('#heroForm').requestSubmit()
  await checkMadrid()
  $('#back').click()
  await wait(()=>!js('selected()'),'second native form')
  // Wait for the search restored by Back, not an earlier caption that
  // was explicitly submitted as unparsed words.
  await wait(()=>js('storyModel.global.entities===state.entities&&roleLabel!==""'),'confirmed title restored')
  $('#roleEntry').value=words
  $('#roleForm').requestSubmit()
  await checkMadrid()
  // The demonstration searches titles, but the next person did not
  // choose that restriction. Sevilla occurs in the location of these jobs.
  $('#reset').click()
  await results()
  $('#back').click()
  await wait(()=>!js('selected()')&&js('storyModel?.example'),'second section demo reset')
  $('#roleEntry').value='enfermería en Sevilla'
  $('#roleForm').requestSubmit()
  await results()
  assert(js('state.q==="enfermería en Sevilla"&&!state.city&&!state.scope&&last.matches>0'))
  // The Spanish alternatives are visible only for a zero. Keep their
  // counts and actions out of the way until a pointer has left the menu.
  await open()
  const startValencia=queries().length
  type('empleos de electricista en Valencia')
  await wait(()=>$('.entityPlan'),'Valencia plan')
  const untouched=$('.entityPlan')
  $('#entityOptions').dispatchEvent(new w.Event('pointermove'))
  await wait(()=>untouched.dataset.count==='0','confirmed zero')
  assert.equal(untouched,$('.entityPlan'))
  assert(!$('.translatedPlan'))
  $('#entityOptions').dispatchEvent(new w.Event('pointerleave'))
  await wait(()=>$('.firstPlan.translatedPlan')?.dataset.count>0,'Spanish title choice')
  assert.equal(queries().slice(startValencia).filter(q=>q.has('count')).length,0)
  assert.match($('.firstPlan').textContent,/Electricista.*Valencia.*Spanish titles/)
  const inValencia=+$('.firstPlan').dataset.count
  press('Enter')
  await wait(()=>$('#panel').open&&$('.entityStatus').textContent==='Choose a search','confirm translation')
  assert.equal($('.firstPlan').getAttribute('aria-selected'),'true')
  press('Enter')
  await results()
  assert.equal(js('last.matches'),inValencia)
  assert(js('state.country==="ES"&&state.city==="2509954"'))
  assert.equal(js('state.entities'),'[["role","Electricista"]]')
  await open()
  // Radius previews contact the origin once for the canonical title.
  // A second count is allowed only after explicit submission. The US city
  // of the same name must not take over while the Spanish role has zero.
  const startNurse=queries().length
  type('nurse within 50 km of Madrid')
  await wait(()=>$('.firstPlan')?.dataset.count==='0','radius zero')
  assert.equal(queries().slice(startNurse).filter(q=>q.has('count')).length,1)
  press('Enter')
  await wait(()=>$('.firstPlan.translatedPlan')?.dataset.count>0,'explicit radius proposal')
  assert.equal(queries().slice(startNurse).filter(q=>q.has('count')).length,2)
  const translated=$('.firstPlan')
  assert.match(translated.textContent,/Enfermera or Enfermero.*Madrid .*50 km.*Spain/)
  assert(!translated.textContent.includes('Enfermería'))
  const aroundMadrid=+translated.dataset.count
  translated.click()
  await results()
  const checked=w.location.href
  function verifyTranslation(){
    assert.equal(js('last.matches'),aroundMadrid)
    assert(js('state.country==="ES"&&state.city==="3117735"&&String(state.radius)==="50"'))
    assert.equal(js('state.entities'),'[["role","Enfermera"],["role","Enfermero"]]')
    assert.equal($('.entityStrip .entityOr').textContent,'or')
    assert(js('last.cards.every(c=>/enfermer[oa]/i.test(c.title))'))
    assert.equal(w.location.href,checked)
  }
  verifyTranslation()
  $(width===430?'#phoneBookmark':'#bookmark').click()
  assert.match($('#panelTitle').textContent,/Search saved/)
  $('#dismiss').click()
  await results()
  await delay(25)
  $('#items .result').click()
  await wait(()=>$('#panel').open&&$('.originalPosting'),'open Spanish title')
  $('#dismiss').click()
  await results()
  await delay(25)
  verifyTranslation()
  // A filter entered directly has no original wording. Show the same
  // explicit substitution and cap all visible recovery actions at two.
  await js('load')({entities:'[["role","Nurse"]]'},true,{tab:'jobs'})
  await results()
  await wait(()=>$('.entityAlternatives .useMeaning'),'empty applied Nurse')
  assert.equal(js('last.matches'),0)
  assert.match($('.entityAlternatives .useMeaning').textContent,/Spanish titles · Enfermera or Enfermero/)
  assert(d.querySelectorAll('.entityAlternatives button').length<=2)
  $('#library').click()
  $('.savedRow button').click()
  await results()
  verifyTranslation()
  console.log('Optional Spanish titles, anchored menu, radius, explicit choice and saved return passed',width)
  // A city typed next to a role is a weaker signal than "in Madrid".
  // Let the user confirm the country and radius before changing results.
  await open()
  const compact='data engineer Madrid 25 km'
  type(compact)
  press('Enter')
  await wait(()=>$('.firstPlan')?.dataset.count>0&&$('.firstPlan')?.getAttribute('aria-selected')==='true','abbreviated radius')
  assert($('#panel').open)
  const plan=$('.firstPlan')
  assert.match(plan.title,/Madrid \+25 km/)
  assert.match(plan.title,/Data engineer/i)
  assert.match(plan.title,/Spain/)
  verifyTranslation() // The previous Madrid search still has its 50 km radius.
  press('Enter')
  await results()
  assert.equal(js('state.country'),'ES')
  assert.equal(js('state.city'),'3117735')
  assert.equal(js('String(state.radius)'),'25')
  assert.equal(js('state.entities'),'[["role","Data engineer"]]')
  assert.equal(js('last.matches'),+plan.dataset.count)
  $('.entityOriginal').click()
  await ready()
  assert.equal($('.entityInput').value,compact)
  $('.keywordChoice').click()
  await results()
  assert.equal(js('state.q'),compact)
  assert.equal(js('last.matches'),0)
  await wait(()=>$('.entityAlternatives .useMeaning'),'recover missing preposition')
  assert.match($('.entityAlternatives .useMeaning').textContent,/Madrid \+25 km/)
  await open()
  type('ventas Madrid')
  press('Enter')
  await results()
  assert(js('state.q==="ventas Madrid"&&!state.city&&last.matches>0'))
  await open()
  type('full stack engineer Sevilla remoto')
  await wait(()=>$('.firstPlan')?.dataset.count>0,'paused shorthand with work mode')
  const remote=$('.firstPlan')
  assert.match(remote.title,/Sevilla/)
  assert.match(remote.title,/Remote/)
  remote.click()
  await results()
  assert(js('state.country==="ES"&&state.city==="2510911"&&state.remote==="1"'))
  assert.equal(js('last.matches'),+remote.dataset.count)
  assert(js('last.cards.every(c=>/full/i.test(c.title)&&/stack/i.test(c.title)&&/engineer/i.test(c.title))'))
  console.log('Missing preposition, radius, explicit confirmation, positive literal and remote passed',width)
  assert.deepEqual(errors,[])
  console.log('Enter, native form, duplicate key, CTA, original, positive literal, ambiguity, failed shard and late response passed',width)
}
