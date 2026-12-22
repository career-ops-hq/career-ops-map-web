import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {planProposalTurn} from '../intake/proposal-turn.mjs'

const row=(ats,tenant,channel='web',time=0,region='')=>({
  key:['board',ats,region,tenant].join('\n'),
  url:'https://boards.example/'+ats+'/'+(region||'default')+'/'+encodeURIComponent(tenant),
  id:tenant,channel,decision:'eligible',
  receivedAt:'2026-12-19T13:00:00.'+String(time).padStart(9,'0')+'Z'
})
const item=({key,id},...aliases)=>({key,ids:[id,...aliases]})
const source=({key,url,channel},...channels)=>({key,url,channels:[channel,...channels].sort()})
const ids=plan=>plan.waves.map(wave=>wave.map(board=>board.ids.join('+')))
const provider=board=>board.key.split('\n')[1].toLowerCase()
const channels=['web','cli','community','scanner','discovery','control']

function sampler(seed){
  return n=>{
    seed=seed*48271%2147483647
    return seed%n
  }
}

test('one global cap spans case and regions and counts whole boards, including all their ids',()=>{
  const first=row('alpha','First','web',0,'eu'),second=row('ALPHA','Second','web',1,'us')
  const third=row('alpha','Third','web',2)
  const rows=[first,second,third,{...first,id:'alias',channel:'web',receivedAt:third.receivedAt},
    {...second,id:'pending',decision:'review'},{...first}]
  const plan=planProposalTurn(rows,{maxPerProvider:2})
  assert.deepEqual(plan,{
    waves:[[item(first,'alias')],[item(second)]],sources:[source(first),source(second)],
    deferred:[item(third)],review:['pending'],excluded:[]
  })
  assert.deepEqual(planProposalTurn(rows.toReversed(),{maxPerProvider:2}),plan)
})

test('a provider cap backfills a displaced source turn from beyond the original global cut',()=>{
  const web=Array.from({length:5},(_,i)=>row('w'+i,'w'+i,'web',i))
  const scan=row('same','scan','scanner'),find=row('SAME','find','discovery',1,'eu')
  const rows=[...web,scan,find]
  const before=planProposalTurn(rows,{limit:4})
  assert.deepEqual(ids(before),[['w0','scan'],['w1','find']])
  assert.deepEqual(planProposalTurn(rows,{limit:4,maxPerProvider:2}),before)
  const plan=planProposalTurn(rows,{limit:4,maxPerProvider:1})
  assert.deepEqual(ids(plan),[['w0','scan'],['w1','w2']])
  assert.deepEqual(plan.sources,[web[0],scan,web[1],web[2]].map(r=>source(r)))
  assert.deepEqual(new Set(plan.deferred.map(b=>b.key)),new Set([find.key,web[3].key,web[4].key]))
})

test('a scarce slot can cover both inbox and scanner without splitting a shared key',()=>{
  const older=row('same','old'),shared=row('SAME','mixed','web',1,'eu')
  const alias={...shared,id:'alias',channel:'scanner'}
  const rows=[older,shared,alias]
  assert.deepEqual(ids(planProposalTurn(rows)),[['old'],['mixed+alias']])
  assert.deepEqual(planProposalTurn(rows,{maxPerProvider:1}),{
    waves:[[item(shared,'alias')]],sources:[source(shared,'scanner')],deferred:[item(older)],
    review:[],excluded:[]
  })
})

test('a provider at the end of 98 deferred boards can still fill a vacancy',()=>{
  const inbox=Array.from({length:98},(_,i)=>row('a','web'+i,'web',i))
  const late=row('b','late','web',99)
  const rows=[...inbox,late,row('c','scan','scanner'),row('C','find','discovery',1,'eu')]
  const before=planProposalTurn(rows,{limit:3})
  assert.equal(before.deferred.length,98)
  assert.deepEqual(before.deferred.at(-1),item(late))
  const capped=planProposalTurn(rows,{limit:3,maxPerProvider:1})
  assert.deepEqual(ids(capped),[['web0','scan'],['late']])
  assert.equal(capped.deferred.length,98)
  assert.deepEqual(capped.deferred.at(-1).ids,['find'])
})

