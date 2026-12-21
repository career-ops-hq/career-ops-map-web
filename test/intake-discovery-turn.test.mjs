import {test} from 'node:test'
import assert from 'node:assert/strict'
import {planDiscoveryTurn} from '../intake/discovery-turn.mjs'
import {planPilotBatch} from '../intake/pilot-batch.mjs'
import {planProviderWaves} from '../intake/provider-waves.mjs'

const channels=['web','cli','community','scanner','discovery','control']
const key=(ats,tenant,region='')=>['board',ats,region,tenant].join('\n')
const time=n=>'2026-12-19T10:00:00.'+String(n).padStart(9,'0')+'Z'
const receipt=(id,key,channel='web',n=0,decision='eligible')=>({
  id,key,channel,receivedAt:time(n),decision
})
const board=({key,id})=>({key,ids:[id]})
const empty={waves:[],deferred:[],excluded:[],review:[]}
const codes=plan=>plan.waves.map(wave=>wave.map(item=>item.ids.join('+')))
const provider=item=>item.key.split('\n')[1].toLowerCase()

test('a late scanner or community receipt gets a turn behind a 98-board inbox',()=>{
  const inbox=Array.from({length:98},(_,i)=>receipt('w'+i,key('alpha','T'+i),'web',i))
  for(const channel of ['scanner','community']){
    const other=receipt('new',key('beta','Other'),channel,99)
    const same={...other,key:key('ALPHA','Ágora','eu')}
    const deferred=inbox.slice(1).map(board)
    assert.deepEqual(planDiscoveryTurn([...inbox,other],{limit:2}),{
      ...empty,waves:[[board(inbox[0]),board(other)]],deferred
    })
    assert.deepEqual(planDiscoveryTurn([same,...inbox.toReversed()],{limit:2,maxParallel:4}),{
      ...empty,waves:[[board(inbox[0])],[board(same)]],deferred
    })
    // Consolidating every receipt alone still leaves the second inbox
    // board ahead of the scanner on a shared provider.
    const pilot=planPilotBatch([...inbox,{...same,channel:'catalog'}],{limit:99})
    assert.deepEqual(codes(planProviderWaves(pilot.work,{limit:2})),[['w0'],['w1']])
  }
})

test('one provider rotates all six sources before resuming inbox priority',()=>{
  const rows=[
    receipt('first',key('p','A'),'cli',2),receipt('next',key('p','B'),'cli',3),
    receipt('web',key('p','C'),'web',7),receipt('other',key('p','D'),'web',8),
    receipt('check',key('p','E'),'control'),receipt('find',key('p','F'),'discovery'),
    receipt('scan',key('p','G'),'scanner'),receipt('contribution',key('p','H'),'community',9),
    receipt('later',key('p','I'),'community',10)
  ]
  const turns=['first','web','contribution','scan','find','check']
  for(let limit=1;limit<=6;limit++){
    const plan=planDiscoveryTurn(rows,{limit,maxParallel:1})
    assert.deepEqual(codes(plan).flat(),turns.slice(0,limit))
    assert.equal(plan.deferred.length,rows.length-limit)
  }
  assert.deepEqual(codes(planDiscoveryTurn(rows.toReversed())).flat(),
    [...turns,'next','other','later'])
})

test('a flexible source can move to a free provider, including a chain of three choices',()=>{
  const a=receipt('wa',key('a','1')),b=receipt('wb',key('b','2'),'web',1)
  const c=receipt('cb',key('b','3'),'community',2),d=receipt('cc',key('c','4'),'community',3)
  const sole=receipt('sa',key('A','5','eu'),'scanner',4)
  assert.deepEqual(planDiscoveryTurn([a,b,sole],{limit:2}),{
    ...empty,waves:[[board(b),board(sole)]],deferred:[board(a)]
  })
  assert.deepEqual(planDiscoveryTurn([a,b,c,d,sole],{limit:3,maxParallel:3}),{
    ...empty,waves:[[board(b),board(d),board(sole)]],deferred:[board(a),board(c)]
  })
})

