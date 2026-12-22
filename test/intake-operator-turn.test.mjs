import assert from 'node:assert/strict'
import test from 'node:test'
import {DatabaseSync} from 'node:sqlite'
import {mkdtempSync,readFileSync,rmSync,existsSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {createHash} from 'node:crypto'
import {performTurn,readPresent} from '../intake/operator-turn.mjs'
import {openProviderJournal} from '../intake/provider-journal.mjs'

const read=file=>JSON.parse(readFileSync(file,'utf8'))
function fixture(t){
  const output=mkdtempSync(join(tmpdir(),'map-private-turn-'))
  t.after(()=>rmSync(output,{recursive:true,force:true}))
  const base='f'.repeat(64),issuedAt=new Date().toISOString()
  const directory=join(output,'sources.sqlite')
  const rows=['one','two','three','four'].map((name,i)=>({
    id:'receipt-'+name,key:['board',i===1?'lever':'greenhouse','',name].join('\n'),
    url:'https://boards.example/'+name,channel:['web','cli','community','scanner'][i],
    decision:'eligible',receivedAt:issuedAt}))
  const db=new DatabaseSync(directory)
  db.exec('CREATE TABLE edition(digest); CREATE TABLE source(key,url)')
  db.prepare('INSERT INTO edition VALUES(?)').run(base)
  db.prepare('INSERT INTO source VALUES(?,?)').run('legacy',rows[3].url.toUpperCase())
  db.close()
  const input={id:'round-one',issuedAt,base,maxRequests:8,limit:10,rows,present:[rows[2].key]}
  const events=[],history={attempted:[],stoppedProviders:[],stoppedOrigins:[]}
  const policy={snapshot:{revision:1},assertCurrent(){},async requireCandidates(sources){
    assert.equal(sources.some(s=>s.key===rows[3].key),false)
  }}
  const journal={history:()=>history,begin({digest,sources}){
    assert.match(digest,/^[0-9a-f]{64}$/)
    events.push('begin')
    return {
      allowed:()=>true,onBegin:({key})=>history.attempted.push(key),
      onStop:({provider})=>history.stoppedProviders.push(provider),
      finish:()=>events.push('finish'),interrupt:()=>events.push('interrupt')
    }
  }}
  async function collect({sources,onResult,onBegin,onStop,allowed}){
    const results=[]
    for(const src of sources){
      const {key,url}=src
      onBegin({key})
      assert(allowed())
      const held=src.channels.includes('web')
      if(held)onStop({provider:'greenhouse'})
      const row={key,reason:held?'blocked':'complete',started:1,finished:2}
      onResult(row,held?null:{key,url,profile:{name:'Sample'},cards:[{id:'sample'}]})
      results.push(row)
    }
    return {results,summary:{sent:2}}
  }
  const opts={output,policy,journal,input,collect,existing:(base,rows)=>readPresent(directory,base,rows)}
  return {opts,history,events,dir:join(output,input.id)}
}

test('a different board address still matches the source directory by canonical coordinates',t=>{
  const {opts,dir}=fixture(t)
  const database=join(dir,'../sources.sqlite')
  const db=new DatabaseSync(database)
  try{
    const put=db.prepare('INSERT INTO source VALUES(?,?)')
    put.run(JSON.stringify(['greenhouse','One',null]),'https://old.example/first')
    put.run(JSON.stringify(['lever','Two','eu']),null)
  }finally{db.close()}
  const {input:{base,rows}}=opts
  const eu={...rows[1],key:'board\nlever\neu\ntwo'}
  assert.deepEqual(readPresent(database,base,[...rows,eu]),[rows[0].key,rows[3].key,eu.key])
  assert.throws(()=>readPresent(database,'a'.repeat(64),rows))
})

test('operator caps span the whole turn and keep deferred boards out of the attempt journal',async t=>{
  const {opts,history,dir}=fixture(t)
  const {input}=opts
  input.present=[]
  const uncapped=await performTurn(opts)
  assert.equal(uncapped.selected,3)
  assert.equal(Object.hasOwn(uncapped,'maxPerProvider'),false)
  input.maxPerProvider=1
  const capped=await performTurn(opts)
  assert.equal(capped.selected,2)
  assert.equal(capped.deferred,1)
  assert.equal(capped.maxPerProvider,1)
  await assert.rejects(performTurn({...opts,approval:uncapped.signature}))
  assert.equal(existsSync(dir),false)
  await performTurn({...opts,approval:capped.signature})
  assert.deepEqual(history.attempted,input.rows.slice(0,2).map(row=>row.key))
  assert.equal(read(join(dir,'plan.json')).maxPerProvider,1)
})

test('even a non-binding change of cap needs a new review, including during policy validation',async t=>{
  const {opts,events}=fixture(t)
  opts.input.maxPerProvider=4
  const {signature:approval}=await performTurn(opts)
  opts.input.maxPerProvider=5
  await assert.rejects(performTurn({...opts,approval}))
  opts.policy.requireCandidates=async()=>{opts.input.maxPerProvider=4}
  await assert.rejects(performTurn({...opts,approval}))
  assert.deepEqual(events,[])
})

test('the cap must be an explicit, serializable integer from the private manifest',async t=>{
  const {opts}=fixture(t)
  for(const value of [0,null,'1',1.5,31,undefined]){
    await assert.rejects(performTurn({...opts,input:{...opts.input,maxPerProvider:value}}))
  }
  for(const descriptor of [{value:1},{enumerable:true,get(){assert.fail('read cap getter')}}]){
    const input=Object.defineProperty({...opts.input},'maxPerProvider',descriptor)
    await assert.rejects(performTurn({...opts,input}),/Invalid or stale collection input/)
  }
})

test('planning is offline, checks existing and supplemental boards, and never opens a turn',async t=>{
  const {opts,events,dir}=fixture(t)
  const plan=await performTurn(opts)
  assert.equal(plan.selected,2)
  assert.equal(plan.excluded,2)
  assert.equal(plan.state,'planned')
  assert(!JSON.stringify(plan).includes('boards.example'))
  assert(!existsSync(dir))
  assert.deepEqual(events,[])
})

test('one operator journal spans process restarts and vetoes both repeat keys and a new board on a stopped provider',async t=>{
  const {opts}=fixture(t)
  const file=join(opts.output,'provider.sqlite')
  const journal=openProviderJournal(file)
  try{
    const {signature:approval}=await performTurn({...opts,journal})
    const report=await performTurn({...opts,journal,approval,async collect({sources,onResult,onBegin,onStop,allowed}){
      const results=[]
      for(const src of sources){
        const {key,url}=src
        const provider=key.split('\n')[1],origin=new URL(url).origin
        onBegin({key,provider})
        const held=provider==='greenhouse'
        if(held)onStop({provider,origin:'https://greenhouse-api.example'})
        assert.equal(allowed(provider,origin),!held)
        const result={key,reason:held?'blocked':'complete',started:1,finished:2}
        onResult(result,held?null:{key,url,cards:[{id:'one'}]})
        results.push(result)
      }
      return {results,summary:{sent:sources.length}}
    }})
    assert.equal(report.read,1)
  }finally{journal.close()}
  const reopened=openProviderJournal(file)
  try{
    assert.equal(reopened.history().attempted.length,2)
    assert.deepEqual(reopened.history().stoppedProviders,['greenhouse'])
    const rows=[...opts.input.rows,{...opts.input.rows[0],id:'receipt-new',
      key:'board\ngreenhouse\n\nnew',url:'https://boards.example/new'}]
    const next=await performTurn({...opts,journal:reopened,input:{...opts.input,id:'round-two',rows}})
    assert.equal(next.selected,0)
    assert.equal(next.excluded,5)
  }finally{reopened.close()}
})

test('only a completed read becomes reviewable, with evidence separate from the public summary',async t=>{
  const {opts,history,events,dir}=fixture(t)
  const {signature:approval}=await performTurn(opts)
  const report=await performTurn({...opts,approval})
  assert.deepEqual(events,['begin','finish'])
  assert.equal(report.state,'awaiting-review')
  assert.equal(report.read,1)
  assert.equal(report.jobs,1)
  assert.equal(report.sent,2)
  assert(!JSON.stringify(report).includes('Sample'))
  assert.deepEqual(history.stoppedProviders,['greenhouse'])
  assert.equal(history.attempted.length,2)
  const {review}=read(join(dir,'review.json'))
  const entry=review.find(x=>x.reason==='complete')
  assert.equal(review.length,2)
  assert(!review.find(x=>x.reason==='blocked').sha256)
  const leaf=join(dir,entry.sha256+'.json')
  assert.equal(createHash('sha256').update(readFileSync(leaf)).digest('hex'),entry.sha256)
  assert.equal(read(leaf).linked,false)
  assert.equal((await performTurn(opts)).selected,0)
  await assert.rejects(performTurn({...opts,approval}))
  assert.equal(events.length,2)
})

for(const [reason,alter] of Object.entries({
  'catalog changed':({opts})=>opts.input.base='a'.repeat(64),
  'receipt changed':({opts})=>opts.input.rows[1].decision='review',
  'budget changed':({opts})=>opts.input.maxRequests++,
  'future timestamp':({opts})=>opts.input.issuedAt=new Date(Date.now()+3600000).toISOString(),
  'approval expired':({opts})=>opts.input.issuedAt=new Date(Date.now()-7200100).toISOString(),
  'registry changed':({opts})=>opts.policy.snapshot.revision++,
  'origin suspended':({history})=>history.stoppedOrigins.push('https://boards.example'),
  'unrelated attempt recorded':({history})=>history.attempted.push('board\ngreenhouse\n\nfive'),
  'invalid directory name':({opts})=>opts.input.id='../tmp',
  'cancelled':({opts})=>opts.signal=AbortSignal.abort()
})){
  test('no actions when '+reason,async t=>{
    const f=fixture(t)
    const {signature:approval}=await performTurn(f.opts)
    alter(f)
    await assert.rejects(performTurn({...f.opts,approval}))
    assert.deepEqual(f.events,[])
    assert(!existsSync(f.dir))
  })
}

test('interruption after a checkpoint keeps the attempt and never certifies a partial result',async t=>{
  const {opts,events,history,dir}=fixture(t)
  const {signature:approval}=await performTurn(opts)
  const collect=async ctx=>{
    const result=await opts.collect(ctx)
    result.results.pop()
    return result
  }
  await assert.rejects(performTurn({...opts,approval,collect}),/Collection interrupted/)
  assert.deepEqual(events,['begin','interrupt'])
  assert.equal(history.attempted.length,2)
  assert(existsSync(join(dir,'plan.json')))
  assert(!existsSync(join(dir,'review.json')))
})
