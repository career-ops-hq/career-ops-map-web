// The searchers are an illustration. Use real geography when available,
// with a schematic fallback on the standalone page.
function neighborhoodFrame(frame,w,s,orbit=false,lens=1){
  const dive=ease((s-.24)/.76)
  const widen=ease((s-1.08)/.88)
  const lift=ease((s-1.99)/.73)
  const close=dive*(1-lift)
  if(!close)return frame
  const safe=frame.safe??frame.left
  const width=w-safe,height=frame.bottom-frame.top
  const reach=Math.max(width,height)*(orbit?4.35:3.8)
  const radius=reach*blend(1.53,1,widen)
  // Keep the globe at its regular scale until the local layer is visible.
  // This avoids magnifying the globe's dot grid when visiting a tiny island.
  const zoom=frame.radius*(radius/frame.radius)**close
  const amount=lift>0?ease((close-.52)/.38):ease((close-.38)/.58)
  // Keep the search on the meridian around which the globe will turn.
  // An extra pan from 39.5% of the viewport could oppose the rotation.
  const x=orbit?frame.x:blend(frame.x,safe+width*.395,close)
  return {...frame,x,
    y:blend(frame.y,frame.top+height*.59,close),
    // Keep the focus near the reading area as the radius grows. A linear
    // interpolation of latitude would send it above the viewport mid-flight.
    radius:zoom*lens**ease((close-.7)/.3),pitch:Math.asin((1-close)*Math.sin((frame.pitch||0)*Math.PI/180)*frame.radius/zoom)*180/Math.PI,
    neighborhood:{amount,width,height,reach:reach*lens,globeRadius:frame.radius,
      // Reserve space for the outer neighbours on either side of the pin.
      left:orbit?clamp(((x-safe)/width-.05)/.35):1,
      right:orbit?clamp(((w-x)/width-.05)/.505):1,
      // Each individual arc already eases. A second ease here would rush
      // the middle two exchanges while the first and last barely move.
      scale:zoom/radius*(1.47-.47*widen),share:orbit?clamp((s-1.08)/1.04):ease((s-1.12)/1.08),lift}}
}

