import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync as read} from 'node:fs'
import {runInNewContext} from 'node:vm'
import {createCanvas} from '@napi-rs/canvas'
import {landRings} from '../locations.mjs'

// Exercise both projections with the real geometry and actual raster output.
const files=['world','earth','cities'].map(name=>read('public/'+name+'.js','utf8'))
const {insideRing,traceGlobeRing,cityShapes,marketForRing,paintMarketArea,globeProjection,worldViewport}=
  runInNewContext(files.join('\n;')+'\n;({insideRing,traceGlobeRing,cityShapes,marketForRing,paintMarketArea,globeProjection,worldViewport})')
const land=await cityShapes(landRings)
const size=840,r=400,c=size/2
function surface(code,lon,lat,flat=false){
  const g=createCanvas(size,size).getContext('2d')
  const world=flat&&worldViewport(size,size,{x:lon,y:lat,z:3})
  const project=world||globeProjection(lon,lat,r,c,c)
  const parts=land.filter(s=>marketForRing(s)===code)
  paintMarketArea(g,parts,project,world,r,c,c,1)
  const alpha=(x,y)=>g.getImageData(Math.round(x),Math.round(y),1,1).data[3]
  return {alpha,at:(x,y)=>alpha(...project.at(x,y)),pixels:()=>g.getImageData(0,0,size,size).data}
}

for(const flat of [false,true])test('US ink follows the country and excludes Canada, Mexico and the ocean on the '+(flat?'flat map':'globe'),()=>{
  const {at}=surface('US',-94,38,flat)
  assert(at(-104.99,39.74)>30,'Denver')
  assert(at(-87.63,41.88)>0,'Chicago')
  assert.equal(at(-113.49,53.55),0,'Edmonton')
  assert.equal(at(-99.13,19.43),0,'Mexico City')
  assert.equal(at(-134,37),0,'Pacific')
})
test('overseas markets light up independently',()=>{
  const mainland=surface('FR',-14,32)
  const guyana=surface('GF',-14,32)
  assert(mainland.at(2,47)>0)
  assert.equal(mainland.at(-53,4),0)
  assert.equal(guyana.at(2,47),0)
  assert(guyana.at(-53,4)>0)
  for(const code of ['GP','MQ','RE','YT'])assert(land.some(s=>marketForRing(s)===code),code)
})
test('the far side and the exterior of the horizon stay transparent',()=>{
  const mexico=surface('MX',80,-20)
  assert(mexico.pixels().every(channel=>!channel))
  const edge=surface('US',-2,12)
  const pixels=edge.pixels()
  let lit=0
  for(let i=3;i<pixels.length;i+=4){
    if(!pixels[i])continue
    lit++
    const x=(i>>2)%size,y=Math.floor((i>>2)/size)
    assert(Math.hypot(x-c,y-c)<r+2,'leaked across horizon')
    assert(x<c*.64,'a crossing left a chord across the globe')
  }
  assert(lit>100)
})

// Compare original and culled paths, including polygons whose visible fill
// contains the whole viewport while every edge of the polygon is off screen.
test('an off-screen coastline run preserves the visible fill and stroke',()=>{
  const width=520,height=370
  for(const [lon,lat,r] of [[-3.7,40.4,3300],[-123,49,1850],[179,-16,550],[58,-71,2400]]){
    const x=width*.6,y=height*.55,project=globeProjection(lon,lat,r,x,y)
    function paint(clip){
      const ctx=createCanvas(width,height).getContext('2d')
      let lines=0
      const pen={moveTo:(...p)=>ctx.moveTo(...p),arc:(...p)=>ctx.arc(...p),
        closePath:()=>ctx.closePath(),lineTo:(...p)=>{lines++;ctx.lineTo(...p)}}
      ctx.beginPath()
      for(const s of land)traceGlobeRing(pen,project,s.xyz,r,x,y,clip)
      ctx.fillStyle='#ffae37'
      ctx.fill()
      ctx.strokeStyle='#ffda9480'
      ctx.stroke()
      return {pixels:ctx.getImageData(0,0,width,height).data,lines}
    }
    const before=paint()
    const after=paint({left:-x-8,right:width-x+8,top:-y-8,bottom:height-y+8})
    assert(before.pixels.every((value,i)=>value===after.pixels[i]),'land moved at '+lon+', '+lat)
    assert(after.lines<before.lines/2,'expected fewer drawing commands')
  }
})

test('indexed coastlines agree with a full edge scan, including vertices and degree boundaries',()=>{
  function reference(p,x,y){
    let inside=false
    for(let i=0,j=p.length-2;i<p.length;j=i,i+=2){
      if((p[i+1]>y)!==(p[j+1]>y)&&x<p[i]+(y-p[i+1])*(p[j]-p[i])/(p[j+1]-p[i+1]))inside=!inside
    }
    return inside
  }
  for(const {xy,code} of land){
    const sample=(x,y)=>assert.equal(insideRing(xy,x,y),reference(xy,x,y),code+' '+x+','+y)
    const stride=2*Math.ceil(xy.length/20)
    for(let i=0;i<xy.length;i+=stride){
      const x=xy[i],y=xy[i+1],band=Math.floor(y/1000)*1000
      sample(x,y)
      sample(x+.001,y-.001)
      sample(x-.001,y+.001)
      sample(x,band)
      sample(x,band-.001)
      sample(x,band+.001)
    }
  }
})
