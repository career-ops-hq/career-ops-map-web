'use strict'
// Miller and the sphere have different east/west and north/south scales.
// Match their local area at the camera centre during the short overlap.
// Guard the poles, where longitude ceases to describe a useful width.
function millerUnit(radius,latitude){
  const rad=Math.PI/180
  const y=Math.min(86,Math.abs(latitude))*rad
  return radius*rad*Math.sqrt(Math.cos(y)*Math.cos(.8*y))
}
function worldCamera(width,height,pose){
  const view=worldViewport(width,height,pose)
  const {x,y}=view.pose
  return {x,y,z:view.unit/millerUnit(globeRadius(width,height),y)}
}
// As the sheet opens, match the patch under the centre of the old globe.
// The target is always the fitted view for the *current* sheet height. A
// close-up of a city must not turn into a long tunnel on a narrow phone.
function unfoldWorld(w,h,pose,radius,u){
  const end=worldCamera(w,h,pose)
  const ratio=Math.max(.65,Math.min(3,radius/(globeRadius(w,h)*end.z)))
  const remaining=1-u*u*(3-2*u)
  const y=end.y+((pose.y??end.y)-end.y)*remaining
  return {x:end.x,y,z:end.z*ratio**remaining,offset:0}
}

// Longitude is periodic. Miller cylindrical keeps meridians parallel and
// has finite values at the poles. The transient projection never changes
// the user's saved world pan, pinch or auto-fit choice.
function worldViewport(width,height,pose,bridge){
  const rad=Math.PI/180
  const wrap=x=>((x%360)+540)%360-180
  const north=y=>Math.asinh(Math.tan(.8*rad*y))/(.8*rad)
  const latitude=y=>Math.atan(Math.sinh(.8*rad*y))/(.8*rad)
  const top=north(85),bottom=north(-62)
  const scale=Math.min(width/360,height/(top-bottom+8))
  // Tall full-map views need a closer initial scale. An explicit zoom or Fit
  // replaces auto framing and keeps the user's choice through resizes.
  const initial=pose.auto?Math.min(3.2,height/(scale*246)):1
  const z=bridge?millerUnit(globeRadius(width,height)*bridge.z,bridge.y)/scale:
    Math.max(1,initial,Math.min(14,pose.z)),unit=scale*z
  const mid=(top+bottom)/2
  // Center the inhabited latitudes on tall screens. Do not pan past the poles.
  const space=height/(2*unit),cap=Math.max(0,north(90)-space)
  const center=v=>Math.max(-cap,Math.min(cap,v))
  const x=wrap(bridge?.x??pose.x)
  const y=bridge?north(bridge.y)+bridge.offset/unit:center(north(pose.y??latitude(mid)))
  const at=(lon,lat)=>[width/2+wrap(lon-x)*unit,height/2+(y-north(lat))*unit,1]
  function inverse(px,py){
    const lon=(px-width/2)/unit,lat=y-(py-height/2)/unit
    if(Math.abs(lon)>180||Math.abs(lat)>north(90))return null
    return [wrap(x+lon),latitude(lat)]
  }
  // Anchor the requested point while zooming, then clamp the camera so the flat map
  // still covers its frame.
  function change(dx,dy,f=1,px=width/2,py=height/2){
    const next=Math.max(1,Math.min(14,z*f)),k=scale*next
    const a=px-width/2,b=py-height/2
    return {x:wrap(x+a/unit-(a+dx)/k),y:latitude(y-b/unit+(b+dy)/k),z:next}
  }
  return {at,inverse,change,unit,north,x,y,z,width,height,pose:{x,y:latitude(y),z}}
}

// The flat map and its hover layer share the same clipping and seam.
function traceWorldRing(g,frame,s){
  const {x,y,width:w,height:h,unit,north}=frame
  const cx=w/2,cy=h/2
  // Cache projected latitudes once per coastline, outside the gesture loop.
  if((s.east-s.west)*unit<.7||(s.north-s.south)*unit<.7)return
  if(cy+(y-north(s.north))*unit>h||cy+(y-north(s.south))*unit<0)return
  if(!s.miller){
    const p=s.miller=new Float64Array(s.xy.length)
    for(let i=0;i<p.length;i+=2){p[i]=s.xy[i]/1000;p[i+1]=north(s.xy[i+1]/1000)}
  }
  const p=s.miller
  let visible=false
  for(const d of [-360,0,360]){
    const offset=cx+(d-x)*unit
    if(offset+s.east*unit<0||offset+s.west*unit>w)continue
    let u=-Infinity,v=-Infinity
    for(let i=0;i<p.length;i+=2){
      const a=offset+p[i]*unit,b=cy+(y-p[i+1])*unit
      if(Math.abs(a-u)+Math.abs(b-v)<.85)continue
      if(u===-Infinity)g.moveTo(a,b);else g.lineTo(a,b)
      u=a;v=b
    }
    g.closePath();visible=true
  }
  return visible
}

// Draw into the caller’s layer. The same projection and longitude wrapping drive the
// inverse used for pointer selection.
function drawWorld(g,frame,shapes,active){
  const {x,y,width:w,height:h,unit,north,at}=frame
  const cx=w/2,cy=h/2
  g.save()
  const wash=g.createRadialGradient(cx,cy,0,cx,cy,Math.hypot(w,h)*.6)
  wash.addColorStop(0,'#1c150c');wash.addColorStop(1,'#090908')
  g.fillStyle=wash;g.fillRect(0,0,w,h)
  g.beginPath();g.rect(cx-180*unit,0,360*unit,h);g.clip()
  g.beginPath()
  const gap=unit>7?5:unit>3?15:30
  for(let n=-180;n<180;n+=gap){
    const [u]=at(n,0)
    g.moveTo(u,0);g.lineTo(u,h)
    if(Math.abs(n)<=90){
      const v=cy+(y-north(n))*unit
      g.moveTo(0,v);g.lineTo(w,v)
    }
  }
  g.strokeStyle='#ffdc9815';g.lineWidth=.8;g.stroke()
  for(const s of shapes||[]){
    g.beginPath()
    if(!traceWorldRing(g,frame,s))continue
    g.fillStyle=s.code===active?'#633e1a':'#292016'
    g.fill();g.lineWidth=.75;g.strokeStyle=s.code===active?'#ffcd79':'#88673d94';g.stroke()
  }
  g.beginPath()
  const radius=Math.min(1.45,.42+unit*.21)
  for(const [lat,lon] of MapEngine.land){
    const [a,b]=at(lon,lat)
    if(a<0||b<0||a>w||b>h)continue
    g.moveTo(a+radius,b);g.arc(a,b,radius,0,Math.PI*2)
  }
  g.fillStyle=shapes?'#dca25567':'#e6b369b0';g.fill()
  g.restore()
}
