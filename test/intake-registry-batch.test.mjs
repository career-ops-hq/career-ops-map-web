import {after,beforeEach,test} from 'node:test'
import assert from 'node:assert/strict'
import {registerHooks} from 'node:module'
import {join} from 'node:path'
import {fileURLToPath,pathToFileURL} from 'node:url'
import {prepareRegistryBatch} from '../intake/registry-batch.mjs'
import {prepareRegistryReview} from '../intake/registry-review.mjs'
import {operatorReferral} from '../intake/operator-referral.mjs'
import {boardProposals} from '../intake/board-proposals.mjs'

// Keep both real review stages. Only the six external registry exports
// resolve to this in-memory fixture, with no checkout or files to create.
const registryRoot=fileURLToPath(new URL('../.qa/synthetic%20batch%20%23/',import.meta.url))
const paths=new Set([
  'intake/address.mjs','catalog/read-list.mjs','catalog/registry-seed/candidates.mjs',
  'catalog/registry-seed/identity.mjs',
  'catalog/registry-seed/vendor/career-ops/seeds/employers-validate.mjs',
  'catalog/registry-seed/vendor/career-ops/seeds/employers-inbox.mjs'
].map(path=>pathToFileURL(join(registryRoot,path)).href))
const parents=new Set(['registry-review','board-proposals'].map(name=>new URL('../intake/'+name+'.mjs',import.meta.url).href))
const hooks=registerHooks({resolve(name,context,next){
  if(parents.has(context.parentURL)&&paths.has(name))return {url:import.meta.url,shortCircuit:true}
  return next(name,context)
}})
after(()=>hooks.deregister())

const day='2024-02-29'
const submit=(entries,extra={})=>prepareRegistryBatch({registryRoot,day,entries,...extra})
const boardURL=board=>'https://jobs.ashbyhq.com/'+board
const boardKey=(board,ats='ashby',region='')=>['board',ats,region,board.toLowerCase()].join('\n')
const workday={key:'board\nworkday\nwd3\nsynthetic',url:'https://synthetic.wd3.myworkdayjobs.com/External'}
const icims={key:'board\nicims\n\nsynthetici',url:'https://careers-synthetici.icims.com/jobs/search'}
const rippling={key:'board\nrippling\n\nsyntheticr',url:'https://ats.rippling.com/SyntheticR/jobs'}
const publicSource={origin:'public',evidence:'https://example.com/careers/'}
const inboxSource='buzón web o CLI de career-ops'
function entry(i){
  const board='Synthetic'+String(i).padStart(3,'0')
  return {key:boardKey(board),url:boardURL(board),name:'Órbita & Co. '+i,origin:'inbox'}
}
const mixed=count=>Array.from({length:count},(_,i)=>i%2?{...entry(i),...publicSource}:entry(i))

let fixture
beforeEach(()=>{
  fixture={reads:[],groups:[],verified:[],aliases:new Map(),adjust:batch=>batch,onKey:()=>{}}
})
export const loadAggregatorDomains=()=>new Set()
export const identityOf=({board})=>fixture.aliases.get(board)??'opaque:'+board.toLowerCase()
function coordinates(url){
  if(url===workday.url)return {ats:'workday',region:'wd3',board:'synthetic',site:'External'}
  if(url===icims.url)return {ats:'icims',board:'synthetici'}
  if(url===rippling.url)return {ats:'rippling',board:'SyntheticR'}
  if(/^https:\/\/jobs\.ashbyhq\.com\/Synthetic\d{3}$/i.test(url))
    return {ats:'ashby',board:url.slice(boardURL('').length)}
}
export function readAddress(url){
  fixture.reads.push(url)
  const coords=coordinates(url)
  if(!coords)return {ok:false,reason:'unknown'}
  return {ok:true,url,coords,identity:identityOf(coords)}
}
export function importCandidates(csv){
  const lines=csv.split('\n')
  assert.equal(lines.shift(),'url')
  assert.equal(lines.pop(),'')
  const candidates=lines.map(line=>{
    const coords=coordinates(JSON.parse(line))
    assert.ok(coords)
    return {...coords,name:'Ignored derived name'}
  }).reverse()
  if(candidates.length>1)fixture.groups.push(candidates.length)
  return fixture.adjust({candidates,rejected:[]})
}
export function inboxCareersUrl({ats,region,board,site}){
  if(ats==='workday')return 'https://'+board+'.'+region+'.myworkdayjobs.com/'+site
  if(ats==='icims')return 'https://careers-'+board+'.icims.com/jobs/search'
  if(ats==='rippling')return 'https://ats.rippling.com/'+board+'/jobs'
  if(ats==='ashby')return boardURL(board)
}
export function registryBoardKey(row){
  const {careers_url,board,ats,region}=row
  assert.equal(careers_url,inboxCareersUrl(row))
  fixture.verified.push(board)
  fixture.onKey(board)
  return boardKey(board,ats,region)
}

