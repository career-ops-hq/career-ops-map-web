import assert from 'node:assert/strict'
import {test} from 'node:test'
import childProcess from 'node:child_process'
import {syncBuiltinESMExports} from 'node:module'
import {mkdtempSync,readFileSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {pathToFileURL} from 'node:url'
import {additionalPosting} from '../intake/board-targets.mjs'
import {inboxReply} from './fixtures/inbox-readings.mjs'

const root=process.env.MAP_TEST_REGISTRY_ROOT
const integration={skip:!root&&'MAP_TEST_REGISTRY_ROOT is not set'}
const load=name=>import(pathToFileURL(join(root,'catalog',name+'.mjs')))
const graphql='https://join.com/candidate-api/graphql'
const accounts=[
  ['greenhouse','us','https://boards-api.greenhouse.io/v1/boards/tenant/jobs?content=true'],
  ['greenhouse','eu','https://boards-api.greenhouse.io/v1/boards/tenant/jobs?content=true'],
  ['jazzhr','','https://tenant.applytojob.com/apply'],
  ['join','','https://join.com/companies/tenant'],
  ['workable','','https://apply.workable.com/api/v1/widget/accounts/tenant?details=true'],
  ['personio','','https://tenant.jobs.personio.de/'],
  ['breezy','','https://tenant.breezy.hr/json']
].map(([ats,region,url])=>({key:['board',ats,region,'tenant'].join('\n'),url,init:{method:'GET'},serial:1}))

function rejected(input){
  assert.throws(()=>inboxReply(input),error=>{
    assert.equal(error.constructor,TypeError)
    assert.equal(error.message,'Unexpected inbox request')
    assert.equal(error.stack,error.toString())
    assert.equal(error.cause,undefined)
    assert.deepEqual(Object.keys(error),[])
    return true
  })
}

test('every board and its own robots policy return isolated, synchronous buffers',()=>{
  for(const entry of accounts){
    const url=new URL(entry.url).origin+'/robots.txt'
    const robots=inboxReply({...entry,url})
    assert.equal(robots.headers['content-type'],'text/plain')
    assert.equal(robots.body.toString(),'User-agent: *\nAllow: /\n')
    const first=inboxReply(entry),next=inboxReply({...entry,serial:200})
    assert.deepEqual(Object.keys(first).sort(),['body','headers','status'])
    assert.equal(first.status,200)
    assert.ok(Buffer.isBuffer(first.body))
    assert.notDeepEqual(first.body,next.body)
    const replay=inboxReply(entry)
    assert.deepEqual(first,replay)
    assert.notEqual(first.body.buffer,replay.body.buffer)
    first.body.fill(0)
    first.headers['content-type']='changed'
    assert.deepEqual(inboxReply(entry),replay)
  }
})

test('a shared Greenhouse endpoint preserves the board spelling and the region of its key',()=>{
  for(const [entry,region] of [[accounts[0],''],[accounts[1],'eu.']]){
    const url=entry.url.replace('tenant','TeNant')
    const {jobs:[job]}=JSON.parse(inboxReply({...entry,url}).body)
    assert.equal(job.absolute_url,'https://job-boards.'+region+'greenhouse.io/TeNant/jobs/'+job.id)
  }
})

test('another board, an unexpected method or a normalized lookalike cannot consume an answer',()=>{
  for(const entry of accounts){
    const {url,key}=entry
    for(const other of [url.replace('tenant','other'),url+'#',url+'&extra=1',url.replace('https:','http:'),
      url.replace('tenant','%74enant'),url.replace('tenant','ignored/../tenant'),url.replace('://','://user@'),
      'https://other.invalid/robots.txt',new URL(url).origin+'/robots.txt?extra',new URL(url).origin+'/xml'])
      rejected({...entry,url:other})
    for(const init of [{method:'POST',body:'{}'},{method:'HEAD'},{method:'get'},{method:'GET',body:''},
      {body:null},{method:null},{headers:{cookie:'private'}},{headers:{accept:'bad\nvalue'}},
      {timeoutMs:-1},{redirect:'follow'},null])rejected({...entry,init})
    rejected({...entry,key:key.replace('tenant','other')})
    rejected({...entry,url:new URL(url).origin+'/robots.txt',init:{method:'POST',body:'{}'}})
  }
  for(const entry of [accounts[0],accounts[4]])rejected({...entry,url:entry.url.split('?')[0]})
})

test('require a canonical board key, a supported region and a bounded integer serial',()=>{
  const entry=accounts[0]
  for(const serial of [undefined,null,true,'1',1n,NaN,Infinity,-1,0,1.5,201,Object(1)])
    rejected({...entry,serial})
  for(const key of [undefined,null,'','portal\ngreenhouse\nus\ntenant','board\ngreenhouse\ntenant',
    'board\ngreenhouse\n\ntenant','board\ngreenhouse\nuk\ntenant','board\nunknown\n\ntenant',
    entry.key+'\n',entry.key.toUpperCase(),entry.key.replaceAll('\n','\r\n')])rejected({...entry,key})
  for(const account of accounts.slice(2)){
    for(const region of ['eu','us','com'])rejected({...account,key:account.key.replace('\n\n','\n'+region+'\n')})
  }
  for(const board of ['', '../other','a..b','user@host','123','embed','tenant-','a'.repeat(65),'Tenant']){
    rejected({...entry,key:entry.key.replace('tenant',board),url:entry.url.replace('tenant',board)})
  }
  for(const account of [accounts[2],accounts[5],accounts[6]]){
    const board='sub.tenant'
    rejected({...account,key:account.key.replace('tenant',board),url:account.url.replace('tenant',board)})
  }
})

test('malformed inputs do not execute accessors or disclose source and request data',()=>{
  let visits=0
  function trap(){visits++;throw Error('private data')}
  const entry=accounts[0]
  const hostile=new Proxy(entry,{get:trap,getPrototypeOf:trap,ownKeys:trap,getOwnPropertyDescriptor:trap})
  for(const input of [null,undefined,[],Object.create(entry),hostile,{...entry,extra:1},
    {...entry,[Symbol()]:1},{...entry,init:{headers:hostile}},
    {...entry,init:Object.defineProperty({},'method',{get:trap})}])rejected(input)
  for(const name of Object.keys(entry)){
    rejected({...entry,[name]:hostile})
    rejected({...entry,[name]:{[Symbol.toPrimitive]:trap}})
    rejected(Object.defineProperty({...entry},name,{get:trap}))
  }
  assert.equal(visits,0)
})

// The registry asks ps for this process's start time to mark its new
// temporary directory. In sandboxes denying that one lookup, supply Node's
// own start time. All file locks and other process calls remain real.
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

// JazzHR asks for one set of maps before a source is active. Keep these
// outside inboxReply so an absent source never becomes a wildcard board.
function sharedMaps(rows){
  const entries=rows.filter(row=>row.ats==='jazzhr').map(row=>
    '<url><loc>'+row.careers_url+'/ID/Role?source=GS</loc>'+
    '<lastmod>2026-12-10T00:00:00+00:00</lastmod></url>').join('')
  const urls=['https://app.jazz.co/robots.txt',...Array.from({length:5},(_,i)=>
    'https://app.jazz.co/feeds/google/xml/'+i)]
  let next=0
  return {
    answer(url,init){
      if(next>=urls.length||url!==urls[next]||init.method!=='GET'||init.body!==undefined)
        throw Error('Unexpected shared request')
      const i=next++
      const text=i===0?'User-agent: *\nAllow: /\n':
        '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">'+(i===1?entries:'')+'</urlset>'
      return {status:200,headers:{'content-type':i===0?'text/plain':'text/xml'},body:Buffer.from(text)}
    },
    done:()=>next===urls.length
  }
}

test('one offline registry round reads two independent accounts on each of six systems',integration,async t=>{
  roundEnvironment(t)
  const {fakeClock}=await load('clock')
  const {runRound}=await load('round')
  const {registryBoardKey}=await load('read-list')
  const {readIndex}=await load('index-writer')
  const {buildBoardUrl}=await load('registry-seed/vendor/career-ops/lib/ats-board-url')
  const clock=fakeClock('2026-12-10T10:00:00Z')
  const tenants=new Map(),rows=[]
  for(const ats of ['greenhouse','jazzhr','join','workable','personio','breezy']){
    for(const suffix of ['alpine','lagoon']){
      const serial=rows.length+1
      const row={ats,board:'inbox-'+ats+'-'+suffix,name:'Example Observatory '+serial}
      if(ats==='greenhouse')row.region=suffix==='alpine'?'us':'eu'
      row.careers_url=buildBoardUrl(row)
      const key=registryBoardKey(row)
      assert.ok(key&&row.careers_url&&!tenants.has(key))
      tenants.set(key,{serial,row,methods:[]})
      rows.push(row)
    }
  }
  // The importer can construct a .com address, but the canonical Personio
  // reader has no such regional source.
  assert.equal(registryBoardKey({ats:'personio',board:'inbox-sample',region:'com'}),null)
  const shared=sharedMaps(rows),robots=new Set(),last=new Map(),posts=[]
  let unexpected=0
  function unavailable(){
    unexpected++
    throw Error('Unexpected offline request')
  }
  const transport=()=>unavailable()
  transport.forSource=(url,init,key)=>{
    const host=new URL(url).host,now=clock.now()
    if(last.has(host)&&now-last.get(host)<(host==='apply.workable.com'?2000:1000))unavailable()
    last.set(host,now)
    if(url.endsWith('/robots.txt')){
      if(robots.has(host))unavailable()
      robots.add(host)
    }else if(!robots.has(host))unavailable()
    try{
      if(key===undefined)return shared.answer(url,init)
      const tenant=tenants.get(key)
      const input={key,url,init,serial:tenant.serial}
      const reply=inboxReply(input)
      if(!url.endsWith('/robots.txt'))tenant.methods.push(init.method)
      if(init.method==='POST')posts.push(input)
      return reply
    }catch{
      unavailable()
    }
  }
  const dir=mkdtempSync(join(tmpdir(),'inbox-readings-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const stateDir=join(dir,'state'),outDir=join(dir,'out')
  const summary=await runRound({stateDir,outDir,rows,stopList:[],clock,transport,
    extraSystems:['jazzhr','personio','breezy'],userAgent:'inbox-rehearsal'})
  assert.equal(unexpected,0)
  assert.equal(shared.done(),true)
  assert.equal(summary.jazzhr_maps.usable,true)
  assert.equal(summary.jazzhr_maps.boards,2)
  assert.equal(summary.jazzhr_maps.system_left,false)
  assert.equal(robots.size,10)
  assert.equal(summary.read,12)
  assert.equal(summary.complete,12)
  assert.equal(summary.postings_received,12)
  assert.equal(summary.postings_with_card,12)

  const {sources}=JSON.parse(readFileSync(join(stateDir,'state.json')))
  const {cards}=readIndex(outDir)
  assert.equal(cards.length,12)
  assert.equal(new Set(cards.map(card=>card.id)).size,12)
  assert.equal(new Set(cards.map(card=>card.url)).size,12)
  for(const card of cards){
    const key=registryBoardKey(card.source)
    assert.ok(tenants.has(key))
    const {serial,row,methods}=tenants.get(key)
    tenants.delete(key)
    assert.deepEqual(methods,row.ats==='join'?['GET','POST']:['GET'])
    assert.equal(card.title,'Software Engineer '+serial)
    assert.equal(card.employer.name,row.name)
    assert.equal(card.listing.state,'listed')
    assert.match(card.locations.join(' '),/Madrid/)
    if(row.ats==='greenhouse')assert.ok(card.url===row.careers_url+'/jobs/'+card.source.posting_id)
    else assert.ok(additionalPosting(card,row.careers_url,row))
    const source=sources[key]
    assert.ok(source.last_reading_at&&source.last_reading_at===source.last_complete_reading_at)
    assert.ok(source.complete_ids.length===1&&source.complete_ids[0]===card.source.posting_id)
  }
  assert.equal(tenants.size,0)

  // Replay the real POST against the other board, including a reused serial.
  assert.equal(posts.length,2)
  const [first,other]=posts
  assert.ok(first.url===graphql&&other.url===graphql)
  rejected({...first,key:other.key,serial:other.serial})
  rejected({...first,key:other.key})
  rejected({...first,serial:other.serial})
  for(const change of [
    input=>input.operationName='Other',
    input=>input.query+=' ',
    input=>input.variables.input.paginationPage.page++,
    input=>input.variables.input.paginationPage.pageSize--,
    input=>input.variables.input.filters.extra=true
  ]){
    const input=JSON.parse(first.init.body)
    change(input)
    rejected({...first,init:{...first.init,body:JSON.stringify(input)}})
  }
})
