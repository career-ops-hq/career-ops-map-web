import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync as read} from 'node:fs'
import {runInNewContext} from 'node:vm'
import {gzipSync} from 'node:zlib'
import {createCanvas} from '@napi-rs/canvas'

const regions=JSON.parse(read('data/geo/subdivisions.json'))
const sources=['public/earth','public/cities','experiments/story/destinations','experiments/story/subdivisions']
const code=sources.map(file=>read(file+'.js','utf8')).join('\n;')
const setup=fetch=>runInNewContext(code+'\n;({cityFlight,nearbyDestinations,cityBoundaries,globeProjection})',
  {fetch,subdivisionIndex:'/index'})
const {cityFlight,nearbyDestinations}=setup()
const close=(a,b)=>assert(Math.abs(a-b)<1e-8,a+' and '+b)

test('geographic data is country-sized, internally consistent and free of cross-world chords',()=>{
  assert.equal(regions.ES.labels.length,52)
  assert(regions.ES.labels.some(([n])=>n==='Sevilla'))
  assert(regions.GB.labels.some(([n])=>n==='Manchester'))
  assert.equal(regions.US.labels.length,51)
  for(const [country,area] of Object.entries(regions)){
    assert.match(country,/^[A-Z]{2}$/)
    assert(gzipSync(JSON.stringify(area)).length<75000)
    for(const [name,...anchors] of area.labels){
      assert(name&&anchors.length&&anchors.length%3===0)
      for(let i=0;i<anchors.length;i+=3){
        assert(Math.abs(anchors[i])<=180000&&Math.abs(anchors[i+1])<=90000)
        assert(anchors[i+2]>=0)
      }
    }
    for(const line of area.lines){
      assert(line.length>=4&&line.length%2===0)
      let x=0,y=0
      for(let i=0;i<line.length;i+=2){
        x+=line[i];y+=line[i+1]
        assert(Math.abs(x)<=180000&&Math.abs(y)<=90000)
        assert(Math.abs(line[i])<=180000)
      }
    }
  }
})

test('filters, scope and straight-line distance govern nearby alternatives',()=>{
  const city={id:1,country:'GB',name:'Manchester',lon:-2.23743,lat:53.48095,n:18}
  const place=(id,lat,n,country='GB')=>({...city,id,lat,n,country})
  const london={id:3,country:'GB',name:'London',lon:-.12574,lat:51.50853,n:217}
  const places=[city,place(2,53.40,40),london,place(4,51,2),place(5,57,999),
    place(6,54,0),place(7,53.9,500,'IE')]
  const matches=nearbyDestinations(city,places,25,20)
  assert.equal(matches.length,2)
  assert.equal(matches[0].place.id,3)
  assert.equal(Math.round(matches[0].km),262)
  assert.equal(matches[1].more,false)
  assert.equal(nearbyDestinations(city,[],25,0).length,0)
})

test('a flight settles at each endpoint and moves continuously across the date line',()=>{
  for(const longitude of [-2,179]){
    const from={x:longitude,y:53,z:110},to={x:longitude===179?-179:0,y:51,z:135}
    const path=cityFlight(from,to,1.3)
    const frames=Array.from({length:101},(_,i)=>path.at(i/100))
    close(frames[0].x,from.x)
    close(frames[0].z,from.z)
    close(frames.at(-1).x,from.x+2)
    close(frames.at(-1).y,to.y)
    close(frames.at(-1).z,to.z)
    assert(Math.min(...frames.map(f=>f.z))<from.z*.6)
    assert(frames.every((f,i)=>!i||f.x>frames[i-1].x&&f.x-frames[i-1].x<.1))
  }
  assert.equal(cityFlight({x:1,y:2,z:5},{x:1,y:2,z:15},1),null)
})

