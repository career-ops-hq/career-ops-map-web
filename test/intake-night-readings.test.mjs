import assert from 'node:assert/strict'
import childProcess from 'node:child_process'
import {createHash} from 'node:crypto'
import {existsSync,mkdtempSync,readdirSync,readFileSync,rmSync} from 'node:fs'
import {syncBuiltinESMExports} from 'node:module'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {test} from 'node:test'
import {pathToFileURL} from 'node:url'
import {waitForReadingGap} from '../intake/reading-gap.mjs'
import {nightReply} from './fixtures/night-readings.mjs'

const root=process.env.MAP_TEST_REGISTRY_ROOT
const integration={skip:!root&&'MAP_TEST_REGISTRY_ROOT is not set'}
const load=name=>import(pathToFileURL(join(root,'catalog',name+'.mjs')))
const start='2026-12-10T23:59:54Z'
const query={limit:20,offset:0,searchText:'',appliedFacets:{}}
const keyOf=row=>'board\nworkday\n\n'+row.board.toLowerCase()

// Two tenants share one site host. The other boards use the jobs host form.
function account(n,shared=n===2||n===3){
  const tenant=n===1?'Fiction_01':'fiction-'+n
  const instance=shared?'wd2':'wd5',site='Night_'+n
  const address=shared?instance+'.myworkdaysite.com/recruiting/'+tenant:tenant+'.'+instance+'.myworkdayjobs.com'
  return {ats:'workday',board:[tenant,instance,site].join('/'),workday_host:shared?'site':'jobs',
    careers_url:'https://'+address+'/'+site,name:'Fictional Studio '+n}
}

function request(serial,method='POST'){
  const row=account(serial),[tenant,,site]=row.board.split('/')
  const url=method==='GET'?new URL(row.careers_url).origin+'/robots.txt'
    :row.careers_url.split('/').slice(0,3).join('/')+'/wday/cxs/'+tenant+'/'+site+'/jobs'
  const init=method==='GET'?{method,maxBytes:512001}:{method,body:JSON.stringify(query)}
  return {key:keyOf(row),url,init,serial}
}

function reject(input){
  assert.throws(()=>nightReply(input),error=>{
    assert.equal(error.constructor,TypeError)
    assert.equal(error.message,'Unexpected night request')
    assert.equal(error.stack,error.toString())
    assert.equal(error.cause,undefined)
    assert.deepEqual(Object.keys(error),[])
    return true
  })
}

test('68 boards get stable, isolated postings and a fresh robots response',()=>{
  const paths=new Set()
  for(let n=1;n<=68;n++){
    for(const method of ['GET','POST']){
      const input=request(n,method)
      const reply=nightReply(input),copy=nightReply(input)
      assert.deepEqual(Reflect.ownKeys(reply).sort(),['body','headers','status'])
      assert.equal(reply.status,200)
      assert.ok(Buffer.isBuffer(reply.body))
      assert.deepEqual(copy,reply)
      assert.notEqual(copy.body.buffer,reply.body.buffer)
      if(method==='GET'){
        assert.equal(reply.headers['content-type'],'text/plain')
        assert.equal(reply.body.toString(),'User-agent: *\nAllow: /\n')
      }else{
        assert.equal(reply.headers['content-type'],'application/json')
        const {total,jobPostings}=JSON.parse(reply.body)
        assert.equal(total,1)
        assert.equal(jobPostings.length,1)
        const [job]=jobPostings
        assert.equal(job.title,'Software Engineer '+n)
        assert.match(job.externalPath,/^\/job\/Example-District\/Engineer_R\d+x[a-f0-9]+$/)
        paths.add(job.externalPath)
      }
      reply.headers['content-type']='changed'
      reply.body.fill(0)
      assert.deepEqual(nightReply(input),copy)
    }
  }
  assert.equal(paths.size,68)
  const path=input=>JSON.parse(nightReply(input).body).jobPostings[0].externalPath
  assert.notEqual(path(request(2)),path({...request(3),serial:2}))
  assert.notEqual(path(request(1)),path({...request(1),serial:400}))
})

