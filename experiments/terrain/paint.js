// One renderer for the isolated canvas and the server-side share image. No job
// data, search URL or identifiers ever enter the client-side drawing worker.
function terrainRenderer(){
  const rad=Math.PI/180
  // Only selection uses the Mercator grid. Convert every vertex back to a
  // unit sphere so a river stays attached to the existing orthographic map.
  function cells({lon,lat,r,cx,cy,W,H,top,bottom,code,ceiling=10},grids){
    const c=Math.cos(lat*rad),s=Math.sin(lat*rad)
    let w=Infinity,e=-Infinity,n=-Infinity,b=Infinity
    for(const x of [0,cx,W])for(const y of [top,cy,H-bottom]){
      const u=(x-cx)/r,v=(cy-y)/r,t=Math.sqrt(Math.max(0,1-u*u-v*v))
      const lng=lon+Math.atan2(u,t*c-v*s)/rad
      const phi=Math.asin(Math.min(.99999,Math.max(-.99999,v*c+t*s)))
      w=Math.min(w,lng);e=Math.max(e,lng);n=Math.max(n,phi);b=Math.min(b,phi)
    }
    const start=Math.min(ceiling,Math.max(7,Math.round(Math.log2(r*2*Math.PI*c/230))))
    // Wider desktops may show dozens of tiles. Prefer a slightly lower
    // resolution to making hundreds of requests during an overview.
    for(let z=start;z>=7;z--){
      const m=2**z
      const X=lng=>Math.floor((lng/360+.5)*m)
      const Y=phi=>Math.floor((1-Math.asinh(Math.tan(phi))/Math.PI)*m/2)
      const keys=new Set()
      // The camera is continuous at the date line, but the XYZ column
      // wraps from m-1 to zero. Clip against each touched world copy.
      const west=X(w),east=X(e),north=Y(n),south=Y(b)
      const bounds=grids.world?[[0,0,m-1,m-1]]:grids[z]||[]
      world:for(let offset=Math.floor(west/m)*m;offset<=east;offset+=m){
        for(const [x0,y0,x1,y1,market] of bounds){
          if(market&&market!==code)continue
          for(let x=Math.max(x0,west-offset);x<=Math.min(x1,east-offset);x++)
            for(let y=Math.max(y0,north);y<=Math.min(y1,south);y++){
              keys.add(z+'-'+x+'-'+y)
              // Try a coarser scale. Even the last level must respect
              // this ceiling: a continent fits far more than 40 cells.
              if(keys.size>40)break world
            }
        }
      }
      if(keys.size<=40)return Array.from(keys)
    }
    return []
  }

  // Crossing a zoom boundary by a few pixels can download a whole new
  // neighbourhood. A cached level 9 keeps road and landmark labels. Use
  // it only when the entire view is already available at that level and
  // a seven-unit line simplification is under 0.72 CSS px at this scale.
  // Never downgrade to level 8, which omits urban labels and built areas.
  function resident(view,grids,cache){
    const keys=cells(view,grids)
    if(!keys.length||!keys[0].startsWith('10-')||keys.every(key=>cache.has(key)))return {view,keys}
    const pixels=view.r*2*Math.PI*Math.cos(view.lat*rad)/512
    if(pixels>420)return {view,keys}
    const reuse={...view,ceiling:9}
    const old=cells(reuse,grids)
    if(!old.length||!old.every(key=>key.startsWith('9-')&&cache.has(key)))return {view,keys}
    for(const key of keys){
      const [,x,y]=key.split('-')
      if(!old.includes('9-'+(x>>1)+'-'+(y>>1)))return {view,keys}
    }
    return {view:reuse,keys:old}
  }

  // Keep the part of an already fetched tile that extends past the screen.
  // During a pan or change of zoom this margin moves into view immediately.
  // Padding can never require a new tile or force a lower resolution.
  function bitmapBox(view,grids,keys){
    const {W,H,top,bottom}=view
    const pad={left:0,right:0,above:0,below:0}
    const have=new Set(keys)
    for(const edge of Object.keys(pad)){
      const span=edge==='left'||edge==='right'?W:H-top-bottom
      for(let step=Math.min(96,Math.floor(span*.16));step>=12;step=Math.floor(step/2)){
        pad[edge]=step
        const test={...view,W:W+pad.left+pad.right,cx:view.cx+pad.left,
                    top:top-pad.above,bottom:bottom-pad.below}
        const wanted=cells(test,grids)
        if(wanted.length===have.size&&wanted.every(key=>have.has(key)))break
        pad[edge]=0
      }
    }
    return {x:-pad.left,y:top-pad.above,w:W+pad.left+pad.right,h:H-top-bottom+pad.above+pad.below}
  }

  // A stale rectangular crop is conspicuous against a continuous coastline.
  // Fade its four edges once on the worker, never on a pointermove frame.
  function soften(g,{w,h}){
    const depth=Math.min(52,w*.12,h*.12)
    g.save()
    g.globalCompositeOperation='destination-out'
    function edge(x,y,dx,dy){
      const gradient=g.createLinearGradient(x,y,x+dx,y+dy)
      gradient.addColorStop(0,'#000')
      gradient.addColorStop(.5,'#0008')
      gradient.addColorStop(1,'#0000')
      g.fillStyle=gradient
      g.fillRect(x,y,dx||w,dy||h)
    }
    edge(0,0,depth,0);edge(w,0,-depth,0)
    edge(0,0,0,depth);edge(0,h,0,-depth)
    g.restore()
  }
  // A vertex can share its projected longitude or latitude with many
  // others. Cache each axis separately on the 0..4096 integer grid.
  // The key is the zoom sentinel bit followed by the tile index, so
  // crossing an edge or changing zoom cannot reuse the wrong angle.
  // Allocate on first decode only. Both tables together stay below 145 KiB
  // regardless of the number of cells visited.
  function axis(){
    return {key:new Uint16Array(4097),sin:new Float64Array(4097),cos:new Float64Array(4097)}
  }
  let uTable,vTable
  function decode(key,bytes){
    const [z,x,y]=key.split('-').map(Number),scale=2*Math.PI/(2**z)
    if(bytes.length>131072)throw Error('Oversize terrain tile')
    uTable??=axis()
    vTable??=axis()
    const xi=(1<<z)+x,yi=(1<<z)+y
    let cursor=0
    const shapes=Array.from({length:12},()=>[])
    const kinds=['rail','air','road','river','district','sight','bridge','castle','stadium','museum','college']
    const decoder=new TextDecoder('utf-8',{fatal:true})
    shapes.labels=[]
    function read(){
      if(bytes[cursor]<128)return bytes[cursor++]
      let result=0
      for(let bits=0;bits<31&&cursor<bytes.length;bits+=7){
        const byte=bytes[cursor++]
        // The largest shift is 28. Multiply afterwards to retain
        // all high bits for validation, including malformed inputs.
        result+=(byte&127)*(1<<bits)
        if(byte<128)return result
      }
      throw Error('Invalid terrain record')
    }
    // The compact encoding shares the road layer's short deltas. A
    // polygon closes at its first point. Its last coordinate also serves
    // as the reference for the start of the next path in this cell.
    const compact=bytes[0]===12
    if(compact){
      if(bytes[1]!==1||bytes.length===2)throw Error('Invalid terrain version')
      cursor=2
    }
    const signed=n=>n&1?-(n+1)/2:n/2
    function step(){
      const n=bytes[cursor++]
      if(n<240)return (n>>1)^-(n&1)
      if(n===255)return signed(4080+read())
      if(cursor>=bytes.length)throw Error('Truncated terrain coordinate')
      return signed(240+(n-240)*256+bytes[cursor++])
    }
    let u=0,v=0
    while(cursor<bytes.length){
      const id=read()
      // Text anchors belong to the same grid as geometry. They travel
      // with the bitmap but the map lays them out *after* placing jobs.
      if(!id){
        const kind=kinds[read()],u=read(),v=read(),rank=read(),size=read()
        if(!kind||u>4096||v>4096||size<1||size>240||size>bytes.length-cursor||shapes.labels.length>=512)
          throw Error('Invalid map reference')
        const lon=((x+u/4096)*scale-Math.PI)/rad
        const lat=Math.atan(Math.sinh(Math.PI-(y+v/4096)*scale))/rad
        shapes.labels.push({kind,lon,lat,rank,name:decoder.decode(bytes.subarray(cursor,cursor+size))})
        cursor+=size
        continue
      }
      const kind=id>=3&&id<=5||id===11?2:3
      const type=compact?kind:read(),extent=compact?4096:read(),paths=read()
      if(id>11||type!==kind||extent!==4096||paths>bytes.length)throw Error('Invalid terrain layer')
      const ring=compact&&kind===3
      for(let i=0;i<paths;i++){
        const count=read()
        const points=ring?count-1:count
        if(points*2>bytes.length-cursor||compact&&points<(ring?3:2))throw Error('Truncated terrain path')
        const line=new Float64Array(count*3)
        if(!compact){u=0;v=0}
        let firstU=0,firstV=0
        for(let j=0;j<points*3;){
          if(compact){
            u+=step();v+=step()
            if(!j&&ring){firstU=u;firstV=v}
          }else{
            u+=signed(read());v+=signed(read())
          }
          if(u<0||u>extent||v<0||v>extent)throw Error('Coordinate outside tile')
          if(uTable.key[u]!==xi){
            const lon=(x+u/extent)*scale-Math.PI
            uTable.key[u]=xi
            uTable.sin[u]=Math.sin(lon)
            uTable.cos[u]=Math.cos(lon)
          }
          if(vTable.key[v]!==yi){
            const lat=Math.atan(Math.sinh(Math.PI-(y+v/extent)*scale))
            vTable.key[v]=yi
            vTable.sin[v]=Math.sin(lat)
            vTable.cos[v]=Math.cos(lat)
          }
          line[j++]=vTable.cos[v]*uTable.sin[u]
          line[j++]=vTable.sin[v]
          line[j++]=vTable.cos[v]*uTable.cos[u]
        }
        if(ring){
          line[points*3]=line[0];line[points*3+1]=line[1];line[points*3+2]=line[2]
          u=firstU;v=firstV
        }
        shapes[id].push(line)
      }
    }
    return shapes
  }
  function draw(g,{lon,lat,r,cx,cy,W,H},tiles){
    const a=Math.sin(lon*rad),c=Math.cos(lon*rad),d=Math.sin(lat*rad),e=Math.cos(lat*rad)
    const close=Math.min(1,Math.max(0,(r/6371-.45)/4))
    const thin=W<590
    g.save()
    g.lineCap='round';g.lineJoin='round'
    function paths(id){
      g.beginPath()
      for(const shapes of tiles)for(const p of shapes[id]){
        for(let i=0;i<p.length;i+=3){
          const x=cx+r*(p[i]*c-p[i+2]*a)
          const y=cy+r*((p[i]*a+p[i+2]*c)*d-p[i+1]*e)
          if(!i)g.moveTo(x,y);else g.lineTo(x,y)
        }
      }
    }
    const line=(width,color)=>{g.strokeStyle=color;g.lineWidth=width;g.stroke()}
    // At country scale the base mesh already covers the whole viewport.
    // Blue water painted over it twice would reveal rectangular tile edges.
    // Bring in the more precise shoreline as the camera approaches a city.
    // The sea and coastline use the same two opaque colours as the regional
    // mesh in cities.js so a late tile cannot leave a rectangular seam.
    if(close>0){
      g.globalAlpha=Math.min(1,close*3)
      paths(6);g.fillStyle='#122c42';g.fill()
      paths(7);g.fillStyle='#171615';g.fill()
      g.globalAlpha=1
    }
    // Let the urban fabric emerge from the dark earth at neighbourhood
    // scale. A muted stone road network stays distinct from the golden
    // job pins. Cooler blues keep waterways separate from mint routes.
    if(close>.08){
      g.globalAlpha=Math.min(1,close*2)
      paths(8);g.fillStyle='#2a2522';g.fill()
      paths(9);g.fillStyle='#352c26';g.fill()
      paths(10);g.fillStyle='#2e3033';g.fill()
      paths(11);line(1.6,'#bbcfd17f')
      g.globalAlpha=1
    }
    paths(2);g.fillStyle='#20372e';g.fill()
    if(close>.08){
      paths(5);line(.86,thin?'#c2b7a645':'#c2b7a653')
    }
    paths(4)
    if(close>.25)line(2.6,'#121113dc')
    line(.65+.61*close,'#d3bb978f')
    paths(3);line(.86+.85*close,'#538fc3d9')
    paths(1);g.fillStyle='#35648c';g.fill()
    g.restore()
  }
  // Three optional block shapes cover a 2×2 square or a missing pair along one edge.
  // Never trade extra tiles for fewer requests. Work only with visible
  // cache misses, keeping ordinary single cells available at the edges.
  function block(kind,key){
    const [z,x,y]=key.split('-').map(Number)
    if(kind!=='h'&&kind!=='v'&&kind!=='q')return
    if((kind!=='v'&&x%2)||(kind!=='h'&&y%2))return
    const keys=[key]
    if(kind!=='v')keys.push(z+'-'+(x+1)+'-'+y)
    if(kind!=='h')keys.push(z+'-'+x+'-'+(y+1))
    if(kind==='q')keys.push(z+'-'+(x+1)+'-'+(y+1))
    return {name:kind+'-'+key,keys}
  }
  // A pair, its containing square and their single cells always come
  // from the same immutable directory. A catalog update can keep an
  // entire square at its original URL, even across a country border.
  function square(key){
    const [z,x,y]=key.split('-').map(Number)
    return z+'-'+(x-x%2)+'-'+(y-y%2)
  }
  function tileRoot(path,versions,key){
    const root=versions?.[square(key)]??path
    if(typeof root!=='string'||!/^\/map-urban\/[a-f0-9]{8,64}\/$/.test(root))throw Error('Invalid map directory')
    return root
  }
  function batches(keys,packed){
    const left=new Set(keys),out=[]
    if(packed)for(const kind of ['q','h','v']){
      for(const key of left){
        const group=block(kind,key)
        if(!group||!group.keys.every(k=>left.has(k)))continue
        for(const k of group.keys)left.delete(k)
        out.push(group)
      }
    }
    for(const key of left)out.push({name:key,keys:[key]})
    return out
  }
  // Canonical full-cell polygons for sea (6) and land (7). Only an
  // exact byte match may be represented in the coverage directory.
  function surface(kind){
    if(kind!==6&&kind!==7)throw Error('Unknown terrain surface')
    return Uint8Array.of(kind,3,128,32,1,5,0,0,128,64,0,0,128,64,255,63,0,0,255,63)
  }
  function surfaceAt(grids,key){
    const [z,x,y]=key.split('-').map(Number)
    for(const [l,t,r,b,,mask]of grids[z]||[]){
      if(mask&&x>=l&&x<=r&&y>=t&&y<=b)return Number(mask[(y-t)*(r-l+1)+x-l])||0
    }
    return 0
  }
  // Start with the normal pack. Use a smaller one only if all the
  // detailed cells still fit into one request. A diagonal pair and a
  // three-cell corner keep their square. The exporter uses this too.
  function delivery(group,surfaces){
    if(!surfaces.size)return group
    const keys=group.keys.filter(k=>!surfaces.has(k))
    if(keys.length===group.keys.length)return group
    if(!keys.length)return null
    const reduced=batches(keys,true)
    return reduced.length===1?reduced[0]:group
  }
  function unpack(keys,bytes){
    if(keys.length===1)return [decode(keys[0],bytes)]
    const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength)
    let pos=0
    const shapes=[]
    for(const key of keys){
      const size=view.getUint32(pos,true)
      pos+=4
      if(size>131072||pos+size>bytes.length)throw Error('Invalid tile in block')
      shapes.push(decode(key,bytes.subarray(pos,pos+size)))
      pos+=size
    }
    if(pos!==bytes.length)throw Error('Invalid block length')
    return shapes
  }
  return {cells,resident,decode,draw,bitmapBox,soften,block,batches,unpack,square,tileRoot,surface,surfaceAt,delivery}
}

