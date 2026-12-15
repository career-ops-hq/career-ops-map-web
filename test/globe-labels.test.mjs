// Test the real drawing and picking paths. An idle globe should move the
// marker continuously without rasterising the text again on every frame.
import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync as read} from 'node:fs'
import {runInNewContext} from 'node:vm'
import {createCanvas,loadImage} from '@napi-rs/canvas'

const source=['flags','earth'].map(file=>read(new URL('../public/'+file+'.js',import.meta.url),'utf8')).join('\n;')
const flagSprite=await loadImage(read(new URL('../public/flags.png',import.meta.url)))
const country={code:'TH',name:'Thailand',lat:15.87,lon:101,n:2}

function scene(width,height,ratio,position=1){
  const canvas=createCanvas(width,height)
  let draw,tag,selected
  canvas.clientWidth=width
  canvas.clientHeight=height
  canvas.parentElement={prepend(){}}
  canvas.closest=selector=>selector==='.stage'?canvas.parentElement:null
  canvas.style={}
  canvas.addEventListener=canvas.setPointerCapture=()=>{}
  const observer=class{observe(){}}
  const scope={
    flagSprite,MapEngine:{land:[]},devicePixelRatio:ratio,innerWidth:width,
    requestAnimationFrame:fn=>{draw=fn;return 1},
    ResizeObserver:observer,IntersectionObserver:observer,matchMedia:()=>({matches:false}),
    document:{
      body:{classList:{contains:()=>false}},addEventListener(){},
      createElement:()=>{const el=createCanvas(1,1);el.setAttribute=()=>{};return el}
    }
  }
  scope.window=scope
  const makeEarth=runInNewContext(source+'\n;makeEarth',scope)
  const atlas=makeEarth(canvas,code=>{selected=code})
  const camera=atlas.opening={advance:()=>0,substep:0,draw(){}}
  atlas.compose(0,position)
  const ctx=canvas.getContext('2d')
  const paint=ctx.drawImage.bind(ctx)
  ctx.drawImage=(image,x,y,...args)=>{
    if(image.height<height*ratio)tag={image,x,y,width:args[0]??image.width,height:args[1]??image.height}
    paint(image,x,y,...args)
  }
  return {
    ctx,atlas,project:scope.globeProjection,
    set:n=>atlas.set([{...country,n}],'',false),
    frame:(index,start=67,latitude=22,step=.1)=>{
      tag=null
      // Like the opening, rotate the terrain on alternate frames.
      // Intermediate frames should still update the visible label.
      atlas.pose({x:start+Math.floor(index/2)*step,y:latitude,z:1})
      camera.substep=index%2*step/2
      draw(100+index*1000/60)
      return tag
    },
    click:({width,height,x,y})=>{
      const ev={button:0,pointerId:1,isPrimary:true,offsetX:(x+width/2)/ratio,offsetY:(y+height/2)/ratio}
      canvas.onpointerdown(ev)
      canvas.onpointerup(ev)
      return selected
    }
  }
}

for(const [width,ratio,position] of [[640,1,1],[640,1.25,1],[640,1.75,.89],[430,1.6,1.08]]){
  test('country labels keep their baseline, border and hit area at '+width+'px and '+ratio+'×',()=>{
    const globe=scene(width,300,ratio,position)
    globe.set(2)
    const first=globe.frame(0)
    assert(first)
    assert.equal(first.image.width,first.width*2,'Sample moving tags at double resolution')
    assert.equal(first.image.height,first.height*2)
    let last=first
    for(let i=1;i<=60;i++){
      const tag=globe.frame(i)
      assert(tag)
      assert.equal(tag.image,first.image)
      assert.equal(tag.y,first.y)
      assert(Math.abs(tag.y-Math.round(tag.y))<1e-8)
      const dx=(last.x-tag.x)/ratio
      assert(dx>0&&dx<.14,'Labels should move a fraction of a pixel every display frame')
      last=tag
    }
    assert(last.x<first.x-4)
    assert.equal(globe.click(last),'TH')
    globe.set(12)
    const refreshed=globe.frame(61)
    assert.notEqual(refreshed.image,first.image)
    assert.equal(globe.click(refreshed),'TH')
  })
}

// A city underneath the tag must not shine through it. Check the visible
// pixels, including the text, once the tag has settled.
test('city pulses and halos stay underneath country names and counts',()=>{
  const globe=scene(640,300,1)
  globe.set(788)
  const {x,y,width,height}=globe.frame(0)
  const read=()=>globe.ctx.getImageData(Math.round(x)+8,Math.round(y)+5,width-16,height-10).data
  const prior=read()
  const project=globe.project(67,22,300*.433,320,150)
  const [lon,lat]=project.inverse(x+19,y+15)
  globe.atlas.locations([{lon,lat,n:788}])
  globe.frame(0)
  assert.deepEqual(read(),prior)
})

test('the rendered text retains contrast while travelling between pixels',()=>{
  const globe=scene(640,300,1)
  globe.set(2)
  let last
  const contrast=[]
  for(let i=0;i<60;i++){
    const {x,y,width:tagWidth,height}=globe.frame(i)
    const left=Math.round(x)+7,width=tagWidth-14
    const rgba=globe.ctx.getImageData(left,Math.round(y)+6,width,height-12).data
    let weight=0,moment=0,edges=0
    for(let j=0;j<rgba.length;j+=4){
      const ink=Math.max(0,rgba[j+1]-15)
      weight+=ink
      moment+=ink*(j/4%width)
      // Compare only the lettering. The high-contrast flag would mask
      // blur in a country name sitting halfway between device pixels.
      if(j/4%width>22)edges+=(rgba[j+1]-rgba[j-3])**2
    }
    contrast.push(edges)
    const center=left+moment/weight
    if(i)assert(last-center>.01&&last-center<.19,'Visible text step '+(last-center))
    last=center
  }
  // Track contrast relative to the clearest frame so this also works
  // with the system font fallback in the headless renderer.
  const retained=Math.min(...contrast)/Math.max(...contrast)
  assert(retained>.62,'Text loses too much contrast in motion')
})

// Let a pin travel far enough for the line to reach its vertical limit.
// The tag then needs subpixel movement in both directions.
test('diagonal motion preserves caption contrast on intermediate frames',()=>{
  const globe=scene(640,350,1)
  globe.set(24)
  const contrast=[]
  let last
  for(let i=0;i<115;i++){
    const tag=globe.frame(i,36,48,.4)
    assert(tag)
    if(i>74){
      const dy=tag.y-last.y
      assert(dy>0&&dy<.4,'Continuous vertical drift after the line extends')
      const width=tag.width-38
      const {data}=globe.ctx.getImageData(Math.round(tag.x)+31,Math.round(tag.y)+5,width,tag.height-10)
      let energy=0
      for(let j=width*4+1;j<data.length;j+=4)energy+=(data[j]-data[j-width*4])**2
      contrast.push(energy)
    }
    last=tag
  }
  const retained=Math.min(...contrast)/Math.max(...contrast)
  assert(retained>.55,'Letters should remain readable between rows')
  assert.equal(globe.click(last),'TH')
})
