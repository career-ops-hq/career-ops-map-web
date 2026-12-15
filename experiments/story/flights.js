'use strict'
// Simplify the unit-sphere coordinates, never the lon/lat used for hit tests.
// Orthographic projection is a rotation followed by a scale and a projection
// onto a plane. The 3D error times the current radius bounds the screen error.
function storyOutline(points,tolerance){
  if(points.length<24)return points
  const end=points.length-3,keep=new Uint8Array(points.length/3)
  keep[0]=keep[end/3]=1
  const stack=[0,end]
  let count=2
  while(stack.length){
    const b=stack.pop(),a=stack.pop()
    const x=points[a],y=points[a+1],z=points[a+2]
    const dx=points[b]-x,dy=points[b+1]-y,dz=points[b+2]-z
    const length=dx*dx+dy*dy+dz*dz
    let best=-1,error=tolerance*tolerance
    for(let i=a+3;i<b;i+=3){
      const u=points[i]-x,v=points[i+1]-y,w=points[i+2]-z
      const t=length?Math.max(0,Math.min(1,(u*dx+v*dy+w*dz)/length)):0
      const d=(u-t*dx)**2+(v-t*dy)**2+(w-t*dz)**2
      if(d>error){best=i;error=d}
    }
    if(best<0)continue
    keep[best/3]=1;count++
    stack.push(a,best,best,b)
  }
  // Don't collapse small islands or allocate almost identical copies.
  if(count<4||count*3>=points.length*.9)return points
  const result=new Float64Array(count*3)
  for(let i=0,k=0;i<points.length;i+=3){
    if(!keep[i/3])continue
    result[k++]=points[i];result[k++]=points[i+1];result[k++]=points[i+2]
  }
  return result
}

const prepareStoryFlight=(()=>{
  const outlines=new WeakMap(),patterns=new WeakMap()
  let source
  // Build simplified coastline levels incrementally. A frame can always use the
  // source ring if its cheaper level is still pending.
  function prepare(rings){
    source=rings
    let index=0
    function slice(deadline){
      if(source!==rings)return
      const until=performance.now()+Math.min(2,deadline?.timeRemaining()??2)
      do{
        const ring=rings[index++]
        if(ring.xyz.length>=24)outlines.set(ring,storyOutline(ring.xyz,.001))
      }while(index<rings.length&&performance.now()<until)
      if(index<rings.length)schedule()
    }
    function schedule(){
      if(window.requestIdleCallback)requestIdleCallback(slice,{timeout:120})
      else setTimeout(slice,10)
    }
    schedule()
  }
  function coastline(ring,radius){
    return radius<=700?(outlines.get(ring)||ring.xyz):ring.xyz
  }
  // Reuse a prepared dot tile while the camera remains on the same pattern scale.
  // Avoid allocating a separate pattern for each country.
  function dotPattern(ctx,gap){
    const cached=patterns.get(ctx)
    if(cached?.gap===gap)return cached.pattern
    const stamp=document.createElement('canvas')
    stamp.width=stamp.height=gap
    const paint=stamp.getContext('2d')
    paint.fillStyle='#ffcb7542'
    paint.fillRect(0,0,1.3,1.3)
    const pattern=ctx.createPattern(stamp,'repeat')
    patterns.set(ctx,{gap,pattern})
    return pattern
  }
  return (frame,scene)=>{
    if(selected())return
    if(shapes?.length&&shapes!==source)prepare(shapes)
    if(scene<=1||scene>=4)return
    frame.dotPattern=dotPattern
    if(scene!==2&&scene!==3)frame.coastline=coastline
  }
})()
