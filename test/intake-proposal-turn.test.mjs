import {test} from 'node:test'
import assert from 'node:assert/strict'
import {registerHooks} from 'node:module'
import {planProposalTurn} from '../intake/proposal-turn.mjs'
import {planDiscoveryTurn} from '../intake/discovery-turn.mjs'

const board=(provider,tenant,region='',host='boards.example')=>({
  key:['board',provider,region,tenant].join('\n'),
  url:'https://'+host+'/'+provider+'/'+(region||'default')+'/'+encodeURIComponent(tenant)
})
const at=n=>'2026-12-19T13:00:00.'+String(n).padStart(9,'0')+'Z'
const receipt=(id,board,channel='web',n=0,decision='eligible')=>({
  id,...board,channel,decision,receivedAt:at(n)
})
const item=({key},...ids)=>({key,ids})
const source=({key,url},...channels)=>({key,url,channels})
const empty={waves:[],sources:[],deferred:[],review:[],excluded:[]}
const a=board('alpha','Ágora','eu'),b=board('beta','Two'),c=board('gamma','Three')
const invalid=(rows,options)=>assert.throws(()=>planProposalTurn(rows,options),
  {name:'TypeError',message:'Invalid proposal turn'})

// Check the local part of collectRound's contract without loading a
// registry, evaluating admission policy or invoking a reader.
function checkCollection(plan,rows){
  const {waves,sources,deferred,review,excluded}=plan
  const selected=waves.flat()
  assert.ok(selected.length<=30)
  assert.deepEqual(sources.map(s=>s.key),selected.map(s=>s.key))
  const all=[...selected,...deferred]
  assert.equal(new Set(all.map(b=>b.key)).size,all.length)
  const ids=[...all.flatMap(b=>b.ids),...review,...excluded]
  assert.deepEqual(ids.sort(),[...new Set(rows.map(r=>r.id))].sort())
  for(const wave of waves){
    assert.ok(wave.length>0&&wave.length<=2)
    assert.equal(new Set(wave.map(b=>b.key.split('\n')[1].toLowerCase())).size,wave.length)
  }
  for(const [index,{key,ids}] of selected.entries()){
    const receipts=rows.filter(r=>ids.includes(r.id))
    assert.ok(receipts.length&&receipts.every(r=>r.decision==='eligible'&&r.key===key))
    const channels=[...new Set(receipts.map(r=>r.channel))].sort()
    assert.deepEqual(sources[index],{key,url:receipts[0].url,channels})
  }
}

test('one source keeps every eligible channel once and preserves the exact public URL',()=>{
  const rows=[
    receipt('scanner1',a,'scanner',1),receipt('web',a,'web',8),receipt('scanner2',a,'scanner',2),
    receipt('discovery',a,'discovery',3),receipt('cli',a,'cli',4),
    receipt('contribution',a,'community',5),receipt('control',a,'control',6),
    receipt('pending',{key:a.key},'web',7,'review')
  ]
  const replay={...rows[0],private:'private-marker'}
  const input=Object.freeze([replay,...rows].map(Object.freeze))
  const before=structuredClone(input)
  const expected={...empty,review:['pending'],waves:[
    [item(a,'cli','web','scanner1','scanner2','discovery','contribution','control')]
  ],sources:[source(a,'cli','community','control','discovery','scanner','web')]}
  const plan=planProposalTurn(input)
  assert.deepEqual(plan,expected)
  checkCollection(plan,input)
  assert.equal(plan.sources[0].url,'https://boards.example/alpha/eu/%C3%81gora')
  plan.sources[0].channels.pop()
  plan.waves[0][0].ids.pop()
  assert.deepEqual(planProposalTurn(input.toReversed()),expected)
  assert.deepEqual(input,before)
})

test('discovery selects the boards at width two and only scheduled boards receive metadata',()=>{
  const rows=[receipt('inbox',a),receipt('scan',b,'scanner'),receipt('find',c,'discovery'),
    receipt('also',a,'cli',1),receipt('other',board('alpha','Other'),'web',2)]
  for(const limit of [0,1,2,3,4,30]){
    const plan=planProposalTurn(rows,{limit,maxParallel:4})
    const {sources,...partition}=plan
    assert.deepEqual(partition,planDiscoveryTurn(rows,{limit,maxParallel:2}))
    assert.equal(sources.length,Math.min(limit,4))
    checkCollection(plan,rows)
  }
  assert.deepEqual(planProposalTurn([]),empty)
})

