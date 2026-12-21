import assert from 'node:assert/strict'
import childProcess from 'node:child_process'
import {existsSync,mkdtempSync,readFileSync,rmSync} from 'node:fs'
import {syncBuiltinESMExports} from 'node:module'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {test} from 'node:test'
import {pathToFileURL} from 'node:url'
import {afternoonReply} from './fixtures/afternoon-readings.mjs'

const root=process.env.MAP_TEST_REGISTRY_ROOT
const integration={skip:!root&&'MAP_TEST_REGISTRY_ROOT is not set'}
const load=name=>import(pathToFileURL(join(root,'catalog',name+'.mjs')))
const north='fictional-north',south='fictional-south'
const origin=board=>'https://'+board+'.applicantpro.com'
const listPath=id=>'/core/jobs/'+id+'?getParams=%7B%7D'
const request=(board,serial,path='/jobs/')=>({
  key:'board\napplicantpro\n\n'+board,url:origin(board)+path,init:{method:'GET'},serial
})

function siteNumber(board,serial){
  const {body}=afternoonReply(request(board,serial))
  const json=body.toString().match(/<script type="application\/json">([^<]+)<\/script>/)
  assert.ok(json)
  const {domainId}=JSON.parse(json[1])
  assert.ok(Number.isSafeInteger(domainId)&&domainId>0)
  return domainId
}

function reject(input){
  assert.throws(()=>afternoonReply(input),error=>{
    assert.equal(error.constructor,TypeError)
    assert.equal(error.message,'Unexpected afternoon request')
    assert.equal(error.stack,error.toString())
    assert.equal(error.cause,undefined)
    assert.deepEqual(Object.keys(error),[])
    return true
  })
}

test('only robots, the jobs page and its exact list return fresh synchronous buffers',()=>{
  const number=siteNumber(north,1)
  for(const [path,type] of [
    ['/robots.txt','text/plain'],['/jobs/','text/html'],[listPath(number),'application/json']
  ]){
    const input=Object.freeze(request(north,1,path))
    const first=afternoonReply(input),second=afternoonReply(input)
    assert.deepEqual(Reflect.ownKeys(first).sort(),['body','headers','status'])
    assert.equal(first.status,200)
    assert.deepEqual(first.headers,{'content-type':type})
    assert.ok(Buffer.isBuffer(first.body))
    if(type==='text/plain')assert.equal(first.body.toString(),'User-agent: *\nAllow: /\n')
    assert.deepEqual(first,second)
    assert.notEqual(first.body.buffer,second.body.buffer)
    first.body.fill(0)
    first.headers['content-type']='changed'
    assert.deepEqual(afternoonReply(input),second)
    for(const init of [{method:'POST'},{method:'HEAD'},{method:'get'},{method:null},{body:''},{body:null}])
      reject({...input,init})
    reject({...input,key:request(south,1).key})
    reject({...input,url:origin(south)+path})
  }
})

test('all 400 serials yield one distinct posting and one matching site number',()=>{
  const sites=new Set(),postings=new Set()
  for(let serial=1;serial<=400;serial++){
    const number=siteNumber(north,serial)
    const {success,data}=JSON.parse(afternoonReply(request(north,serial,listPath(number))).body)
    assert.equal(success,true)
    assert.equal(data.jobCount,1)
    assert.equal(data.jobs.length,1)
    const [job]=data.jobs
    assert.match(job.id,/^[0-9]{1,20}$/)
    assert.equal(job.title,'Software Engineer '+serial)
    sites.add(number)
    postings.add(job.id)
  }
  assert.equal(sites.size,400)
  assert.equal(postings.size,400)
})

test('a reused serial cannot move a list between companies and every digit matters',()=>{
  const number=String(siteNumber(north,1)),other=siteNumber(south,1)
  assert.ok(number!==String(other))
  const path=listPath(number)
  reject(request(south,1,path))
  reject(request(north,1,listPath(other)))
  reject(request(north,2,path))
  const id=(board,route)=>JSON.parse(afternoonReply(request(board,1,route)).body).data.jobs[0].id
  assert.ok(id(north,path)!==id(south,listPath(other)))
  for(let i=0;i<number.length;i++){
    const changed=number.slice(0,i)+(number[i]==='1'?'2':'1')+number.slice(i+1)
    reject(request(north,1,listPath(changed)))
  }
  for(const route of [listPath('0'+number),listPath(number.slice(1)),listPath(number+'0'),
    path.split('?')[0],path.replace('%7B%7D','{}'),path.replace('%7D','%7d'),path+'&more=1',path+'#',
    '/jobs','/jobs//','/jobs/?','/robots.txt?','/jobs/../jobs/','/core/jobs/','/jobs/1','/'])
    reject(request(north,1,route))
})