test('a shared receipt cannot force a second slot on the same ATS when a scanner has an alternative',()=>{
  const first=receipt('w0',key('a','1'))
  const shared=receipt('w1',key('a','2'),'web',1)
  const also=receipt('s1',shared.key,'scanner')
  const other=receipt('s2',key('b','3'),'scanner',2)
  assert.deepEqual(planDiscoveryTurn([first,shared,also,other],{limit:2}),{
    ...empty,waves:[[board(first),board(other)]],deferred:[{key:shared.key,ids:['w1','s1']}]
  })
  const joined={key:shared.key,ids:['w1','s1']}
  assert.deepEqual(planDiscoveryTurn([first,shared,also],{limit:2}),{
    ...empty,waves:[[board(first)],[joined]]
  })
  assert.deepEqual(planDiscoveryTurn([first,shared,also],{limit:1}),{
    ...empty,waves:[[joined]],deferred:[board(first)]
  })
})

test('provider rotation cannot displace a reserved source on a busy ATS at the cut',()=>{
  const inbox=Array.from({length:40},(_,i)=>receipt('w'+i,key('p'+i,'X'),'web',i))
  const scan=receipt('scan',key('same','S'),'scanner')
  const find=receipt('find',key('SAME','D','eu'),'discovery')
  const plan=planDiscoveryTurn([...inbox,find,scan],{limit:4})
  assert.deepEqual(codes(plan),[['w0','scan'],['w1','find']])
  assert.deepEqual(plan.deferred,inbox.slice(2).map(board))
})

test('a shared key can cover several sources when the board budget is tight',()=>{
  const oldest=receipt('old',key('one','A'))
  const web=receipt('web',key('one','B'),'web',2)
  const scan=receipt('scan',web.key,'scanner',1)
  const other=receipt('new',key('two','C'),'community')
  const rows=[oldest,scan,other,web],joined={key:web.key,ids:['web','scan']}
  assert.deepEqual(planDiscoveryTurn(rows,{limit:2}),{
    ...empty,waves:[[joined,board(other)]],deferred:[board(oldest)]
  })
  assert.deepEqual(planDiscoveryTurn(rows,{limit:1}),{
    ...empty,waves:[[joined]],deferred:[board(oldest),board(other)]
  })
  assert.deepEqual(planDiscoveryTurn(rows,{limit:0}),{
    ...empty,deferred:[board(oldest),joined,board(other)]
  })
})

test('frozen inputs, compatible replays and every eligible origin survive consolidation',()=>{
  const shared=key('one','Ágora','eu')
  const originals=channels.map((channel,i)=>receipt('r'+i,shared,channel,i))
  const replay={...originals[0],receivedAt:'2026-12-19T10:00:00Z',private:'private-marker'}
  const rows=Object.freeze([...originals.toReversed(),replay].map(Object.freeze))
  const before=structuredClone(rows)
  const expected={...empty,waves:[[{key:shared,ids:originals.map(r=>r.id)}]]}
  const plan=planDiscoveryTurn(rows)
  assert.deepEqual(plan,expected)
  plan.waves[0][0].ids.pop()
  assert.deepEqual(planDiscoveryTurn(rows.toReversed()),expected)
  assert.deepEqual(rows,before)
})

test('a veto from any source blocks every receipt on that exact key including a review',()=>{
  const eu=key('a','Ágora','eu')
  const others=[key('a','ágora','eu'),key('a','Ágora'),key('a','A\u0301gora','eu')]
  for(const channel of channels){
    const veto=receipt('veto',eu,channel,99,'excluded')
    const rows=[receipt('inbox',eu),receipt('held',eu,'cli',1,'review'),
      receipt('catalog',eu,'scanner',2),...others.map((k,i)=>receipt('o'+i,k,'web',3+i)),veto]
    const excluded=channel==='web'||channel==='cli'?
      ['inbox','held','veto','catalog']:['inbox','held','catalog','veto']
    const expected={...empty,waves:rows.slice(3,6).map(r=>[board(r)]),excluded}
    assert.deepEqual(planDiscoveryTurn(rows),expected)
    assert.deepEqual(planDiscoveryTurn([veto,...rows.toReversed()]),expected)
    assert.deepEqual(planDiscoveryTurn(rows,{limit:0}),{
      ...empty,deferred:expected.waves.flat(),excluded
    })
  }
})

