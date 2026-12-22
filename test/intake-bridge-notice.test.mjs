import {test} from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {readFileSync} from 'node:fs'
import worker,{execute} from '../intake/bridge/worker.mjs'
import {bridgeClient,digest} from '../intake/bridge/client.mjs'

const schema=readFileSync(new URL('../intake/bridge/schema.sql',import.meta.url),'utf8')
const origin='https://bridge.example'
const refs=Array.from({length:50},(_,i)=>digest('link-'+i))
const gate=digest('synthetic-form'),studio=digest('synthetic-studio')

// Exercise the actual schema and SQL. Record the D1 boundary separately
// from the local inspection queries so per-link round trips cannot hide.
function harness(t){
  const db=new DatabaseSync(':memory:')
  t.after(()=>db.close())
  db.exec(schema)
  const batches=[],prepared=[]
  const d1={
    prepare(text){
      const stmt=db.prepare(text)
      const entry={text,args:[]}
      prepared.push(entry)
      return {
        entry,
        bind(...args){entry.args=args;return this},
        first(){return stmt.get(...entry.args)},
        all(){return {results:stmt.all(...entry.args)}},
        run(){return {meta:stmt.run(...entry.args)}},
        exec(){return stmt.columns().length?this.all():this.run()}
      }
    },
    batch(statements){
      batches.push(statements.map(s=>s.entry))
      db.exec('BEGIN')
      try{
        const results=statements.map(s=>s.exec())
        db.exec('COMMIT')
        return results
      }catch(error){
        db.exec('ROLLBACK')
        throw error
      }
    }
  }
  const env={DB:d1,INTAKE_GATE:gate,INTAKE_STUDIO:studio}
  async function call(op,body,now=1000,status=200){
    const res=await execute(d1,op,body,now)
    assert.equal(res.status,status,op)
    assert.equal(res.headers.get('cache-control'),'private, no-store')
    return res.json()
  }
  const rows=table=>db.prepare('SELECT * FROM '+table+' ORDER BY rowid').all().map(row=>({...row}))
  return {db,env,call,rows,batches,prepared}
}

test('50 notices share one bounded batch, preserve input order and grant no admission',async t=>{
  const {db,call,rows,batches,prepared}=harness(t)
  assert.deepEqual(await call('notice',{refs}),{ok:true})
  assert.equal(batches.length,1)
  assert.deepEqual(batches[0],prepared)
  assert.equal(prepared.length,2)
  for(const {text,args} of prepared){
    assert.ok(args.length>0&&args.length<=100)
    assert.ok(refs.every(ref=>!text.includes(ref)))
  }
  const leads=refs.map(ref=>({ref,received:1000,human:1,catalog:0,decision:'pending',target:null}))
  assert.deepEqual(rows('leads'),leads)
  assert.deepEqual(rows('receipts'),[])
  assert.deepEqual(rows('work'),[])
  const changes=()=>db.prepare('SELECT total_changes() AS n').get().n
  const before=changes()
  assert.deepEqual(await call('notice',{refs:refs.toReversed()},2000),{ok:true})
  assert.equal(changes(),before)
  assert.deepEqual(rows('leads'),leads)
  assert.deepEqual(await call('claim',{}),{job:null})
})

test('the original count and the entire body are checked before any database operation',async t=>{
  const {call,prepared,batches,rows}=harness(t)
  const [ref]=refs
  const invalid=[{}, {refs:[]},{refs:ref},{refs:null},{refs:[...refs,digest('extra')]},
    {refs:Array(51).fill(ref)},{refs:[ref],channel:'cli'},{refs:[ref],digest:ref},
    {refs:[ref],ticket:ref},{refs:[ref],url:'https://example.test'},{refs:[ref],review:true}]
  for(const last of [null,1,[ref],{ref},ref.toUpperCase(),ref.slice(1),ref+'0',ref.slice(1)+'g','https://example.test'])
    invalid.push({refs:[...refs.slice(0,49),last]})
  for(const body of invalid)
    assert.deepEqual(await call('notice',body,1000,400),{error:'Invalid request'})
  assert.deepEqual(prepared,[])
  assert.deepEqual(batches,[])
  assert.deepEqual(rows('leads'),[])
})