// A gently tilted mesh of search areas. Cache its light and dots on the
// existing scenery surface. Only the pulses and moving offers need a clock.
function paintNeighborhood(g,frame,origin,background,layer,paintLand){
  const {width:w,height:h,scale,share,lift,amount}=frame.neighborhood
  const [ox,oy]=origin
  const step=Math.max(9,Math.min(w/33,h/23,36))
  const unit=Math.max(.56,Math.min(1.3,step/23))
  const tau=Math.PI*2
  const soft=(ctx,x,y,r,color)=>{
    const gradient=ctx.createRadialGradient(x,y,0,x,y,r)
    gradient.addColorStop(0,color)
    gradient.addColorStop(1,color.slice(0,7)+'00')
    ctx.fillStyle=gradient;ctx.fillRect(x-r,y-r,2*r,2*r)
  }
  const dot=(ctx,x,y,r,fill)=>{
    ctx.beginPath();ctx.arc(x,y,r,0,tau);ctx.fillStyle=fill;ctx.fill()
  }
  const ring=(ctx,x,y,r,color)=>{
    ctx.strokeStyle=color;ctx.beginPath();ctx.arc(x,y,r,0,tau);ctx.stroke()
  }
  // The first shared result goes north-east. Neighbors pass it on in turn.
  const layout=[[0,0,-1,0],[.32,-.235,0,.26],[.255,.18,0,.46],[-.195,.19,0,.58],
    [.065,-.35,1,.65],[.505,-.045,1,.72],[.48,.29,2,.83],[-.35,.025,3,.94]]
  const hubs=layer?.hubs||layout.map(([u,v,parent,arrival])=>({
    x:ox+u*w*scale*(u<0?frame.neighborhood.left:frame.neighborhood.right),y:oy+v*h*scale,parent,arrival,
    warm:ease((share-arrival+.035)/.115),targets:[]
  }))
  const spread=step*scale
  const radius=spread*4.25
  const {x:left,y:top,width,height}=background
  g.save()
  g.globalAlpha=amount
  g.fillStyle='#080a0f';g.fillRect(left,top,width,height)
  paintLand?.()
  for(const p of hubs){
    g.globalAlpha=amount*(p.visible??1)
    soft(g,p.x,p.y,radius*1.6,p.warm>.5?'#b4611948':'#648ed444')
  }
  // Stagger the rows and reduce their spacing towards the horizon.
  const spacing=Math.max(7,spread)
  const rows=Math.ceil(height/spacing*1.6)+4
  for(let j=-rows;j<=rows;j++){
    const depth=1+.22*Math.tanh(j*spacing/h*2)
    const v=j*spacing*.88*depth
    const first=Math.floor((left-ox-v*.17)/(spacing*depth))-1
    const last=Math.ceil((left+width-ox-v*.17)/(spacing*depth))+1
    for(let i=first;i<=last;i++){
      const u=(i+.5*(j&1))*spacing*depth
      const x=ox+u+v*.17,y=oy+v-u*.105+u*u/(w*6)
      if(x<left-10||x>left+width+10||y<top-10||y>top+height+10)continue
      const seed=Math.abs(Math.sin(i*37.53+j*12.67)*43758.5453)%1
      let nearest=null,d=radius
      for(const p of hubs){
        if(Math.abs(x-p.x)>d||Math.abs(y-p.y)>d)continue
        const dist=Math.hypot(x-p.x,y-p.y)
        if(dist<d){nearest=p;d=dist}
      }
      const wave=ease((lift*1.95+.19*share-Math.hypot(u/w,v/h)-.08)/.23)
      const energy=Math.max((.23+.6*seed)*wave,(1-ease(d/radius))*(nearest?.visible??1))
      const warm=Math.max(wave,nearest?.warm||0)
      const r=spacing*(.12+.053*seed+.037*energy)*depth
      g.globalAlpha=amount*(layer?.area ? .58 : 1)*(.07+.07*seed+.77*energy)
      if(energy>.47)soft(g,x,y,r*3.6,warm>.5?'#ffb44d70':'#b0d1ff65')
      dot(g,x,y,r,warm>.5?(energy>.65?'#fff2c6':'#ffb34e'):(energy>.66?'#eef6ff':'#8cadd6'))
      if(nearest&&d>radius*.37&&d<radius*.83&&seed>.88){
        ring(g,x,y,r*2.15,warm>.5?'#ffdd9b':'#cfe4ff')
        nearest.targets.push([x,y])
      }
    }
  }
  // Place the focus label once per camera change. Animated lights keep
  // using the foreground so the label does not shift when a logo arrives.
  if(layer){
    const [city]=hubs
    const name=city.place.name
    if(name){
      const small=w<540||h<380
      g.font='550 '+(small?12:15)+'px Inter, sans-serif'
      g.textBaseline='middle'
      g.textAlign='center'
      const width=g.measureText(name).width+24
      const height=small?25:32
      const y=city.y+(small?32:44)
      g.globalAlpha=amount*(1-ease((lift+.05)/.43))
      g.beginPath();g.roundRect(city.x-width/2,y-height/2,width,height,height/2)
      g.fillStyle='#080a10de';g.fill()
      g.lineWidth=1;g.strokeStyle=share>.1?'#ffc36586':'#b4d7ff70';g.stroke()
      g.fillStyle=share>.1?'#ffdda0':'#d7eaff'
      g.fillText(name,city.x,y+.5)
    }
  }
  g.restore()
  return (ctx,clock)=>{
    ctx.save()
    const deliveries=[]
    ctx.globalCompositeOperation='lighter'
    ctx.lineWidth=Math.max(.85,1.3*unit)
    for(const [index,p] of hubs.entries()){
      const {x,y,parent,warm,arrival,targets}=p
      const phase=clock*.44+index*.371
      const t=phase%1
      const fade=amount*ease((scale-.12)/.35)*(p.visible??1)
      const color=warm>.5?'#ffbc58':'#b9daff'
      ctx.globalAlpha=fade*(1-t)*.64
      ring(ctx,x,y,(.4+t*2.8)*spread,color)
      ctx.globalAlpha=fade
      soft(ctx,x,y,spread*(1.9+.3*Math.sin(t*tau)),color+'ac')
      dot(ctx,x,y,Math.max(2,spread*.21),'#fff8ea')
      if(layer){
        ctx.globalAlpha=fade*(.85-.4*warm)
        ring(ctx,x,y,Math.max(5,spread*.54),color)
        if(warm>0&&share-arrival<.18){
          const reach=clamp((share-arrival)/.18)
          ctx.globalAlpha=fade*(1-reach)
          ring(ctx,x,y,(.6+reach*2.7)*spread,'#ffe2a2')
        }
      }
      // A local search reaches a single nearby opening at a time.
      if(targets.length&&warm<1){
        const [tx,ty]=targets[Math.floor(phase)%targets.length]
        const f=ease(t*1.65),sx=blend(x,tx,f),sy=blend(y,ty,f)
        ctx.globalAlpha=fade*(1-warm)*Math.sin(t*Math.PI)
        ctx.beginPath();ctx.moveTo(x,y);ctx.lineTo(sx,sy);ctx.strokeStyle='#b8d7ff99';ctx.stroke()
        soft(ctx,sx,sy,10*unit,'#d3eaff')
        ring(ctx,tx,ty,spread*(.24+.19*f),'#d7e8ff')
      }
      if(parent<0||share<=0)continue
      const a=hubs[parent],start=p.departure??a.arrival
      const progress=ease((share-start)/(arrival-start))
      if(!progress)continue
      const arch=Math.min(h*.115,Math.hypot(x-a.x,y-a.y)*.24)
      const point=k=>[blend(a.x,x,k),blend(a.y,y,k)-4*arch*k*(1-k)]
      const [ex,ey]=point(progress)
      ctx.globalAlpha=fade
      ctx.strokeStyle='#ffbf697d'
      ctx.beginPath();ctx.moveTo(a.x,a.y)
      ctx.quadraticCurveTo(blend(a.x,x,progress/2),blend(a.y,y,progress/2)-2*arch*progress,ex,ey);ctx.stroke()
      const flight=progress<1?progress:(clock*.245+1-arrival)%1
      const [sx,sy]=point(flight)
      ctx.globalAlpha=fade*(progress<1?ease((1-progress)*8):ease((share-arrival)/.11)*Math.sin(flight*Math.PI))
      soft(ctx,sx,sy,26*unit,'#ffb54b')
      dot(ctx,sx,sy,3.1*unit,'#fff6d5')
      // Travelling lights may cross other routes. Paint logos last, and
      // retire each one where it arrived instead of wrapping it to the start.
      const icon=p.logo!=null&&layer?.icons.length?layer.icons[p.logo%layer.icons.length]:null
      if(icon?.complete&&icon.naturalWidth&&share>=start&&share<arrival+.115){
        const alpha=fade*ease((share-start)/.052)*ease((arrival+.115-share)/.12)
        deliveries.push({icon,x:ex,y:ey,alpha,size:(w<540||h<380?26:37)*(.83+.17*Math.sin(progress*Math.PI))})
      }
    }
    ctx.globalCompositeOperation='source-over'
    for(const {icon,x,y,alpha,size} of deliveries){
      ctx.globalAlpha=alpha
      soft(ctx,x,y,size*1.35,'#ffc251a8')
      ctx.save()
      ctx.beginPath();ctx.roundRect(x-size/2,y-size/2,size,size,size*.27)
      ctx.fillStyle='#fffbef';ctx.fill()
      ctx.strokeStyle='#ffce80';ctx.lineWidth=1.6;ctx.stroke()
      ctx.clip()
      // Fit both square icons and unexpected wide wordmarks.
      const factor=(size-3)/Math.max(icon.naturalWidth,icon.naturalHeight)
      const width=icon.naturalWidth*factor,height=icon.naturalHeight*factor
      ctx.drawImage(icon,x-width/2,y-height/2,width,height)
      ctx.restore()
    }
    ctx.restore()
  }
}
