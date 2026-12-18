// A shared job has one nearest city for incremental counts. It can still
// explain what is hiring in every other town named on the same posting.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {geography,exampleTowns} from '../../search-geography.mjs'

const locations=[0,12,20,34,65,112].map((km,i)=>({id:101+i,lon:km/111.195,lat:0}))
const index=geography({
  geo:[],geos:[],remote:[],ages:[],
  cityIds:locations.map(p=>p.id),day:[0,0,3,1,1,0,4], // 1-based id
  // 1 = origin + near + shared-only town
  // 2 = older job in the near town
  // 3 and 4 = same day at a distance of 34 km
  // 5 = shared between the origin and distant towns
  // 6 = outside the 100 km catchment
  start:[0,0,3,4,5,6,9,10],city:[0,1,2,1,3,3,0,3,4,5]
},{place:id=>locations.find(p=>p.id===id)})
const read=(preview,ids=[5,4,1,6,2,3])=>index.neighborhood(ids,locations[0],{places:locations},preview)

test('adding previews does not alter pagination inputs or count a posting twice',()=>{
  const base=read(false),withJobs=read(true)
  assert.equal(base.samples,null)
  assert.equal(base.driveOverlap,null)
  assert.equal(base.sampleBands,null)
  assert.deepEqual(withJobs.cards,base.cards)
  assert.deepEqual(withJobs.bands,base.bands)
  assert.deepEqual(withJobs.towns,base.towns)
  assert.deepEqual(withJobs.totals,{0:2,25:3,50:5,100:5})
  assert.deepEqual(withJobs.towns.map(t=>t.extra),[2,1,0,2,0])
  assert.deepEqual([...withJobs.cards],[5,4,1,2,3])
})

test('prioritize a new option and flag an overlap even if the town is further away',()=>{
  for(const rows of [[5,4,1,6,2,3],[1,2,3,4,5,6]]){
    const {samples,sampleBands}=read(true,rows)
    assert.deepEqual([...samples],[0,2,1,3,5])
    assert.deepEqual([...sampleBands],[0,25,0,50,0])
  }
})

test('only jobs from the current query can produce a preview',()=>{
  const {samples,totals}=read(true,[4,6])
  assert.deepEqual([...samples],[0,0,0,4,0])
  assert.deepEqual(totals,{0:0,25:0,50:1,100:1})
})

test('only matching towns are disclosed and driving totals are cumulative',()=>{
  const times=new Map([[102,25],[103,10],[104,40],[105,60],[106,45],[1001,15]])
  const area=index.neighborhood([1,2,3,4,5,6],locations[0],{places:locations},true,times)
  assert.deepEqual(area.drive,[[102,25,1],[103,10,0],[104,40,2],[105,60,0]])
  assert.deepEqual(area.driveTotals,{0:2,30:3,45:5,60:5})
  assert.deepEqual(area.driveOverlap,{25:{30:3,45:3,60:3},50:{30:3,45:5,60:5}})
  assert.deepEqual([...area.journeys],[0,25,40,40,0])
  assert.deepEqual([...area.sampleTimes],[0,25,0,40,0])
  const absent=index.neighborhood([1],locations[0],{places:locations},true,new Map([[1001,15]]))
  assert.deepEqual(absent.drive,[])
  assert.deepEqual(absent.driveTotals,{0:1,30:1,45:1,60:1})
  const noRoad=index.neighborhood([2,4,5],locations[0],{places:locations},true,new Map([[1001,15]]))
  assert.deepEqual([...noRoad.journeys],[255,255,0])
})

test('one multi-location posting counts once, even when the quickest town is farther away',()=>{
  const match=geography({
    geo:[],geos:[],remote:[],ages:[],cityIds:locations.map(p=>p.id),day:[0,1,1],
    start:[0,0,2,3],city:[1,3,4]
  },{place:id=>locations.find(p=>p.id===id)})
  const times=new Map([[102,55],[104,20],[105,50]])
  const {drive,driveTotals,driveOverlap,journeys}=match.neighborhood([1,2],locations[0],{places:locations},true,times)
  assert.deepEqual(driveTotals,{0:0,30:1,45:1,60:2})
  // No single town is within 25 km AND a 30 min drive. The first
  // posting still matches both filters through different towns.
  assert.deepEqual(driveOverlap,{25:{30:1,45:1,60:1},50:{30:1,45:1,60:1}})
  assert.deepEqual([...journeys],[20,50])
  assert.deepEqual(drive,[[102,55,0],[104,20,1],[105,50,1]])
})

test('a dense city keeps examples for visible hubs in both units without another search',()=>{
  const towns=[{id:0,km:0,extra:3}]
  const drive=[],samples=[0]
  for(let id=1;id<=90;id++){
    towns.push({id,km:id/10,extra:1})
    drive.push([id,15,1])
    samples.push(id)
  }
  // Strongest additional time gain, strongest distant gain (no driving
  // estimate) and a town whose only jobs are nearer at another office.
  towns.push({id:91,km:58,extra:0},{id:92,km:98,extra:300},{id:93,km:12,extra:0})
  drive.push([91,55,400],[93,20,0])
  samples.push(91,92,0)
  const data={towns,samples,drive}
  const before=structuredClone(data)
  const ids=exampleTowns(data).map(p=>p.id)
  assert.equal(ids.length,56)
  assert.equal(new Set(ids).size,56)
  assert.deepEqual(ids.slice(0,12),Array.from({length:12},(_,i)=>i+1))
  assert(ids.includes(91)&&ids.includes(92))
  assert(!ids.includes(93)&&!ids.includes(0))
  assert.deepEqual(exampleTowns({...data,drive:drive.toReversed()}).map(p=>p.id),ids)
  assert.deepEqual(data,before)
  assert.equal(exampleTowns({...data,drive:null}).length,12)
  assert.equal(exampleTowns({...data,drive:[[1,10,1],[13,15,1]]}).length,13)
})

test('an inner limit has its own leaders even when far larger towns are just beyond it',()=>{
  const towns=[{id:0,km:0,extra:1}]
  const drive=[]
  for(let id=1;id<100;id++){
    towns.push({id,km:26,extra:100})
    drive.push([id,35,100])
  }
  towns.push({id:100,km:23,extra:3},{id:101,km:27,extra:1})
  drive.push([100,45,1],[101,30,3])
  const chosen=exampleTowns({towns,drive,samples:towns.map(t=>t.id)})
  assert(chosen.some(p=>p.id===100))
  assert(chosen.some(p=>p.id===101))
})