test('duplicates retain first occurrence and do not spend a statement per reference',async t=>{
  const {call,rows,batches}=harness(t)
  const [first,second,third]=refs
  assert.deepEqual(await call('notice',{refs:[second,first,second,third,...Array(46).fill(first)]}),{ok:true})
  assert.deepEqual(rows('leads').map(row=>row.ref),[second,first,third])
  assert.equal(batches.length,1)
  for(const {args} of batches[0])assert.equal(args.filter(x=>x===first).length,1)
  assert.deepEqual(await call('notice',{refs:[first]},2000),{ok:true})
  assert.equal(rows('leads')[1].received,1000)
})

function post(env,text,{secret=gate,path='/v1/notice',type='application/json'}={}){
  return worker.fetch(new Request(origin+path,{
    method:'POST',headers:{authorization:'Bearer '+secret,'content-type':type},body:text
  }),env)
}

test('only the form client and its credential can post notices, without receiving a ticket',async t=>{
  const {env,rows,prepared}=harness(t)
  const sent=[]
  const request=(url,options)=>{
    sent.push({url,options})
    return worker.fetch(new Request(url,options),env)
  }
  const client=(role,secret)=>bridgeClient({origin,role,secret,request})
  const form=client('form',gate)
  await assert.rejects(client('studio',studio)('notice',{refs}),/Unsupported/)
  await assert.rejects(form('claim'),/Unsupported/)
  assert.equal(sent.length,0)
  await assert.rejects(client('form',studio)('notice',{refs}),{status:404})
  const body=JSON.stringify({refs})
  for(const res of [
    await post(env,body,{secret:digest('unknown')}),await post(env,body,{path:'/v1/notice?extra=1'}),
    await post({...env,INTAKE_STUDIO:gate},body),
    await worker.fetch(new Request(origin+'/v1/notice',{headers:{authorization:'Bearer '+gate}}),env)
  ]){
    assert.equal(res.status,404)
    assert.deepEqual(await res.json(),{error:'Unavailable'})
  }
  assert.equal(prepared.length,0)
  assert.deepEqual(await form('notice',{refs}),{ok:true})
  const {url,options}=sent.at(-1)
  assert.equal(url,origin+'/v1/notice')
  assert.equal(options.method,'POST')
  assert.equal(options.body,body)
  assert.equal(options.redirect,'error')
  assert.equal(options.credentials,'omit')
  assert.equal(rows('leads').length,50)
  assert.deepEqual(rows('receipts'),[])
  assert.deepEqual(rows('work'),[])
})

test('the form client never forwards addresses, tickets or an oversized notice',async()=>{
  const sent=[]
  const form=bridgeClient({origin,role:'form',secret:gate,request:async(url,options)=>{
    sent.push(options.body)
    return Response.json({ok:true})
  }})
  const [ref]=refs
  for(const body of [{refs:[ref],digest:ref},{refs:[ref],channel:'cli'},{refs:[]},
    {refs:Array(51).fill(ref)},{refs:[ref,'https://example.test']},{refs:[ref.toUpperCase()]}])
    await assert.rejects(form('notice',body),{status:400})
  assert.deepEqual(sent,[])
})

test('the Worker keeps the 4096-byte ceiling and rejects extra fields before writing',async t=>{
  const {env,prepared,batches}=harness(t)
  const exact=JSON.stringify({refs}).padEnd(4096,' ')
  for(const res of [
    await post(env,exact+' '),await post(env,exact,{type:'text/plain'}),
    await post(env,JSON.stringify({refs:[refs[0]],channel:'cli'})),
    await post(env,JSON.stringify({refs:Array(51).fill(refs[0])})),
    await post(env,JSON.stringify({refs:[...refs.slice(0,49),'bad']})),
    await post(env,'[]'),await post(env,'null'),await post(env,'{')
  ]){
    assert.equal(res.status,400)
    assert.deepEqual(await res.json(),{error:'Invalid request'})
  }
  assert.equal(prepared.length,0)
  const ok=await post(env,exact)
  assert.equal(ok.status,200)
  assert.equal(ok.headers.get('cache-control'),'private, no-store')
  assert.deepEqual(await ok.json(),{ok:true})
  assert.equal(batches.length,1)
})