function denied(promise,name){
  return assert.rejects(promise,error=>{
    if(name)assert.equal(error.name,name)
    assert.match(error.toString(),/^(TypeError: Invalid registry batch input|Error: Unable to prepare registry batch|AbortError: Registry batch cancelled)$/)
    assert.equal(error.stack,error.toString())
    assert.equal(error.cause,undefined)
    assert.deepEqual(Object.keys(error),[])
    return true
  })
}

// A referral is a proposal to the registry, not a local collection turn.
function operator(){
  const rows=mixed(8).map((value,rank)=>({...value,rank}))
  rows.push({...workday,origin:'inbox',name:'',rank:9})
  const input={day,base:'a'.repeat(64),revision:'b'.repeat(64),entries:rows,limit:8,maxPerProvider:2}
  const reserved=[],stop={attempted:[rows[0].key],stoppedOrigins:[],stoppedProviders:[]}
  const policy={assertCurrent(){},snapshot:{systems:['ashby','workday']},async audit(urls,signal){
    const audit=await boardProposals({registryRoot,urls,signal})
    for(const row of audit.boards)row.status=row.url===rows[2].url?'retired':'candidate'
    return audit
  }}
  const ledger={status:()=>reserved[0],known:entry=>entry.key===rows[1].key,
    reserve(delivery,digest){reserved.push({delivery,digest})}}
  const existing=()=>({version:'b'.repeat(64),present:[rows[4].key]})
  return {options:{registryRoot,input,policy,ledger,existing,journal:{history:()=>stop}},reserved,stop}
}

test('a joint registry referral respects predecessor holds and releases bytes just once',async()=>{
  const {options,reserved}=operator()
  const preview=await operatorReferral(options)
  assert.equal(preview.state,'planned')
  assert.deepEqual(preview.summary,{day,known:3,paused:0,review:1,selected:3,deferred:2})
  assert.deepEqual(preview.entries.map(e=>e.key),[entry(6).key,workday.key,entry(3).key])
  assert.equal(preview.batch,undefined)
  assert.equal(reserved.length,0)
  const request={...options,approval:preview.digest}
  const response=await operatorReferral(request)
  assert.equal(response.state,'reserved')
  assert.equal(response.batch.count,3)
  assert(response.batch.inbox.includes(workday.url+'\t\t'+inboxSource+'\n'))
  assert.equal(reserved.length,1)
  await assert.rejects(operatorReferral(request))
  assert.equal(reserved.length,1)
})

test('manual concerns survive a joint audit without hiding stronger holds',async()=>{
  const {options,stop,reserved}=operator()
  options.input.manual=[workday.key,options.input.entries[0].key,options.input.entries[6].key]
  stop.stoppedProviders.push('workday')
  const {summary,digest}=await operatorReferral(options)
  assert.deepEqual(summary,{day,known:3,paused:1,review:2,selected:2,deferred:1})
  for(const manual of [[],[workday.key,workday.key],[entry(44).key],null,'confidential']){
    options.input.manual=manual
    await assert.rejects(operatorReferral({...options,approval:digest}),/referral unavailable/)
    if(manual?.length!==0)await assert.rejects(operatorReferral(options),/referral unavailable/)
  }
  assert.equal(reserved.length,0)
})

