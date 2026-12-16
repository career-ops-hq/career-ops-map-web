// Run via experiments/story/check.mjs with ENTITIES=1 JOURNEY=1 --in-process.
// Use the actual DOM and search handler. The timer here only measures this
// scripted path, not how long someone needs to read a result or decide.
import assert from 'node:assert/strict'
import {setTimeout as delay} from 'node:timers/promises'

export async function checkJourney({w,d,$,js,wait,layout,events,type,press,ready,results,errors}){
  const calls=()=>events.filter(s=>s.includes('/api/map?')).map(s=>new URL(s,w.location.origin).searchParams)
  const open=async()=>{
    $('#find input').click()
    await ready()
    $('.entityClear').click()
  }
  const metrics=[]
  w.addEventListener('map:metric',e=>metrics.push(e.detail))
  const start=performance.now()
  $('#heroForm input').click()
  await ready()
  const phrase='ingeniero de datos en Madrid'
  for(const text of ['ingen','ingeniero de','ingeniero de datos en',phrase])type(text)
  assert.equal(calls().length,0,'typing burst')
  await wait(()=>$('.firstPlan')?.dataset.count>0,'Spanish interpretation and count')
  const proposal=$('.firstPlan'),expected=+proposal.dataset.count
  assert.match(proposal.textContent,/Data engineer · Madrid/)
  assert.match(proposal.textContent,/Spain/)
  assert(proposal.querySelector('.countryFlag'))
  assert($('.keywordChoice').textContent.includes(phrase))
  assert.equal(calls().length,1,'only the literal preview needs a dynamic request')
  assert.equal(events.filter(x=>x.endsWith('-role-counts.json')).length,1)
  assert.equal($('.entitySubmit').textContent,'Show '+expected+' jobs →')
  const first=performance.now()
  proposal.click()
  await results()
  assert.equal(js('state.city'),'3117735')
  assert.equal(js('state.country'),'ES')
  assert.equal(js('last.matches'),expected)
  assert.equal(js('state.entities'),'[["role","Data engineer"]]')
  assert.equal(js('state.q'),'')
  assert($('.entityOriginal'))
  const card=$('#items .result')
  assert(card)
  card.click()
  await wait(()=>$('#panel.jobPanel')?.open,'first job')
  const title=$('#panelTitle').textContent
  assert.equal(title,js('last.cards[0].title'))
  assert($('#contents a[href^="https://"]'))
  console.log('Scripted first job',w.innerWidth,expected,'jobs,',title,Math.round(first-start),'ms to count,',
    Math.round(performance.now()-start),'ms to detail,',calls().length,'origin requests')
  $('#dismiss').click()
  await results()
  $('.entityOriginal').click()
  await ready()
  assert.equal($('.entityInput').value,phrase)
  assert.equal(d.querySelectorAll('.entityRail .entityChip').length,0)
  // Submit immediately, without waiting for any suggestion or preview.
  press('Enter')
  await results()
  assert.equal(js('state.q'),phrase)
  assert.equal(js('last.matches'),0)
  await wait(()=>$('.useMeaning'),'empty search recovery')
  assert.match($('.useMeaning').textContent,new RegExp(expected+' jobs'))
  assert(d.querySelectorAll('.entityAlternatives button').length<=2)
  $('.useMeaning').click()
  await results()
  assert.equal(js('last.matches'),expected)
  await open()
  type('PM en Madrid')
  await wait(()=>$('.firstPlan')?.dataset.count,'two PM readings')
  const options=[...d.querySelectorAll('.entityPlan')].filter(row=>row.textContent.includes('Spain'))
  assert.equal(options.length,2)
  assert(options.some(row=>row.textContent.includes('Product manager')))
  assert(options.some(row=>row.textContent.includes('Project manager')))
  options.find(row=>row.textContent.includes('Product manager')).click()
  await results()
  assert.equal(js('state.entities'),'[["role","Product manager"]]')
  await open()
  // The result of a late shard request belongs to this input even if it
  // arrives while the pointer is over the literal search option.
  type('Nurse in Manchester')
  const box=$('#entityOptions'),literal=$('.keywordChoice')
  box.dispatchEvent(new w.Event('pointermove'))
  await wait(()=>box.getAttribute('aria-busy')==='false'&&$('.entityStatus').textContent!=='Free text'&&
    $('.entityStatus').textContent!=='Searching…','preview with a stationary pointer')
  assert.equal(literal,$('.keywordChoice'))
  box.dispatchEvent(new w.Event('pointerleave'))
  await wait(()=>$('.firstPlan')?.dataset.count!=null,'offer remains accessible after hover')
  type('enfermería en Sevilla')
  await wait(()=>$('.jobChoice')&&$('.firstPlan')?.dataset.count!=null,'local wording')
  assert.equal($('.entityOption'),$('.keywordChoice'))
  assert.equal(+$('.firstPlan').dataset.count,0)
  press('Enter')
  await results()
  assert.equal(js('state.q'),'enfermería en Sevilla')
  assert(js('last.matches')>0)
  await open()
  type('ingeniera de datos en remoto desde España')
  await wait(()=>$('.firstPlan')?.dataset.count,'eligibility')
  $('.firstPlan').click()
  await results()
  assert(js('state.from==="ES"&&!state.country&&!state.remote&&last.matches>0'))
  assert(js('mapPath(state,last,view)').includes('from=ES'))
  await open()
  for(const term of ['C++','C#','F#','.NET']){
    type(term)
    await wait(()=>$('.jobChoice'),'literal '+term)
    assert(!$('.entityOption .countryFlag'))
    assert.equal($('.entityInput').value,term)
  }
  // An option under the keyboard cursor keeps its identity on a late count.
  type('Data engineer in London')
  await wait(()=>$('.firstPlan'),'London locations')
  press('ArrowDown')
  const id=$('.entityInput').getAttribute('aria-activedescendant'),before=d.getElementById(id)
  await wait(()=>$('.firstPlan')?.dataset.count,'count while navigating')
  assert.equal(d.getElementById(id),before)
  assert.equal(before.getAttribute('aria-selected'),'true')
  assert.equal($('.entityInput').getAttribute('aria-activedescendant'),id)
  const london=[...d.querySelectorAll('.entityPlan')]
  assert(london.some(el=>el.textContent.includes('United Kingdom')))
  assert(london.some(el=>el.textContent.includes('Canada')))
  assert(london.every(el=>Number.isSafeInteger(Number(el.dataset.count))))
  type(phrase)
  await wait(()=>$('.firstPlan')?.dataset.count==expected,'warm suggestion')
  const width=w.innerWidth,height=w.innerHeight
  // Keyboard-sized viewports also approximate the CSS pixel area at 200% zoom.
  for(const [a,b] of [[320,258],[320,480],[375,633],[390,664],[430,724],[820,1180],[390,350],[720,450],
    [844,215],[844,320],[1024,768],[1280,600],[1440,900],[width,height]]){
    w.innerWidth=a;w.innerHeight=b
    w.dispatchEvent(new w.Event('resize'))
    // Search tracks visualViewport through a single scheduled update.
    await new Promise(resolve=>w.requestAnimationFrame(resolve))
    const {get}=layout(a,b,b>=650&&a<500?{top:47,bottom:34}:{})
    for(const key of ['entityInput','entitySubmit','firstPlan','entityPlanCount','entityCustomize']){
      const [x,y,wide,tall]=get(key)||[]
      assert(x>=-1&&x+wide<=a+1&&y>=0&&y+tall<=b+1,`${key} at ${a}×${b} ${get(key)}`)
    }
    const [x,y,c,h]=get('firstPlan'),[left,top,wide,tall]=get('entityList')
    assert(x>=left-1&&x+c<=left+wide+1&&y+h<=top+tall+1,'Primary interpretation clipped at '+a+'×'+b+' '+[x,y,c,h]+' in '+[left,top,wide,tall])
  }
  // Drop a late count, including a transport that ignores cancellation.
  const native=w.fetch
  let complete,aborted=false
  w.fetch=(url,options)=>{
    const params=options?.body?new URLSearchParams(options.body):new URL(url,w.location.origin).searchParams
    if(params.get('count')==='1'&&params.get('city')==='3128760'){
      options.signal.addEventListener('abort',()=>{aborted=true})
      return new Promise(resolve=>{complete=resolve})
    }
    return native(url,options)
  }
  type('product manager en Barcelona esta semana')
  await wait(()=>!!complete,'delayed proposal count')
  type(phrase)
  await wait(()=>aborted&&$('.firstPlan')?.dataset.count==expected,'stale count cancelled')
  complete(new Response(JSON.stringify({matches:999999})))
  await delay(65)
  assert.equal(+$('.firstPlan').dataset.count,expected)
  w.fetch=native
  assert(metrics.some(m=>m.event==='interpretation_recovery_offered'))
  assert(metrics.some(m=>m.event==='empty_recovery_selected'))
  assert(metrics.every(m=>!JSON.stringify(m).includes('Madrid')))
  assert.deepEqual(errors,[])
  console.log('Bilingual intent, original words, recovery, technical literals, ambiguity, keyboard and stale counts OK')
}
