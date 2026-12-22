/* Country detail uses the same orthographic camera as the rotating Earth. */
let landPromise
// The browser payload stores the first coordinate and then alternating x/y
// differences. The poster renderer supplies already expanded rings.
function unpackLand(data){
  if(Array.isArray(data))return data
  for(const [,xy] of data.deltas){
    for(let i=2;i<xy.length;i++)xy[i]+=xy[i-2]
  }
  return data.deltas
}
// Browsers fetch the compressed rings. Social previews inject the immutable
// edition's original rings on the first *regional* render, even after a cover.
function cityShapes(load=()=>fetch('/api/land').then(r=>r.json())){
  if(!landPromise)landPromise=Promise.resolve().then(load).then(unpackLand).then(rows=>rows.map(([code,xy])=>{
    let west=180,east=-180,south=90,north=-90
    const xyz=new Float64Array(xy.length/2*3),rad=Math.PI/180
    for(let i=0,k=0;i<xy.length;i+=2){
      const x=xy[i]/1000,y=xy[i+1]/1000
      west=Math.min(x,west);east=Math.max(x,east);south=Math.min(y,south);north=Math.max(y,north)
      xyz[k++]=Math.cos(y*rad)*Math.sin(x*rad)
      xyz[k++]=Math.sin(y*rad)
      xyz[k++]=Math.cos(y*rad)*Math.cos(x*rad)
    }
    const lon=(east+west)*.5*rad,lat=(north+south)*.5*rad
    const cap=Math.min(Math.PI,(east-west+north-south)*.5*rad)
    return {code,xy:Int32Array.from(xy),xyz,west,east,south,north,area:(east-west)*(north-south),cap,
      x:Math.cos(lat)*Math.sin(lon),y:Math.sin(lat),z:Math.cos(lat)*Math.cos(lon)}
  })).catch(e=>{landPromise=null;throw e})
  return landPromise
}

// Both layers use integer millidegrees. The closing edge is implicit.
// A large coastline can be queried hundreds of times per pan. Index edge
// numbers by latitude on first use. Both endpoints still come from the
// original ring, including when a point lies exactly on a band boundary.
// A discarded country's outlines release their indexes automatically.
const latitudeBands=new WeakMap()
function ringEdges(p,y){
  let bands=latitudeBands.get(p)
  if(!bands){
    bands=new Map()
    for(let i=0,j=p.length-2;i<p.length;j=i,i+=2){
      const a=p[i+1],b=p[j+1]
      if(a===b)continue
      const end=Math.floor(Math.max(a,b)/1000)
      for(let k=Math.floor(Math.min(a,b)/1000);k<=end;k++){
        if(!bands.has(k))bands.set(k,[])
        bands.get(k).push(i)
      }
    }
    latitudeBands.set(p,bands)
  }
  return bands.get(Math.floor(y/1000))
}
function insideRing(p,x,y){
  let inside=false
  const indexed=p.length>=256
  const edges=indexed?ringEdges(p,y):null
  const count=indexed?edges?.length||0:p.length/2
  for(let k=0;k<count;k++){
    const i=edges?edges[k]:k*2,j=i?i-2:p.length-2
    if((p[i+1]>y)!==(p[j+1]>y)&&x<p[i]+(y-p[i+1])*(p[j]-p[i])/(p[j+1]-p[i+1]))inside=!inside
  }
  return inside
}
// Use the same coastline vertices as the drawing. Resolve enclaves in
// favour of the smaller polygon because the source omits interior rings.
function countryAt(land,point){
  if(!point)return ''
  const [lon,lat]=point,x=lon*1000,y=lat*1000
  let best
  for(const s of land){
    if(lon<s.west||lon>s.east||lat<s.south||lat>s.north||(best&&s.area>=best.area))continue
    if(insideRing(s.xy,x,y))best=s
  }
  return best?.code||''
}

// The small inner ring controls the invitation. A larger area is checked
// separately before allowing a zoom gesture to change the selected country.
function centeredCountry(at,current,cx,cy,width,height){
  const next=at(cx,cy)
  if(!next||next===current)return ''
  const gap=Math.min(width,height)*.024
  for(let i=0;i<8;i++){
    const angle=i*Math.PI/4
    if(at(cx+gap*Math.cos(angle),cy+gap*Math.sin(angle))!==next)return ''
  }
  return next
}

function clearInterior(at,code,cx,cy,size){
  let hits=0
  for(let i=-2;i<=2;i++)for(let j=-2;j<=2;j++){
    if(at(cx+i*size*.05,cy+j*size*.05)===code)hits++
  }
  return hits>=19
}

// van Wijk & Nuij's smooth zoom path. Express the viewport span and
// the distance between cameras in radians. A local east/north tangent
// plane is sufficient for the short hops offered by the city view.
// In (distance, visible span) space the path is a circular arc. Using
// tanh for its horizontal coordinate avoids a stop at the widest point.
function cityFlight(from,to,span){
  const rad=Math.PI/180
  const dx=((to.x-from.x)%360+540)%360-180
  const dy=to.y-from.y
  const separation=rad*Math.hypot(dx*Math.cos((to.y+from.y)*.5*rad),dy)
  const distance=2.4*separation,w0=span/from.z,w1=span/to.z
  // Straight zoom for a nearby marker or a radius change.
  if(!(distance>Math.min(w0,w1)*1.25))return null
  const center=(w1*w1-w0*w0+distance*distance)/(2*distance)
  const radius=Math.hypot(center,w0)
  const start=Math.asinh(-center/w0),end=Math.asinh((distance-center)/w1)
  return {
    ms:Math.min(1570,700+135*(end-start)),
    at(t){
      const step=start+(end-start)*t
      const turn=(center+radius*Math.tanh(step))/distance
      return {x:from.x+dx*turn,y:from.y+dy*turn,z:span*Math.cosh(step)/radius}
    }
  }
}

// A named frame is useful for distant parts of a country and for very small
// enclaves. These bounds describe geography, not a list of supported markets.
// Remaining coastlines are grouped by distance below, even with no vacancies.
// Keep nearby islands such as Mallorca at their true scale on the main map.
const outlyingAreas={
  US:[['Alaska',170,-129,50,73],['Hawaii',-180,-153,18,29]],
  ES:[['Canarias',-19,-13,27,30],['Ceuta',-5.5,-5.2,35.8,36],['Melilla',-3.1,-2.8,35.1,35.4]],
  PT:[['Açores',-32,-24,36,41],['Madeira',-18,-16,32,34]],
  JP:[['Okinawa',122,132,24,28.5],['Ogasawara',141,143,25,28]],
  FM:[['Yap',137,139,8,11],['Chuuk',150,153,6,9],['Kosrae',162,164,5,6]],
  SH:[['Ascension',-15,-14,-9,-7]],
  TF:[['Crozet',50,53,-47,-46]],
  GS:[['S. Sandwich',-28,-25,-60,-56]],
  NZ:[['Chatham',-177.5,-175,-45,-43],['Subantarctic',163,180,-54,-49],['Tokelau',-173,-170,-11,-8]],
  CL:[['Rapa Nui',-110,-108,-28,-26]],
  EC:[['Galápagos',-93,-89,-2,2]],
  AU:[['Cocos',96,97,-13,-11],['Macquarie',158,160,-56,-53]],
  NL:[['Bonaire',-69,-68,11,13],['Saba · Statia',-64,-62,17,18]],
  NO:[['Svalbard',9,35,74,81],['Jan Mayen',-10,-7,70,72]],
  ZA:[['Prince Edward',37,39,-48,-46]],
  KI:[['Phoenix',-175,-170,-6,1],['Line Islands',-162,-149,-12,6]],
  PF:[['Marquesas',-142,-137,-11,-7]],
  GQ:[['Annobón',5,6,-2,0]]
}
function storyParts(code,shapes,cities){
  const groups=[]
  const center=s=>[(s.west+s.east)/2,(s.south+s.north)/2]
  for(const [name,west,east,south,north] of outlyingAreas[code]||[]){
    const within=(x,y)=>y>=south&&y<=north&&(west<east?x>=west&&x<=east:x>=west||x<=east)
    const ring=s=>within(...center(s))
    const places=cities.filter(p=>within(p.lon,p.lat)),rings=shapes.filter(ring)
    // The global coast omits two enclaves. Their finer administrative rings
    // are already requested by the province layer, independently of job data.
    const enclave=code==='ES'&&!rings.length&&name!=='Canarias'
    if(rings.length||places.length||enclave)groups.push({name,places,rings,enclave})
    shapes=shapes.filter(s=>!ring(s))
    cities=cities.filter(p=>!within(p.lon,p.lat))
  }
  // Start with the largest land mass. Neighbouring islands form chains, so
  // distance to ANY connected piece matters. Use a wrapped gap at ±180°.
  const main=shapes.reduce((a,b)=>a&&a.area>=b.area?a:b,null)
  if(main&&shapes.length>1){
    const scale=s=>Math.max(.15,Math.cos((s.north+s.south)*Math.PI/360))
    const gap=(a,b)=>{
      const dx=Math.abs((a.west+a.east-b.west-b.east)/2)
      const lon=Math.max(0,Math.min(dx,360-dx)-(a.east-a.west+b.east-b.west)/2)
      return Math.hypot(lon*Math.min(scale(a),scale(b)),Math.max(0,a.south-b.north,b.south-a.north))
    }
    const reach=Math.max(2.5,Math.max(main.north-main.south,(main.east-main.west)*scale(main))*.36)
    const remaining=new Set(shapes)
    function connected(start){
      const connected=[start]
      remaining.delete(start)
      for(const coast of connected)for(const other of remaining){
        if(gap(coast,other)<=reach){connected.push(other);remaining.delete(other)}
      }
      return connected
    }
    shapes=connected(main)
    const clusters=[{rings:shapes,places:[]}]
    // Keep an archipelago together if its outlying pieces are close to
    // the core, e.g. Japan, the Philippines or both halves of Fiji.
    for(const start of remaining){
      const rings=connected(start)
      const nearest=Math.min(...rings.map(a=>Math.min(...shapes.map(b=>gap(a,b)))))
      if(nearest<reach*1.6||groups.length+clusters.length>3)shapes.push(...rings)
      else clusters.push({rings,places:[]})
    }
    if(clusters.length>1){
      for(const p of cities){
        const c={west:p.lon,east:p.lon,south:p.lat,north:p.lat}
        let best=clusters[0],distance=Infinity
        for(const group of clusters)for(const s of group.rings){
          const d=gap(s,c)
          if(d<distance){distance=d;best=group}
        }
        best.places.push(p)
      }
      cities=clusters[0].places
      for(const group of clusters.slice(1)){
        const [x,y]=center(group.rings[0]),[mx,my]=center(main)
        const dx=(x-mx+540)%360-180
        group.name=Math.abs(y-my)>Math.abs(dx)?y>my?'North':'South':dx>0?'East':'West'
        groups.push(group)
      }
    }
  }
  const baleares=code==='ES'?cities.find(p=>p.lon>=1.15&&p.lon<=4.6&&p.lat>=38.5&&p.lat<=40.2):null
  return {shapes,cities,groups,baleares}
}