test('a newly paused provider, changed limits or new core revision prevents a handoff',async()=>{
  for(const change of [
    ({stop})=>stop.stoppedProviders.push('workday'),
    ({stop})=>stop.stoppedOrigins.push(new URL(workday.url).origin),
    ({options})=>{options.input.limit=7},
    ({options})=>{options.input.revision='c'.repeat(64)},
    ({options})=>{options.input.entries[6].rank=100},
    ({options})=>{options.input.entries[0].name='Changed'},
    ({options})=>{options.input.manual=[workday.key]},
    ({stop})=>{fixture.onKey=()=>stop.attempted.push(workday.key)}
  ]){
    const context=operator()
    const {digest}=await operatorReferral(context.options)
    change(context)
    await assert.rejects(operatorReferral({...context.options,approval:digest}),/referral unavailable/)
    assert.equal(context.reserved.length,0)
    fixture.onKey=()=>{}
  }
})

test('a held or cancelled selection never spends a delivery slot',async()=>{
  const {options,reserved,stop}=operator()
  stop.stoppedProviders.push('workday','ashby')
  const result=await operatorReferral(options)
  assert.equal(result.state,'empty')
  assert.equal(result.summary.paused,6)
  assert.equal(result.digest,undefined)
  await assert.rejects(operatorReferral({...options,approval:'f'.repeat(64)}))
  await assert.rejects(operatorReferral({...options,signal:AbortSignal.abort('hidden')}),{name:'AbortError'})
  assert.equal(reserved.length,0)
})

test('one entry preserves the original name and only its exact source, including the final LF',async()=>{
  const inbox=Object.freeze(entry(0)),web={...entry(1),...publicSource}
  const a=inbox.url+'\tÓrbita & Co. 0\tbuzón web o CLI de career-ops\n'
  const b=web.url+'\tÓrbita & Co. 1\thttps://example.com/careers/\n'
  assert.deepEqual(await submit(Object.freeze([inbox])),{day,count:1,inbox:a,public:''})
  assert.deepEqual(await submit([web]),{day,count:1,inbox:'',public:b})
  assert.deepEqual(await submit([web,inbox]),{day,count:2,inbox:a,public:b})
})

test('empty names stay empty in both TSVs while Workday completes the same joint review',async()=>{
  const inbox=Object.freeze({...workday,origin:'inbox',name:''})
  const web=Object.freeze({...entry(1),...publicSource,name:''})
  assert.deepEqual(await submit([inbox,web]),{
    day,count:2,inbox:inbox.url+'\t\t'+inboxSource+'\n',public:web.url+'\t\t'+web.evidence+'\n'
  })
  assert.deepEqual(fixture.reads,[web.url,inbox.url])
  assert.deepEqual(fixture.groups,[2])
  assert.deepEqual(fixture.verified.toSorted(),['Synthetic001','synthetic'])
  const other={...workday,...publicSource,name:''}
  assert.deepEqual(await submit([other]),{day,count:1,inbox:'',public:other.url+'\t\t'+other.evidence+'\n'})
})

test('an empty name never waives the exact Workday key or URL round trip',async()=>{
  const row={...workday,origin:'inbox',name:''}
  await denied(submit([{...row,key:row.key.replace('wd3','wd5')}]),'Error')
  fixture.adjust=batch=>{
    if(batch.candidates.length===2)batch.candidates.find(c=>c.ats==='workday').site='Other'
    return batch
  }
  await denied(submit([entry(0),row]),'Error')
  assert.deepEqual(fixture.groups,[2])
  assert.equal(fixture.verified.filter(board=>board==='synthetic').length,2)
})

