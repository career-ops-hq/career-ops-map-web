// Public, self-contained regression suite. No operator credentials, live
// requests, commercial catalog or real visitor input are required.
import test from 'node:test'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {readFileSync as read,writeFileSync,chmodSync,lstatSync,symlinkSync,mkdirSync,mkdtempSync,rmSync,readdirSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {JSDOM} from 'jsdom'
import {isResultsRequest,searchDimensions} from '../search-demand.mjs'
import {searchForm} from '../search-request.mjs'
import {encryptedCounters,usageCounters,privateSpool,validBlock,demandPrefix,checksum,weekOf} from '../map-insights.mjs'
import {prepareOwner,pinTarget,readerTarget,decode,download,summarize,makeReport,reportCSV,reportHTML,demoReport} from '../usage-report.mjs'

const params=obj=>new URLSearchParams(obj)
const terms={roles:['Wellness advisor'],employers:['Example Studio','Labs']}
const companies=new Map([['abc',{name:'Known Company'}]])
const places={place:id=>id==='17'?{country:'ES',name:'Madrid',lat:40,lon:-4}:null}
const classify=searchDimensions({terms,companies,places,countries:['ES','PT','US']})
function temp(t){
  const dir=mkdtempSync(join(tmpdir(),'map-unit-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  return dir
}
const monday='2026-12-14'
const zeroTime=()=>Date.parse(monday+'T00:00:00Z')
const repeat=(n,fn)=>{for(let i=0;i<n;i++)fn()}

test('count only explicit first-page results and leave background requests alone',()=>{
  const base={action:'results',q:'Example'}
  assert(isResultsRequest(params(base)))
  assert(isResultsRequest(params({action:'results',city:'17',offset:'0'})))
  for(const field of ['story','discover','insights','count','cities','job','compare','since','offset'])
    assert(!isResultsRequest(params({...base,[field]:'1'})))
  for(const value of ['q=test','action=results','action=results&q=+','action=results&q=a&action=results'])
    assert(!isResultsRequest(params(value)))
})

test('normalize professions, companies and places from trusted catalogs only',()=>{
  const entities=JSON.stringify([['org','abc'],['skill','SQL'],['role','Data engineer'],['city','17']])
  const data=classify(params({q:'ingeniero de datos',city:'17',country:'ES',org:'abc',employer:'untrusted',entities,remote:1}))
  assert.deepEqual(Object.fromEntries(data),{role:'Data engineer',employer:'Known Company',country:'ES',
    city:'Madrid · ES',skill:'SQL',mode:'remote',market:'Data engineer · ES'})
  assert.equal(data.length,7)
  const custom=Object.fromEntries(classify(params({q:'Wellness advisor',employer:'example studio',exact:'1',from:'PT'})))
  assert.equal(custom.employer,'Example Studio')
  assert.equal(custom.mode,'remote')
  assert.equal(custom.market,'Wellness advisor · PT')
  const mixed=classify(params({country:'ES',q:'Nurse',entities:'[["country","US"],["mode","hybrid"]]'}))
  assert(!mixed.some(([axis])=>axis==='market'))
  assert.equal(Object.fromEntries(mixed).mode,'hybrid')
  for(const value of ['PM','mail@example.org','12.345 / 54.123','<b>example</b>','https://example.net','Some name 237']){
    const entities=JSON.stringify(['skill','company','role','country','org','city'].map(k=>[k,value]))
    const labels=classify(params({q:value,employer:value,exact:'1',city:value,entities}))
    assert.deepEqual(Object.fromEntries(labels),{mode:'any',coverage:'other'})
    assert(!JSON.stringify(labels).includes(value))
  }
})

test('no singleton reaches a destination, even when crossing weeks, failures or overlapping flushes',async()=>{
  let now=Date.parse('2026-12-13T23:59:59Z')
  const blocks=[]
  const counters=usageCounters({interval:0,now:()=>now,emit:async block=>blocks.push(block)})
  const sample=(n,city)=>counters.observe([['city',city],['role','Teacher']],n,80)
  repeat(4,()=>sample(2,'First · US'))
  repeat(4,()=>sample(0,'First · US'))
  counters.observe([],NaN,135)
  await counters.flush()
  assert.equal(blocks.length,0)
  now+=1000
  assert.equal(weekOf(now),monday)
  repeat(4,()=>sample(2,'Second · US'))
  sample(0,'Only once · US')
  await counters.flush()
  assert.equal(blocks.length,0)
  sample(1,'Second · US')
  await Promise.all([counters.flush(),counters.flush()])
  assert.equal(blocks.length,1)
  assert(validBlock(blocks[0]))
  assert.equal(blocks[0].week,monday)
  for(const row of blocks[0].rows)assert.deepEqual(row.slice(-2),[5,0])
  repeat(4,()=>sample(0,'Second · US'))
  await counters.flush()
  assert.equal(blocks.length,2)
  assert(!blocks[1].rows.some(([axis])=>axis==='city'))
  assert(!JSON.stringify(blocks).match(/Only once|First/))
  repeat(12,()=>sample(0,'Second · US'))
  now+=7*86400000
  sample(1,'Third · US')
  await counters.flush()
  assert.equal(blocks[2].week,monday)
  assert.deepEqual(blocks[2].rows.find(r=>r[0]==='total'),['total','all',0,10])
  assert.deepEqual(blocks[2].rows.find(r=>r[0]==='city'),['city','Second · US',0,15])
})

test('a long tail cannot starve the totals or overflow the counter table',async()=>{
  const blocks=[]
  const counters=usageCounters({interval:0,emit:block=>blocks.push(block),limit:8,now:zeroTime})
  for(let i=0;i<1000;i++)counters.observe([['employer','Employer '+i]],10,1)
  await counters.flush()
  assert.equal(blocks.length,1)
  assert.deepEqual(blocks[0].rows,[['latency','<100',1000,0],['total','all',1000,0]])
  for(const row of [['total','all',4,0],['role','Private',0,0],['country','US',5,-5],['visitor','id',5,0]])
    assert(!validBlock({version:2,week:monday,rows:[row]}))
})

test('bounded form POST, exact origin, escaped query and unexpected bodies',async()=>{
  const site='https://example.org'
  const form=(headers={},chunks=['q=SQL%26','C%23'])=>searchForm({
    headers:{origin:site,'content-type':'application/x-www-form-urlencoded;charset=UTF-8',...headers},
    async *[Symbol.asyncIterator](){yield* chunks}
  },site)
  assert.equal((await form()).params.get('q'),'SQL&C#')
  assert.equal((await form({origin:'https://other.example'})).status,403)
  assert.equal((await form({'content-encoding':'gzip'})).status,415)
  assert.equal((await form({'content-length':'16385'})).status,413)
  assert.equal((await form({},['a'.repeat(16000),'b'.repeat(400)])).status,413)
})

test('only the owner can read a sealed group, replay is harmless and corruption is rejected',async t=>{
  const owner=prepareOwner(temp(t)),another=prepareOwner(temp(t))
  const {recipient,key,local}=owner
  assert.equal(prepareOwner(owner.base).recipient,recipient)
  assert.equal(encryptedCounters({recipient}),null)
  assert.equal(encryptedCounters({recipient,storage:'blob'}),null)
  assert.equal(encryptedCounters({recipient:'invalid',directory:local}),null)
  const counter=encryptedCounters({recipient,directory:local,now:zeroTime,interval:0})
  repeat(5,()=>counter.observe(classify(params({q:'Nurse',city:17})),2,120))
  await counter.flush()
  const file=join(local,monday+'.ndjson')
  const line=read(file,'utf8').trim()
  assert.equal(lstatSync(file).mode&0o777,0o600)
  assert.doesNotMatch(line,/Nurse|Madrid|2026-12|mail@/)
  const {jwe}=JSON.parse(line)
  assert.equal(jwe.split('.').length,5)
  await assert.rejects(decode(line,another.key),/Unreadable/)
  await assert.rejects(decode(JSON.stringify({version:2,rows:[]}),key),/Unreadable/)
  const bad=jwe.split('.')
  bad[3]=(bad[3][0]==='x'?'y':'x')+bad[3].slice(1)
  await assert.rejects(decode(JSON.stringify({mapDemandSealed:2,jwe:bad.join('.')}),key),/Unreadable/)
  const data=await summarize([line,line],key,'local')
  assert.equal(data.weeks.length,1)
  assert.deepEqual(data.weeks[0].rows.find(r=>r[0]==='role'),['role','Nurse',5,0])
  const result=await makeReport(owner,'local')
  assert.deepEqual(result.data,data)
  for(const name of ['html','csv','json'])assert.equal(lstatSync(result[name]).mode&0o777,0o600)
  assert.equal((await makeReport(owner,'production')).data.weeks.length,0)
  const before=read(result.html)
  writeFileSync(file,'incomplete')
  await assert.rejects(makeReport(owner,'local'),/Unreadable/)
  assert.deepEqual(read(result.html),before)
})

test('a missing key in an existing archive is never silently replaced',t=>{
  const owner=prepareOwner(temp(t))
  rmSync(join(owner.base,'map-owner.pem'))
  assert.throws(()=>prepareOwner(owner.base),/Restore the original/)
  assert(!readdirSync(owner.base).includes('map-owner.pem'))
})

test('the archive is private, not in Git, and does not follow replaced files',async t=>{
  const dir=temp(t),git=temp(t)
  mkdirSync(join(git,'.git'))
  assert.throws(()=>prepareOwner(git),/outside/)
  assert.deepEqual(readdirSync(git),['.git'])
  chmodSync(dir,0o755)
  assert.throws(()=>prepareOwner(dir),/owner-only/)
  chmodSync(dir,0o700)
  const owner=prepareOwner(dir)
  const key=join(dir,'map-owner.pem')
  chmodSync(key,0o644)
  assert.throws(()=>prepareOwner(dir),/owner-only/)
  chmodSync(key,0o600)
  const target=join(dir,'untouched')
  writeFileSync(target,'do not replace',{mode:0o600})
  symlinkSync(target,join(owner.local,monday+'.ndjson'))
  await assert.rejects(privateSpool(owner.local)('sealed',monday))
  symlinkSync(target,join(dir,'production.map-report.html'))
  await assert.rejects(makeReport(owner,'production'))
  assert.equal(read(target,'utf8'),'do not replace')
})

test('when the platform hides configuration, sync needs the reviewed local target and the same key',t=>{
  const owner=prepareOwner(temp(t)),other=prepareOwner(temp(t))
  const config='MAP_DEMAND_STORAGE=blob\nMAP_DEMAND_PUBLIC_KEY='+owner.recipient+'\n'
  const check=(env={},key=owner.recipient,project='site',scope='org')=>
    readerTarget(owner.base,key,project,scope,{BLOB_READ_WRITE_TOKEN:'fixture',...env})
  assert.equal(check({MAP_DEMAND_PUBLIC_KEY:owner.recipient,MAP_DEMAND_STORAGE:'blob'}),'live')
  assert.throws(()=>check(),/do not match/)
  assert.throws(()=>pinTarget(other,'site','org',config),/do not match/)
  assert.throws(()=>pinTarget(owner,'site','org',config+'EXTRA=1'),/do not match/)
  pinTarget(owner,'site','org',config)
  assert.equal(check(),'pinned')
  assert.equal(check({MAP_DEMAND_STORAGE:'',MAP_DEMAND_PUBLIC_KEY:''}),'pinned')
  assert.throws(()=>check({},other.recipient),/do not match/)
  assert.throws(()=>check({},owner.recipient,'other'),/do not match/)
  assert.throws(()=>check({},owner.recipient,'site','elsewhere'),/do not match/)
  for(const env of [{MAP_DEMAND_PUBLIC_KEY:other.recipient},{MAP_DEMAND_STORAGE:'file'},{BLOB_READ_WRITE_TOKEN:''}])
    assert.throws(()=>check(env),/do not match/)
  const pin=join(owner.base,'production-target.json')
  assert.equal(lstatSync(pin).mode&0o777,0o600)
  assert(!read(pin,'utf8').includes(owner.recipient))
})

test('a private store sync handles pages, checksums and re-runs without mixing owners',async t=>{
  const {production,recipient}=prepareOwner(temp(t))
  const prefix=demandPrefix(recipient),contents=['first','second']
  const blobs=contents.map(value=>({pathname:prefix+monday+'/'+checksum(value)+'.jwe',size:value.length}))
  let reads=0
  const store={
    async list({prefix:requested,cursor}){
      assert.equal(requested,prefix)
      return cursor?{blobs:blobs.slice(1),hasMore:false}:{blobs:blobs.slice(0,1),hasMore:true,cursor:'2'}
    },
    async get(path,{access}){
      reads++
      assert.equal(access,'private')
      return {statusCode:200,stream:new Response(contents[blobs.findIndex(b=>b.pathname===path)]).body}
    }
  }
  assert.equal(await download(production,recipient,store),2)
  assert.equal(await download(production,recipient,store),0)
  assert.equal(reads,2)
  contents[1]='broken'
  await assert.rejects(download(temp(t),recipient,store),/checksum/)
})
test('GPC, DNT and an explicit exclusion keep the results marker off without extra requests',async t=>{
  const scripts=['usage','links','data'].map(f=>read('public/'+f+'.js','utf8')).join('\n;\n')
  for(const signal of ['enabled','optOut','host','gpc','dnt','blockedStorage','tabOnly']){
    const browser=new JSDOM('<p id="searchPrivacy"></p><p id="method"></p>',{url:'https://test.invalid/map',runScripts:'outside-only'})
    const w=browser.window,requests=[]
    t.after(()=>w.close())
    if(signal==='gpc')Object.defineProperty(w.navigator,'globalPrivacyControl',{value:true})
    if(signal==='dnt')Object.defineProperty(w.navigator,'doNotTrack',{value:'1'})
    if(signal==='host')w.careerOpsMapAnalytics=false
    if(signal==='blockedStorage'||signal==='tabOnly')Object.defineProperty(w,'localStorage',{get(){throw Error('disabled')}})
    w.fetch=async (url,options)=>{
      requests.push({url,options})
      return Response.json({matches:5})
    }
    const api=w.eval(scripts+'\n;({mapData,readJSON,searchCounts})')
    api.searchCounts.preferenceUI(w.document.getElementById('method'))
    const explanations=w.document.querySelectorAll('.countsInfo a')
    assert.equal(explanations.length,2)
    for(const link of explanations){
      assert.equal(link.href,'https://github.com/career-ops-hq/career-ops-map-web/blob/main/README.md#privacy-and-data')
      assert(link.relList.contains('noreferrer'))
    }
    const included=signal==='enabled'||signal==='tabOnly'
    const box=w.document.querySelector('#method input')
    if(signal==='optOut'||signal==='blockedStorage')box.click()
    assert.equal(w.document.querySelector('#searchPrivacy input').checked,!included)
    if(signal==='optOut')assert.equal(w.localStorage.getItem('career-ops.map.excludeSearches'),'yes')
    const q='<C#> & 100% Madrid'
    await api.mapData({q},null,true)
    await api.mapData({q},null,true)
    await api.mapData({q:'another'})
    await api.readJSON('/api/places?q=London')
    assert.deepEqual(requests.map(r=>r.url),['/api/map','/api/map','/api/places'])
    for(const {options} of requests){
      assert.equal(options.method,'POST')
      assert.equal(options.credentials,'omit')
      assert.equal(options.cache,'no-store')
    }
    const query=new URLSearchParams(requests[0].options.body)
    assert.equal(query.get('q'),q)
    assert.equal(query.has('action'),included)
    assert(requests.slice(1).every(r=>!r.options.body.includes('action=')))
  }
})

test('offline dashboard filters weeks and dimensions without executing names or spreadsheet formulas',t=>{
  const sample=demoReport()
  const untrusted='</script><script>window.injected=true</script>'
  sample.weeks[0].rows.push(['employer',untrusted,10,5],['employer','=2+2',10,5])
  const html=reportHTML(sample)
  assert(!html.includes(untrusted))
  assert.match(reportCSV(sample),/"'=2\+2"/)
  const code=html.match(/<script>([\s\S]+?)<\/script>/)[1]
  assert(html.includes('sha256-'+createHash('sha256').update(code).digest('base64')))
  assert(html.includes("default-src 'none'")&&html.includes("connect-src 'none'"))
  const browser=new JSDOM(html,{runScripts:'dangerously'})
  t.after(()=>browser.window.close())
  const {document}=browser.window
  const get=id=>document.getElementById(id)
  assert(!browser.window.injected)
  assert.match(get('badge').textContent,/ficticios/)
  get('axis').value='employer'
  get('axis').onchange()
  assert(get('results').textContent.includes(untrusted))
  get('period').value=monday
  get('period').onchange()
  assert(!get('results').textContent.includes(untrusted))
  get('filter').value='nothing'
  get('filter').oninput()
  assert(!get('empty').hidden)
  get('axis').value='country'
  get('axis').onchange()
  assert(get('results').textContent.includes('España'))
  assert(get('empty').hidden)
})
