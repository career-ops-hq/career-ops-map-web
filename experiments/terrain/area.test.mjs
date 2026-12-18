import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {runInNewContext} from 'node:vm'
import links from '../../public/links.js'
import {resolveMap} from '../../sharing.mjs'

const source=readFileSync(new URL('../story/destinations.js',import.meta.url),'utf8')
const nearbyWorkplace=runInNewContext(source+'\nnearbyWorkplace')
const city={name:'Centre',id:10,country:'ES',slug:'centre'}
const across={name:'Across',id:20},along={name:'Along',id:30}
const towns=[{id:10,km:0},{id:20,km:8},{id:30,km:23}]
const drive=[[20,50],[30,25]]
const job={locations:[across,along],cities:[20,30]}
const model=(radius,minutes)=>({city,vicinity:{radius,minutes,drive,towns}})

test('a job in two towns follows the closest or the fastest eligible town',()=>{
  const km=nearbyWorkplace(job,model(25,0))
  assert.equal(km.place,across)
  assert.equal(km.label,'8 km')
  for(const time of [30,45,60]){
    const match=nearbyWorkplace(job,model(0,time))
    assert.equal(match.place,along)
    assert.equal(match.label,'~25 min by car')
  }
  assert.equal(nearbyWorkplace(job,model(0,0)),undefined)
  assert.equal(nearbyWorkplace({...job,cities:[20]},model(0,45)),undefined)
  assert.equal(nearbyWorkplace({...job,cities:[10,20,30]},model(0,45)),undefined)
  assert.equal(nearbyWorkplace({...job,locations:[]},model(25,0)),undefined)
})
test('sharing, cache keys and saved labels preserve one area constraint',()=>{
  const meta={version:'demo',total:100}
  const cities={slug:key=>key===city.slug?city:null}
  const base={city:'10',country:'ES',q:'data engineer',scope:'title'}
  const distinct=new Set()
  for(const query of [{},{drive:'30'},{drive:'45'},{drive:'60'},{radius:'25'}]){
    const filters={...base,...query}
    const path=links.mapPath(filters,{city,meta},'jobs')
    const {filters:parsed}=resolveMap(new URL(path,'https://example.test'),cities,meta)
    assert.equal(links.mapKey(parsed),links.mapKey(filters))
    assert.equal(links.reachLabel(parsed),query.drive?query.drive+' min by car':query.radius?'25 km':'')
    distinct.add(links.mapKey(filters))
  }
  assert.equal(distinct.size,5)
  const comparison={...base,compare:'30',drive:'45'}
  const path=links.mapPath(comparison,{city,meta},'compare')
  assert(!path.includes('drive='))
  assert(!links.mapKey(comparison).includes('drive='))
})

test('longer drives reveal a new destination without displacing all the busy inner towns',()=>{
  const script=readFileSync(new URL('./travel.js',import.meta.url),'utf8')
  const arrange=runInNewContext(script+'\nprioritizeOuterTowns')
  const towns=[1,2,3,4,5,6,7].map(id=>({id}))
  const places=new Map(towns.map(({id},i)=>[id,{time:[10,15,20,20,30,45,55][i],timeExtra:8-i}]))
  function ids(limit,applied=0,narrow=false){
    const visible=towns.filter(p=>places.get(p.id).time<=limit)
    arrange(visible,places,limit,applied,applied!==limit,narrow)
    return visible.slice(0,narrow?2:5).map(p=>p.id)
  }
  assert.deepEqual(ids(30),[1,2,3,4,5])
  assert.deepEqual(ids(45),[6,1,2,3,4])
  assert.deepEqual(ids(60),[7,6,1,2,3])
  assert.deepEqual(ids(60,60),ids(60))
  assert.deepEqual(ids(60,30,true),[7,1])
  places.get(7).timeExtra=0
  assert.deepEqual(ids(60),ids(45))
})