// One immutable directory page spans all four zoom levels in a region.
// Keep a small number per worker and share in-flight page requests. The
// extra margin around each page means a pan or city on a boundary rarely
// needs another lookup. A late reply cannot change the active viewport.
function terrainDirectory(request,archive){
  const pages=new Map()
  let recent
  function open(prefix,name){
    const url=prefix+name
    const hit=pages.get(url)
    if(hit){
      pages.delete(url)
      pages.set(url,hit)
      return hit
    }
    const source=archive?archive.sheet(name):request(url,{credentials:'omit',referrerPolicy:'no-referrer',redirect:'error'}).then(response=>{
      if(!response.ok)throw Error('Missing world coverage')
      return response.json()
    })
    const value=source.then(data=>{
      for(let z=7;z<=10;z++){
        const [l,t,w,h,mask]=data[z]
        if(![l,t,w,h].every(Number.isInteger)||l<0||t<0||w<1||w>76||h<1||h>76||
          l+w>2**z||t+h>2**z||typeof mask!=='string'||mask.length!==w*h||!/^[0-5]+$/.test(mask))
          throw Error('Bad world coverage')
      }
      return data
    })
    pages.set(url,value)
    value.catch(()=>{if(pages.get(url)===value)pages.delete(url)})
    if(pages.size>8)pages.delete(pages.keys().next().value)
    return value
  }
  return async function directory(prefix,keys,current){
    if(!/^\/map-urban\/[a-f0-9]{16}\/$/.test(prefix))throw Error('Invalid world directory')
    const packed=new Set(),surfaces=new Map(),versions={},groups=new Map()
    const need=Array.from(keys,key=>[key,...key.split('-').map(Number)])
    function take(data){
      const before=need.length
      for(let i=need.length-1;i>=0;i--){
        const [key,z,x,y]=need[i],[l,t,w,h,mask]=data[z]
        if(x<l||x>=l+w||y<t||y>=t+h)continue
        const offset=(y-t)*w+x-l
        const flag=Number(mask[offset])
        if(archive&&flag<2){
          const id=data[z][5][offset]
          if(!id)throw Error('Missing tile pack')
          groups.set(key,id)
        }
        if(flag&1)packed.add(key)
        if(flag>=2)surfaces.set(key,flag<4?6:7)
        need.splice(i,1)
      }
      if(need.length===before)return false
      if(data.versions)for(const key of Object.keys(data.versions)){
        if(/^([7-9]|10)-[0-9]{1,4}-[0-9]{1,4}$/.test(key))versions[key]=data.versions[key]
      }
      return true
    }
    // A zoom change may put the first missing key across a boundary
    // while it is still within the last sheet's six-cell margin.
    if(recent?.prefix===prefix)take(recent.data)
    while(need.length){
      const [,zoom,cx,cy]=need[need.length>>1]
      const side=2**(zoom-4)
      const name='g-'+Math.floor(cx/side)+'-'+Math.floor(cy/side)+'-coverage.json'
      const data=await open(prefix,name)
      if(!current())return
      if(!take(data))throw Error('Misplaced world coverage')
      recent={prefix,data}
    }
    return {packed,surfaces,versions,groups}
  }
}