test('the CXS account, instance and site must match even on a shared host',()=>{
  const first=request(1),shared=request(2)
  reject({...shared,url:request(3).url})
  reject({...first,url:shared.url})
  reject({...first,url:account(1).careers_url})
  for(const input of [first,shared,request(1,'GET'),request(2,'GET')]){
    const {url,key}=input
    for(const wrong of [url.replace('https:','http:'),url.replace('://','://user@'),url.replace('.com/','.com:443/'),
      url.replace('.com/','.com.invalid/'),url.replace(/wd\d+\./,'wd9.'),url+'/',url+'?',url+'#',url+'/../jobs'])
      reject({...input,url:wrong})
    for(const wrong of [key.toUpperCase(),key.replace('workday','other'),key.replace('\n\n','\nus\n'),
      key.replace('board','portal'),key.replace('/wd','/dev'),key.replace('/wd','/wdx'),key+'\n',key+'/extra',
      key.replaceAll('\n','\r\n'),key.replace(/\/night_\d+$/,'/'),key.replace('fiction','bad.name')])
      reject({...input,key:wrong})
  }
  for(const {url,...rest} of [first,shared]){
    for(const wrong of [url.replace('/cxs/','/cxs/other/'),url.replace('/Night_', '/Day_'),
      url.replace(/\/cxs\/[^/]+/,'/cxs/foreign'),url.replace('/Night_', '/%4eight_'),url.replace('/jobs','/job/details')])
      reject({...rest,url:wrong})
  }
  const long='a'.repeat(200)
  reject({...shared,key:'board\nworkday\n\n'+long+'/wd2/night_2',url:shared.url.replace('fiction-2',long)})
})

test('only robots GET and the native unfiltered first-page POST are served',()=>{
  const get=request(1,'GET'),post=request(1)
  reject({...get,init:post.init})
  reject({...post,init:get.init})
  for(const init of [{method:'HEAD'},{method:'get'},{method:'GET',body:''},{method:'GET',maxBytes:1},
    {headers:{'content-type':'application/json'}},{headers:{cookie:'private'}},{timeoutMs:0},{redirect:'follow'}])
    reject({...get,init})
  for(const change of [{limit:21},{offset:20},{offset:-1},{offset:'0'},{searchText:'private'},
    {appliedFacets:{family:['one']}},{appliedFacets:[]},{appliedFacets:undefined},{extra:true}])
    reject({...post,init:{method:'POST',body:JSON.stringify({...query,...change})}})
  for(const body of [null,undefined,query,'','{}','{','{"limit":1,'+post.init.body.slice(1)])
    reject({...post,init:{method:'POST',body}})
  for(const change of [{method:'post'},{method:'PUT'},{headers:{authorization:'private'}},
    {headers:{'content-type':'text/plain'}},{headers:{accept:'two\nlines'}},{headers:{'user-agent':null}}])
    reject({...post,init:{...post.init,...change}})
})

test('invalid input is rejected without coercion, callback execution or disclosure',()=>{
  const input=request(1)
  for(const serial of [undefined,null,true,0,-1,1.5,401,NaN,Infinity,'1',1n,Object(1)])
    reject({...input,serial})
  let visits=0
  function trap(){visits++;throw Error('private data')}
  const proxy=new Proxy(input,{get:trap,getPrototypeOf:trap,ownKeys:trap,getOwnPropertyDescriptor:trap})
  for(const bad of [null,undefined,[],proxy,Object.create(input),{...input,extra:1},{...input,[Symbol()]:1},
    {...input,init:Object.defineProperty({},'method',{get:trap})},{...input,init:{headers:proxy}}])
    reject(bad)
  for(const field of Object.keys(input)){
    reject({...input,[field]:proxy})
    reject({...input,[field]:{[Symbol.toPrimitive]:trap}})
    reject(Object.defineProperty({...input},field,{get:trap}))
  }
  const withHook={...input,init:{...input.init,[Symbol('response headers')]:trap}}
  assert.deepEqual(nightReply(withHook),nightReply(input))
  reject({...withHook,init:{...withHook.init,[Symbol('response headers')]:trap}})
  assert.equal(visits,0)
})

test('each entry waits the full requested interval using only monotonic samples',async()=>{
  for(const gapMs of [2000,2345,60000]){
    const delays=[]
    let now=1234.5
    const clock={
      now(){assert.fail('Wall time must not determine the gap')},
      async sleep(ms){delays.push(ms);now+=ms}
    }
    for(let i=0;i<2;i++)await waitForReadingGap({clock,monotonicNow:()=>now,gapMs})
    assert.deepEqual(delays,[gapMs,gapMs])
  }
})

