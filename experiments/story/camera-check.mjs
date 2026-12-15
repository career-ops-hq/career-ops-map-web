// Exercise the rendered hand-off, not just the projection functions. This
// checks frame geometry, storage of the world pose and interrupted returns.
// It makes no claims about browser animation rates.
import assert from 'node:assert/strict'
import {setTimeout as delay} from 'node:timers/promises'

export async function checkCamera({w,$,js,wait,desktop,media,errors}){
  const atlas=js('atlas'),regional=js('regional'),api=js('load')
  const near=(a,b)=>assert(Math.abs(a-b)<.00001,a+' != '+b)
  const check=(a,b)=>{for(const k of ['x','y','z'])near(a[k],b[k])}
  const chapter=js('currentChapter')
  const where=w.scrollY
  const samples=[],step=[]
  const animations=[]
  for(const selector of ['#globeCanvas','#cityCanvas','.planet','.planetTools','#explorer']){
    $(selector).animate=(frames,timing)=>{
      animations.push({selector,frames,timing})
      return {cancel(){},finished:Promise.resolve()}
    }
  }
  const busy=()=>$('#explorer').getAttribute('aria-busy')==='true'
  const follow=atlas.follow,compose=atlas.compose
  atlas.follow=(...args)=>{
    const [x,y,z,opacity]=args
    samples.push({x,y,z,opacity})
    follow(...args)
  }
  atlas.compose=(...args)=>{
    const frame=compose(...args)
    if(args[4])step.push({x:frame.x,y:frame.y,u:args[4].u})
    return frame
  }
  for(const canvas of [$('#globeCanvas'),$('#cityCanvas')]){
    canvas.getBoundingClientRect=()=>({
      left:js('selected()')&&desktop?516:0,top:js('selected()')?78:0,
      width:canvas.clientWidth,height:canvas.clientHeight
    })
  }
  // matchMedia produces separate handles for the page and the map. A real
  // system setting affects all of them at the same time.
  for(const item of media)if(item.query.includes('reduced-motion'))Object.defineProperty(item,'matches',{value:false})
  js('toggle(false)')
  const toMap=async()=>{
    await js("explore({...storyModel.global},'jobs',true)")
    await wait(()=>js('selected()')&&!busy()&&$('.regional').hidden,'world ready')
    atlas.syncFrame()
    await delay(110)
  }
  await toMap()
  assert(animations.some(a=>a.selector==='#explorer'))
  if(!desktop){
    const canvas=$('#globeCanvas')
    const end=js('worldCamera')(canvas.clientWidth,canvas.clientHeight,atlas.worldPose())
    const first=atlas.flatCamera()
    assert(animations.some(a=>a.selector==='.planet'))
    assert(Math.abs(first.z-end.z)>.0001,'projection zoom has not finished yet')
    await delay(630)
    check(atlas.flatCamera(),end)
  }
  if(!desktop)atlas.restoreWorld({x:-10.4,y:41.5,z:3.6})
  else atlas.pose({x:-10.4,y:41.5,z:1.55})
  await delay(140)
  const world=atlas.worldPose()
  const origin=desktop?atlas.snapshot():atlas.flatCamera()
  const startSamples=samples.length
  await api({country:'ES'},true,{tab:'jobs'})
  await wait(()=>samples.length>startSamples+2,'paint the start of the country approach')
  const first=samples[startSamples]
  check(first,origin)
  await wait(()=>samples.at(-1).opacity>.998,'show country')
  await delay(850)
  const country=regional.snapshot()
  const approach=samples.slice(startSamples)
  assert(approach.filter(s=>s.opacity>.001&&s.opacity<.999).length>1)
  for(const [i,s] of approach.entries())if(i>0)assert(s.opacity+.0001>=approach[i-1].opacity)
  assert(country.z>origin.z)
  const start=samples.length
  await api({city:'3128760'},true,{tab:'jobs'})
  await wait(()=>samples.length>start+2,'city starts')
  await delay(800)
  const city=regional.snapshot()
  assert(city.z>country.z,'a closer view of Barcelona')
  assert(samples.slice(start).every(s=>s.opacity>.99))
  await api({city:''},true,{tab:'jobs'})
  await delay(720)
  check(regional.snapshot(),country)
  await api({country:''},true,{tab:'jobs'})
  await wait(()=>$('.regional').hidden,'return to the world')
  if(!desktop){
    assert.deepEqual(atlas.worldPose(),world)
    check(samples.at(-1),origin)
  }
  await api({country:'ES',city:'3128760'},true,{tab:'jobs'})
  await wait(()=>!$('.regional').hidden&&samples.at(-1).opacity>.99,'city ready')
  await delay(1100)
  const last=regional.snapshot(),rect=regional.bounds()
  samples.length=0
  $('#back').click()
  assert(js('!!storyFlight'))
  await wait(()=>step.length>1,'camera hand-off starts')
  near(step[0].u,0)
  near(step[0].x,rect.x);near(step[0].y,rect.y)
  assert(samples.some(s=>Math.abs(s.x-last.x)<.001&&Math.abs(s.y-last.y)<.001),'start the return over the selected city')
  await wait(()=>!js('storyFlight'),'camera settles')
  assert(step.every((p,i)=>!i||p.u>=step[i-1].u))
  assert.equal(w.scrollY,where)
  assert.equal(js('currentChapter'),chapter)
  assert.equal($('.regional').hidden,chapter!==2&&chapter!==3)
  // Re-entering while a return is moving must cancel the old interpolation.
  await toMap()
  $('#back').click()
  assert(js('!!storyFlight'))
  await toMap()
  assert(!js('storyFlight'))
  if(!desktop){
    // Interrupt the animated projection with a pinch. A stale easing tick
    // must not take control again once the fingers have lifted.
    const canvas=$('#globeCanvas'),visible=atlas.flatCamera()
    atlas.zoom(1.12,canvas.clientWidth/2,canvas.clientHeight/2)
    const gesture=atlas.flatCamera()
    assert(gesture.z>visible.z,'zoom starts at the displayed camera')
    await delay(610)
    check(atlas.flatCamera(),gesture)
  }
  js('toggle(true)')
  $('#back').click()
  assert(!js('storyFlight')&&!js('selected()'))
  assert.deepEqual(errors,[])
  console.log('World, Spain, Barcelona, reverse, story and interruption',w.innerWidth,chapter,
    {country:country.z.toFixed(2),city:city.z.toFixed(2),samples:step.length})
}
