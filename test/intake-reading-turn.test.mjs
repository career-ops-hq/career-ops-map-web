import assert from 'node:assert/strict'
import {test} from 'node:test'
import {readingTurn} from '../intake/reading-turn.mjs'

const now='2026-03-01T00:00:00Z',at='2026-02-01T00:00:00Z'
const early='2026-02-25T00:00:00Z',late='2026-02-28T23:59:59Z',future='2026-03-01T00:00:01Z'
const options={now,limit:10,providerLimit:5}
const row=(i,changes={})=>({
  key:i.toString(16).padStart(64,'0'),ats:'alpha',listed:1,at,due:now,
  owner:'round',hold:false,failures:0,...changes
})

test('an additions-only pass leaves previously read boards due even when they list no jobs',()=>{
  const rows=[
    row(0,{due:late,listed:7}),row(1,{at:null,listed:0}),
    row(2,{due:null,listed:9}),row(3,{due:future,listed:5}),row(4,{listed:0})
  ]
  assert.deepEqual(rows.flatMap((r,i)=>r.at===null?[i]:[]),[1])
  const result=readingTurn(rows,options)
  assert.deepEqual(result.plans,[0,4])
  const counts={sources:5,listed:21,undated:1,separate:0,blocked:0,failed:0,missing:1,
    future:1,due:2,selected:2,selectedJobs:7,dueJobs:7}
  assert.deepEqual(result.totals,{...counts,byAts:[{ats:'alpha',...counts}]})
})

function backlog(){
  return [
    row(0,{due:early,listed:900}),row(7,{due:late,listed:800}),row(2,{due:late,listed:800}),
    row(3,{ats:'beta',due:early,listed:2}),row(4,{ats:'beta',due:early}),
    row(5,{ats:'gamma',listed:5000}),row(6,{ats:'gamma'})
  ]
}

test('each round ranks the remaining provider heads by delay, jobs and stable key',()=>{
  const result=readingTurn(backlog(),{now,limit:5,providerLimit:3})
  // Beta leads the second round. The smaller of two equal alpha keys follows it.
  assert.deepEqual(result.plans,[0,3,5,4,2])
  const active=(sources,listed,selected,selectedJobs)=>({
    sources,listed,undated:0,separate:0,blocked:0,failed:0,missing:0,future:0,
    due:sources,selected,selectedJobs,dueJobs:listed
  })
  assert.deepEqual(result.totals,{...active(7,7504,5,6703),byAts:[
    {ats:'alpha',...active(3,2500,2,1700)},
    {ats:'beta',...active(2,3,2,3)},
    {ats:'gamma',...active(2,5001,1,5000)}
  ]})
})

const zero={sources:0,listed:0,undated:0,separate:0,blocked:0,failed:0,missing:0,
  future:0,due:0,selected:0,selectedJobs:0,dueJobs:0}

test('holds, separate ownership and interrupted reads take priority over dates',()=>{
  const rows=[
    row(0,{ats:'z',listed:13,owner:'separate',hold:true,failures:2}),
    row(1,{ats:'z',listed:5,owner:'separate',failures:2}),
    row(2,{ats:'a0',listed:99,failures:1}),
    row(3,{ats:'a0',listed:0,at:null,due:null,failures:1}),
    row(4,{ats:'a-',listed:0,at:null,due:null}),
    row(5,{ats:'a',listed:12,due:null}),
    row(6,{ats:'a',listed:14,due:future}),
    row(7,{ats:'a',listed:4}),
    row(8,{ats:'a-',listed:0,at:null,owner:'separate'}),
    row(9,{ats:'a-',listed:0,at:null,hold:true,failures:2})
  ]
  assert.deepEqual(readingTurn(rows,options),{plans:[7],totals:{
    sources:10,listed:147,undated:1,separate:2,blocked:2,failed:2,missing:1,
    future:1,due:1,selected:1,selectedJobs:4,dueJobs:4,byAts:[
      {...zero,ats:'a',sources:3,listed:30,missing:1,future:1,due:1,selected:1,selectedJobs:4,dueJobs:4},
      {...zero,ats:'a-',sources:3,undated:1,separate:1,blocked:1},
      {...zero,ats:'a0',sources:2,listed:99,failed:2},
      {...zero,ats:'z',sources:2,listed:18,separate:1,blocked:1}
    ]
  }})
  assert.deepEqual(readingTurn(rows,{...options,now:future}).plans,[7,6])
})

