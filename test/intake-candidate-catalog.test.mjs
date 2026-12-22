import {after,before,test} from 'node:test'
import assert from 'node:assert/strict'
import {chmodSync,mkdirSync,mkdtempSync,readFileSync,readdirSync,rmSync,statSync,symlinkSync,writeFileSync} from 'node:fs'
import {registerHooks} from 'node:module'
import {join} from 'node:path'
import {fileURLToPath,pathToFileURL} from 'node:url'
import {publication,sha} from '../catalog-source.mjs'

// Only this copy sees the in-memory doubles below. Other Map code, including
// the publication reader, resolves normally. Never load a registry checkout.
const unit=new URL('../intake/candidate-catalog.mjs?synthetic',import.meta.url)
const fixtures=new Map()
const hooks=registerHooks({resolve(name,context,next){
  if(context.parentURL===unit.href&&(name==='./mcp.mjs'||name==='./registry.mjs'||
    [...fixtures.values()].some(f=>f.paths.has(name))))return {url:import.meta.url,shortCircuit:true}
  return next(name,context)
}})
after(()=>hooks.deregister())
let buildCandidate,buildCarriedCandidate,insertLines
before(async()=>{
  const module=await import(unit)
  buildCandidate=module.buildCandidate
  buildCarriedCandidate=module.buildCarriedCandidate
  insertLines=module.insertLines
})

const encode=JSON.stringify
const asBytes=lines=>Buffer.from(lines.join(''))
const original=id=>' { "label": "海 🌍", "id": '+encode(id)+', "listing": {"state":"not_listed"} }\r\n'
const added=id=>({id,label:'Café\nΔ'})

// Independent oracle: keep the original physical lines in a dictionary,
// then sort the complete key set once. No two-way merge, even for empty bins.
function reference(lines,rows){
  const all=new Map()
  for(const line of [...lines,...rows.map(row=>encode(row)+'\n')]){
    const {id}=JSON.parse(line)
    if(all.has(id))throw Error('Collision')
    all.set(id,line)
  }
  return asBytes([...all.keys()].sort().map(key=>all.get(key)))
}

test('all disjoint partitions match a full sort, preserving the inputs and every base byte',()=>{
  const keys=['A','a','aa','b','é','海','🌍']
  for(let n=0;n<3**keys.length;n++){
    const lines=[],rows=[]
    let mask=n
    for(const id of keys){
      if(mask%3===1)lines.push(original(id))
      if(mask%3===2)rows.unshift(Object.freeze(added(id)))
      mask=Math.floor(mask/3)
    }
    const before=asBytes(lines)
    const after=insertLines(before,Object.freeze(rows),encode)
    assert.deepEqual(after,reference(lines,rows))
    assert.deepEqual(before,asBytes(lines))
  }
})

test('successive unsorted groups equal one pass and preserve LF, CRLF and escaped IDs',()=>{
  const lines=['{"id":"a","value":"\\r\\n"}\n',original('d'),'{"id":"\\u007a"}\n']
  const groups=[['é','b'],[],['x','m','0'],['aa','aA']].map(ids=>ids.map(added))
  let bytes=asBytes(lines)
  for(const group of groups)bytes=insertLines(bytes,group,encode)
  assert.deepEqual(bytes,reference(lines,groups.flat()))
  assert.deepEqual(bytes,insertLines(asBytes(lines),groups.flat().reverse(),encode))
  assert.deepEqual(insertLines(bytes,[],()=>assert.fail()),bytes)
  assert.throws(()=>insertLines(bytes,[added('z')],encode))
})

test('one shard can interleave the full 30 by 500 batch with equally many old rows',()=>{
  const lines=[],rows=[]
  for(let i=0;i<30*500;i++){
    lines.push(original(id(2*i)))
    rows.push(added(id(2*i+1)))
  }
  const before=asBytes(lines)
  rows.reverse()
  assert.deepEqual(insertLines(before,rows,encode),reference(lines,rows))
  assert.deepEqual(before,asBytes(lines))
})

test('existing, repeated and unordered IDs fail even at the edges or with no insertions',()=>{
  const base=['a','d','z'].map(original)
  for(const ids of [['a'],['b','d','g'],['z'],['0','0'],['q','q'],['zz','zz']]){
    const rows=ids.map(added),before=asBytes(base)
    assert.throws(()=>reference(base,rows))
    assert.throws(()=>insertLines(before,rows,encode))
    assert.deepEqual(before,asBytes(base))
  }
  for(const ids of [['b','a'],['a','b','b'],['z','a','b']])
    assert.throws(()=>insertLines(asBytes(ids.map(original)),[],encode))
})

