import {after,before,test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdirSync,mkdtempSync,realpathSync,renameSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {publication,sha,sourceKey as mapTuple} from '../catalog-source.mjs'
import {registryPresence} from '../intake/registry-presence.mjs'

const board=(ats,board,listed,region='',not_listed=0)=>({kind:'employer_board',ats,board,region,listed,not_listed})
const sources=[
  board('lever','Orchid',3,'us',1),board('lever','Orchid',0,'eu',4),
  board('workday','orchid-labs/wd5/Open_Roles',5),board('workday','orchid-labs/wd72/Open_Roles',0),
  board('oraclecloud','lilac.fa.ocs.oraclecloud.com/Campus_A',2,'',2),
  board('oraclecloud','lilac.fa.ocs.oraclecloud.com/Campus-B',7),
  board('ashby','Other',11),
  {kind:'portal',ats:'portal',board:'Orchid',provider:'one',listed:13,not_listed:3},
  {kind:'portal',ats:'portal',board:'Another',provider:'two',listed:1,not_listed:0}
]
// Stand-in for the operator's official sourceKey. The catalog tuple does
// not carry the same namespace, field order or case normalization.
function sourceKey(source){
  if(source.kind==='portal')return 'portal\n'+source.provider
  return ['board',source.ats,source.region,source.board.toLowerCase()].join('\n')
}
const keys=Object.freeze([
  'board\nlever\nus\norchid','board\nlever\neu\norchid',
  'board\nworkday\n\norchid-labs/wd5/open_roles','board\nworkday\n\norchid-labs/wd72/open_roles',
  'board\noraclecloud\n\nlilac.fa.ocs.oraclecloud.com/campus_a',
  'board\noraclecloud\n\nlilac.fa.ocs.oraclecloud.com/campus-b',
  'board\nlever\nuk\norchid','board\nworkday\n\norchid-labs/wd105/open_roles',
  'board\noraclecloud\n\nlilac.fa.ocs.oraclecloud.com/campus_c','board\nportal\n\norchid'
])
const expected={tracked:10,missing:4,empty:2,active:4,listed:17}
const run=(publication,requested=keys,rule=sourceKey)=>registryPresence({publication,keys:requested,sourceKey:rule})
const path=(dir,kind,part)=>join(dir,kind,part.prefix+'.'+part.sha256+'.ndjson')
function fragment(dir,kind,n,rows){
  const body=rows.map(row=>JSON.stringify(row)+'\n').join('')
  const part={prefix:n.toString(16).padStart(2,'0'),bytes:Buffer.byteLength(body),sha256:sha(body),[kind]:rows.length}
  writeFileSync(path(dir,kind,part),body)
  return part
}

// Reuse the physical empty fragments. Each case gets a freshly validated
// index, with fixed card totals independent of the source rows under test.
let dir,publish
after(()=>{if(dir)rmSync(dir,{recursive:true,force:true})})
before(()=>{
  dir=mkdtempSync(join(realpathSync.native(tmpdir()),'private-presence-'))
  const cards=[]
  for(const {listed,not_listed,...source} of sources){
    for(let i=0;i<listed+not_listed;i++){
      const id='jc_'+cards.length.toString(16).padStart(24,'0')
      cards.push({id,source,listing:{state:i<listed?'listed':'not_listed'}})
    }
  }
  const listed=cards.filter(row=>row.listing.state==='listed').length
  for(const kind of ['sources','cards'])mkdirSync(join(dir,kind))
  const empty=Array.from({length:256},(_,i)=>fragment(dir,'sources',i,[]))
  const shards=Array.from({length:256},(_,i)=>fragment(dir,'cards',i,i===0?cards:[]))
  publish=(rows=sources)=>{
    const files=empty.slice()
    const groups=Map.groupBy(rows,(_,i)=>[0,0,1,128,193,194,225,249,255][i])
    for(const [n,group] of groups)files[n]=fragment(dir,'sources',n,group)
    const totals={sources:rows.length,cards:cards.length,listed,not_listed:cards.length-listed,other_states:0}
    const index={contracts:{index:'2.0',job_card:'1.0'},shard_prefix_length:2,source_prefix_length:2,
      built_at:'2026-03-08T12:00:00Z',totals,source_files:files,shards}
    writeFileSync(join(dir,'index.json'),JSON.stringify(index))
    writeFileSync(join(dir,'join-summary.json'),JSON.stringify({joined:{sources:rows.length,cards:cards.length}}))
    return {dir,...publication(dir)}
  }
})

function rejected(fn){
  assert.throws(fn,error=>{
    assert.ok(error.stack==='Error: Unable to verify registry presence'&&error.stack===error.toString())
    assert.ok(error.cause===undefined&&!Object.keys(error).length)
    return true
  })
}

test('only exact board keys match, with independent regions, instances, sites and zero listings',t=>{
  const cut=publish()
  const cards=join(dir,'cards'),held=join(dir,'held')
  renameSync(cards,held)
  t.after(()=>renameSync(held,cards))
  const calls=[]
  assert.deepEqual(run(cut,keys,row=>{calls.push(row.kind);return sourceKey(row)}),expected)
  assert.equal(calls.length,sources.length)
  assert.deepEqual(run(cut,keys.toReversed()),expected)
  for(const [i,n] of [3,0,5,0,2,7].entries()){
    assert.deepEqual(run(cut,[keys[i]]),{tracked:1,missing:0,empty:Number(n===0),active:Number(n>0),listed:n})
  }
  assert.deepEqual(run(cut,keys.slice(6)),{tracked:4,missing:4,empty:0,active:0,listed:0})
  assert.deepEqual(run(cut,[]),{tracked:0,missing:0,empty:0,active:0,listed:0})
  rejected(()=>run(cut,keys,mapTuple))
})

test('the request is a dense list of at most 5000 unique, complete registry keys',()=>{
  const cut=publish()
  const full=Array.from({length:5000},(_,i)=>'board\nashby\n\nother'+i)
  full[4999]=keys[1]
  assert.deepEqual(run(cut,full),{tracked:5000,missing:4999,empty:1,active:0,listed:0})
  let touched=false
  const getter=Object.defineProperty([keys[0]],0,{get(){touched=true;return keys[0]}})
  const proxy=new Proxy([],{get(){touched=true;return 0}})
  for(const list of [null,{},new Set(keys),new Array(1),getter,proxy,[...full,keys[0]],[keys[1],keys[1]],
    [undefined],[1],[''],['portal\none'],['board\nx\naccount'],['board\nx\n\n'],
    ['board\nworkday\n\ntenant//site'],['board\nworkday\n\ntenant/wd5/../site'],
    ['board\nx\n\nhttps://private.example/'],['board\nx\n\na\nb'],['board\nx\n\n\ud800'],[keys[0]+' ']]){
    rejected(()=>run(cut,list,()=>{touched=true}))
  }
  assert.equal(touched,false)
  rejected(()=>registryPresence())
  rejected(()=>run({...cut,dir:undefined}))
  rejected(()=>registryPresence({publication:cut,sourceKey}))
  rejected(()=>registryPresence({publication:cut,keys}))
})

test('invalid or asynchronous identity rules cannot disclose records or yield partial counts',()=>{
  const cut=publish()
  const privateError=()=>Error(cut.dir+' '+keys[0]+' https://private.example/')
  for(const rule of [null,{},async()=>{throw privateError()},()=>Promise.reject(privateError()),
    ()=>null,()=>'',()=>mapTuple(sources[0]),()=>({key:keys[0]}),()=>{throw privateError()},
    row=>row.kind==='portal'?'board\nportal\n\nother':sourceKey(row),
    row=>row.ats==='ashby'?'portal\none':sourceKey(row),
    row=>{if(row.provider==='two')throw privateError();return sourceKey(row)}]){
    rejected(()=>run(cut,keys,rule))
  }
})

test('registry collisions fail even for untracked boards and portals in separate fragments',()=>{
  for(const [i,row] of [[6,board('lever','ORCHID',11,'us')],[8,{...sources[8],provider:'one'}]]){
    const cut=publish(sources.with(i,row))
    rejected(()=>run(cut,[keys[3]]))
  }
})

test('swapped regions, instances or sites contradict the source even with distinct keys and equal totals',()=>{
  const cut=publish()
  for(const [a,b] of [[0,1],[2,3],[4,5]]){
    const swapped=row=>{
      const key=sourceKey(row)
      return key===keys[a]?keys[b]:key===keys[b]?keys[a]:key
    }
    rejected(()=>run(cut,[keys[a]],swapped))
  }
  rejected(()=>run(cut,[],row=>row.ats==='ashby'?'board\nother\n\nother':sourceKey(row)))
  // Only the injected function chooses the canonical case. Do not silently
  // normalize a requested key to make it match the same tenant.
  const exact=row=>row.ats==='ashby'?'board\nashby\n\nOther':sourceKey(row)
  assert.deepEqual(run(cut,['board\nashby\n\nother','board\nashby\n\nOther'],exact),
    {tracked:2,missing:1,empty:0,active:1,listed:11})
})

test('all source counters must be safe and agree with the index, including withdrawals and portals',()=>{
  // publication() verifies the layout, not the values of these counters.
  const optional=structuredClone(sources)
  delete optional[2].not_listed
  delete optional[2].region
  assert.deepEqual(run(publish(optional)),expected)
  for(const [a,b] of [
    [{listed:-1},{listed:15}],[{listed:0.5},{listed:13.5}],
    [{not_listed:-1},{not_listed:4}],[{not_listed:0.5},{not_listed:2.5}],
    [{listed:'1'},{}],[{listed:null},{}],[{listed:Number.MAX_SAFE_INTEGER+1},{}],
    [{other_states:1},{}],[{not_listed:null},{}],[{listed:2},{}],[{not_listed:1},{}],
    [{kind:'unknown'},{}]
  ]){
    const rows=sources.with(8,{...sources[8],...a}).with(7,{...sources[7],...b})
    const cut=publish(rows)
    rejected(()=>run(cut,[]))
  }
  const cut=publish()
  cut.boards.set(mapTuple(sources[0]),0)
  rejected(()=>run(cut))
})

test('a repeated empty prefix cannot replace a different fragment even with equal digests and totals',()=>{
  const cut=publish()
  const {source_files:files,totals}=cut.index
  assert.equal(files[2].sha256,files[3].sha256)
  for(const source_files of [files.slice(1),[...files,files[2]],files.with(3,files[2]),
    files.with(2,{...files[2],sources:1}),files.with(2,{...files[2],sources:-1}),
    files.with(2,{...files[2],bytes:1}),files.with(2,{...files[2],prefix:'../'})]){
    rejected(()=>run({...cut,index:{...cut.index,source_files}}))
  }
  for(const change of [{listed:totals.listed+1,not_listed:totals.not_listed-1},{sources:totals.sources+1},
    {other_states:1},{cards:0},{not_listed:-1},{sources:0.5},{listed:'42'},{listed:Number.MAX_SAFE_INTEGER}]){
    rejected(()=>run({...cut,index:{...cut.index,totals:{...totals,...change}}}))
  }
})

test('reread even the final untracked fragment and empty files, without leaking paths or JSON',t=>{
  const cut=publish()
  const files=cut.index.source_files
  const last=path(cut.dir,'sources',files.at(-1))
  const changed=JSON.stringify({...sources.at(-1),provider:'bad'})+'\n'
  assert.equal(Buffer.byteLength(changed),files.at(-1).bytes)
  writeFileSync(last,changed)
  rejected(()=>run(cut,[keys[0]]))
  const restored=publish()
  assert.deepEqual(run(restored),expected)
  const malformed='{"private-synthetic":\n'
  const bad={...files[255],sha256:sha(malformed),bytes:Buffer.byteLength(malformed)}
  writeFileSync(path(dir,'sources',bad),malformed)
  rejected(()=>run({...cut,index:{...cut.index,source_files:files.with(255,bad)}}))
  const empty=path(dir,'sources',files[254])
  rmSync(empty)
  t.after(()=>writeFileSync(empty,''))
  rejected(()=>run(restored,[]))
  rejected(()=>run({...cut,dir:join(cut.dir,'private-synthetic-path')}))
})
