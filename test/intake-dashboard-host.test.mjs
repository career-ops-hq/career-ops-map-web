// Operator transport tests. The only listener belongs to this process and
// binds loopback. No real network identity, Map deployment or cloud account.
import test from 'node:test'
import assert from 'node:assert/strict'
import {once} from 'node:events'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createServer} from 'node:net'
import {localOwner,ownerNetwork} from '../intake/dashboard/access.mjs'
import {dashboardHost} from '../intake/dashboard/server.mjs'

const selfIP='100.64.0.11',peerIP='100.65.0.12'
const station={
  BackendState:'Running',Self:{UserID:1,DNSName:'Studio.demo.ts.net.',TailscaleIPs:[selfIP,'::1']},
  Peer:{a:{UserID:1,TailscaleIPs:[peerIP]},b:{UserID:2,TailscaleIPs:['100.64.0.13']}}
}

test('operator address and peers must belong to one active, untagged Tailscale identity',()=>{
  const active=localOwner(station)
  assert.equal(active.dns,'studio.demo.ts.net')
  assert.deepEqual([...active.peers],[selfIP,peerIP])
  for(const flags of [{Expired:true},{ShareeNode:true},{IsWireGuardOnly:true},
    {Tags:['tag:server']},{TailscaleIPs:['127.0.0.1','100.128.0.1']}]){
    assert.throws(()=>localOwner({...station,Self:{...station.Self,...flags}}))
    const invalid=localOwner({...station,Peer:{a:{...station.Peer.a,...flags}}})
    assert.deepEqual([...invalid.peers],[selfIP])
  }
  for(const patch of [{UserID:0},{DNSName:'example.test'},{TailscaleIPs:null}])
    assert.throws(()=>localOwner({...station,Self:{...station.Self,...patch}}))
  assert.throws(()=>localOwner({...station,BackendState:'Stopped'}))
})

test('an unavailable identity or a changed owner revokes access on the next shared refresh',async()=>{
  let t=0,n=0
  let next=station
  const access=await ownerNetwork(null,{clock:()=>t,load:async()=>{
    n++
    if(!next)throw Error('Local identity unavailable')
    return next
  }})
  assert.equal(await access.allows(peerIP),true)
  assert.equal(await access.allows('127.0.0.1'),false)
  assert.equal(await access.allows('100.64.0.13'),false)
  t=15000
  next=null
  assert.deepEqual(await Promise.all([access.allows(peerIP),access.allows(selfIP)]),[false,false])
  assert.equal(n,2)
  next={...station,Self:{...station.Self,UserID:2}}
  t+=2500
  assert.equal(await access.allows(selfIP),false)
  next=station
  t+=2500
  assert.equal(await access.allows(peerIP),true)
  assert.equal(n,4)
})

const loop='127.0.0.1'
async function portForTest(){
  const probe=createServer()
  probe.listen(0,loop)
  await once(probe,'listening')
  const {port}=probe.address()
  const closed=once(probe,'close')
  probe.close()
  await closed
  return port
}

async function setup(t){
  const directory=mkdtempSync(join(tmpdir(),'map-operator-'))
  let allowed=true,submitted=0
  const down=async()=>new Response(null,{status:503})
  const host=dashboardHost({network:{dns:loop,ip:loop,allows:async ip=>ip===loop&&allowed},
    port:await portForTest(),directory,examples:[],links:{},observeOptions:{
      cloud:async()=>({at:1,totals:{},days:[],jobs:[],leads:[]}),studio:()=>({states:{},brands:{}}),
      readers:[down,down],samples:new Map(),base:100
    },submit:async()=>{submitted++;return {status:'known',name:'Orchid',ticket:'discard-this-ticket'}},
    execute:()=>assert.fail('Known employers require no import')})
  t.after(async()=>{
    await host.close()
    rmSync(directory,{recursive:true,force:true})
  })
  await host.listen()
  const headers={origin:host.origin,'x-map-action':'trial','content-type':'application/json'}
  const body={kind:'pilot',url:'https://orchid.example/careers',key:'1'.repeat(32)}
  const get=(path,init)=>fetch(host.origin+path,{signal:AbortSignal.timeout(6000),...init})
  const post=(payload=body,h=headers)=>get('/api/run',{method:'POST',headers:h,body:JSON.stringify(payload)})
  return {get,post,body,headers,revoke:()=>{allowed=false},count:()=>submitted,host}
}


