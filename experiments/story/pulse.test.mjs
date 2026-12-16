// Exercise the actual chapter and capture the browser's animation inputs.
// These tests inspect timing and geometry without a wall-clock dependency.
import assert from 'node:assert/strict'
import {readFileSync as read} from 'node:fs'
import test from 'node:test'
import {JSDOM} from 'jsdom'

const source=read(new URL('./pulse.js',import.meta.url),'utf8')
const html=read(new URL('../../public/index.html',import.meta.url),'utf8')
const section=html.match(/<section id="shared"[\s\S]*?<\/section>/)[0]

function fixture(t,phone=false){
  const dom=new JSDOM(section,{runScripts:'outside-only'})
  t.after(()=>dom.window.close())
  const w=dom.window,d=w.document
  const $=selector=>d.querySelector(selector)
  const shots=[],locations=[]
  const bounds=phone?{x:215,y:203,radius:178}:{x:956,y:450,radius:390}
  Object.defineProperty(d,'hidden',{value:false})
  Object.assign(w,{
    innerWidth:phone?430:1440,innerHeight:phone?724:900,app:d.body,$,
    atlas:{bounds:()=>bounds},dialog:{open:false},selected:()=>false,
    node:(tag,text,className='')=>Object.assign(d.createElement(tag),{textContent:text,className}),
    blend:(a,b,t)=>a+(b-a)*t,
    clamp:x=>Math.max(0,Math.min(1,x)),
    ease:x=>w.clamp(x)**2*(3-2*w.clamp(x))
  })
  const words=[...d.querySelectorAll('#shared h2 span')]
  for(const [i,el] of words.entries()){
    const x=(phone?48:120)+(i<4?i:i-4)*(phone?70:115)
    const y=(phone?356:240)+(i<4?0:74)
    el.getBoundingClientRect=()=>({left:x-30,top:y-20,width:60,height:40})
    locations.push(Math.hypot(x-bounds.x,y-bounds.y))
  }
  w.HTMLElement.prototype.animate=function(keys,options){
    const shot={el:this,keys,options,cancel(){this.cancelled=true}}
    shots.push(shot)
    return shot
  }
  const illuminate=w.eval(source+'\ncreateSharePulse()')
  const fire=(spark,active)=>illuminate(spark,active,bounds)
  return {w,$,shots,words,bounds,locations,fire}
}

