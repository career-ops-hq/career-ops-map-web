// The story must keep working when a market has no matching jobs, even
// without administrative polygons or with a slow land response.
import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync as read} from 'node:fs'
import {runInNewContext} from 'node:vm'

import {referenceCountries} from './reference-countries.mjs'

const countries=referenceCountries().trim().split('\n').slice(1).map(row=>{
  const [code,lat,lon,name]=row.split(',')
  return {code,name,lat:+lat,lon:+lon}
}).filter(a=>/^[A-Z]{2}$/.test(a.code)&&a.code!=='XX')
const sources=['public/earth','public/cities','public/neighborhood','experiments/story/sharing']
const closeView=read('site.mjs','utf8').match(/function closeViews\([\s\S]*?\n\}/)[0]
const land=read('locations.mjs','utf8').match(/function landRings\([\s\S]*?\n\}/)[0]
const helpers=read('public/story.js','utf8').match(/const clamp=[\s\S]*?const blend=.*\n/)[0]
const code=[land,closeView,helpers,...sources.map(name=>read(name+'.js','utf8'))].join('\n;')
const scope={
  read, Image:class {}, selected:()=>true,
  openingJobs:[1,2,3].map(org=>({org,thumb:'/map-assets/'+org+'-logo.webp'})),
  cityBoundaries:{get:async()=>null,locate:()=>null}
}
const runtime=runInNewContext(code+`\nconst rings=landRings()
const mapConfig={closeViews:closeViews(rings)}
;({cityShapes,rings,sharedCompanies,globeProjection,neighborhoodFrame,countryAt})`,scope)
await runtime.cityShapes(()=>runtime.rings)
function setup(place){
  const scene=runtime.sharedCompanies()
  scope.storyModel={place,data:{cards:[],local:{places:[]}}}
  scene.prepare(scope.storyModel)
  return scene
}
function frame(scene,place,width,height,s){
  const x=width/2,y=height/2
  const shot=runtime.neighborhoodFrame({x,y,top:0,bottom:height,left:0,radius:width*.4},width,s,true,scene.lens())
  const project=runtime.globeProjection(place.lon,place.lat,shot.radius,shot.x,shot.y)
  return scene.position(shot,project,place)
}
test('Every market can share four times without a single local posting',async t=>{
  let withCoast=0
  for(const place of countries){
    const scene=setup(place)
    await Promise.resolve()
    for(const [w,h] of [[320,180],[430,241],[860,720],[1720,930]]){
      const layer=frame(scene,place,w,h,1.66)
      const {hubs,icons,coasts}=layer
      assert.equal(icons.length,3)
      assert.equal(hubs[0].place.name,place.name)
      assert.equal(hubs.filter(h=>h.logo!=null).length,4,place.code)
      if(coasts){
        withCoast++
        for(const h of hubs.slice(1))assert.equal(runtime.countryAt(coasts,[h.place.lon,h.place.lat]),place.code)
      }
      if(place.code==='PR')assert(coasts,place.code+' '+w)
      for(const [index,h] of hubs.entries()){
        assert(Number.isFinite(h.x)&&Number.isFinite(h.y))
        assert(h.parent<index)
        if(h.logo!=null)assert(h.arrival>h.departure+.23)
      }
    }
  }
  assert(countries.length>200)
  t.diagnostic(countries.length+' markets × 4 layouts, '+withCoast+' with all four exchanges on land')
})
test('Switching countries with a delayed coast response keeps the right focus and freezes active arcs',async()=>{
  const pr=countries.find(p=>p.code==='PR')
  const scene=setup(countries.find(p=>p.code==='ES'))
  scope.storyModel={place:pr,data:{cards:[]}}
  scene.prepare(scope.storyModel)
  const before=frame(scene,pr,430,241,1.62)
  assert(before.hubs[1].schematic)
  await Promise.resolve()
  const after=frame(scene,pr,430,241,1.62)
  assert.equal(after.hubs[0].place.name,pr.name)
  assert.deepEqual(after.hubs,before.hubs)
})