test('reject noncanonical keys, unexpected hosts, options and serials without coercion',()=>{
  const input=request(north,1)
  for(const serial of [undefined,null,true,0,-1,401,1.5,NaN,Infinity,'1',1n,Object(1)])
    reject({...input,serial})
  for(const key of [null,undefined,'','board\napplicantpro\n'+north,'portal\napplicantpro\n\n'+north,
    'board\nother\n\n'+north,'board\napplicantpro\nus\n'+north,input.key+'\n',input.key.replaceAll('\n','\r\n')])
    reject({...input,key})
  for(const board of ['','a','www','feeds','123','two.labels','BadCase','bad_name','a-','-b',
    'a'.repeat(64),'other/path','tenant@name','tenant:443','tenant\nmore'])reject(request(board,1))
  for(const url of [new URL(input.url),input.url.replace('https:','http:'),input.url.replace('://','://user@'),
    input.url.replace('.com/','.com:443/'),input.url.replace('.com/','.com.invalid/'),
    input.url.replace(north,north.toUpperCase()),input.url.replace(north,'%66ictional-north')])
    reject({...input,url})
  for(const init of [null,[],{timeoutMs:0},{redirect:'follow'},{headers:{cookie:'private'}},
    {headers:{accept:'two\nlines'}},{headers:{authorization:'private'}}])reject({...input,init})
})

test('invalid projections never run traps or expose private inputs',()=>{
  const input=request(north,1)
  let visits=0
  function trap(){visits++;throw Error('private data')}
  const hostile=new Proxy(input,{get:trap,getPrototypeOf:trap,ownKeys:trap,getOwnPropertyDescriptor:trap})
  for(const value of [null,undefined,[],hostile,Object.create(input),{...input,extra:1},
    {...input,[Symbol()]:1},{...input,init:Object.defineProperty({},'method',{get:trap})},
    {...input,init:{headers:hostile}}])reject(value)
  for(const field of Object.keys(input)){
    reject({...input,[field]:hostile})
    reject({...input,[field]:{[Symbol.toPrimitive]:trap}})
    reject(Object.defineProperty({...input},field,{get:trap}))
  }
  assert.equal(visits,0)
})

test('the default page-v2 rule recognizes the complete page and rejects lookalikes',integration,async()=>{
  const {applicantproPage,applicantproListUrl}=await load('systems')
  const {extractDomainId}=await load('vendor/career-ops/providers/applicantpro')
  const {body}=afternoonReply(request(north,1))
  const html=body.toString(),page=applicantproPage(body)
  assert.equal(page.version,'page-v2')
  assert.equal(page.recognized,true)
  assert.equal(page.fault,null)
  assert.ok(page.number===extractDomainId(html)&&page.number===siteNumber(north,1))
  assert.ok(applicantproListUrl(north+'.applicantpro.com',page.number)===origin(north)+listPath(page.number))
  // The simplified marker from the scheduler tests alone is insufficient.
  for(const broken of [
    '<html data-applicantpro-jobs><script>{"domainId":1}</script></html>',
    html.replace('Job Listings - ',''),
    html.replace('<script ','<script src="unused" '),
    html.replace('job_listings','other_mount'),
    html.replace('</body>','<section id="job_listings"></section></body>'),
    html.replace('</body>','<input type="password"></body>')
  ])assert.equal(applicantproPage(Buffer.from(broken)).recognized,false)
  const ambiguous=html.replace('</body>','<script>{"domainId":'+(page.number+1)+'}</script></body>')
  assert.equal(applicantproPage(Buffer.from(ambiguous)).fault,'two numbers')
})