test('a crowded first destination leaves room for a different outer town with new jobs',()=>{
  const pick=runInNewContext(readFileSync(new URL('./travel.js',import.meta.url),'utf8')+'\ntryOuterTown')
  const towns=Array.from({length:80},(_,id)=>({id}))
  const places=new Map(towns.map(({id})=>[id,{time:[60,30,45,50,45,55][id]??60,timeExtra:id===3?0:1}]))
  function tried(limit,firstFit){
    const sequence=[]
    pick(towns,places,limit,({id})=>{sequence.push(id);return id===firstFit})
    return sequence
  }
  assert.deepEqual(tried(30,1),[])
  assert.deepEqual(tried(45,4),[2,4])
  assert.deepEqual(tried(60,5),[0,5])
  assert.equal(tried(60,-1).length,8)
})

test('a coastline can bias the drive frame without moving a balanced map or a short sheet',()=>{
  const move=runInNewContext(readFileSync(new URL('./travel.js',import.meta.url),'utf8')+'\ndriveFrameOffset')
  const origin={lat:0,lon:179.9}
  const pin=(lon,lat,time=25,timeExtra=1)=>({lon,lat,time,timeExtra})
  const shift=(places,height=400)=>Array.from(move(origin,places,45,30000,400,height))
  assert.deepEqual(shift([]),[0,0])
  assert.deepEqual(shift([pin(179.5,0),pin(-179.7,0)]),[0,0])
  assert.deepEqual(shift([pin(179.5,0,50),pin(179.5,0,20,0)]),[0,0])
  assert.deepEqual(shift([pin(179.5,0)],130),[0,0])
  const north=shift([pin(-179.7,.45)]),south=shift([pin(179.5,-.45)])
  // Leave 24 px above or below the most distant point, including
  // a crossing of the date line. Keep the start near the centre.
  const extent=30000*Math.sin(.45*Math.PI/180)
  assert.equal(north[0],-50)
  assert.equal(south[0],50)
  assert(Math.abs(200+north[1]-extent-24)<1e-6&&north[1]<=400/6)
  assert(Math.abs(200-south[1]-extent-24)<1e-6&&-south[1]<=400/6)
  // A single vacancy can list both the origin and a second town.
  assert.deepEqual(Array.from(move(origin,[pin(-179.7,.45,20,0)],45,30000,400,400,true)),north)
})

test('short connectors can clear other pins and avoid X-shaped crossings',()=>{
  const cost=runInNewContext(readFileSync(new URL('./travel.js',import.meta.url),'utf8')+'\nareaLeaderPenalty')
  const grid=(...points)=>({obscured(box,check){
    let count=0
    for(const p of points)if(check(p)&&++count===7)break
    return count
  }})
  const line={px:5,py:10,x:90,y:10}
  const pin={x:33,y:10,n:100}
  const important=p=>p.n>=50
  assert.equal(cost(line,grid({x:4,y:10},{x:7,y:10},{x:50,y:18},{x:91,y:10}),important,[]),0)
  const faint=cost(line,grid({...pin,n:2}),important,[])
  const bright=cost(line,grid(pin),important,[])
  assert(faint>0&&Number.isFinite(faint))
  assert.equal(bright,Infinity)
  const crowd=Array.from({length:9},(_,i)=>({x:14+i*2,y:10,n:1}))
  assert.equal(cost(line,grid(...crowd,pin),important,[]),Infinity)
  assert(Number.isFinite(cost(line,grid(...crowd),important,[])))
  const cross={px:30,py:0,x:30,y:31}
  assert.equal(cost(line,grid(),important,[{}, {leader:cross}]),bright)
  assert.equal(cost(cross,grid(),important,[{leader:line}]),bright)
  assert.equal(cost({...cross,px:92,x:92},grid(),important,[{leader:line}]),0)
  assert.equal(cost({...line,py:15,y:15},grid(),important,[{leader:line}]),0)
})