test('two slots per ATS can move a flexible inbox turn to preserve four different channels',()=>{
  const rows=[row('x','wx'),row('y','wy','web',1),row('y','cli','cli',2),
    row('X','community','community',3,'eu'),row('x','scanner','scanner',4)]
  assert.deepEqual(ids(planProposalTurn(rows,{limit:4})),[['wx','cli'],['community'],['scanner']])
  const plan=planProposalTurn(rows,{limit:4,maxPerProvider:2})
  assert.deepEqual(ids(plan),[['wy','community'],['cli','scanner']])
  assert.deepEqual(plan.deferred,[item(rows[0])])
  assert.deepEqual(ids(planProposalTurn(rows,{limit:4,maxPerProvider:1})),[['wx','cli']])
})

test('policy, alias review and replay checks precede any provider cut',()=>{
  const attempted=row('a','attempted'),present=row('a','present'),blocked=row('a','blocked')
  const stopped=row('stopped','stopped')
  const held={...row('a','held'),url:'https://held.example/board'}
  const conflict=row('a','conflict'),other={...row('b','other'),url:conflict.url}
  const mismatch=row('a','mismatch'),alternate={...mismatch,id:'alias',url:'https://boards.example/other'}
  const clean=row('A','clean','web',5,'eu'),tail=row('a','tail','web',6)
  const scan=row('a','scan','scanner',7),free=row('c','free','community',8)
  const rows=Object.freeze([
    attempted,present,blocked,stopped,held,conflict,other,mismatch,alternate,clean,tail,scan,free,
    {...clean,id:'duplicate',receivedAt:tail.receivedAt},
    {...tail,id:'later',receivedAt:scan.receivedAt},
    {...clean,id:'pending',decision:'review',channel:'control'},
    {...blocked,id:'veto',decision:'excluded',channel:'control',receivedAt:free.receivedAt},
    {...tail}
  ].map(Object.freeze))
  const options=Object.freeze({attempted:[attempted.key],present:[present.key],
    stoppedProviders:['STOPPED'],stoppedOrigins:['https://held.example'],maxPerProvider:2})
  const original=structuredClone(rows)
  const plan=planProposalTurn(rows,options)
  assert.deepEqual(plan.waves,[[item(clean,'duplicate'),item(free)],[item(scan)]])
  assert.deepEqual(plan.sources,[source(clean),source(free),source(scan)])
  assert.deepEqual(plan.deferred,[item(tail,'later')])
  assert.deepEqual(plan.excluded,['attempted','blocked','held','present','stopped','veto'])
  assert.deepEqual(plan.review,['alias','conflict','mismatch','other','pending'])
  assert.deepEqual(planProposalTurn(rows.toReversed(),options),plan)
  assert.deepEqual(rows,original)
  for(const change of [{channel:'scanner'},{decision:'review'},{url:'https://boards.example/different'}]){
    assert.throws(()=>planProposalTurn([...rows,{...tail,...change}],options),
      {name:'TypeError',message:'Invalid proposal turn'})
  }
})

test('the cap is an optional integer from 1 to 30 and accessors are never invoked',()=>{
  const invalid=options=>assert.throws(()=>planProposalTurn([],options),
    {name:'TypeError',message:'Invalid proposal turn'})
  for(const maxPerProvider of [0,-1,31,1.5,NaN,Infinity,'2',true,null,{},2n]){
    invalid({maxPerProvider,limit:0})
  }
  let calls=0
  invalid({get maxPerProvider(){calls++;throw Error('private-marker')}})
  invalid(new Proxy({},{
    getOwnPropertyDescriptor(target,name){
      if(name==='maxPerProvider')throw Error('private-marker')
      return Object.getOwnPropertyDescriptor(target,name)
    }
  }))
  const hidden=Object.defineProperty(row('a','hidden','web',1),'url',{
    get(){calls++;throw Error('private-marker')}
  })
  assert.throws(()=>planProposalTurn([row('a','first'),hidden],{maxPerProvider:1}),
    {name:'TypeError',message:'Invalid proposal turn'})
  assert.equal(calls,0)
  assert.deepEqual(planProposalTurn([],{maxPerProvider:1}),planProposalTurn([]))
  assert.deepEqual(planProposalTurn([],{maxPerProvider:30}),planProposalTurn([]))
})

