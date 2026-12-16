// Check interactive job tiles against the projected globe. Use the same data and hit
// areas as the story so the text, card and destination stay connected.
import assert from 'node:assert/strict'
import {setTimeout as delay} from 'node:timers/promises'
import {writeFileSync} from 'node:fs'

export async function checkOpening({w,d,$,js,wait,layout,errors,desktop,canvases,out}){
  if(process.env.TEMPO)return checkTempo({w,$,js,wait,errors})
  const {total,boards}=js('full.meta')
  const count=js('postingCount(full.meta.total,true)')
  assert.equal($('#metrics strong').textContent,count)
  assert(!$('#metrics').textContent.includes('NaN'))
  assert.equal($('#metrics span:nth-child(2)').textContent,boards.toLocaleString('en-US')+' job boards')
  assert.equal($('#jobVolume').textContent,(total<1e6?total.toLocaleString('en-US'):count.slice(0,-1)+' million')+' job postings ·')
  const cards=()=>[...d.querySelectorAll('.orbitJob:not([hidden])')]
  const deck=js('openingJobs')
  assert(deck.length>10)
  assert(new Set(deck.map(c=>c.locations[0].country)).size>5)
  assert.equal(new Set(deck.map(c=>c.company)).size,deck.length)
  for(const c of deck){
    assert.equal(c.locations.length,1)
    assert(c.title.length<=40&&c.org&&!c.availability)
    assert.match(c.logo,/^\/map-assets\/.+-logo.webp$/)
    assert.equal((await w.fetch(c.logo)).status,200)
    if(c.thumb){
      assert.match(c.thumb,/^\/map-assets\/[a-f0-9]+-orbit\.webp$/)
      assert.equal((await w.fetch(c.thumb)).status,200)
    }
  }
  for(const el of cards()){
    const job=deck.find(c=>String(c.id)===el.dataset.posting)
    assert.equal(el.querySelector('img').getAttribute('src'),job.thumb||job.logo)
  }
  const lon=()=>js('atlas.snapshot().x')
  const original=lon()
  console.log('Initial tiles',cards().map(e=>[e.textContent,e.style.transform]),'camera',original)
  assert.equal(cards().length,desktop?3:1)
  await delay(110)
  assert.equal(lon(),original)
  const width=desktop?1440:430,height=desktop?900:724
  for(const name of ['#globeCanvas','.planet>.scenery'])
    writeFileSync(out+'orbit-'+width+(name.startsWith('#')?'-lines':'-surface')+'.png',canvases.get($(name)).toBuffer('image/png'))
  const boxes=layout(width,height)
  const hero=boxes.get('hero')
  const tile=boxes.get('orbitJob')
  assert(tile&&tile[2]<=width)
  console.log('Layout',hero,tile)
  js('Object.defineProperty(motion,"matches",{value:false})')
  $('#pauseMap').click()
  await wait(()=>lon()!==original,'auto rotation')
  const initialIDs=cards().map(e=>e.dataset.posting)
  const moving=lon()
  // Allow the next rotation of real tiles to arrive. Stable first paint alone would
  // miss jobs projected behind the Earth later in the loop.
  await delay(9100)
  assert(lon()>moving+1,'Rotation must continue beyond the entrance')
  await wait(()=>cards().some(e=>!initialIDs.includes(e.dataset.posting)&&Number(e.style.opacity)>.6),'Expired tiles should rotate out')
  const first=cards()[0]
  if(desktop){
    const enter=new w.Event('pointerenter')
    Object.defineProperty(enter,'pointerType',{value:'mouse'})
    first.dispatchEvent(enter)
  }else first.querySelector('button').click()
  assert.equal(first.querySelector('button').getAttribute('aria-expanded'),'true')
  // The planet discards gaps above 250 ms, for instance when the tab is
  // suspended. Wait for 650 ms of actual orbit time before checking that
  // the camera is exactly still. A timeout alone can race a late frame.
  const tick=()=>new Promise(resolve=>w.requestAnimationFrame(resolve))
  let previous=await tick(),activeMs=0
  for(let n=0;activeMs<650;n++){
    assert(n<180,'The orbit did not receive enough animation frames')
    const now=await tick()
    if(now-previous<=250)activeMs+=now-previous
    previous=now
  }
  const stopped=lon()
  for(let frame=0;frame<6;frame++){
    await tick()
    assert.equal(lon(),stopped,'The camera moved while inspecting a job')
  }
  first.querySelector('.orbitActions button').click()
  await wait(()=>$('#panel').open,'open posting')
  assert.equal($('#panelTitle').textContent,first.querySelector('bdi').textContent)
  $('#panel').close()
  const steps=[]
  const follow=()=>steps.push(w.scrollY)
  w.addEventListener('scroll',follow)
  first.querySelector('.orbitActions button:last-child').click()
  // A wide iPad uses this layout too. Safari may report the *previous*
  // scroll position for one frame, then resize as its toolbar retracts.
  // Neither is a user request to stop travelling.
  await wait(()=>js('wheel?.chapter===1&&wheel.position>5'),'opening trip in progress')
  w.scrollY-=5
  await tick()
  w.dispatchEvent(new w.Event('resize'))
  await wait(()=>js('currentChapter===1&&Math.abs(scrollY-anchors[1])<1')&&$('.orbitJobs').hidden,'transition to profession')
  w.removeEventListener('scroll',follow)
  assert(steps.length>=3&&steps.every((v,i)=>!i||v>=steps[i-1]),'Uninterrupted trip to profession')
  $('#pauseMap').click()
  assert.equal(js('storyModel.global.q'),first.querySelector('bdi').textContent)
  assert(js('storyModel.world.total>0'))
  const source=deck.find(c=>c.id===Number(first.dataset.posting))
  assert.equal(js('storyModel.city?.id'),source.locations[0].id,source.title+' at '+source.company)
  assert.equal(js('storyModel.focus?.id'),source.id)
  await wait(()=>$('.matchRow[aria-pressed=true] .matchTitle')?.textContent===first.querySelector('bdi').textContent,'same featured job')
  js('goToChapter(0)')
  await wait(()=>cards().length,'return to horizon')
  $('.tries button:last-child').click()
  await wait(()=>js("currentChapter===1&&storyModel.global.q==='Nurse'"),'example transition')
  js('goToChapter(0)')
  await wait(()=>cards().length,'return to horizon')
  // Both entry points open the same dialog on the first click, including
  // the discoverability link and the lens outside the text field.
  assert(!$('#heroOptions').hidden)
  $('#heroOptions').click()
  assert($('#panel').open&&$('.entityInput'))
  $('#dismiss').click()
  await delay(15)
  $('#heroForm input').click()
  const input=$('.entityInput')
  input.value='Product designer'
  input.dispatchEvent(new w.Event('input',{bubbles:true}))
  assert(!$('.entityMap').hidden)
  $('.entityMap').click()
  await wait(()=>js("currentChapter===1&&storyModel.global.q==='Product designer'"),'free text transition')
  assert.equal(js('storyModel.global.scope'),'')
  await delay(30)
  $('#roleForm input').click()
  assert.equal($('.entityInput').value,'Product designer')
  $('.entityInput').value='Nurse'
  $('.entityInput').dispatchEvent(new w.Event('input',{bubbles:true}))
  $('#dismiss').click()
  await delay(25)
  assert.equal($('#roleForm input').value,'Product designer','Discard the pending draft')
  $('#roleForm>svg').dispatchEvent(new w.Event('click',{bubbles:true}))
  assert.equal($('.entityInput').value,'Product designer')
  $('.entityInput').value='Data engineer'
  $('.entityInput').dispatchEvent(new w.Event('input',{bubbles:true}))
  $('.entityMap').click()
  await wait(()=>js("currentChapter===1&&storyModel.global.q==='Data engineer'"),'change profession in place')
  assert.equal(js('storyModel.global.scope'),'')
  await delay(25)
  $('#roleForm input').dispatchEvent(new w.KeyboardEvent('keydown',{key:'ArrowDown',bubbles:true}))
  assert($('#panel').open)
  $('.entityInput').value='Product designer'
  $('.entityInput').dispatchEvent(new w.Event('input',{bubbles:true}))
  $('.entityMap').click()
  await wait(()=>js("currentChapter===1&&storyModel.global.q==='Product designer'"),'keyboard search')
  $('#roleJobs').click()
  await wait(()=>js("selected()&&state.q==='Product designer'"),'matching explorer')
  assert.deepEqual(errors,[])
  console.log('Orbit and search passed',width,deck.length,'jobs from this edition')
}