// As in the inbox rehearsal, only supply the process start time when the
// sandbox denies this exact self-lookup. The registry still owns its locks.
function roundEnvironment(t){
  const zone=process.env.TZ
  process.env.TZ='UTC'
  const spawn=childProcess.spawnSync
  const local=t.mock.method(childProcess,'spawnSync',(file,args,options)=>{
    const result=spawn(file,args,options)
    if(result.error?.code==='EPERM'&&file==='/bin/ps'&&args.join(' ')==='-o lstart= -p '+process.pid)
      return {status:0,stdout:new Date(performance.timeOrigin).toUTCString().slice(5,-4)}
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

const at=time=>'2026-12-10T'+time+'Z'

async function round(t,{start='17:00:00',afterRobots,omitSelection=false,newOnly=false}={}){
  const {fakeClock}=await load('clock')
  const {runRound,STATE}=await load('round')
  const {registryBoardKey}=await load('read-list')
  const clock=fakeClock(at(start))
  const dir=mkdtempSync(join(tmpdir(),'afternoon-readings-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const stateDir=join(dir,'state'),outDir=join(dir,'out')
  const accounts=new Map(),rows=[]
  // Keep a third due account out of the selected set.
  for(const [board,serial] of [[north,1],[south,400],['fictional-west',2]]){
    const row={ats:'applicantpro',board,name:'Fictional Studio '+serial,careers_url:origin(board)+'/jobs/'}
    rows.push(row)
    if(board!=='fictional-west')accounts.set(registryBoardKey(row),{board,serial})
  }
  const calls=[]
  let unexpected=0
  function unavailable(){
    unexpected++
    throw Error('Unexpected offline request')
  }
  const transport=()=>unavailable()
  transport.forSource=(url,init,key)=>{
    try{
      const {board,serial}=accounts.get(key)
      const result=afternoonReply({key,url,init,serial})
      const route=url===origin(board)+'/robots.txt'?'robots':url===origin(board)+'/jobs/'?'page':'list'
      calls.push({serial,route,method:init.method,ms:clock.now()})
      if(afterRobots&&calls.length===1)clock.set(at(afterRobots))
      return result
    }catch{
      unavailable()
    }
  }
  const summary=await runRound({stateDir,outDir,rows,stopList:[],clock,transport,
    extraSystems:['applicantpro'],dueOnly:['applicantpro'],applicantproEvening:true,
    onlySources:omitSelection?undefined:new Set(accounts.keys()),newOnly,lanes:4,userAgent:'afternoon-rehearsal'})
  assert.equal(unexpected,0)
  return {summary,calls,accounts,outDir,stateFile:join(stateDir,STATE)}
}

test('one evening reads only the two selected boards, serially even with four lanes',integration,async t=>{
  roundEnvironment(t)
  const {readIndex}=await load('index-writer')
  const {registryBoardKey}=await load('read-list')
  const {summary,calls,accounts,outDir,stateFile}=await round(t)
  const ap=summary.applicantpro
  assert.equal(ap.selected,2)
  assert.equal(ap.selected_due,2)
  assert.equal(ap.read,2)
  assert.equal(ap.clean,true)
  assert.deepEqual(ap.rows,{A9c:2})
  assert.deepEqual(ap.incidents,[])
  assert.equal(summary.complete,2)
  assert.equal(summary.postings_with_card,2)
  assert.equal(ap.window.first_request_at,at('17:00:00'))
  assert.equal(ap.window.stopped_at,null)
  assert.deepEqual(calls.map(c=>c.route),['robots','page','list','robots','page','list'])
  assert.ok(calls.every((c,i)=>c.method==='GET'&&(!i||c.ms-calls[i-1].ms>=2000)))
  assert.notEqual(calls[0].serial,calls[3].serial)
  for(const serial of [1,400])assert.equal(calls.filter(c=>c.serial===serial).length,3)
  assert.ok(calls.every((c,i)=>c.serial===calls[i<3?0:3].serial))

  const {sources}=JSON.parse(readFileSync(stateFile))
  const {cards}=readIndex(outDir)
  assert.equal(cards.length,2)
  assert.equal(new Set(cards.map(card=>card.id)).size,2)
  assert.equal(new Set(cards.map(card=>card.source.posting_id)).size,2)
  for(const card of cards){
    const key=registryBoardKey(card.source)
    assert.ok(accounts.has(key))
    const {board,serial}=accounts.get(key)
    accounts.delete(key)
    const source=sources[key]
    assert.equal(source.applicantpro_version,'page-v2')
    assert.ok(source.last_reading_at&&source.last_reading_at===source.last_complete_reading_at)
    assert.ok(source.complete_ids.length===1&&source.complete_ids[0]===card.source.posting_id)
    assert.ok(card.url===origin(board)+'/jobs/'+card.source.posting_id)
    assert.equal(card.title,'Software Engineer '+serial)
    assert.equal(card.employer.name,'Fictional Studio '+serial)
    assert.deepEqual(card.locations,['Example District'])
    assert.equal(card.listing.state,'listed')
  }
  assert.equal(accounts.size,0)
})

test('the first send must be inside the UTC start window and have an explicit selection',integration,async t=>{
  roundEnvironment(t)
  for(const options of [{start:'16:59:59'},{start:'17:30:00'},{omitSelection:true},{newOnly:true}]){
    const {summary,calls,outDir,stateFile}=await round(t,options)
    assert.equal(calls.length,0)
    if(options.start){
      assert.equal(summary.reason,'outside_window')
      assert.deepEqual(summary.applicantpro.incidents,['start_refused'])
    }else assert.ok(summary.source_selection_refused)
    assert.equal(existsSync(stateFile),false)
    assert.equal(existsSync(join(outDir,'index.json')),false)
  }
  const {summary,calls}=await round(t,{start:'17:29:59'})
  assert.equal(summary.complete,2)
  assert.equal(summary.applicantpro.window.first_request_at,at('17:29:59'))
  assert.ok(calls.at(-1).ms>Date.parse(at('17:30:00')))
})

test('an active round stops sending 30 seconds before closing even when the next page is ready',integration,async t=>{
  roundEnvironment(t)
  for(const [afterRobots,expected] of [['19:29:29',['robots','page']],['19:29:30',['robots']]]){
    const {summary,calls}=await round(t,{afterRobots})
    assert.deepEqual(calls.map(c=>c.route),expected)
    assert.ok(calls.every(c=>c.ms<Date.parse(at('19:29:30'))))
    assert.equal(summary.applicantpro.read,0)
    assert.equal(summary.applicantpro.clean,false)
    assert.equal(summary.applicantpro.reasons.outside_window,1)
    assert.ok(summary.applicantpro.incidents.includes('window_stopped'))
  }
})
