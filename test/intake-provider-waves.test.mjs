import {test} from 'node:test'
import assert from 'node:assert/strict'
import {planPilotBatch} from '../intake/pilot-batch.mjs'
import {planProviderWaves} from '../intake/provider-waves.mjs'

const key=(ats,tenant,region='')=>['board',ats,region,tenant].join('\n')
const item=(ats,tenant,region='')=>({key:key(ats,tenant,region),ids:[ats+':'+region+':'+tenant]})

test('a late provider gets its first turn before a second account of the leading ATS',()=>{
  const many=Array.from({length:98},(_,i)=>item('lever','Tenant'+i,i%2?'eu':''))
  const b=item('workable','Second'),c=item('ashby','Third')
  const work=[...many,b,c]
  assert.deepEqual(planProviderWaves(work,{limit:4}),{
    waves:[[many[0],b],[c,many[1]]],deferred:many.slice(2)
  })
  assert.deepEqual(planProviderWaves(work,{maxParallel:1,limit:3}),{
    waves:[[many[0]],[b],[c]],deferred:many.slice(1)
  })
})

test('the first-appearance order rotates across wave boundaries and shrinking queues',()=>{
  const [a,b,c,d,e,f,g,h,i]=['z','z','z','z','b','b','a','a','d'].map((ats,n)=>item(ats,'t'+n))
  const work=[a,b,c,d,e,f,g,h,i]
  assert.deepEqual(planProviderWaves(work,{maxParallel:3}),{
    waves:[[a,e,g],[i,b,f],[h,c],[d]],deferred:[]
  })
  assert.deepEqual(planProviderWaves(work,{maxParallel:3,limit:5}),{
    waves:[[a,e,g],[i,b]],deferred:[c,d,f,h]
  })
})

test('one ATS uses singleton waves across regions with exact case, accents and receipt links',()=>{
  const work=Object.freeze([
    item('lever','Ágora','eu'),item('lever','ágora','eu'),item('lever','Ágora'),
    item('lever','A\u0301gora','eu'),item('LEVER','Ágora','us')
  ].map(row=>Object.freeze({...row,ids:Object.freeze([...row.ids,'alias:'+row.ids[0]])})))
  const before=structuredClone(work)
  const plan=planProviderWaves(work,{maxParallel:4,limit:4})
  assert.deepEqual(plan,{waves:work.slice(0,4).map(row=>[row]),deferred:[work[4]]})
  const ordered=[...plan.waves.flat(),...plan.deferred]
  for(const [i,row] of ordered.entries())assert.equal(row,work[i])
  assert.deepEqual(planProviderWaves(work,{maxParallel:4,limit:4}),plan)
  assert.deepEqual(work,before)
})

test('only consolidated pilot work participates, keeping every eligible alias together',()=>{
  const eu='board\nlever\neu\nExample',us='board\nlever\n\nExample'
  const other='board\nashby\n\nOther',late=key('workable','Later'),stopped=key('ashby','Withdrawn')
  const row=(id,key,channel,second,decision='eligible')=>({
    id,key,channel,receivedAt:'2026-03-19T13:00:0'+second+'Z',decision
  })
  const rows=[
    row('catalog-only',late,'catalog',0),row('catalog',eu,'catalog',1),
    row('web',eu,'web',2),row('cli',eu,'cli',3),row('second',us,'web',4),
    row('third',other,'cli',5),row('pending',eu,'catalog',6,'review'),
    row('unknown',null,'web',0),row('previous',stopped,'web',0),
    row('veto',stopped,'catalog',9,'excluded')
  ]
  const pilot=planPilotBatch([...rows.toReversed(),{...rows[2]}],{limit:3})
  assert.deepEqual(pilot,{
    work:[{key:eu,ids:['web','cli','catalog']},{key:us,ids:['second']},{key:other,ids:['third']}],
    excluded:['previous','veto'],review:['unknown','pending'],deferred:['catalog-only']
  })
  const [first,second,third]=pilot.work
  assert.deepEqual(planProviderWaves(pilot.work),{waves:[[first,third],[second]],deferred:[]})
  assert.deepEqual(planProviderWaves(pilot.work,{limit:2}),{waves:[[first,third]],deferred:[second]})

  // An upstream cut defers individual receipts. The wave planner cannot
  // retrieve those receipts or expand the set passed in by Studio.
  const early=planPilotBatch(rows,{limit:2})
  assert.deepEqual(early.deferred,['third','catalog-only'])
  assert.deepEqual(planProviderWaves(early.work),{waves:[[first],[second]],deferred:[]})
})

test('empty work, zero selection and the 30-board ceiling preserve the unselected tail',()=>{
  assert.deepEqual(planProviderWaves([]),{waves:[],deferred:[]})
  const work=Array.from({length:35},(_,i)=>item('ashby','t'+i))
  assert.deepEqual(planProviderWaves(work,{limit:0}),{waves:[],deferred:work})
  assert.deepEqual(planProviderWaves(work),{
    waves:work.slice(0,30).map(row=>[row]),deferred:work.slice(30)
  })
  const four=['a','b','c','d'].map(ats=>item(ats,'one'))
  assert.deepEqual(planProviderWaves(four,{maxParallel:4}),{waves:[four],deferred:[]})
})