// Feed layout-engine dimensions back into the real projection, including the
// mobile sticky rail. No browser privileges or network service required.
export async function checkGrid({w,d,$,js,layout,measureOpening,sizes}){
  const misses=[]
  const hero=$('.hero')
  const opening=js('atlas.opening')
  const ctx=await import('@napi-rs/canvas').then(m=>m.createCanvas(4,4).getContext('2d'))
  for(const [width,height] of [...sizes,[430,724],[390,664],[375,633],[390,705],[440,850]]){
    const {get}=layout(width,height)
    const [,,cw,ch]=get('globeCanvas')
    const rail=width<1000&&width<=height?get('stage')[3]:0
    const [x,y,a,b]=get('hero')
    Object.defineProperties(hero,{offsetTop:{value:y-rail,configurable:true},offsetHeight:{value:b,configurable:true}})
    js('rail='+rail)
    measureOpening()
    const frame=js('globeFrame')(cw,ch,{story:true,width:rail?cw:Math.round(width*.51),height:ch,top:0},0,0)
    const pose={x:0,y:0}
    opening.compose(pose,0,frame)
    const project=js('globeProjection')(pose.x,pose.y,frame.radius,frame.x,frame.y)
    opening.draw(project,cw,ch,ctx,0)
    const cards=[...d.querySelectorAll('.orbitJob:not([hidden])')]
    const expected=width>=1480?4:width>=1000?3:width>=620?2:1
    if(cards.length!==expected)misses.push([width,height,cards.length,'of',expected,'hero',y+b-rail,'globe',cw,ch])
    const tileWidth=parseFloat($('.orbitJobs').style.getPropertyValue('--tile-width'))
    let right=-1
    for(const card of cards){
      const [left,top]=card.style.transform.match(/[-.\d]+px/g).map(parseFloat)
      assert(left>=right&&left+tileWidth<=cw&&top>=0&&top+56<=ch,'Tile exceeds painted area '+width)
      if(!rail)assert(top>=y+b,'Tile covers search '+width)
      right=left+tileWidth
    }
    assert(x>=0&&x+a<=width+1)
  }
  console.log('Missing tiles',misses)
  assert.deepEqual(misses,[])
  console.log('Responsive horizon and tile lanes passed')
  if(process.env.ORBIT_CYCLES){
    checkCycles({d,$,js,layout,measureOpening,ctx})
    if(process.argv.includes('--in-process')){
      const {search}=await import('../../catalog.mjs')
      const byTitle=q=>search(new URLSearchParams({q,scope:'title'}))
      const deck=js('openingJobs')
      assert.equal(new Set(deck.map(c=>c.title.trim().toLowerCase())).size,deck.length)
      for(const {title} of deck){
        const result=byTitle(title)
        assert(result.total>=250&&result.countries.length>=10,title)
      }
      for(const {title,total,markets} of js('roleChoices')){
        const result=byTitle(title)
        assert.equal(result.total,total,title)
        assert.equal(result.countries.length,markets,title)
      }
      console.log('Verified title reach and profession counts',deck.length,js('roleChoices.length'))
    }
  }
}