// A drag invalidates the picture, but often needs almost all of the same
// tiles. Keep just the transfers already on the wire for one short gesture.
// There is no prefetch. A different zoom, edition or location drops any
// outstanding block that contributes nothing to the new viewport.
function terrainQueue(renderer,request=fetch,archive){
  const cache=new Map(),pending=new Set(),directory=terrainDirectory(request,archive)
  let active,expiry
  function discard(job){
    pending.delete(job)
    job.controller.abort()
  }
  function stop(){
    for(const job of pending)discard(job)
  }
  function cancel(gesture=false){
    active=null
    clearTimeout(expiry)
    if(gesture&&pending.size)expiry=setTimeout(stop,400)
    else stop()
  }
  async function download(job){
    const {root,group,controller:{signal}}=job
    try{
      let items
      if(archive){
        const rows=await archive.tiles(group.name,group.keys,signal)
        if(signal.aborted)return
        items=rows.map((row,i)=>renderer.decode(group.keys[i],row))
      }else{
        const res=await request(root+group.name,{signal,credentials:'omit',referrerPolicy:'no-referrer',redirect:'error'})
        if(!res.ok){
          // Retry an absent bundle as single cells once. Never fan out on
          // rate limits or server errors.
          if(res.status===404&&group.keys.length>1)return null
          throw Error('Unavailable tile')
        }
        const bytes=new Uint8Array(await res.arrayBuffer())
        if(signal.aborted)return
        items=renderer.unpack(group.keys,bytes)
      }
      for(const [i,key] of group.keys.entries()){
        cache.set((job.world||root)+key,items[i])
        if(cache.size>104)cache.delete(cache.keys().next().value)
      }
      return items
    }finally{
      pending.delete(job)
    }
  }
  async function load(data){
    clearTimeout(expiry)
    active=data
    const {path,grids,blocks}=data
    // The full edition hash includes the regional index and revisions,
    // so the bitmap cache can be checked without a directory request.
    const cacheKey=key=>(grids.world||renderer.tileRoot(path,grids.versions,key))+key
    const {view,keys}=renderer.resident(data.view,grids,{has:key=>cache.has(cacheKey(key))})
    const missing=new Set(),visible=new Map(),queue=[]
    for(const key of keys){
      const id=cacheKey(key),hit=cache.get(id)
      if(!hit){missing.add(key);continue}
      cache.delete(id)
      cache.set(id,hit)
      visible.set(key,hit)
    }
    let world
    if(grids.world&&missing.size){
      try{world=await directory(grids.world,missing,()=>active===data)}
      catch(error){if(active!==data)return;cancel();throw error}
      if(active!==data)return
    }
    const root=key=>archive?grids.world:world&&!world.packed.has(key)?grids.world:renderer.tileRoot(path,world?.versions||grids.versions,key)
    // A previous 2×2 can now cover just one visible cell. Reuse that
    // request before packing new groups, without fetching its siblings.
    for(const job of pending){
      const wanted=job.group.keys.filter(key=>missing.has(key)&&root(key)===job.root)
      if(!wanted.length){discard(job);continue}
      for(const key of wanted)missing.delete(key)
      queue.push({job,wanted})
    }
    const surfaces=world?.surfaces||new Map()
    if(!world)for(const key of missing){
      const kind=renderer.surfaceAt(grids,key)
      if(kind)surfaces.set(key,kind)
    }
    function enqueue(keys,pack){
      for(const initial of renderer.batches(keys,pack)){
        const group=renderer.delivery(initial,surfaces)
        if(group!==initial)for(const key of initial.keys){
          const kind=surfaces.get(key)
          if(kind)visible.set(key,renderer.decode(key,renderer.surface(kind)))
        }
        if(group)queue.push({job:{root:root(group.keys[0]),world:grids.world,group},wanted:group.keys})
      }
    }
    if(archive){
      // Request each visible neighbourhood once. A pack may cross a regional
      // border. Uniform areas still need zero bytes of vector geometry.
      const packs=new Map()
      for(const key of missing){
        if(surfaces.has(key)){
          visible.set(key,renderer.decode(key,renderer.surface(surfaces.get(key))))
          continue
        }
        const id=world.groups.get(key)
        if(!packs.has(id))packs.set(id,[])
        packs.get(id).push(key)
      }
      for(const [name,keys] of packs)
        queue.push({job:{root:grids.world,world:grids.world,group:{name,keys}},wanted:keys})
    }else if(world){
      // A boundary can split a square between a busy area and the
      // global extension. Only group keys that share the same source.
      const regional=[],extra=[]
      for(const key of missing)(world.packed.has(key)?regional:extra).push(key)
      enqueue(regional,blocks===1)
      enqueue(extra,false)
    }else enqueue(missing,blocks===1)
    let next=0
    async function run(){
      while(active===data&&next<queue.length){
        const {job,wanted}=queue[next++]
        if(!job.result){
          job.controller=new AbortController()
          pending.add(job)
          job.result=download(job)
        }
        const items=await job.result
        if(active!==data)return
        if(!items){enqueue(wanted,false);continue}
        for(const [i,key] of job.group.keys.entries())visible.set(key,items[i])
      }
    }
    try{
      // Reused jobs take the first slots in the same five-request budget.
      await Promise.all(Array.from({length:Math.min(5,queue.length)},run))
      if(active===data)return {view,keys,tiles:keys.map(key=>visible.get(key))}
    }catch(error){
      if(active===data){cancel();throw error}
    }
  }
  return {load,cancel}
}