test('review does not promote a board or claim a source turn, and missing keys stay separate',()=>{
  const rows=[
    receipt('only',key('a','A'),'scanner',2),receipt('held',key('a','A'),'web',1,'review'),
    receipt('human',key('a','B'),'cli',5),receipt('unresolved',null,'web',2),
    receipt('unknown',null,'discovery',3,'review'),receipt('refused',null,'control',1,'excluded'),
    receipt('pending',key('a','B'),'scanner',4,'review')
  ]
  assert.deepEqual(planDiscoveryTurn(rows,{limit:2}),{
    waves:[[board(rows[2])],[board(rows[0])]],deferred:[],
    excluded:['refused'],review:['held','unresolved','unknown','pending']
  })
  assert.deepEqual(planDiscoveryTurn([]),empty)
  assert.deepEqual(planDiscoveryTurn(rows.slice(3)),{
    ...empty,excluded:['refused'],review:['unresolved','unknown','pending']
  })
})

test('a single channel retains the original time, id, key and provider ordering',()=>{
  const keys=[key('x','A'),key('x','B','eu'),key('y','C'),key('X','D'),key('z','E')]
  for(const channel of channels){
    const rows=keys.map((k,i)=>receipt('ZaBcD'[i],k,channel,Math.floor(i/2)))
    const normalized=rows.map(r=>({...r,channel:'web'}))
    const {work}=planPilotBatch(normalized,{limit:rows.length})
    for(const limit of [0,1,2,3,4,5,30])for(const maxParallel of [1,2,3,4]){
      const options={limit,maxParallel}
      const expected={...empty,...planProviderWaves(work,options)}
      assert.deepEqual(planDiscoveryTurn(rows.toReversed(),options),expected)
    }
  }
})

const origins=['web','community','scanner']
const subsets=values=>values.reduce((sets,v)=>[...sets,...sets.map(s=>[...s,v])],[[]])

// Enumerate every feasible selection directly. Compare source presence
// in priority order, then the number of providers available in wave one.
function reference(boards,order,channelOf,limit){
  const coverage=items=>{
    const seen=new Set(items.flatMap(item=>item.ids.map(id=>channelOf.get(id))))
    return order.map(name=>seen.has(name)?'y':'n').join('')
  }
  const feasible=subsets(boards).filter(s=>s.length===Math.min(limit,boards.length))
  const expected=feasible.map(coverage).sort().at(-1)
  const bestWidth=Math.max(...feasible.filter(s=>coverage(s)===expected)
    .map(s=>new Set(s.map(provider)).size))
  return {coverage,expected,bestWidth}
}

test('all small overlaps match an independent enumeration of feasible board selections',()=>{
  const groups=subsets(origins).slice(1)
  let cases=0
  for(const a of groups)for(const b of groups)for(const c of groups){
    for(const providers of ['aaa','aab','aba','abb','abc']){
      const boards=[a,b,c].map((group,i)=>({
        key:key(providers[i],'T'+i),ids:group.map(channel=>channel+i),group
      }))
      const rows=boards.flatMap(({key,group},i)=>group.map(channel=>receipt(channel+i,key,channel,i)))
      const channelOf=new Map(rows.map(r=>[r.id,r.channel]))
      for(let limit=0;limit<=3;limit++){
        const {coverage,expected,bestWidth}=reference(boards,origins,channelOf,limit)
        for(let maxParallel=1;maxParallel<=4;maxParallel++){
          const plan=planDiscoveryTurn([...rows.toReversed(),rows[0]],{limit,maxParallel})
          const selected=plan.waves.flat(),all=[...selected,...plan.deferred]
          assert.equal(coverage(selected),expected)
          assert.equal(plan.waves[0]?.length??0,Math.min(bestWidth,maxParallel))
          assert.equal(selected.length,limit)
          assert.equal(all.length,3)
          for(const {key,ids} of boards)assert.deepEqual(all.find(r=>r.key===key),{key,ids})
          for(const wave of plan.waves){
            assert.ok(wave.length>0&&wave.length<=maxParallel)
            assert.equal(new Set(wave.map(provider)).size,wave.length)
          }
          cases++
        }
      }
    }
  }
  assert.equal(cases,27440)
})