// Observe the real scroll callbacks and rendering inputs. A successful arrival
// alone can't tell us whether the middle of the reveal was ever painted.
async function checkTempo({w,$,js,wait,errors}){
  const atlas=js('atlas'),samples=[]
  const lighting=atlas.lighting
  const started=w.performance.now()
  atlas.lighting=(amount,labels,points,place,cue)=>{
    lighting(amount,labels,points,place,cue)
    if(cue){
      const style=$('#opportunity').style
      samples.push({ms:Math.round(w.performance.now()-started),lon:atlas.snapshot().x,labels,n:points.length,
        at:js('sceneAt(scrollY)'),query:+style.getPropertyValue('--query-ink'),question:+style.getPropertyValue('--question-ink'),
        proof:+style.getPropertyValue('--role-ink'),actions:+style.getPropertyValue('--choices-ink'),...cue})
    }
  }
  js('Object.defineProperty(motion,"matches",{value:false});toggle(false)')
  $('#storyNext').click()
  const ink=()=>$('#opportunity').style.getPropertyValue('--role-ink')
  await wait(()=>js('currentChapter')===1&&!ink()&&samples.length,'reveal completion')
  const darkest=samples.reduce((a,b)=>a.surface<b.surface?a:b)
  const wave=samples.filter(s=>s.wave>0&&s.wave<1)
  const finish=samples.find(s=>s.labels)
  console.log('Revelation',samples.length,'frames',darkest,finish,'wave',wave[0]?.ms,wave.at(-1)?.ms)
  assert.equal($('#roleForm').previousElementSibling,$('#roleText'))
  assert.equal($('#roleText').previousElementSibling,$('#opportunity h2'))
  assert.equal($('#roleForm').nextElementSibling,$('#roleIdeas'))
  assert.match($('#roleMode').textContent,/Example/)
  assert.equal($('#roleEntry').value,js('storyModel.global.q'))
  assert($('#roleText').textContent.includes(js('fmt(storyModel.world.total)')))
  assert(js('storyModel.world.cards.some(c=>document.querySelector(".roleProof").textContent.includes(c.company))'))
  const arrival=samples.find(f=>f.at>=.74)
  const word=samples.find(f=>f.at>=.74&&f.question>0)
  const proof=samples.find(f=>f.at>=.74&&f.proof>0)
  const controls=samples.find(f=>f.at>=.74&&f.actions>0)
  console.log('Search in view, first light, headline, proof, countries, actions',
    [arrival,wave[0],word,proof,finish,controls].map(f=>f?.ms))
  assert(darkest.surface>=.39&&darkest.surface<.67&&wave.length>3&&wave[0].n>1)
  assert(wave.every(s=>s.filtered))
  assert(wave.at(-1).ms-wave[0].ms>1000)
  assert(arrival.query>.92&&wave[0].query>.99,'The field should be readable before the lights')
  assert(arrival.ms<wave[0].ms&&wave[0].ms<word.ms&&word.ms<proof.ms&&proof.ms<controls.ms)
  assert(finish.ms>=proof.ms&&finish.ms<controls.ms&&samples.at(-1).ink>.98)
  const first=samples[0],last=samples.at(-1)
  const speed=(last.lon-first.lon)*1000/(last.ms-first.ms)
  console.log('Guided opening and reveal',speed.toFixed(2),'degrees/s')
  assert(speed>1.25&&speed<1.65)
  for(const [i,sample] of samples.entries()){
    if(!i)continue
    assert(sample.lon>=samples[i-1].lon,'The opening must keep turning in one direction')
    const previous=samples.find(p=>p.ms>=sample.ms-400)
    if(sample.ms-previous.ms>280)assert(sample.lon>previous.lon+.24,'No stop during reveal')
  }
  assert.equal($('.planet>.scenery').style.opacity,'')
  // Change the profession without resetting the camera. Check the fade of old
  // results separately from the lighting of the next set.
  assert.equal(js('scrollY'),js('anchors[1]'))
  // Changing roles must retain the camera and illuminated terrain. Record
  // both data layers to catch a premature switch to the next country's dots.
  const pose=atlas.snapshot(),oldWorld=js('globeData'),oldPins=js('shownPulses')
  const frames=[]
  const scenery=$('.planet>.scenery'),terrain=scenery.getContext('2d')
  const clear=terrain.clearRect.bind(terrain)
  let paints=0
  terrain.clearRect=(...args)=>{paints++;clear(...args)}
  atlas.lighting=(amount,labels,points,place,cue)=>{
    lighting(amount,labels,points,place,cue)
    frames.push({cue,points,world:js('globeData'),pose:atlas.snapshot(),opacity:scenery.style.opacity})
  }
  const nurse=[...w.document.querySelectorAll('#roleIdeas .roleStrip button')].find(b=>b.textContent==='Nurse')
  nurse.click()
  const done=()=>frames.some(f=>f.cue?.results!=null)&&!frames.at(-1).cue
  await wait(done,'Nurse results')
  const updated=js('storyModel')
  assert.equal($('#roleMode').textContent,'Job title')
  assert.equal($('#roleEntry').value,'Nurse')
  assert.equal($('#cityRole').textContent,'Nurse')
  assert($('#agentExample').textContent.includes('Nurse'))
  assert($('#agentExample').textContent.includes(updated.city.name))
  assert.equal(updated.global.q,'Nurse')
  assert(updated.pulses.length&&oldPins.length)
  const transition=frames.filter(f=>f.cue)
  assert(transition.some(f=>f.cue.outgoing&&f.cue.results<.5))
  assert(transition.some(f=>!f.cue.outgoing&&f.cue.results<.05))
  assert(transition.some(f=>f.cue.halo<-.32))
  assert(transition.some(f=>f.cue.halo>.82&&f.cue.wave>.6))
  for(const {cue,points,world,pose:camera,opacity} of transition){
    assert.equal(cue.surface,1)
    assert.equal(opacity,'')
    assert.deepEqual(camera,pose)
    assert.equal(world,cue.outgoing?oldWorld:updated.world)
    assert.equal(points,cue.outgoing?oldPins:updated.pulses)
  }
  assert(paints<=4,'Keep terrain cached between changes of result sets')
  console.log('Stable search refresh',transition.length,'frames,',paints,'terrain paints')
  // Interrupt automatic movement with a drag and verify that the pose survives while
  // the chapter remains under manual control.
  const canvas=$('#globeCanvas')
  canvas.dispatchEvent(new w.KeyboardEvent('keydown',{key:'ArrowRight',bubbles:true}))
  await delay(80)
  const rotated=atlas.snapshot()
  assert.notEqual(rotated.x,pose.x)
  frames.length=0
  $('#roleForm input').value='Product designer'
  $('#roleForm').dispatchEvent(new w.Event('submit',{cancelable:true}))
  await wait(()=>frames.some(f=>!f.cue?.outgoing&&f.cue?.wave>.12),'typed search')
  const interrupted=frames.length
  await js("updateStory('NoSuchPostxyz789')")
  await wait(done,'interrupted search')
  const fading=frames.slice(interrupted).find(f=>f.cue?.outgoing)
  assert(fading&&fading.cue.wave<1,'An interrupted wave must not light the rest of the cities')
  assert.equal(js('globeData.total'),0)
  assert.equal(js('shownPulses.length'),0)
  assert.match($('#roleText').textContent,/No matches/)
  assert.equal($('.roleProof'),null)
  assert(frames.every(f=>!(f.cue?.halo>0)),'No flash on zero results')
  assert.deepEqual(atlas.snapshot(),rotated)
  atlas.lighting=lighting
  terrain.clearRect=clear
  $('#resume').click()
  w.scrollTo(0,0)
  await wait(()=>!$('.orbitJobs').hidden,'return to hero')
  w.scrollTo(0,js('anchors[1]*.6'))
  await wait(()=>ink()!=='','manual entry')
  w.scrollTo(0,0)
  await wait(()=>!ink()&&!$('.orbitJobs').hidden,'reverse without a stale overlay')
  const spark=js('sharingPhase')
  assert.equal(spark(4,started),0)
  const descent=[4.3,4.6,4.9].map(s=>spark(s,started))
  assert(descent[0]<descent[1]&&descent[1]<descent[2]&&descent[2]<1)
  const [rest,firstPass,coast,end]=js('[sharingSettleMs,sharingFirstMs,shareCoastMs,sharingDurationMs]')
  assert(rest>=1000&&firstPass>=2100&&end<8000,'Keep the first exchange readable, then gather pace')
  const phases=[0,rest*.9,rest+firstPass,rest+firstPass+1200,rest+coast,end].map(t=>spark(5,started+t))
  assert.equal(phases[0],1)
  assert.equal(phases[1],1)
  assert(phases[2]>1.35&&phases[2]<1.37)
  assert(phases[3]>1.59&&phases[3]<2.12)
  assert(Math.abs(phases[4]-2.54)<.001)
  assert.equal(phases.at(-1),2.8)
  assert.equal(spark(6,started+end+100),2.8)
  assert.equal(spark(4.6,started+end+200),2.8)
  assert.equal(spark(4,started+end+300),0)
  assert.equal(spark(5,started+end+400),1)
  js('toggle(true);goToChapter(1)')
  await wait(()=>js('currentChapter')===1&&!ink(),'paused navigation')
  await js("updateStory('Data engineer',{cc:'ES'})")
  js('goToChapter(4)')
  await wait(()=>js('currentChapter')===4,'agent chapter')
  const city=js('storyModel.city.name')
  const example=$('#agentExample').textContent
  for(const name of [city,'Data engineer','Spain'])assert(example.includes(name),example)
  $('#search [data-agent]').click()
  assert($('#panel').open)
  for(const name of [city,'Data engineer','Spain'])assert($('#contents').textContent.includes(name),name)
  $('#panel').close()
  assert.deepEqual(errors,[])
  console.log('Tempo, reversal, empty state, handoff and pause passed',phases,example)
}