if(typeof module!=='undefined'){
  module.exports=terrainRenderer
  module.exports.queue=terrainQueue
}

// The main thread owns only the most recent bitmap. Cache decoded coordinates
// per tab in the worker, never raster images at multiple zoom levels.
if(typeof WorkerGlobalScope!=='undefined'&&self instanceof WorkerGlobalScope){
  const archive=self.mapAtlas?atlasReader(self.mapAtlas):null
  const renderer=terrainRenderer(),queue=terrainQueue(renderer,fetch,archive)
  self.onmessage=async({data})=>{
    if(data.cancel){queue.cancel(data.gesture);return}
    const {id,grids}=data
    try{
      if(typeof OffscreenCanvas!=='function'){self.postMessage({id,unsupported:true});return}
      const ready=await queue.load(data)
      if(!ready)return
      const {view,keys,tiles}=ready
      if(!keys.length){self.postMessage({id,empty:true});return}
      const box=renderer.bitmapBox(view,grids,keys)
      const {x,y,w,h}=box
      const ratio=Math.min(view.ratio,Math.sqrt(4_000_000/(w*h)))
      const work=new OffscreenCanvas(Math.ceil(w*ratio),Math.ceil(h*ratio))
      const g=work.getContext('2d')
      if(!g||!work.transferToImageBitmap){self.postMessage({id,unsupported:true});return}
      g.scale(work.width/w,work.height/h)
      g.save();g.translate(-x,-y)
      renderer.draw(g,view,tiles)
      g.restore()
      renderer.soften(g,box)
      const bitmap=work.transferToImageBitmap()
      self.postMessage({id,bitmap,box,labels:tiles.flatMap(cell=>cell.labels)},[bitmap])
    }catch{
      queue.cancel();self.postMessage({id,failed:true})
    }
  }
}