test('collectRound validates the plan before the operator policy without reading any board',async()=>{
  const rows=[receipt('a',a),receipt('b',b),receipt('c',board('alpha','Third'))]
  const plan=planProposalTurn(rows)
  // Only this instance of the collector sees the in-memory fixtures.
  // All registry imports, including the two dynamic ones, stay in memory.
  const fixture=new URL('../intake/provider-round.mjs?synthetic-proposals',import.meta.url).href
  const records=rows.map(({key,url})=>[url,{key,ats:key.split('\n')[1]}])
  const modules=new Map([
    ['./registry.mjs','const rows=new Map('+JSON.stringify(records)+');'+
      'export const registry=async()=>({candidate:url=>rows.get(url)})'],
    ['./board-work.mjs','export const boardPolicy=()=>((url,candidate)=>candidate?{}:null)'],
    ['./reader.mjs','export function registryReader(){throw Error("Unexpected read")}'],
    ['read-list.mjs','export const registryBoardKey=candidate=>candidate.key'],
    ['fetch.mjs','export const networkTransport=null,parseRetryAfter=null']
  ])
  const hooks=registerHooks({
    resolve(spec,context,next){
      if(context.parentURL!==fixture||spec.startsWith('node:')||spec==='./provider-budget.mjs')
        return next(spec,context)
      const name=spec.startsWith('file:')?spec.split('/').at(-1):spec
      assert.ok(modules.has(name))
      return {shortCircuit:true,url:'data:text/javascript,'+encodeURIComponent(modules.get(name))}
    }
  })
  try{
    const {collectRound}=await import(fixture)
    const boundary=Error('Synthetic policy reached')
    const unexpected=()=>assert.fail('Unexpected reader call')
    const policy={requireCandidates(jobs){
      assert.deepEqual(jobs.map(j=>j.key),plan.waves.flat().map(j=>j.key))
      throw boundary
    }}
    const settings={...plan,registryRoot:'synthetic-fixture',policy,maxRequests:3,allowed:unexpected,
      onStop:unexpected,onResult:unexpected,onBegin:unexpected,request:unexpected}
    await assert.rejects(collectRound(settings),error=>error===boundary)
    const bad={message:'Invalid collection plan'}
    const [one,two,three]=plan.waves.flat()
    await assert.rejects(collectRound({...settings,sources:plan.sources.slice(1)}),bad)
    await assert.rejects(collectRound({...settings,waves:[[one,two,three]]}),bad)
    await assert.rejects(collectRound({...settings,waves:[[one,three],[two]]}),bad)
  }finally{hooks.deregister()}
})

test('attempted and present keys are exact, cover every receipt and leave the full budget free',()=>{
  const lower=board('alpha','ágora','eu'),us=board('alpha','Ágora','us')
  const rows=[receipt('a',a),receipt('b',b,'cli',1),receipt('c',a,'community',2),
    receipt('d',{key:b.key},'scanner',3,'review'),receipt('e',lower,'web',4),receipt('f',us,'web',5)]
  const options=Object.freeze({attempted:Object.freeze([a.key,a.key]),present:Object.freeze([b.key]),limit:2})
  const expected={...empty,waves:[[item(lower,'e')],[item(us,'f')]],
    sources:[source(lower,'web'),source(us,'web')],excluded:['a','b','c','d']}
  assert.deepEqual(planProposalTurn(rows,options),expected)
  assert.deepEqual(planProposalTurn(rows.toReversed(),{present:[a.key],attempted:[b.key]}),expected)
  assert.deepEqual(planProposalTurn(rows,{...options,limit:0}),{
    ...empty,excluded:expected.excluded,deferred:expected.waves.flat()
  })
})

