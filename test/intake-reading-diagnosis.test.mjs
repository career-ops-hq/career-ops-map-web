import assert from 'node:assert/strict'
import {test} from 'node:test'
import {diagnoseReadings} from '../intake/reading-diagnosis.mjs'

const ats='successfactors',version='a'.repeat(64),otherVersion='b'.repeat(64)
const reading=(i,changes={})=>({
  ats,key:i.toString(16).padStart(64,'0'),version,previous:40,current:40,expected:40,
  state:'complete',...changes
})

test('growth hides a missing last page on 122 sites even when the reader reports complete',()=>{
  // Replay these page shapes with a finite fake transport when a reader
  // revision clusters partial, parse-error or total-mismatch incidents.
  // The last page overlaps the first. The declared total counts distinct ads.
  const first=Array.from({length:30},(_,i)=>i)
  const last=Array.from({length:12},(_,i)=>i+28)
  const distinct=pages=>new Set(pages.flat()).size
  const expected=40
  assert.equal(distinct([first,last]),expected)
  const rows=Array.from({length:122},(_,i)=>reading(i,{
    current:distinct(i%2?[first]:[first,first]),expected
  }))
  rows.push(reading(122,{previous:1,current:2001,expected:2001}))

  // A test based only on completion flags and net growth would pass.
  assert(rows.every(row=>row.state==='complete'))
  assert.equal(rows.reduce((net,row)=>net+row.current-row.previous,0),780)
  assert.deepEqual(diagnoseReadings(rows),{
    checked:123,accepted:1,held:122,incidents:[{
      ats,version,reason:'total-mismatch',action:'diagnose',affected:122,previous:4880,current:3660
    }]
  })
  const restored=rows.slice(0,122).map(row=>({...row,current:distinct([first,last])}))
  restored.push(rows.at(-1))
  assert.deepEqual(diagnoseReadings(restored),{checked:123,accepted:123,held:0,incidents:[]})
})

test('a matching total does not hide a shared 50% drop or mix reader revisions',()=>{
  const older='9'.repeat(64)
  const rows=Array.from({length:122},(_,i)=>reading(i,{current:20,expected:20}))
  rows.push(
    reading(122,{previous:0,current:3000,expected:3000}),
    reading(123,{version:older,previous:20,current:8,expected:null}),
    reading(124,{current:0,expected:0}),
    reading(125,{ats:'a-2',current:12,expected:12}),
    reading(126,{ats:'a0',current:10,expected:null})
  )
  const drop={ats,version,reason:'sharp-drop',action:'diagnose',affected:1,previous:40}
  const result={checked:127,accepted:1,held:126,incidents:[
    {...drop,ats:'a-2',current:12},
    {...drop,ats:'a0',current:10},
    {...drop,version:older,previous:20,current:8},
    {...drop,reason:'empty-after-active',current:0},
    {...drop,affected:122,previous:4880,current:2440}
  ]}
  rows.forEach(Object.freeze)
  assert.deepEqual(diagnoseReadings(Object.freeze(rows)),result)
  assert.deepEqual(diagnoseReadings(rows.toReversed()),result)
  assert.deepEqual(diagnoseReadings(rows),result)
})

test('Workday 429 and other provider pauses survive conflicting counts and repeated diagnosis',()=>{
  const ats='workday'
  const rows=['suspended','rate-limit','partial','parse-error','missing','blocked']
    .map((state,i)=>reading(i,{ats,state,current:0}))
  rows.push(reading(6,{ats,state:'rate-limit',current:null}),reading(7,{ats}))
  const base={ats,version,action:'diagnose',affected:1,previous:40,current:0}
  const result={checked:8,accepted:1,held:7,incidents:[
    {...base,reason:'blocked',action:'pause'},
    {...base,reason:'missing'},
    {...base,reason:'parse-error'},
    {...base,reason:'partial'},
    {...base,reason:'rate-limit',action:'pause',affected:2,previous:80,current:null},
    {...base,reason:'suspended',action:'pause'}
  ]}
  assert.deepEqual(diagnoseReadings(rows),result)
  assert.deepEqual(diagnoseReadings(new Set(rows.toReversed())),result)
})