test('iCIMS and Rippling veto the entire batch even if the registry can reconstruct them',async()=>{
  const boards=[icims,rippling]
  assert.deepEqual(await prepareRegistryReview({registryRoot,day,boards}),{files:[],accepted:boards,review:[]})
  fixture.reads=[]
  for(const board of boards){
    const inbox={...board,origin:'inbox',name:'Synthetic'}
    const web={...board,...publicSource,name:''}
    const system=board.key.split('\n')[1]
    await denied(submit([...mixed(30),inbox]),'TypeError')
    await denied(submit([web,...mixed(30)]),'TypeError')
    await denied(submit([{...inbox,key:board.key.replace(system,system.toUpperCase())}]),'TypeError')
  }
  assert.deepEqual(fixture.reads,[])
})

test('a different claimed provider cannot relabel an excluded board',async()=>{
  for(const board of [icims,rippling]){
    const key=boardKey(board.key.split('\n')[3])
    await denied(submit([entry(0),{...board,key,...publicSource,name:''}]),'Error')
  }
  assert.ok(fixture.verified.includes('synthetici')&&fixture.verified.includes('SyntheticR'))
})

test('key order is independent of URL case, shared names and repeated public references',async()=>{
  const name='Órbita, I+D & Co.'
  const first={...entry(0),url:entry(0).url.toLowerCase(),name,...publicSource}
  const second={...entry(1),name,...publicSource}
  assert.ok(first.url>second.url&&first.key<second.key)
  const line=row=>row.url+'\t'+name+'\t'+publicSource.evidence+'\n'
  const expected={day,count:2,inbox:'',public:line(first)+line(second)}
  assert.deepEqual(await submit([second,first]),expected)
  assert.deepEqual(await submit([first,second]),expected)
})

test('both origins share the 200 limit and the same deterministic groups of at most 30',async()=>{
  for(const count of [29,30,31,60,61,199,200]){
    const rows=mixed(count)
    if(count===200)rows[count-1]={...workday,...publicSource,name:''}
    const inbox=rows.filter(r=>r.origin==='inbox').map(r=>[r.url,r.name,inboxSource].join('\t')+'\n').join('')
    const web=rows.filter(r=>r.origin==='public').map(r=>[r.url,r.name,r.evidence].join('\t')+'\n').join('')
    const groups=Array(Math.floor(count/30)).fill(30)
    if(count%30>1)groups.push(count%30)
    for(const input of [rows,rows.toReversed()]){
      fixture.groups=[]
      fixture.verified=[]
      assert.deepEqual(await submit(Object.freeze(input)),{day,count,inbox,public:web})
      assert.deepEqual(fixture.groups,groups)
      assert.equal(new Set(fixture.verified).size,count)
    }
  }
})

test('malformed requests, sparse arrays, 0 and 201 entries fail before the registry',async()=>{
  for(const entries of [undefined,{},[],mixed(201),new Array(1),[null],[{}],[Object.create(entry(1))],
    [{...workday,origin:'public',name:''}],[{...workday,origin:'inbox',name:'',evidence:publicSource.evidence}],
    [{...entry(0),origin:'unknown'}],[{...entry(0),evidence:undefined}],[{...entry(0),evidence:publicSource.evidence}],
    [{...entry(0),origin:'public'}],[{...entry(0),extra:'private'}]]){
    await denied(submit(entries),'TypeError')
  }
  await denied(prepareRegistryBatch())
  for(const extra of [{day:'2025-02-29'},{day:'2026-01-01\n'},{registryRoot:' '},{signal:{}}])
    await denied(submit([entry(0)],extra))
  assert.deepEqual(fixture.reads,[])
})

test('neither an accessor nor a proxy supplies a request field, a row or a signal',async()=>{
  let touched=0
  const get=()=>{touched++;throw Error('private accessor')}
  for(const key of ['registryRoot','entries','day','signal',Symbol('other')]){
    const input={registryRoot,day,entries:[entry(1)]}
    await denied(prepareRegistryBatch(Object.defineProperty(input,key,{get})))
  }
  for(const key of ['key','url','name','origin','evidence','extra']){
    const row={...entry(0),...publicSource}
    await denied(submit([Object.defineProperty(row,key,{get})]))
  }
  await denied(submit(Object.defineProperty([entry(1)],0,{get})))
  await denied(submit([new Proxy(entry(1),{get,ownKeys:get})]))
  const signal=Object.defineProperty(new AbortController().signal,'aborted',{get})
  await denied(submit([entry(0)],{signal}))
  assert.equal(touched,0)
  assert.deepEqual(fixture.reads,[])
})

