import {test} from 'node:test'
import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {compareCatalogs} from '../catalog-change.mjs'
import {sha} from '../catalog-source.mjs'

const script=fileURLToPath(new URL('../catalog-change.mjs',import.meta.url))
const reader=fileURLToPath(new URL('../catalog-source.mjs',import.meta.url))
const marker='PRIVATE_SYNTHETIC'
const error='Catalog comparison failed'
const board=(ats,name,region)=>({kind:'employer_board',ats,board:marker+name,region})
const card=(source,hex,state='listed')=>({
  id:'jc_'+hex.padEnd(24,'0'),listing:{state},source:{...source,posting_id:marker+hex},
  title:marker+' 雪',url:'https://synthetic.invalid/'+marker+'/'+hex
})
const lines=rows=>rows.map(row=>JSON.stringify(row)+'\n').join('')
const path=(dir,kind,part)=>join(dir,kind,part.prefix+'.'+part.sha256+'.ndjson')
function scratch(t){
  const root=mkdtempSync(join(tmpdir(),marker+'-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  return root
}
function fragment(dir,kind,prefix,body,n){
  const part={prefix,sha256:sha(body),bytes:Buffer.byteLength(body),[kind]:n}
  writeFileSync(path(dir,kind,part),body)
  return part
}
function save({dir,index,summary}){
  writeFileSync(join(dir,'index.json'),JSON.stringify(index)+'\n')
  writeFileSync(join(dir,'join-summary.json'),JSON.stringify(summary))
}
function publish(root,name,boards,cards){
  const dir=join(root,name)
  mkdirSync(dir)
  const active=rows=>rows.filter(c=>c.listing.state==='listed').length
  const sources=boards.map(b=>{
    const rows=cards.filter(({source:s})=>s.board===b.board&&s.ats===b.ats&&s.region===b.region)
    return {...b,listed:active(rows),not_listed:rows.length-active(rows)}
  })
  function parts(kind,rows,key){
    mkdirSync(join(dir,kind))
    const groups=Map.groupBy(rows,key)
    return Array.from({length:256},(_,i)=>{
      const prefix=i.toString(16).padStart(2,'0'),group=groups.get(prefix)??[]
      return fragment(dir,kind,prefix,lines(group),group.length)
    })
  }
  const index={contracts:{index:'2.0',job_card:'1.0'},shard_prefix_length:2,source_prefix_length:2,
    built_at:'2026-03-01T10:00:00Z',totals:{sources:boards.length,listed:active(cards),
      not_listed:cards.length-active(cards),other_states:0},
    source_files:parts('sources',sources,()=>'00'),shards:parts('cards',cards,c=>c.id.slice(3,5))}
  const summary={joined:{sources:boards.length,cards:cards.length}}
  save({dir,index,summary})
  const hash=sha(readFileSync(join(dir,'index.json')))
  return {dir,index,summary,hash,sources}
}

function cli(root,...args){
  return spawnSync(process.execPath,['--permission','--allow-fs-read='+script,'--allow-fs-read='+reader,
    '--allow-fs-read='+root,script,...args],{env:{},encoding:'utf8',cwd:root})
}
const zero={oldBoards:0,boards:0,absent:0,appeared:0,previous:0,now:0,common:0,added:0,lost:0,
  leftWithSource:0,addedWithSource:0,withdrawn:0,returned:0,disappeared:0,newIds:0}

test('a flat balance can hide board changes, withdrawals, returns and missing ids',t=>{
  const root=scratch(t),keep=board('lever','Keep'),us=board('lever','Regional','us'),
    eu=board('lever','Regional','eu'),stable=board('greenhouse','Stable')
  const gone=board('ashby','Gone'),fresh=board('workable','Fresh')
  const before=publish(root,'old',[keep,us,stable,gone,board('ashby','Empty')],[
    card(keep,'00b'),card(keep,'00a'),card(keep,'00c','not_listed'),card(keep,'40d'),
    card(keep,'41e','not_listed'),card(keep,'ffe','not_listed'),card(us,'fe1'),
    card(us,'fe2','not_listed'),card(gone,'80a'),card(stable,'ff3')
  ])
  const after=publish(root,'new',[fresh,board('workable','Empty'),stable,eu,keep],[
    card(keep,'00a'),card(keep,'00c'),card(keep,'00b','not_listed'),card(keep,'42f'),
    card(keep,'43e','not_listed'),card(keep,'ffe','not_listed'),card(eu,'ff1'),
    card(eu,'ff2','not_listed'),card(fresh,'80b'),card(stable,'ff3')
  ])
  const expected={from:before.hash,to:after.hash,totals:{
    oldBoards:5,boards:5,absent:3,appeared:3,previous:6,now:6,common:2,added:4,lost:4,
    leftWithSource:2,addedWithSource:2,withdrawn:1,returned:1,disappeared:3,newIds:3
  },bySystem:[
    {provider:'ashby',...zero,oldBoards:2,absent:2,previous:1,lost:1,leftWithSource:1,disappeared:1},
    {provider:'greenhouse',...zero,oldBoards:1,boards:1,previous:1,now:1,common:1},
    {provider:'lever',oldBoards:2,boards:2,absent:1,appeared:1,previous:4,now:4,common:1,
      added:3,lost:3,leftWithSource:1,addedWithSource:1,withdrawn:1,returned:1,disappeared:2,newIds:2},
    {provider:'workable',...zero,boards:2,appeared:2,now:1,added:1,addedWithSource:1,newIds:1}
  ]}
  const result=compareCatalogs(before.dir,after.dir)
  assert.deepEqual(result,expected)
  const run=cli(root,before.dir,after.dir)
  assert.equal(run.status,0,run.stderr)
  assert.equal(run.stderr,'')
  assert.equal(run.stdout,JSON.stringify(result)+'\n')
  assert.doesNotMatch(run.stdout,/PRIVATE_SYNTHETIC|https:|jc_|2026-/)
})

test('unchanged active ids, empty systems and reordered fragments are counted exactly once',t=>{
  const root=scratch(t),a=board('lever','Same','us'),b=board('lever','Same','eu')
  const empty=board('ashby','None'),cards=[card(a,'001'),card(b,'002'),card(a,'003','not_listed')]
  const base=publish(root,'base',[a,b,empty],cards)
  const reordered=publish(root,'reordered',[empty,b,a],[...cards].reverse())
  const expected={from:base.hash,to:base.hash,
    totals:{...zero,oldBoards:3,boards:3,previous:2,now:2,common:2},
    bySystem:[{provider:'ashby',...zero,oldBoards:1,boards:1},
      {provider:'lever',...zero,oldBoards:2,boards:2,previous:2,now:2,common:2}]}
  assert.deepEqual(compareCatalogs(base.dir,base.dir),expected)
  assert.notEqual(base.hash,reordered.hash)
  assert.deepEqual(compareCatalogs(base.dir,reordered.dir),{...expected,to:reordered.hash})
})

test('a supplement fills an empty shard and a shared one, leaving the base intact',t=>{
  const root=scratch(t),a=board('lever','Original'),b=board('lever','Extra')
  const cards=[card(a,'001'),card(a,'003','not_listed')]
  const base=publish(root,'base',[a],cards)
  const next=publish(root,'candidate',[a,b],[...cards,card(b,'002'),card(b,'ff4')])
  // Some source records only carry a listed count.
  delete next.sources[1].not_listed
  next.index.source_files[0]=fragment(next.dir,'sources','00',lines(next.sources),2)
  next.index.built_at='2026-03-02T10:00:00Z'
  next.summary={kind:'map-local-candidate-v1',base:base.hash,candidate:sha(JSON.stringify(next.index)+'\n'),
    joined:{...next.summary.joined,new_cards:2,new_sources:1}}
  save(next)
  const totals={...zero,oldBoards:1,boards:2,appeared:1,previous:1,now:3,common:1,
    added:2,addedWithSource:2,newIds:2}
  assert.deepEqual(compareCatalogs(base.dir,next.dir),{from:base.hash,to:next.summary.candidate,
    totals,bySystem:[{provider:'lever',...totals}]})
  const reverse=compareCatalogs(next.dir,base.dir)
  assert.deepEqual(reverse.totals,{...zero,oldBoards:2,boards:1,absent:1,previous:3,now:1,
    common:1,lost:2,leftWithSource:2,disappeared:2})
  assert.equal(sha(readFileSync(join(base.dir,'index.json'))),base.hash)
})

test('a retained board with no active ids still distinguishes withdrawal from disappearance',t=>{
  const root=scratch(t),a=board('lever','A'),b=board('lever','B')
  const old=publish(root,'old',[a,b],[card(a,'001'),card(a,'ff1'),card(b,'ff2')])
  const now=publish(root,'new',[a,b],[card(a,'001','not_listed'),card(b,'ff2')])
  const same={...zero,oldBoards:2,boards:2,common:1}
  assert.deepEqual(compareCatalogs(old.dir,now.dir).totals,{
    ...same,previous:3,now:1,lost:2,withdrawn:1,disappeared:1})
  assert.deepEqual(compareCatalogs(now.dir,old.dir).totals,{
    ...same,previous:1,now:3,added:2,returned:1,newIds:1})
})

function rejects(a,b){
  assert.throws(()=>compareCatalogs(a.dir,b.dir),{message:error})
}

test('the same id cannot change source, region or posting even while inactive',t=>{
  const root=scratch(t),a=board('lever','Shared','us'),b=board('lever','Shared','eu')
  const original=card(a,'00a','not_listed'),active=card(b,'00b')
  const base=publish(root,'base',[a,b],[original,active])
  const moved=publish(root,'other',[a,b],[card(b,'00a','not_listed'),active])
  rejects(base,moved)
  const renamed=structuredClone(original)
  renamed.source.posting_id='different'
  const mixed=publish(root,'mixed',[a,b],[renamed,active])
  rejects(mixed,base)
})

test('duplicate sources, repeated inactive ids and unknown sources invalidate the whole comparison',t=>{
  const root=scratch(t),a=board('lever','A'),b=board('lever','B')
  const active=card(a,'002'),inactive=card(b,'003','not_listed')
  const base=publish(root,'base',[a,b],[active,inactive])
  const duplicate=publish(root,'duplicate',[a,b],[active,inactive,inactive])
  rejects(duplicate,base)
  rejects(base,publish(root,'unknown',[a],[active,inactive]))
  rejects(base,publish(root,'duplicate-board',[a,b,b],[active,inactive]))
  rejects(base,publish(root,'bad-provider',[a,board('https://synthetic.invalid','X')],[active]))
})

test('reconcile both listing states per board and globally even when the sum of cards agrees',t=>{
  const root=scratch(t),a=board('lever','A'),b=board('lever','B')
  const cards=[card(a,'001'),card(b,'ff1','not_listed')]
  const base=publish(root,'base',[a,b],cards),cut=publish(root,'changed',[a,b],cards)
  const index=cut.index
  for(const field of ['listed','not_listed','other_states']){
    const sources=cut.sources.map(s=>({...s,[field]:1-(s[field]??0)}))
    cut.index={...index,source_files:[...index.source_files]}
    cut.index.source_files[0]=fragment(cut.dir,'sources','00',lines(sources),2)
    save(cut)
    rejects(base,cut)
  }
  for(const totals of [{listed:2,not_listed:0},{listed:1,not_listed:0},{other_states:1},{sources:3},{cards:3}]){
    cut.index={...index,totals:{...index.totals,...totals}}
    save(cut)
    rejects(cut,base)
  }
  cut.index=index
  cut.summary.joined.cards++
  save(cut)
  rejects(base,cut)
})

test('validate id routing, states, bytes and empty shards even for identical index hashes',t=>{
  const root=scratch(t),a=board('lever','A'),active=card(a,'001'),inactive=card(a,'ff2','not_listed')
  const base=publish(root,'base',[a],[active,inactive]),cut=publish(root,'other',[a],[active,inactive])
  const index=cut.index
  const corrupt=(prefix,body,n)=>{
    cut.index={...index,shards:[...index.shards]}
    cut.index.shards[parseInt(prefix,16)]=fragment(cut.dir,'cards',prefix,body,n)
    save(cut)
    rejects(base,cut)
  }
  // A repeated id in another pair must not look like a different card.
  corrupt('ff',lines([{...inactive,id:active.id}]),1)
  corrupt('ff',lines([{...inactive,id:'invalid'}]),1)
  corrupt('ff',lines([card(a,'ff2','unknown')]),1)
  corrupt('ff',Buffer.from([0xff,10]),1)
  corrupt('80',' \n',0)
  cut.index=index
  save(cut)
  const file=path(cut.dir,'cards',index.shards[255])
  const bytes=readFileSync(file)
  writeFileSync(file,bytes.toString().replace('PRIVATE','CHANGED'))
  assert.equal(readFileSync(file).length,bytes.length)
  rejects(cut,base)
  rejects(cut,cut)
  writeFileSync(file,bytes)
  const wrong={...index.shards[1],sha256:'0'.repeat(64)}
  writeFileSync(path(cut.dir,'cards',wrong),'')
  cut.index.shards[1]=wrong
  save(cut)
  rejects(base,cut)
})

test('check the source bytes and reject out-of-contract fragment names on both sides',t=>{
  const root=scratch(t),a=board('lever','A'),cards=[card(a,'001')]
  const base=publish(root,'base',[a],cards),cut=publish(root,'other',[a],cards)
  const sources=cut.index.source_files,shards=cut.index.shards
  const file=path(cut.dir,'sources',sources[0]),bytes=readFileSync(file)
  writeFileSync(file,bytes.toString().replace('PRIVATE','CHANGED'))
  rejects(base,cut)
  writeFileSync(file,bytes)
  for(const parts of [sources,shards]){
    const saved=parts[255]
    for(const patch of [{prefix:'../'}, {sha256:'../'+marker}, {bytes:1}]){
      parts[255]={...saved,...patch}
      save(cut)
      rejects(cut,base)
    }
    parts[255]=saved
  }
})

test('CLI never prints a partial report, paths, source keys or malformed data on failure',t=>{
  const root=scratch(t),a=board('lever','A'),active=card(a,'ff1')
  const base=publish(root,'base',[a],[active]),cut=publish(root,'other',[a],[active])
  function fails(...args){
    const run=cli(root,...args)
    assert.equal(run.status,1)
    assert.equal(run.stdout,'')
    assert.equal(run.stderr,error+'\n')
  }
  fails(base.dir)
  fails(base.dir,cut.dir,marker)
  fails(join(root,marker),base.dir)
  const part=cut.index.shards[255]
  cut.index.shards[255]=fragment(cut.dir,'cards','ff',marker+'\n',1)
  save(cut)
  fails(base.dir,cut.dir)
  cut.index.shards[255]=part
  cut.index.source_files[0]=fragment(cut.dir,'sources','00',lines([...cut.sources,...cut.sources]),2)
  save(cut)
  fails(cut.dir,base.dir)
  writeFileSync(join(cut.dir,'index.json'),marker)
  fails(base.dir,cut.dir)
})