test('every three-source provider assignment fills as many distinct first slots as possible',()=>{
  const choices=subsets(['a','b','c']).slice(1)
  let cases=0
  for(const a of choices)for(const b of choices)for(const c of choices){
    const rows=[a,b,c].flatMap((options,i)=>options.map(ats=>
      receipt(origins[i]+ats,key(ats,origins[i]),origins[i])))
    let best=0
    for(const x of a)for(const y of b)for(const z of c)best=Math.max(best,new Set([x,y,z]).size)
    const {waves}=planDiscoveryTurn(rows,{limit:3,maxParallel:3})
    assert.equal(waves[0].length,best)
    const owners=new Map(rows.map(row=>[row.key,row.channel]))
    assert.deepEqual(new Set(waves.flat().map(item=>owners.get(item.key))),new Set(origins))
    cases++
  }
  assert.equal(cases,343)
})

test('seeded six-channel batches preserve policy decisions, coverage and replay order',()=>{
  let seed=17,withVetoes=0,allSix=0
  function sample(n){
    seed=seed*48271%2147483647
    return seed%n
  }
  for(let trial=0;trial<4096;trial++){
    const n=4+sample(5),rows=[],boards=[],excluded=[],review=[]
    const limit=sample(7),maxParallel=1+sample(4)
    for(let i=0;i<n;i++){
      const k=key('abcd'[sample(4)],'T'+i,i%2?'eu':'')
      const group=channels.filter(()=>sample(3)===0)
      if(!group.length)group.push(channels[sample(6)])
      const hold=sample(7)===0,stop=sample(9)===0,ids=[]
      for(const channel of group){
        const id='r'+i+channel
        const decision=stop&&channel===group.at(-1)?'excluded':
          hold&&channel===group[0]?'review':'eligible'
        rows.push(receipt(id,k,channel,i,decision))
        if(stop)excluded.push(id)
        else if(decision==='review')review.push(id)
        else ids.push(id)
      }
      if(ids.length)boards.push({key:k,ids})
    }
    // The single-digit board index in each id also records receipt time.
    const channelOf=new Map(rows.map(row=>[row.id,row.channel]))
    const first=boards.flatMap(b=>b.ids).filter(id=>['web','cli'].includes(channelOf.get(id))).sort()[0]
    const order=channelOf.get(first)==='cli'?['cli','web',...channels.slice(2)]:channels
    const {coverage,expected,bestWidth}=reference(boards,order,channelOf,limit)
    const plan=planDiscoveryTurn(rows,{limit,maxParallel})
    assert.deepEqual(planDiscoveryTurn([...rows.toReversed(),rows[0]],{limit,maxParallel}),plan)
    const selected=plan.waves.flat()
    assert.equal(selected.length,Math.min(limit,boards.length))
    assert.equal(coverage(selected),expected)
    assert.equal(plan.waves[0]?.length??0,Math.min(bestWidth,maxParallel))
    assert.deepEqual(plan.excluded.toSorted(),excluded.sort())
    assert.deepEqual(plan.review.toSorted(),review.sort())
    const returned=[...selected,...plan.deferred].flatMap(b=>b.ids)
    assert.deepEqual([...returned,...plan.excluded,...plan.review].sort(),rows.map(r=>r.id).sort())
    for(const wave of plan.waves)assert.equal(new Set(wave.map(provider)).size,wave.length)
    if(excluded.length)withVetoes++
    if(expected==='yyyyyy')allSix++
  }
  assert.equal(withVetoes,2075)
  assert.equal(allSix,1080)
})

