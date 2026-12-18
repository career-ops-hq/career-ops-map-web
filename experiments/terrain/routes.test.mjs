// Geometry and animation contracts run without a DOM, a map edition, or
// network access. The browser checks exercise the actual final projection.
import test from 'node:test'
import assert from 'node:assert/strict'
import {beyondHour,crossesRoad,decodeRoads,destinations,measurement,previewArcs,projectRoads,pulsePath} from './routes.mjs'
import {drivingIndex,drivingLibrary} from './files.mjs'
import {join} from 'node:path'

const origin=1
const data={
  schema:1,origin,
  // One trunk from (0,0) to (10,0). The short exit reaches (20,0)
  // directly. The long one bends through (15,12) and rejoins it there.
  arcs:[[0,0,500000,0,500000,0],[1000000,0,1000000,0],
    [1000000,0,500000,1200000,500000,-1200000],[2000000,0,200000,0,800000,0],
    [0,0,0,900000]],
  trips:[[2,30,[0,1,3]],[3,45,[0,2,3]],[4,null,[4],[0,9]]]
}
const roads=decodeRoads(data,origin)
const project={at:(x,y)=>[x,y,1]}
const view={places:new Map([[2,{time:30,timeExtra:6,lon:30,lat:0}],
  [3,{time:45,timeExtra:2,lon:30,lat:0}],[4,{lon:0,lat:9}]]),
  origin:{lon:0,lat:0},project,frame:{narrow:false},tags:[2,3,4],timed:true,timeLimit:45,applied:30}
const width=(arcs,tail,head)=>{
  const pieces=[]
  pulsePath({moveTo(x,y){pieces.push([[x,y]])},lineTo(x,y){pieces.at(-1).push([x,y])}},arcs,tail,head)
  return pieces
}

test('a shared trunk has one crest, forks simultaneously and recombines once',()=>{
  const arcs=projectRoads(roads,[2,3],project)
  assert.equal(arcs.length,4)
  assert.deepEqual(width(arcs,4,8),[[[4,0],[5,0],[8,0]]])
  assert.deepEqual(width(arcs,8,10),[[[8,0],[10,0]]])
  assert.deepEqual(width(arcs,10,23),[[[10,0],[15,0]],[[10,0],[15,12]]])
  assert.deepEqual(width(arcs,36,39),[[[20,0],[22,0],[23,0]]])
  assert.deepEqual(width(arcs,46,49),[])
  const reversed=projectRoads(roads,[3,2,2],project)
  assert.deepEqual(width(reversed,36,39),width(arcs,36,39))
  assert.deepEqual(width(arcs,-9,0),[])
  assert.deepEqual(width(arcs,12,12),[])
})

test('a round trip on one approach keeps the shared exit in sync, across every segment of the other approach',()=>{
  // The long journey revisits the fork after a short turn. Both roads
  // rejoin at 20,0. A coordinate graph would treat this as a global cycle.
  const network=decodeRoads({schema:1,origin,
    arcs:[[0,0,1000000,0],[1000000,0,800000,0],[1800000,0,200000,0],
      [1000000,0,500000,1200000,500000,-1200000],[2000000,0,1000000,0],
      [1000000,0,0,200000],[1000000,200000,0,-200000]],
    trips:[[2,30,[0,1,2,4]],[3,45,[0,5,6,3,4]]]},origin)
  for(const order of [[2,3],[3,2,3]]){
    const paths=projectRoads(network,order,project)
    assert.equal(paths.length,7)
    const timing=paths.sort((a,b)=>a.id-b.id).map(a=>[a.offset,a.span])
    assert.deepEqual(timing,[[0,10],[10,24],[34,6],[14,26],[40,10],[10,2],[12,2]])
    assert.deepEqual(width(paths,40,44),[[[20,0],[24,0]]])
  }
})

test('crossing at a point without sharing the road leaves both pulses independent',()=>{
  const junction=decodeRoads({schema:1,origin,
    arcs:[[0,0,1000000,0],[1000000,0,0,100000],
      [0,0,500000,1200000,500000,-1200000],[1000000,0,100000,0]],
    trips:[[2,30,[0,1]],[3,45,[2,3]]]},origin)
  assert.deepEqual(projectRoads(junction,[2,3],project).map(a=>a.offset),[0,10,0,26])
})

test('a highly fragmented route does not depend on the browser call stack',()=>{
  const arcs=Array.from({length:14000},(_,i)=>[i,0,i+1,0])
  const trips=new Map([[2,{ids:[...arcs.keys()]}]])
  const projected=projectRoads({arcs,trips},[2],project)
  assert.equal(projected.at(-1).offset,arcs.length-1)
})

test('the front moves in screen pixels and remains clipped at non-visible projections',()=>{
  const path=projectRoads(roads,[2],{at:(x,y)=>[x*2,y,1]})
  assert.deepEqual(width(path,38,47),[[[38,0],[40,0]],[[40,0],[44,0],[47,0]]])
  assert.deepEqual(projectRoads(roads,[2],{at:(x,y)=>[x,y,x>20?-1:1]}),[])
  assert.deepEqual(projectRoads(roads,[2],{at:()=>[1,2,1]}),[])
})

