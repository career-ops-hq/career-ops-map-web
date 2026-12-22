import {test} from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {readFileSync} from 'node:fs'
import worker,{execute} from '../intake/bridge/worker.mjs'
import {bridgeClient} from '../intake/bridge/client.mjs'

// Real SQLite exercises every WHERE guard. The small adapter only translates
// D1's return shape and all-or-nothing batch to synchronous local statements.
function harness(t){
  const db=new DatabaseSync(':memory:')
  db.exec(readFileSync(new URL('../intake/bridge/schema.sql',import.meta.url),'utf8'))
  t.after(()=>db.close())
  const d1={
    prepare(text){
      const stmt=db.prepare(text)
      let args=[]
      return {
        bind(...values){args=values;return this},
        first(){return stmt.get(...args)},
        all(){return {results:stmt.all(...args)}},
        run(){return {meta:stmt.run(...args)}},
        exec(){return stmt.columns().length?this.all():this.run()}
      }
    },
    batch(stmts){
      db.exec('BEGIN')
      try{const res=stmts.map(stmt=>stmt.exec());db.exec('COMMIT');return res}
      catch(e){db.exec('ROLLBACK');throw e}
    }
  }
  let now=1000
  const call=async(op,body={},code=200)=>{
    const res=await execute(d1,op,body,now)
    assert.equal(res.status,code,op)
    assert.equal(res.headers.get('Cache-Control'),'private, no-store')
    return res.json()
  }
  return {call,d1,db,elapse:s=>now+=s}
}
const digest='1'.repeat(64),ref='a'.repeat(64),target='c'.repeat(64)
const input={ref,digest,channel:'web'},route={ref,target,decision:'eligible'}
const proof={version:'a-r'+ref.slice(0,24),org:'8'.repeat(20),name:'Example',
  matches:3,countries:1,profile:{path:'/map/company/example',index:'/map-assets/'+ref.slice(0,24)+'-companies.json'}}
const credentials=job=>({target:job.target,lease:job.lease,revision:job.revision})

test('only the operator can read the fixed-size overview, without changing any receipt or board',async t=>{
  const {call,d1}=harness(t)
  await call('receive',input)
  const env={DB:d1,INTAKE_GATE:'a'.repeat(64),INTAKE_STUDIO:'b'.repeat(64)}
  const request=(url,init)=>worker.fetch(new Request(url,init),env)
  const make=(role,secret)=>bridgeClient({origin:'https://pilot.example',role,secret,request})
  const studio=make('studio',env.INTAKE_STUDIO)
  await assert.rejects(make('form',env.INTAKE_GATE)('overview'),/Unsupported/)
  await assert.rejects(make('studio',env.INTAKE_GATE)('overview'),{status:404})
  await assert.rejects(studio('overview',{limit:1000}),{status:400})
  const snapshot=await studio('overview')
  assert.equal(snapshot.totals.links,1)
  assert.equal(snapshot.totals.boards,0)
  assert(!JSON.stringify(snapshot).includes(digest))
  assert.deepEqual(await call('progress',{digest}),{state:'queued'})
})

test('only the 30-row poll brings a waiting web submission ahead of a full notice batch',async t=>{
  const {call,elapse}=harness(t)
  const refs=Array.from({length:50},(_,i)=>hash('notice-'+i)).sort()
  await call('notice',{refs})
  elapse(1)
  await call('receive',input)
  const ordinary=refs.map(ref=>({ref,received:1000,human:1,catalog:0}))
  const waiting={ref,received:1001,human:1,catalog:0,interactive:1}
  assert.deepEqual(await call('pending',{limit:29}),{items:ordinary.slice(0,29)})
  assert.deepEqual(await call('pending',{limit:30}),{items:[waiting,...ordinary.slice(0,29)]})
  assert.deepEqual(await call('progress',{digest}),{state:'queued'})
  elapse(30*86400)
  assert.deepEqual(await call('pending',{limit:30}),{items:ordinary.slice(0,30)})
})

test('live web and CLI receipts promote each pending link once in original FIFO order',async t=>{
  const {call,elapse}=harness(t)
  await call('receive',input)
  elapse(1)
  await call('recover',{ref:target,channel:'catalog'})
  await call('receive',{ref:target,digest:hash('first'),channel:'cli'})
  elapse(1)
  const later='0'.repeat(64)
  await call('receive',{ref:later,digest:hash('second'),channel:'web'})
  await call('receive',{ref:target,digest:hash('repeat'),channel:'web'})
  await call('receive',{ref:hash('held'),digest:hash('review'),channel:'cli',review:true})
  elapse(30*86400-2)
  const expired={ref,received:1000,human:1,catalog:0}
  const first={ref:target,received:1001,human:1,catalog:1}
  const second={ref:later,received:1002,human:1,catalog:0}
  assert.deepEqual(await call('pending',{limit:30}),{items:[
    {...first,interactive:1},{...second,interactive:1},expired
  ]})
  assert.deepEqual(await call('pending',{limit:29}),{items:[expired,first,second]})
})