test('provider stops span regions and origin stops match the whole board origin across providers',()=>{
  const us=board('ALPHA','Other','us','us.example')
  const other=board('beta','Other','','eu.boards.example')
  const rows=[receipt('a',a),receipt('b',b,'web',1),receipt('c',c,'community',2),
    receipt('d',us,'scanner',3),receipt('e',other,'scanner',4)]
  const stopped=planProposalTurn(rows,{stoppedProviders:['AlPhA']})
  assert.deepEqual(stopped.excluded,['a','d'])
  checkCollection(stopped,rows)
  for(const origin of ['https://boards.example','https://boards.example/','HTTPS://BOARDS.EXAMPLE.:443/']){
    const plan=planProposalTurn(rows,{stoppedOrigins:[origin]})
    assert.deepEqual(plan.excluded,['a','b','c'])
    checkCollection(plan,rows)
    assert.deepEqual(planProposalTurn(rows,{stoppedProviders:['alpha'],stoppedOrigins:[origin]}),{
      ...empty,excluded:['a','b','c','d'],waves:[[item(other,'e')]],sources:[source(other,'scanner')]
    })
  }
})

test('vetoes cross channels, reviews stay private and unresolved ids cannot authorize a source',()=>{
  const rows=[receipt('one',a),receipt('held',{key:a.key},'cli',1,'review'),
    receipt('veto',{key:a.key},'control',9,'excluded'),receipt('only',b,'discovery',8),
    receipt('unverified',{key:b.key,url:c.url},'web',2,'review'),
    receipt('missing',{key:null},'scanner',3),receipt('refused',{key:null},'web',4,'excluded')]
  const expected={...empty,waves:[[item(b,'only')]],sources:[source(b,'discovery')],
    excluded:['one','held','refused','veto'],review:['unverified','missing']}
  assert.deepEqual(planProposalTurn(rows),expected)
  assert.deepEqual(planProposalTurn(rows.toReversed()),expected)
  checkCollection(expected,rows)
})

test('both directions of an alias chain go to review before any cut or stop hides a claim',()=>{
  const clean=board('delta','Independent')
  const rows=[receipt('a',a),receipt('b',{key:b.key,url:a.url},'cli',1),
    receipt('c',b,'scanner',2),receipt('d',{key:c.key,url:b.url},'discovery',3),
    receipt('e',c,'control',4),receipt('f',clean,'community',5)]
  const expected={...empty,review:['a','b','c','d','e'],
    waves:[[item(clean,'f')]],sources:[source(clean,'community')]}
  assert.deepEqual(planProposalTurn(rows,{limit:1}),expected)
  assert.deepEqual(planProposalTurn(rows.toReversed(),{limit:0}),{
    ...empty,review:expected.review,deferred:[item(clean,'f')]
  })
  for(const options of [{present:[b.key]},{attempted:[b.key]},{stoppedProviders:['BETA']}]){
    const plan=planProposalTurn(rows,options)
    assert.deepEqual(plan,{...expected,review:['a','d','e'],excluded:['b','c']})
    checkCollection(plan,rows)
  }
  const veto=receipt('veto',{key:b.key},'community',6,'excluded')
  assert.deepEqual(planProposalTurn([...rows,veto]),{
    ...expected,review:['a','d','e'],excluded:['b','c','veto']
  })
})

test('a stopped origin vetoes the entire key including other aliases and held receipts',()=>{
  const held=board('alpha','Held','eu','held.example')
  const rows=[receipt('first',a),receipt('held',{key:a.key,url:held.url},'community',1),
    receipt('pending',{key:a.key},'web',2,'review'),receipt('clean',c,'scanner',3)]
  const options={stoppedOrigins:['https://held.example']}
  const expected={...empty,waves:[[item(c,'clean')]],sources:[source(c,'scanner')],
    excluded:['first','pending','held']}
  assert.deepEqual(planProposalTurn(rows,options),expected)
  assert.deepEqual(planProposalTurn(rows.toReversed(),options),expected)
})

