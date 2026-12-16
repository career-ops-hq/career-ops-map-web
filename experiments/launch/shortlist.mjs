// Real catalog, two layouts, one local selection. Tests never visit a job
// board, start a CLI process or send a selection outside the tab.
import assert from 'node:assert/strict'
import {writeFileSync as write} from 'node:fs'
import {setTimeout as delay} from 'node:timers/promises'
import {sizes as viewports} from '../../viewports.mjs'

export async function checkShortlist({w,d,$,js,wait,layout,desktop,canvases,out,errors}){
  const screen=desktop?'desktop':'mobile',key=js('selectionKey')
  const ready=async()=>{
    await wait(()=>js('selected()')&&!$('#panel').open&&!$('#explorer').hasAttribute('aria-busy')&&$('#items .pickJob'),'jobs available')
    await delay(50)
  }
  const go=async country=>{
    await js('explore')({...js('empty()'),country,q:'Data engineer',scope:'title'},'jobs',true)
    await ready()
  }
  const snapshot=()=>JSON.stringify([w.location.href,js('state'),js('visibleMap().snapshot()'),js('sheetState()')])
  const pick=()=>$('.pickRow:not(.picked) .pickJob').click()
  const checkReview=()=>assert($('#panel.shortlistPanel')?.open)
  const read=()=>JSON.parse(w.localStorage.getItem(key)).jobs
  const dismiss=async()=>{
    $('#dismiss').click()
    await ready()
    assert(!$('#panel.shortlistPanel'))
  }
  const image=async id=>{
    const canvas=$('.selectedGlobe')
    await delay(90)
    const mirror=canvases.get(canvas)
    assert(mirror)
    const png=mirror.toBuffer('image/png')
    assert(png.length>1200,'painted selection map')
    if(process.env.SELECTION_SHOTS)write(out+screen+'-'+id+'.png',png)
    return png
  }
  await go('ES')
  assert.equal(w.localStorage.getItem(key),null)
  assert.equal($('#selectionButton').hidden,true)
  const first=js('last.cards[0]')
  pick()
  assert.equal(read()[0].url,first.url)
  assert.equal($('#moreMap').dataset.shortlist,'1')
  assert(!$('#selectionButton').hidden)
  if(!desktop)js('setSheet("map")')
  const original=snapshot()
  if(desktop)$('#selectionButton').click()
  else{
    $('#moreMap').click()
    ;[...d.querySelectorAll('.touchChoices button')].find(el=>el.textContent.includes('My shortlist')).click()
  }
  checkReview()
  assert.equal(d.querySelectorAll('.chosenJobs li').length,1)
  assert.equal($('.chosenLink').href,first.url)
  assert($('.copyComparison'))
  const world=await image('one')
  $('.placeZoom').click()
  await js('cityShapes()')
  const local=await image('local')
  assert(!world.equals(local),'local and worldwide views differ')
  await dismiss()
  assert.equal(snapshot(),original)
  if(!desktop)js('setSheet("list")')
  await go('US')
  pick()
  assert.equal(read().length,2)
  assert.equal(read()[0].url,first.url)
  const second=snapshot()
  $('.reviewSelection').click()
  checkReview()
  const firstCity=$('.placeCaption').textContent
  const before=await image('west')
  $('.placeNext').click()
  assert.notEqual($('.placeCaption').textContent,firstCity)
  const after=await image('east')
  assert(!before.equals(after))
  assert.equal(snapshot(),second)
  const originalWidth=w.innerWidth,originalHeight=w.innerHeight
  const metrics=[]
  const targets=process.env.SELECTION_MATRIX?viewports:[[320,480],[375,667],[390,844],[430,724],[844,390],[820,1180],[1440,900]]
  for(const [width,height] of [...targets,[originalWidth,originalHeight]]){
    const {get}=layout(width,height,{bottom:width===390?34:0})
    const sizes={}
    for(const id of ['panel','chosenLink','removeChosen','copyComparison','dismiss','selectedMap','selectedGlobe','placePrev','placeNext','placeZoom','chosenJobs']){
      const box=get(id)
      assert(box&&box[2]>0&&box[0]>=-1&&box[0]+box[2]<=width+1,'Clipped '+id+' at '+width+'×'+height+' '+box)
      sizes[id]=box
    }
    metrics.push({width,height,sizes})
  }
  write(out+screen+'-review-layout.json',JSON.stringify(metrics,null,2))
  for(const {width,height,sizes} of metrics){
    for(const id of ['copyComparison','removeChosen','placePrev','placeNext','placeZoom','dismiss']){
      const [,y,w,h]=sizes[id]
      assert(w>=44&&h>=44,'Small '+id+' at '+width+'×'+height+' '+sizes[id])
      assert(y>=0&&y+h<=height+1,'Scroll required for '+id+' at '+width+'×'+height+' '+sizes[id])
    }
  }
  await dismiss()
  // A second tab removes one choice. The badge and markers follow without
  // creating a new search, putting job URLs in history or changing filters.
  const backup=w.localStorage.getItem(key)
  const anotherTab=raw=>{
    if(raw===null)w.localStorage.removeItem(key)
    else w.localStorage.setItem(key,raw)
    w.dispatchEvent(new w.StorageEvent('storage',{key,newValue:raw,storageArea:w.localStorage}))
  }
  anotherTab(JSON.stringify({version:1,jobs:[read()[1]]}))
  assert.equal($('#moreMap').dataset.shortlist,'1')
  assert.equal(d.querySelectorAll('.pickJob[aria-pressed=true]').length,1)
  anotherTab(backup)
  assert.equal($('#moreMap').dataset.shortlist,'2')
  $('.reviewSelection').click()
  // Keep the second city in focus during an external insert, an unrelated
  // local removal and a redundant notification from the other tab.
  $('.placeNext').click()
  $('.placeZoom').click()
  const place=$('.placeCaption strong').textContent
  const zoom=$('.placeZoom').getAttribute('aria-pressed')
  const extra={title:'Example',url:'https://example.org/qa',geo:'NZ',locations:[]}
  const incoming=JSON.stringify({version:1,jobs:[extra,...read()]})
  const checkLocation=()=>{
    assert.equal($('.placeCaption strong').textContent,place)
    assert.equal($('.placeZoom').getAttribute('aria-pressed'),zoom)
    assert($('.chosenJobs .inPlace'))
  }
  anotherTab(incoming)
  checkLocation()
  assert.equal(d.querySelectorAll('.chosenJobs li').length,3)
  $('.removeChosen').click()
  checkLocation()
  assert.equal(d.activeElement,$('.removeChosen'))
  w.dispatchEvent(new w.StorageEvent('storage',{key,newValue:incoming,storageArea:w.localStorage}))
  checkLocation()
  assert.equal(d.querySelectorAll('.chosenJobs li').length,2)
  assert(!$('.comparisonText').textContent.includes(extra.url))
  anotherTab(null)
  await ready()
  assert(!js('shortlist.active'))
  assert(!$('.pickBar'))
  assert(!w.location.href.includes(encodeURIComponent(first.url)))
  // Three links can cover eight distinct places. A shared city can match
  // all three, and a country-only posting must never invent a city there.
  const london={id:2643743,name:'London',country:'GB',lat:51.5,lon:-.13}
  const berlin={id:2950159,name:'Berlin',country:'DE',lat:52.52,lon:13.4}
  const dublin={id:2964574,name:'Dublin',country:'IE',lat:53.35,lon:-6.26}
  const jobs=[[london,berlin,dublin],[dublin],[dublin]].map((locations,i)=>({
    url:'https://example.org/position/'+i,company:'Employer '+i,title:'Role '+i,
    geo:i===2?'BG DE ES GB IE PL':'',locations
  }))
  const replaceJobs=jobs=>anotherTab(JSON.stringify({version:1,jobs}))
  const numbers=()=>[...d.querySelectorAll('.chosenJobs .inPlace .jobNumber')].map(e=>Number(e.textContent))
  replaceJobs(jobs)
  $('.reviewSelection').click()
  assert.match($('.chosenSummary').textContent,/3 jobs saved · 8 locations/)
  assert.equal($('.placeCaption small').textContent,'Location 1 of 8 · Job 1')
  assert.deepEqual(numbers(),[1])
  assert.equal($('.moreJobPlaces').textContent,'+5 countries')
  assert.equal($('.chosenJobs li').querySelectorAll('.locatePick').length,3)
  const brief=$('.comparisonText pre').textContent
  assert.deepEqual(JSON.parse(brief.split('\n\n').at(-1)),jobs.map(({url})=>({url})))
  $('.placeNext').click()
  assert.equal($('.placeCaption strong').textContent,'Berlin, DE')
  $('.placeNext').click()
  assert.deepEqual(numbers(),[1,2,3])
  assert.equal($('.placeCaption small').textContent,'Location 3 of 8 · All 3 jobs')
  assert.equal(d.querySelectorAll('.locatePick[aria-current="location"]').length,3)
  $('.moreJobPlaces').click()
  assert.equal(d.querySelectorAll('.otherPlaces .locatePick').length,5)
  $('.otherPlaces .locatePick:nth-child(3)').click()
  assert.equal($('.placeCaption strong').textContent,'Spain · Country only')
  assert.deepEqual(numbers(),[3])
  $('.moreJobPlaces').click()
  assert.equal($('.locatePick[aria-current]').textContent,'Spain')
  assert.equal($('.comparisonText pre').textContent,brief)
  assert.equal($('.copyComparison').textContent,'Copy all 3 jobs for career-ops')
  $('.removeChosen').click()
  assert.deepEqual(numbers(),[2])
  assert.equal($('.placeCaption strong').textContent,'Spain · Country only')
  replaceJobs([jobs[1],{...jobs[0],locations:[]}])
  assert.match($('.comparePrivacy').textContent,/1 job has no mapped location/)
  assert.deepEqual(numbers(),[1])
  assert.equal($('.copyComparison').textContent,'Copy all 2 jobs for career-ops')
  anotherTab(null)
  await ready()
  assert.deepEqual(errors,[])
  console.log('Verified',screen,'review map and list, original links, restore, cross-tab clearing, layouts:',metrics.length)
}