test('unknowns propagate by column within one cause, including complete with an unknown count',()=>{
  const rows=[
    reading(1,{previous:null,current:0,state:'partial'}),
    reading(2,{previous:20,current:6,state:'partial'}),
    reading(3,{previous:21,current:null}),
    reading(4,{previous:0,current:1,state:'missing'}),
    reading(5,{version:otherVersion,previous:null,current:null,expected:null,state:'missing'})
  ]
  const base={ats,version,action:'diagnose',affected:2}
  const result={checked:5,accepted:0,held:5,incidents:[
    {...base,reason:'missing',previous:21,current:null},
    {...base,reason:'partial',previous:null,current:6},
    {...base,version:otherVersion,reason:'missing',affected:1,previous:null,current:null}
  ]}
  assert.deepEqual(diagnoseReadings(rows),result)
  assert.deepEqual(diagnoseReadings(rows.toReversed()),result)
})

test('zero, expected totals and half-loss boundaries apply per site, even at the safe integer limit',()=>{
  const max=Number.MAX_SAFE_INTEGER,half=Math.floor(max/2)
  for(const [previous,current,expected,reason] of [
    [null,0,null,null],[0,0,0,null],[null,9,9,null],[0,max,max,null],
    [1,0,null,'empty-after-active'],[20,0,0,'empty-after-active'],
    [19,1,1,null],[20,10,null,'sharp-drop'],[20,11,11,null],
    [21,10,10,'sharp-drop'],[21,11,null,null],
    [max,half,null,'sharp-drop'],[max,half+1,null,null],
    [21,0,1,'total-mismatch'],[40,1,0,'total-mismatch'],[null,40,41,'total-mismatch'],
    [null,null,0,'missing']
  ]){
    const row=reading(0,{previous,current,expected})
    const incidents=reason?[{ats,version,reason,action:'diagnose',affected:1,previous,current}]:[]
    assert.deepEqual(diagnoseReadings([row]),{
      checked:1,accepted:reason?0:1,held:reason?1:0,incidents
    })
  }
})

test('a single traversal snapshots reused rows and keeps site hashes out of the result',()=>{
  const longest='a'+'-0'.repeat(23)+'b'
  const source=Object.create(null)
  let passes=0
  const stream={
    *[Symbol.iterator](){
      passes++
      yield Object.assign(source,reading(1,{ats:longest,state:'partial'}))
      yield Object.assign(source,reading(2,{ats:longest,state:'partial',current:5}))
      yield Object.assign(source,reading(3,{ats:'x',current:0,previous:null,expected:null}))
      source.current=900
    }
  }
  assert.deepEqual(diagnoseReadings(stream),{
    checked:3,accepted:1,held:2,incidents:[
      {ats:longest,version,reason:'partial',action:'diagnose',affected:2,previous:80,current:45}
    ]
  })
  assert.equal(passes,1)
  assert.deepEqual(diagnoseReadings([]),{checked:0,accepted:0,held:0,incidents:[]})
})

function invalid(rows){
  assert.throws(()=>diagnoseReadings(rows),error=>{
    assert.equal(error.constructor,Error)
    assert.equal(error.message,'Unable to diagnose readings')
    assert.equal(error.stack,error.toString())
    assert.equal(error.cause,undefined)
    assert.deepEqual(Object.keys(error),[])
    return true
  })
}

