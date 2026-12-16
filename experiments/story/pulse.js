'use strict'
// One wave travels from the first shared job through the land dots,
// pools at the horizon, then crosses the rest of the viewport.
const rimContact=2.72,releaseSpark=2.78
function sharingFront(spark,frame){
  // The camera is still pulling back. Make the visible radius grow
  // monotonically and recover the corresponding chord on the unit sphere
  // for the Earth renderer. Orthographic projection gives rho = r sin(theta).
  const rest=frame.neighborhood?.globeRadius??frame.radius
  const progress=clamp((spark-2.22)/(rimContact-2.22))
  const radius=rest*Math.sin(progress*Math.PI/2)
  const angle=Math.asin(clamp(radius/frame.radius))
  return {
    radius,rest,center:ease((spark-2.32)/.22),
    chord:2*Math.sin(angle/2)+.18*ease((spark-rimContact)/.04)
  }
}

// Distance covered at each fraction of the outbound flash. Release
// quickly, then soften the propagation as the wave leaves the screen.
const discharge=[[0,0,1],[.09,.185,1],[.26,.46,.91],[.52,.766,.69],[.78,.945,.32],[1,1,0]]
function pulseArrival(distance){
  for(let i=1;i<discharge.length;i++){
    const [time,to]=discharge[i]
    if(distance>to)continue
    const [before,from]=discharge[i-1]
    return blend(before,time,clamp((distance-from)/(to-from)))
  }
  return 1
}

