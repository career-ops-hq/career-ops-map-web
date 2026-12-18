// A controlled connection makes drag / fetch races deterministic. Use the
// actual block layout and version rules with synthetic decoded cells.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import terrainRenderer from './paint.js'

const path='/map-urban/12345678/'
const square=['9-250-192','9-251-192','9-250-193','9-251-193']
function setup(){
  const renderer=terrainRenderer()
  renderer.resident=view=>({view,keys:view.keys})
  renderer.unpack=(keys,bytes)=>keys.map(key=>key+'#'+bytes[0])
  const calls=[]
  const queue=terrainRenderer.queue(renderer,(url,{signal})=>new Promise((resolve,reject)=>{
    const seq=calls.length
    calls.push({url,signal,finish:(status=200)=>resolve({status,ok:status===200,arrayBuffer:()=>new Uint8Array([seq])})})
    signal.addEventListener('abort',()=>reject(signal.reason))
  }))
  return {calls,cancel:queue.cancel,
    load:(keys,versions,blocks=1)=>queue.load({view:{keys},grids:{versions},path,blocks})}
}

test('releasing a drag keeps a partially visible block and paints only the latest view in order',async()=>{
  const {calls,load,cancel}=setup()
  const old=load(square)
  assert.equal(calls[0].url,path+'q-9-250-192')
  cancel(true)
  const next=load(['9-252-193',square[3]])
  assert.equal(calls.length,2)
  calls[1].finish()
  calls[0].finish()
  assert.equal(await old,undefined)
  assert.deepEqual((await next).tiles,['9-252-193#1',square[3]+'#0'])
  assert.deepEqual((await load(square)).tiles,square.map(key=>key+'#0'))
  assert.equal(calls.length,2)
})

test('in-flight and decoded cells respect the immutable square version',async()=>{
  const {calls,load}=setup()
  const newer={[square[0]]:'/map-urban/87654321/'}
  const old=load(square),next=load([square[1]],newer)
  assert(calls[0].signal.aborted)
  assert.equal(calls[1].url,newer[square[0]]+square[1])
  calls[1].finish()
  assert.equal(await old,undefined)
  await next
  const back=load([square[1]])
  assert.equal(calls[2].url,path+square[1])
  calls[2].finish()
  assert.deepEqual((await back).tiles,[square[1]+'#2'])
})

test('a gesture suspends the queue and shares the same five slots with the next view',async()=>{
  const {calls,load,cancel}=setup()
  const strip=Array.from({length:10},(_,i)=>'9-'+(20+i)+'-20')
  const old=load(strip,undefined,0)
  assert.equal(calls.length,5)
  cancel(true)
  calls[2].finish()
  await new Promise(resolve=>setImmediate(resolve))
  assert.equal(calls.length,5)
  const visible=strip.slice(0,7),next=load(visible,undefined,0)
  assert.equal(calls.length,6)
  calls[1].finish()
  await new Promise(resolve=>setImmediate(resolve))
  assert.equal(calls.length,7)
  for(const request of calls)request.finish()
  assert.deepEqual((await next).tiles,visible.map((key,i)=>key+'#'+i))
  assert.equal(await old,undefined)
  assert.equal(calls.length,7)
})

test('a long gesture cancels pending requests and an explicit close releases them immediately',async t=>{
  t.mock.timers.enable({apis:['setTimeout']})
  const {calls,load,cancel}=setup()
  const old=load(square)
  cancel(true)
  t.mock.timers.tick(100)
  assert(!calls[0].signal.aborted)
  t.mock.timers.tick(400)
  assert(calls[0].signal.aborted)
  assert.equal(await old,undefined)
  const next=load(square)
  cancel()
  assert(calls[1].signal.aborted)
  assert.equal(await next,undefined)
})

test('a missing shared block retries only visible cells and never multiplies a server failure',async()=>{
  const {calls,load}=setup()
  const old=load(square),next=load([square[2]])
  calls[0].finish(404)
  await new Promise(resolve=>setImmediate(resolve))
  assert.equal(calls.length,2)
  assert.equal(calls[1].url,path+square[2])
  calls[1].finish()
  assert.equal(await old,undefined)
  assert.deepEqual((await next).tiles,[square[2]+'#1'])
  const failed=load(square.slice(0,2))
  calls[2].finish(503)
  await assert.rejects(failed,/Unavailable tile/)
  assert.equal(calls.length,3)
})

test('uniform fills keep every visible cell and never turn one transfer into two',async()=>{
  for(let mask=0;mask<16;mask++){
    const renderer=terrainRenderer()
    const kinds=square.map((_,i)=>mask&(1<<i)?6+(i%2):0)
    const grids={9:[[250,192,251,193,null,kinds.join('')]]}
    const raw=square.map((_,i)=>kinds[i]?renderer.surface(kinds[i]):Uint8Array.of(0,3,7,9,1,1,65+i))
    const expected=raw.map((b,i)=>renderer.decode(square[i],b))
    renderer.resident=()=>({view:{},keys:square})
    const network=[]
    const queue=terrainRenderer.queue(renderer,async url=>{
      network.push(url)
      const name=url.slice(path.length)
      const keys=square.includes(name)?[name]:renderer.block(name[0],name.slice(2)).keys
      assert(keys.some(key=>!kinds[square.indexOf(key)]))
      const body=Buffer.concat(keys.flatMap(key=>{
        const b=Buffer.from(raw[square.indexOf(key)])
        if(keys.length===1)return [b]
        const h=Buffer.alloc(4)
        h.writeUInt32LE(b.length)
        return [h,b]
      }))
      return {ok:true,arrayBuffer:async()=>body}
    })
    for(let i=0;i<2;i++){
      const {tiles}=await queue.load({path,grids,blocks:1,view:{}})
      assert.deepEqual(tiles,expected)
    }
    assert.equal(network.length,mask===15?0:1)
    if(mask===3)assert(network[0].endsWith('h-9-250-193'))
    if(mask===6)assert(network[0].endsWith('q-9-250-192'))
  }
})