test('reject malformed batches, unknown states, noncanonical labels and counts without coercion',()=>{
  const sample=reading(0),limit=Number.MAX_SAFE_INTEGER
  for(const rows of [null,undefined,0,false,'',Object(''),{},()=>{},Array(1),{[Symbol.iterator]:null}])invalid(rows)
  for(const row of [null,undefined,0,{},[],Object.create(sample),{...sample,body:'private'},
    {...sample,[Symbol('extra')]:1}])invalid([row])
  for(const field of Object.keys(sample)){
    const row={...sample}
    delete row[field]
    invalid([row])
    invalid([{...row,[field]:undefined}])
  }
  for(const ats of [null,0,'','A','9abc','-a','a_b','ü','a.b','abc\n','x'.repeat(49)]){
    invalid([reading(0,{ats})])
  }
  for(const name of ['key','version']){
    for(const value of [null,0,'',version.toUpperCase(),'g'.repeat(64),version.slice(1),version+'0',version+'\n']){
      invalid([reading(0,{[name]:value})])
    }
  }
  for(const state of [null,'','COMPLETE','429','closed','retry','constructor'])invalid([reading(0,{state})])
  for(const name of ['previous','current','expected']){
    for(const value of [-1,0.5,NaN,Infinity,-Infinity,limit+1,true,1n,'1',Number.prototype]){
      invalid([reading(0,{state:'rate-limit',[name]:value})])
    }
  }
})

test('a repeated site aborts the whole batch across states, providers and versions',()=>{
  for(const changes of [{},{state:'partial'},{ats:'workday'},{version:otherVersion}]){
    invalid([reading(1),reading(2),reading(1,changes)])
  }
  invalid([reading(1,{state:'rate-limit'}),reading(1,{state:'blocked'})])
})

test('each incident sum is checked even if a gap would make the displayed sum unknown',()=>{
  const max=Number.MAX_SAFE_INTEGER
  for(const name of ['previous','current']){
    const row=(i,n)=>reading(i,{state:'partial',[name]:n})
    const pair=[row(1,max-1),row(2,1)]
    assert.equal(diagnoseReadings(pair).incidents[0][name],max)
    const overflow=[...pair,row(3,1)]
    invalid(overflow)
    invalid([row(4,null),...overflow])
    invalid([...overflow,row(4,null)])
  }
})

test('reject accessors and proxies without evaluating them or formatting private data',()=>{
  let calls=0
  function trap(){calls++;throw Error('private')}
  const accessor={get:trap},proxy={get:trap,getPrototypeOf:trap,getOwnPropertyDescriptor:trap,ownKeys:trap}
  const sample=reading(0)
  for(const field of [...Object.keys(sample),'body',Symbol('private')]){
    invalid([Object.defineProperty({...sample},field,accessor)])
  }
  for(const field of Object.keys(sample))invalid([{...sample,[field]:{[Symbol.toPrimitive]:trap}}])
  invalid([Object.defineProperty({...sample},'current',{set:trap})])
  invalid([new Proxy(sample,proxy)])
  invalid(new Proxy([sample],proxy))
  invalid(Object.defineProperty([sample],0,accessor))
  invalid(Object.defineProperty([sample],'extra',accessor))
  assert.equal(diagnoseReadings(Object.assign([sample],{extra:'private'})).accepted,1)
  invalid(Object.defineProperty([sample],Symbol.iterator,accessor))
  invalid(Object.create(Object.defineProperty({},Symbol.iterator,accessor)))
  const overridden=Object.assign([sample],{*[Symbol.iterator](){yield this[0]}})
  assert.equal(diagnoseReadings(overridden).accepted,1)
  invalid(Object.defineProperty(overridden,0,accessor))
  const method=new Proxy(trap,{apply:trap})
  invalid({[Symbol.iterator]:method})
  invalid({[Symbol.iterator](){return {next:method}}})
  invalid({[Symbol.iterator](){return {get next(){return trap()}}}})
  for(const key of ['done','value']){
    const step=Object.defineProperty({done:false,value:sample},key,accessor)
    invalid({[Symbol.iterator](){return {next:()=>step}}})
  }
  assert.equal(calls,0)
})

test('close a stopped iterator and withhold partial results if iteration or cleanup fails',()=>{
  let closed=0
  function* duplicate(){
    try{
      yield reading(0)
      yield reading(0)
    }finally{
      closed++
      throw Error('private')
    }
  }
  function* broken(){
    yield reading(0,{state:'rate-limit'})
    throw Error('private')
  }
  invalid(duplicate())
  assert.equal(closed,1)
  invalid(broken())
  invalid([reading(0),reading(0)].values())
})