test('all 30 caps share one regional allowance without overriding the global limit',()=>{
  const rows=Array.from({length:35},(_,i)=>
    row(i%2?'a':'A','t'+i,'web',i,i%3?'eu':'us'))
  for(let maxPerProvider=1;maxPerProvider<=30;maxPerProvider++){
    for(const limit of [0,1,7,29,30]){
      const count=Math.min(limit,maxPerProvider)
      const plan=planProposalTurn(rows,{limit,maxPerProvider})
      assert.deepEqual(plan,{
        waves:rows.slice(0,count).map(r=>[item(r)]),
        sources:rows.slice(0,count).map(r=>source(r)),
        deferred:rows.slice(count).map(r=>item(r)),excluded:[],review:[]
      })
    }
  }
})

test('5,000 original receipts are checked even if only six groups can be selected',()=>{
  const rows=Array.from({length:5000},(_,i)=>
    row(i<4993?'alpha':i<4997?'beta':'gamma','t'+i,'web',i,i%2?'eu':'us'))
  const options={maxPerProvider:2,maxParallel:4}
  const plan=planProposalTurn(rows,options)
  assert.deepEqual(ids(plan),[['t0','t4993'],['t4997','t1'],['t4994','t4998']])
  assert.equal(plan.sources.length,6)
  assert.equal(plan.deferred.length,4994)
  assert.equal(new Set([...plan.waves.flat(),...plan.deferred].map(item=>item.key)).size,5000)
  assert.throws(()=>planProposalTurn([...rows,rows[0]],options),{message:'Invalid proposal turn'})
})

test('omitted and nonbinding caps reproduce the serialized output of 4e8c02d829',()=>{
  // The digest was recorded before changing the planners. It includes
  // wave boundaries, deferred order, source metadata, exclusions and holds.
  const hash=createHash('sha256'),next=sampler(901)
  let comparisons=0
  for(let n=0;n<1024;n++){
    const rows=[],opts={limit:next(31),attempted:[],present:[],stoppedProviders:[],stoppedOrigins:[]}
    const providers=1+next(8),size=next(50)
    for(let i=0;i<size;i++){
      const p='p'+next(providers),region=['','eu','us'][next(3)]
      const key=['board',next(2)?p:p.toUpperCase(),region,'T'+i].join('\n')
      const url='https://boards'+next(4)+'.example/'+i
      if(!next(19))opts.attempted.push(key)
      if(!next(21))opts.present.push(key)
      if(!next(45))opts.stoppedProviders.push(p)
      if(!next(39))opts.stoppedOrigins.push(new URL(url).origin)
      const aliases=1+next(3)
      for(let j=0;j<aliases;j++){
        const channel=channels[next(channels.length)]
        const decision=!next(17)?'excluded':!next(7)?'review':'eligible'
        const receivedAt='2026-12-19T13:00:00.'+String(next(999)).padStart(3,'0')+'Z'
        rows.push({key,id:'i'+i+'-'+j,channel,decision,url,receivedAt})
      }
    }
    if(rows.length)rows.push({...rows[0]})
    for(const options of [opts,{}]){
      const original=planProposalTurn(rows,options)
      hash.update(JSON.stringify(original)+'\n')
      const counts=new Map()
      for(const board of original.waves.flat()){
        const ats=provider(board)
        counts.set(ats,(counts.get(ats)??0)+1)
      }
      const peak=Math.max(1,...counts.values())
      for(const maxPerProvider of new Set([peak,30])){
        assert.deepEqual(planProposalTurn(rows,{...options,maxPerProvider}),original)
        comparisons++
      }
    }
  }
  assert.equal(comparisons,4066)
  assert.equal(hash.digest('hex'),'dd98a139fc9683d03ab48a0face6cdfcbc980f50b0331454acf3272267f70905')
})