test('all six-board sequences over three providers agree with a turn-rank oracle',()=>{
  let cases=0
  for(let n=0;n<3**6;n++){
    const providers=Array.from(n.toString(3).padStart(6,'0'),digit=>'zba'[digit])
    const work=providers.map((ats,i)=>item(ats,'t'+i,i%2?'eu':''))
    // Rank independently by occurrence number and then provider debut.
    const ranks=providers.map((ats,i)=>({
      row:work[i],first:providers.indexOf(ats),turn:providers.slice(0,i).filter(p=>p===ats).length
    })).sort((a,b)=>a.turn-b.turn||a.first-b.first)
    for(let limit=0;limit<=work.length;limit++){
      const selected=ranks.slice(0,limit).map(r=>r.row)
      const deferred=work.filter(row=>!selected.includes(row))
      for(let maxParallel=1;maxParallel<=4;maxParallel++){
        const plan=planProviderWaves(work,{limit,maxParallel})
        assert.deepEqual(plan.waves.flat(),selected)
        assert.deepEqual(plan.deferred,deferred)
        let taken=0
        for(const wave of plan.waves){
          const waiting=new Set(ranks.slice(taken).map(r=>r.first))
          assert.equal(wave.length,Math.min(maxParallel,waiting.size,limit-taken))
          assert.equal(new Set(wave.map(r=>providers[work.indexOf(r)])).size,wave.length)
          taken+=wave.length
        }
        cases++
      }
    }
  }
  assert.equal(cases,20412)
})

const invalid=(work,options)=>assert.throws(()=>planProviderWaves(work,options),
  {name:'TypeError',message:'Invalid provider wave input'})

test('invalid limits and parallelism fail even without work',()=>{
  for(const n of [0,-1,5,1.5,NaN,Infinity,'2',null,true])invalid([],{maxParallel:n})
  for(const n of [-1,31,0.5,NaN,Infinity,'30',null,false])invalid([],{limit:n})
  for(const options of [null,1,[]])invalid([],options)
})

test('duplicate boards and reused receipt ids fail even past the selection limit',()=>{
  const a=item('lever','One','eu'),b=item('lever','Two','us')
  invalid([a,a])
  invalid([a,{...a,ids:['other']}],{limit:1})
  invalid([a,{...b,ids:[...b.ids,...a.ids]}],{limit:0})
  invalid([{...b,ids:['same','same']}])
})

test('only four exact fields with real LF separators and nonempty ATS and tenant are keys',()=>{
  const good=item('lever','One')
  for(const bad of [null,1,{},'',String.raw`board\nlever\neu\nExample`,'other\nlever\neu\nOne',
    'board\nlever\nOne','board\n\neu\nOne','board\nlever\neu\n','board\nlever\neu\nOne\n',
    'board\r\nlever\r\neu\r\nOne',key('lever','one two'),key('lev er','One'),key('lever','One',' eu'),
    key('lever','One\u0000'),key('lever','One\t'),key('lever','\ud800')]){
    invalid([good,{key:bad,ids:['private-marker']}],{limit:1})
  }
})

test('malformed items, holes and private diagnostics cannot produce partial output',()=>{
  const a=item('ashby','A')
  for(const work of [null,undefined,{},Array(1),[null],[{}],[{key:a.key}],[{ids:a.ids}],
    [Object.create(a)],[{...a,extra:'private-marker'}]])invalid(work)
  for(const ids of [null,{},'a',[],Array(1),[''],['  '],[' id'],['a\nb'],[1],[null],['\ud800']])
    invalid([{key:a.key,ids}])
  let calls=0
  const accessor={get(){calls++;throw Error('private-marker')}}
  invalid([Object.defineProperty({...a},'key',accessor)])
  invalid([{key:a.key,ids:Object.defineProperty([],0,accessor)}])
  invalid(Object.defineProperty([],0,accessor))
  invalid([a],Object.defineProperty({},'maxParallel',accessor))
  invalid([new Proxy(a,{ownKeys(){throw Error('private-marker')}})])
  assert.equal(calls,0)
})

test('key and receipt length limits include the last valid UTF-16 code unit',()=>{
  const board=key('lever','A','eu').padEnd(1024,'x'),id='🧪'.repeat(512)
  const row={key:board,ids:[id]}
  assert.deepEqual(planProviderWaves([row]),{waves:[[row]],deferred:[]})
  invalid([{...row,key:board+'x'}],{limit:0})
  invalid([{...row,ids:[id+'x']}],{limit:0})
})

test('both the work set and the combined receipt set are bounded before scheduling',()=>{
  const many=Array.from({length:5000},(_,i)=>item('lever','t'+i))
  const {waves,deferred}=planProviderWaves(many)
  assert.equal(waves.length,30)
  assert.equal(deferred.length,4970)
  invalid([...many,item('lever','extra')],{limit:0})
  const all={key:many[0].key,ids:many.map(r=>r.ids[0])}
  assert.deepEqual(planProviderWaves([all]),{waves:[[all]],deferred:[]})
  invalid([all,item('ashby','extra')],{limit:1})
})