test('long leaders leave breathing room by other important towns',()=>{
  const cost=runInNewContext(readFileSync(new URL('./travel.js',import.meta.url),'utf8')+'\nareaLabelSpacing')
  const frame={right:320,top:0,floor:400}
  const spacing=(...args)=>cost(...args,frame,290,310,[])
  const m={x:40,y:40,n:90},other={x:130,y:87,n:59}
  const box={x:50,y:30,width:100,height:50,m}
  const grid=(...points)=>({obscured:(_,visit)=>points.forEach(visit)})
  const important=p=>p.n>=50
  assert.equal(spacing(box,grid(m,{...other,n:10}),important,65),0)
  assert.equal(spacing(box,grid(other),important,10),0)
  assert.equal(spacing(box,grid({...other,y:103}),important,65),0)
  const near=spacing(box,grid(m,other),important,65)
  assert(near>0&&near<200)
  assert(spacing(box,grid(other,{...other,y:82}),important,65)>near)
})

test('a narrow dock keeps reachable endpoints clear of both edges when possible',()=>{
  const move=runInNewContext(readFileSync(new URL('./travel.js',import.meta.url),'utf8')+'\ndriveFrameOffset')
  const origin={lat:0,lon:0}
  const pin=lon=>({lon,lat:0,time:45,timeExtra:1})
  const width=304,r=8900
  const [dx,dy,scale]=move(origin,[pin(-.94),pin(.95)],45,r,width,340,false,true)
  const x=lon=>width*.52+dx+r*scale*Math.sin(lon*Math.PI/180)
  assert(scale>.85&&scale<1)
  assert(x(-.94)>=24-1e-6&&x(.95)<=width-24+1e-6)
  assert.equal(dy,0)
  assert.equal(move(origin,[pin(-.2),pin(.4)],45,r,width,340,false,true)[2],1)
})

test('a short drag should not squeeze an edge caption onto its own pin',()=>{
  const cost=runInNewContext(readFileSync(new URL('./travel.js',import.meta.url),'utf8')+'\nareaLabelSpacing')
  const m={x:197.5,y:345}
  const box={x:207.5,y:326,width:96,height:38,m}
  const frame={right:304,top:50,floor:367}
  const score=(changes={})=>cost({...box,...changes},{obscured(){}},()=>false,10,frame,140,170,[])
  assert(score()>0)
  assert.equal(score({x:91.5}),0)
  assert.equal(score({y:297}),0)
  assert(score({x:6,y:54,m:{x:110,y:58}})>0)
  assert(score({x:170,y:54,m:{x:220,y:101}})>0)
})

test('driving labels have off-diagonal alternatives for each quadrant and size',()=>{
  const slots=runInNewContext(readFileSync(new URL('./travel.js',import.meta.url),'utf8')+'\nareaLabelSlots')
  for(const sign of [-1,1])for(const up of [-1,1])for(const near of [10,16])for(const small of [true,false]){
    const options=slots(sign,up,near,small)
    assert.equal(options,slots(sign,up,near,small))
    assert.equal(options.some(([h])=>Math.abs(h)===.5),small)
    assert.deepEqual(Array.from(options[0]),[sign,up,near,small])
    assert(options.some(([h,v,d,,dy])=>h===sign&&v===up&&d>near&&dy===near))
    assert(options.some(([h,v,d,,dy])=>h===sign&&v===up&&d===near&&dy>near))
  }
})

test('only the first switch may skip ranges with no additional postings',()=>{
  const choose=runInNewContext(readFileSync(new URL('./travel.js',import.meta.url),'utf8')+'\nfirstCommuteLimit')
  const times=[0,30,45,60],km=[0,25,50,100]
  const city={0:473,30:473,45:473,60:520}
  assert.equal(choose(city,times),60)
  assert.equal(choose(city,times,30),30)
  assert.equal(choose({...city,45:474},times),45)
  assert.equal(choose({...city,30:474,45:474},times,60),60)
  assert.equal(choose({...city,60:473},times),30)
  assert.equal(choose(null,times),30)
  assert.equal(choose({0:0,25:0,50:3,100:9},km),50)
  assert.equal(choose({0:0,25:4,50:4,100:9},km),25)
  assert.equal(choose({0:4,25:4,50:4,100:4},km,100),100)
})

