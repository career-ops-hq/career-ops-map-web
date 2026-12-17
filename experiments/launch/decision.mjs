// Run against the same edition as the story. Record outbound intent but
// never navigate to an employer, social network, GitHub or external agent.
import assert from 'node:assert/strict'
import {setTimeout as delay} from 'node:timers/promises'

export async function checkDecision({w,d,$,js,wait,layout,type,ready,results,errors}){
  let clipboard=''
  const metrics=[]
  w.addEventListener('map:metric',e=>metrics.push(e.detail))
  Object.defineProperty(w.navigator,'clipboard',{value:{writeText:async text=>{clipboard=text}},configurable:true})
  const width=w.innerWidth,height=w.innerHeight
  const screen=width===430?'mobile':'desktop'
  const own=()=>metrics.filter(e=>e.event.startsWith('first_own_job'))
  const checkChoice=async n=>{
    await wait(()=>d.querySelectorAll('.pickJob[aria-pressed=true]').length===n,'Selections '+n)
  }
  const clear=async()=>{
    $('.reviewSelection').click()
    if(d.querySelectorAll('.chosenJobs li').length===1){
      assert(!$('.clearSelection'))
      assert($('.addAnother'))
      $('.removeChosen').click()
    }else{
      const ask=w.confirm
      w.confirm=()=>false
      $('.clearSelection').click()
      assert(js('shortlist.active'))
      w.confirm=()=>true
      $('.clearSelection').click()
      w.confirm=ask
    }
    await results()
    assert.equal(w.localStorage.getItem(js('selectionKey')),null)
    assert(!$('.pickBar')&&$('.pickJob'))
    assert($('#selectionButton').hidden)
  }
  const close=async()=>{
    $('#dismiss').click()
    await results()
    await delay(25)
  }
  const jump=async query=>{
    $(js('selected()')?'#find input':'#heroForm input').click()
    await ready()
    $('.entityClear').click()
    type(query)
    await wait(()=>$('.firstPlan')?.dataset.count>0,'count '+query)
    $('.firstPlan').click()
    await results()
  }
  assert(js('Object.keys(counters).some(k=>k.startsWith("visit_first_landing"))'))
  await js('explore(storyModel.global,"jobs")')
  assert(!js('ownSearch'),'automatic sample')
  $('#items .result').click()
  assert.equal(own().length,0)
  await close()
  assert(!js('device.recent'))
  await jump('ingeniero de datos en Madrid')
  const originalCount=js('last.matches')
  assert(originalCount>=10)
  const initialURL=w.location.href
  const saveButton=width===430?$('#phoneBookmark'):$('#bookmark')
  saveButton.click()
  assert.match($('#panelTitle').textContent,/Search saved/)
  await close()
  assert(js('device.saved.length===1&&device.saved[0].count===last.matches'))
  const chosen=js('last.cards.slice(0,3)')
  const first=$('#items .result')
  first.focus()
  first.click()
  assert.equal(own().length,1)
  assert.equal(own()[0].event,'first_own_job_within_60s_first_landing_'+screen)
  assert.equal($('.originalPosting').href,chosen[0].url)
  assert($('.stamp').textContent.includes('First seen on the map'))
  assert(chosen[0].firstSeen)
  $('.originalPosting').addEventListener('click',e=>e.preventDefault())
  $('.originalPosting').click()
  assert(metrics.some(e=>e.event==='original_posting_intent'))
  assert.equal($('.postingActions').children.length,2)
  $('.addToComparison').click()
  assert.equal($('.postingActions').children.length,2)
  assert.equal($('.addToComparison').getAttribute('aria-haspopup'),'dialog')
  assert.equal($('.addToComparison .shortlistCount').textContent,'1')
  $('.addToComparison').click()
  assert($('#panel.shortlistPanel').open)
  assert.equal(d.querySelectorAll('dialog[open]').length,1)
  assert.equal(d.querySelectorAll('.chosenJobs li').length,1)
  assert($('.copyComparison'))
  $('#panelBack').click()
  assert($('#panel.jobPanel').open)
  assert(!$('#panel.shortlistPanel'))
  assert.equal($('.addToComparison .shortlistCount').textContent,'1')
  $('.addToComparison').click()
  $('.addAnother').click()
  await results()
  await checkChoice(1)
  assert.equal(w.location.href,initialURL)
  const choices=()=>[...d.querySelectorAll('.pickRow:not(:has(.result[hidden])) .pickJob')]
  await wait(()=>d.activeElement===choices()[1],'focus first available comparison')
  if(screen==='mobile')assert.equal(js('sheetState()'),'list')
  choices()[1].click()
  await checkChoice(2)
  $('.reviewSelection').click()
  assert.equal(d.querySelectorAll('.chosenJobs li').length,2)
  $('.copyComparison').click()
  await wait(()=>!!clipboard,'copy comparison')
  assert.equal($('.comparisonText pre').textContent,clipboard)
  const jobs=JSON.parse(clipboard.slice(clipboard.indexOf('[\n')))
  assert.equal(jobs.length,2)
  jobs.forEach((job,i)=>{
    assert.equal(job.url,chosen[i].url)
    assert.deepEqual(Object.keys(job),['url'])
    // Reuse the vector arrow so iOS never inserts a blue emoji in the title.
    const link=d.querySelectorAll('.chosenLink')[i]
    assert.equal(link.textContent,chosen[i].title)
    assert(link.querySelector('use[href="#out"]'))
  })
  assert.match(clipboard,/1 to 5/)
  assert.match(clipboard,/Pending in data\/pipeline\.md/)
  assert(!clipboard.includes('Madrid, Spain'))
  assert.equal(JSON.parse(w.localStorage.getItem(js('selectionKey'))).jobs.length,2)
  assert.equal(w.location.href,initialURL)
  assert($('.selectedGlobe'))
  assert(!w.localStorage.getItem('career-ops.map.v1').includes(chosen[0].url))
  for(const [a,b] of [[320,480],[390,664],[430,724],[844,390],[820,1180],[1440,900],[width,height]]){
    const {get}=layout(a,b)
    for(const id of ['panel','chosenLink','removeChosen','copyComparison','dismiss']){
      const rect=get(id)
      assert(rect&&rect[2]>0&&rect[0]>=-1&&rect[0]+rect[2]<=a+1,'Clipped '+id+' at '+a+'×'+b+' '+rect)
    }
  }
  await close()
  // A page turn and a new market keep the original links without exporting filters.
  $('#next').click()
  await results()
  assert(js('state.offset===10'))
  assert.equal($('.reviewSelection').textContent,'Review →')
  await jump('product manager en Barcelona')
  const third=js('last.cards[0]')
  choices()[0].click()
  await checkChoice(1)
  assert(choices().slice(1).every(b=>!b.disabled))
  assert.equal($('.pickLabel').textContent,'3 shortlisted')
  assert.match($('.copySelected').getAttribute('aria-label'),/3 job links/)
  $('.copySelected').click()
  await wait(()=>clipboard.includes(third.url),'direct shortlist handoff')
  const directCopy=clipboard
  assert(!$('#panel').open)
  assert.equal(w.location.hash.includes('job='),false)
  clipboard=''
  $('.reviewSelection').click()
  assert.equal(d.querySelectorAll('.chosenJobs li').length,3)
  $('.copyComparison').click()
  await wait(()=>clipboard.includes(third.url),'third URL')
  assert.equal(clipboard,directCopy)
  const after=JSON.parse(clipboard.slice(clipboard.indexOf('[\n')))
  assert.deepEqual(after.slice(0,2),jobs)
  assert.equal(after[2].url,third.url)
  assert.deepEqual(Object.keys(after[2]),['url'])
  const caption=$('.placeCaption').textContent
  $('.placeNext').click()
  assert.notEqual($('.placeCaption').textContent,caption)
  $('.placePrev').click()
  assert.equal($('.placeCaption').textContent,caption)
  $('.placeZoom').click()
  $('.locatePick').click()
  assert($('.chosenJobs .inPlace'))
  $('.removeChosen').click()
  assert.equal(d.querySelectorAll('.chosenJobs li').length,2)
  await close()
  await clear()
  $('#library').click()
  $('.savedRow button').click()
  await results()
  assert.equal(js('last.matches'),originalCount)
  assert.equal(w.location.href,initialURL)
  $('#items .result').click()
  assert.equal($('.originalPosting').href,chosen[0].url)
  $('#contents .primary').click()
  const original=clipboard
  $('#contents .copy').click()
  // The fake clipboard sees the write before the browser promise resolves.
  await wait(()=>clipboard!==original&&$('.copyEvaluation').textContent==='Copied ✓','single job handoff')
  assert.match(clipboard,/Use career-ops 2\.0/)
  assert.equal(JSON.parse(clipboard.slice(clipboard.indexOf('\n')+1)).url,chosen[0].url)
  $('.promptPreview').open=true
  $('.evaluationSetup').click()
  assert.equal($('#setupLocalTab').getAttribute('aria-selected'),'true')
  assert.equal($('.setupHandoff .copy code').textContent,clipboard)
  assert.equal($('.setupScore').textContent,'— / 5')
  assert.equal(d.querySelectorAll('dialog[open]').length,1)
  $('#panelBack').click()
  assert($('.promptPreview').open)
  assert.equal(d.activeElement,$('.evaluationSetup'))
  $('#panelBack').click()
  assert.equal(d.activeElement,$('.evaluateJob'))
  assert.equal(own().length,1)
  await close()
  // The unplaced, single posting can be opened from map-only. Ordinary
  // dismissal stays on the map. Only an explicit comparison edits filters.
  await jump('Banco Santander teletrabajo')
  if(js('last.matches===1&&!last.countries.length')){
    if(screen==='mobile')js('setSheet("map")')
    $('#mapExplanation button').click()
    await close()
    if(screen==='mobile')assert.equal(js('sheetState()'),'map')
    $('#mapExplanation button').click()
    await wait(()=>$('#panel.jobPanel')?.open,'single job from map')
    $('.addToComparison').click()
    $('.addToComparison.isShortlisted').click()
    assert(!$('.selectedGlobe'))
    assert($('.copyComparison'))
    assert.match($('.comparePrivacy').textContent,/no mapped location/)
    $('.addAnother').click()
    await wait(()=>$('#panel.entityDialog')?.open,'history closed the posting before editing')
    await ready()
    if($('.refineQuery')?.getAttribute('aria-pressed')==='false')$('.refineQuery').click()
    assert($('.entityRail').textContent.includes('Banco Santander'))
    assert($('.entityRail').textContent.includes('Remote'))
    assert(js('shortlist.active'))
    if(screen==='mobile')assert.equal(js('sheetState()'),'list')
    await close()
    await clear()
  }
  // Clearing saved searches updates both the toolbar and the phone action.
  $('#library').click()
  const consent=w.confirm
  w.confirm=()=>true
  ;[...d.querySelectorAll('#contents button')].find(b=>b.textContent==='Clear searches and location').click()
  w.confirm=consent
  await results()
  assert(js('!device.saved.length&&!device.recent'))
  assert.equal($('#bookmark').textContent,'Save')
  if($('#phoneBookmark'))assert.equal($('#phoneBookmark').textContent,'Save this search')
  // Follow-up reads and blocked storage must not leak the selected job details.
  Object.defineProperty(w,'localStorage',{configurable:true,get(){throw Error('blocked')}})
  await jump('Data engineer in London')
  $('#bookmark').click()
  assert.match($('#panelTitle').textContent,/this tab/)
  assert.match($('#contents').textContent,/lost on reload/)
  assert(!$('#contents .idea')||$('#contents .idea').hidden)
  await close()
  choices()[0].click()
  $('.reviewSelection').click()
  assert.match($('.comparePrivacy').textContent,/only in this tab/)
  await close()
  assert(metrics.every(e=>Object.keys(e).join()==='event'&&/^[a-z0-9_]+$/.test(e.event)))
  assert.deepEqual(errors,[])
  console.log('Verified',screen,'bookmarks, saved return, multiple markets, map review, handoff and unavailable storage')
}