// Advance the real catalogue, projection and card selector two revolutions
// per viewport. Synthetic time lets the test cover the Pacific in seconds.
function checkCycles({d,$,js,layout,measureOpening,ctx}){
  js('Object.defineProperty(motion,"matches",{value:false});toggle(false)')
  const opening=js('atlas.opening'),project=js('globeProjection')
  const camera=js('globeFrame'),hero=$('.hero')
  const jobs=new Map(js('openingJobs').map(c=>[String(c.id),c]))
  // A resize can keep an already-visible card. Carry over its true
  // first appearance instead of starting its cooldown again at the resize.
  const seen=new Map()
  let last=new Set(),angle=0
  for(const [width,height] of [[1440,900],[430,724],[1920,1080],[320,568],[1366,768],[1024,1366]]){
    const {get}=layout(width,height)
    const [,,cw,ch]=get('globeCanvas'),rail=width<1000?get('stage')[3]:0
    const [,y,,h]=get('hero')
    Object.defineProperties(hero,{offsetTop:{value:y-rail,configurable:true},offsetHeight:{value:h,configurable:true}})
    js('rail='+rail)
    measureOpening()
    const frame=camera(cw,ch,{story:true,width:rail?cw:Math.round(width*.51),height:ch,top:0},0,0)
    const unique=new Set(),pacific=new Set()
    let blank=0,longest=0,count=0
    const dt=.2
    const end=angle+720
    while(angle<end){
      const step=opening.advance(dt)
      assert(step>0)
      angle+=step
      const pose={x:0,y:0}
      opening.compose(pose,0,frame)
      opening.draw(project(pose.x,pose.y,frame.radius,frame.x,frame.y),cw,ch,ctx,dt)
      const now=new Set()
      for(const tile of d.querySelectorAll('.orbitJob:not([hidden])')){
        const id=tile.dataset.posting
        assert(!now.has(id))
        now.add(id)
        if(!last.has(id)){
          const gap=angle-(seen.get(id)??-Infinity)
          assert(gap>=359.99,jobs.get(id).company+' repeated after '+gap+' degrees')
          seen.set(id,angle)
          unique.add(id)
          if(pose.x>145&&pose.x<235)pacific.add(id)
          count++
        }
      }
      blank=now.size?0:blank+dt
      longest=Math.max(longest,blank)
      last=now
    }
    console.log('2 turns',width,{count,unique:unique.size,pacific:pacific.size,emptySeconds:longest.toFixed(1)})
    assert(pacific.size>=4&&longest<10)
  }
}
