import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync as read} from 'node:fs'
import {runInNewContext} from 'node:vm'
import {landRings} from '../locations.mjs'

const source=['world','earth','cities'].map(name=>read('public/'+name+'.js','utf8')).join('\n;')
const {globeProjection,globeRadius,storyOverview,storyParts,cityShapes,marketForRing}=
  runInNewContext(source+'\n;({globeProjection,globeRadius,storyOverview,storyParts,cityShapes,marketForRing})')
const land=await cityShapes(landRings)
const market=(code,points)=>storyParts(code,land.filter(s=>marketForRing(s)===code),points)
const us=[-125,-66,24,50],es=[-9.6,4.6,35.65,43.9]
const usa=[[-74,40.71],[-122.42,37.77],[-117.16,32.71],[-122.3,47.6],[-80.2,25.8],[-149.9,61.2],[-157.86,21.3]]
const spain=[[2.17,41.39],[-3.70,40.42],[-8.41,43.36],[-16.25,28.46],[-5.32,35.89],[-2.94,35.29],[2.65,39.57]]
const places=points=>points.map(([lon,lat],i)=>({id:i+1,name:'City '+i,n:20-i,lon,lat}))
const screens=[[673,655],[390,273],[320,121],[440,259],[468,314],[1200,975]]
for(const [code,bounds,points] of [['ES',es,spain],['US',us,usa]])test(code+' has its own mainland frame, including both coasts and real outlying matches',()=>{
  const cities=places(points)
  const parts=market(code,cities)
  assert.equal(parts.groups.length,code==='ES'?3:2)
  assert.equal(parts.cities.length,code==='ES'?4:5)
  assert.deepEqual(new Set([...parts.cities,...parts.groups.flatMap(g=>g.places)]),new Set(cities))
  const [w,e,s,n]=bounds
  for(const [width,height] of screens){
    const unit=globeRadius(width,height)
    const {pose,boxes}=storyOverview(parts,bounds,width,height,unit,{x:(w+e)/2,y:(n+s)/2,z:23})
    const projection=globeProjection(pose.x,pose.y,pose.z*unit,width/2,height/2)
    assert.equal(boxes.length,parts.groups.length)
    for(const box of boxes){
      assert(box.width>=44&&box.height>=44)
      assert(box.x>=0&&box.y>=0&&box.x+box.width<=width&&box.y+box.height<=height)
      assert(box.group.places.length>0)
    }
    const a=parts.cities.map(p=>projection.at(p.lon,p.lat))
    for(const [x,y,z] of a){
      assert(z>0&&x>0&&x<width&&y>0&&y<height,code+' '+width+' '+x+','+y)
      assert(!boxes.some(b=>x>=b.x&&x<=b.x+b.width&&y>=b.y&&y<=b.y+b.height))
    }
    if(code==='US')assert(a[0][0]-a[1][0]>Math.min(width,height)*.58)
  }
})
test('areas without jobs stay quiet and an island city is never counted twice',()=>{
  const cities=places(spain)
  const empty=market('ES',cities.slice(0,3))
  assert.deepEqual(Array.from(empty.groups,g=>g.name),['Canarias','Ceuta','Melilla'])
  assert(empty.groups.every(g=>!g.places.length))
  assert.deepEqual(Array.from(market('PT',[]).groups,g=>g.name),['Açores','Madeira'])
  assert.equal(market('EC',[]).groups[0].name,'Galápagos')
  const palma=market('ES',[cities.at(-1)])
  assert.equal(palma.baleares,cities.at(-1))
  assert.equal(palma.cities[0],palma.baleares)
  assert(!palma.groups.some(g=>g.places.length))
  const single=market('ES',[cities[3]])
  assert.equal(single.cities.length,0)
  assert.equal(single.groups.length,3)
  assert.equal(single.groups[0].name,'Canarias')
  assert(single.groups[0].rings.length>2)
  assert.equal(single.groups[0].places[0],cities[3])
  assert.equal(market('PR',[]).groups.length,0)
})
test('both sides of the date line can belong to the same group without mutating source rows',()=>{
  const points=Object.freeze(places([[179,52],[-178,52],[-74,40]]).map(p=>Object.freeze(p)))
  const parts=market('US',points)
  assert.equal(parts.groups.length,2)
  assert.equal(parts.groups[1].places.length,0)
  assert.equal(parts.groups[0].name,'Alaska')
  assert.equal(parts.groups[0].places.length,2)
  assert.equal(parts.cities[0],points[2])
})

test('all markets retain every coastline exactly once, including archipelagos without any results',()=>{
  const codes=new Set(land.map(marketForRing).filter(cc=>cc.length===2))
  for(const code of codes){
    const shapes=land.filter(s=>marketForRing(s)===code).sort((a,b)=>b.area-a.area)
    const parts=storyParts(code,shapes,[])
    const assigned=parts.shapes.concat(parts.groups.flatMap(g=>g.rings))
    assert.equal(assigned.length,shapes.length,code)
    assert.equal(new Set(assigned).size,shapes.length,code)
    assert(parts.groups.length<=3,code)
    const {west,east,south,north}=shapes[0]
    const initial={x:(west+east)/2,y:(north+south)/2,z:500}
    for(const [w,h] of [[320,121],[390,273],[673,655]]){
      const unit=globeRadius(w,h)
      const {pose,boxes}=storyOverview(parts,[west,east,south,north],w,h,unit,initial)
      const project=globeProjection(pose.x,pose.y,pose.z*unit,w/2,h/2)
      for(const {xy} of parts.shapes){
        for(let i=0;i<xy.length;i+=2){
          const [x,y,z]=project.at(xy[i]/1000,xy[i+1]/1000)
          if(z<=0||x<0||y<0||x>w||y>h||boxes.some(b=>x>=b.x&&x<=b.x+b.width&&y>=b.y&&y<=b.y+b.height)){
            assert.fail(code+' '+w+'×'+h+' coast clipped at '+x+', '+y)
          }
        }
      }
    }
  }
})