test('changing limits skips a fetch only for the same postings, page and query',async()=>{
  const scripts=['../../public/links.js','../../public/data.js','./travel.js']
    .map(file=>readFileSync(new URL(file,import.meta.url),'utf8')).join('\n;\n')
  const config={version:'release',terrain:{driving:{}}}
  const document={getElementById:()=>({textContent:JSON.stringify(config)})}
  const calls=[]
  const local=[towns[0],towns[1],{id:30,km:32}]
  // One town is 8 km across water, another is 32 km along a fast road.
  // Both limits give two matches, but one job is different.
  async function fetch(url,options){
    calls.push(options.body)
    const p=new URLSearchParams(options.body),radius=+p.get('radius'),minutes=+p.get('drive')
    const ids=[10]
    if(radius>=25||minutes>=50)ids.push(20)
    if(radius>=50||minutes>=25)ids.push(30)
    return Response.json({meta:{version:'release'},countries:[],local:{places:local},city,
      matches:ids.length,offset:+p.get('offset'),cards:ids.map(id=>({id})),vicinity:{
        towns:local,drive,minutes,radius,totals:{0:1,25:2,50:3,100:3},driveTotals:{0:1,30:2,45:2,60:3},
        driveOverlap:{25:{30:1,45:1,60:2},50:{30:2,45:2,60:3}},
        examples:[{city:20,id:20,inResults:ids.includes(20)}]
      }})
  }
  const query=runInNewContext(scripts+'\nmapData',{document,URLSearchParams,fetch,AbortController})
  const get=change=>query({city:'10',country:'ES',radius:'0',...change})
  const near=await get({radius:25}),fast=await get({drive:30})
  assert.equal(near.cards[1].id,20)
  assert.equal(fast.cards[1].id,30)
  assert.equal(fast.vicinity.examples[0].inResults,false)
  assert.equal(calls.length,2)
  const longer=await get({drive:45})
  assert.equal(longer.cards,fast.cards)
  assert.equal(longer.vicinity.minutes,45)
  assert.equal(fast.vicinity.minutes,30)
  assert.equal(calls.length,2)
  const both=await get({radius:50})
  const hour=await get({drive:60})
  assert.equal(hour.cards,both.cards)
  assert.equal(hour.vicinity.radius,0)
  assert.equal(hour.vicinity.examples[0].inResults,true)
  assert.equal(calls.length,3)
  await get({drive:45,offset:10})
  await get({drive:45,q:'driver'})
  await get({drive:45,remote:1})
  assert.equal(calls.length,6)
})

test('switches reuse a shared posting even when no single town meets both limits',()=>{
  const scripts=readFileSync(new URL('./travel.js',import.meta.url),'utf8')
  const [common,reuse]=runInNewContext(scripts+'\n;[commonCommute,equivalentCommute]')
  const data={...model(25,0),offset:0,cards:[job],matches:1}
  const area=data.vicinity
  area.towns=[towns[0],towns[1],{id:30,km:32}]
  area.totals={0:0,25:1,50:1,100:1}
  area.driveTotals={0:0,30:1,45:1,60:1}
  area.driveOverlap={25:{30:1,45:1,60:1},50:{30:1,45:1,60:1}}
  assert.equal(common(area,25,30),1)
  assert.equal(common(area,25,0),0)
  assert.equal(common(area,0,45),0)
  const args=new URLSearchParams('city=10&drive=30')
  assert.equal(reuse(data,args).cards,data.cards)
  for(const n of [undefined,0,2,-1,0.5,'1']){
    area.driveOverlap[25][30]=n
    assert.equal(reuse(data,args),undefined)
  }
  delete area.driveOverlap
  assert.equal(reuse(data,args),undefined)
  assert.equal(common(area,100,30),1)
})

test('the origin alone can match every limit without a new request',()=>{
  const reuse=runInNewContext(readFileSync(new URL('./travel.js',import.meta.url),'utf8')+'\nequivalentCommute')
  const data={...model(0,0),offset:0,cards:[job],matches:1}
  data.vicinity.totals={0:1,25:1,50:1,100:1}
  data.vicinity.driveTotals={0:1,30:1,45:1,60:1}
  const limit=q=>reuse(data,new URLSearchParams('city=10&'+q))
  for(const key of ['drive=30','drive=45','drive=60','radius=25','radius=50','radius=100']){
    assert.equal(limit(key).cards,data.cards)
  }
  for(const key of ['drive=25','drive=030','radius=10','drive=45&radius=50','drive=30&offset=10']){
    assert.equal(limit(key),undefined)
  }
})