const invalid=(rows,options)=>assert.throws(()=>planDiscoveryTurn(rows,options),
  {name:'TypeError',message:'Invalid discovery turn'})

test('conflicting replays fail even when both sources project to catalog or the limit is zero',()=>{
  const row=receipt('original',key('a','K'),'discovery')
  for(const change of [
    ...channels.filter(c=>c!==row.channel).map(channel=>({channel})),
    {key:null},{key:key('b','K')},{decision:'review'},{decision:'excluded'},{receivedAt:time(1)}
  ]){
    const changed={...row,...change}
    invalid([row,changed])
    invalid([changed,row],{limit:0})
  }
  const replay={...row,receivedAt:'2026-12-19T10:00:00.0Z'}
  assert.deepEqual(planDiscoveryTurn([row,replay]),{...empty,waves:[[board(row)]]})
})

test('all rows and settings must be valid, including the deferred tail',()=>{
  const good=receipt('private-marker',key('a','A'))
  for(const rows of [undefined,null,5,{},Array(1),[null],[[]],[Object.create(good)]])invalid(rows)
  for(const options of [null,1,[],{limit:-1},{limit:31},{limit:'1'},{limit:1.5},{limit:NaN},
    {maxParallel:0},{maxParallel:5},{maxParallel:null},{maxParallel:1.5},{maxParallel:Infinity}]){
    invalid([],options)
  }
  for(const change of [{id:''},{id:'bad\nref'},{id:null},{id:'x'.repeat(1025)},
    {key:'board\\na\\n\\nA'},{key:'board\n\n\nA'},{key:'board\na\n\n'},{key:'not-a-board'},
    {key:'board\na\n\nA B'},{key:'board\na\n\nB\n'},{key:key('b','x'.repeat(1024))},
    {channel:'catalog'},{channel:'WEB'},{channel:null},{decision:'approved'},
    {receivedAt:'2026-02-29T00:00:00Z'},{receivedAt:'2026-01-01T10:00:00+01:00'},
    {receivedAt:'private-marker'},{receivedAt:'2026-01-01T10:00:00.0000000001Z'}]){
    const bad={...receipt('other',key('b','B'),'scanner'),...change}
    invalid([good,bad],{limit:0})
    invalid([good,bad],{limit:1})
  }
})

test('data accessors stay inert and property inspection errors cannot leak private input',()=>{
  const good=receipt('private-marker',key('a','A'))
  let calls=0
  const accessor={get(){calls++;throw Error('private-marker')}}
  for(const name of Object.keys(good))invalid([Object.defineProperty({...good},name,accessor)])
  for(const name of ['limit','maxParallel'])invalid([good],Object.defineProperty({},name,accessor))
  invalid(Object.defineProperty([],0,accessor))
  invalid([new Proxy(good,{getOwnPropertyDescriptor(){throw Error('private-marker')}})])
  assert.deepEqual(planDiscoveryTurn([Object.defineProperty({...good},'private',accessor)]),{
    ...empty,waves:[[board(good)]]
  })
  assert.equal(calls,0)
})

test('5,000 raw proposals fit, a 5,001st replay fails and the default selects only 30 boards',()=>{
  const rows=Array.from({length:5000},(_,i)=>
    receipt('r'+i,key('same','T'+i),i===4999?'scanner':'web',i))
  const {waves,deferred}=planDiscoveryTurn(rows)
  assert.equal(waves.length,30)
  assert.deepEqual(waves.slice(0,2),[[board(rows[0])],[board(rows.at(-1))]])
  assert.equal(deferred.length,4970)
  assert.deepEqual(deferred[0],board(rows[29]))
  invalid([...rows,rows[0]],{limit:0})
  const aliases=rows.map(r=>({...r,key:rows[0].key}))
  assert.deepEqual(planDiscoveryTurn(aliases,{limit:1}),{
    ...empty,waves:[[{key:rows[0].key,ids:rows.map(r=>r.id)}]]
  })
})