test('captions avoid both bends and long straights, without hiding empty corners',()=>{
  const arc=[{points:[{x:0,y:0},{x:120,y:120},{x:230,y:120}]}]
  const hits=(x,y)=>crossesRoad(arc,{x,y,width:12,height:10})
  assert(hits(45,50))
  assert(hits(175,106))
  assert(!hits(71,12))
  assert(!hits(277,115))
})

test('a loop and repeated arc do not create an infinite schedule or duplicate pulses',()=>{
  const loop=decodeRoads({schema:1,origin,arcs:[[0,0,100000,0],[100000,0,-100000,0]],trips:[[2,30,[0,1,0]]]},origin)
  const arcs=projectRoads(loop,[2],project)
  assert.deepEqual(arcs.map(a=>[a.offset,a.span]),[[0,1],[1,1]])
  assert.deepEqual(width(arcs,0,1),[[[0,0],[1,0]]])
})

test('only a verified longer drive can supply an over-hour label',()=>{
  const town=view.places.get(4)
  assert(beyondHour(roads,4,town))
  for(const other of [null,{...town,lat:10},{...town,time:25},{...town,lon:1}])
    assert(!beyondHour(roads,4,other))
  assert(!beyondHour(roads,2,view.places.get(2)))
  assert(!beyondHour(roads,7,town))
})

test('City stays quiet, an inspected town overrides the preview, missing time is never zero',()=>{
  assert.deepEqual(destinations(roads,{...view,timeLimit:0},0,0),[])
  assert.deepEqual(destinations(roads,{...view,timeLimit:30},0,0),[2])
  assert.deepEqual(destinations(roads,view,0,0),[2,3])
  assert.deepEqual(destinations(roads,view,3,2),[3])
  assert.deepEqual(destinations(roads,{...view,timeLimit:0},2,0),[2])
  assert.deepEqual(destinations(roads,view,4,2),[])
  assert.deepEqual(destinations(roads,view,1,2),[])
  assert.deepEqual(destinations(roads,{...view,places:new Map([[3,{time:25}]])},3,0),[])
})

test('only paths to added jobs pulse while previewing more minutes, including shared stems',()=>{
  const looking={...view,looking:true}
  assert.deepEqual([...previewArcs(roads,[2,3],looking,0)],[0,2,3])
  assert.equal(previewArcs(roads,[2],looking,0).size,0)
  assert.equal(previewArcs(roads,[2],looking,2),null)
  assert.equal(previewArcs(roads,[2],view,0),null)
  assert.equal(previewArcs(roads,[2],{...looking,timeLimit:30,applied:45},0),null)
})

test('Distance only inspects one city or job, including longer roads with unchanged centres',()=>{
  const distance={...view,timed:false}
  assert.deepEqual(destinations(roads,distance,0,0),[])
  assert.deepEqual(destinations(roads,distance,0,2),[2])
  assert.deepEqual(destinations(roads,distance,4,2),[4])
  assert.deepEqual(destinations(roads,{...distance,looking:true},0,2),[])
  const moved={...distance,places:new Map([[4,{lon:0,lat:8}]])}
  assert.deepEqual(destinations(roads,moved,4,0),[])
  assert.deepEqual(measurement(moved,4).points.map(p=>[p.x,p.y]),[[0,0],[0,8]])
  assert.equal(measurement(view,4),undefined)
  assert.equal(measurement(distance,88),undefined)
  assert.equal(measurement({...distance,looking:true},4),undefined)
})

test('a corrupt or disconnected road network fails closed',()=>{
  for(const partial of [
    {origin:2},{schema:2},{trips:[[2,65,[1]]]},{trips:[[2,11,[1]]]},
    {trips:[[2,null,[1]]]},{trips:[[2,null,[1],[null,null]]]},{trips:[[2,30,[]]]},
    {trips:[[2,30,[0,3]]]},{trips:[[2,30,[7]]]},{trips:[[2,30,[0]],[2,45,[1]]]},
    {trips:[[1,30,[0]]]},{arcs:[[0,0,1]]},{arcs:[[0,0,0,10000000]]},{arcs:[[0,0,'4',3]]}
  ])assert.throws(()=>decodeRoads({...data,...partial},origin))
})

test('only an unambiguous owner can publish a road file for a current origin',()=>{
  const digest='ab'.repeat(12),source={id:1,country:'ES',lat:40,lon:-3}
  const index=(key=digest)=>drivingIndex({schema:1,asOf:'2026-12-16',country:'ES',
    rows:[[1,40,-3,[[2,25]]],[2,40,-4,[]]],routes:[[1,key],[2,digest]]},join('local','spain.json'))
  const edition=drivingLibrary([index()])
  assert.equal(edition.route(source),digest)
  assert.equal(edition.files.get(digest),join('local','spain.routes',digest))
  assert.equal(edition.route({...source,lat:41}),undefined)
  assert.equal(edition.route({...source,id:2,lon:-4}),undefined)
  assert.equal(drivingLibrary([index(),index()]),null)
  assert.equal(drivingLibrary([index('../roads')]).files.size,0)
})