test('distance shows new reach at 50 and 100 km, including places without a short drive',()=>{
  const {arrange,tryTown}=runInNewContext(readFileSync(new URL('./travel.js',import.meta.url),'utf8')+
    '\n;({arrange:prioritizeOuterTowns,tryTown:tryOuterTown})')
  const places=new Map([2,8,25,26,50,51,60,90].map((km,id)=>[id,{km,extra:1,time:25,timeExtra:1}]))
  places.get(5).extra=0 // Already listed in a closer town.
  delete places.get(6).time
  const order=(limit,applied=0,narrow=false)=>{
    const visible=[...places.keys()].filter(id=>places.get(id).km<=limit).map(id=>({id}))
    arrange(visible,places,limit,applied,applied!==limit,narrow,false)
    return visible.map(p=>p.id)
  }
  assert.deepEqual(order(25),[0,1,2])
  assert.deepEqual(order(50),[3,0,1,2,4])
  assert.deepEqual(order(100).slice(0,4),[6,3,0,1])
  assert.deepEqual(order(100,50).slice(0,3),[6,0,1])
  assert.deepEqual(order(100,100,true).slice(0,3),[6,0,1])
  const tried=[]
  tryTown(order(100).map(id=>({id})),places,100,({id})=>{tried.push(id);return id===7},false)
  assert.deepEqual(tried,[6,7])
})

test('two London labels that fit at rest need a different slot before dragging toward the header',()=>{
  const geometry=readFileSync(new URL('../../public/earth.js',import.meta.url),'utf8')
  const travel=readFileSync(new URL('travel.js',import.meta.url),'utf8')
  const {fits,cost}=runInNewContext(geometry+'\n'+travel+'\n;({fits:fitsShifted,cost:areaLabelSpacing})')
  // When the upper label hits the header the second one keeps moving.
  // Its leader would cross the lower edge of the first label.
  const a={m:{x:144,y:89},x:154,y:55,width:84,height:38,slot:[1,-.5,10,true]}
  const b={m:{x:103,y:95},x:180,y:105,width:84,height:38,slot:[1,1,77,true,10]}
  assert.equal(fits(b,a,0,0,304,367,50),true)
  assert.equal(fits(b,a,0,-19,304,367,50),false)
  const frame={right:304,floor:367,top:50}
  assert.equal(cost(b,{obscured(){}},()=>false,79,frame,158,200,[a]),Infinity)
  assert.equal(fits({...b,slot:[-1,1,10,true,27]},a,0,-19,304,367,50),true)
})

test('confirmed drive times fit reachable jobs and the departure inside the usable screen',()=>{
  const move=runInNewContext(readFileSync(new URL('./travel.js',import.meta.url),'utf8')+'\ndriveFrameOffset')
  const origin={lat:0,lon:179.9},r=90000
  const places=new Map([
    [1,{time:20,timeExtra:10,lat:0,lon:-179.99}],
    [2,{time:40,timeExtra:0,lat:.22,lon:-179.96}],
    [3,{time:55,timeExtra:2,lat:-.27,lon:179.78}],
    [4,{time:75,timeExtra:999,lat:2,lon:170}],
    [5,{time:20,timeExtra:1,lat:null,lon:177}]
  ])
  const rad=Math.PI/180
  for(const [w,h] of [[850,720],[320,245],[200,100]]){
    let lastScale=Infinity
    for(const duration of [30,45,60]){
      const [dx,dy,k]=move(origin,places,duration,r,w,h,false,w<400,true)
      assert(k>0&&k<lastScale,'Each new band in this example expands the frame')
      lastScale=k
      const seen=[origin,...[...places.values()].filter(p=>p.time<=duration&&Number.isFinite(p.lat))]
      const xs=seen.map(p=>dx+k*r*Math.cos(p.lat*rad)*Math.sin((p.lon-origin.lon)*rad))
      const ys=seen.map(p=>dy-k*r*Math.sin(p.lat*rad))
      assert(Math.max(...xs.map(Math.abs))<=w*.42&&Math.max(...ys.map(Math.abs))<=h*.42)
      assert(Math.abs(Math.max(...xs)+Math.min(...xs))<.001)
      assert(Math.abs(Math.max(...ys)+Math.min(...ys))<.001)
    }
  }
  assert.equal(move(origin,new Map([[1,{time:5,lat:0,lon:179.901}]]),30,r,1200,900,false,false,true)[2],2.85)
  assert.deepEqual([...move(origin,new Map(),30,r,1200,900,false,false,true)],[0,0])
  assert.deepEqual([...move(origin,places,30,r,75,60,false,true,true)],[0,0])
})

