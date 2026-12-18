// Compare like with like. The map API already groups the active filters by
// city. Do not add these counts to the radius gains, which are deduplicated.
function citySeparationKm(city,p){
  const rad=Math.PI/180
  const a=Math.sin((p.lat-city.lat)*rad/2)**2+
    Math.cos(city.lat*rad)*Math.cos(p.lat*rad)*Math.sin((p.lon-city.lon)*rad/2)**2
  return 12742*Math.asin(Math.sqrt(Math.min(1,a)))
}
// For a multi-site posting, use the same qualifying town in the list,
// the job preview and the map hover. A duration is between centres, never
// a door-to-door estimate. Tied times follow the server's distance order.
function nearbyWorkplace(job,model){
  const area=model.vicinity
  if(!area||!(area.minutes||area.radius)||!job.cities?.length||job.cities.includes(model.city.id))return
  let best,measure
  if(area.minutes){
    for(const [id,t] of area.drive){
      if(t<=area.minutes&&(!best||t<measure)&&job.cities.includes(id)){
        best=id
        measure=t
      }
    }
  }else{
    const town=area.towns.find(t=>t.km<=area.radius&&job.cities.includes(t.id))
    if(town){best=town.id;measure=town.km}
  }
  const place=best&&job.locations?.find(p=>p.id===best)
  if(!place)return
  const label=area.minutes?'~'+measure+' min by car':(measure<1?'<1':Math.round(measure))+' km'
  return {place,label}
}

function nearbyDestinations(city,places,radius,matches){
  const candidates=[]
  for(const p of places){
    if(!(p.n>0)||p.country!==city.country||p.id===city.id)continue
    const km=citySeparationKm(city,p)
    if(km<=radius||km>350)continue
    // A close alternative can be useful even in the busiest city. Never
    // describe its total as a gain. Rank busier destinations first.
    const score=Math.log1p(p.n)/Math.sqrt(km+20)
    candidates.push({place:p,km,score,more:p.n>matches})
  }
  return candidates.sort((a,b)=>Number(b.more)-Number(a.more)||b.score-a.score||a.place.id-b.place.id).slice(0,8)
}

// Find space near the edge in the direction of the destination. If the
// city marker itself fits, the arrow points at it from a short distance.
function destinationBox(frame,x,y,target,occupied,marks){
  const {right,top,floor,narrow}=frame
  const [tx,ty,tz]=target
  const width=narrow?158:182,height=48
  const x0=width/2+8,x1=right-x0,y0=top+height/2+8,y1=floor-height/2-8
  if(x1<x0||y1<y0||tz<=0)return null
  const dx=tx-x,dy=ty-y
  const reach=(v,d,min,max)=>Math.abs(d)<.01?Infinity:((d>0?max:min)-v)/d
  const t=Math.max(0,Math.min(1,reach(x,dx,x0,x1),reach(y,dy,y0,y1)))
  const u=Math.min(x1,Math.max(x0,x+dx*t))
  const v=Math.min(y1,Math.max(y0,y+dy*t))
  // Along the edge first, then the corners. Never place an invitation
  // on the wrong side of the origin just to squeeze in a second one.
  const offsets=Math.abs(dx)>Math.abs(dy)?[[0,0],[0,-56],[0,56],[0,-112],[0,112]]:
    [[0,0],[width+8,0],[-width-8,0],[x0-u,0],[x1-u,0]]
  for(const [a,b] of offsets){
    const cx=Math.min(x1,Math.max(x0,u+a)),cy=Math.min(y1,Math.max(y0,v+b))
    const box={x:cx-width/2,y:cy-height/2,width,height}
    if(dx*(cx-x)+dy*(cy-y)<=0||!labelFits(box,occupied))continue
    if(Math.abs(x-cx)<width/2+16&&Math.abs(y-cy)<height/2+16)continue
    if(marks.some(p=>Math.abs(p.x-cx)<width/2+6&&Math.abs(p.y-cy)<height/2+6))continue
    const angle=Math.atan2(ty-cy,tx-cx)
    return {...box,angle}
  }
  return null
}