// Generate at most eight distinct boards. A board's single-digit index
// records both the timestamp and the prefix of every receipt id.
function fixture(next){
  const n=4+next(5),rows=[],boards=[],excluded=[],review=[]
  const options={limit:1+next(7),maxPerProvider:1+next(3)}
  for(let i=0;i<n;i++){
    const ats='abcd'[next(4)]
    const board=row(i%3?ats:ats.toUpperCase(),'T'+i,'web',i,i%2?'eu':'')
    const group=channels.filter(()=>next(4)===0)
    if(!group.length)group.push(channels[next(6)])
    const hold=next(7)===0,stop=next(13)===0,ids=[]
    for(const channel of group){
      const id='r'+i+channel
      const decision=stop&&channel===group.at(-1)?'excluded':
        hold&&channel===group[0]?'review':'eligible'
      rows.push({...board,id,channel,decision})
      if(stop)excluded.push(id)
      else if(decision==='review')review.push(id)
      else ids.push(id)
    }
    if(ids.length)boards.push({key:board.key,url:board.url,ids,ats})
  }
  return {rows,boards,excluded,review,options}
}

// Enumerate every feasible subset without ranking boards or matching
// providers. Prefer a full turn, then channel coverage, then first-wave width.
function reference(boards,channelOf,{limit,maxPerProvider}){
  const human=boards.flatMap(b=>b.ids).filter(id=>['web','cli'].includes(channelOf.get(id))).sort()
  const order=channelOf.get(human[0])==='cli'?['cli','web',...channels.slice(2)]:channels
  function coverage(items){
    const seen=new Set(items.flatMap(item=>item.ids.map(id=>channelOf.get(id))))
    return order.map(name=>seen.has(name)?'y':'n').join('')
  }
  const choices=[[]]
  for(const board of boards){
    const more=choices.filter(s=>s.length<limit&&s.filter(b=>b.ats===board.ats).length<maxPerProvider)
    for(const items of more)choices.push([...items,board])
  }
  const size=Math.max(...choices.map(s=>s.length))
  const full=choices.filter(s=>s.length===size)
  const best=full.map(coverage).sort().at(-1)
  const width=Math.min(2,Math.max(...full.filter(s=>coverage(s)===best)
    .map(s=>new Set(s.map(b=>b.ats)).size)))
  return {size,best,coverage,width}
}

test('seeded mixed turns match all feasible selections and preserve the entire partition',()=>{
  const next=sampler(909)
  let binding=0,allChannels=0
  for(let trial=0;trial<8192;trial++){
    const {rows,boards,excluded,review,options}=fixture(next)
    const channelOf=new Map(rows.map(r=>[r.id,r.channel]))
    const {size,best,coverage,width}=reference(boards,channelOf,options)
    const plan=planProposalTurn(rows,options)
    const previous=planProposalTurn(rows,{limit:options.limit})
    const fits=waveList=>{
      const names=waveList.flat().map(provider)
      return names.every(name=>names.filter(p=>p===name).length<=options.maxPerProvider)
    }
    if(fits(previous.waves))assert.deepEqual(plan,previous)
    else binding++
    assert.ok(fits(plan.waves))
    assert.deepEqual(planProposalTurn([...rows.toReversed(),rows[0]],options),plan)
    assert.deepEqual(plan.excluded.toSorted(),excluded.sort())
    assert.deepEqual(plan.review.toSorted(),review.sort())
    const selected=plan.waves.flat(),all=[...selected,...plan.deferred]
    assert.equal(selected.length,size)
    assert.equal(coverage(selected),best)
    assert.equal(plan.waves[0]?.length??0,width)
    assert.equal(all.length,boards.length)
    for(const {key,ids} of boards){
      assert.deepEqual(all.find(b=>b.key===key)?.ids.toSorted(),ids.toSorted())
    }
    assert.deepEqual(plan.sources,selected.map(({key,ids})=>({
      key,url:boards.find(b=>b.key===key).url,channels:ids.map(id=>channelOf.get(id)).sort()
    })))
    for(const wave of plan.waves){
      assert.ok(wave.length>0&&wave.length<=2)
      assert.equal(new Set(wave.map(provider)).size,wave.length)
    }
    if(best==='yyyyyy')allChannels++
  }
  assert.equal(binding,2088)
  assert.equal(allChannels,1276)
})