// Fit what the orthographic projection actually draws. A longitude/latitude
// rectangle alone loses the corners of high-latitude and very wide markets.
// Keep the country in view while the pin picks out the featured city.
function storyCountryCamera(shapes,bounds,cities,width,height,unit,initial,reserve=0,rail=0){
  // Include all connected coastlines, including those just outside the
  // initial camera estimate. The remote groups already have their own views.
  const parts=shapes
  if(!parts.length)return initial
  let {x,y,z}=initial
  const point=[],v=[]
  let left,right,top,bottom
  function include(p){
    if(!(p[2]>0))return
    left=Math.min(left,p[0]);right=Math.max(right,p[0])
    top=Math.min(top,p[1]);bottom=Math.max(bottom,p[1])
  }
  // Recenter in screen space, including the curvature at the coasts. The
  // country pose is cached and only recomputed for a new market or layout.
  for(let step=0;step<4;step++){
    const project=globeProjection(x,y,1,0,0)
    left=top=Infinity;right=bottom=-Infinity
    for(const {xyz} of parts)for(let i=0;i<xyz.length;i+=3){
      v[0]=xyz[i];v[1]=xyz[i+1];v[2]=xyz[i+2]
      include(project.into(v,point))
    }
    for(const city of cities)include(project.at(city.lon,city.lat))
    if(!Number.isFinite(left))return initial
    const spanX=right-left,spanY=bottom-top
    z=Math.max(1.38,Math.min(initial.z*1.28,width*.88/(spanX*unit),(height-reserve)*.82/(spanY*unit)))
    // If a row of island maps needs space, shift the geographical center
    // south. All dots, rings, labels and hit tests keep a single projection.
    // The full-map controls occupy the right edge on a phone. Shift
    // the camera in projected space rather than translating the canvas.
    const u=(left+right)/2+rail/(2*z*unit)
    const d=(top+bottom)/2+reserve/(2*z*unit)
    if(step===3||Math.hypot(u,d)<.00001)break
    const center=project.inverse(u,d)
    if(!center)break
    ;[x,y]=center
  }
  return {x,y,z}
}
// Reserve the smallest space that keeps the island cards off the mainland
// pins. First try the lower corners at the full natural scale. This work runs
// on a country or viewport change, never during the animation loop.
function storyOverview(parts,bounds,screen,height,unit,initial,frame){
  const {shapes,cities,groups}=parts
  const {rail=0,top=0}=frame||{}
  const width=screen-rail
  const fit=reserve=>storyCountryCamera(shapes,bounds,cities,width,height,unit,initial,reserve,rail)
  const pose=fit(0)
  if(!groups.length||width<240||height<104)return {pose,boxes:[]}
  const compact=height<(frame?176:165),small=width<570||height<340
  const gap=compact?4:small?7:13
  const w=compact?Math.min(78,Math.round(width*.21)):Math.min(small?106:146,Math.floor((width-4*gap)/3))
  const h=compact||frame&&height<310?48:small?62:86
  const boxes=groups.map((group,i)=>({
    group,x:Math.round(gap+(width-2*gap-w)*(compact?i%2:i/Math.max(1,groups.length-1))),
    y:top+(compact&&i>1?gap:Math.round(height-h-gap)),width:w,height:h
  }))
  // Short landscape and small phone maps have spare room at the sides.
  // Never halve the mainland to create a dedicated row in those views.
  if(compact)return {pose,boxes}
  for(const space of [0,(h+gap)*.55,h+gap]){
    const target=space?fit(space):pose
    const project=globeProjection(target.x,target.y,target.z*unit,screen/2,top+height/2)
    if(space===h+gap)return {pose:target,boxes}
    const covered=([x,y,z],pad)=>z>0&&boxes.some(b=>x>b.x-pad&&x<b.x+w+pad&&y>b.y-pad)
    if(cities.some(p=>covered(project.at(p.lon,p.lat),14)))continue
    // Empty space is a geographic decision as well. A search with no pins
    // must not let a panel cover the southern tip of Spain or the US coast.
    const point=[],v=[]
    if(!shapes.some(({xyz})=>{
      for(let i=0;i<xyz.length;i+=3){
        v[0]=xyz[i];v[1]=xyz[i+1];v[2]=xyz[i+2]
        if(covered(project.into(v,point),6))return true
      }
      return false
    }))return {pose:target,boxes}
  }
}

// Miniature maps are snapshots of the very same coastline data. Rasterize
// once per layout. Small enclaves absent from the source get a pin at the
// recorded coordinate, never an invented outline or an enlarged country.
function islandMap(group,width,height,selected,outline){
  const view=node('canvas','')
  view.setAttribute('aria-hidden','true')
  view.dataset.height=height
  const ratio=Math.min(2,devicePixelRatio||1)
  view.width=Math.ceil(width*ratio);view.height=Math.ceil(height*ratio)
  const g=view.getContext('2d')
  g.scale(ratio,ratio)
  const {places}=group
  const rings=group.enclave?outline?.(group.name)||[]:group.rings
  const first=rings[0]
  if(!first&&!places.length)return view
  const lon=first?(first.west+first.east)/2:places[0].lon
  const lat=first?(first.south+first.north)/2:places[0].lat
  const proj=globeProjection(lon,lat,1,0,0)
  let left=Infinity,top=Infinity,right=-Infinity,bottom=-Infinity
  function include(x,y){
    const p=proj.at(x,y)
    left=Math.min(left,p[0]);right=Math.max(right,p[0])
    top=Math.min(top,p[1]);bottom=Math.max(bottom,p[1])
    return p
  }
  const points=places.map(p=>include(p.lon,p.lat))
  const paths=rings.map(({xy})=>{
    const ring=[]
    for(let i=0;i<xy.length;i+=2)ring.push(include(xy[i]/1000,xy[i+1]/1000))
    return ring
  })
  const scale=Math.min((width-14)/Math.max(.0005,right-left),(height-8)/Math.max(.0005,bottom-top))
  const X=x=>width/2+(x-(right+left)/2)*scale
  const Y=y=>height/2+(y-(bottom+top)/2)*scale
  g.fillStyle=places.length?'#ffcb8333':'#d6c6b224'
  g.strokeStyle=places.length?'#ffcc81ea':'#d6c6b2ba';g.lineWidth=1
  for(const ring of paths){
    g.beginPath()
    for(const [x,y] of ring)g.lineTo(X(x),Y(y))
    g.closePath();g.fill();g.stroke()
  }
  for(let i=points.length-1;i>=0;i--){
    const [x,y]=points[i],main=!i||places[i]===selected
    for(const r of main?[7,4,2]:[1.4]){
      g.fillStyle=r>2?'#ffb25144':main?'#fff5ce':'#ffce87'
      g.beginPath();g.arc(X(x),Y(y),r,0,2*Math.PI);g.fill()
    }
  }
  return view
}
function islandButton(box,active,other,pick,outline){
  const {x,y,width,height,group}=box
  const {places,name}=group,one=places.length===1
  const selected=places.find(p=>p.id===active?.id)
  const named=one?places[0]:selected||places.find(p=>p.id===other?.id)
  const description=named?named.name+' · '+jobCountText(named.n):fmt(places.length)+' cities'
  // An unlit outline is part of the country, not a result or a disabled
  // control. It never steals focus from the map or invents a local job count.
  const button=places.length?action('',()=>{
    if(one)return pick(places[0])
    panel(name,null,{compact:true})
    const list=node('div','','islandCities')
    for(const city of places){
      const row=action('',()=>{dismissPanel();pick(city)},'islandCity')
      row.append(node('span',city.name),node('span',jobCountText(city.n)+' →'))
      list.append(row)
    }
    contents.append(list)
  },'islandCard'):node('div','','islandCard quietCoast')
  const title=!places.length?name+' · No cities with matching jobs':
    one&&name===named.name?description:one?name+' · '+description:'Explore '+fmt(places.length)+' cities in '+name+(named?' · '+description:'')
  if(!places.length)button.setAttribute('role','img')
  button.setAttribute('aria-label',title)
  button.title=title
  if(selected)button.classList.add('featured')
  Object.assign(button.style,{left:x+'px',top:y+'px',width:width+'px',height:height+'px'})
  const compact=height<60
  button.classList.toggle('compact',compact)
  button.classList.toggle('small',height<=65)
  const size=compact?(places.length?19:28):height<=65?29:44
  const caption=node('span','','islandCaption')
  if(one){
    // Use a short local label for narrow maps, but keep the canonical name
    // in the accessible text and open the exact city id in the explorer.
    const short=places[0].name.replace(/^Las Palmas de Gran Canaria$/,'Las Palmas')
    if(short!==name)caption.append(node('span',short))
    if(!compact||short===name)caption.append(node('span',short===name?jobCountText(places[0].n):'· '+mapNumber(places[0].n)))
  }else if(places.length)caption.append(node('span',fmt(places.length)+' cities ›'))

  const label=node('span',name,'islandName')
  if(compact&&one&&places[0].name!==name)label.append(node('span',mapNumber(places[0].n)))
  button.append(label,islandMap(group,width-4,size,selected,outline),caption)
  return button
}


// A city label competes only with nearby dots. Use a single screen grid
// per projection for city labels, neighboring countries and province names.
// Dots arrive in descending job count. The first per cell is a candidate
// for a label. Store the others too, so checking every pin stays exact.
function cityScreenGrid(points,width,height){
  const gap=width<550?30:37
  const cols=Math.floor(width/gap)+1,rows=Math.floor(height/gap)+1
  const heads=new Uint32Array(cols*rows),next=new Uint32Array(points.length)
  const candidates=[]
  for(let i=0;i<points.length;i++){
    const p=points[i],cell=Math.floor(p.x/gap)+Math.floor(p.y/gap)*cols
    const head=heads[cell]
    // 0 is the end of the chain. Retain the highest-ranked pin at its head.
    if(!head){
      candidates.push(p)
      heads[cell]=i+1
    }else{
      next[i]=next[head-1]
      next[head-1]=i+1
    }
  }
  function occupancy(x,y,w,h,all,pad,limit,guard){
    let count=0
    const l=x-pad,r=x+w+pad,t=y-pad,b=y+h+pad
    const left=Math.max(0,Math.floor(l/gap)),right=Math.min(cols-1,Math.floor(r/gap))
    const top=Math.max(0,Math.floor(t/gap)),bottom=Math.min(rows-1,Math.floor(b/gap))
    for(let i=top;i<=bottom;i++)for(let j=left;j<=right;j++){
      for(let k=heads[i*cols+j];k;k=all?next[k-1]:0){
        const p=points[k-1]
        if(p.x>l&&p.x<r&&p.y>t&&p.y<b&&(!guard||guard(p))&&++count>=limit)return count
      }
    }
    return count
  }
  function covers(x,y,w,h,all=false,pad=6){
    return occupancy(x,y,w,h,all,pad,1)>0
  }
  // A hover test needs only the cells within the pick radius. Traverse all
  // pins in them, resolving ties by the original result order, just as a
  // full scan would. Dense markets can have over ten thousand city pins.
  function nearest(x,y,radius){
    const left=Math.max(0,Math.floor((x-radius)/gap)),right=Math.min(cols-1,Math.floor((x+radius)/gap))
    const top=Math.max(0,Math.floor((y-radius)/gap)),bottom=Math.min(rows-1,Math.floor((y+radius)/gap))
    let best=-1,distance=radius*radius
    for(let i=top;i<=bottom;i++)for(let j=left;j<=right;j++){
      for(let k=heads[i*cols+j];k;k=next[k-1]){
        const p=points[k-1],d=(p.x-x)**2+(p.y-y)**2
        if(d<distance||d===distance&&k-1<best){best=k-1;distance=d}
      }
    }
    return points[best]
  }
  return {candidates,covers,nearest,obscured:(box,guard)=>occupancy(box.x,box.y,box.width,box.height,true,3,7,guard)}
}