for(const phone of [false,true])test('one wave reaches each word from the actual globe on '+(phone?'mobile':'desktop'),t=>{
  const {w,$,shots,words,bounds,locations,fire}=fixture(t,phone)
  const title=$('#shared h2').textContent
  assert.equal(title,'We all search alone. What if we all share?')
  fire(2.54,true)
  const front=$('.shareFront'),rim=$('.shareCorona')
  const r=parseFloat($('.sharePulse').style.getPropertyValue('--diameter'))/2
  const radius=k=>Number(k.transform.match(/scale[(]([0-9.]+)[)]/)[1])*r*.84
  assert(radius(front.style)<bounds.radius*.88)
  fire(2.72,true)
  const contact=front.style.transform,stored=Number(rim.style.opacity)
  assert(Math.abs(radius(front.style)-bounds.radius)<.001)
  assert(stored>0&&stored<1)
  fire(2.77,true)
  assert.equal(front.style.transform,contact)
  assert(Number(rim.style.opacity)>stored)
  assert.equal(shots.length,0)
  fire(2.78,true)
  fire(2.8,true)
  assert.equal(shots.length,words.length+3)
  assert.equal($('.sharePulse').getAttribute('aria-hidden'),'true')
  const [wave,trail]=shots
  assert.equal(wave.el,front)
  assert.equal(trail.el,rim)
  assert.equal(trail.keys.at(-1).opacity,0)
  // CSSOM rounds the persisted scale, while animate() keeps full precision.
  assert(Math.abs(radius(wave.keys[0])-radius(front.style))<.001)
  assert(wave.options.duration<=600)
  const center=contact.match(/translate3d[(]([^p]+)px,([^p]+)px/)
  assert.equal(+center[1]+r,bounds.x)
  assert.equal(+center[2]+r,bounds.y)
  const end=radius(wave.keys.at(-1))
  assert(end>Math.hypot(Math.max(bounds.x,w.innerWidth-bounds.x),Math.max(bounds.y,w.innerHeight-bounds.y)))
  assert.equal(wave.keys.at(-1).opacity,0)
  for(const [i,word] of words.entries()){
    const sway=shots.find(a=>a.el===word)
    const time=sway.options.delay/wave.options.duration
    const index=wave.keys.findIndex((k,i)=>i>0&&k.offset>=time)
    const a=wave.keys[index-1],b=wave.keys[index]
    const contact=radius(a)+(radius(b)-radius(a))*(time-a.offset)/(b.offset-a.offset)
    assert(Math.abs(contact-Math.max(locations[i],bounds.radius))<1)
    assert.equal(sway.keys[0].transform,sway.keys.at(-1).transform)
    const [,x,y]=sway.keys[1].transform.match(/translate\(([^p]+)px,([^p]+)px\)/)
    assert(Math.hypot(+x,+y)<=2.601)
  }
  const finish=shots.find(a=>a.onfinish)
  finish.onfinish()
  assert(!$('.sharePulse'))
  assert($('#shared.shareLit .shareGold'))
  assert.equal($('#shared h2').textContent,title)
  fire(2.8,true)
  assert(!$('.sharePulse'),'Remaining on the chapter must not retrigger the pulse')
  fire(0,false)
  assert(!$('#shared.shareLit'))
  fire(2.8,true)
  assert($('.sharePulse'))
  w.dispatchEvent(new w.Event('resize'))
  assert(!$('.sharePulse')&&shots.every(a=>a.cancelled))
})

test('static gold survives pause, early departure and unsupported animations',t=>{
  const {fire,w,$,shots}=fixture(t)
  fire(2.8,false)
  fire(2.8,true)
  assert($('#shared.shareLit .shareGold'))
  assert.equal(shots.length,0)
  fire(0,false)
  fire(2.8,true)
  assert($('.sharePulse'))
  fire(2.8,false)
  assert(!$('.sharePulse')&&shots.every(a=>a.cancelled))
  assert($('#shared.shareLit .shareGold'))
  fire(0,false)
  delete w.HTMLElement.prototype.animate
  fire(2.8,true)
  assert(!$('.sharePulse')&&$('#shared.shareLit .shareGold'))
})

test('the lit dots keep advancing across the shrinking globe up to the exact rim',t=>{
  const {w}=fixture(t)
  const front=w.eval(source+'\nsharingFront')
  for(const zoom of [4,10,16]){
    let prior=0
    for(let i=0;i<=150;i++){
      const spark=2.22+.5*i/150
      const rest=390,radius=rest*zoom**(1-w.ease((spark-1.99)/.73))
      const wave=front(spark,{radius,neighborhood:{globeRadius:rest}})
      const screen=radius*Math.sin(2*Math.asin(wave.chord/2))
      assert(Math.abs(screen-wave.radius)<.001)
      assert(screen>=prior&&screen<=rest+.001)
      if(spark>=2.54)assert.equal(wave.center,1)
      prior=screen
    }
    assert(Math.abs(prior-390)<.001)
  }
})

test('interruption during the charge prevents a late flash',t=>{
  const {fire,w,$,shots}=fixture(t)
  fire(2.66,true)
  assert($('.shareFront'))
  w.dispatchEvent(new w.Event('pagehide'))
  fire(2.73,true)
  fire(2.8,true)
  assert(!$('.sharePulse')&&$('#shared.shareLit'))
  assert.equal(shots.length,0)
  fire(0,false)
  fire(2.8,true)
  assert($('.sharePulse'))
})

test('wave reveals the nearest contributors first, followed by the count and invitation',t=>{
  const {w,$,shots,fire}=fixture(t)
  const crew=w.document.createElement('div')
  crew.className='builders'
  crew.innerHTML='<a class="portrait"></a><a class="portrait"></a><a class="portrait"></a><button class="meetPeople"></button>'
  $('#boardCount').before(crew)
  const faces=[...crew.querySelectorAll('a')]
  // One hidden face and two visible faces. The globe is to their right.
  faces.forEach((face,i)=>face.getBoundingClientRect=()=>({left:110+44*i,top:460,width:i===2?0:44,height:44}))
  fire(1.4,true)
  assert($('#shared.awaitShare'))
  fire(2.78,true)
  assert(!$('#shared.awaitShare'))
  const sequence=[faces[1],faces[0],$('.meetPeople'),$('#boardCount'),$('#shared [data-add-board]')]
  const times=sequence.map(el=>shots.find(a=>a.el===el).options.delay)
  assert(times.every((ms,i)=>!i||ms>times[i-1]))
  assert(!shots.some(a=>a.el===faces[2]))
  assert.deepEqual([...crew.querySelectorAll('a')],faces)
  fire(0,false)
  assert(shots.every(a=>a.cancelled))
  fire(1.5,false)
  assert(!$('#shared.awaitShare'))
})