test('an empty day or a day reserved entirely for other owners schedules nothing',()=>{
  assert.deepEqual(readingTurn([],options),{plans:[],totals:{...zero,byAts:[]}})
  const rows=['z','a'].map((ats,i)=>row(i,{ats,due:early,owner:'separate'}))
  assert.deepEqual(readingTurn(rows,options),{plans:[],totals:{
    ...zero,sources:2,listed:2,separate:2,byAts:[
      {...zero,ats:'a',sources:1,listed:1,separate:1},
      {...zero,ats:'z',sources:1,listed:1,separate:1}
    ]
  }})
})

test('limits constrain selection without erasing any of the due workload',()=>{
  const rows=backlog(),max=Number.MAX_SAFE_INTEGER
  for(const [limit,providerLimit,expected] of [
    [0,0,[]],[0,2,[]],[3,0,[]],[2,3,[0,3]],[4,2,[0,3,5,4]],[10,1,[0,3,5]],
    [10,2,[0,3,5,4,2,6]],[max,max,[0,3,5,4,2,6,1]]
  ]){
    const {plans,totals}=readingTurn(rows,{now,limit,providerLimit})
    assert.deepEqual(plans,expected)
    assert.equal(totals.selected,expected.length)
    assert.equal(totals.selectedJobs,expected.reduce((n,i)=>n+rows[i].listed,0))
    assert.equal(totals.due,7)
    assert.equal(totals.dueJobs,7504)
    for(const stats of totals.byAts)assert.ok(stats.selected<=providerLimit)
  }
})

test('equal priorities use the board digest across providers and survive reordered input',()=>{
  const rows=[row(4),row(1,{ats:'z'}),row(2),row(3,{ats:'z'})]
  rows.forEach(Object.freeze)
  const fixed=Object.freeze({...options,limit:3})
  const first=readingTurn(Object.freeze(rows),fixed)
  assert.deepEqual(first.plans,[1,2,3])
  for(const input of [rows.toReversed(),[rows[2],rows[1],rows[3],rows[0]]]){
    const {plans,totals}=readingTurn(input,fixed)
    assert.deepEqual(totals,first.totals)
    assert.deepEqual(plans.map(i=>input[i].key),first.plans.map(i=>rows[i].key))
  }
})

test('50,000 synthetic sources keep additions, existing boards and two separate systems apart',()=>{
  const rows=Array.from({length:50000},(_,i)=>{
    if(i>=47000)return row(i,{ats:'s'+i%2,owner:'separate',listed:2})
    const ats='p'+i%14
    if(i>=42264)return row(i,{ats,at:null,listed:0})
    return row(i,{ats,due:i<42000?late:future})
  }).reverse()
  const {plans,totals}=readingTurn(rows,{now,limit:50000,providerLimit:2})
  assert.deepEqual(plans,Array.from({length:28},(_,i)=>49999-i))
  const {byAts,...all}=totals
  assert.deepEqual(all,{...zero,sources:50000,listed:48264,undated:4736,separate:3000,
    future:264,due:42000,dueJobs:42000,selected:28,selectedJobs:28})
  assert.equal(byAts.length,16)
  for(const stats of byAts){
    assert.equal(stats.selected,stats.ats.startsWith('p')?2:0)
    for(const name of Object.keys(zero))assert.ok(Number.isSafeInteger(stats[name]))
  }
})

function invalid(rows,config=options){
  assert.throws(()=>readingTurn(rows,config),error=>{
    assert.equal(error.constructor,TypeError)
    assert.equal(error.message,'Invalid reading turn input')
    assert.equal(error.stack,error.toString())
    assert.equal(error.cause,undefined)
    assert.deepEqual(Object.keys(error),[])
    return true
  })
}