test('the 32 newest receipts are selected before filtering decisions, including ties',async t=>{
  const {call}=harness(t)
  const refs=Array.from({length:33},(_,i)=>hash('lead-'+i)).sort()
  for(const ref of refs)await call('receive',{ref,digest:hash(ref),channel:'cli'})
  const rows=refs.map(ref=>({ref,received:1000,human:1,catalog:0,interactive:1}))
  assert.deepEqual(await call('pending',{limit:30}),{items:rows.slice(1,31)})
  for(const ref of refs.slice(2))await call('route',{ref,decision:'excluded',target:null})
  assert.deepEqual(await call('pending',{limit:30}),{items:[
    rows[1],{ref:refs[0],received:1000,human:1,catalog:0}
  ]})
})

test('pending skips idle receipt reads and bounds the extra work independently of history',async t=>{
  const {call,db}=harness(t)
  const {mock}=t.mock.method(db,'prepare')
  async function reads(limit){
    mock.resetCalls()
    await call('pending',{limit})
    return mock.calls.map(entry=>entry.result)
  }
  async function ordinary(limit){
    const queries=await reads(limit)
    assert.equal(queries.length,1)
    assert.doesNotMatch(queries[0].sourceSQL,/\breceipts\b/i)
  }
  await ordinary(30)
  await call('recover',{ref:target,channel:'catalog'})
  await ordinary(30)
  await call('receive',input)
  await ordinary(29)
  const insert=db.prepare("INSERT INTO receipts(digest,ref,channel,expires) VALUES(?,?,'web',?)")
  const fill=(start,end)=>{
    for(let i=start;i<end;i++)insert.run(hash('receipt-'+i),ref,1000+30*86400)
  }
  fill(1,32)
  const small=await reads(30)
  assert.equal(small.length,2)
  fill(32,4096)
  const large=await reads(30)
  assert.equal(large.length,2)
  const probe=large[1]
  const plan=db.prepare('EXPLAIN QUERY PLAN '+probe.expandedSQL).all().map(row=>row.detail).join('\n')
  assert.match(plan,/SEARCH receipts USING INDEX receipt_lifetime/)
  assert.match(plan,/SEARCH \w+ USING INDEX \w+ \(ref=\?\)/)
  assert.equal(probe.stat('fullscanStep'),0)
  assert.equal(probe.stat('vmStep'),small[1].stat('vmStep'))
  await call('route',route)
  await ordinary(30)
})

test('a verified logo can reach a ready receipt without disclosing a provider or a private route',async t=>{
  const {call}=harness(t)
  await call('receive',input)
  await call('route',route)
  const {job}=await call('claim')
  await call('advance',{...credentials(job),state:'publishing'})
  const profile={...proof.profile,logo:'/map-assets/'+'a'.repeat(24)+'-logo.webp',inset:true,accent:'#0044aa'}
  const post=(changes,code)=>call('evidence',{target,revision:job.revision,destination:'map',
    proof:{...proof,profile:{...profile,...changes}}},code)
  for(const bad of [{logo:'https://example.org/logo'},{logo:'/map/intake/secret.webp'},{extra:1},
    {accent:'currentColor'},{inset:'true'},{provider:'example'}])await post(bad,400)
  await post({},200)
  assert.deepEqual((await call('progress',{digest})).profile,profile)
  const fresh={...proof,profile:{...profile,accent:'#fff000'}}
  await call('evidence',{target,revision:job.revision,destination:'mcp',proof:ref})
  const replace=(revision,proof,code)=>call('revalidate',{target,revision,proof},code)
  await replace(1,{...proof,profile:{...profile,logo:'https://example.org/a.png'}},400)
  await replace(1,fresh)
  await replace(1,proof,409)
  await replace(2,fresh)
  const {job:current}=await call('inspect',{target})
  assert.equal(current.revision,2)
  assert.equal(current.mcp_edition,ref)
  assert.equal(current.attempts,1)
  assert.deepEqual(await call('progress',{digest}),{state:'ready',...fresh})
})