test('a later turn cannot revive attempts through a new channel or another key on the same URL',()=>{
  const next=board('delta','Next')
  const rows=[receipt('inbox',a),receipt('scan',b,'scanner'),receipt('listed',c,'discovery'),
    receipt('next',next,'control')]
  const initial=planProposalTurn(rows,{limit:2})
  assert.deepEqual(initial.sources,[source(a,'web'),source(b,'scanner')])
  const attempted=initial.sources.map(s=>s.key)
  const alias={key:board('epsilon','Alias').key,url:b.url}
  const more=[...rows,receipt('late',a,'community',2),receipt('other',alias,'cli',3)]
  const options={attempted,present:[c.key]}
  const second=planProposalTurn(more.toReversed(),options)
  assert.deepEqual(second,{...empty,waves:[[item(next,'next')]],sources:[source(next,'control')],
    excluded:['inbox','listed','scan','late'],review:['other']})
  const last=planProposalTurn(more,{...options,attempted:[...attempted,next.key]})
  assert.deepEqual(last,{...empty,excluded:['inbox','listed','next','scan','late'],review:['other']})
  checkCollection(last,more)
})

test('all triples of two keys, two URLs and three decisions agree with a pairwise reference',()=>{
  const second=board('beta','Two','','second.example')
  const claims=[]
  for(const key of [a.key,second.key])for(const url of [a.url,second.url]){
    for(const decision of ['eligible','review','excluded'])claims.push({key,url,decision})
  }
  const policies=[
    [{},()=>false],
    [{attempted:[a.key]},r=>r.key===a.key],
    [{present:[second.key]},r=>r.key===second.key],
    [{stoppedProviders:['ALPHA']},r=>r.key===a.key],
    [{stoppedOrigins:['https://second.example']},r=>r.url===second.url]
  ]
  let cases=0
  for(const x of claims)for(const y of claims)for(const z of claims){
    const rows=[x,y,z].map((claim,i)=>receipt('r'+i,claim,['web','community','scanner'][i],i,claim.decision))
    for(const [options,stopped] of policies){
      // Check pairs of original claims without indexing or prefiltering.
      // The order of this fixture already agrees with pilot time and tier.
      const excluded=[],review=[],accepted=[]
      for(const row of rows){
        const veto=rows.some(r=>r.key===row.key&&(r.decision==='excluded'||stopped(r)))
        const conflict=rows.some(r=>r.decision==='eligible'&&
          ((r.key===row.key&&r.url!==row.url)||(r.key!==row.key&&r.url===row.url)))
        if(veto)excluded.push(row.id)
        else if(row.decision==='review'||conflict)review.push(row.id)
        else accepted.push(row)
      }
      const plan=planProposalTurn([...rows.toReversed(),{...rows[1]}],options)
      assert.deepEqual(plan,planProposalTurn(rows,options))
      assert.deepEqual(plan.excluded,excluded)
      assert.deepEqual(plan.review,review)
      assert.deepEqual(plan.deferred,[])
      assert.deepEqual(plan.waves.flat().flatMap(b=>b.ids).sort(),accepted.map(r=>r.id))
      checkCollection(plan,rows)
      cases++
    }
  }
  assert.equal(cases,8640)
})

test('a replay must agree before filtering, including original channel, URL and decision',()=>{
  const first=receipt('same',a,'scanner')
  const equivalent={...first,receivedAt:'2026-12-19T13:00:00Z'}
  assert.deepEqual(planProposalTurn([first,equivalent]),{
    ...empty,waves:[[item(a,'same')]],sources:[source(a,'scanner')]
  })
  for(const change of [{key:b.key},{url:b.url},{channel:'community'},{decision:'review'},
    {decision:'excluded'},{receivedAt:at(1)}]){
    const changed={...first,...change}
    for(const options of [{},{limit:0},{attempted:[a.key]},{present:[a.key,b.key]},
      {stoppedOrigins:['https://boards.example']},{stoppedProviders:['alpha','beta']}]){
      invalid([first,changed],options)
      invalid([changed,first],options)
    }
  }
  const review={...first,decision:'review'}
  invalid([review,{...review,url:b.url}],{present:[a.key]})
  const conflict=receipt('another',{key:a.key,url:b.url},'control')
  invalid([first,conflict,review])
})