test('a busy corridor keeps its leading jobs and leaves space for separate routes',()=>{
  const arrange=runInNewContext(readFileSync(new URL('./travel.js',import.meta.url),'utf8')+'\nspreadDriveLabels')
  const towns=Array.from({length:6},(_,i)=>({id:i,x:10+i*2,y:100+i}))
  towns.push({id:6,x:-10,y:-120},{id:7,x:160,y:3})
  const jobs=new Map(towns.map(p=>[p.id,{timeExtra:p.id<6?54:1}]))
  const ids=pins=>pins.map(p=>p.id),initial=ids(towns)
  arrange(towns,jobs,0,0,2)
  assert.deepEqual(ids(towns),initial)
  arrange(towns,jobs,0,0,5)
  assert.deepEqual(ids(towns.slice(0,2)),[0,1])
  assert.deepEqual(ids(towns.slice(2,4)).sort(),[6,7])
  assert.deepEqual(ids(towns).sort(),initial)
})

test('area previews start with the result leader and then visit eligible workplaces once',()=>{
  const examples=runInNewContext(source+'\n'+readFileSync(new URL('./explore.js',import.meta.url),'utf8')+'\ncommutePreviews')
  const rows=[
    {id:11,url:'https://example.test/11',company:'Leader',cities:[10]},
    {id:12,url:'https://example.test/12',company:'Local',cities:[10]},
    {id:13,url:'https://example.test/13',company:'Across',cities:[20],locations:[across]},
    {id:14,url:'https://example.test/11',company:'Mirror',cities:[10]},
    {id:15,url:'https://example.test/15',company:'Warning',cities:[20]}
  ]
  function options(radius,minutes){
    const data=model(radius,minutes)
    data.cards=rows
    data.local={places:[city,across,along,{id:40,name:'Outside'}]}
    data.vicinity={...data.vicinity,skipPreviews:[15],examples:[
      {id:13,company:'Across',city:20,inResults:true},
      {id:16,company:'Along',city:30,inResults:true},
      {id:16,company:'Along',city:40,inResults:true}
    ]}
    return data
  }
  const timed=options(0,30)
  const list=examples(timed)
  assert.deepEqual(Array.from(list,p=>p.id),[11,16,12,13])
  assert.equal(list[1].previewTrip.place,along)
  assert.equal(list[1].previewTrip.label,'~25 min by car')
  assert.equal(list[3],rows[2],'The sample office at 50 min must not be used, even on a shared job')
  const distance=examples(options(25,0))
  assert.deepEqual(Array.from(distance,p=>p.id),[11,13,16,12])
  assert.equal(distance[1].previewTrip.source,rows[2])
  assert.equal(distance[1].previewTrip.label,'8 km')
  assert.deepEqual(Array.from(examples(options(0,0)),p=>p.id),[11,12,13])
  assert.equal(rows[2].previewTrip,undefined,'Original result cards are never annotated')
  const none=options(0,60)
  none.vicinity.examples.forEach(p=>{p.inResults=false})
  assert.deepEqual(Array.from(examples(none),p=>p.id),[11,12,13])
})