test('three channels, two aliases, one reader, two receipts and independent evidence',async t=>{
  const {call}=harness(t)
  const alias='b'.repeat(64),second='2'.repeat(64)
  await call('recover',{ref:alias,channel:'catalog'})
  await call('receive',input)
  await call('receive',{ref:alias,digest:second,channel:'cli'})
  assert.deepEqual((await call('pending',{limit:30})).items.map(l=>l.ref),[ref,alias])
  await call('route',route)
  await call('route',{...route,ref:alias})
  assert.deepEqual((await call('pending',{limit:30})).items,[])
  const {job}=await call('claim')
  assert.equal(job.target,target)
  assert.equal((await call('claim')).job,null)
  for(const state of ['checking','mapping','indexing','publishing'])await call('advance',{...credentials(job),state})
  const observed={target,revision:1,destination:'map',proof}
  await call('evidence',{...observed,destination:'mcp',proof:digest})
  assert.deepEqual(await call('progress',{digest}),{state:'publishing'})
  await call('evidence',observed)
  await call('evidence',observed)
  await call('evidence',{...observed,proof:{...proof,name:'Other'}},409)
  for(const ticket of [digest,second])assert.deepEqual(await call('progress',{digest:ticket}),{state:'ready',...proof})
  await call('revalidate',{target,revision:1})
  assert.equal((await call('inspect',{target})).job.mcp_edition,digest)
  assert.equal((await call('progress',{digest})).state,'publishing')
  await call('evidence',observed,409)
  const next={...proof,version:'b-r'+ref.slice(0,24),matches:2}
  await call('evidence',{...observed,revision:2,proof:next})
  assert.deepEqual(await call('progress',{digest}),{state:'ready',...next})
  await call('exclude',{target,revision:2})
  assert.equal((await call('progress',{digest})).state,'excluded')
  assert.equal((await call('inspect',{target})).job.mcp_edition,null)
  await call('replace',{target,revision:3},409)
  await call('route',route)
  assert.equal((await call('claim')).job,null)
})

test('interruption, renewal, clock expiry and stale completions',async t=>{
  const {call,elapse}=harness(t)
  await call('receive',input);await call('route',route)
  const first=(await call('claim')).job
  elapse(90)
  await call('advance',{...credentials(first),state:'checking'})
  await call('advance',{...credentials(first),state:'finding'},409)
  elapse(40)
  assert.equal((await call('claim')).job,null)
  elapse(80)
  await call('advance',{...credentials(first),state:'publishing'},409)
  assert.equal((await call('progress',{digest})).state,'paused')
  const second=(await call('claim')).job
  assert.notEqual(first.lease,second.lease)
  await call('advance',{...credentials(first),state:'empty'},409)
  elapse(120)
  assert.equal((await call('claim')).job.attempts,3)
  elapse(120)
  assert.equal((await call('claim')).job,null)
  assert.equal((await call('progress',{digest})).state,'paused')
  await call('replace',{target,revision:1})
  const fresh=(await call('claim')).job
  assert.equal(fresh.revision,2)
  await call('exclude',{target,revision:2})
  await call('advance',{...credentials(fresh),state:'publishing'},409)
})

test('unknown, reviewed and excluded links, prioritized human work, no expiry resurrection',async t=>{
  const {call,elapse}=harness(t)
  await call('route',route,409)
  await call('receive',input)
  await call('route',{ref,decision:'review',target:null})
  assert.equal((await call('progress',{digest})).state,'review')
  const other='4'.repeat(64)
  await call('recover',{ref:other,channel:'catalog'})
  await call('route',{ref:other,target:other,decision:'eligible'})
  await call('route',route)
  await call('route',{...route,target:other},409)
  assert.equal((await call('claim')).job.target,target)
  assert.equal((await call('claim')).job.target,other)
  elapse(30*86400)
  await call('progress',{digest},404)
  assert.equal((await call('expire')).removed,1)
  await call('progress',{digest},404)
  const fresh='6'.repeat(64)
  await call('receive',{...input,ref:fresh})
  await call('route',{ref:fresh,decision:'excluded',target:null})
  await call('route',{...route,ref:fresh},409)
  assert.equal((await call('progress',{digest})).state,'excluded')
})

test('private Worker separates the form and operator and never accepts a raw address',async t=>{
  const {d1}=harness(t)
  const env={DB:d1,INTAKE_GATE:digest,INTAKE_STUDIO:ref}
  const send=(op,body,key=digest)=>worker.fetch(new Request('https://example.test/v1/'+op,{
    method:'POST',headers:{authorization:'Bearer '+key,'Content-Type':'application/json'},body:JSON.stringify(body)}),env)
  assert.equal((await send('receive',input)).status,200)
  assert.equal((await send('receive',{...input,web:'https://example.test'})).status,400)
  assert.equal((await send('receive',{...input,ref:'https://example.test'})).status,400)
  assert.equal((await send('progress',{digest},ref)).status,404)
  assert.equal((await send('pending',{limit:30})).status,404)
  assert.equal((await send('pending',{limit:30,interactive:1},ref)).status,400)
  assert.equal((await send('claim',{})).status,404)
  assert.equal((await send('route',route,ref)).status,200)
  assert.equal((await send('receive',{...input,ref:target})).status,503)
  assert.equal((await send('pending',{limit:1},ref)).status,200)
  assert.equal((await (await send('pending',{limit:1},ref)).json()).items.length,0)
  assert.equal((await send('receive',{data:'a'.repeat(4200)})).status,400)
  for(const bad of [{...proof,private:'x'},{...proof,name:'<embed>'},{...proof,matches:0},
    {...proof,profile:{...proof.profile,path:'https://example.com'}}]){
    assert.equal((await send('evidence',{target,revision:1,destination:'map',proof:bad},ref)).status,400)
  }
})

