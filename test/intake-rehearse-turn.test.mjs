import {after,test} from 'node:test'
import assert from 'node:assert/strict'
import {registerHooks} from 'node:module'
import {chmodSync,existsSync,mkdirSync,mkdtempSync,readFileSync,rmSync,symlinkSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {sha} from '../catalog-source.mjs'
import {indexes} from '../map-edition.mjs'
import {activeDelivery as readDelivery} from '../intake/consolidate.mjs'
import {performTurn} from '../intake/operator-turn.mjs'
import {openProviderJournal} from '../intake/provider-journal.mjs'

// The production decision reader, journal, seals and pointer checks run here.
// Substitute the registry round trip and catalog writer. For supplement
// cases only, supply the readings normally verified by activeDelivery.
const moduleUrl=new URL('../intake/rehearse-turn.mjs',import.meta.url)
const hooks=registerHooks({resolve(name,context,next){
  if(context.parentURL===moduleUrl.href&&['./registry-review.mjs','./candidate-catalog.mjs','./consolidate.mjs'].includes(name))
    return {url:import.meta.url,shortCircuit:true}
  return next(name,context)
}})
after(()=>hooks.deregister())
let verify,write,delivery
export const activeDelivery=opts=>delivery(opts)
export const prepareRegistryReview=opts=>verify(opts)
export const buildCandidate=opts=>write(opts)
const rehearseTurn=async opts=>(await import(moduleUrl)).rehearseTurn(opts)
const reopenTurn=async opts=>(await import(moduleUrl)).reopenTurn(opts)
const staleDecision={message:'Invalid or stale local candidate decision'}

const hash='f'.repeat(24),date='2026-03-19T13:22:05Z'
const earlier='2026-03-19T13:22:04Z',later='2026-03-19T13:22:06Z'
const oldMap='e'.repeat(24),oldDate='2026-03-18T11:22:05Z'
const archived='2026-03-18T14:22:05Z',firstSeen='2026-03-17T09:00:00.123400Z'
const save=(path,data)=>writeFileSync(path,JSON.stringify(data)+'\n',{mode:0o600})
const parse=file=>JSON.parse(readFileSync(file,'utf8'))
const digest=path=>sha(readFileSync(path))

async function sample(t,{built=date,acquired=[[later],[later]],prior=[],carry=0,hours=24}={}){
  const root=mkdtempSync(join(tmpdir(),'candidate-review-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  function sub(name){
    const path=join(root,name)
    mkdirSync(path,{mode:0o700})
    return path
  }
  const registryRoot=sub('registry'),primary=sub('input'),operator=sub('operator')
  const editions=sub('editions'),directory=sub('turns')
  const file=join(root,'decision.json'),out=join(root,'staged'),pointer=join(operator,'trial.json')
  const active=prior.length?'d'.repeat(24):hash
  save(pointer,{id:active,base:hash})
  save(join(primary,'index.json'),{built_at:built})
  const base=digest(join(primary,'index.json'))
  const oldBase=sha(JSON.stringify({built_at:oldDate})+'\n')
  const summary=join(primary,'join-summary.json')
  function closed(id,digestOfIndex,metadata){
    const part=sub('editions/'+id),files={}
    save(join(part,'slugs.json'),{})
    for(const name of indexes){
      writeFileSync(join(part,name+'.sqlite'),'')
      files[name]={bytes:0}
    }
    const path=join(part,'manifest.json')
    save(path,{schema:1,id,hash:digestOfIndex,...metadata,slugs:digest(join(part,'slugs.json')),files})
    return path
  }
  const manifest=closed(hash,base,carry?{built,parent:oldMap}:{})
  const oldManifest=carry?closed(oldMap,oldBase,{built:oldDate}):undefined
  if(carry)save(summary,{max_reading_age_hours:hours})
  const policy={snapshot:{revision:1},assertCurrent(){},async requireCandidates(){}}
  const turns=[],calls=[],previous=[]
  const journal=openProviderJournal(join(directory,'journal.sqlite'))
  try{
    for(const [i,stamps] of acquired.entries()){
      const id=['zinnia','amaranth'][i]??'garden-'+i
      const key='board\nworkable\n\n'+id,url='https://apply.workable.com/'+id
      const issuedAt=new Date().toISOString(),channel=i?'web':'scanner'
      const rows=[{id:'sample-'+id,key,url,channel,decision:'eligible',receivedAt:issuedAt}]
      const input={id,issuedAt,base:i<carry?oldBase:base,rows,present:[],limit:1,maxRequests:6}
      const args={input,policy,journal,existing:()=>[],output:directory,
        async collect({onBegin,onResult}){
          onBegin({key,provider:'workable'})
          const event={key,reason:'complete',started:1,finished:2}
          const cards=stamps.map((first_seen_at,j)=>{
            const n=i*500+j+1
            return {id:'jc_'+String(n).padStart(24,'0'),url:url+'/j/'+n,
              source:{kind:'employer_board',ats:'workable',board:id,posting_id:String(n)},
              title:'Test '+n,employer:{name:id},locations:['London'],
              listing:{state:'listed',first_seen_at}}
          })
          onResult(event,{key,url,profile:{name:id,domain:null},cards})
          return {summary:{sent:1},results:[event]}
        }}
      const {signature}=await performTurn(args)
      await performTurn({...args,approval:signature})
      const review=join(directory,id,'review.json')
      const {sha256}=parse(review).review[0]
      turns.push({id,signature,reviewDigest:digest(review),selected:[{key,sha256}]})
      if(prior[i]){
        const row=parse(join(directory,id,sha256+'.json'))
        for(const [j,card] of row.cards.entries())card.listing.first_seen_at=prior[i][j]
        previous.push(row)
      }
    }
  }finally{journal.close()}
  const doc={kind:'map-local-decision-v1',day:date.slice(0,10),base,map:hash,active,turns:turns.slice(carry)}
  if(carry){
    doc.kind='map-local-decision-v2'
    doc.carry={base:oldBase,map:oldMap,turns:turns.slice(0,carry)}
  }
  save(file,doc)
  delivery=prior.length?()=>({current:parse(pointer),readings:previous}):readDelivery
  verify=({boards})=>{calls.push('registry');return {accepted:boards,review:[]}}
  write=({policy,readings})=>{
    policy.assertCurrent()
    calls.push(readings.map(x=>x.profile.name))
    return {kind:'map-local-candidate-v1'}
  }
  const args={file,operator,primary,editions,directory,registryRoot,policy}
  return {args,calls,out,pointer,stage:{...args,out,approval:digest(file)},previous,manifest,oldManifest,summary}
}

test('two archived turns produce one deterministic, separately approved local selection',async t=>{
  const {args,calls,stage,out,pointer}=await sample(t)
  const before=digest(pointer)
  const checked=await rehearseTurn(args)
  assert.equal(checked.state,'checked')
  assert.equal(checked.decision,stage.approval)
  assert.equal(checked.jobs,2)
  assert.equal(checked.boards,2)
  assert.equal(checked.turns,2)
  assert(!existsSync(out))
  assert.deepEqual(calls,['registry'])
  const result=await rehearseTurn(stage)
  assert.equal(result.state,'staged-locally')
  assert.deepEqual(calls,['registry','registry',['amaranth','zinnia']])
  assert.equal(digest(pointer),before)
  assert(!JSON.stringify(result).includes('amaranth'))
})

test('incomplete review, duplicate boards and foreign cuts are never staged',async t=>{
  const {args,stage,calls}=await sample(t)
  const doc=parse(args.file)
  for(const plan of [{...stage,approval:undefined},{...args,approval:stage.approval},
    {...stage,approval:'1'.repeat(64)},{...args,signal:AbortSignal.abort()}])
    await assert.rejects(rehearseTurn(plan))
  for(const change of [{kind:'official'},{turns:[]},{base:'2'.repeat(64)},{active:'e'.repeat(24)},
    {day:'2026-02-31'},{turns:[doc.turns[0],doc.turns[0]]},{url:'not allowed'},
    {turns:[doc.turns[0],{...doc.turns[1],selected:doc.turns[0].selected}]},
    {turns:[{...doc.turns[0],reviewDigest:'4'.repeat(64)}]}]){
    save(args.file,{...doc,...change})
    await assert.rejects(rehearseTurn(args))
  }
  writeFileSync(args.file,'{"private marker":')
  await assert.rejects(rehearseTurn(args),{message:'Invalid or stale local candidate decision'})
  save(args.file,doc)
  chmodSync(args.file,0o644)
  await assert.rejects(rehearseTurn(args))
  assert.deepEqual(calls,[])
})

test('a provider still in review prevents a partial candidate and no target can be inside an input',async t=>{
  const {args,stage,calls}=await sample(t)
  for(const path of [args.primary,args.operator,args.registryRoot,args.directory,args.editions])
    await assert.rejects(rehearseTurn({...stage,out:join(path,'new')}))
  assert(calls.every(c=>c==='registry'))
  verify=({boards})=>({accepted:boards.slice(1),review:[boards[0].key]})
  await assert.rejects(rehearseTurn(stage))
  assert(calls.every(c=>c==='registry'))
})

test('the last writer barrier catches concurrent operator or base changes',async t=>{
  for(const which of ['operator','decision','catalog']){
    const {args,stage,pointer}=await sample(t)
    let invoked=false
    write=({policy})=>{
      invoked=true
      if(which==='operator')save(pointer,{base:hash,id:'9'.repeat(24)})
      if(which==='decision')save(args.file,{...parse(args.file),day:'2026-03-20'})
      if(which==='catalog')save(join(args.primary,'index.json'),{})
      policy.assertCurrent()
    }
    await assert.rejects(rehearseTurn(stage))
    assert(invoked)
  }
})

async function rejectClocks({args,stage,calls,out,pointer,decision=stage.approval}){
  const before=digest(pointer)
  await assert.rejects(reopenTurn({...args,approval:stage.approval}),staleDecision)
  for(const plan of [args,stage]){
    await assert.rejects(rehearseTurn(plan),staleDecision)
    assert.deepEqual(calls,[])
    assert(!existsSync(out))
    assert.equal(digest(pointer),before)
    assert.equal(digest(args.file),decision)
  }
}

test('every acquisition must follow the parent, even on a board with a newer posting',async t=>{
  for(const acquired of [
    [[earlier],[later]],[[later],[date]],[[later,earlier],[later]],
    [[later],['2026-03-19T13:22:05.000Z',later]]
  ])await rejectClocks(await sample(t,{acquired}))
  // An old first sighting must not excuse a stale reread of the same board.
  await rejectClocks(await sample(t,{acquired:[[date],[later]],prior:[[earlier]]}))
})

test('restoring all first sightings must still leave a later writer clock',async t=>{
  for(const latest of [earlier,date,'2026-03-19T13:22:05.000999Z'])
    await rejectClocks(await sample(t,{prior:[[earlier],[earlier,latest]],acquired:[[later],[later,later]]}))
})

test('a later unselected supplement board cannot advance the candidate clock',async t=>{
  const fixture=await sample(t,{prior:[[earlier],[later]]})
  const {args,stage}=fixture,doc=parse(args.file)
  save(args.file,{...doc,turns:[doc.turns[0]]})
  stage.approval=digest(args.file)
  await rejectClocks(fixture)
})

test('an advancing board preserves earlier verified sightings and the original evidence',async t=>{
  const first='2026-03-18T10:00:00.123400Z'
  const {args,stage,calls}=await sample(t,{acquired:[[later,later],[later]],prior:[[first,date]]})
  const {turns,base,map,active}=parse(args.file)
  const summary={decision:stage.approval,base,map,active,turns:2,boards:2,jobs:3}
  assert.deepEqual(await rehearseTurn(args),{...summary,state:'checked'})
  write=({readings})=>{
    calls.push(readings.map(r=>r.cards.map(c=>c.listing.first_seen_at)))
    return {kind:'map-local-candidate-v1'}
  }
  assert.deepEqual(await rehearseTurn(stage),{...summary,state:'staged-locally',candidate:{kind:'map-local-candidate-v1'}})
  assert.deepEqual(calls,['registry','registry',[[later],[first,date]]])
  const {readings}=await reopenTurn({...args,approval:stage.approval})
  assert.deepEqual(readings.map(row=>row.cards.map(c=>c.listing.first_seen_at)),[[later],[first,date]])
  for(const {id,selected:[{sha256}]} of turns)
    assert.equal(digest(join(args.directory,id,sha256+'.json')),sha256)
})

test('a later restored posting can advance the batch even when its siblings are older',async t=>{
  const recent='2026-03-19T13:22:05.001Z'
  const {args,stage}=await sample(t,{acquired:[[later],[later,later]],prior:[[earlier],[earlier,recent]]})
  assert.equal((await rehearseTurn(args)).state,'checked')
  assert.equal((await rehearseTurn(stage)).state,'staged-locally')
})

test('compare acquisition fractions exactly but require an advance at the writer precision',async t=>{
  const built='2026-03-19T13:22:05.123400+00:00'
  const newer='2026-03-19T13:22:05.1234000001Z'
  for(const stale of ['2026-03-19T13:22:05.123399999Z','2026-03-19T13:22:05.1234Z'])
    await rejectClocks(await sample(t,{built,acquired:[[stale],[later]]}))
  await rejectClocks(await sample(t,{built,acquired:[[newer],[newer]]}))
  const {args,stage}=await sample(t,{built,acquired:[[newer],[later]]})
  assert.equal((await rehearseTurn(args)).state,'checked')
  assert.equal((await rehearseTurn(stage)).state,'staged-locally')
})

test('invalid UTC dates cannot be normalized into a valid parent or acquisition',async t=>{
  for(const built of [null,[earlier],'2026-02-29T13:22:05Z','2026-03-18T24:00:00Z','2026-03-18',
    '2026-03-19T13:22:05+02:00'])
    await rejectClocks(await sample(t,{built}))
  for(const stamp of [undefined,[later],'2026-04-31T13:22:05Z','2026-03-19T13:22:06'])
    await rejectClocks(await sample(t,{acquired:[[later],[stamp]]}))
})

async function twoDays(t,options){
  const f=await sample(t,{carry:1,acquired:[[archived,date],[later]],prior:[[firstSeen,archived]],...options})
  // Supply an independent approval even for fixtures that check must reject.
  f.decision=digest(f.args.file)
  f.stage.approval=sha(JSON.stringify(['map-local-decision-v2',f.decision,
    parse(f.manifest),parse(f.oldManifest),digest(f.summary)]))
  return f
}

test('v2 joins explicitly selected turns from two closed editions and restores exact dates by ID',async t=>{
  const {args,stage,previous,calls,pointer,out}=await twoDays(t)
  const {base,map,active,turns,carry}=parse(args.file)
  const before=digest(pointer)
  previous[0].cards.reverse()
  const policies=[],roundTrips=[]
  args.policy.requireCandidates=async rows=>{policies.push(rows.map(row=>row.key))}
  verify=({boards,day})=>{
    roundTrips.push({boards,day})
    return {accepted:boards,review:[]}
  }
  const sources=[turns[0],carry.turns[0]].map(turn=>{
    const [{key,sha256}]=turn.selected
    const path=join(args.directory,turn.id,sha256+'.json')
    return {key,url:parse(path).url,path,sha256}
  })
  const checked=await rehearseTurn(args)
  const summary={decision:checked.decision,base,map,active,turns:2,boards:2,jobs:3,carriedBoards:1,carriedJobs:2}
  assert.deepEqual(checked,{...summary,state:'checked'})
  assert.match(checked.decision,/^[0-9a-f]{64}$/)
  assert.equal(checked.decision,stage.approval)
  assert(!existsSync(out))
  assert.deepEqual(calls,[])
  await assert.rejects(rehearseTurn({...stage,approval:undefined}))
  await assert.rejects(rehearseTurn({...stage,approval:digest(args.file)}))
  await assert.rejects(rehearseTurn({...args,approval:checked.decision}))
  write=({policy,readings,digest})=>{
    policy.assertCurrent()
    assert.equal(digest,base)
    calls.push(readings.map(row=>row.cards.map(c=>c.listing.first_seen_at)))
    return {kind:'map-local-candidate-v1'}
  }
  const result=await rehearseTurn({...stage,approval:checked.decision})
  assert.deepEqual(result,{...summary,state:'staged-locally',candidate:{kind:'map-local-candidate-v1'}})
  assert.deepEqual(calls,[[[later],[firstSeen,archived]]])
  const review={boards:sources.map(({key,url})=>({key,url})),day:date.slice(0,10)}
  assert.deepEqual(roundTrips,[review,review])
  for(const {key,path,sha256} of sources){
    assert.equal(policies.flat().filter(k=>k===key).length,2)
    assert.equal(digest(path),sha256)
  }
  assert.equal(digest(pointer),before)
})

test('v2 requires nonempty, exact groups with globally unique turn IDs and board keys',async t=>{
  const {args,stage,calls,out}=await twoDays(t)
  const doc=parse(args.file),{carry,turns:[fresh]}=doc,[old]=carry.turns
  const withoutCarry={...doc}
  delete withoutCarry.carry
  for(const change of [
    withoutCarry,{...doc,kind:'map-local-decision-v1'},{...doc,turns:[]},
    {...doc,carry:null},{...doc,carry:{}},{...doc,carry:{...carry,turns:[]}},
    {...doc,extra:true},{...doc,carry:{...carry,extra:true}},
    {...doc,turns:[{...fresh,selected:[]}]},{...doc,carry:{...carry,turns:[{...old,selected:[]}]}},
    {...doc,turns:[{...fresh,extra:true}]},{...doc,carry:{...carry,turns:[{...old,extra:true}]}},
    {...doc,carry:{...carry,turns:[{...old,selected:[{...old.selected[0],extra:true}]}]}},
    {...doc,turns:[{...fresh,id:old.id}]},{...doc,turns:[{...fresh,selected:old.selected}]},
    {...doc,carry:{...carry,base:doc.base}},{...doc,carry:{...carry,map:doc.map}},
    {...doc,carry:{...carry,map:'base'}},{...doc,carry:{...carry,base:'x'.repeat(64)}}
  ]){
    save(args.file,change)
    for(const plan of [args,{...stage,approval:digest(args.file)}])
      await assert.rejects(rehearseTurn(plan),{message:'Invalid or stale local candidate decision'})
  }
  assert.deepEqual(calls,[])
  assert(!existsSync(out))
})

test('a v2 selection cannot borrow a seal, switch parents, or substitute a bare delivery',async t=>{
  const {args,stage,previous,calls,out,pointer}=await twoDays(t)
  const doc=parse(args.file),{carry}=doc
  const checked=await rehearseTurn(args)
  calls.length=0
  for(const change of [
    {...doc,turns:carry.turns,carry:{...carry,turns:doc.turns}},
    {...doc,carry:{...carry,turns:[{...carry.turns[0],reviewDigest:doc.turns[0].reviewDigest}]}},
    {...doc,carry:{...carry,turns:[{...carry.turns[0],signature:doc.turns[0].signature}]}}
  ]){
    save(args.file,change)
    await assert.rejects(rehearseTurn(args),/turn selection/)
    await assert.rejects(rehearseTurn({...stage,approval:checked.decision}))
  }
  save(args.file,doc)
  save(pointer,{id:doc.active,base:carry.map})
  for(const plan of [args,stage])await assert.rejects(rehearseTurn(plan))
  await assert.rejects(reopenTurn({...args,approval:checked.decision}),staleDecision)
  save(pointer,{id:doc.active,base:doc.map})
  previous.length=0
  for(const plan of [args,{...stage,approval:checked.decision}])await assert.rejects(rehearseTurn(plan))
  assert.deepEqual(calls,[])
  assert(!existsSync(out))
  const bare=await twoDays(t,{prior:[]})
  await assert.rejects(rehearseTurn(bare.args))
  assert.deepEqual(bare.calls,[])
})

test('the 30-board limit is shared across both dates and either group may have multiple turns',async t=>{
  const acquired=Array.from({length:31},(_,i)=>[i<2?archived:later])
  const f=await twoDays(t,{carry:2,acquired,prior:[[firstSeen],[firstSeen]]})
  await rejectClocks(f)
  const doc=parse(f.args.file)
  doc.turns.pop()
  save(f.args.file,doc)
  const checked=await rehearseTurn(f.args)
  assert.equal(checked.turns,30)
  assert.equal(checked.boards,30)
  assert.equal(checked.carriedBoards,2)
  assert.equal(checked.carriedJobs,2)
  const result=await rehearseTurn({...f.stage,approval:checked.decision})
  assert.equal(result.jobs,30)
  assert.equal(f.calls.at(-1).length,30)
})

test('only explicit carry selections enter the batch, but the complete supplement owns its IDs',async t=>{
  const {args,stage,calls,previous}=await twoDays(t,{
    carry:2,acquired:[[archived],[date],[later]],prior:[[firstSeen],[archived]]
  })
  const doc=parse(args.file)
  doc.carry.turns.shift()
  save(args.file,doc)
  const checked=await rehearseTurn(args)
  assert.equal(checked.turns,2)
  assert.equal(checked.carriedBoards,1)
  assert.equal(checked.jobs,2)
  const approved={...stage,approval:checked.decision}
  await rehearseTurn(approved)
  assert.deepEqual(calls,['registry','registry',['amaranth','garden-2']])
  const options={...args,approval:checked.decision}
  const {readings}=await reopenTurn(options)
  assert.deepEqual(readings.map(row=>row.profile.name),['amaranth','garden-2'])
  calls.length=0
  const missing=previous.pop()
  for(const plan of [args,approved])await assert.rejects(rehearseTurn(plan),/candidate decision/)
  await assert.rejects(reopenTurn(options),staleDecision)
  previous.push(missing)
  previous[0].cards[0].id=previous[1].cards[0].id
  for(const plan of [args,approved])await assert.rejects(rehearseTurn(plan),/Conflicting candidate identity/)
  await assert.rejects(reopenTurn(options),staleDecision)
  assert.deepEqual(calls,[])
})

test('v2 bounds every archived acquisition by both closes and exact inclusive age',async t=>{
  const built='2026-03-19T13:22:05.123400+00:00'
  const upper='2026-03-19T13:22:05.1234Z',lower='2026-03-18T13:22:05.1234Z'
  const justAfterOld='2026-03-18T11:22:05.0000000001Z'
  for(const [stamp,hours] of [[lower,24],[upper,1],[justAfterOld,168]]){
    const {args,stage}=await twoDays(t,{built,hours,acquired:[[stamp,upper],[later]]})
    const checked=await rehearseTurn(args)
    assert.equal(checked.state,'checked')
    assert.deepEqual((await reopenTurn({...args,approval:checked.decision})).summary,checked)
    assert.equal((await rehearseTurn(stage)).state,'staged-locally')
  }
  for(const [stamp,hours] of [
    [oldDate,48],['2026-03-18T11:22:05.0000Z',48],['2026-03-18T11:22:04.999999Z',48],
    ['2026-03-18T13:22:05.1233999999Z',24],['2026-03-19T13:22:05.1234000001Z',24],
    [later,168],['2026-03-18T23:59:60Z',168]
  ])await rejectClocks(await twoDays(t,{built,hours,acquired:[[upper,stamp],[later]],prior:[[firstSeen,firstSeen]]}))
})

test('v2 still needs fresh acquisitions and a strictly advancing prepared fresh group',async t=>{
  for(const acquired of [[[archived,date],[date]],[[archived,date],[later,earlier]]])
    await rejectClocks(await twoDays(t,{acquired}))
  for(const seen of [earlier,date,'2026-03-19T13:22:05.000999Z'])
    await rejectClocks(await twoDays(t,{prior:[[firstSeen,archived],[seen]]}))
  const good=await twoDays(t,{prior:[[firstSeen,archived],['2026-03-19T13:22:05.001Z']]})
  assert.equal((await rehearseTurn(good.stage)).state,'staged-locally')
})

test('v2 requires a positive whole-hour age policy in the current join summary, with no fallback',async t=>{
  const {summary,args,stage,calls,out}=await twoDays(t,{acquired:[[date],[later]],prior:[[firstSeen]]})
  for(const value of [undefined,null,false,0,-1,1.5,169,'24',[24],{}]){
    save(summary,{max_reading_age_hours:value})
    for(const plan of [args,stage])await assert.rejects(rehearseTurn(plan))
  }
  writeFileSync(summary,'{"max_reading_age_hours":')
  await assert.rejects(rehearseTurn(args))
  writeFileSync(summary,Buffer.concat([Buffer.from('{"max_reading_age_hours":24,"x":"'),Buffer.of(0xff),Buffer.from('"}')]))
  await assert.rejects(rehearseTurn(args))
  rmSync(summary)
  for(const plan of [args,stage])await assert.rejects(rehearseTurn(plan))
  const other=join(args.operator,'unrelated.json')
  save(other,{max_reading_age_hours:24})
  symlinkSync(other,summary)
  for(const plan of [args,stage])await assert.rejects(rehearseTurn(plan))
  assert(!existsSync(out))
  assert.deepEqual(calls,[])
})

test('v2 requires the distinct, closed and immediately preceding edition from this Map directory',async t=>{
  const {args,manifest,oldManifest,stage,calls,out}=await twoDays(t)
  const current=parse(manifest),old=parse(oldManifest)
  for(const [path,edits] of [
    [manifest,[{parent:'a'.repeat(24)},{parent:undefined},{built:earlier},{built:undefined},{intake:{}}]],
    [oldManifest,[{hash:current.hash},{hash:'2'.repeat(64)},{intake:{}},{built:date},{built:later},
      {built:'2026-02-29T10:00:00Z'},{built:undefined},{id:hash}]]
  ]){
    const original=parse(path)
    for(const edit of edits){
      save(path,{...original,...edit})
      for(const plan of [args,stage])await assert.rejects(rehearseTurn(plan))
    }
    save(path,original)
  }
  rmSync(oldManifest)
  await assert.rejects(rehearseTurn(args))
  save(oldManifest,old)
  assert(!existsSync(out))
  assert.deepEqual(calls,[])
})

test('a carry must match the complete verified board and every public field after date restoration',async t=>{
  const {args,stage,previous,calls,out}=await twoDays(t)
  const [original]=previous
  for(const change of [
    row=>row.cards.pop(),
    row=>row.cards[0].title='Revised',
    row=>row.cards[0].locations=['Madrid'],
    row=>row.cards[0].contract='temporary',
    row=>row.cards[0].posted_on='2026-03-16',
    row=>row.cards[0].listing.badge='changed',
    row=>row.cards[0].listing.first_seen_at=date,
    row=>row.cards[0].source.posting_id='different',
    row=>row.cards[0].id='jc_'+'f'.repeat(24),
    row=>row.cards[0].url+='/',
    row=>row.linked=true,
    row=>row.profile.domain='changed.example',
    row=>{row.profile.name='Someone else';for(const card of row.cards)card.employer.name=row.profile.name}
  ]){
    previous[0]=structuredClone(original)
    change(previous[0])
    for(const plan of [args,stage])await assert.rejects(rehearseTurn(plan))
    await assert.rejects(reopenTurn({...args,approval:stage.approval}),staleDecision)
  }
  assert.deepEqual(calls,[])
  assert(!existsSync(out))
})

test('old turns remain subject to current policy, their own snapshot and joint registry review',async t=>{
  const {args,stage,calls,out}=await twoDays(t)
  const doc=parse(args.file),[old]=doc.carry.turns,[{key}]=old.selected
  const allowed=args.policy.requireCandidates
  args.policy.requireCandidates=async rows=>{
    if(rows.some(row=>row.key===key))throw Error('Withheld')
  }
  for(const plan of [args,stage])await assert.rejects(rehearseTurn(plan),/turn selection/)
  await assert.rejects(reopenTurn({...args,approval:stage.approval}),staleDecision)
  args.policy.requireCandidates=allowed
  verify=({boards})=>({accepted:boards.filter(b=>b.key!==key),review:[key]})
  for(const plan of [args,stage])await assert.rejects(rehearseTurn(plan),/candidate decision/)
  await assert.rejects(reopenTurn({...args,approval:stage.approval}),staleDecision)
  const plan=join(args.directory,old.id,'plan.json'),report=join(args.directory,old.id,'review.json')
  save(plan,{...parse(plan),snapshot:{revision:0}})
  save(report,{...parse(report),planDigest:digest(plan)})
  old.reviewDigest=digest(report)
  save(args.file,doc)
  await assert.rejects(rehearseTurn(args),/turn selection/)
  assert.deepEqual(calls,[])
  assert(!existsSync(out))
})

test('a v2 approval expires if the age policy bytes or the closed edition metadata change',async t=>{
  const {args,stage,calls,summary,oldManifest,out}=await twoDays(t)
  let checked=await rehearseTurn(args)
  const old=parse(oldManifest)
  for(const edit of [
    ()=>save(summary,{max_reading_age_hours:25}),
    ()=>writeFileSync(summary,readFileSync(summary,'utf8')+'\n'),
    ()=>save(oldManifest,{...old,built:'2026-03-18T10:00:00Z'})
  ]){
    edit()
    await assert.rejects(rehearseTurn({...stage,approval:checked.decision}))
    const next=await rehearseTurn(args)
    assert.notEqual(next.decision,checked.decision)
    checked=next
  }
  assert(calls.every(call=>call==='registry'))
  assert(!existsSync(out))
  assert.equal((await rehearseTurn({...stage,approval:checked.decision})).state,'staged-locally')
})

test('stage and reopen recheck both groups of sealed evidence on every use',async t=>{
  const {args,stage,out,calls}=await twoDays(t)
  const doc=parse(args.file)
  assert.equal((await rehearseTurn(args)).decision,stage.approval)
  const options={...args,approval:stage.approval}
  await reopenTurn(options)
  calls.length=0
  for(const {id,selected} of [...doc.turns,...doc.carry.turns]){
    for(const name of ['plan.json','review.json',selected[0].sha256+'.json']){
      const path=join(args.directory,id,name),sealed=readFileSync(path)
      writeFileSync(path,Buffer.concat([sealed,Buffer.from('\n')]))
      await assert.rejects(rehearseTurn(stage),/turn selection/)
      await assert.rejects(reopenTurn(options),staleDecision)
      writeFileSync(path,sealed)
    }
  }
  save(args.file,{...doc,day:'2026-03-20'})
  await assert.rejects(rehearseTurn(stage))
  await assert.rejects(reopenTurn(options),staleDecision)
  assert.deepEqual(calls,[])
  assert(!existsSync(out))
})

test('v2 checks both manifests and summary again after review and at the final writer barrier',async t=>{
  for(const path of ['summary','manifest','oldManifest','oldIndex']){
    const f=await twoDays(t)
    const {args,stage,out,pointer,oldManifest}=f
    const before=digest(pointer)
    const target=path==='oldIndex'?join(args.editions,oldMap,'catalog.sqlite'):f[path]
    const original=readFileSync(target)
    const edit=()=>{
      if(path==='summary')writeFileSync(target,original.toString()+'\n')
      if(path==='manifest')save(target,{...parse(target),parent:'9'.repeat(24)})
      if(path==='oldManifest')save(oldManifest,{...parse(oldManifest),hash:'8'.repeat(64)})
      if(path==='oldIndex')writeFileSync(target,'changed length')
    }
    const originalVerify=verify
    verify=({boards})=>{edit();return {accepted:boards,review:[]}}
    await assert.rejects(rehearseTurn(args))
    writeFileSync(target,original)
    await assert.rejects(reopenTurn({...args,approval:stage.approval}),staleDecision)
    writeFileSync(target,original)
    verify=originalVerify
    let reached=false
    write=({policy})=>{
      reached=true
      edit()
      policy.assertCurrent()
    }
    await assert.rejects(rehearseTurn(stage))
    assert(reached)
    assert.equal(digest(pointer),before)
    assert(!existsSync(out))
  }
})

test('reopen requires the exact approval and cannot enter the writer or expose readings through check',async t=>{
  const {args,stage,calls,out}=await sample(t)
  const checked=await rehearseTurn(args)
  const options={...args,approval:checked.decision}
  calls.length=0
  for(const plan of [args,stage,{...options,out:null},{...options,approval:'1'.repeat(64)}]){
    await assert.rejects(reopenTurn(plan),staleDecision)
  }
  await assert.rejects(rehearseTurn(options),/candidate decision/)
  assert.deepEqual(calls,[])
  const {summary,readings,assertCurrent}=await reopenTurn(options)
  assert.deepEqual(summary,checked)
  assert.deepEqual(Object.keys(summary).sort(),['active','base','boards','decision','jobs','map','state','turns'])
  assert.deepEqual(readings.map(row=>row.profile.name),['amaranth','zinnia'])
  assert.equal(assertCurrent(),undefined)
  assert.deepEqual(calls,['registry'])
  assert(!existsSync(out))
})

test('reopen returns the exact v2 writer input with verified first sightings, without staging',async t=>{
  const {args,stage,previous,calls,pointer,out}=await twoDays(t)
  previous[0].cards.reverse()
  const checked=await rehearseTurn(args)
  const options={...args,approval:checked.decision}
  await assert.rejects(reopenTurn({...options,approval:digest(args.file)}),staleDecision)
  const before=digest(pointer)
  const opened=await reopenTurn(options)
  assert.deepEqual(Object.keys(opened).sort(),['assertCurrent','readings','summary'])
  assert.deepEqual(opened.summary,checked)
  assert.deepEqual(opened.readings.map(row=>row.cards.map(c=>c.listing.first_seen_at)),[[later],[firstSeen,archived]])
  assert.equal(opened.assertCurrent(),undefined)
  assert.deepEqual(calls,['registry','registry'])
  assert(!existsSync(out))
  assert.equal(digest(pointer),before)

  let supplied
  write=({readings})=>{supplied=readings;return {kind:'map-local-candidate-v1'}}
  await rehearseTurn(stage)
  assert.deepEqual(opened.readings,supplied)
  opened.readings[1].cards[0].listing.first_seen_at=later
  opened.readings[0].profile.name='Changed by caller'
  opened.summary.base='changed'
  const repeated=await reopenTurn(options)
  assert.deepEqual(repeated.summary,checked)
  assert.deepEqual(repeated.readings,supplied)
  assert.equal(digest(pointer),before)
})

test('reopen keeps the synchronous writer barrier bound to the approved inputs',async t=>{
  const {args,pointer,manifest,oldManifest,summary,out}=await twoDays(t)
  const checked=await rehearseTurn(args)
  const options={...args,approval:checked.decision}
  const {assertCurrent}=await reopenTurn(options)
  for(const [path,change] of [
    [args.file,{day:'2026-03-20'}],[pointer,{id:'9'.repeat(24)}],
    [join(args.primary,'index.json'),{built_at:later}],
    [manifest,{built:later}],[oldManifest,{built:'2026-03-18T10:00:00Z'}],
    [summary,{max_reading_age_hours:25}]
  ]){
    const original=readFileSync(path)
    save(path,{...parse(path),...change})
    assert.throws(assertCurrent,staleDecision)
    await assert.rejects(reopenTurn(options),staleDecision)
    writeFileSync(path,original)
    assert.equal(assertCurrent(),undefined)
  }
  args.policy.assertCurrent=()=>false
  assert.throws(assertCurrent,staleDecision)
  await assert.rejects(reopenTurn(options),staleDecision)
  assert(!existsSync(out))
})

test('reopen keeps paths, policy diagnostics and abort reasons private even after returning',async t=>{
  const {args,stage}=await sample(t)
  const controller=new AbortController()
  const options={...args,approval:stage.approval,signal:controller.signal}
  const {assertCurrent}=await reopenTurn(options)
  await assert.rejects(reopenTurn({...options,file:join(args.operator,'private.json')}),staleDecision)
  args.policy.assertCurrent=()=>{throw Error('Private policy detail')}
  assert.throws(assertCurrent,staleDecision)
  await assert.rejects(reopenTurn(options),staleDecision)
  // Reusing the options object must not change the original barrier's signal.
  options.signal=AbortSignal.abort(Error('Different call'))
  assert.throws(assertCurrent,staleDecision)
  options.signal=controller.signal
  controller.abort(Error('Private reason'))
  const cancelled={name:'AbortError',message:'Turn reopening cancelled'}
  assert.throws(assertCurrent,cancelled)
  await assert.rejects(reopenTurn(options),cancelled)
})