test('names must be representable single cells, never formulas, contacts or controls',async()=>{
  await denied(submit([{...workday,origin:'inbox'}]),'TypeError')
  for(const name of [undefined,null,false,42,Object(''),'  ','\u00a0','\ud800','a\tb','a\nb','a\rb','x\0','x\x7f','x\u0085',
    'a\u2028b','a\u2029b','a\u202eb','\u200b','\ufeff=1','\u200b+1','\u00a0@x','  -42','＋x','＝1',
    '=1','+1','@x','-1','"=1"','test@example.org','/private/path']){
    await denied(submit([{...entry(0),name}]),'TypeError')
  }
  assert.deepEqual(fixture.reads,[])
})

test('only exact public HTTPS references can enter the public column',async()=>{
  const base='https://example.com/'
  for(const evidence of [undefined,null,{},'','private','https://','/private/tmp','http://example.com/',
    'https://user:pass@example.com/','https://@example.com/','https://EXAMPLE.com/','https://example.com./',
    'https://example.com:443/','https://example.com:444/','https://localhost/','https://host.local/',
    'https://host.internal/','https://service.home.arpa/','https://127.0.0.1/','https://[::1]/',
    ' '+base,base+' ',...['?','#','?key=private','#hidden','a/../jobs','a\\jobs','//private','jobs\t',
      'a\nb','%00','%0D','%7F','%E2%80%AE','%2540','%2F','%3F','%23','%','a@b.test','a%40b.test',
      'users/private','%6cogin/abc','careers/token/abc','internal/abc','private/abc','jobs;id=1'
    ].map(path=>base+path)]){
    await denied(submit([{...entry(0),origin:'public',evidence}]),'TypeError')
  }
  assert.deepEqual(fixture.reads,[])
  const evidence=base+'es/selecci%C3%B3n/'
  assert.equal((await submit([{...entry(0),origin:'public',evidence}])).public,
    entry(0).url+'\t'+entry(0).name+'\t'+evidence+'\n')
})

test('a canonical spelling alone cannot make internal paths or encoded controls public',async()=>{
  for(const url of ['https://tenant.home.arpa/jobs','https://intranet.example/jobs',
    'https://example.com/hidden%C2%85','https://example.com/jobs/%E2%80%AE',
    'https://example.com/private/jobs','https://example.com/login.html']){
    await denied(submit([{...entry(0),url}]),'TypeError')
    await denied(submit([{...entry(0),origin:'public',evidence:url}]),'TypeError')
  }
  assert.deepEqual(fixture.reads,[])
})

test('a late duplicate or conflicting claim invalidates both origins before partitioning',async()=>{
  const rows=mixed(60),first=rows[0],last=entry(60)
  for(const conflict of [first,{...first,...publicSource},{...first,name:'Other'},
    {...last,key:first.key},{...last,url:first.url,...publicSource}]){
    await denied(submit([...rows,conflict]))
    await denied(submit([conflict,...rows.toReversed()]))
  }
  assert.deepEqual(fixture.reads,[])
})

test('two individually accepted groups cannot claim one opaque identity across origins',async()=>{
  const rows=mixed(32)
  fixture.aliases.set('Synthetic000','shared')
  fixture.aliases.set('Synthetic031','shared')
  assert.equal((await submit(rows.slice(0,30))).count,30)
  assert.equal((await submit(rows.slice(30))).count,2)
  for(const input of [rows,rows.toReversed()]){
    fixture.verified=[]
    await denied(submit(input),'Error')
    assert.equal(fixture.verified.length,32)
  }
})