test('a base fragment must consist of complete nonempty UTF-8 JSON rows with string IDs',()=>{
  const invalid=Buffer.from(original('a'))
  invalid[invalid.indexOf('海')]=255
  for(const input of [invalid,'\n','\r\n',original('a')+'\n','{"id":"x"}','{}\n','null\n',
    '{"id":0}\n','{"id":""}\n','\ufeff'+original('x'),'{"id":"x"}\npartial\n'])
    assert.throws(()=>insertLines(Buffer.from(input),[],encode))
})

test('each insertion must encode exactly one line bearing its own nonempty string ID',()=>{
  for(const id of [1,true,[],{},null,undefined,''])
    assert.throws(()=>insertLines(Buffer.alloc(0),[{id}],encode))
  for(const value of [undefined,null,'','{','{"id":"b"}','{"id":"a"}\n','{"id":"a"}\n{"id":"b"}'])
    assert.throws(()=>insertLines(Buffer.alloc(0),[added('a')],()=>value))
})

function scratch(t){
  const qa=fileURLToPath(new URL('../.qa/',import.meta.url))
  mkdirSync(qa,{recursive:true,mode:0o700})
  const dir=mkdtempSync(join(qa,'candidate-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  return dir
}

test('invalid plans and existing destinations stop before the policy or writer',async t=>{
  const root=scratch(t),primary=join(root,'base'),out=join(root,'new')
  mkdirSync(primary)
  let calls=0
  const options={primary,out,digest:'a'.repeat(64),readings:[{}],policy:{requireCandidates(){calls++}}}
  for(const plan of [{out:primary},{out:join(primary,'nested')},{readings:[]},{readings:Array(31).fill({})},
    {readings:null},{digest:'invalid'},{digest:[options.digest]},{signal:AbortSignal.abort()}])
    await assert.rejects(buildCandidate({...options,...plan}))
  assert.equal(calls,0)
  assert.deepEqual(readdirSync(primary),[])
  assert.deepEqual(readdirSync(root),['base'])
})

const source=(board,region='eu')=>({kind:'employer_board',ats:'lever',region,board})
const keyOf=s=>['board',s.ats,s.region,s.board].join('\n')
const id=n=>'jc_'+n.toString(16).padStart(24,'0')
const card=(s,n,state='listed')=>({id:id(n),source:{...s,posting_id:String(n)},listing:{state}})
const prefix=id=>id.slice(3,5)
const old='2026-01-01T00:00:00Z',later='2026-01-02T00:00:00Z'
const baseBoard=source('Original')
const baseCards=[card(baseBoard,1),card(baseBoard,4,'not_listed')]
const reading=(board,region,n)=>{
  const s=source(board,region)
  return {url:'https://jobs.'+(region==='eu'?'eu.':'')+'lever.co/'+board,
    key:keyOf(s),cards:[card(s,n)]}
}

// Use the 256 physical fragments expected by Map's own publication reader.
// Only the fields consumed by this adapter are exercised here.
function fragments(kind,rows){
  const groups=Map.groupBy(rows,row=>kind==='cards'?prefix(row.id):'00')
  return Array.from({length:256},(_,i)=>{
    const prefix=i.toString(16).padStart(2,'0'),group=groups.get(prefix)??[]
    const bytes=asBytes(group.map(row=>' '+encode(row)+'\r\n'))
    const part={prefix,sha256:sha(bytes),bytes:bytes.length,[kind]:group.length}
    return {part,bytes,key:kind+'/'+prefix+'.'+part.sha256+'.ndjson'}
  })
}

function withSources(index,rows){
  const sourceFiles=fragments('sources',rows)
  const totals={...index.totals,sources:rows.length,listed:rows.reduce((n,row)=>n+row.listed,0)}
  const header={...index,source_files:sourceFiles.map(f=>f.part),totals}
  return {header,sourceFiles}
}

function base(dir,parents=baseCards,built=old){
  mkdirSync(dir)
  for(const folder of ['cards','sources'])mkdirSync(join(dir,folder))
  const cards=fragments('cards',parents)
  const {header,sourceFiles}=withSources({
    contracts:{index:'2.0',job_card:'1.0'},shard_prefix_length:2,source_prefix_length:2,
    built_at:built,shards:cards.map(f=>f.part),totals:{not_listed:1,other_states:0}
  },[{...baseBoard,listed:1,not_listed:1}])
  for(const {key,bytes} of [...cards,...sourceFiles])writeFileSync(join(dir,key),bytes)
  chmodSync(join(dir,cards[255].key),0o644)
  writeFileSync(join(dir,'index.json'),encode(header)+'\n')
  writeFileSync(join(dir,'join-summary.json'),encode({joined:{sources:1,cards:2}}))
  return publication(dir).hash
}

function inventory(dir){
  return readdirSync(dir,{recursive:true}).sort().map(key=>{
    const path=join(dir,key),stat=statSync(path,{bigint:true})
    return [key,stat.ino,stat.mode,stat.mtimeNs,stat.isFile()?sha(readFileSync(path)):null]
  })
}

// Synthetic boundaries for URL resolution and compilation. Keep the two
// observations independent so a substituted board can be tested explicitly.
export {encode as canonicalJson,keyOf as sourceKey,prefix as shardPrefix,withSources as addSourceFiles}
export const registry=root=>({candidate:url=>fixtures.get(root).approved.get(url)})
export const batchWriter=root=>rows=>{
  const {controls}=fixtures.get(root)
  const entries=controls.entries(rows.map(({url,key,cards})=>{
    const {posting_id,...source}=cards[0].source
    return {key,url,cards,source}
  }).reverse())
  const cards=entries.flatMap(row=>row.cards)
  const records=controls.sources(entries.map(row=>({...row.source,listed:row.cards.length})))
  const {header,sourceFiles}=withSources({built_at:controls.at},records)
  const files=new Map(sourceFiles.map(f=>[f.key,f.bytes]))
  files.set('index.json',Buffer.from(encode(header)))
  return {cards,entries,files}
}
export function checkStagedIndex(dir,bytes){
  for(const {prefix,sha256} of JSON.parse(bytes).shards)
    assert.equal(sha(readFileSync(join(dir,'cards',prefix+'.'+sha256+'.ndjson'))),sha256)
}

function rehearsal(t,parents,built){
  const root=scratch(t),primary=join(root,'base'),out=join(root,'candidate')
  const digest=base(primary,parents,built)
  const readings=[reading('Tenant','us',3),reading('Tenant','eu',2)]
  const approved=new Map(readings.map(r=>[r.url,{...r.cards[0].source}]))
  const controls={sources:rows=>rows,entries:rows=>rows,at:later}
  const paths=new Set(['catalog/bridge-index.mjs','catalog/index-writer.mjs','contracts/03-index/rules.mjs']
    .map(name=>pathToFileURL(join(root,name)).href))
  fixtures.set(root,{paths,controls,approved})
  t.after(()=>fixtures.delete(root))
  const calls=[]
  const policy={
    async requireCandidates(rows){
      calls.push(rows.map(row=>row.url))
      assert(rows.every(row=>approved.has(row.url)))
    },
    assertCurrent(){calls.push('current')}
  }
  const run=options=>buildCandidate({registryRoot:root,primary,out,digest,readings,policy,...options})
  return {root,primary,digest,out,run,policy,readings,approved,controls,calls}
}

test('a private candidate keeps the base, its hidden rows and its digest, and never replaces an edition',async t=>{
  const {primary,out,run,digest,calls,readings}=rehearsal(t)
  const before=inventory(primary)
  const result=await run()
  assert.deepEqual(inventory(primary),before)
  assert.deepEqual(calls,[readings.map(r=>r.url),readings.map(r=>r.url).reverse(),'current'])
  const {index,hash}=publication(out)
  assert.notEqual(hash,digest)
  const joined={sources:3,cards:4,new_cards:2,new_sources:2}
  assert.deepEqual(result,{kind:'map-local-candidate-v1',base:digest,candidate:hash,
    joined,built:later,listed:3,changedShards:1})
  assert.deepEqual(readdirSync(out).sort(),['cards','index.json','join-summary.json','sources'])
  assert.deepEqual(JSON.parse(readFileSync(join(out,'join-summary.json'))),
    {kind:'map-local-candidate-v1',base:digest,candidate:hash,joined})
  const bytes=readFileSync(join(out,'cards','00.'+index.shards[0].sha256+'.ndjson'))
  assert.deepEqual(bytes,reference(baseCards.map(row=>' '+encode(row)+'\r\n'),readings.flatMap(r=>r.cards)))
  const saved=inventory(out)
  await assert.rejects(run())
  assert.deepEqual(inventory(out),saved)
  assert.equal(statSync(out).mode&0o777,0o700)
  for(const [path,,mode] of saved)assert.equal(mode&0o777n,['cards','sources'].includes(path)?0o700n:0o600n)
})

test('30 boards fill empty shards identically in either order',async t=>{
  const {root,primary,approved,run}=rehearsal(t)
  const before=inventory(primary)
  const readings=Array.from({length:30},(_,i)=>{
    const board='Batch'+i,row=reading(board,'us',BigInt(i+1)<<88n)
    approved.set(row.url,source(board,'us'))
    return row
  })
  const result=await run({readings})
  assert.deepEqual(result.joined,{sources:31,cards:32,new_cards:30,new_sources:30})
  assert.equal(result.changedShards,30)
  assert.deepEqual(await run({readings:readings.reverse(),out:join(root,'second')}),result)
  assert.deepEqual(inventory(primary),before)
})

// Put a withdrawn link in the last shard, after earlier insertions have
// already been staged. The two parent rows have distinct stable references.
const lastId=255n<<88n
const linkedParents=[
  {...baseCards[0],url:'https://jobs.example/roles/open?ref=old'},
  {...card(baseBoard,lastId,'not_listed'),url:'https://jobs.example/roles/closed/#archive'}
]

async function rejectOverlap({root,run},readings){
  await assert.rejects(run({readings}),{message:'Invalid or overlapping candidate data'})
  assert.deepEqual(readdirSync(root),['base'])
}

test('active and withdrawn parent links block both merged and copy-only shards',async t=>{
  const fixture=rehearsal(t,linkedParents),before=inventory(fixture.primary)
  for(const [index,alias] of ['https://JOBS.example:443/roles/open/#new','https://jobs.example/roles/closed?ref=new'].entries()){
    for(const url of [linkedParents[index].url,alias]){
      for(const number of [3,lastId+1n]){
        const row=reading('Tenant','us',number)
        row.cards[0].url=url
        await rejectOverlap(fixture,[row])
      }
    }
  }
  assert.deepEqual(inventory(fixture.primary),before)
})

test('new posting links cannot repeat within a board or across boards and prefixes',async t=>{
  const fixture=rehearsal(t),before=inventory(fixture.primary)
  const url='https://apply.workable.com/j/ROLE42'
  for(const alias of [url,url+'/',url+'?source=other',url+'#apply']){
    const [a,b]=structuredClone(fixture.readings)
    a.cards[0].url=url
    b.cards[0].url=alias
    b.cards[0].id=id(lastId)
    await rejectOverlap(fixture,[a,b])
    a.cards.push({...card(source('Tenant','us'),5),url:alias})
    await rejectOverlap(fixture,[a])
  }
  assert.deepEqual(inventory(fixture.primary),before)
})

test('unrelated historical URLs and distinct origins or paths preserve exact output bytes',async t=>{
  const url='https://jobs.example/roles/Case'
  // Neither an unusual historical URL nor a pre-existing duplicate is a
  // conflict with a new card. Keep even the archived spelling byte for byte.
  for(const archived of ['https://[legacy/invalid',url+'/?old=1#archived']){
    const parents=[{...linkedParents[0],url},{...linkedParents[1],url:archived}]
    const {primary,out,run,readings}=rehearsal(t,parents)
    const before=inventory(primary)
    readings[0].cards[0].url='https://jobs.example/roles/case?via=trial#apply'
    readings[1].cards[0].url='https://other.example/roles/Case'
    const result=await run()
    assert.equal(result.changedShards,1)
    const {index}=publication(out)
    const read=part=>readFileSync(join(out,'cards',part.prefix+'.'+part.sha256+'.ndjson'))
    assert.deepEqual(read(index.shards[0]),reference([' '+encode(parents[0])+'\r\n'],readings.flatMap(r=>r.cards)))
    assert.deepEqual(read(index.shards[255]),Buffer.from(' '+encode(parents[1])+'\r\n'))
    assert.deepEqual(inventory(primary),before)
  }
})

test('a same-size change in a copy-only shard fails without disclosing the row or leaving a stage',async t=>{
  const fixture=rehearsal(t,linkedParents)
  const part=publication(fixture.primary).index.shards[255]
  const path=join(fixture.primary,'cards',part.prefix+'.'+part.sha256+'.ndjson')
  const changed=readFileSync(path,'utf8').replace('closed','secret')
  assert.equal(Buffer.byteLength(changed),part.bytes)
  assert.notEqual(sha(changed),part.sha256)
  writeFileSync(path,changed)
  const before=inventory(fixture.primary)
  await rejectOverlap(fixture,fixture.readings)
  assert.deepEqual(inventory(fixture.primary),before)
})

test('a directory appearing during final review is never overwritten, even if empty',async t=>{
  const {run,out,root,policy}=rehearsal(t)
  policy.assertCurrent=()=>mkdirSync(out)
  await assert.rejects(run())
  assert.deepEqual(readdirSync(out),[])
  assert.deepEqual(readdirSync(root).sort(),['base','candidate'])
})

test('an accepted URL cannot carry a different tenant, tenant case, ATS or region',async t=>{
  const {root,run,readings}=rehearsal(t)
  for(const patch of [{board:'Other'},{board:'tenant'},{ats:'greenhouse'},{region:'eu'}]){
    const s={...source('Tenant','us'),...patch}
    const swapped={url:readings[0].url,key:keyOf(s),cards:[card(s,2)]}
    await assert.rejects(run({readings:[swapped]}),/Invalid or overlapping/)
    assert.deepEqual(readdirSync(root),['base'])
  }
})

test('a same-sized substitution in the compiled sources fails closed',async t=>{
  const {root,run,controls}=rehearsal(t)
  for(const substitute of [([a,b])=>[a,{...b,board:'Another'}],([a])=>[a,a],([a])=>[a]]){
    controls.sources=substitute
    await assert.rejects(run(),/Invalid or overlapping/)
  }
  assert.deepEqual(readdirSync(root),['base'])
})

test('per-board counts cannot be exchanged even if both keys and the grand total match',async t=>{
  const {root,run,readings,controls}=rehearsal(t)
  readings[0].cards.push(card(source('Tenant','us'),5))
  controls.sources=([a,b])=>[{...a,listed:b.listed},{...b,listed:a.listed}]
  await assert.rejects(run(),/Invalid or overlapping/)
  assert.deepEqual(readdirSync(root),['base'])
})

test('the base digest must still match after the last approval',async t=>{
  const {root,primary,policy,run}=rehearsal(t)
  const index=join(primary,'index.json'),changed=Buffer.concat([readFileSync(index),Buffer.from(' ')])
  policy.assertCurrent=()=>writeFileSync(index,changed)
  await assert.rejects(run(),/Invalid or overlapping/)
  assert.deepEqual(readFileSync(index),changed)
  assert.deepEqual(readdirSync(root),['base'])
})

test('a last-moment cancellation prevents installation',async t=>{
  const {root,policy,run}=rehearsal(t)
  const controller=new AbortController()
  policy.assertCurrent=()=>controller.abort()
  await assert.rejects(run({signal:controller.signal}),{name:'AbortError'})
  assert.deepEqual(readdirSync(root),['base'])
})

test('a symlink cannot place the candidate inside the base or reserve an apparently free name',async t=>{
  const {root,primary,run,calls}=rehearsal(t)
  const alias=join(root,'alias'),reserved=join(root,'reserved')
  symlinkSync(join(primary,'cards'),alias,'dir')
  symlinkSync(join(root,'missing'),reserved,'dir')
  const before=inventory(primary)
  for(const out of [join(alias,'inside'),reserved])await assert.rejects(run({out}),/Invalid or overlapping/)
  assert.deepEqual(inventory(primary),before)
  assert.deepEqual(calls,[])
})

test('a pinned base, fresh timestamp and disjoint sources and IDs are all required',async t=>{
  const {primary,root,run,controls,approved}=rehearsal(t)
  const before=inventory(primary)
  const duplicate=reading(baseBoard.board,baseBoard.region,7)
  approved.set(duplicate.url,baseBoard)
  await assert.rejects(run({digest:'f'.repeat(64)}),/Invalid or overlapping/)
  for(const row of [duplicate,reading('Tenant','us',1),reading('Tenant','eu',4)])
    await assert.rejects(run({readings:[row]}),/Invalid or overlapping/)
  for(const at of [old,'2025-01-01T00:00:00Z','unknown']){
    controls.at=at
    await assert.rejects(run(),/Invalid or overlapping/)
  }
  assert.deepEqual(inventory(primary),before)
  assert.deepEqual(readdirSync(root),['base'])
})

test('withdrawing either approval or changing the policy discards only the private stage',async t=>{
  const {primary,root,run}=rehearsal(t)
  const before=inventory(primary)
  for(const limit of [1,2,3]){
    let count=0
    const reject=()=>{if(++count===limit)throw Error('Approval withdrawn')}
    await assert.rejects(run({policy:{requireCandidates:reject,assertCurrent:reject}}),/Approval withdrawn/)
    assert.equal(count,limit)
    assert.deepEqual(readdirSync(root),['base'])
  }
  assert.deepEqual(inventory(primary),before)
})

test('a different eligible board cannot replace an approved one across an await',async t=>{
  const {run,root,readings,policy}=rehearsal(t)
  const rows=[readings[0]]
  policy.requireCandidates=async()=>{rows[0]=readings[1]}
  await assert.rejects(run({readings:rows}),/Invalid or overlapping/)
  assert.deepEqual(readdirSync(root),['base'])
})

test('the compiled entries must use each approved URL and key together, exactly once',async t=>{
  const {root,run,controls,readings}=rehearsal(t)
  await assert.rejects(run({readings:[readings[0],readings[0]]}),/Invalid or overlapping/)
  for(const replace of [([a,b])=>[{...a,url:b.url},{...b,url:a.url}],([a])=>[a,a],([a])=>[a]]){
    controls.entries=replace
    await assert.rejects(run(),/Invalid or overlapping/)
  }
  assert.deepEqual(readdirSync(root),['base'])
})

const cutoff='2024-03-01T00:00:00.1234567891234567890Z'
const earliest='2024-02-29T00:00:00.123456789123456789Z'
const middle='2024-02-29T18:00:00Z'

function carried(t,{parents,built=cutoff,hours=24}={}){
  const fixture=rehearsal(t,parents,built)
  const {root,primary,out,digest,readings,policy,controls}=fixture
  const path=join(primary,'join-summary.json')
  const bytes=encode({joined:{sources:1,cards:2},max_reading_age_hours:hours})+'\n'
  writeFileSync(path,bytes)
  const carry={decision:sha('approved decision'),prior:sha('prior index'),summary:sha(bytes)}
  controls.at=middle
  for(const row of readings)row.cards[0].listing.first_seen_at=middle
  const options={registryRoot:root,primary,out,digest,readings,policy,carry}
  const run=overrides=>buildCarriedCandidate({...options,...overrides})
  return {...fixture,path,carry,options,run}
}

test('carry keeps exact parent and reading bytes, inclusive UTC endpoints and separate evidence',async t=>{
  const {primary,out,run,digest,calls,readings,controls,carry}=carried(t,{parents:linkedParents})
  controls.at=earliest
  readings[0].cards[0].listing.first_seen_at=earliest
  readings[1].cards[0].listing.first_seen_at=cutoff.replace('90Z','9Z')
  const before=inventory(primary),original=structuredClone(readings)
  const result=await run()
  assert.deepEqual(inventory(primary),before)
  assert.deepEqual(readings,original)
  assert.deepEqual(calls,[readings.map(r=>r.url),readings.map(r=>r.url).reverse(),'current'])
  const {index,hash}=publication(out)
  assert.equal(index.built_at,cutoff)
  assert.notEqual(hash,digest)
  const joined={sources:3,cards:4,new_cards:2,new_sources:2}
  const summary={kind:'map-local-carry-v1',base:digest,candidate:hash,joined,carry}
  assert.deepEqual(JSON.parse(readFileSync(join(out,'join-summary.json'))),summary)
  assert.deepEqual(result,{...summary,built:cutoff,listed:3,changedShards:1})
  const read=part=>readFileSync(join(out,'cards',part.prefix+'.'+part.sha256+'.ndjson'))
  assert.deepEqual(read(index.shards[0]),reference([' '+encode(linkedParents[0])+'\r\n'],original.flatMap(r=>r.cards)))
  assert.deepEqual(read(index.shards[255]),Buffer.from(' '+encode(linkedParents[1])+'\r\n'))
  const saved=inventory(out)
  await assert.rejects(run())
  assert.deepEqual(inventory(out),saved)
  assert.equal(statSync(out).mode&0o777,0o700)
  for(const [path,,mode] of saved)assert.equal(mode&0o777n,['cards','sources'].includes(path)?0o700n:0o600n)
})

test('ordinary builds never opt into carry through options or extra arguments',async t=>{
  const {root,options,controls,out}=carried(t)
  for(const at of [middle,cutoff]){
    controls.at=at
    await assert.rejects(buildCandidate({...options,carried:true,hours:168,kind:'map-local-carry-v1'},true),/Invalid/)
    assert.deepEqual(readdirSync(root),['base'])
  }
  controls.at=later
  const result=await buildCandidate({...options,get carry(){assert.fail('ordinary build read carry')}})
  assert.equal(result.kind,'map-local-candidate-v1')
  assert.equal(result.built,later)
  assert(!('carry' in result))
  assert(!('carry' in JSON.parse(readFileSync(join(out,'join-summary.json')))))
})

test('carry requires exactly three distinct lower-case SHA-256 fields separate from the new index',async t=>{
  const {root,run,digest,carry,calls}=carried(t)
  const {decision,prior,summary}=carry
  const invalid=[undefined,null,[],true,[decision,prior,summary],Object.create(carry),
    {...carry,extra:1},{...carry,[Symbol()]:true},Object.defineProperty({...carry},'extra',{value:1}),
    Object.defineProperty({...carry},'decision',{enumerable:false}),
    {...carry,get prior(){assert.fail('read untrusted getter')}},new Proxy(carry,{}),
    {decision,prior:decision,summary},{decision:summary,prior,summary},{decision,prior:summary,summary}]
  for(const key of Object.keys(carry)){
    const missing={...carry}
    delete missing[key]
    invalid.push(missing)
    for(const value of [digest,carry[key].toUpperCase(),carry[key].slice(1),carry[key]+'\n','z'.repeat(64),[carry[key]],null])
      invalid.push({...carry,[key]:value})
  }
  for(const value of invalid)await assert.rejects(run({carry:value}),/Invalid or overlapping/)
  assert.deepEqual(calls,[])
  assert.deepEqual(readdirSync(root),['base'])
})

test('carry pins the exact bytes of a regular parent summary with an integral 1..168 hour limit',async t=>{
  const {root,run,carry,calls,path}=carried(t)
  const bytes=readFileSync(path)
  writeFileSync(path,Buffer.concat([bytes,Buffer.from(' ')]))
  await assert.rejects(run(),/Invalid or overlapping/)
  for(const hours of [undefined,0,-1,169,1.5,'24',true,null,[24]]){
    const changed=encode({joined:{sources:1,cards:2},max_reading_age_hours:hours})
    writeFileSync(path,changed)
    await assert.rejects(run({carry:{...carry,summary:sha(changed)}}),/Invalid or overlapping/)
  }
  for(const invalid of ['{"private":',Buffer.from([255]),'null']){
    writeFileSync(path,invalid)
    await assert.rejects(run({carry:{...carry,summary:sha(invalid)}}),/Invalid parent summary|Invalid or overlapping/)
  }
  rmSync(path)
  await assert.rejects(run())
  mkdirSync(path)
  await assert.rejects(run())
  rmSync(path,{recursive:true})
  const copy=join(root,'copy')
  writeFileSync(copy,bytes)
  symlinkSync(copy,path)
  await assert.rejects(run())
  assert.deepEqual(calls,[])
  assert.deepEqual(readdirSync(root).sort(),['base','copy'])
})

test('carry checks every card and the batch clock independently down to the last decimal',async t=>{
  const {root,run,controls,readings,primary}=carried(t)
  const before=inventory(primary)
  const extra=card(source('Tenant','eu'),5)
  readings[1].cards.push(extra)
  const invalid=['2024-02-29T00:00:00.123456789123456788999Z','2024-03-01T00:00:00.123456789123456789001Z',
    '2024-02-28T23:59:59Z','2024-03-01T00:00:01Z','2024-02-29T24:00:00Z','2024-02-29T12:60:00Z',
    '2024-02-29T12:34:60Z','2024-02-29T18:00:00+00:00','2024-02-29T18:00:00.Z',middle+'\n',
    '2024-02-29',middle.slice(0,-1),'',null,undefined,[middle],Date.parse(middle)]
  for(const at of invalid){
    controls.at=middle
    extra.listing.first_seen_at=at
    await assert.rejects(run(),/Invalid or overlapping/)
    extra.listing.first_seen_at=middle
    controls.at=at
    await assert.rejects(run(),/Invalid or overlapping/)
    assert.deepEqual(readdirSync(root),['base'])
  }
  controls.at=cutoff
  extra.listing.first_seen_at=earliest
  assert.equal((await run()).joined.new_cards,3)
  assert.deepEqual(inventory(primary),before)
})

test('carry uses the actual parent window at one and 168 hours across a year boundary',async t=>{
  for(const [hours,start,tooOld] of [[1,'2025-12-31T23:00:00.000Z','2025-12-31T22:59:59.999999Z'],
    [168,'2025-12-25T00:00:00Z','2025-12-24T23:59:59.999999Z']]){
    const {run,readings,controls}=carried(t,{built:old,hours})
    for(const row of readings)row.cards[0].listing.first_seen_at=start
    controls.at=tooOld
    await assert.rejects(run(),/Invalid or overlapping/)
    controls.at=old
    readings[0].cards[0].listing.first_seen_at=tooOld
    await assert.rejects(run(),/Invalid or overlapping/)
    readings[0].cards[0].listing.first_seen_at=old
    assert.equal((await run()).built,old)
  }
})

test('carry rejects normalized dates even when the resulting instant would be inside the window',async t=>{
  const {root,primary,run,readings,controls}=carried(t,{built:'2025-03-02T00:00:00Z'})
  const valid='2025-03-01T18:00:00Z',invalid='2025-02-29T18:00:00Z'
  for(const row of readings)row.cards[0].listing.first_seen_at=valid
  controls.at=invalid
  await assert.rejects(run(),/Invalid or overlapping/)
  controls.at=valid
  readings[0].cards[0].listing.first_seen_at=invalid
  await assert.rejects(run(),/Invalid or overlapping/)
  readings[0].cards[0].listing.first_seen_at=valid
  const path=join(primary,'index.json'),header=JSON.parse(readFileSync(path))
  for(const built_at of [invalid,'2025-03-01T24:00:00Z','2025-03-02T00:00:00+00:00',null]){
    const bytes=encode({...header,built_at})+'\n'
    writeFileSync(path,bytes)
    await assert.rejects(run({digest:sha(bytes)}))
  }
  assert.deepEqual(readdirSync(root),['base'])
})

test('carry rejects overlapping URLs, IDs and sources and a substituted compiled source',async t=>{
  const fixture=carried(t,{parents:linkedParents})
  const {primary,readings,controls,approved}=fixture
  const before=inventory(primary)
  const duplicate=reading(baseBoard.board,baseBoard.region,7)
  duplicate.cards[0].listing.first_seen_at=middle
  approved.set(duplicate.url,baseBoard)
  await rejectOverlap(fixture,[duplicate])
  for(const patch of [{id:id(1)},{id:id(lastId)},{id:readings[0].cards[0].id},
    {url:'https://JOBS.example:443/roles/open/#new'},{url:'https://jobs.example/roles/closed?ref=new'}]){
    const rows=structuredClone(readings)
    Object.assign(rows[1].cards[0],patch)
    await rejectOverlap(fixture,rows)
  }
  controls.sources=([a,b])=>[a,{...b,board:'Another'}]
  await rejectOverlap(fixture,readings)
  assert.deepEqual(inventory(primary),before)
})

test('carry discards only its stage on policy loss or cancellation, including at the synchronous barrier',async t=>{
  const {root,run,primary,policy}=carried(t)
  const before=inventory(primary)
  for(const limit of [1,2,3]){
    let count=0
    const reject=()=>{if(++count===limit)throw Error('Approval withdrawn')}
    await assert.rejects(run({policy:{requireCandidates:reject,assertCurrent:reject}}),/Approval withdrawn/)
    assert.equal(count,limit)
    assert.deepEqual(readdirSync(root),['base'])
  }
  for(const override of [{requireCandidates:()=>false},{assertCurrent:()=>false},{assertCurrent:async()=>true}]){
    await assert.rejects(run({policy:{...policy,...override}}),/Invalid or overlapping/)
    assert.deepEqual(readdirSync(root),['base'])
  }
  const controller=new AbortController()
  policy.assertCurrent=()=>controller.abort()
  await assert.rejects(run({signal:controller.signal}),{name:'AbortError'})
  assert.deepEqual(readdirSync(root),['base'])
  assert.deepEqual(inventory(primary),before)
})

test('carry rechecks both parent byte strings and proof roles after the final policy check',async t=>{
  const {root,run,primary,policy,carry,path,calls}=carried(t)
  const index=join(primary,'index.json')
  for(const file of [index,path]){
    const bytes=readFileSync(file),changed=Buffer.concat([bytes,Buffer.from(' ')])
    policy.assertCurrent=()=>writeFileSync(file,changed)
    await assert.rejects(run(),/Invalid or overlapping/)
    assert.deepEqual(readFileSync(file),changed)
    assert.deepEqual(readdirSync(root),['base'])
    writeFileSync(file,bytes)
  }
  policy.assertCurrent=()=>{[carry.decision,carry.prior]=[carry.prior,carry.decision]}
  await assert.rejects(run(),/Invalid or overlapping/)
  const copy=join(root,'copy')
  policy.assertCurrent=()=>{
    writeFileSync(copy,readFileSync(path))
    rmSync(path)
    symlinkSync(copy,path)
  }
  await assert.rejects(run())
  assert.equal(calls.length,8)
  assert.deepEqual(readdirSync(root).sort(),['base','copy'])
})

test('carry rejects a serialized card that loses or replaces its validated observation',async t=>{
  const {root,primary,run,readings}=carried(t)
  const before=inventory(primary)
  const listing=readings[1].cards[0].listing
  for(const first_seen_at of [undefined,earliest]){
    listing.toJSON=()=>({state:listing.state,first_seen_at})
    await assert.rejects(run(),/Invalid or overlapping/)
    assert.deepEqual(readdirSync(root),['base'])
  }
  assert.deepEqual(inventory(primary),before)
})

test('carry pins the original observations across the first approval',async t=>{
  const {run,policy,readings,root}=carried(t)
  policy.requireCandidates=()=>{readings[1].cards[0].listing.first_seen_at=cutoff}
  await assert.rejects(run(),/Invalid or overlapping/)
  assert.deepEqual(readdirSync(root),['base'])
})

test('carry checks every first_seen_at in a card and preserves its location',async t=>{
  const {root,run,readings}=carried(t)
  const next=readings[0].cards[0]
  next.first_seen_at='2024-02-28T00:00:00Z'
  await assert.rejects(run(),/Invalid or overlapping/)
  assert.deepEqual(readdirSync(root),['base'])
  delete next.first_seen_at
  next.toJSON=()=>({...next,first_seen_at:middle,listing:{state:'listed'}})
  await assert.rejects(run(),/Invalid or overlapping/)
  assert.deepEqual(readdirSync(root),['base'])
})