test('early wakeups round the remaining delay up and never count a partial millisecond',async()=>{
  const delays=[],advances=[1200.25,799.5,0.25]
  let now=107.25
  const clock={async sleep(ms){delays.push(ms);now+=advances.shift()}}
  await waitForReadingGap({clock,monotonicNow:()=>now,gapMs:2000})
  assert.deepEqual(delays,[2000,800,1])
  assert.equal(now,2107.25)
})

test('a fractional start cannot round an early wakeup into a full gap',async()=>{
  const times=[Number.EPSILON,2000,2001],delays=[]
  const clock={async sleep(ms){delays.push(ms)}}
  await waitForReadingGap({clock,monotonicNow:()=>times.shift(),gapMs:2000})
  assert.deepEqual(delays,[2000,1])
})

test('invalid gap arguments fail before a sample or sleep',async()=>{
  let visits=0
  const input={clock:{sleep(){visits++}},monotonicNow(){visits++;return 0},gapMs:2000}
  for(const gapMs of [undefined,null,true,'2000',2000n,1999,2000.5,60001,NaN,Infinity])
    await assert.rejects(waitForReadingGap({...input,gapMs}),RangeError)
  for(const bad of [{clock:null},{clock:{}},{clock:{sleep:1}},{monotonicNow:0},{signal:{aborted:false}}])
    await assert.rejects(waitForReadingGap({...input,...bad}),TypeError)
  assert.equal(visits,0)
})

test('invalid, stalled or reversing clocks fail at the first bad sample',async()=>{
  const invalid=[NaN,Infinity,-Infinity,-1,Number.MAX_SAFE_INTEGER+1,null,undefined,'2000',2000n]
  for(const times of [...invalid.map(n=>[n]),...invalid.map(n=>[0,n]),
    [Number.MAX_SAFE_INTEGER-1999],[0,0],[10,9],[0,20,20],[0,20,19]]){
    let reads=0,sleeps=0
    const clock={async sleep(){sleeps++}}
    await assert.rejects(waitForReadingGap({clock,monotonicNow:()=>times[reads++],gapMs:2000}),RangeError)
    assert.equal(reads,times.length)
    assert.equal(sleeps,times.length-1)
  }
})

test('tiny advances exhaust a bounded wait and a rejected sleep is not retried',async()=>{
  let sleeps=0
  const clock={async sleep(){sleeps++}}
  await assert.rejects(waitForReadingGap({clock,monotonicNow:()=>sleeps,gapMs:2000}),/retry limit/)
  assert.ok(sleeps>1&&sleeps<=32)
  const failure=Error('Interrupted sleep')
  sleeps=0
  clock.sleep=async()=>{sleeps++;throw failure}
  await assert.rejects(waitForReadingGap({clock,monotonicNow:()=>0,gapMs:2000}),error=>error===failure)
  assert.equal(sleeps,1)
})

test('cancellation before, during or after the wait prevents entry',async()=>{
  const steps=['before','start','sleep','finish']
  for(const stop of steps){
    const controller=new AbortController()
    const seen=[]
    function step(name){
      seen.push(name)
      if(name===stop)controller.abort()
    }
    let now=0
    const clock={async sleep(ms){now+=ms;step('sleep')}}
    const monotonicNow=()=>{step(now?'finish':'start');return now}
    step('before')
    const {signal}=controller
    await assert.rejects(waitForReadingGap({clock,monotonicNow,gapMs:2000,signal}),error=>error===signal.reason)
    assert.deepEqual(seen,steps.slice(0,steps.indexOf(stop)+1))
  }
})

// Keep the real file locks. When the sandbox denies ps, supply just the
// current test process's start marker from the same synthetic timeline.
function roundEnvironment(t){
  const zone=process.env.TZ
  process.env.TZ='UTC'
  const spawn=childProcess.spawnSync
  const local=t.mock.method(childProcess,'spawnSync',(file,args,options)=>{
    const result=spawn(file,args,options)
    if(result.error?.code==='EPERM'&&file==='/bin/ps'&&args.join(' ')==='-o lstart= -p '+process.pid)
      return {status:0,stdout:new Date(start).toUTCString().slice(5,-4)}
    return result
  })
  syncBuiltinESMExports()
  t.after(()=>{
    local.mock.restore()
    syncBuiltinESMExports()
    if(zone===undefined)delete process.env.TZ
    else process.env.TZ=zone
  })
}

