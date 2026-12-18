import {test} from 'node:test'
import assert from 'node:assert/strict'
import {coverageLookup,coverageManifest} from './coverage.mjs'
import {coveragePlan} from './build/plan-cells.mjs'
import terrainRenderer from './paint.js'

test('market index arrives separately, without changing tile selection',()=>{
  const areas={blocks:1,path:'/map-urban/12345678/',grids:{9:[],10:[]}}
  const files=[]
  for(let n=0;n<600;n++)areas.grids[10].push([n,503,n+2,520,'US'])
  areas.grids[10].push([510,511,512,512,'GB'],[511,512,513,514,'ES'])
  areas.grids[9].push([250,251,260,261,'GB'])
  const manifest=coverageManifest(areas,(_,json)=>'/assets/'+(files.push(JSON.parse(json))-1))
  assert.equal(manifest.path,areas.path)
  assert.equal(manifest.blocks,1)
  assert.equal(manifest.grids,undefined)
  assert(manifest.maps.length>=2)
  const {cells}=terrainRenderer()
  for(const code of ['ES','US','GB']){
    const found=manifest.maps.filter(([countries])=>countries.split(' ').includes(code))
    assert.equal(found.length,1)
    const grid=files[+found[0][1].slice(8)][code]
    for(const r of [30000,78000]){
      const view={lon:0,lat:0,r,cx:200,cy:125,W:400,H:250,top:25,bottom:25,code}
      assert.deepEqual(cells(view,grid),cells(view,areas.grids))
    }
  }
})

test('the offline plan keeps islands small on either side of the date line',()=>{
  const existing={ES:[[-18,25,-12,30]]}
  const islands=coveragePlan([{country:'FJ',lon:179.99,lat:-16.5},{country:'NZ',lon:-179.9,lat:-40}],existing)
  assert.deepEqual(islands.ES,existing.ES)
  assert(!existing.FJ)
  for(const key of ['NZ','FJ']){
    assert.equal(islands[key].length,2)
    for(const [w,s,e,n] of islands[key]){
      assert(w>=-180&&e<180&&e>w&&e-w<2)
      assert(n>s)
    }
  }
  assert.throws(()=>coveragePlan([{country:'AA',lon:0,lat:89}]))
  assert.throws(()=>coveragePlan([{country:'AA',lon:181,lat:0}]))
})


test('pan across the date line without dropping or inventing a tile',()=>{
  const {cells}=terrainRenderer()
  const view={lat:0,r:63000,cx:200,cy:125,W:400,H:250,top:25,bottom:25,code:'FJ'}
  const grids={10:[[1023,511,1023,512],[0,511,0,512],[512,511,512,512]]}
  const keys=['10-0-511','10-0-512','10-1023-511','10-1023-512']
  for(const lon of [-180,-179.99,179.99,180])assert.deepEqual(cells({...view,lon},grids).sort(),keys)
})

test('the preview tile index preserves shared cells, holes and boundary bits',()=>{
  const has=coverageLookup({7:[[126,0,127,0],[0,1,7,2],[6,2,9,2]],10:[[1023,1023,1023,1023]]})
  for(const xy of [[126,0],[127,0],[0,1],[7,1],[8,2],[9,2]])assert(has(7,...xy))
  for(const xy of [[128,0],[-1,1],[8,1],[10,2],[9.1,2],[9,2.1]])assert(!has(7,...xy))
  assert(!has(8,0,1))
  assert(has(10,1023,1023))
  assert.throws(()=>coverageLookup({11:[]}))
  assert.throws(()=>coverageLookup({9:[[511,0,512,0]]}))
})

test('a country overview cannot download a continent at the coarsest detail level',()=>{
  const {cells}=terrainRenderer()
  const view={lon:-97,lat:39,r:1504,cx:615,cy:450,W:1230,H:900,top:60,bottom:60,code:'US'}
  const grid=Object.fromEntries([7,8,9,10].map(z=>[z,[[0,0,2**z-1,2**z-1,'US']]]))
  assert.deepEqual(cells(view,grid),[])
  const closer=cells({...view,r:64635},grid)
  assert(closer.length>0&&closer.length<=40)
  for(const lat of [-65,0,47,83])for(const r of [650,2500,10000,30000,65000]){
    const wide={...view,W:3440,cx:1720,H:1440,cy:720,r,lat}
    assert(cells(wide,grid).length<=40)
  }
})

test('only the affected markets receive the old roots, including odd edges and shared squares',()=>{
  const path='/map-urban/12345678/',other='/map-urban/abcda123/'
  const coverage={path,blocks:1,grids:{9:[[250,200,250,201,'IE'],[251,201,253,201,'GB'],[252,200,253,200,'FR']]},
    versions:{'9-250-200':other,'9-96-70':'/map-urban/00000000/'}}
  const levels={}
  coverageManifest(coverage,(_,body)=>{Object.assign(levels,JSON.parse(body));return 'map.json'})
  assert.deepEqual(levels.IE.versions,{'9-250-200':other})
  assert.deepEqual(levels.GB.versions,levels.IE.versions)
  assert.equal(levels.FR.versions,undefined)
  const {tileRoot,block}=terrainRenderer()
  for(const key of block('q','9-250-200').keys){
    assert.equal(tileRoot(path,levels.GB.versions,key),other)
  }
  assert.equal(tileRoot(path,levels.GB.versions,'9-252-200'),path)
  assert.throws(()=>tileRoot(path,{'9-250-200':'https://example.test/tiles/'},'9-251-201'))
})