test('noncanonical, private and incomplete eligible addresses never produce a partial plan',()=>{
  const base='https://boards.example'
  const rejected=[
    undefined,null,0,{},'',new URL(b.url),'boards.example/B','http://boards.example/B',
    'https://@boards.example/B','https://placeholder@boards.example/B',
    base+':443/B',base+':8443/B',base+'/B?',base+'/B?x=1',base+'/B#',base+'/B#fragment',
    base+'/B/../C',base+'/B/%2e%2e/C',base+'/B\\C',base+'/B%3Fquery',base+'/B%23fragment',
    base+'/B%40host',base+'/login/B',base+'/B%00',base+'/B%',base+'/A B',' '+b.url,b.url+'\n',
    'https://BOARDS.EXAMPLE/B','https://boards.example./B','https://localhost/B',
    'https://site.local/B','https://server.internal/B','https://tenant.home.arpa/B',
    'https://127.0.0.1/B','https://[::1]/B','https://192.168.10.1/B'
  ]
  for(const url of rejected){
    const rows=[receipt('good',a),receipt('private-marker',{key:b.key,url},'community')]
    invalid(rows,{limit:1})
    invalid(rows.toReversed(),{present:[b.key],limit:0})
  }
  invalid([receipt('no-url',{key:a.key})])
})

test('malformed stops, receipts and bounds fail even with no selections',()=>{
  const good=receipt('good',a)
  for(const rows of [null,undefined,{},Array(1),[null],[[]],[Object.create(good)]])invalid(rows)
  for(const options of [null,5,[],{limit:null},{limit:-1},{limit:31},{limit:'1'},{limit:NaN},
    {limit:1.5},{attempted:null},{attempted:new Set()},{present:'board'},{present:[null]},
    {attempted:['board\\nalpha\\neu\\nOne']},{present:['board\n\neu\nOne']},
    {stoppedProviders:'alpha'},{stoppedProviders:[null]},{stoppedProviders:['']},
    {stoppedProviders:['alpha ']},{stoppedOrigins:Array(1)}])invalid([],options)
  for(const origin of [1,null,'','http://boards.example','//boards.example','https://',
    'https://boards.example/B','https://boards.example?','https://boards.example#',
    'https://@boards.example','https://boards.example//','https://boards.example\\',
    'https://boards.example\n','https://boards.example..'])invalid([],{stoppedOrigins:[origin]})
  for(const change of [{id:''},{id:'a\nb'},{channel:'catalog'},{receivedAt:'2026-02-29T00:00:00Z'},
    {decision:'approved'},{key:'board\nalpha\n\n'},{key:'not-a-key'}]){
    invalid([{...good,...change}],{attempted:[a.key],limit:0})
  }
})

test('data accessors stay inert, extra properties stay private and diagnostics contain no input',()=>{
  let calls=0
  const accessor={get(){calls++;throw Error('private-marker')}}
  const good=receipt('id',a)
  for(const field of Object.keys(good))invalid([Object.defineProperty({...good},field,accessor)])
  invalid(Object.defineProperty([],0,accessor))
  for(const name of ['limit','attempted','present','stoppedProviders','stoppedOrigins']){
    invalid([good],Object.defineProperty({},name,accessor))
    if(name!=='limit')invalid([good],{[name]:Object.defineProperty([],0,accessor)})
  }
  invalid([new Proxy(good,{getOwnPropertyDescriptor(){throw Error('private-marker')}})])
  const extras={...good,channels:['private-marker'],metadata:'private-marker',[Symbol()]:'private-marker'}
  const plan=planProposalTurn([Object.defineProperty(extras,'private',accessor)])
  assert.deepEqual(plan,{...empty,waves:[[item(a,'id')]],sources:[source(a,'web')]})
  assert.equal(calls,0)
})

test('the 5,000-receipt bound precedes filtering and the default cap counts only eligible boards',()=>{
  const rows=Array.from({length:4999},(_,i)=>receipt('w'+i,board('alpha','T'+i),'web',i))
  rows.push(receipt('last',b,'scanner',4999))
  const plan=planProposalTurn(rows)
  checkCollection(plan,rows)
  assert.equal(plan.sources.length,30)
  assert.equal(plan.deferred.length,4970)
  assert.deepEqual(plan.waves[0],[item(rows[0],'w0'),item(b,'last')])
  invalid([...rows,rows[0]],{limit:0,stoppedProviders:['alpha','beta']})
  const options={present:rows.slice(0,-1).map(row=>row.key),limit:1}
  const filtered=planProposalTurn(rows.toReversed(),options)
  assert.deepEqual(filtered.sources,[source(b,'scanner')])
  assert.equal(filtered.excluded.length,4999)
  assert.equal(filtered.deferred.length,0)
})
