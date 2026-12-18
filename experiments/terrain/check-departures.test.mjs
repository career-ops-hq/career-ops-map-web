import {test} from 'node:test'
import assert from 'node:assert/strict'
import {geography} from '../../search-geography.mjs'
import {checkDepartures} from './check-departures.mjs'

test('matches geography for duplicate links, remote jobs, foreign cities and untimed departures',()=>{
  const places=[{id:1,country:'ES',lat:40,lon:0},{id:2,country:'ES',lat:40,lon:.1},{id:3,country:'PT',lat:40,lon:.1}]
  const db={place:id=>places.find(p=>p.id===id)}
  const columns={cityIds:[1,2,3],start:[0,0,2,3,4],city:[0,1,1,2],geo:[0,1,1,2],geos:['','ES','PT'],remote:[0,1,0,0],day:[0,0,0,0],ages:[0]}
  const geo=geography(columns,db,{})
  const search=(params,times,departure)=>{
    const ids=geo.inCountry(Uint32Array.from([1,2,3]),'ES')
    const local=geo.cities(ids,'ES',{})
    const area=geo.neighborhood(ids,departure,local,false,times)
    const drive=Number(params.get('drive')),radius=Number(params.get('radius'))
    return {matches:drive?area.driveTotals[drive]:area.totals[radius]}
  }
  const names=[{id:10,country:'ES',name:'A',region:'',lat:40,lon:.05},{id:11,country:'ES',name:'B',region:'',lat:40,lon:.06}]
  const supplement={country:'ES',rows:[[10,40,.05,[[1,20],[2,40],[3,10]]],[11,40,.06,[]],[1,40,0,[]],[2,40,.1,[]],[3,40,.1,[]]]}
  for(const stale of [[],[...names,names[0]],[{...names[0],lat:0}]])
    assert.throws(()=>checkDepartures(supplement,stale,columns,db,search))
  const result=checkDepartures(supplement,names,columns,db,search)
  assert.deepEqual(result,{country:'ES',origins:2,checks:9,failures:[]})
  assert.ok(checkDepartures(supplement,names,columns,db,()=>({matches:999})).failures.length)
})
