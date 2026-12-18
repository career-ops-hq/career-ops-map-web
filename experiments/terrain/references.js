// Public Maki glyphs. Only these eight 15×15 paths from mapbox/maki are
// embedded (CC0). Keep the originals unmodified and load no external fonts.
function urbanLabels(){
  const glyphs={
    bridge:new Path2D('m0 6.84201v4.15799h2v-1c.036-1.08899.911-1.96399 2-1.99999 1.089.036 1.964.911 2 1.99999v1h3v-1c.036-1.08899.911-1.96399 2-1.99999 1.089.036 1.964.911 2 1.99999v1h2v-4.15799c-4.4-5.76-11.929-4.442-15 0zm9.5-3.108c.514.121 1.016.289 1.5.5v2.766h-1.5zm-.5-.1v3.366h-1.5v-3.494c.503 0 1.005.043 1.5.128zm-5.5.843c.48-.248.982-.451 1.5-.606v3.129h-1.5zm2 2.523v-3.27c.493-.115.995-.187 1.5-.215v3.485zm-2.5-2.256v2.256h-2.5c.676-.906 1.532-1.672 2.5-2.256zm8.5 2.256v-2.5l-.053-.053c1.202.603 2.247 1.477 3.053 2.553z'),
    castle:new Path2D('M11,4H4C3.4477,4,3,3.5523,3,3V0.5C3,0.2239,3.2239,0,3.5,0S4,0.2239,4,0.5V2h1V1c0-0.5523,0.4477-1,1-1s1,0.4477,1,1v1h1V1 c0-0.5523,0.4477-1,1-1s1,0.4477,1,1v1h1V0.5C11,0.2239,11.2239,0,11.5,0S12,0.2239,12,0.5V3C12,3.5523,11.5523,4,11,4z M14,14.5 c0,0.2761-0.2239,0.5-0.5,0.5h-12C1.2239,15,1,14.7761,1,14.5S1.2239,14,1.5,14H2c0.5523,0,1-0.4477,1-1c0,0,1-6,1-7 c0-0.5523,0.4477-1,1-1h5c0.5523,0,1,0.4477,1,1c0,1,1,7,1,7c0,0.5523,0.4477,1,1,1h0.5c0.2723-0.0001,0.4946,0.2178,0.5,0.49V14.5z M9,10.5C9,9.6716,8.3284,9,7.5,9S6,9.6716,6,10.5V14h3V10.5z'),
    stadium:new Path2D('M7,1v2v1.5v0.5098C4.1695,5.1037,2.0021,5.9665,2,7v4.5c0,1.1046,2.4624,2,5.5,2s5.5-0.8954,5.5-2V7 c-0.0021-1.0335-2.1695-1.8963-5-1.9902V4.0625L11,2.75L7,1z M3,8.1465c0.5148,0.2671,1.2014,0.4843,2,0.6328v2.9668 C3.7948,11.477,3,11.0199,3,10.5V8.1465z M12,8.1484V10.5c0,0.5199-0.7948,0.977-2,1.2461V8.7812 C10.7986,8.6328,11.4852,8.4155,12,8.1484z M6,8.9219C6.4877,8.973,6.9925,8.9992,7.5,9C8.0073,8.9999,8.5121,8.9743,9,8.9238 v2.9844C8.5287,11.964,8.0288,12,7.5,12S6.4713,11.964,6,11.9082V8.9219z'),
    museum:new Path2D('M7.5,0L1,3.5V4h13V3.5L7.5,0z M2,5v5l-1,1.6V13h13v-1.4L13,10V5H2z M4,6h1v5.5H4V6z M7,6h1v5.5H7V6z M10,6h1 v5.5h-1V6z'),
    college:new Path2D('M7.5,1L0,4.5l2,0.9v1.7C1.4,7.3,1,7.9,1,8.5s0.4,1.2,1,1.4V10l-0.9,2.1 C0.8,13,1,14,2.5,14s1.7-1,1.4-1.9L3,10c0.6-0.3,1-0.8,1-1.5S3.6,7.3,3,7.1V5.9L7.5,8L15,4.5L7.5,1z M11.9,7.5l-4.5,2L5,8.4v0.1 c0,0.7-0.3,1.3-0.8,1.8l0.6,1.4v0.1C4.9,12.2,5,12.6,4.9,13c0.7,0.3,1.5,0.5,2.5,0.5c3.3,0,4.5-2,4.5-3L11.9,7.5L11.9,7.5z'),
    air:new Path2D('M15,6.8182L15,8.5l-6.5-1 l-0.3182,4.7727L11,14v1l-3.5-0.6818L4,15v-1l2.8182-1.7273L6.5,7.5L0,8.5V6.8182L6.5,4.5v-3c0,0,0-1.5,1-1.5s1,1.5,1,1.5v2.8182 L15,6.8182z'),
    rail:new Path2D('M 3 1 C 2.4477 1 2 1.4477 2 2 L 2 10 C 2 10.5523 2.4477 11 3 11 L 12 11 C 12.5523 11 13 10.5523 13 10 L 13 2 C 13 1.4477 12.5523 1 12 1 L 3 1 z M 5.75 1.5 L 5.7597656 1.5 L 9.2597656 1.5 C 9.3978656 1.5 9.5097656 1.6119 9.5097656 1.75 C 9.5097656 1.8881 9.3978656 2 9.2597656 2 L 5.75 2 C 5.6119 2 5.5 1.8881 5.5 1.75 C 5.5 1.6119 5.6119 1.5 5.75 1.5 z M 3.5 3 L 7 3 L 7 7 L 3.5 7 C 3.2239 7 3 6.7761 3 6.5 L 3 3.5 C 3 3.2239 3.2239 3 3.5 3 z M 8 3 L 11.5 3 C 11.7761 3 12 3.2239 12 3.5 L 12 6.5 C 12 6.7761 11.7761 7 11.5 7 L 8 7 L 8 3 z M 5 8 C 5.5523 8 6 8.4477 6 9 C 6 9.5523 5.5523 10 5 10 C 4.4477 10 4 9.5523 4 9 C 4 8.4477 4.4477 8 5 8 z M 10 8 C 10.5523 8 11 8.4477 11 9 C 11 9.5523 10.5523 10 10 10 C 9.4477 10 9 9.5523 9 9 C 9 8.4477 9.4477 8 10 8 z M 10.445312 11.994141 C 10.380597 11.999652 10.314981 12.018581 10.253906 12.050781 C 10.030606 12.168381 9.9302313 12.433922 10.019531 12.669922 L 10.189453 13 L 4.8105469 13 L 4.9394531 12.730469 C 5.0371531 12.472169 4.9067375 12.183637 4.6484375 12.085938 C 4.4124375 11.996738 4.1468969 12.097113 4.0292969 12.320312 L 3.0292969 14.320312 C 3.0080969 14.377912 2.9986 14.4387 3 14.5 C 3 14.7761 3.2239 15 3.5 15 C 3.6802 14.999 3.8450875 14.899434 3.9296875 14.740234 L 3.9296875 14.689453 L 4 14.689453 L 4.3105469 14 L 10.689453 14 L 11 14.689453 L 11 14.740234 C 11.0846 14.899434 11.249488 14.999 11.429688 15 C 11.705787 15 11.929688 14.7761 11.929688 14.5 C 11.949587 14.4212 11.949587 14.338566 11.929688 14.259766 L 10.929688 12.259766 C 10.833163 12.076541 10.639459 11.977608 10.445312 11.994141 z '),
    sight:new Path2D('M7.5,0L6,2.5v7h3v-7L7.5,0z M3,11.5 L3,15h9v-3.5L10.5,10h-6L3,11.5z')
  }
  const max={rail:3,air:2,road:5,river:2,district:5,sight:2}
  const priority={rail:2,air:0,road:4,river:1,district:5,sight:3}
  // All landmark glyphs share the same small budget. Their purpose is
  // orientation. A landmark never receives a gold dot or job affordance.
  const category=kind=>kind in priority?kind:'sight'
  // Choose stable anchors in world space. A pan moves the labels with the
  // geography. Rank the anchors again only when a new set of tiles arrives.
  let previous,ready=[]
  return (g,labels,project,r,frame,taken,opacity)=>{
    const km=r/6371
    if(km<1.6)return
    if(previous!==labels){
      previous=labels
      ready=labels.slice().sort((a,b)=>priority[category(a.kind)]-priority[category(b.kind)]||b.rank-a.rank||a.lon-b.lon||a.lat-b.lat)
    }
    const names=new Set(),counts={},protectedBoxes=[]
    const {left,right,top,floor,grid,narrow}=frame
    const limit=Math.min(narrow?6:14,Math.max(1,Math.floor((right-left)*(floor-top)/19500)))
    const room=limit
    // Names are drawn on the cached background, never remeasured on the
    // foreground animation where job pins pulse.
    g.save()
    g.textBaseline='middle'
    g.lineJoin='round'
    const alpha=g.globalAlpha*opacity*Math.min(1,(km-1.6)/1.7)
    for(const {kind,lon,lat,name,rank} of ready){
      if(names.size>=room)break
      const group=category(kind)
      if((counts[group]||0)>=(narrow?Math.ceil(max[group]/2):max[group]))continue
      if(group==='sight'&&(km<5||rank<4&&km<14))continue
      if(kind==='district'&&km<18||kind==='road'&&km<3)continue
      const [x,y,z]=project.at(lon,lat)
      if(z<0||x<left+9||x>right-9||y<top+13||y>floor-13)continue
      const text=name.replace(/ \(.+\)$/,'').trim()
      if(!text||text.length>(narrow?19:31)||names.has(text))continue
      const icon=glyphs[kind],sign=kind==='road',river=kind==='river',district=kind==='district'
      const font=sign?'500 11px Mono, monospace':river?'italic '+(narrow?14:16)+'px Georgia, serif':
        district?'500 11px Inter, sans-serif':'560 '+(narrow?11:12)+'px Inter, sans-serif'
      const width=Math.ceil(frame.textWidth(font,text))+(icon?23:sign?9:5)
      const u=Math.round(x),v=Math.round(y),height=sign?16:18
      // A shield centred on the highlighted highway would interrupt
      // the pulse. Try a short offset beside that same stretch of road.
      const shifts=sign&&frame.roadPlan?[[0,0],[width/2+6,0],[-width/2-6,0],[0,14],[0,-14]]:
        icon?[[width/2-7,0],[7-width/2,0]]:[[0,0]]
      for(const [dx,dy] of shifts){
        const box={x:Math.round(u+dx-width/2),y:v+dy-height/2,width,height}
        if(box.x<left+7||box.x+width>right-6||!labelFits(box,taken)||!labelFits(box,protectedBoxes)||
          grid.covers(box.x,box.y,width,height,true,7)||frame.roadPlan?.crosses(box))continue
        const after=icon&&box.x<u-10
        protectedBoxes.push({x:box.x-17,y:box.y-12,width:width+34,height:height+24})
        taken.push(box)
        counts[group]=(counts[group]||0)+1
        names.add(text)
        g.globalAlpha=alpha
        g.font=font
        if(icon){
          g.save()
          g.translate(u-6.5,v-6.5);g.scale(13/15,13/15)
          g.lineWidth=2;g.strokeStyle='#120f0dd9';g.stroke(icon)
          g.fillStyle='#ded9cc';g.fill(icon)
          g.restore()
        }
        if(sign){
          g.beginPath();g.roundRect(box.x+.5,box.y+.5,width-1,height-1,4)
          g.fillStyle='#1b1815f7';g.fill()
          g.strokeStyle='#c9af8a94';g.lineWidth=.85;g.stroke()
        }
        g.textAlign=icon&&!after?'left':icon?'right':'center'
        const tx=icon?u+(after?-11:11):u+dx
        if(!sign){
          g.strokeStyle='#0f0d0bf2';g.lineWidth=3.1;g.strokeText(text,tx,v+.5)
        }
        g.fillStyle=sign?'#efd7b4':river?'#a1cefa':district?'#e9d8bfcf':'#e6e2d9'
        g.fillText(text,tx,v+dy+.5)
        break
      }
    }
    g.restore()
  }
}
