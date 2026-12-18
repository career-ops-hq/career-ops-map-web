// The explorer keeps its existing camera. During gestures, reproject the last
// light bitmap; only ask the worker for another raster after the view settles.
function cityDetail(canvas,config,invalidate,retryRoads){
  const area=canvas.parentElement,trail=area.querySelector('.trail')
  const button=document.createElement('button')
  button.type='button';button.id='mapDetail';button.hidden=true
  button.setAttribute('aria-label','Map detail')
  button.setAttribute('aria-controls',canvas.id)
  button.innerHTML='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3 2 8l10 5 10-5zM2 12l10 5 10-5M2 16l10 5 10-5"/></svg><span>Map detail</span><i aria-hidden="true"></i>'
  trail.append(button)
  const attribution=document.createElement('a')
  attribution.className='osmAttribution'
  attribution.href='https://www.openstreetmap.org/copyright'
  attribution.title='© OpenStreetMap contributors · Data and licence'
  attribution.setAttribute('aria-label',attribution.title)
  attribution.target='_blank';attribution.rel='noopener noreferrer'
  attribution.innerHTML='<span>© OpenStreetMap</span><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7v2"/></svg>'
  area.querySelector('.credits').append(attribution)
  const scale=document.createElement('span')
  scale.className='urbanScale';scale.hidden=true
  scale.innerHTML='<i aria-hidden="true"></i><b></b>'
  scale.title='Approximate straight-line scale at the centre of the map'
  area.querySelector('.credits').append(scale)
  let worker,bitmap,base,timer,pending,version=0,loaded=0,active=false,failed='',turnedOn=true
  function legend(r,W){
    // Choose a round number in kilometres. Pixels are derived from the exact
    // radius used by the orthographic projection and by the search ring.
    const limit=(W<365?38:W<480?52:92)*6371/r
    const unit=10**Math.floor(Math.log10(limit))
    const km=unit*(limit>=unit*5?5:limit>=unit*2?2:1)
    const pixels=Math.round(r*Math.sin(km/6371))+'px'
    const label=km<1?Math.round(km*1000)+' m':km+' km'
    if(scale.firstChild.style.width!==pixels)scale.firstChild.style.width=pixels
    if(scale.lastChild.textContent!==label)scale.lastChild.textContent=label
  }
  function state(){
    button.setAttribute('aria-pressed',String(turnedOn))
    button.title=turnedOn?'Hide rivers, parks and main roads':'Show rivers, parks and main roads'
  }
  state()
  let holding=false,restingRadius=0
  function cancel(gesture=false){
    clearTimeout(timer);timer=0
    if(pending||holding&&!gesture){
      version++
      worker?.postMessage({cancel:true,gesture})
      holding=gesture
      pending=null
    }
  }
  function forget(){
    bitmap?.close();bitmap=base=null
    scale.hidden=true
  }
  function hide(){
    if(!active)return
    active=false;button.hidden=true;failed='';target='';restingRadius=0
    cancel();forget()
    worker?.terminate();worker=null
  }
  button.addEventListener('click',()=>{
    turnedOn=!!failed||!turnedOn;target='';failed='';state()
    if(!turnedOn){cancel();forget();target=''}
    else retryRoads?.()
    invalidate()
  })
  function fail(){
    if(pending)failed=pending.key
    pending=null;forget();button.hidden=false
    button.title='Map detail unavailable. Try again.'
    button.setAttribute('aria-pressed','false')
    invalidate()
  }
  // Coverage files contain tile bounds and immutable paths. No query, city or
  // location is sent. Several nearby towns share one request. A late
  // response can fill this tab's cache, never select a former country.
  const indexes=new Map(),loadedGrids=new Map(),pendingGrids=new Set(),retry=new Map()
  for(const [countries,src] of config.maps)for(const code of countries.split(' '))indexes.set(code,src)
  function gridsFor(code){
    const ready=loadedGrids.get(code)
    if(ready)return ready
    const src=indexes.get(code)
    if(!src||pendingGrids.has(src)||(retry.get(src)||0)>performance.now())return
    pendingGrids.add(src)
    fetch(src,{credentials:'omit',referrerPolicy:'no-referrer',redirect:'error'}).then(response=>{
      if(!response.ok)throw Error('Map coverage unavailable')
      return response.json()
    }).then(data=>{
      if(!data?.[code]?.[10])throw Error('Bad map coverage')
      for(const [region,grids] of Object.entries(data))if(indexes.get(region)===src)loadedGrids.set(region,grids)
      retry.delete(src)
      invalidate()
    }).catch(()=>{
      // Keep the ordinary city map and filters usable during an outage.
      retry.set(src,performance.now()+60000)
    }).finally(()=>pendingGrids.delete(src))
  }
  function draw(view){
    timer=0;holding=false
    try{
      if(!worker){
        worker=new Worker(config.worker,{name:'city-map'})
        worker.onerror=event=>{
          event.preventDefault()
          worker?.terminate();worker=null;fail()
        }
        worker.onmessage=({data})=>{
          if(!pending||data.id!==version){data.bitmap?.close();return}
          // A wide overview can exceed the detail budget even at the
          // coarsest level, or a pan can leave the published area. Keep
          // the country map until the next view without offering retries.
          if(data.empty){pending=null;forget();button.hidden=true;invalidate();return}
          if(!data.bitmap){fail();return}
          bitmap?.close();bitmap=data.bitmap
          loaded=base?0:performance.now()
          base={...pending,box:data.box,labels:data.labels||[]};pending=null;failed=''
          button.hidden=false;scale.hidden=false;state();invalidate()
        }
      }
      pending=view;worker.postMessage({id:++version,view,path:config.path,grids:config.world?{world:config.world}:loadedGrids.get(view.code),blocks:config.blocks})
    }catch{pending=view;fail()}
  }
  // An old bitmap must never overwrite a later search, even if a response
  // arrives in the short interval between two zoom levels.
  let target=''
  // A country may contain only one published metro area. Anchor the
  // switch to the chosen city while the camera is flying or being panned.
  function covered(code,lon,lat){
    if(config.world)return true
    const x=(Math.floor(1024*(lon+180)/360)%1024+1024)%1024
    const y=Math.floor(512*(1-Math.asinh(Math.tan(lat*Math.PI/180))/Math.PI))
    return gridsFor(code)?.[10]?.some(([l,t,r,b])=>x>=l&&x<=r&&y>=t&&y<=b)
  }
  function view({code,origin,enabled,lon,lat,r,cx,cy,W,H,top,bottom,ratio,moving,instant,project}){
    if(!enabled||typeof Worker!=='function'||typeof OffscreenCanvas!=='function'||
      !origin&&r<650||!covered(code,origin?.lon??lon,origin?.lat??lat)){hide();target='';return 0}
    if(!active){button.hidden=turnedOn;active=true;target='';state()}
    if(!turnedOn){target='';return 0}
    if(r<650||H<=top+bottom){cancel();forget();target='';return 0}
    const key=[code,lon,lat,r,cx,cy,W,H,top,bottom,ratio].join('/')
    if(base&&base.code!==code)forget()
    if(moving||key!==target){
      // Panning usually keeps the visible cells. A pinch or repeated
      // zoom taps can replace the whole grid. Stop transfers early and
      // let the bitmap follow the gesture until the new scale settles.
      const zoomed=restingRadius>0&&Math.abs(r/restingRadius-1)>.03
      cancel(!zoomed);target=moving?'':key
      if(!moving)restingRadius=r
      if(!moving&&base?.key!==key&&failed!==key){
        const density=Math.min(ratio,Math.sqrt(4_000_000/(W*H)))
        timer=setTimeout(()=>draw({key,code,lon,lat,r,cx,cy,W,H,top,bottom,ratio:density}),zoomed?165:bitmap?85:30)
      }
    }
    if(!bitmap)return 0
    legend(r,W)
    const [x,y,z]=project.at(base.lon,base.lat),k=r/base.r
    if(z<.98||k<.55||k>2.6||Math.abs(x-cx)>W*.8||Math.abs(y-cy)>H*.8)return 0
    const reveal=instant||!loaded?1:Math.min(1,(performance.now()-loaded)/220)
    if(reveal<1)invalidate()
    return reveal*Math.max(.40,Math.min(1,(r/6371+.15)/2.75))
  }
  function paint(g,project,r){
    if(!bitmap)return
    const [x,y]=project.at(base.lon,base.lat)
    const {a,c,d}=project.axes,old=base.lon*Math.PI/180
    const sin=Math.sin(old),cos=Math.cos(old)
    // The projected east tangent keeps the bitmap aligned when panning
    // across a high latitude. A fresh exact projection follows on release.
    g.save()
    g.translate(x,y)
    g.rotate(Math.atan2((cos*a-sin*c)*d,cos*c+sin*a))
    g.scale(r/base.r,r/base.r)
    const box=base.box
    g.drawImage(bitmap,box.x-base.cx,box.y-base.cy,box.w,box.h)
    g.restore()
  }
  const placeReferences=urbanLabels()
  function references(g,project,r,bounds,occupied,amount){
    if(amount>.3&&base?.labels.length)placeReferences(g,base.labels,project,r,bounds,occupied,amount)
  }
  return {view,paint,hide,references}
}
