// The country owns this optional layer. A city card can come and go without
// touching its boundaries, names or light. Everything is local to the tab.
const cityBoundaries=(()=>{
  let index
  const files=new Map()
  const rad=Math.PI/180
  function json(path){
    return fetch(path).then(response=>{
      if(!response.ok)throw Error('Missing administrative geography')
      return response.json()
    })
  }
  // Delta coordinates use the same thousandths of a degree as the coast.
  // Compute a bounding cap and cartesian points once per path. During a
  // flight most borders are far outside the viewport.
  function decode(row){
    const xy=new Int32Array(row.length)
    for(let i=0;i<row.length;i++)xy[i]=row[i]+(i<2?0:xy[i-2])
    return xy
  }
  function geometry(xy){
    const points=new Float64Array(xy.length/2*3)
    let west=180,east=-180,south=90,north=-90
    for(let i=0,k=0;i<xy.length;i+=2){
      const lon=xy[i]/1000,lat=xy[i+1]/1000,c=Math.cos(lat*rad)
      west=Math.min(west,lon);east=Math.max(east,lon)
      north=Math.max(north,lat);south=Math.min(south,lat)
      points[k++]=c*Math.sin(lon*rad)
      points[k++]=Math.sin(lat*rad)
      points[k++]=c*Math.cos(lon*rad)
    }
    const lon=(west+east)*rad/2,lat=(north+south)*rad/2
    return {points,xy,west,east,north,south,x:Math.cos(lat)*Math.sin(lon),y:Math.sin(lat),z:Math.cos(lat)*Math.cos(lon),
      cap:(east-west+north-south)*rad/2}
  }
  // Signed arc references join in opposite directions on either side of
  // each shared border. Skip the repeated endpoint at every junction.
  function ring(lines,ids){
    const length=ids.reduce((n,id)=>n+lines[Math.abs(id)-1].length-2,0)
    const xy=new Int32Array(length)
    let k=0
    for(const id of ids){
      const arc=lines[Math.abs(id)-1]
      for(let j=0;j<arc.length-2;j+=2){
        const i=id>0?j:arc.length-j-2
        xy[k++]=arc[i];xy[k++]=arc[i+1]
      }
    }
    return geometry(xy)
  }
  function unpack({lines,internal,labels,regions,admin,coastal}){
    const arcs=lines.map(decode)
    const shapes=regions.map((paths,i)=>({label:labels[i],rings:paths.map(ids=>ring(arcs,ids))}))
    return {lines:arcs.slice(0,internal).map(geometry),shapes,admin,coastal,locations:new Map(),
      names:shapes.slice().sort((a,b)=>b.label[3]-a.label[3])}
  }
  // Keep at most four decoded countries per tab. Browsers can reuse the
  // immutable files across searches and editions with the same geography.
  async function get(code){
    if(!index)index=json(subdivisionIndex).catch(err=>{index=null;throw err})
    const path=(await index)[code]
    if(!path)return null
    if(!files.has(path)){
      const pending=json(path).then(unpack).catch(err=>{
        if(files.get(path)===pending)files.delete(path)
        throw err
      })
      if(files.size>=4)files.delete(files.keys().next().value)
      files.set(path,pending)
    }
    return files.get(path)
  }
  // Even/odd tests preserve enclaves. A country-only job never gets
  // snapped to a provincial centroid.
  function contains(shape,lon,lat){
    let inside=false
    for(const s of shape.rings){
      if(lon<s.west||lon>s.east||lat<s.south||lat>s.north)continue
      if(insideRing(s.xy,lon*1000,lat*1000))inside=!inside
    }
    return inside
  }
  function locate(area,p){
    if(!Number.isFinite(p.lon)||!Number.isFinite(p.lat))return
    const key=p.id
    if(key!=null&&area.locations.has(key))return area.locations.get(key)
    // GeoNames and Natural Earth share feature IDs. A verified code can
    // resolve a coastal city when simplification puts its pin on water.
    // Require proximity too, in case the administrative codes changed.
    const known=area.shapes[area.coastal[key]??area.admin[p.region]]
    const near=known?.rings.some(s=>p.lon>=s.west-.1&&p.lon<=s.east+.1&&p.lat>=s.south-.1&&p.lat<=s.north+.1)
    const region=near?known:area.shapes.find(shape=>contains(shape,p.lon,p.lat))
    if(key!=null)area.locations.set(key,region)
    return region
  }
  function matches(area,code,data){
    const result=new Set()
    const {city,vicinity}=data
    const within=vicinity&&new Set(vicinity.towns.filter(t=>t.km<=vicinity.radius).map(t=>t.id))
    for(const place of data.local.places){
      if(!(place.n>0)||place.country!==code)continue
      if(city&&place.id!==city.id&&!within?.has(place.id))continue
      const region=locate(area,place)
      if(region)result.add(region)
    }
    return result
  }
  // Use one state owner per map, not per request. A late response can warm
  // the cache but cannot restore an old country or an earlier role.
  function layer(redraw){
    let code,area,latest,painted,revision=0,start
    const anchors=new Map()
    function clear(){
      revision++
      area=latest=code=painted=start=null
      anchors.clear()
    }
    function select(cc,data){
      if(!cc){clear();return}
      if(cc===code){
        latest=data
        if(area)painted=matches(area,code,data)
        return
      }
      clear()
      code=cc;latest=data
      const pending=revision
      get(cc).then(value=>{
        if(pending!==revision||!value)return
        area=value
        painted=matches(area,code,latest)
        redraw()
      }).catch(()=>{if(pending===revision)clear()})
    }
    let strength=0
    function step(now,still){
      if(!area)return false
      start??=now
      const previous=strength
      strength=still?1:Math.min(1,(now-start)/210)
      return strength<1||previous!==strength
    }
    return {clear,select,step,
      get ready(){return !!area},
      outline(name){return area?.shapes.find(shape=>shape.label[0]===name)?.rings},
      paint(g,project,r,cx,cy,angle,clip,tint=1){
        if(!area||!strength)return
        g.save()
        g.globalAlpha*=strength
        borders(area,g,project,r,cx,cy,angle,painted,clip,tint)
        g.restore()
      },
      names(g,project,r,frame,occupied,marks){
        if(!area||!strength)return
        g.save()
        g.globalAlpha*=strength
        captions(area,g,project,r,frame,occupied,marks,anchors)
        g.restore()
      }
    }
  }
  function borders(area,g,project,r,cx,cy,angle,painted,clip,tint){
    if(!area)return
    const {a,c,d,e}=project.axes
    // The projected enclosing sphere bounds every vertex, including
    // those of partially visible provinces at a high zoom level.
    const visible=s=>{
      const u=s.x*a+s.z*c
      if(u*e+s.y*d<Math.cos(Math.min(Math.PI,angle+s.cap)))return false
      if(!clip)return true
      const x=(s.x*c-s.z*a)*r,y=(u*d-s.y*e)*r,span=s.cap*r
      return x+span>=clip.left&&x-span<=clip.right&&y+span>=clip.top&&y-span<=clip.bottom
    }
    g.save()
    if(painted?.size&&tint>0){
      const opacity=g.globalAlpha
      g.globalAlpha=opacity*tint
      g.fillStyle='#ffae372a'
      g.beginPath()
      for(const shape of painted)for(const s of shape.rings){
        if(visible(s))traceGlobeRing(g,project,s.points,r,cx,cy,clip)
      }
      g.fill('evenodd')
      g.globalAlpha=opacity
    }
    g.strokeStyle='#ffda9480'
    g.lineWidth=.85
    g.beginPath()
    for(const s of area.lines){
      if(!visible(s))continue
      const v=s.points
      let pen=false,px=0,py=0
      for(let i=0;i<v.length;i+=3){
        const u=v[i]*a+v[i+2]*c
        if(v[i+1]*d+u*e<=0){pen=false;continue}
        const x=cx+(v[i]*c-v[i+2]*a)*r,y=cy+(u*d-v[i+1]*e)*r
        if(!pen)g.moveTo(x,y)
        else if(Math.abs(x-px)+Math.abs(y-py)>.6||i+3===v.length)g.lineTo(x,y)
        else continue
        pen=true;px=x;py=y
      }
    }
    g.stroke()
    g.restore()
  }
// Permanent interior positions move with the land. Near a coast or at
  // street-scale zoom the whole screen can fall between those positions.
  // In that case look inside the visible portion, and retain the new
  // geographic anchor on the next pan. Captions never evict a city.
  // Natural Earth and GeoNames sometimes use different official-language
  // variants for the same place. These aliases only affect deduplication
  // within the province containing the city, never search or display text.
  const variants=new Map([['la coruna','a coruna'],['gerona','girona'],['lerida','lleida'],['orense','ourense']])
  function captionKey(text){
    const key=text.normalize('NFD').replace(/\p{M}/gu,'').toLowerCase()
    return variants.get(key)||key
  }
  function captions(area,g,project,r,frame,occupied,marks,anchors=new Map()){
    if(!area)return
    const {top,right,floor,narrow,left=0}=frame
    const boxes=occupied.slice(),placed=new Set()
    const size=narrow?10:11,margin=narrow?8:12
    if(floor-top<48||right-left<62)return
    // Let a city label do double duty for its namesake province. Comparing
    // the actual region prevents mistakes like Washington DC and WA.
    for(const {m} of occupied){
      if(!m?.name)continue
      const region=locate(area,m)
      if(region&&captionKey(region.label[0])===captionKey(m.name))placed.add(region)
    }
    g.save()
    g.font='500 '+size+'px Inter, sans-serif'
    g.textBaseline='middle'
    g.textAlign='center'
    g.lineJoin='round'
    g.lineWidth=3
    g.strokeStyle='#17120ed9'
    g.fillStyle='#edd8b7b8'
    function place(shape,lon,lat){
      const [x,y,z]=project.at(lon,lat)
      if(z<.4||x<left+margin||x>right-margin||y<top+margin||y>floor-margin)return false
      const text=shape.label[0].toUpperCase()
      const width=Math.ceil(g.measureText(text).width)+6
      if(x-width/2<left+6||x+width/2>right-6)return false
      const box={x:x-width/2,y:y-size/2-2,width,height:size+4}
      if(!labelFits(box,boxes))return false
      if(frame.grid?frame.grid.covers(box.x,y-size,width,2*size,true,7):
        marks.some(p=>Math.abs(p.x-x)<width/2+7&&Math.abs(p.y-y)<size+7))return false
      // An anchor can be inside an irregular border while the rest of the
      // name lands on water. Check both ends in the actual projection.
      for(const px of [box.x,x,box.x+width]){
        const coords=project.inverse(px,y)
        if(!coords||!contains(shape,...coords))return false
      }
      boxes.push(box)
      g.strokeText(text,x,y)
      g.fillText(text,x,y)
      placed.add(shape)
      anchors.set(shape,[lon,lat])
      return true
    }
    for(const shape of area.names){
      if(placed.has(shape))continue
      const {label}=shape
      const last=anchors.get(shape)
      if(last&&place(shape,...last))continue
      // During a gesture only the original geographic anchor is valid.
      // Should it clip, keep it in reserve in case the pan reverses.
      if(frame.hold)continue
      anchors.delete(shape)
      for(let i=1;i<label.length;i+=3){
        if(label[i+2]*r*rad/1000<26)continue
        if(place(shape,label[i]/1000,label[i+1]/1000))break
      }
    }
    // A small fixed sample on the *visible* map recovers large, partially
    // clipped states. It runs only when geography is redrawn, never on a
    // pulse or pointer hover. Avoid probing for every off-screen province.
    if(!frame.hold&&r>(right-left)*3){
      for(const v of [.34,.66,.16,.84,.5]){
        for(const u of [.5,.26,.74,.1,.9]){
          const ll=project.inverse(left+u*(right-left),top+v*(floor-top))
          if(!ll)continue
          const shape=locate(area,{lon:ll[0],lat:ll[1]})
          if(shape&&!placed.has(shape))place(shape,...ll)
        }
      }
    }
    g.restore()
  }
  return {get,layer,borders,captions,locate,matches}
})()