test('the private UI serves no-store assets, a small config and one deduplicated action',async t=>{
  const {get,post,body,count}=await setup(t)
  for(const path of ['/','/app.mjs','/activity.mjs','/panel.css','/icons.mjs','/timing.mjs','/brand.svg','/sans.woff2','/mono.woff2','/favicon.png']){
    const asset=await get(path)
    assert.equal(asset.status,200,path)
    assert.equal(asset.headers.get('cache-control'),'private, no-store')
    assert.match(asset.headers.get('x-robots-tag'),/noindex/)
    assert.equal(asset.headers.get('access-control-allow-origin'),null)
    assert.ok((await asset.arrayBuffer()).byteLength>0)
  }
  assert.deepEqual(await (await get('/api/config')).json(),{examples:[],links:{},allowance:null})
  const first=await post()
  assert.equal(first.status,202)
  const {id}=await first.json()
  const second=await post()
  assert.equal(second.status,200)
  assert.deepEqual(await second.json(),{id,status:'repeat'})
  assert.equal(count(),1)
  const history=await (await get('/api/history/0')).json()
  assert.equal(history.total,1)
  assert.equal(history.items[0].state,'known')
  assert.equal(history.items[0].label,'Orchid')
  assert.deepEqual(await (await get('/api/run/'+id)).json(),history.items[0])
  for(const privateField of [body.key,'discard-this-ticket',body.url])assert(!JSON.stringify(history).includes(privateField))
})

test('dashboard actions require the direct owner, local origin and explicit JSON intent',async t=>{
  const {post,headers,count,get,revoke,body}=await setup(t)
  for(const changed of [{origin:'http://example.test'},{'x-map-action':'other'}])
    assert.equal((await post(body,{...headers,...changed})).status,403)
  assert.equal((await post(body,{...headers,'content-type':'text/plain'})).status,400)
  assert.equal((await post({...body,kind:'test'})).status,400)
  assert.equal((await get('/api/config?unused=1')).status,404)
  assert.equal((await get('/api/history/0',{headers:{origin:'http://example.test'}})).status,403)
  revoke()
  assert.equal((await post()).status,403)
  assert.equal((await get('/api/live')).status,403)
  assert.equal(count(),0)
})

test('an accepted map submission streams to the dashboard without posting a second time',async t=>{
  const {get,host,body,count}=await setup(t)
  const response=await get('/api/live')
  assert.equal(response.status,200)
  assert.match(response.headers.get('content-type'),/^text\/event-stream/)
  const reader=response.body.pipeThrough(new TextDecoderStream()).getReader()
  let buffer=''
  async function next(){
    for(;;){
      const offset=buffer.indexOf('\n\n')
      if(offset!==-1){
        const line=buffer.slice(0,offset)
        buffer=buffer.slice(offset+2)
        if(line.startsWith('data: '))return JSON.parse(line.slice(6))
      }else{
        const {done,value}=await reader.read()
        assert.equal(done,false)
        buffer+=value
      }
    }
  }
  try{
    const first=await next()
    assert.equal(first.active,null)
    const result=host.accepted({...body,received:Date.now(),row:{status:'known',name:'Orchid'}})
    assert.equal(result.status,'new')
    let revision=first.revision,active=false
    for(let i=0;i<8;i++){
      const frame=await next()
      assert(frame.revision>revision)
      revision=frame.revision
      if(frame.active===result.id)active=true
      if(frame.history.items[0]?.state==='known'){
        assert.equal(frame.active,null)
        assert(active)
        assert.equal(count(),0)
        return
      }
    }
    assert.fail('The terminal state was not streamed')
  }finally{await reader.cancel()}
})


import {groupActivity} from '../intake/dashboard/activity.mjs'

test('the default view groups only attributed attempts and retains each separate rehearsal',()=>{
  const base={name:'Orchid',host:'jobs.ashbyhq.com',kind:'pilot',state:'ready',result:{version:'v2'}}
  const older={...base,id:'a',started:1,updated:2}
  const newest={...base,id:'b',started:3,updated:4}
  const rehearsal={...newest,id:'local',kind:'test'}
  const other={...newest,id:'other'}
  const company={...base,kind:'cloud',id:'cloud',trials:['b','a','local'],verified:true,updated:5,web:2,cli:1}
  const input=[company,older,newest,rehearsal,other]
  const combined=groupActivity(input,null)
  assert.deepEqual(combined.map(r=>r.id),['b','local','other'])
  assert.equal(combined[0].activity,company)
  assert.equal(newest.updated,4)
  assert.deepEqual(groupActivity([company],null),[company])
  assert.equal(groupActivity(input,'a')[0].id,'a')
  const withdrawn={...company,verified:false,state:'excluded',result:null}
  const current=groupActivity([newest,withdrawn],null)
  assert.deepEqual(current.map(r=>r.id),['cloud'])
  assert.equal(current[0].state,'excluded')
})