import {routeBatch,runClaim,confirmMap} from '../intake/bridge/studio.mjs'
import {digest as hash} from '../intake/bridge/client.mjs'

const key='board\nlever\neu\nExample',receivedAt='2026-03-19T13:00:00Z'
const row={id:ref,key,channel:'web',receivedAt,decision:'eligible'}
test('only locally reviewed targets can be reserved and no late URL restores a vetoed board',async t=>{
  const {call}=harness(t)
  const cloud=(op,data)=>call(op,data)
  await call('receive',input)
  const {work}=await routeBatch({cloud,rows:[row,{...row,channel:'catalog',id:'b'.repeat(64)}]})
  assert.equal(work.length,1)
  await call('claim',{targets:[]},400)
  await call('claim',{targets:[ref,ref]},400)
  assert.equal((await call('claim',{targets:[ref]})).job,null)
  const job=await runClaim({cloud,work,processBoard:async({item,advance,signal})=>{
    assert.equal(item.key,key)
    assert.equal(signal.aborted,false)
    await advance('checking')
    await advance('mapping')
    await advance('indexing')
    return 'publishing'
  }})
  assert.equal(job.target,hash(key))
  assert.equal(await runClaim({cloud,work}),null)
  assert.deepEqual(await call('progress',{digest}),{state:'publishing'})
  await routeBatch({cloud,rows:[row,{...row,id:'c'.repeat(64),decision:'excluded'}]})
  assert.deepEqual(await call('progress',{digest}),{state:'excluded'})
  await call('evidence',{target:job.target,revision:1,destination:'map',proof},409)
  await call('withdraw',{target:job.target})
  assert.equal((await call('inspect',{target:job.target})).job.revision,2)
  await call('route',{...route,target:job.target},409)
})

test('interruption allows a later Studio to continue once, claims cannot finish with foreign evidence',async t=>{
  const {call,elapse}=harness(t)
  const cloud=(op,data)=>call(op,data)
  await call('receive',input)
  const {work}=await routeBatch({cloud,rows:[row]})
  await assert.rejects(runClaim({work,cloud,processBoard:async({advance})=>{
    await advance('mapping')
    await advance('checking')
  }}),/Invalid transition/)
  elapse(121)
  const claim=await runClaim({work,cloud,processBoard:async({attempts,advance})=>{
    assert.equal(attempts,2)
    await advance('indexing')
    return 'publishing'
  }})
  const tasks=[{source:key,posting_id:'1',card_id:'jc_'+'3'.repeat(24),revision:ref}]
  const details={key,identity:ref,batch:ref,complete:true}
  const version=proof.version
  const observations={owner:{key,identity:ref,decision:'approved'},
    reading:{...details,n:1,tasks,removed:[]},
    map:{version,receipt:{...details,destination:'map',scope:'published',version,verified:tasks,absent:[]}}}
  const action=opts=>confirmMap({cloud,claim,proof,observations,...opts})
  await assert.rejects(action({claim:{...claim,target:ref}}))
  await assert.rejects(action({proof:{...proof,version:'wrong'}}))
  await assert.rejects(action({observations:{...observations,map:undefined}}))
  const result=await action()
  assert.equal(result.map.status,'confirmed')
  assert.equal(result.mcp.status,'pending')
  assert.equal((await call('progress',{digest})).state,'ready')
  assert.equal((await call('inspect',{target:hash(key)})).job.mcp_edition,null)
})

test('unrecognized address keeps a review receipt, an approved alias can later reuse the verified proof',async t=>{
  const {call}=harness(t)
  const saved=await call('receive',{...input,review:true})
  assert.deepEqual(saved,{ok:true,progress:{state:'review'}})
  assert.deepEqual(await call('progress',{digest}),saved.progress)
  await call('route',route)
  const {job}=await call('claim')
  await call('advance',{...credentials(job),state:'publishing'})
  await call('evidence',{target,revision:job.revision,destination:'map',proof})
  const second=await call('receive',{...input,digest:'f'.repeat(64),review:true})
  assert.deepEqual(second.progress,{state:'ready',...proof})
  assert.equal((await call('claim')).job,null)
})