async function rehearsal(t,rows,{gapMs}={}){
  roundEnvironment(t)
  const {fakeClock,instantOf}=await load('clock')
  const {runRound,STATE,HOSTS,LOCK}=await load('round')
  const {registryBoardKey}=await load('read-list')
  const {readIndex}=await load('index-writer')
  const clock=fakeClock(start)
  const dir=mkdtempSync(join(tmpdir(),'night-readings-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const stateDir=join(dir,'state'),outDir=join(dir,'out')
  const marker=join(stateDir,'workday-slow.json')
  const accounts=new Map(rows.map((row,i)=>{
    const key=registryBoardKey(row)
    assert.ok(key===keyOf(row))
    return [key,{row,serial:i+1}]
  }))
  assert.equal(accounts.size,rows.length)
  let unexpected=0
  function unavailable(){
    unexpected++
    throw Error('Unexpected offline request')
  }
  t.mock.method(globalThis,'fetch',unavailable)

  async function run({slow=true,respond,budgetMs}={}){
    const calls=[]
    const transport=()=>unavailable()
    transport.forSource=(url,init,key)=>{
      try{
        const {row,serial}=accounts.get(key)
        const host=new URL(url).hostname
        if(host!==new URL(row.careers_url).hostname)throw Error()
        const reply=nightReply({key,url,init,serial})
        const call={serial,host,method:init.method,ms:clock.now()}
        calls.push(call)
        // Inject refusals only after validating the exact native request.
        return respond?.(call,reply)??reply
      }catch{
        unavailable()
      }
    }
    // The exclusive owner waits before starting the reader's budget.
    if(gapMs!==undefined)await waitForReadingGap({clock,monotonicNow:clock.now,gapMs})
    const summary=await runRound({stateDir,outDir,rows,stopList:[],clock,monotonicNow:clock.now,
      transport,userAgent:'night-rehearsal',extraSystems:['workday'],dueOnly:['workday'],
      workdaySplit:true,workdaySlow:slow,workdayHosts:1,indexVersion:'2.0',budgetMs})
    assert.equal(unexpected,0)
    assert.equal(existsSync(join(stateDir,LOCK)),false)
    assert.deepEqual(readdirSync(dir).sort(),['out','state'])
    assert.deepEqual(readdirSync(outDir).sort(),['cards','index.json','sources'])
    const state=JSON.parse(readFileSync(join(stateDir,STATE)))
    const hosts=JSON.parse(readFileSync(join(stateDir,HOSTS)))
    const hold=existsSync(marker)?JSON.parse(readFileSync(marker)):null
    // readIndex also validates the referenced source files and card shards.
    const {header,records,cards}=readIndex(outDir)
    assert.equal(header.contracts.index,'2.0')
    assert.equal(header.built_at,summary.built_at)
    assert.equal(header.totals.sources,records.length)
    assert.equal(header.totals.listed,cards.length)
    assert.ok(state.index_sha256===createHash('sha256').update(readFileSync(join(outDir,'index.json'))).digest('hex'))
    return {summary,calls,hold,hosts,state,cards,records}
  }
  return {run,clock,instantOf,accounts}
}

test('the native split round crosses midnight and rereads all 68 boards only when due',integration,async t=>{
  const rows=Array.from({length:68},(_,i)=>account(i+1))
  const {run,clock,accounts,instantOf}=await rehearsal(t,rows)
  const {summary,calls,hold,state,records,cards}=await run()
  assert.equal(summary.complete,68)
  assert.equal(summary.postings_with_card,68)
  assert.equal(summary.workday.requests,68)
  assert.equal(summary.workday.robots_requests,67)
  assert.equal(summary.workday.refusals.total,0)
  assert.equal(summary.workday_slow.requests,135)
  assert.equal(summary.workday_slow.first_send_at,start)
  assert.equal(summary.workday_slow.last_send_at,instantOf(calls.at(-1).ms))
  assert.ok(calls.at(-1).ms>Date.parse('2026-12-11T00:00:00Z'))
  assert.deepEqual(hold,{state:'closed',at:start})
  const robots=new Set(),lists=new Set()
  for(const [i,call] of calls.entries()){
    if(i)assert.ok(call.ms-calls[i-1].ms>=2000)
    if(call.method==='GET'){
      assert.ok(!robots.has(call.host))
      robots.add(call.host)
    }else{
      assert.ok(robots.has(call.host))
      lists.add(call.serial)
    }
  }
  assert.equal(calls.length,135)
  assert.equal(robots.size,67)
  assert.equal(lists.size,68)
  assert.equal(cards.length,68)
  assert.equal(new Set(cards.map(card=>card.id)).size,68)
  assert.equal(new Set(cards.map(card=>card.source.posting_id)).size,68)
  assert.deepEqual(new Set(records.map(keyOf)),new Set(accounts.keys()))
  assert.ok(records.every(record=>record.listed===1&&record.last_reading_at===record.last_complete_reading_at))
  for(const card of cards){
    const key=keyOf(card.source)
    const {row,serial}=accounts.get(key)
    const source=state.sources[key]
    assert.equal(card.source.ats,'workday')
    assert.equal(card.source.board,row.board)
    assert.equal(card.employer.name,row.name)
    assert.equal(card.title,'Software Engineer '+serial)
    assert.deepEqual(card.locations,['Example District'])
    assert.equal(card.listing.state,'listed')
    assert.ok(source.last_reading_at&&source.last_reading_at===source.last_complete_reading_at)
    assert.ok(source.complete_ids.length===1&&source.complete_ids[0]===card.source.posting_id)
    const [token,place]=card.source.posting_id.split(':')
    assert.ok(token.startsWith('R'+serial+'x')&&place==='Example-District')
    assert.ok(card.url===row.careers_url+'/job/'+place+'/Engineer_'+token)
  }

  const due=Object.values(state.sources).map(source=>Date.parse(source.due_at))
  clock.set(Math.min(...due)-1000)
  const early=await run()
  assert.equal(early.calls.length,0)
  assert.equal(early.summary.read,0)
  assert.deepEqual(early.cards,cards)
  assert.deepEqual(early.records,records)
  assert.deepEqual(early.state.sources,state.sources)
  clock.set(Math.max(...due))
  const next=await run()
  assert.equal(next.summary.complete,68)
  assert.equal(next.calls.length,135)
  assert.deepEqual(next.cards,cards)
  assert.ok(next.records.every(record=>record.last_complete_reading_at>summary.built_at))
})

async function restartGap(t,gapMs){
  const {run}=await rehearsal(t,[account(1,true),account(2)],{gapMs})
  const first=await run({budgetMs:1000})
  assert.equal(first.summary.complete,1)
  assert.equal(first.summary.workday_slow.left_by_budget,1)
  assert.deepEqual(first.calls.map(call=>call.method),['GET','POST'])
  assert.equal(first.calls[0].ms,Date.parse(start)+(gapMs??0))
  assert.ok(first.calls[1].ms-first.calls[0].ms>=2000)
  const next=await run()
  assert.equal(next.summary.complete,1)
  assert.deepEqual(next.calls.map(call=>call.method),['GET','POST'])
  assert.equal(next.calls[0].host,first.calls[1].host)
  assert.notEqual(next.calls[1].serial,first.calls[1].serial)
  assert.equal(next.cards.length,2)
  assert.ok(next.cards.some(card=>card.id===first.cards[0].id))
  return next.calls[0].ms-first.calls[1].ms
}

test('without an entry wait the next tenant can send immediately after a short budget',integration,async t=>{
  assert.equal(await restartGap(t),0)
})

test('waiting on entry separates the last POST and the next GET after a short budget',integration,async t=>{
  assert.equal(await restartGap(t,2000),2000)
})

const busy=()=>({status:429,headers:{'retry-after':'120'},body:Buffer.alloc(0)})

for(const method of ['GET','POST']){
  test('a slow '+method+' 429 survives the entry wait and a restart without slow mode',integration,async t=>{
    const {run,clock,instantOf}=await rehearsal(t,[account(1),account(2),account(3,false)],{gapMs:2000})
    // Cover both an interrupted first build and a refresh of an existing index.
    const previous=method==='POST'?await run():null
    if(previous)clock.advance(86400000)
    let count=0
    const {summary,calls,hold,hosts,state,cards,records}=await run({respond(call){
      if(call.method===method&&++count===2)return busy()
    }})
    const last=calls.at(-1)
    assert.deepEqual(calls.map(call=>call.method),method==='GET'?['GET','POST','GET']:['GET','POST','GET','POST'])
    assert.equal(summary.complete,1)
    assert.equal(summary.workday.refusals.total,1)
    const [refusal]=summary.workday.refusals.entries
    assert.equal(refusal.status,429)
    assert.equal(refusal.request,method==='GET'?'robots':'list')
    assert.equal(hold.state,'held')
    assert.equal(hold.at,instantOf(last.ms))
    assert.equal(hold.cause,'429')
    assert.equal(hold.host,last.host)
    assert.equal(hosts[last.host].not_before,instantOf(last.ms+120000))
    assert.deepEqual(summary.workday_held,hold)
    if(previous){
      assert.equal(previous.cards.length,3)
      assert.deepEqual(cards,previous.cards)
    }else{
      assert.equal(cards.length,1)
      assert.equal(cards[0].title,'Software Engineer '+calls[1].serial)
    }

    // Retry-After has expired and the third board is due. The state marker
    // must still prevent a new round from sending or losing the first card.
    clock.advance(86400000)
    const before=clock.now()
    const retry=await run({slow:false})
    assert.equal(retry.summary.round_at,instantOf(before+2000))
    assert.equal(retry.calls.length,0)
    assert.equal(retry.summary.all_due_systems_skipped,true)
    assert.deepEqual(retry.summary.workday_held,hold)
    assert.deepEqual(retry.hold,hold)
    assert.deepEqual(retry.cards,cards)
    assert.deepEqual(retry.records,records)
    assert.deepEqual(retry.state.sources,state.sources)
  })
}

test('split alone respects Retry-After on the shared host and continues on other hosts',integration,async t=>{
  const {run,clock,instantOf}=await rehearsal(t,[account(1),account(2),account(3),account(4)])
  const shared=new URL(account(2).careers_url).host
  const {summary,calls,hold,hosts,cards}=await run({slow:false,respond({host,method}){
    if(host===shared&&method==='POST')return busy()
  }})
  const attempts=calls.filter(call=>call.host===shared)
  assert.deepEqual(attempts.map(call=>call.method),['GET','POST'])
  assert.equal(hosts[shared].not_before,instantOf(attempts[1].ms+120000))
  assert.equal(summary.workday.refusals.total,1)
  assert.equal(summary.workday_held,undefined)
  assert.equal(hold,null)
  assert.equal(summary.host_waiting,1)
  assert.equal(summary.complete,2)
  assert.deepEqual(new Set(cards.map(card=>card.source.board)),new Set([account(1).board,account(4).board]))

  // The unvisited tenant is still due. Its host becomes eligible at the
  // exact saved instant, independently of the failed tenant's next due date.
  clock.set(attempts[1].ms+119000)
  const early=await run({slow:false})
  assert.equal(early.calls.length,0)
  assert.deepEqual(early.cards,cards)
  clock.set(hosts[shared].not_before)
  const retry=await run({slow:false})
  assert.deepEqual(retry.calls.map(call=>call.method),['GET','POST'])
  assert.equal(retry.calls[0].ms,attempts[1].ms+120000)
  assert.equal(retry.calls[1].host,shared)
  assert.notEqual(retry.calls[1].serial,attempts[1].serial)
  assert.equal(retry.cards.length,3)
})

test('one robots policy distinguishes two paths, paces the allowed site and never overrides a bad origin',integration,async t=>{
  const rows=[{...account(1),workday_host:'site'},account(2),account(3),{...account(4),workday_host:undefined}]
  const {run}=await rehearsal(t,rows)
  const path=n=>new URL(account(n).careers_url).pathname+'/'
  const {summary,calls,state,cards}=await run({respond({method},reply){
    if(method==='GET')return {...reply,body:Buffer.from('User-agent: *\nAllow: '+path(3)+'\nCrawl-delay: 5\n')}
  }})
  assert.deepEqual(calls.map(call=>call.method),['GET','POST'])
  assert.equal(calls[1].serial,3)
  assert.ok(calls[1].ms-calls[0].ms>=5000)
  assert.equal(summary.workday.not_read.origin,2)
  assert.equal(summary.workday.not_allowed.not_allowed,1)
  assert.deepEqual(state.workday_robots[calls[0].host].sites,{[path(2)]:'not_allowed',[path(3)]:'allowed'})
  assert.equal(cards.length,1)
  assert.equal(cards[0].source.board,account(3).board)
})