function createSharePulse(){
  const section=$('#shared')
  const words=Array.from(section.querySelectorAll('h2 span'))
  const gold=section.querySelector('.shareGold')
  let lit=false,layer,animations=[],charge,interrupted=false
  function clear(){
    if(!layer)return
    for(const animation of animations){
      animation.onfinish=null
      animation.cancel()
    }
    animations=[]
    layer.remove()
    layer=charge=null
    document.removeEventListener('visibilitychange',interrupt)
    removeEventListener('pagehide',interrupt)
    removeEventListener('resize',interrupt)
  }
  function interrupt(){
    if(layer){interrupted=true;clear()}
  }
  function begin(frame,front){
    const bounds=atlas.bounds()
    if(!bounds?.radius)return
    // Only read layout once. During the pullback the frame already supplies
    // the local centre and true projected radius on every story tick.
    const copy=section.querySelector('h2').getBoundingClientRect()
    const scale=bounds.radius/frame.radius
    const x=bounds.x-frame.x*scale,y=bounds.y-frame.y*scale
    const size=Math.round(Math.max(420,Math.min(1100,2*front.rest*scale/.84)))
    const crest=.84*size/2
    layer=node('div','','sharePulse')
    layer.setAttribute('aria-hidden','true')
    const ring=node('div','','shareFront'),rim=node('div','','shareCorona')
    layer.style.setProperty('--diameter',size+'px')
    layer.style.setProperty('--title-start',copy.top+'px')
    layer.style.setProperty('--title-end',copy.bottom+'px')
    layer.append(rim,ring)
    charge={x,y,scale,ring,rim,transform:(cx,cy,r)=>
      'translate3d('+(cx-size/2)+'px,'+(cy-size/2)+'px,0) scale('+r/crest+')'}
    app.append(layer)
    document.addEventListener('visibilitychange',interrupt)
    addEventListener('pagehide',interrupt)
    addEventListener('resize',interrupt)
  }
  function release(x,y,radius){
    const {ring,rim,transform}=charge
    const W=innerWidth,H=innerHeight
    const far=Math.hypot(Math.max(x,W-x),Math.max(y,H-y))
    const end=Math.max(radius+1,far*1.14)
    const duration=W<600?510:590
    const boxes=words.map(word=>word.getBoundingClientRect())
    // Read the visible portraits only at release. The crest reaches the
    // rightmost person first on a wide screen and spreads from the middle
    // on a phone. Keep contribution order and keyboard order unchanged.
    const crew=Array.from(section.querySelectorAll('.builders .portrait'),el=>{
      const r=el.getBoundingClientRect()
      const d=Math.hypot(r.left+r.width/2-x,r.top+r.height/2-y)
      return r.width&&r.height?{el,d}:null
    }).filter(Boolean).sort((a,b)=>a.d-b.d)
    const label=section.querySelector('.meetPeople')
    // The expanding crest starts at exactly the last projected position.
    // Leave some warmth on the limb while the faster crest moves away.
    const wave=ring.animate(discharge.map(([offset,t,opacity])=>({
      offset,opacity,transform:transform(x,y,blend(radius,end,t))
    })),{duration,fill:'forwards'})
    const trail=rim.animate([{opacity:1},{opacity:.56,offset:.21},{opacity:0}],
      {duration:460,fill:'forwards'})
    animations.push(wave,trail)
    let last=wave,finish=duration
    for(const [index,word] of words.entries()){
      const rect=boxes[index]
      const dx=rect.left+rect.width/2-x,dy=rect.top+rect.height/2-y
      const d=Math.max(1,Math.hypot(dx,dy))
      // Text overlapping the lower limb on a phone responds at release.
      // All other words respond as the moving front reaches their centre.
      const delay=duration*pulseArrival((d-radius)/(end-radius))
      const reach=Math.min(2.6,Math.max(1.35,rect.height*.046))
      const move=t=>'translate('+dx*reach*t/d+'px,'+dy*reach*t/d+'px) rotate('+dx*reach*t*.13/d+'deg)'
      const sway=word.animate([
        {transform:move(0),offset:0,easing:'ease-out'},
        {transform:move(1),offset:.19,easing:'ease-in-out'},
        {transform:move(-.33),offset:.56,easing:'ease-out'},
        {transform:move(0),offset:1}
      ],{delay,duration:360})
      animations.push(sway)
      if(delay+360>finish){last=sway;finish=delay+360}
      if(word===gold){
        const highlight=word.animate([
          {color:'#ffda9d',textShadow:'none'},
          {color:'#fff6cd',textShadow:'0 0 .12em #fff0ab, 0 0 .58em #ffae38',offset:.19},
          {}
        ],{delay,duration:640,fill:'backwards'})
        animations.push(highlight)
        if(delay+640>finish){last=highlight;finish=delay+640}
      }
    }
    if(label&&!section.matches(':focus-within')){
      // A small gap makes individual faces legible even when the wave
      // reaches several at once. Reserve their final layout throughout.
      let at=-80
      const reveal=(el,delay,portrait=false)=>{
        if(!el)return
        const duration=portrait?450:360
        const frames=portrait?[
          {opacity:0,visibility:'hidden',transform:'scale(.72)'},
          {opacity:1,visibility:'visible',transform:'scale(1.09)',offset:.57},
          {opacity:1,visibility:'visible',transform:'scale(1)'}
        ]:[{opacity:0,visibility:'hidden'},{opacity:1,visibility:'visible'}]
        const effect=el.animate(frames,{delay,duration,easing:'ease-out',fill:'backwards'})
        animations.push(effect)
        if(delay+duration>finish){last=effect;finish=delay+duration}
      }
      for(const {el,d} of crew){
        at=Math.max(at+80,duration*pulseArrival((d-radius)/(end-radius)))
        reveal(el,at,true)
      }
      reveal(label,at+200)
      reveal(section.querySelector('#boardCount'),at+590)
      reveal(section.querySelector('[data-add-board]'),at+770)
      reveal(section.querySelector('.storyBridge'),at+840)
    }
    last.onfinish=clear
  }
  return (spark,active,frame)=>{
    // On a direct skip, manual control or reduced motion the actions are
    // available immediately. Never make a link depend on a timer firing.
    const waiting=!!spark&&spark<releaseSpark&&active&&!interrupted&&!lit
    section.classList.toggle('awaitShare',!!waiting)
    if(!spark||spark<=1){
      clear()
      interrupted=false
      if(lit){lit=false;section.classList.remove('shareLit')}
      return
    }
    if(!layer&&(lit||spark<2.54))return
    const play=active&&!interrupted&&!document.hidden&&!dialog.open&&!selected()
    if(!play)interrupt()
    if(lit)return
    if(play&&frame?.radius>0&&typeof gold?.animate==='function'){
      const front=sharingFront(spark,frame)
      if(!charge)begin(frame,front)
      if(charge){
        const {x,y,scale,ring,rim,transform}=charge
        const cx=x+frame.x*scale,cy=y+frame.y*scale
        ring.style.transform=transform(cx,cy,front.radius*scale)
        ring.style.opacity=ease((spark-2.54)/.24)
        rim.style.transform=transform(cx,cy,frame.radius*scale)
        rim.style.opacity=ease((spark-2.66)/.12)
        if(spark>=releaseSpark)release(cx,cy,front.radius*scale)
      }
    }
    if(spark<releaseSpark)return
    lit=true
    section.classList.add('shareLit')
  }
}