test('a paused map gets real boundaries, one cached load per country, and can retry a failed load',async()=>{
  const requests=[]
  const {cityBoundaries,globeProjection}=setup(async path=>{
    requests.push(path)
    if(requests.length===1)return new Response('offline',{status:503})
    return Response.json(path==='/index'?{ES:'/spain'}:regions.ES)
  })
  assert.equal(requests.length,0)
  await assert.rejects(cityBoundaries.get('ES'),/Missing/)
  const [a,b]=await Promise.all([cityBoundaries.get('ES'),cityBoundaries.get('ES')])
  assert.equal(a,b)
  assert.equal(await cityBoundaries.get('XX'),null)
  assert.deepEqual(requests,['/index','/index','/spain'])
  const r=19000,g=createCanvas(708,520).getContext('2d')
  const project=globeProjection(-3.7,40.4,r,354,260)
  cityBoundaries.borders(a,g,project,r,354,260,.03)
  const pixels=g.getImageData(0,0,708,520).data
  assert(pixels.some((v,i)=>i%4===3&&v>50),'Madrid has visible internal boundaries')
  const names=[]
  g.fillText=s=>names.push(s)
  const frame={right:708,top:0,floor:520}
  cityBoundaries.captions(a,g,project,r,frame,[],[])
  assert(names.includes('MADRID'))
  names.length=0
  cityBoundaries.captions(a,g,project,r,frame,[{x:0,y:0,width:708,height:520}],[])
  assert.equal(names.length,0)
})
test('province rings close exactly at their shared endpoints, including islands',()=>{
  for(const [code,{lines,internal,labels,regions:polygons,admin,coastal}] of Object.entries(regions)){
    assert.equal(labels.length,polygons.length,code)
    assert(labels.length>=2)
    assert(internal<=lines.length)
    const ends=lines.map(row=>{
      let x=0,y=0
      for(let j=0;j<row.length;j+=2){x+=row[j];y+=row[j+1]}
      return [row[0]+','+row[1],x+','+y]
    })
    for(const rings of polygons){
      assert(rings.length,code)
      for(const path of rings){
        let first,last
        for(const ref of path){
          assert(ref&&ends[Math.abs(ref)-1],code)
          const [a,b]=ends[Math.abs(ref)-1]
          const start=ref>0?a:b,end=ref>0?b:a
          first??=start
          if(last)assert.equal(last,start,code)
          last=end
        }
        assert.equal(first,last,code)
      }
    }
    for(const i of [...Object.values(admin),...Object.values(coastal)])assert(labels[i],code)
  }
})

test('coastal IDs, active filters, radius and unknown locations select only their own administrative areas',async()=>{
  const {cityBoundaries:b}=setup(async path=>Response.json(path==='/index'?{ES:'ES',US:'US'}:regions[path]))
  const es=await b.get('ES'),us=await b.get('US')
  const santander={id:3109718,lon:-3.80444,lat:43.46472,region:'39',country:'ES',n:2}
  const madrid={id:3117735,lon:-3.70256,lat:40.4165,region:'29',country:'ES',n:3}
  const barcelona={id:3128760,lon:2.15899,lat:41.38879,region:'56',country:'ES',n:0}
  const miami={id:4164138,lon:-80.19366,lat:25.77427,region:'FL',country:'US',n:12}
  assert.equal(b.locate(us,miami).label[0],'Florida')
  assert.equal(b.locate(es,santander).label[0],'Cantabria')
  assert.equal(b.locate(es,{lon:-30,lat:0}),undefined)
  const data={local:{places:[santander,madrid,barcelona,miami,{n:5,country:'ES'}]}}
  const lit=()=>[...b.matches(es,'ES',data)].map(s=>s.label[0])
  assert.deepEqual(lit(),['Cantabria','Madrid'])
  data.city=madrid
  assert.deepEqual(lit(),['Madrid'])
  const toledo={id:2510409,lon:-4.0245,lat:39.8581,country:'ES',n:4}
  data.local.places.push(toledo)
  data.vicinity={radius:50,towns:[{id:madrid.id,km:0},{id:toledo.id,km:69}]}
  assert.deepEqual(lit(),['Madrid'])
  data.vicinity.radius=100
  assert.deepEqual(lit(),['Madrid','Toledo'])
  data.local.places=[]
  assert.deepEqual(lit(),[])
})

test('a late country or role cannot recolor the active selection',async()=>{
  let spain,sweden,changed=0
  const {cityBoundaries:b,globeProjection}=setup(path=>{
    if(path==='/index')return Promise.resolve(Response.json({ES:'ES',SE:'SE'}))
    return new Promise(resolve=>{if(path==='ES')spain=resolve;else sweden=resolve})
  })
  const layer=b.layer(()=>changed++)
  const empty={local:{places:[]}}
  const tick=()=>new Promise(resolve=>setImmediate(resolve))
  layer.select('ES',empty);await tick()
  layer.select('SE',empty);await tick()
  layer.select('SE',{local:{places:[{id:1,country:'SE',lat:59.33,lon:18.06,n:2}]}})
  sweden(Response.json(regions.SE));await tick()
  spain(Response.json(regions.ES));await tick()
  assert.equal(changed,1)
  assert(layer.ready)
  const ctx=createCanvas(450,360).getContext('2d')
  layer.step(20,true)
  const project=globeProjection(17,59.5,3100,225,180)
  layer.paint(ctx,project,3100,225,180,.12)
  const [x,y]=project.at(17.88,59.55)
  const opacity=()=>ctx.getImageData(x|0,y|0,1,1).data[3]
  const full=opacity()
  assert(full>0,'The most recent Stockholm search is lit')
  // An administrative fill over water must vanish when streets arrive.
  for(const tint of [.5,0,1]){
    ctx.clearRect(0,0,450,360)
    layer.paint(ctx,project,3100,225,180,.12,undefined,tint)
    assert(Math.abs(opacity()-full*tint)<=1)
    assert.equal(ctx.globalAlpha,1)
    assert(ctx.getImageData(0,0,450,360).data.some((v,i)=>i%4===3&&v>0),'Boundaries remain visible')
  }
  layer.clear()
  assert(!layer.ready)
})
