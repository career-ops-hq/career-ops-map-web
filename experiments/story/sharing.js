'use strict'
// A short illustration of how people share career pages. The lights are
// storytellers, not activity telemetry. A logo travels between readers. It
// never becomes a job pin or a claim that the company hires at either end.
function sharedCompanies(){
  let current,previousLayout,previousSize,lastShare=0
  const lens=()=>mapConfig.closeViews?.[storyModel?.place.code]||1
  // Reuse reviewed, first-party images. Do not fetch a logo or geography
  // on the landing screen just because somebody might reach this chapter.
  function prepare(model){
    if(!model||current?.model===model)return
    const code=model.place.code
    const state=current={model,code,icons:[],area:null,coasts:null}
    previousLayout=null
    lastShare=0
    const used=new Set()
    const nearby=openingJobs.filter(job=>job.locations?.some(p=>p.country===code))
    for(const job of [model.focus,...model.data.cards,...nearby,...openingJobs]){
      const url=job?.thumb||job?.logo
      if(!url||!job.org||used.has(job.org)||!url.startsWith('/map-assets/'))continue
      const img=new Image()
      img.alt=''
      img.decoding='async'
      img.src=url
      used.add(job.org)
      state.icons.push(img)
      if(state.icons.length===3)break
    }
    // A previous market's late response must never repaint a new search.
    // The local view and this illustration share both cached promises.
    function loaded(){
      if(current!==state||selected()||currentChapter!==5)return
      // Landing straight on the chapter can skip the prefetch window. A
      // placeholder can gain its real geography until the first hand-off.
      if(previousLayout?.some(h=>h.schematic)&&lastShare===0)previousLayout=null
      atlas.refreshFrame()
    }
    cityShapes().then(parts=>{state.coasts=parts.filter(s=>s.code===code);loaded()}).catch(()=>{})
    cityBoundaries.get(code).then(area=>{state.area=area;loaded()}).catch(()=>{})
  }

  // Settle each endpoint once in geographic coordinates. The camera, rather
  // than the illustration, owns every pixel after that. Prefer the actual
  // matching cities, then an interior point of another province. A sparse
  // country can still show a local exchange without inventing city names.
  function layout(target,frame){
    const {width:w,height:h,left,right}=frame.neighborhood
    const {model,area,coasts}=current
    const compact=w<540||h<380
    const focus={lon:target.lon,lat:target.lat,id:target.id,region:target.region,
      name:model.city?.name||model.place.name}
    const p=globeProjection(focus.lon,focus.lat,frame.neighborhood.reach,0,0)
    const sites=[]
    function site(place,region){
      const [x,y,z]=p.at(place.lon,place.lat)
      if(z<0||x<-.32*w*left||x>.405*w*right||y<-.35*h||y>.218*h)return
      sites.push({place,x,y,region:region||(area&&cityBoundaries.locate(area,place))})
    }
    for(const place of model.data.local?.places||[]){
      if(place.id!==target.id&&place.country===current.code)site(place)
    }
    if(area)for(const shape of area.names){
      const [,x,y]=shape.label
      if(x!=null)site({lon:x/1000,lat:y/1000},shape)
    }
    // Sample a few more possible anchors only on land. Coastal buffers and
    // unplaced jobs never justify putting an illustrated reader at sea.
    if(coasts?.length)for(const v of [-.31,-.23,-.14,-.07,.02,.095,.16,.21]){
      for(const u of [-.31,-.23,-.15,-.075,.02,.09,.16,.24,.31,.38]){
        const ll=p.inverse(u*w*(u<0?left:right),v*h)
        if(countryAt(coasts,ll)!==current.code)continue
        const place={lon:ll[0],lat:ll[1]}
        const shape=area&&cityBoundaries.locate(area,place)
        site({...place,sample:true},shape)
      }
    }
    const hubs=[{place:focus,x:0,y:0,parent:-1,arrival:0,region:area&&cityBoundaries.locate(area,focus)}]
    const lit=new Set(hubs.map(p=>p.region).filter(Boolean))
    const gap=Math.min(w,h)*(compact?.205:.16)
    const minGap=Math.min(gap,Math.max(compact?33:48,gap*.49))
    // The first reader passes on one board. Their neighbour responds
    // with another. The outer branches start only after their parent.
    const slots=[[.21,-.19,0,.265,0,0],[-.215,.125,0,.515,1,.25],
      [-.105,-.305,1,.755,2,.49],[.285,.138,1,.995,0,.735],
      [-.29,-.125,2,.82],[.39,-.315,1,.70],[.064,.205,2,.98]]
    for(const [u,v,parent,arrival,logo,departure] of slots.slice(0,compact?4:7)){
      const x=u*w*(u<0?left:right),y=v*h
      let best,score=Infinity
      for(const q of sites){
        const dist=Math.hypot((q.x-x)/w,(q.y-y)/h)
        // Coastal cities can have all their neighbours on the same side.
        // Prefer breathing room, then relax the gap for the four deliveries.
        // Decorative branches may use only the space that remains.
        let room=gap
        for(const a of hubs)room=Math.min(room,Math.hypot(q.x-a.x,q.y-a.y))
        if(room<(logo==null?gap:minGap))continue
        const cost=dist+(q.place.id?0:q.place.sample?.19:.086)+(lit.has(q.region)?.105:0)+
          (room<gap?1+(gap-room)/gap:0)
        if(cost<score){score=cost;best=q}
      }
      if(!best)break
      if(best.region)lit.add(best.region)
      hubs.push({...best,parent,arrival,logo,departure})
    }
    if(hubs.length>=5)return hubs
    // When the land is missing or too narrow, keep the same country's
    // centre and switch to abstract readers. No fake city, job count or
    // province is attached to these lights, even on an offline cold start.
    return [hubs[0],...slots.slice(0,4).map(([u,v,parent,arrival,logo,departure])=>({
      schematic:true,u:u*(u<0?left:right),v,parent,arrival,logo,departure
    }))]
  }
  function position(frame,project,target){
    if(!current||current.model!==storyModel)return
    const near=frame.neighborhood
    const size=[target.id,near.width,near.height].join('/')
    // Freeze geography choices for the entire shot, including on slow
    // connections. A late file may add borders but never moves a light.
    if(!previousLayout||previousSize!==size){
      previousSize=size
      previousLayout=layout(target,frame)
    }
    const {area,icons,coasts}=current
    lastShare=near.share
    const [ox,oy]=project.at(target.lon,target.lat)
    const hubs=previousLayout.map(hub=>{
      const [x,y]=hub.schematic?[ox+hub.u*near.width*near.scale,oy+hub.v*near.height*near.scale]:
        project.at(hub.place.lon,hub.place.lat)
      const warm=ease((near.share-hub.arrival+(hub.parent<0?0:.035))/.115)
      const region=hub.region||(!hub.schematic&&area&&cityBoundaries.locate(area,hub.place))
      const visible=hub.parent<0?1:.27+.73*ease((near.share-hub.arrival+.51)/.3)
      return {...hub,x,y,region,warm,visible,targets:[]}
    })
    return hubs[1]?.schematic?{hubs,icons}:{hubs,icons,area,coasts}
  }
  // Draw only the active market, using exactly the same projection as
  // the approaching globe. Warmth travels with the arriving signal.
  function land(g,layer,frame,project,r,cx,cy){
    const {area,coasts,hubs}=layer
    const {width,height,amount,lift}=frame.neighborhood
    const a=amount*(1-ease((lift-.03)/.53))
    if(a<=0||!coasts?.length)return
    const angle=Math.asin(Math.min(1,Math.hypot(width,height)/r))
    const axes=project.axes
    g.save()
    g.globalAlpha=a
    g.beginPath()
    for(const s of coasts){
      const depth=(s.x*axes.a+s.z*axes.c)*axes.e+s.y*axes.d
      if(depth<Math.cos(Math.min(Math.PI,angle+s.cap)))continue
      traceGlobeRing(g,project,s.xyz,r,cx,cy)
    }
    const glow=ease((frame.neighborhood.share-.38)/.62)
    g.globalAlpha=a*(1-glow)
    g.fillStyle='#1927369e';g.fill('evenodd')
    g.strokeStyle='#9bcaef86';g.lineWidth=1.15;g.stroke()
    if(glow){
      g.globalAlpha=a*glow
      g.fillStyle='#46290983';g.fill('evenodd')
      g.strokeStyle='#ffd38aa3';g.stroke()
    }
    if(area){
      const energy=new Map()
      for(const hub of hubs)if(hub.region)energy.set(hub.region,Math.max(hub.warm,energy.get(hub.region)||0))
      for(const [shape,warm] of energy){
        g.beginPath()
        for(const s of shape.rings)traceGlobeRing(g,project,s.points,r,cx,cy)
        g.globalAlpha=a
        g.fillStyle='#8cc6ff0b';g.fill('evenodd')
        if(!warm)continue
        g.globalAlpha=a*warm
        g.fillStyle='#f3992539';g.fill('evenodd')
        g.strokeStyle='#ffc46cba';g.lineWidth=1.1;g.stroke()
      }
      g.globalAlpha=a*.68
      cityBoundaries.borders(area,g,project,r,cx,cy,angle)
    }
    g.restore()
  }
  return {prepare,position,land,lens}
}
