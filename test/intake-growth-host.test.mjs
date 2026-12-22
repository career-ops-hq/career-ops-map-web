import {test} from 'node:test'
import {once} from 'node:events'
import {createServer} from 'node:net'
import assert from 'node:assert/strict'
import {growthHost,growthSnapshot} from '../intake/dashboard/growth-host.mjs'

const sample=()=>({
  observed:'2026-03-05T05:10:27.001Z',target:3500000,sameEdition:false,
  map:{built:'2026-03-01T22:37:05Z',listed:9200,uniqueUrls:9199},
  mcp:{built:'2026-03-04T22:37:01Z',listed:9000,uniqueUrls:8791},
  previous:{built:'2026-03-03T22:37:01Z',listed:9100},gains:250,losses:350,top200:8900,
  providers:[
    {ats:'workday',listed:8000,sources:42,p50:20,p90:94,large:1},
    {ats:'ashby',listed:1000,sources:400,p50:2,p90:10,large:0}
  ],leads:{considered:1200,matched:806,newAccounts:425,pendingProof:300}
})

test('growth report cannot carry a source name, private count, handle or link',()=>{
  const data=sample()
  for(const field of [data,data.map,data.mcp,data.previous,...data.providers,data.leads]){
    field.toJSON=()=>assert.fail('never serialize external records')
    field.secret='private link'
    Object.defineProperty(field,'other',{enumerable:true,get:()=>assert.fail('not required')})
  }
  const clean=growthSnapshot(data)
  data.leads.newAccounts=8
  data.providers[0].ats='private'
  assert.deepEqual(JSON.parse(JSON.stringify(clean)),sample())
})
test('identity requires a separate upstream verification, independent of the totals',()=>{
  const data=sample()
  data.map={...data.mcp}
  delete data.leads
  assert.deepEqual(growthSnapshot(data),data)
  data.sameEdition=true
  assert.deepEqual(growthSnapshot(data),data)
  data.map.uniqueUrls--
  assert.throws(()=>growthSnapshot(data),/unavailable/)
})
test('bad totals, future cutoffs and unknown provider names are refused together',()=>{
  for(const corrupt of [
    d=>d.mcp.uniqueUrls=d.mcp.listed+1,d=>d.map.listed-=2,d=>d.mcp.built='2026-03-05T05:10:27.002Z',
    d=>d.previous.built=d.mcp.built,d=>d.observed='2026-02-29T05:10:27Z',
    d=>d.target=0,d=>d.gains=-1,d=>d.losses++,d=>d.losses=d.gains=Infinity,
    d=>d.providers[0].ats='not-a-system',d=>d.providers[1].ats='workday',
    d=>d.providers[0].sources=0,d=>d.providers[1].listed--,d=>d.providers[0].large++,
    d=>d.providers[0].p90=1,d=>d.providers[1].p50=NaN,d=>d.providers[1].sources=2,
    d=>d.top200=9001,d=>d.leads.newAccounts=d.leads.considered,
    d=>d.leads.pendingProof=395,d=>d.sameEdition=true,d=>d.sameEdition=0,
    d=>d.map.uniqueUrls=d.map.listed+1,d=>d.previous.listed='9100',d=>d.leads=null
  ]){
    const data=sample()
    corrupt(data)
    assert.throws(()=>growthSnapshot(data),/unavailable/,String(corrupt))
  }
})

test('the private listener exposes a single passive GET and clears failed reads',async t=>{
  const ip='127.0.0.1',probe=createServer()
  probe.listen(0,ip)
  await once(probe,'listening')
  const {port}=probe.address()
  const closed=once(probe,'close')
  probe.close()
  await closed
  const network={dns:ip,ip,allows:async peer=>peer===ip}
  let count=0
  const host=growthHost({network,port,observe:()=>{
    if(++count===1)throw Error('private')
    return sample()
  }})
  await host.listen()
  t.after(()=>host.close())
  const read=(path,options)=>fetch(host.origin+path,options)
  for(const path of ['/recovery.css','/api/recovery','/report-host.mjs','/status?x=3','/growth-host.mjs']){
    assert.equal((await read(path)).status,404)
  }
  assert.equal((await read('/status',{method:'POST'})).status,405)
  assert.equal((await read('/status',{headers:{origin:'https://example.test'}})).status,403)
  assert.equal(count,0)
  const bad=await read('/status')
  assert.equal(bad.status,503)
  assert.equal(await bad.text(),'')
  const ok=await read('/status')
  assert.equal(ok.status,200)
  assert.match(ok.headers.get('cache-control'),/no-store/)
  assert.match(ok.headers.get('content-security-policy'),/connect-src 'self'/)
  assert.deepEqual(await ok.json(),sample())
  network.allows=async()=>false
  assert.equal((await read('/status')).status,403)
  assert.equal((await read('/')).status,403)
  assert.equal(count,2)
})