test('neither a different key nor a noncanonical, rejected or respelled board is substituted',async()=>{
  const row=entry(1)
  for(const key of [entry(2).key,row.key.toUpperCase(),row.key.replace('ashby','lever'),'incomplete']){
    await denied(submit([entry(0),{...row,key}]))
  }
  for(const url of [boardURL('Unknown'),row.url+'/',row.url+'/posting',row.url+'?',row.url+'#private',
    row.url.replace('https:','http:'),row.url.replace('jobs.','u:p@jobs.')]){
    await denied(submit([entry(0),{...row,url}]))
  }
  fixture.adjust=batch=>{
    if(batch.candidates.length===2)batch.candidates[0].board=batch.candidates[0].board.toLowerCase()
    return batch
  }
  await denied(submit(mixed(2)))
})

test('a rejection or exception in group two discards group one and stops before group three',async()=>{
  const rows=mixed(61)
  for(const mode of ['reject','throw']){
    fixture.groups=[]
    fixture.verified=[]
    fixture.adjust=batch=>{
      if(batch.candidates.length===30&&fixture.groups.length===2){
        if(mode==='throw')throw Error('private importer details '+registryRoot+rows[0].name)
        batch.candidates.pop()
        batch.rejected.push({reason:'private rejection '+rows[1].evidence})
      }
      return batch
    }
    await denied(submit(rows),'Error')
    assert.deepEqual(fixture.groups,[30,30])
    assert.equal(fixture.verified.includes('Synthetic060'),false)
    assert.equal(fixture.verified.includes('Synthetic000'),true)
  }
})

test('preflight, between-group and final-key aborts reveal neither results nor reasons',async()=>{
  const reason=Error('private reason '+registryRoot)
  await denied(submit(mixed(31),{signal:AbortSignal.abort(reason)}),'AbortError')
  assert.deepEqual(fixture.reads,[])
  for(const stop of [1,30,31]){
    const controller=new AbortController()
    fixture.verified=[]
    fixture.onKey=()=>{
      if(fixture.verified.length!==stop)return
      if(stop===30)setImmediate(()=>controller.abort(reason))
      else controller.abort(reason)
    }
    await denied(submit(mixed(31),{signal:controller.signal}),'AbortError')
    assert.equal(fixture.verified.length,stop)
  }
})

test('changes to the live request during review cannot silently replace an approved list',async()=>{
  let touched=0
  for(const change of [
    input=>input.entries=input.entries.slice(),
    input=>input.entries[0]={...input.entries[0]},
    input=>input.entries.reverse(),
    input=>input.entries[1].name='Changed',
    input=>input.entries[1].evidence='https://other.example/',
    input=>input.entries[1].origin='inbox',
    input=>input.day='2026-01-01',
    input=>input.registryRoot='elsewhere',
    input=>input.signal=new AbortController().signal,
    input=>Object.defineProperty(input.entries[0],'name',{get(){touched++;return 'Changed'}})
  ]){
    const input={registryRoot,day,entries:mixed(31)}
    fixture.verified=[]
    fixture.onKey=()=>{if(fixture.verified.length===30)change(input)}
    await denied(prepareRegistryBatch(input),'Error')
    assert.equal(fixture.verified.length,30)
  }
  assert.equal(touched,0)
})

test('the last global identity check still observes cancellation and a replaced request',async()=>{
  for(const cancel of [false,true]){
    const controller=new AbortController()
    const input={registryRoot,day,entries:mixed(31),signal:controller.signal}
    fixture.reads=[]
    fixture.verified=[]
    let reached=false
    fixture.adjust=batch=>{
      if(fixture.verified.length===31&&fixture.reads.at(-1)===entry(30).url){
        reached=true
        if(cancel)setImmediate(()=>controller.abort(Error('private reason')))
        else input.entries=input.entries.slice()
      }
      return batch
    }
    await denied(prepareRegistryBatch(input),cancel?'AbortError':'Error')
    assert.equal(reached,true)
  }
})