test('only eligible, non-excluded work gains priority, with no change to earlier arrivals or decisions',async t=>{
  const {call,rows}=harness(t)
  const [older,urgent,vetoed,withdrawn,review,alias,fresh]=refs
  const targets=refs.slice(10,14)
  for(const [i,ref] of [older,urgent,vetoed,withdrawn,review,alias].entries()){
    await call('recover',{ref,channel:'catalog'},100+i)
    if(ref===review)await call('route',{ref,decision:'review',target:null})
    else await call('route',{ref,decision:'eligible',target:ref===alias?targets[1]:targets[i]})
  }
  await call('route',{ref:vetoed,decision:'excluded',target:null})
  await call('withdraw',{target:targets[3]})
  const leads=rows('leads'),jobs=rows('work')
  assert.ok(jobs.every(row=>row.priority===1))
  assert.deepEqual(await call('notice',{refs:[urgent,vetoed,withdrawn,review,alias,fresh]}),{ok:true})
  assert.deepEqual(rows('leads'),[
    ...leads.map(row=>({...row,human:Number(row.ref!==older)})),
    {ref:fresh,received:1000,human:1,catalog:0,decision:'pending',target:null}
  ])
  assert.deepEqual(rows('work'),jobs.map(job=>job.target===targets[1]?{...job,priority:0}:job))
  assert.deepEqual(rows('receipts'),[])
  assert.equal((await call('claim',{})).job.target,targets[1])
  assert.equal((await call('claim',{})).job.target,targets[0])
})

test('receive before and after a notice retains independent receipts and the active lease',async t=>{
  const {call,rows}=harness(t)
  const [ref,second,target,web,cli]=refs
  const queued={ok:true,progress:{state:'queued'}}
  assert.deepEqual(await call('receive',{ref,digest:web,channel:'web'},100),queued)
  const before=rows('receipts')
  assert.deepEqual(await call('notice',{refs:[ref,second]},200),{ok:true})
  assert.deepEqual(rows('receipts'),before)
  assert.deepEqual(await call('receive',{ref:second,digest:cli,channel:'cli'},300),queued)
  assert.deepEqual(rows('leads').map(row=>row.received),[100,200])
  for(const link of [ref,second])await call('route',{ref:link,target,decision:'eligible'})
  const {job}=await call('claim',{})
  const jobs=rows('work'),tickets=rows('receipts')
  assert.equal(tickets.length,2)
  assert.equal(jobs.length,1)
  assert.deepEqual(await call('notice',{refs:[second,ref]},1010),{ok:true})
  assert.deepEqual(rows('work'),jobs)
  assert.deepEqual(rows('receipts'),tickets)
  await call('advance',{target,lease:job.lease,revision:job.revision,state:'checking'},1020)
  for(const digest of [web,cli])assert.deepEqual(await call('progress',{digest},1030),{state:'checking'})
  await call('progress',{digest:second},1030,404)
})

test('failure during promotion rolls back the entire notice and hides database details',async t=>{
  const {db,call,env,rows}=harness(t)
  const [ref,target,fresh]=refs
  await call('recover',{ref,channel:'catalog'})
  await call('route',{ref,target,decision:'eligible'})
  const leads=rows('leads'),jobs=rows('work')
  db.exec("CREATE TRIGGER stop BEFORE UPDATE OF priority ON work BEGIN SELECT RAISE(ABORT,'private failure'); END")
  const res=await post(env,JSON.stringify({refs:[fresh,ref]}))
  assert.equal(res.status,503)
  assert.deepEqual(await res.json(),{error:'Unavailable'})
  assert.deepEqual(rows('leads'),leads)
  assert.deepEqual(rows('work'),jobs)
  assert.deepEqual(rows('receipts'),[])
})
