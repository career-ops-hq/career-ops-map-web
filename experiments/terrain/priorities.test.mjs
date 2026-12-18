// Synthetic catalog, with one job in several towns and two markets.
import test from 'node:test'
import assert from 'node:assert/strict'
import {priorities} from './build/priorities.mjs'

const locations=[
  {id:11,name:'Hub',country:'AA',lat:40,lon:-3},
  {id:12,name:'Near',country:'AA',lat:40.1,lon:-3},
  {id:13,name:'Far',country:'AA',lat:40.8,lon:-3},
  {id:14,name:'Across',country:'BB',lat:40.17,lon:-3},
  {id:15,name:'South',country:'BB',lat:40.19,lon:-3},
  {id:16,name:'Island',country:'AA',lat:47,lon:-3}
]
function report(rows){
  const city=[],start=[0,0],remote=[0]
  for(const [offsite,...towns] of rows){
    remote.push(offsite)
    city.push(...towns)
    start.push(city.length)
  }
  return priorities({city,start,remote,cityIds:locations.map(p=>p.id)},locations)
}
test('count each posting once per area and once across the rollout',()=>{
  const data=report([[0,0,1,3],[0,0],[0,0],[0,1],[0,2],[0,4],[0,5],[1,1],[0]])
  assert.deepEqual([data.total,data.located,data.local,data.potential],[9,8,7,6])
  assert.deepEqual(data.countries.map(c=>[c.country,c.potential,c.cumulative]),[['AA',5,5],['BB',2,6]])
  assert.deepEqual(data.areas.map(p=>[p.city,p.central,p.jobs,p.additional]),[['Hub',3,4,1],['Across',1,2,1]])
  assert.equal(data.pairs,8)
  assert.equal(data.allPairs,30)
})
test('overlap, remote-only towns and cross-border neighbours do not manufacture demand',()=>{
  const data=report([[0,0,1],[1,2],[0,3],[0,5]])
  assert.equal(data.potential,0)
  assert.deepEqual(data.areas,[])
})
test('fail on a missing town rather than misassigning a job',()=>{
  assert.throws(()=>priorities({cityIds:[17],start:[0,0],remote:[0],city:[]},locations),/Missing town/)
})