test('the supplied UTC second alone controls the cut, including leap days and year boundaries',()=>{
  const leap='2024-02-29T23:59:59Z'
  const rows=[
    row(0,{at:leap,due:'2025-01-01T00:00:00Z'}),
    row(1,{at:'2024-01-20T00:00:00Z',due:leap}),
    row(2,{at:'2023-12-31T23:59:59Z',due:'2024-12-31T23:59:59Z'})
  ]
  assert.deepEqual(readingTurn(rows,{...options,now:leap}).plans,[1])
  assert.deepEqual(readingTurn(rows,{...options,now:rows[0].due}).plans,[1,2,0])
  for(const time of [0,false,'','2026-02-29T00:00:00Z','2026-04-31T00:00:00Z',
    '2026-03-01T24:00:00Z','2026-03-01T00:00:60Z','2026-03-01T00:00:00.000Z',
    '2026-03-01T00:00:00+00:00','2026-03-01','2026-03-01 00:00:00Z',now+'\n',Object(now)]){
    invalid([],{...options,now:time})
    invalid([row(0,{at:time,hold:true})])
    invalid([row(0,{due:time,owner:'separate'})])
  }
  invalid([],{...options,now:null})
})

test('validate every source even with no slots, including exclusions and duplicates across ATS',()=>{
  const disabled={now,limit:0,providerLimit:0}
  for(const changes of [{},{hold:true},{failures:1},{owner:'separate'}]){
    invalid([row(0,{...changes,at:null,listed:1})],disabled)
    invalid([row(0),row(0,{...changes,ats:'other'})],disabled)
  }
  invalid([row(1),row(1)])
  const digest='a'.repeat(64)
  for(const key of [0,null,'',digest.slice(1),digest+'0',digest+'\n',digest.toUpperCase(),'g'.repeat(64)]){
    invalid([row(0,{key})])
  }
  for(const ats of [null,1,'','X','-x','1a','a_b','ü','a.b','abc\n','x'.repeat(49)])invalid([row(0,{ats})])
  for(const owner of [null,false,'','ROUND','other'])invalid([row(0,{owner})])
  for(const hold of [null,0,1,'false',Object(true)])invalid([row(0,{hold})])
  for(const value of [-1,0.5,NaN,Infinity,Number.MAX_SAFE_INTEGER+1,null,false,'1',1n]){
    for(const field of ['limit','providerLimit'])invalid([],{...options,[field]:value})
    for(const field of ['listed','failures'])invalid([row(0,{[field]:value})])
  }
})

test('bound volume across all providers, including jobs outside the selection',()=>{
  const max=Number.MAX_SAFE_INTEGER,large=row(1,{listed:max})
  const result=readingTurn([large,row(0,{listed:0})],options)
  assert.deepEqual(result.plans,[0,1])
  assert.equal(result.totals.listed,max)
  assert.equal(result.totals.selectedJobs,max)
  assert.equal(result.totals.dueJobs,max)
  invalid([large,row(0)])
  invalid([large,row(0,{ats:'other',hold:true})],{...options,limit:0})
})

test('accept only the closed data projection without calling accessors, proxies or coercions',()=>{
  let calls=0
  function trap(){calls++;throw Error('private')}
  const traps={get:trap,getPrototypeOf:trap,getOwnPropertyDescriptor:trap,ownKeys:trap}
  const sample=row(1,{ats:'a'+'-'.repeat(47)})
  const plain=value=>Object.assign(Object.create(null),value)
  assert.deepEqual(readingTurn([plain(sample)],plain(options)).plans,[0])
  for(const rows of [null,undefined,'',{},new Set([sample]),Array(1),[null],[[]],[Object.create(sample)],
    new Proxy([sample],traps),[new Proxy(sample,traps)],Object.defineProperty([sample],0,{get:trap}),
    Object.defineProperty([sample],Symbol.iterator,{get:trap})])invalid(rows)
  assert.throws(()=>readingTurn([sample]))
  for(const config of [null,0,[],Object.create(options),new Proxy(options,traps)])invalid([sample],config)
  for(const value of [sample,options]){
    const reject=copy=>value===sample?invalid([copy]):invalid([sample],copy)
    reject({...value,private:'private'})
    reject(Object.defineProperty({...value},Symbol('hidden'),{get:trap}))
    for(const name of Object.keys(value)){
      const copy={...value}
      delete copy[name]
      reject(copy)
      reject({...copy,extra:null})
      reject({...value,[name]:undefined})
      reject({...value,[name]:{[Symbol.toPrimitive]:trap}})
      reject(Object.defineProperty({...value},name,{get:trap}))
      reject(Object.defineProperty({...value},name,{set:trap}))
    }
  }
  assert.equal(calls,0)
})