function cityMap(canvas,pick,still=false,earth,onWorld,neighbor){
  const g=canvas.getContext('2d'),layer=document.createElement('canvas')
  const textWidth=mapTextWidths(g)
  if(!still)mountScenery(canvas,layer)
  const b=layer.getContext('2d')
  let background
  const reduced=matchMedia('(prefers-reduced-motion: reduce)')
  let paintingPhone
  const phone=()=>paintingPhone??(!still&&earth?.flat?.())
  const clamp=(n,a,b)=>Math.max(a,Math.min(b,n)), rad=Math.PI/180
  const ease=t=>{t=clamp(t,0,1);return t*t*(3-2*t)}
  const delta=a=>((a%360)+540)%360-180
  let W,H,unit,base,active=null,alternative,hover=0,country,cities=[],land,sourceLand,project
  let frame=0,dirty=true,suspended=false,stopped=still||reduced.matches,marks=[],boxes=[],drag,shown=false
  let highlights=[],framing=null,scrubbing=false,worldFrame=null,storyFocus=null,savedMarks
  let camera,flight,projectionFade,leaving,top=0,bottom=0,opacity=1,departing=false,safeLeft=0
  let markets,candidate,settle,crossing=null,intentZoom=1,canZoom=false
  let visible=[],previous,blend=1
  // Insets are fixed controls for the selected country, independent of
  // the live geographic pins on the movable part of the map.
  let parts,insets,layout,shownLayout=null,renderedLayout
  let movingCoasts=false,transient=false,coasts
  let pinching=()=>false
  // Compare poses instead of the card visibility. Insets are deliberately
  // hidden in flight, and the sheet can change height before arrival.
  function overviewPose(p){
    return !!(layout&&storyFocus&&p&&p.x===storyFocus.x&&p.y===storyFocus.y&&p.z===storyFocus.z)
  }
  function showInsets(show){
    const next=show&&layout?.length?layout:null
    if(next===shownLayout)return
    shownLayout=next
    // As the map zooms out, the old labels may fade but must not be
    // relaid just because the insets have been retired.
    if(!leaving)anchors=null
    layoutMarks=null;dirty=true
    if(!next){
      if(insets){insets.inert=true;insets.classList.remove('visible')}
      return
    }
    if(!insets){
      insets=node('div','','islandViews')
      canvas.parentElement.append(insets)
    }
    if(renderedLayout!==next){
      insets.replaceChildren(...next.map(box=>islandButton(box,active,alternative,pick,provinces?.outline)))
      renderedLayout=next
    }
    insets.inert=false
    insets.classList.add('visible')
  }
  let vicinity=null,areaDrawn=false,provinces,keptArea=false,roadOnly=false,roadLabels
  const invalidate=()=>{dirty=true;request()}
  const terrain=!still&&neighbor&&typeof mapConfig!=='undefined'&&mapConfig.terrain?
    cityDetail(canvas,mapConfig.terrain,invalidate,()=>vicinity?.retryRoads?.()):null
  const under=(x,y)=>countryAt(visible,project.inverse(x,y))
  function clearHint(){
    clearTimeout(settle);intentZoom=1;canZoom=false
    if(!candidate)return
    candidate=null;neighbor.button.hidden=true
    dirty=true;request()
  }

  let sample=null,neighborBoxes=[],tip,tipTarget,layoutMarks
  const links=new Map()
  // Highlight the existing label in place. Promoting it to the larger
  // neighbour card would move the pointer target as soon as it was hit.
  let litNeighbor=''
  function lightNeighbor(code){
    if(code===litNeighbor)return
    litNeighbor=code
    dirty=true
    request()
  }
  // Carry neighboring labels with the camera. Sample visible land plus a
  // margin so small pans can reuse the same geographic anchors.
  function sampleLand(){
    const gap=clamp(Math.sqrt(W*(H-top-bottom)/1250),17,36)
    const margin=gap*3
    if(sample){
      const [x,y,z]=project.at(sample.lon,sample.lat)
      if(z>.9&&Math.abs(x-W/2)<margin*.8&&Math.abs(y-(H+top-bottom)/2)<margin*.8&&
        Math.abs(camera.z/sample.zoom-1)<.12)return sample.groups
    }
    const groups=new Map(),bands=new Map()
    // Include land just beyond the viewport, filtering polygons by latitude.
    for(let y=top-margin;y<H-bottom+margin;y+=gap){
      for(let x=-margin;x<W+margin;x+=gap){
        const ll=project.inverse(x,y)
        if(!ll)continue
        const band=Math.floor(ll[1])
        if(!bands.has(band))bands.set(band,land.filter(s=>s.south<band+1&&s.north>=band))
        const code=countryAt(bands.get(band),ll)
        if(!code||!markets.get(code)?.n)continue
        if(!groups.has(code))groups.set(code,[])
        groups.get(code).push(ll)
      }
    }
    sample={lon:camera.x,lat:camera.y,zoom:camera.z,groups}
    return groups
  }
  function clearLinks(){
    litNeighbor=''
    for(const entry of links.values())entry.button.remove()
    links.clear()
    neighborBoxes=[]
  }
  // Keep existing labels wherever possible during a drag. A temporary candidate must
  // not displace unrelated countries when the pointer moves.
  function showLinks(){
    if(!neighbor?.links)return
    if(scrubbing||storyCanvas(canvas)||opacity<.65||H-top-bottom<100||leaving||departing){
      clearLinks();return
    }
    // Country buttons have geographic anchors too. Do not resample the
    // coast or move a name to another side of a city during a gesture.
    const holding=holdingLabels()
    const compact=W<550,groups=[]
    const center=holding?null:under(W/2,(H+top-bottom)/2)
    if(holding){
      for(const [code,old] of links)groups.push({code,old,rank:0})
    }else for(const [code,anchors] of sampleLand()){
      if(code===candidate?.code||code===country.code||!markets.get(code)?.n)continue
      const points=[]
      let mx=0,my=0
      for(const ll of anchors){
        const [x,y,z]=project.at(...ll)
        if(z<.05||x<0||x>W||y<top||y>H-bottom)continue
        points.push({x,y,ll});mx+=x;my+=y
      }
      const old=links.get(code)
      if(points.length<(old||code===center?1:2))continue
      const rank=code===center?Infinity:points.length*(old?1.5:1)
      groups.push({code,points,mx:mx/points.length,my:my/points.length,old,rank})
    }
    // City tags, their lines and the explicit change-country prompt win.
    const occupied=boxes.concat(shownLayout||[])
    // Country links are DOM buttons, so they bypass the canvas label
    // checks. Keep the vertical zoom controls fully tappable here too.
    if(phone()&&H>=248)occupied.push({x:W-50,y:H/2-68,width:44,height:136})
    if(candidate){
      const card=neighbor.button.getBoundingClientRect(),map=canvas.getBoundingClientRect()
      occupied.push({x:card.left-map.left,y:card.top-map.top,width:card.width,height:card.height})
    }
    const keep=new Set()
    const height=phone()?36:compact?29:31
    let budget=W*(H-top-bottom)*.16
    const font=(compact?'11':'12')+'px Inter, sans-serif'
    // Reserve already visible names before sampling newly exposed land.
    // Moving a few pixels should not send e.g. Italy down to Sardinia.
    const retained=group=>!!group.old&&!group.old.button.hidden
    if(!holding)groups.sort((a,b)=>Number(retained(b))-Number(retained(a))||b.rank-a.rank)
    for(const {code,points,mx,my,old} of groups){
      const {name,n}=markets.get(code)
      // The response already has national totals for the current search.
      // Keep that number visible before a tap, even on a compact label.
      const count=mapNumber(n)
      const fixed=(compact?60:64)+textWidth('11px Mono, monospace',count)
      let width
      const fits=({x,y},margin=6)=>{
        const left=x-width/2,above=y-height/2
        if(left<margin||left+width>W-margin||above<top+margin||above+height>H-bottom-margin)return false
        const rect={x:left,y:above,width,height}
        if(occupied.some(o=>(left<o.x+o.width+9&&left+width+9>o.x&&above<o.y+o.height+9&&above+height+9>o.y)||
          (o.leader&&crossesLabel(o.leader,rect))))return false
        return !cityGrid(marks).covers(left,above,width,height,true)
      }
      let point
      let title
      if(old){
        title=old.title
        width=Math.ceil(textWidth(font,title)+fixed)
        const [x,y,z]=project.at(...old.ll)
        if(z>.05&&fits({x,y},0))point={x,y,ll:old.ll}
      }
      if(!point&&!holding){
        const dist=p=>(p.x-mx)**2+(p.y-my)**2
        points.sort((a,b)=>dist(a)-dist(b))
        for(title of [name,code]){
          width=Math.ceil(textWidth(font,title)+fixed)
          if(width*height>budget)continue
          point=points.find(p=>fits(p))
          if(point)break
        }
      }
      if(!point)continue
      const entry=old||{button:document.createElement('button')}
      const btn=entry.button
      if(entry.title!==title){
        entry.title=title
        flagLabel(btn,code,title)
        const total=document.createElement('small')
        total.textContent=count
        btn.append(total)
      }
      if(!old){
        btn.dataset.country=code
        btn.title='Explore '+name+' · '+count+(n===1?' job':' jobs')
        btn.setAttribute('aria-label',btn.title)
        btn.onpointerenter=e=>{if(e.pointerType!=='touch')lightNeighbor(code)}
        btn.onpointerleave=()=>{if(litNeighbor===code&&document.activeElement!==btn)lightNeighbor('')}
        btn.onfocus=()=>lightNeighbor(code)
        btn.onblur=()=>{if(litNeighbor===code)lightNeighbor('')}
        btn.onpointerdown=e=>beginDrag(e,entry)
        btn.onclick=()=>confirmNeighbor(null,code,entry)
        btn.onwheel=e=>{e.preventDefault();zoom(wheelFactor(e),entry.x,entry.y)}
        neighbor.links.append(btn)
        links.set(code,entry)
      }
      // A replacement may be far from the only valid location before
      // the gesture. Reveal it in place instead of sliding across water.
      const arriving=old&&(btn.hidden||old.ll!==point.ll)
      Object.assign(entry,point)
      if(btn.hidden)btn.hidden=false
      if(arriving&&!transient&&!holding&&!stopped)btn.animate?.([{opacity:0},{opacity:1}],160)
      const gap=Math.min(point.x-width/2,W-point.x-width/2,point.y-top-height/2,H-bottom-point.y-height/2)
      btn.style.opacity=holding&&!stopped&&gap<6?String(ease(gap/6)):''
      btn.style.left=point.x+'px';btn.style.top=point.y+'px'
      occupied.push({x:point.x-width/2,y:point.y-height/2,width,height})
      budget-=width*height
      keep.add(code)
    }
    neighborBoxes=occupied.slice(boxes.length)
    for(const [code,entry] of links)if(!keep.has(code)){
      if(litNeighbor===code)lightNeighbor('')
      if(holding){if(!entry.button.hidden)entry.button.hidden=true;continue}
      entry.button.remove()
      links.delete(code)
    }
  }
  // A country under the cursor is a preview until a deliberate click or zoom
  // confirms the crossing. Do not fetch a new search on hover.
  function consider(point){
    // A story pan is for looking around. A country under the crosshair
    // must not suggest a filter change until the explorer owns the map.
    if(scrubbing||storyCanvas(canvas)||!neighbor||!shown||leaving||departing||crossing||areaDrawn&&!point)return
    clearHint()
    settle=setTimeout(()=>{
      if(!shown||scrubbing||storyCanvas(canvas)||drag||flight||leaving||departing||crossing||opacity<.65)return
      const x=point?.x??W/2,y=point?.y??(H+top-bottom)/2
      const code=point?under(x,y):centeredCountry(under,country.code,x,y,W,H-top-bottom)
      const entry=markets.get(code)
      if(entry?.n&&code!==country.code){
        candidate=entry
        canZoom=!phone()&&!point&&clearInterior(under,code,x,y,Math.min(W,H-top-bottom))
        const button=neighbor.button
        flagLabel(button.querySelector('strong'),code,entry.name)
        button.querySelector('small').textContent=entry.n.toLocaleString('en-US')+(entry.n===1?' job':' jobs')
        button.lastElementChild.textContent=canZoom?'Zoom in or tap to explore':'Tap to explore'
        button.onclick=()=>confirmNeighbor(null,code,point)
        button.hidden=false
        dirty=true;request()
      }
    },point?0:280)
  }
  function confirmNeighbor(destination,code=candidate?.code,point){
    if(!code||crossing||!shown||leaving)return
    const anchor=point&&project.inverse(point.x,point.y)
    crossing={code,destination,anchor,preview:candidate?.code===code}
    if(document.activeElement===neighbor.button||neighbor.links?.contains(document.activeElement))canvas.focus({preventScroll:true})
    clearHint()
    neighbor.go(code)
  }
  // Compose the target bounds from the current market, city, comparison or radius
  // mode. Exclude distant outlying land when fitting the main view.
  function home(group=framing){
    const story=storyCanvas(canvas)
    const overview=!still&&!group&&(story||(!active&&!vicinity))
    if(overview&&storyFocus){base=storyFocus.z;return storyFocus}
    const shapes=land.filter(s=>s.code===country.code).sort((a,b)=>b.area-a.area)
    let main=shapes[0]
    if(!main){
      const p=cities[0]||country
      main={west:p.lon-.8,east:p.lon+.8,south:p.lat-.8,north:p.lat+.8}
    }
    let {west,east,south,north}=main
    // Include nearby islands in the frame but avoid shrinking the mainland
    // to the size of a dot to include an overseas territory.
    const extra=Math.max(.4,Math.max(east-west,north-south)*.30)
    for(const s of shapes.slice(1)){
      if(s.west>main.east+extra||s.east<main.west-extra||s.north<main.south-extra||s.south>main.north+extra)continue
      west=Math.min(west,s.west);east=Math.max(east,s.east)
      south=Math.min(south,s.south);north=Math.max(north,s.north)
    }
    const bounds={US:[-125,-66,24,50],ES:[-9.6,4.6,35.65,43.9],GB:[-8.6,2,49.8,58.8],JP:[129,146,30,46],NZ:[166,179,-47,-34],RU:[26,155,42,71],ID:[95,141,-11,6],PT:[-9.7,-6,36.8,42.15],FR:[-5.3,9.7,41.1,51.2],CA:[-134,-54,42,62],IT:[6.5,18.6,36.6,47.3]}
    if(bounds[country.code])[west,east,south,north]=bounds[country.code]
    const x=(east+west)/2,y=(north+south)/2
    const fac=Math.max(.24,Math.cos(y*rad))
    base=Math.max(1.65,Math.min(W*.84/(fac*Math.max(.1,east-west)),(H-top-bottom)*.76/Math.max(.1,north-south))/(unit*rad))
    const focus={x,y,z:base}
    if(overview){
      parts??=storyParts(country.code,shapes,cities)
      const area=[west,east,south,north]
      if(story||parts.groups.length){
        const frame=story?null:{top,rail:phone()&&H>=248?54:0}
        const {pose,boxes}=storyOverview(parts,area,W,H-top-bottom,unit,focus,frame)
        layout=boxes
        base=pose.z
        return storyFocus=pose
      }
    }
    if(vicinity)return vicinity.focus(W,H,top,bottom,unit,base)
    if(active){
      const rx=delta(active.lon-x),ry=active.lat-y
      const outside=Math.abs(rx)*fac*base*unit*rad>W*.45||Math.abs(ry)*base*unit*rad>(H-top-bottom)*.44
      const shift=outside?1:still?0:.46
      focus.x+=shift*rx;focus.y+=shift*ry
      focus.z*=outside?2:still?1:1.24
    }
    if(group?.length){
      // A shared bounding box also handles pairs straddling the date line.
      const origin=group[0].lon
      const xs=group.map(p=>delta(p.lon-origin)),ys=group.map(p=>p.lat)
      focus.x=origin+(Math.min(...xs)+Math.max(...xs))/2
      focus.y=(Math.min(...ys)+Math.max(...ys))/2
      const dx=Math.max(2,Math.max(...xs)-Math.min(...xs))*Math.cos(focus.y*rad)
      const dy=Math.max(2,Math.max(...ys)-Math.min(...ys))
      base=focus.z=Math.max(1.65,Math.min(W*.54/dx,(H-top-bottom)*.55/dy)/(unit*rad))
    }
    return focus
  }
  // Travel starts at the currently drawn camera. An interrupted zoom can retarget
  // without first snapping to its previous destination.
  const flightSpan=()=>Math.min(W,Math.max(100,H-top-bottom-56))/unit
  function flatTravel(to,kind){
    const distance=Math.abs(Math.log(to.z/camera.z))
    const ms=clamp(520+distance*98,620,1140)
    // Keep fading the projections even if the user takes over mid-flight.
    // On reversal, begin at the currently painted opacity.
    const entering=kind==='enter'
    projectionFade={start:null,from:opacity,to:entering?1:0,ms:ms*.48,wait:ms*(entering?.12:.40)}
    if(opacity>0&&opacity<1)projectionFade.wait=0
    travel(to,ms,kind)
  }
  function travel(to,ms,kind,path){
    if(kind!=='wheel')clearHint()
    flight={from:{...camera},to,ms,start:null,kind,path}
    dirty=true;request()
  }
  function advance(now){
    const {from,to,ms,kind,path}=flight
    if(flight.start===null)flight.start=now
    const t=stopped?1:clamp((now-flight.start)/ms,0,1)
    flight.progress=t
    if(path&&t<1){
      camera=path.at(ease(t))
      dirty=true
      return
    }
    // Settle the rotation before the tight part of the zoom. Exponential
    // distance keeps the apparent speed even for islands and city states.
    const arrival=kind==='enter'
    const zoom=ease(arrival?Math.max(0,(t-.09)/.91):t)
    const z=from.z*Math.pow(to.z/from.z,zoom)
    // Interpolate the center in inverse scale so a tapped town does not
    // swing off screen as the distance between markers grows.
    if(kind==='focus'||kind==='cross'||phone()&&(arrival||kind==='exit')){
      camera=cameraBetween(from,to,ease(t))
    }else{
      const turn=ease(kind==='transfer'?(t-.25)/.50:arrival?t/.70:t)
      camera={x:from.x+delta(to.x-from.x)*turn,y:from.y+(to.y-from.y)*turn,z}
    }
    if(kind==='transfer')camera.z=t<.5?from.z**(1-ease(t/.48)):to.z**ease((t-.52)/.48)
    if(t===1){
      camera={...to};flight=null
      if(kind==='wheel')finishLabelMotion()
      if(!candidate&&kind!=='exit')consider()
    }
    dirty=true
  }
  function request(roads=false){
    if(still||!shown||document.hidden)return
    // A real map update always takes priority over an animation tick,
    // even if the tick already reserved the next animation frame.
    if(frame){if(roads!==true)roadOnly=false;return}
    roadOnly=roads===true
    frame=requestAnimationFrame(draw)
  }
  // A navigation can measure the split sheet then restore the map within
  // a single frame. If the final size equals the last notification, no
  // ResizeObserver callback follows. Confirm that intermediate measurement
  // once, before projecting pins or updating the shared road overlay.
  let confirmSize=false
  function resize(keepCamera=false,afterLayout=false){
    if(afterLayout)confirmSize=false
    const w=still?canvas.width:canvas.clientWidth,h=still?canvas.height:canvas.clientHeight
    if(!w||!h||!country)return
    const next=surfaceFrame(layer,w,h)
    if(W===w&&H===h&&background.width===next.width&&background.height===next.height&&background.y===next.y)return
    if(!still&&!afterLayout)confirmSize=true
    background=next
    anchors=sample=null
    clearHint()
    const oldBase=base,oldUnit=unit
    const wasOverview=overviewPose(camera)&&!storyCanvas(canvas)
    const returning=overviewPose(flight?.to)&&!storyCanvas(canvas)
    W=w;H=h;unit=globeRadius(W,H)
    worldFrame=storyFocus=null
    if(!still){
      top=canvas.previousElementSibling.offsetHeight
      bottom=canvas.nextElementSibling.offsetHeight
      safeLeft=canvas.closest?.('.horizon .stage')&&next.wide&&next.y===0?
        Math.max(0,Math.min(next.width*.45,680)+next.x):0
    }
    const ratio=still?1:Math.min(devicePixelRatio||1,w<550?1.6:1.75)
    sizeSurface(canvas,ratio,{width:W,height:H})
    sizeSurface(layer,background.wide?Math.min(ratio,1.5):ratio,background)
    const focus=home()
    if(shownLayout&&layout&&storyCanvas(canvas))showInsets(true)
    if(wasOverview&&!flight&&!drag&&!keepCamera){
      // A taller sheet, device rotation or desktop resize changes both
      // the country scale and the rectangles reserved for its insets.
      camera={...focus}
      showInsets(true)
    }else if(keepCamera&&camera&&oldUnit){
      // The toolbar or sheet can resize during selection. Start the new
      // flight at the current projected scale, not at its destination.
      camera.z*=oldUnit/unit
    }else if(vicinity&&!leaving&&!drag){
      if(flight){
        flight.to=focus
        if(flight.path)flight.path=cityFlight(flight.from,focus,flightSpan())
      }
      else camera=focus
    }else if(returning||flight?.kind==='enter')flight.to=focus
    else if(camera&&oldBase&&!flight)camera.z*=base/oldBase
    dirty=true;request()
  }
  const dot=(ctx,x,y,r,color)=>{
    ctx.beginPath();ctx.arc(x,y,r,0,2*Math.PI);ctx.fillStyle=color;ctx.fill()
  }
  function halo(ctx,x,y,r,opacity){
    const light=ctx.createRadialGradient(x,y,0,x,y,r)
    light.addColorStop(0,'rgba(255,172,62,'+opacity+')');light.addColorStop(1,'#ff912a00')
    ctx.fillStyle=light;ctx.fillRect(x-r,y-r,2*r,2*r)
  }
  // A single repeated tile replaces thousands of clipped fillRect calls
  // on every pan. Keep the lighter story and province tints distinct.
  let dotTile
  function dotPattern(gap,ink){
    if(dotTile?.gap===gap&&dotTile.ink===ink)return dotTile.pattern
    const stamp=document.createElement('canvas')
    stamp.width=stamp.height=gap
    const paint=stamp.getContext('2d')
    paint.fillStyle=ink
    paint.fillRect(0,0,1.3,1.3)
    const pattern=b.createPattern(stamp,'repeat')
    dotTile={gap,ink,pattern}
    return pattern
  }
  // The same simplification serves the background and the selected country.
  function outline(s,r,cx,cy,clip){
    const v=coasts?coasts.coastline(s,r,transient):s.xyz
    traceGlobeRing(b,project,v,r,cx,cy,clip)
  }
  // Coastlines and the graticule share one cached surface. City lights and label
  // changes are painted separately on the overlay.
  function paint(){
    transient=!!(scrubbing?movingCoasts:flight||drag?.moved||pinching())
    dirty=false
    areaDrawn=false;roadLabels=null
    // While zooming, the enlarged globe and these coastlines share the
    // same center and radius, expressed in the city canvas's local space.
    const r=(worldFrame?.radius??unit)*camera.z
    const cx=worldFrame?worldFrame.x-worldFrame.left:W/2
    const cy=(worldFrame?worldFrame.y-worldFrame.top:H/2)+(top-bottom)*opacity/2
    const scale=r*rad
    project=globeProjection(camera.x,camera.y,r,cx,cy)
    const {x:left,y:upper,width:extent,height:tall,wide}=background
    // Clip only the drawing commands. Keep full rings for picking and
    // neighbouring-country navigation. The margin covers joins and stroke.
    const clip={left:left-cx-8,right:left+extent-cx+8,top:upper-cy-8,bottom:upper+tall-cy+8}
    b.clearRect(left,upper,extent,tall)
    marks=[]
    if(opacity===0){terrain?.hide();return}
    const detail=terrain?.view({
      code:country.code,origin:active,enabled:!storyCanvas(canvas)&&!scrubbing&&!leaving&&!departing&&!framing,
      lon:camera.x,lat:camera.y,r,cx,cy,W,H,top,bottom:Math.max(bottom,vicinity?.terrainInset?.(r)||0),
      ratio:Math.min(devicePixelRatio||1,W<600?1.5:1.35),moving:transient||!!previous,
      instant:stopped,project
    })||0
    const radius=Math.asin(Math.min(1,Math.hypot(cx-left,Math.max(cy-upper,upper+tall-cy))/r))
    const {a,c,d,e}=project.axes
    visible=land.filter(s=>((s.x*a+s.z*c)*e+s.y*d)>=Math.cos(Math.min(Math.PI,radius+s.cap)))
    b.save()
    if(radius>=Math.PI/2){
      b.beginPath();b.arc(cx,cy,r,0,2*Math.PI);b.clip()
    }
    const water=b.createRadialGradient(cx,cy,0,cx,cy,Math.max(W,H)*.7)
    water.addColorStop(0,'#1b150e');water.addColorStop(1,'#090908')
    b.fillStyle=water;b.fillRect(left,upper,extent,tall)
    if(detail){
      b.globalAlpha=detail;b.fillStyle='#122c42';b.fillRect(left,upper,extent,tall);b.globalAlpha=1
    }
    b.beginPath()
    const painted=[]
    for(const s of visible){
      // A cap bounds every point on a ring. Orthographic projection
      // cannot increase chord lengths. Reject rings outside the viewport
      // before tracing thousands of invisible vertices. Picking continues
      // to use the original spherical candidates, including the horizon.
      const u=s.x*a+s.z*c,span=s.cap*r
      if(transient&&span<.6+mapMotion.level*.5&&s.code!==country.code)continue
      const x=(s.x*c-s.z*a)*r,y=(u*d-s.y*e)*r
      if(x+span<clip.left||x-span>clip.right||y+span<clip.top||y-span>clip.bottom)continue
      painted.push(s)
      outline(s,r,cx,cy,clip)
    }
    b.fillStyle='#171615';b.fill()
    b.strokeStyle=wide?'#ffdba245':'#ffdba22b';b.lineWidth=.8;b.stroke()
    // Use the accurate shoreline, including inlets invisible on the world
    // mesh. Keep administrative borders and all live search controls above it.
    if(detail){
      b.globalAlpha=detail
      terrain.paint(b,project,r)
      b.globalAlpha=1
    }
    function emphasize(code,alpha,preview=false,regions=provinces){
      if(alpha<=0)return
      b.save();b.globalAlpha=alpha
      b.beginPath()
      for(const s of painted)if(s.code===code)outline(s,r,cx,cy,clip)
      const amount=code===country.code&&!preview?detail:0
      // Administrative boundaries can run down the middle of a lake.
      // Let the detailed shoreline replace all regional tints together.
      if(amount<1){
        b.globalAlpha=alpha*(1-amount)
        b.fillStyle=preview?'#ffbc542e':regions?'#211a12':'#291d11';b.fill()
        b.strokeStyle=preview?'#ffca78c9':'#e79f51b5';b.lineWidth=1.15;b.stroke()
      }
      if(!preview){
        b.clip()
        if(amount<1){
          const gap=W<520?5:7
          const ink=regions&&!scrubbing?'#ffcb7531':'#ffcb7542'
          const texture=!still&&dotPattern(gap,ink)
          if(texture){
            b.fillStyle=texture
            b.fillRect(left,upper,extent,tall)
          }else{
            b.fillStyle=ink
            for(let y=Math.ceil(upper/gap)*gap;y<upper+tall;y+=gap)
              for(let x=Math.ceil(left/gap)*gap;x<W;x+=gap)b.fillRect(x,y,1.3,1.3)
          }
        }
        b.globalAlpha=alpha*(1-amount*(vicinity ? .66 : .36))
        // Use the country clip so higher-resolution provincial edges never
        // extend into the sea or into a neighbouring country's territory.
        if(code===country.code||previous?.trip)regions?.paint(b,project,r,cx,cy,radius,clip,1-amount)
      }
      b.restore()
    }
    if(previous)emphasize(previous.code,1-blend,false,previous.provinces)
    emphasize(country.code,blend)
    if(previous?.preview)emphasize(country.code,1-blend,true)
    if(litNeighbor&&!crossing)emphasize(litNeighbor,1,true)
    else if(candidate||crossing)emphasize((candidate||crossing).code,1,true)
    const grid=10**Math.floor(Math.log10(140/scale))
    const step=grid*([1,2,5,10].find(v=>v*grid*scale>65)||10)
    const span=radius/rad+step
    const width=Math.min(180,span/Math.max(.01,Math.cos((Math.min(89,Math.abs(camera.y)+span))*rad)))
    const west=camera.x-width,east=camera.x+width
    const south=Math.max(-90,camera.y-span),north=Math.min(90,camera.y+span)
    b.beginPath()
    function gridLine(fixed,start,end,parallel){
      let pen=false
      const segments=Math.min(240,Math.ceil((end-start)/step*6))
      for(let i=0;i<=segments;i++){
        const angle=start+(end-start)*i/segments
        const [u,v,z]=parallel?project.at(angle,fixed):project.at(fixed,angle)
        if(z<0){pen=false;continue}
        if(pen)b.lineTo(u,v);else b.moveTo(u,v)
        pen=true
      }
    }
    for(let x=Math.ceil(west/step)*step;x<east;x+=step)gridLine(x,south,north,false)
    for(let y=Math.ceil(south/step)*step;y<north;y+=step)gridLine(y,west,east,true)
    b.globalAlpha=1-detail*.71
    b.lineWidth=wide?.8:.6;b.strokeStyle=wide?'#ffdeab2e':'#ffeed81c';b.stroke()
    b.restore()
    if(previous)previous.marks=paintCities(previous.cities,1-blend,cx,cy,r)
    // Each place has a single target. The insets own the detached cities
    // while the country overview is open. City views use the full projection.
    marks=paintCities(shownLayout?parts.cities:cities,blend,cx,cy,r,vicinity?.highlighted?.(r))
    if(vicinity&&!leaving){
      const tags=vicinity.paint(b,project,r,marks,flight?.progress??1,!!flight?.path,detail,cityGrid,transient,textWidth)
      if(tags){
        areaDrawn=true
        boxes=tags;tip=tipTarget=layoutMarks=null
        if(links.size)clearLinks()
      }
    }
    // Both zoom levels share this background. Resolve higher priority
    // labels once, then fill only the remaining space with region names.
    // Reuse the backing surface as city pulses animate in the foreground.
    const outgoing=previous?.trip&&blend<.35?previous:null
    const regions=outgoing?outgoing.provinces:provinces
    const captionAlpha=previous?.trip?(outgoing?1-ease(blend/.35):ease((blend-.45)/.55)):previous?0:1
    if((regions?.ready||detail&&vicinity)&&captionAlpha>0&&!leaving&&opacity>.55&&!awaitingLabels()){
      const dots=outgoing?outgoing.marks:marks
      if(!areaDrawn)prepareLabels(dots,outgoing?outgoing.active:active,camera.z>(outgoing?outgoing.base:base)*.42)
      const bounds={left:safeLeft,top,right:W-(phone()&&H>=248?55:6),grid:cityGrid(dots),hold:holdingLabels(),textWidth,
        floor:vicinity?.floor??(H-(safeLeft?90:bottom)-(vicinity?56:0)),narrow:W<550}
      if(areaDrawn)bounds.roadPlan=vicinity.roadPlan
      // Landmarks may avoid each other, but a temporary job preview
      // must always take precedence over a road or province caption.
      const reserved=areaDrawn?vicinity.occupied.slice():boxes.concat(neighborBoxes,shownLayout||[])
      b.globalAlpha=captionAlpha
      // Keep the near archipelago on the main projection. A quiet caption
      // identifies the islands when there is no corresponding city marker.
      if(shownLayout&&country.code==='ES'&&!parts.baleares){
        const [x,y]=project.at(2.94,39.6)
        b.save()
        b.font='500 '+(bounds.narrow?10:11)+'px Inter, sans-serif'
        b.textAlign='center';b.textBaseline='middle'
        b.fillStyle='#edd8b7b8'
        const width=b.measureText('BALEARES').width+8
        for(const dy of [1,-1]){
          const box={x:clamp(x-width*.5,bounds.left,bounds.right-width),y:y+dy*r*rad*.98+(dy>0?4:-18),width,height:14}
          if(box.y<bounds.top||box.y+14>bounds.floor||!labelFits(box,reserved)||dots.some(m=>containsPoint(box,m.x,m.y,6)))continue
          b.fillText('BALEARES',box.x+width/2,box.y+7)
          reserved.push(box)
          break
        }
        b.restore()
      }
      if(detail&&vicinity)terrain.references(b,project,r,bounds,reserved,detail)
      if(regions?.ready)regions.names(b,project,r,bounds,reserved,dots)
      if(areaDrawn)roadLabels=reserved
      b.globalAlpha=1
    }
  }
  // A city's coordinates and relative importance do not change during a
  // pan. Precompute them once per result array. Cache only local display
  // objects, never write screen coordinates onto cached search results.
  const projectedCities=new WeakMap()
  function cityPoints(cities){
    let points=projectedCities.get(cities)
    if(!points){
      const peak=Math.log1p(Math.max(2,cities[0]?.n||0))
      points=cities.map(city=>{
        const lon=city.lon*rad,lat=city.lat*rad,cos=Math.cos(lat)
        return {
          x:cos*Math.sin(lon),y:Math.sin(lat),z:cos*Math.cos(lon),
          size:1.4+4.4*Math.log1p(city.n)/peak,
          mark:{...city,x:0,y:0,r:0,screenIndex:-1}
        }
      })
      projectedCities.set(cities,points)
    }
    return points
  }
  function paintCities(cities,alpha,cx,cy,radius,highlighted){
    const marks=[]
    b.globalAlpha=alpha
    const {a,c,d,e}=project.axes,scale=W<500?.72:1
    for(const p of cityPoints(cities)){
      const u=p.x*a+p.z*c
      if(p.y*d+u*e<=0)continue
      const x=cx+radius*(p.x*c-p.z*a),y=cy+radius*(u*d-p.y*e)
      if(x<0||y<0||x>W||y>H)continue
      const m=p.mark
      m.x=x;m.y=y;m.r=p.size*scale
      m.screenIndex=marks.length
      marks.push(m)
    }
    b.globalCompositeOperation='source-over'
    // The dimmest pins share two colours. Short runs keep the natural
    // brightness of dense clusters while avoiding thousands of paint calls.
    // Positions, radii, ordering and the full set of tap targets stay intact.
    let start=marks.length-1
    if(!still&&start>400){
      const size=32,stamping=transient&&mapMotion.level>0,halfSide=Math.sqrt(Math.PI)/2
      while(start>60){
        b.fillStyle=start>200?'#ffbf6a9c':'#fcb556ca'
        const end=Math.max(start>200?200:60,start-size)
        const last=start
        let muted=false
        b.beginPath()
        while(start>end){
          const m=marks[start--]
          if(highlighted&&!highlighted.has(m.id)){muted=true;continue}
          const radius=Math.max(.7,m.r*.56)
          if(stamping&&radius<1){
            // An equal-area stamp for the dimmest subpixel dots only.
            const half=halfSide*radius
            b.rect(m.x-half,m.y-half,2*half,2*half)
          }else{
            b.moveTo(m.x+radius,m.y)
            b.arc(m.x,m.y,radius,0,Math.PI*2)
          }
        }
        b.fill()
        // Preserve the budget distinction even for batched pins in
        // metropolitan areas. Keep their hit areas and ranking intact.
        if(muted){
          b.fillStyle='#e3bf89a3';b.beginPath()
          for(let j=last;j>end;j--){
            const m=marks[j]
            if(highlighted.has(m.id))continue
            const radius=Math.max(1.7,m.r*.62)
            b.moveTo(m.x+radius,m.y);b.arc(m.x,m.y,radius,0,Math.PI*2)
          }
          b.fill()
        }
      }
    }
    for(let i=start;i>=0;i--){
      const {x,y,id}=marks[i]
      let r=marks[i].r
      if(highlighted&&!highlighted.has(id)){
        // Keep the full hit target. The dot still opens a neighbouring
        // city, but it does not contribute to this budget's total.
        dot(b,x,y,Math.max(1.7,r*.62),'#e3bf89a3')
        continue
      }
      if(i<32){
        // Fade overlapping glows continuously as the map scales. Only
        // the 32 brightest pins have halos, so even Paris stays bounded.
        let space=1
        if(highlighted&&id!==active?.id){
          for(let j=0;j<Math.min(32,marks.length);j++){
            const p=marks[j]
            if(i===j||!highlighted.has(p.id))continue
            const reach=(p.r+r)*2.25
            space=Math.min(space,((p.x-x)**2+(p.y-y)**2)/(reach*reach))
          }
          r*=.66+.34*space
        }
        halo(b,x,y,r*4,.12+.24*space)
      }
      if(i>60){
        dot(b,x,y,Math.max(.7,r*.56),i>200?'#ffbf6a9c':'#fcb556ca')
        continue
      }
      dot(b,x,y,r*1.6,'#fa9e3326');dot(b,x,y,r*.84,'#ffbf5bcd')
      if(i<40)dot(b,x,y,r*.45,'#fff6d2')
    }
    b.globalAlpha=1
    return marks
  }
  // During a country change the outgoing and incoming label sets
  // coexist. Each new projection gets its own array and grid.
  const layoutGrids=new WeakMap()
  function cityGrid(points){
    let grid=layoutGrids.get(points)
    if(!grid){
      grid=cityScreenGrid(points,W,H)
      layoutGrids.set(points,grid)
    }
    return grid
  }
  const slots=[[1,-1],[-1,-1],[1,1],[-1,1],[0,-1],[0,1],[1,0],[-1,0],[0,-2],[0,2]]
  function mapEdges(){
    return {left:safeLeft+7,right:W-(phone()&&H>=248?55:7),top:top+4,bottom:(vicinity?.floor??(H-(safeLeft?90:bottom)))-4}
  }
  // Keep the side of an existing label during a drag whenever it fits.
  // Pointer hover can borrow spare space but never reranks the layout.
  function placeCity(m,selected,marks,strategy,grid,prior,keepClear){
    const small=W<550
    const title=m.name.length>26?m.name.slice(0,24)+'…':m.name
    const count=mapNumber(m.n)
    const font='560 '+(small?11:14)+'px Inter, sans-serif',mono=(small?10:12)+'px Mono, monospace'
    // Identify each country in comparisons, and the focal city in the story.
    const icon=(framing||selected)&&hasFlag(m.country)?(small?12:16):0
    const inset=icon?icon+6:0
    const text=textWidth(font,title)+inset
    const reading=strategy==='hover'&&vicinity&&m.id!==active?.id
    const detail=reading?vicinity.describe(m):''
    const width=reading?Math.max(text,textWidth(mono,detail))+(small?16:22):text+textWidth(mono,count)+(small?22:31)
    const height=reading?(small?42:48):phone()?32:small?24:32
    const metrics={m,small,title,count,font,mono,icon,inset,text},bounds=mapEdges()
    if(strategy!=='normal'){
      // Neighbour links are laid out after the persistent city tags.
      // Only a transient hover label must avoid their old positions.
      const fixed=strategy==='priority'
      // The selected city's card and edge controls are HTML overlays. A
      // label behind either is as unhelpful as a missing one. Reserve both.
      const reserved=areaDrawn?vicinity.occupied.filter(b=>b.width>8):
        boxes.concat(fixed?[]:neighborBoxes,shownLayout||[])
      let box=hoverBox(m,width,height,bounds,reserved,marks,fixed&&small)
      if(!box&&reading){
        // A very short split map may have room for a single line only.
        const compact=text+textWidth(mono,count)+(small?22:31)
        const flat=hoverBox(m,compact,30,bounds,reserved,marks,true)
        if(flat)return {...flat,...metrics}
      }
      return box&&{...box,...metrics,detail}
    }
    const pad=small?10:17
    for(const slot of prior?[prior,...slots]:slots){
      const [side,vert]=slot
      if(Math.abs(vert)>1&&!small)continue
      const raw=m.x+side*pad-width*(1-side)/2
      if(side&&(raw<bounds.left||raw+width>bounds.right))continue
      const x=clamp(raw,bounds.left,bounds.right-width)
      const y=m.y+vert*pad-height*(1-vert)/2
      if(x<bounds.left||x+width>bounds.right||y<bounds.top||y+height>bounds.bottom||(x<m.x&&x+width>m.x&&y<m.y&&y+height>m.y))continue
      if(!selected&&grid.covers(x,y,width,height))continue
      const box={x,y,width,height,slot,...metrics}
      if(keepClear&&containsPoint(box,keepClear.x,keepClear.y,7))continue
      const leader=box.leader=labelLeader(m.x,m.y,box,7,boxes)
      if(!leader||shownLayout&&!labelFits(box,shownLayout,leader))continue
      boxes.push(box);return box
    }
  }
  function drawCity(box,selected){
    const {x,y,width,height,leader,m,small,title,count,font,mono,icon,inset,text}=box
    g.strokeStyle=selected?'#ffd289':'#d1974bb0';g.lineWidth=1
    if(leader){g.beginPath();g.moveTo(m.x,m.y);g.lineTo(leader.x,leader.y);g.stroke()}
    g.beginPath();g.roundRect(x,y,width,height,7)
    g.fillStyle=selected?'#ffcd81':'#100f0df5';g.fill();g.stroke()
    g.textBaseline='middle';g.font=font;g.fillStyle=selected?'#221406':'#fffbf2'
    const start=x+(small?7:10)
    if(icon)drawFlag(g,m.country,start,y+height/2,icon)
    g.fillText(title,start+inset,y+height/2+(box.detail?-8:.5))
    g.font=mono;g.fillStyle=selected?'#422301':'#ffd187'
    if(box.detail)g.fillText(box.detail,start,y+height/2+10)
    else g.fillText(count,x+text+(small?15:21),y+height/2+.5)
  }
  // Advance the camera before projecting any city points. The active area, crossing
  // fade and pins should all refer to the displayed frame.
  function draw(now){
    frame=0
    if(!shown||!W||!H||!camera)return
    if(confirmSize)resize(false,true)
    if(roadOnly&&!dirty&&!flight&&!previous&&!projectionFade&&areaDrawn){
      if(vicinity?.advanceRoads?.(now,stopped||suspended||reduced.matches))request(true)
      return
    }
    // Read the viewport once before touching styles. Label layout and
    // map painting can ask for the projection hundreds of times per frame.
    paintingPhone=phone()
    try{drawFrame(now)}finally{paintingPhone=undefined}
  }
  function drawFrame(now){
    if(!still&&!stopped)mapMotion.sample(now)
    if(flight)advance(now)
    // Keep both sets of lights attached to the moving camera throughout
    // the handoff, even if a drag interrupts the camera movement.
    if(previous){
      previous.start??=now
      // In the story the first frame after the country picker closes
      // still belongs to the origin. Crossfade in flight, then allow time
      // to read the incoming labels as the camera lands.
      const trip=previous.trip
      const t=trip?.path?((now-trip.start)/trip.path.ms-.055)/.66:(now-previous.start)/620
      blend=stopped?1:ease(t)
      if(blend===1)previous=null
      dirty=true
    }
    if(phone()&&projectionFade){
      projectionFade.start??=now
      const {start,ms,wait,from,to}=projectionFade
      const u=stopped?1:ease((now-start-wait)/ms)
      opacity=from+(to-from)*u
      if(u===1)projectionFade=null
      dirty=true
    }else{
      projectionFade=null
      opacity=still?1:phone()?(leaving?0:1):ease((camera.z-1.12)/(Math.min(3.35,base*.96)-1.12))
      if(!phone()&&flight?.kind==='enter')opacity*=ease((now-flight.start)/260)
    }
    if(!still){
      earth.follow(camera.x,camera.y,camera.z,opacity,now,(top-bottom)*opacity/2)
      canvas.parentElement.style.setProperty('--detail',opacity)
    }
    if(!flight&&leaving){const done=leaving;hide();done();return}
    const lighting=provinces?.step(now,stopped)
    if(layout&&!scrubbing&&!storyCanvas(canvas)){
      // Insets belong to the country, not to one exact camera position.
      // Keep the same buttons during a pan, pinch, wheel zoom or reset.
      // Only a new context (world, country, city or comparison) retires them.
      const arriving=flight&&!shownLayout&&flight.kind!=='wheel'
      // When a city is cleared the user may be looking straight at an
      // island. Its real pins must stay in the main view until the visitor
      // explicitly fits the country or zooms back to the national overview.
      if(keptArea&&storyFocus&&camera.z<=base*1.1&&
        Math.hypot(delta(camera.x-storyFocus.x),camera.y-storyFocus.y)*rad*unit*base<Math.min(W,H)*.35)keptArea=false
      showInsets(!keptArea&&!arriving&&!leaving&&!departing&&!projectionFade)
    }
    if(dirty||lighting)paint()
    if(neighbor?.fit&&!transient){
      const offer=!framing&&!leaving&&(keptArea||!!vicinity&&!areaDrawn)
      if(neighbor.fit.hidden===offer)neighbor.fit.hidden=!offer
    }
    g.clearRect(0,0,W,H)
    g.globalAlpha=opacity
    if(!background.wide)g.drawImage(layer,0,0,W,H)
    if(savedMarks&&!scrubbing&&!storyCanvas(canvas)&&opacity>.5){
      for(const m of marks)if(savedMarks.has(m.id)){
        const radius=Math.max(9,m.r+4)
        if(areaDrawn&&boxes.some(box=>containsPoint(box,m.x,m.y,radius)))continue
        selectionRing(g,m.x,m.y,radius)
      }
    }
    let inspect,anchor
    if(areaDrawn){
      vicinity.markSample?.(g,marks,hover,roadLabels)
      const pointed=hover&&marks.find(m=>m.id===hover)
      if(pointed){
        halo(g,pointed.x,pointed.y,22,.75)
        // The neighbourhood used to paint a halo only. Reuse the country
        // tooltip for any dot that isn't already named by the card/tags.
        const named=boxes.find(box=>box.m===pointed)
        if(named){
          tip=tipTarget=null
          g.beginPath();g.roundRect(named.x,named.y,named.width,named.height,9)
          g.strokeStyle='#ffdc96';g.lineWidth=1.5;g.stroke()
        }else if(pointed.id!==active.id)drawPointed(pointed,marks)
        else tip=tipTarget=null
        if(pointerCity===hover&&pointed.id!==active.id&&!flight&&!transient){
          inspect=pointed
          anchor=named||tip
        }
      }else tip=tipTarget=null
    }else{
      if(previous)drawLabels(previous.marks,previous.active,previous.base,1-ease(blend*2.35),now)
      drawLabels(marks,active,base,ease((blend-.35)/.65),now)
    }
    vicinity?.inspectSpot(inspect,anchor,heldSpot)
    const flow=vicinity?.trace?.(now,areaDrawn,hover,tip,roadLabels,stopped||suspended||reduced.matches||transient)
    g.globalAlpha=1
    if((!stopped&&!suspended&&!phone()&&!areaDrawn)||flight||projectionFade||previous||lighting)request()
    else if(flow)request(true)
  }
  // A screen grid is useful when filling empty space, but even a tiny pan
  // changes which city wins each cell. Keep a separate set of named cities.
  // Cache the offset before paintCities mutates the projected coordinates,
  // including the longer leaders used for major hubs such as Paris and Lyon.
  let anchors=null,settleLabels,revealNames=false
  // Flight frames have very different scales. Arrive on the lights, then
  // introduce one final set of names together with the country's insets.
  // Panning, zooming and recentering an existing view keep its anchors.
  // A direct link to a city also passes through the country's zoom
  // level. Don't lay out names and clickable neighbours for a few frames
  // just to replace them with the neighbourhood as the camera lands.
  const awaitingLabels=()=>flight&&flight.kind!=='wheel'&&!anchors&&!framing&&
    (!active||vicinity&&flight.kind==='enter'&&!areaDrawn)&&!still&&!scrubbing&&!storyCanvas(canvas)
  const holdingLabels=()=>!!anchors&&(transient||!!settleLabels)
  // A trackpad can send several short wheel gestures with a small gap in
  // between. Refill vacant slots after the last one, not between ticks.
  function finishLabelMotion(){
    if(!anchors||stopped)return
    clearTimeout(settleLabels)
    settleLabels=setTimeout(()=>{
      settleLabels=null
      if(anchors&&shown){dirty=true;request()}
    },150)
  }
  function retainCityLabels(bounds){
    for(const box of anchors){
      const {m,width,height,dx,dy}=box
      // Only visible marks get their x/y updated. Validate the index
      // against this frame before reusing the exact painted coordinates.
      // A second projection adds rounding error even at a fixed camera.
      if(marks[m.screenIndex]!==m)continue
      const {x:px,y:py}=m
      const x=px+dx,y=py+dy
      // Major hubs near a coast can be exactly flush with the safe edge
      // on phones. Let the leader flex a short distance instead of dropping
      // the label on the very first pixel of a pan.
      const slack=box.priority?Math.min(56,width*.5):0
      const edge=Math.min(x-bounds.left,bounds.right-x-width,y-bounds.top,bounds.bottom-y-height)+slack
      if(edge<0)continue
      box.x=clamp(x,bounds.left,bounds.right-width)
      box.y=clamp(y,bounds.top,bounds.bottom-height)
      // Keep high-priority neighbours together on small screens. Perspective
      // can shrink a five-pixel gap by a few pixels even during a mild pan.
      // Let the shorter of the two axes give way without switching sides.
      if(box.priority){
        for(const other of boxes){
          if(!other.priority)continue
          const ax=box.x+width/2-other.x-other.width/2,ay=box.y+height/2-other.y-other.height/2
          const ox=(width+other.width)/2+5.1-Math.abs(ax),oy=(height+other.height)/2+5.1-Math.abs(ay)
          if(ox<=0||oy<=0||Math.min(ox,oy)>10)continue
          if(ox<oy)box.x=clamp(box.x+Math.sign(ax)*ox,bounds.left,bounds.right-width)
          else box.y=clamp(box.y+Math.sign(ay)*oy,bounds.top,bounds.bottom-height)
        }
      }
      if(containsPoint(box,px,py,6))continue
      if(holdingLabels()&&!stopped)box.strength=ease(edge/box.ramp)
      else if(box.strength<1){
        box.entering=true;box.start=null
        box.from=box.strength
        box.strength=1
      }
      if(box.leader){
        const line=labelLeader(px,py,box,7,boxes)
        if(!line)continue
        box.leader=line
      }else if(!labelFits(box,boxes))continue
      if(shownLayout&&!labelFits(box,shownLayout,box.leader))continue
      boxes.push(box)
    }
  }
  // Build the persistent collision layout when marker geometry changes. Pointer
  // movement can update the temporary label without a full layout pass.
  function prepareLabels(marks,active,visible){
    if(layoutMarks!==marks){
      const waiting=awaitingLabels()
      const prior=new Map()
      if(!previous&&!waiting)for(const box of boxes)if(box.slot)prior.set(box.m.id,box.slot)
      layoutMarks=marks;boxes=[];tip=tipTarget=null
      if(waiting){revealNames=true;return}
      const eligible=visible&&!still&&!previous&&!areaDrawn&&
        (!scrubbing||!movingCoasts||!!anchors)&&(!flight||flight.kind==='wheel'||!!anchors)
      if(!eligible)anchors=null
      if(visible){
        const bounds=mapEdges()
        if(anchors){
          // Reproject only the existing names while moving. Keep off-screen
          // anchors until release so reversing the gesture restores them.
          retainCityLabels(bounds)
          // Seed a new cluster only after every original pin has left
          // the screen. A label grazing an edge must keep its anchor.
          if(!boxes.length&&marks.length&&transient&&!anchors.some(({m})=>marks[m.screenIndex]===m))anchors=null
          else if(holdingLabels()){showLinks();return}
        }
        const retained=boxes.length
        const selected=active&&marks.find(m=>m.id===active.id)
        const grid=cityGrid(marks),candidates=grid.candidates.values()
        const story=still||scrubbing||storyCanvas(canvas)
        // Charge the actual box plus breathing room. A narrow split sheet,
        // a widescreen explorer and the story have different room for type.
        let space=(bounds.right-bounds.left)*(bounds.bottom-bounds.top)*(story?.095:W<550?.18:.14)
        for(const box of boxes)space-=(box.width+16)*(box.height+12)
        const other=marks===previous?.marks?previous.alternative:alternative
        const second=story&&other&&marks.find(m=>m.id===other.id)
        function tryLabel(p,required=false){
          if(retained&&boxes.some(box=>box.m===p))return
          let box=placeCity(p,p===selected,marks,'normal',grid,prior.get(p.id),p===selected?second:null)
          if(!box&&required){
            // In a dense cluster the normal grid can reject all short leaders.
            // Search farther out without covering another label.
            box=placeCity(p,p===selected,marks,story?'hover':'priority')
            if(box)boxes.push(box)
          }
          if(box){
            box.priority=required||p===selected
            space-=(box.width+16)*(box.height+12)
          }
        }
        if(selected)tryLabel(selected,!!second)
        if(second&&second!==selected)tryLabel(second,true)
        // A city near a dense cluster can run out of short label slots.
        // On the settled country view give the two busiest distinct cities
        // first choice of the free space, before naming outlying towns.
        if(!story&&!framing&&!active&&!flight&&!drag&&!previous){
          const hubs=[]
          for(const city of candidates){
            if(hubs.some(m=>Math.hypot(m.x-city.x,m.y-city.y)<(W<550?30:39)))continue
            hubs.push(city)
            if(hubs.length===2)break
          }
          // A coastal hub has fewer label positions than a central one.
          // Reserve the narrow edge first so its leader stays short.
          if(W<550){
            const edge=p=>Math.min(p.x-bounds.left,bounds.right-p.x,p.y-bounds.top,bounds.bottom-p.y)
            hubs.sort((a,b)=>edge(a)-edge(b))
          }
          for(const city of hubs)tryLabel(city,true)
        }
        if(shownLayout&&parts.baleares){
          const island=marks.find(m=>m.id===parts.baleares.id)
          if(island&&island!==selected&&island!==second&&!boxes.some(box=>box.m===island))tryLabel(island,true)
        }
        for(const p of candidates){
          if(space<0)break
          if(p===selected||p===second||boxes.some(({m})=>Math.hypot(p.x-m.x,p.y-m.y)<(W<550?30:39)))continue
          tryLabel(p)
        }
        // Fill holes only once the gesture has finished. Existing labels
        // stay attached to their pins even if their grid cell has changed.
        if(eligible&&(!transient||!anchors)){
          for(let i=retained;i<boxes.length;i++){
            const box=boxes[i]
            box.dx=box.x-box.m.x
            box.dy=box.y-box.m.y
            box.ramp=box.priority?15:clamp(Math.min(box.x-bounds.left,bounds.right-box.x-box.width,
              box.y-bounds.top,bounds.bottom-box.y-box.height),1,15)
            if((anchors||revealNames)&&!stopped)box.entering=true
          }
          revealNames=false
          anchors=boxes
        }
      }
      if(!previous||marks!==previous.marks)showLinks()
    }
  }
  function drawLabels(marks,active,base,alpha,now){
    g.globalAlpha=opacity*alpha*ease((camera.z/base-.42)/.55)
    prepareLabels(marks,active,g.globalAlpha)
    if(!g.globalAlpha)return
    for(const p of marks===previous?.marks?previous.highlights||[]:highlights){
      const [x,y,z]=project.at(p.lon,p.lat)
      if(z<=0)continue
      halo(g,x,y,24,.75);dot(g,x,y,4,'#fff5cd')
      g.beginPath();g.arc(x,y,10,0,Math.PI*2);g.strokeStyle='#ffdc92';g.lineWidth=2;g.stroke()
    }
    const pointed=hover&&marks.find(m=>m.id===hover)
    const focus=pointed||(active&&marks.find(m=>m.id===active.id))
    for(const m of marks.slice(0,12)){
      const t=stopped||phone()?.4:(now/2700+m.id*.43)%1
      g.beginPath();g.arc(m.x,m.y,m.r+2+t*18,0,Math.PI*2);g.strokeStyle='rgba(255,209,127,'+(.55*(1-t))+')';g.stroke()
    }
    if(focus){
      g.strokeStyle='#fff5cc';g.lineWidth=1.6;g.beginPath();g.arc(focus.x,focus.y,10,0,Math.PI*2);g.stroke()
    }
    const opacityBefore=g.globalAlpha
    for(const box of boxes){
      let amount=box.strength??1
      if(box.entering){
        box.start??=now
        const fraction=stopped?1:ease((now-box.start)/160)
        if(fraction<1)request()
        else box.entering=false
        amount*=box.from!=null?box.from+(1-box.from)*fraction:fraction
      }
      box.alpha=opacityBefore*amount
      // WebKit can keep a city name invisible if the first fillText was
      // fully transparent. Keep its slot and fade clock, skip only the paint.
      if(box.alpha<=0)continue
      g.globalAlpha=box.alpha
      drawCity(box,box.m===pointed||box.m.id===active?.id)
    }
    g.globalAlpha=opacityBefore
    drawPointed(pointed,marks)
  }
  function drawPointed(pointed,marks){
    if(tipTarget!==pointed){
      tipTarget=pointed
      tip=pointed&&!boxes.some(box=>box.m===pointed)?placeCity(pointed,false,marks,'hover'):null
    }
    if(tip)drawCity(tip,true)
  }
  function directHit(x,y){
    // The selected pin is drawn on top, even when two city centers are
    // almost coincident or the current filters leave no jobs in the city.
    if(areaDrawn&&active){
      const [cx,cy]=project.at(active.lon,active.lat)
      if(Math.hypot(x-cx,y-cy)<=8)return active
    }
    return boxes.find(t=>(t.alpha??1)>.15&&containsPoint(t,x,y))?.m
  }
  function hit(x,y){
    if(previous?.trip&&blend<.55)return
    const target=directHit(x,y)
    if(target)return target
    // A tooltip can be wider than the gap between neighbouring towns.
    // Prefer a pin directly under the pointer. The rest of the open
    // tooltip stays clickable, but never wins after the pointer has left.
    const nearest=cityGrid(marks).nearest(x,y,14)
    if(nearest&&Math.hypot(nearest.x-x,nearest.y-y)<=5)return nearest
    if(tip&&hover===tip.m.id&&containsPoint(tip,x,y))return tip.m
    return nearest
  }
  // A second tap on the active pin has a separate mobile action. Let the vicinity
  // controller decide whether to reveal the results.
  function selectMark(mark){
    if(vicinity&&mark.id===active?.id)return vicinity.showJobs()
    pick(mark)
  }
  const wheelFactor=e=>Math.exp(-clamp(e.deltaY*(e.ctrlKey?.009:.0025),-.45,.45))
  function zoom(f,x=W/2,y=(H+top-bottom)/2,dx=0,dy=0){
    if(!camera||leaving||departing||crossing)return
    clearTimeout(pendingTip);hover=0

    const target=flight?.kind==='wheel'?flight.to:camera
    const z=clamp(target.z*f,phone()?Math.max(1.62,base*.67):1,Math.max(base*80,(vicinity?.zoom||0)*4))
    if(!phone()&&f<1&&z<Math.max(1.3,base*.73)){
      if(storyCanvas(canvas)){travel(home(),440,'focus');return}
      departing=true;drag=null
      onWorld()
      return
    }
    const change=(1/target.z-1/z)/(unit*rad)
    const pixels=unit*rad*z
    const dest={x:target.x+((x-W/2)*change-dx/pixels)/Math.max(.15,Math.cos(target.y*rad)),
      y:clamp(target.y-(y-(H+top-bottom)/2)*change+dy/pixels,-89.5,89.5),z}
    if(canZoom&&candidate&&f>1&&under(x,y)===candidate.code){
      intentZoom*=f
      if(intentZoom>=1.15){confirmNeighbor(dest);return}
    }else clearHint()
    if(phone()&&arguments.length>3){
      camera=dest;flight=null;dirty=true;request()
    }else if(!flight||flight.kind!=='wheel')travel(dest,150,'wheel')
    else flight.to=dest
  }
  // Crossing a cluster en route to a drag should not flash a succession
  // of tooltips. Named cities respond immediately. Only an unlabelled dot
  // needs a brief dwell, and clicking it never waits for the tooltip.
  let pendingTip,pointerCity=0,heldSpot=false
  function pointAt(x,y){
    const id=hit(x,y)?.id||0
    canvas.style.cursor=id?'pointer':'grab'
    clearTimeout(pendingTip)
    if(hover&&id!==hover&&!heldSpot&&vicinity?.approaching(x,y)){
      // On the way from a dot to its preview, crossing a leader or a
      // neighbouring dot shouldn't make the button vanish under the
      // cursor. A click always hit-tests immediately at its real position.
      pendingTip=setTimeout(()=>{
        if(!drag&&!flight&&shown){pointerCity=hover=hit(x,y)?.id||0;request()}
      },id?100:190)
      return
    }
    pointerCity=id;heldSpot=false
    if(hover===id)return
    const before=hover
    if(!id||areaDrawn||boxes.some(box=>box.m.id===id))hover=id
    else{
      hover=0
      pendingTip=setTimeout(()=>{
        if(shown&&!drag&&!flight&&!pinching()&&hit(x,y)?.id===id){hover=id;request()}
      },110)
    }
    if(before!==hover)request()
  }
  function beginDrag(e,link){
    if(!e.isPrimary||e.button!==0||leaving||departing||crossing)return
    clearTimeout(pendingTip)
    flight=null
    drag={x:e.clientX,y:e.clientY,dx:camera.x,dy:camera.y,link,mark:link?null:hit(e.offsetX,e.offsetY)}
    if(e.pointerType==='touch'&&hover){hover=0;request()}
    if(e.pointerType==='touch'&&drag.mark&&vicinity){
      // A quick tap still flies to the town. Pressing a dot to inspect it
      // must not change the search on release or turn a pinch into a click.
      const start=drag
      pendingTip=setTimeout(()=>{
        if(drag===start&&!start.moved&&!pinching()){
          // A close group can sit underneath the city-centre glow.
          // A deliberate hold can still inspect the nearest distinct dot.
          const dot=start.mark.id===active?.id?cityGrid(marks).nearest(e.offsetX,e.offsetY,8):null
          start.inspect=heldSpot=true;pointerCity=hover=(dot||start.mark).id;request()
        }
      },330)
    }
    // Keep the gesture on the canvas if a label moves out of view.
    canvas.setPointerCapture(e.pointerId)
  }
  // A hidden canvas should have no outstanding animation or neighbor controls. Keep
  // the decoded geography for returning to this view.
  function hide(){
    terrain?.hide()
    keptArea=false
    if(neighbor?.fit)neighbor.fit.hidden=true
    clearTimeout(pendingTip);clearTimeout(settleLabels);settleLabels=null
    showInsets(false);revealNames=false;anchors=parts=layout=storyFocus=renderedLayout=null
    insets?.replaceChildren()
    vicinity?.hide();vicinity=null;areaDrawn=false
    provinces?.clear()
    clearHint();crossing=null;previous=null;blend=1
    sample=null;clearLinks()
    scrubbing=false;worldFrame=null;highlights=[];framing=null;shown=false;flight=null;leaving=null;departing=false;hover=0;drag=null
    if(frame)cancelAnimationFrame(frame)
    frame=0;projectionFade=null
    earth?.release()
  }
  if(!still){
    document.fonts?.ready.then(()=>{textWidth.clear();layoutMarks=null;request()})
    if(!flagSheet.width)flagSheet.addEventListener('load',request,{once:true})
    if(neighbor){
      neighbor.button.addEventListener('wheel',e=>{
        e.preventDefault()
        zoom(wheelFactor(e),W/2,(H+top-bottom)/2)
      },{passive:false})
    }
    pinching=mapPinch(canvas,zoom,()=>{drag=null})
    canvas.onpointerdown=e=>beginDrag(e)
    canvas.onpointermove=e=>{
      if(!e.isPrimary||leaving)return
      if(!drag){
        if(!awaitingLabels())pointAt(e.offsetX,e.offsetY)
        return
      }
      const x=e.clientX-drag.x,y=e.clientY-drag.y
      if(!drag.moved&&beginMapDrag(canvas,e,drag)){drag.moved=true;clearHint()}
      if(!drag.moved)return
      const scale=unit*camera.z*rad
      camera.x=drag.dx-x/(scale*Math.max(.15,Math.cos(drag.dy*rad)))
      camera.y=clamp(drag.dy+y/scale,-89.5,89.5)
      hover=0;dirty=true;request()
    }
    canvas.onpointerup=e=>{
      clearTimeout(pendingTip)
      if(drag?.inspect&&!drag.moved){
        // Keep the label visible briefly after the finger moves out of
        // the way. A new tap, pan or pinch cancels the reading immediately.
        const id=hover
        pendingTip=setTimeout(()=>{if(hover===id){hover=0;request()}},vicinity?.inspecting?10000:1800)
        drag=null;request();return
      }
      if(drag&&!drag.moved&&drag.link)confirmNeighbor(null,drag.link.button.dataset.country,drag.link)
      else if(drag&&!drag.moved&&phone()&&chooseTouchPoint(e.offsetX,e.offsetY,
        directHit(e.offsetX,e.offsetY),marks,null,selectMark)){
        clearHint()
      }else if(drag&&!drag.moved&&drag.mark&&(!storyCanvas(canvas)||opacity>.8))selectMark(drag.mark)
      else if(drag&&!drag.moved){
        const x=e.offsetX,y=e.offsetY
        if(under(x,y)!==country.code&&markets.has(under(x,y)))consider({x,y})
        else clearHint()
      }
      if(drag?.moved){dirty=true;finishLabelMotion();consider()}
      else if(!drag&&transient&&!pinching()){dirty=true;finishLabelMotion()}
      drag=null;hover=0;request()
    }
    canvas.onpointerleave=e=>{
      if(e.pointerType==='touch'&&!drag&&hover)return
      if(e.relatedTarget?.closest?.('.townPeek,.townDismiss')){clearTimeout(pendingTip);return}
      pointerCity=0
      clearTimeout(pendingTip);hover=0;request()
    }
    function finishGesture(){
      if(drag){clearTimeout(pendingTip);hover=0}
      drag=null
      // The final pointer can leave without another move or animation.
      // Restore exact coastlines now. Let short repeated gestures share
      // the same labels until the viewport has actually come to rest.
      if(transient&&!pinching()){dirty=true;finishLabelMotion();request()}
    }
    canvas.onpointercancel=finishGesture
    canvas.addEventListener('lostpointercapture',finishGesture)
    canvas.addEventListener('wheel',e=>{
      if(storyCanvas(canvas))return
      e.preventDefault()
      zoom(wheelFactor(e),e.offsetX,e.offsetY)
    },{passive:false})
    canvas.onkeydown=e=>{
      if(leaving||crossing)return
      if(e.key==='+'||e.key==='-')zoom(e.key==='+'?1.3:1/1.3)
      else if(e.key==='Home')travel(home(),440,'focus')
      else if(e.key.startsWith('Arrow')){
        flight=null
        const scale=unit*camera.z*rad
        camera.x+=(e.key==='ArrowRight'?1:e.key==='ArrowLeft'?-1:0)*55/(scale*Math.max(.15,Math.cos(camera.y*rad)))
        camera.y=clamp(camera.y+(e.key==='ArrowUp'?1:e.key==='ArrowDown'?-1:0)*55/scale,-89.5,89.5)
        finishLabelMotion();dirty=true;request();consider()
      }else return
      e.preventDefault()
    }
    const observer=new ResizeObserver(()=>{if(shown)resize(false,true)})
    observer.observe(canvas)
    if(layer.isConnected)observer.observe(layer)
    document.fonts?.ready.then(()=>{anchors=layoutMarks=null;request()})
    document.addEventListener('visibilitychange',request)
  }
  return {
    snapshot:()=>camera&&({...camera,base}),
    bounds(refresh=false){
      if(!camera||!shown)return null
      if(refresh)resize()
      const rect=canvas.getBoundingClientRect()
      return {
        x:rect.left+(worldFrame?worldFrame.x-worldFrame.left:W/2),
        y:rect.top+(worldFrame?worldFrame.y-worldFrame.top:H/2)+(top-bottom)*opacity/2,
        radius:(worldFrame?.radius??unit)*camera.z
      }
    },
    pose(p){
      if(!shown)return
      clearHint();anchors=flight=projectionFade=null;camera={x:p.x,y:p.y,z:p.z};base=p.base||base
      dirty=true;request();consider()
    },
    // The scroll position drives the same camera as enter, drag and pinch.
    scrub(from,t,override,frame,settled=false){
      const unchanged=scrubbing&&worldFrame===frame&&!flight
      worldFrame=frame
      scrubbing=true;flight=null
      // The visitor may drag the country in the story, then let it glide
      // home. Preserve the same names until the chapter actually changes.
      if(!settled)anchors=null
      if(!override||!previous?.trip){previous=null;blend=1}
      const to=storyFocus??=home()
      let next={x:from.x+delta(to.x-from.x)*ease(t*1.35),y:from.y+(to.y-from.y)*ease(t*1.35),
        z:from.z*Math.pow(to.z/from.z,ease(t))}
      if(frame?.startRadius){
        // Interpolate the projected offset, so the city stays in view as
        // the horizon lowers and the scale grows exponentially.
        const ratio=(1-ease(t))*frame.startRadius/(frame.radius*next.z)
        next.y=to.y+Math.asin(clamp(Math.sin((from.y-to.y)*rad)*ratio,-1,1))/rad
      }
      // A completed country flight returns the exact destination on its
      // last frame and schedules no further paint until the next gesture.
      const target=next
      if(override)next=override(next)
      const moving=next!==target||t<1
      if(moving!==movingCoasts)dirty=true
      movingCoasts=moving
      showInsets(settled&&(next===target||!!shownLayout))
      if(unchanged&&!dirty&&!previous&&camera.x===next.x&&camera.y===next.y&&camera.z===next.z)return
      camera=next
      highlights=active?[active]:[];dirty=true;request()
    },
    takeOver(){clearHint();scrubbing=false;previous=null;blend=1;dirty=true;request()},
    // On the way back keep the projected land and the actual last pose.
    // Drop explorer-only hit targets before moving the canvas into the story.
    releaseTools(){
      showInsets(false);layout=parts=null
      vicinity?.hide();vicinity=null;areaDrawn=false
      clearHint();clearLinks();crossing=previous=drag=leaving=null
      flight=projectionFade=framing=storyFocus=null
      departing=false;blend=1
      resize(true);dirty=true
    },
    lights(points){highlights=points;request()},
    saved(ids){savedMarks=ids.size?ids:null;request()},
    // Classify the change before starting a new flight. A radius update within the
    // same city must preserve the visitor’s current sheet mode.
    set(data,cc,shapes,reference,other,trip){
      const refit=!scrubbing&&overviewPose(camera)
      const returning=!scrubbing&&overviewPose(flight?.to)
      showInsets(false);parts=layout=null
      const adjacent=shown&&crossing?.code===cc?crossing:null
      clearHint();crossing=null
      clearTimeout(pendingTip);clearTimeout(settleLabels);settleLabels=null
      revealNames=false;anchors=sample=null;clearLinks()
      markets=new Map(data.countries.map(p=>[p.code,p]))
      const frame=data.comparison||(data.entityArea&&!data.city&&data.local.places.length?data.local.places:null)
      const same=country?.code===cc&&shown&&!leaving&&framing?.[1]?.id===frame?.[1]?.id
      const interrupted=scrubbing&&(opacity<1||camera.z<base*.995)
      framing=frame;highlights=data.comparison||[];scrubbing=false;worldFrame=storyFocus=null
      const next=data.vicinity&&!framing&&data.city&&!storyCanvas(canvas)?neighbor?.vicinity:null
      // Changing only the list scope must not send the camera to the
      // national bounding box. Keep the actual pose, even mid-wheel.
      const release=same&&!framing&&!data.city&&!!active&&!interrupted&&!still&&!storyCanvas(canvas)
      keptArea=release||keptArea&&same&&!data.city&&!framing
      if(release)flight=null
      const movingCity=same&&vicinity&&next&&active?.id!==data.city.id
      const refocus=interrupted||data.entityArea||!same||active?.id!==data.city?.id||
        vicinity?.radius!==(next?data.vicinity.radius:undefined)||vicinity?.minutes!==(next?data.vicinity.minutes:undefined)
      if(vicinity&&!next)vicinity.hide()
      vicinity=next
      vicinity?.set(data,invalidate)
      // Keep the outgoing geometry (already loaded) with its own city data
      // until the camera leaves it. A fast retarget keeps whichever market
      // was still dominant, rather than flashing the intermediate one.
      const retain=trip&&previous?.trip&&blend<.5
      previous=!same&&shown&&!leaving&&!stopped?{
        code:country.code,cities,active,base,alternative,preview:adjacent?.preview,
        ...(trip?{trip,provinces,highlights}:{}),
        ...(retain?{...previous,trip}:{}),
      }:null
      if(previous?.trip)provinces=null
      blend=previous?0:1
      alternative=other
      // The optional experience registers after the base map is constructed.
      // Only a selected country may request its own administrative geometry.
      if(neighbor?.boundaries){
        provinces??=neighbor.boundaries.layer(()=>{
          // Small enclaves arrive with the country's province file. Refresh
          // only their bitmaps, preserving focus and all the hit targets.
          if(shownLayout)for(const [i,box] of shownLayout.entries()){
            if(!box.group.enclave)continue
            const canvas=insets.children[i].querySelector('canvas')
            const selected=box.group.places.find(p=>p.id===active?.id)
            canvas.replaceWith(islandMap(box.group,box.width-4,Number(canvas.dataset.height),selected,provinces.outline))
          }
          dirty=true;request()
        })
        provinces.select(data.comparison?null:cc,data)
      }
      // The market boundaries used for hover must also govern picking,
      // clipping and the fitted view after the visitor opens that market.
      if(shapes!==sourceLand){
        sourceLand=shapes
        if(!still&&typeof mapCoasts!=='undefined'){
          coasts=mapCoasts
          coasts.prepare(shapes)
        }
        land=shapes.map(shape=>{
          const code=marketForRing(shape)
          return code===shape.code?shape:{...shape,code}
        })
      }
      country=data.countries.find(p=>p.code===cc)||reference||{code:cc}
      cities=framing||data.local.places;active=data.city;hover=0;drag=null
      leaving=null;departing=false;dirty=true
      const entering=!shown,reversing=projectionFade?.to===0
      if(entering&&!still)opacity=0
      shown=true;resize(release||!!vicinity&&same&&refocus)
      const focus=home()
      if(still){camera=focus;draw(0);return}
      // Reusing a hidden regional layer may resize it against its previous
      // country. Take ownership only after that old scale has been discarded.
      if(entering)camera=earth.camera()
      if((entering||reversing)&&phone()){
        if(entering)camera=earth.flatCamera(W,H)
        flatTravel(focus,'enter')
        return
      }
      if(release){
        // home() has prepared the country's base scale for a future fit.
        // The camera itself stays on the neighbourhood under inspection.
        consider()
      }else if(adjacent){
        // Preserve the user's scale on each crossing. A small country
        // should not cause a sudden jump to its full national zoom.
        const to=adjacent.destination||{...camera}
        if(adjacent.anchor)[to.x,to.y]=adjacent.anchor
        to.z=clamp(Math.max(to.z,focus.z),camera.z,camera.z*1.55)
        base=Math.min(base,to.z)
        travel(to,720,'cross')
      }else if(refocus){
        const distance=Math.hypot(delta(focus.x-camera.x),focus.y-camera.y)
        const path=movingCity&&!stopped&&cityFlight(camera,focus,flightSpan())
        if(path)travel(focus,path.ms,'focus',path)
        else if(same)travel(focus,vicinity?680:480,'focus')
        else if(!entering&&camera.z>2&&distance>25){
          travel(focus,1650,'transfer')
        }else if(!entering&&camera.z>2)travel(focus,760,'focus')
        else travel(focus,clamp(920+distance*3+100*Math.log(focus.z),980,1750),'enter')
      }else if(returning&&flight){
        // A new filter can change the room needed for the same country.
        // Preserve the elapsed flight instead of restarting the movement.
        flight.to=focus
      }else if(!flight){
        if(refit)camera={...focus}
        consider()
      }
      request()
    },
    leave(done){
      if(!shown){done();return}
      vicinity?.hide();vicinity=null;areaDrawn=false
      if(leaving)return
      drag=null;leaving=done;departing=true
      if(phone())flatTravel(earth.flatCamera(W,H),'exit')
      else travel({x:camera.x,y:camera.y,z:1},clamp(520+130*Math.log(camera.z),500,1280),'exit')
    },
    hide,
    dismissHint(){
      if(!candidate)return false
      clearHint()
      canvas.focus({preventScroll:true})
      return true
    },
    highlight(id){clearTimeout(pendingTip);pointerCity=0;hover=id||0;request()},
    reset(pose){
      keptArea=false
      const target=home()
      travel(pose&&Number.isFinite(pose.z)?pose:target,440,'focus')
    },
    suspend(v){suspended=v;if(!v)request()},
    zoom,pause(v){stopped=v;request()}
  }
}
