import assert from 'node:assert/strict'
import {test} from 'node:test'
import {assessRecovery} from '../intake/reading-recovery.mjs'
import {readingSignal} from '../intake/reading-signal.mjs'

const version='a'.repeat(64),older='b'.repeat(64)
const key=i=>i.toString(16).padStart(64,'0')
const target=(i,changes={})=>({key:key(i),before:8,damaged:0,...changes})
const reading=(i,changes={})=>({
  key:key(i),version,current:8,stop:null,finish:'ended',badIds:0,complete:false,...changes
})

// Changing one digit at a time exposes accidental prefix or suffix checks.
function* neighbors(digest){
  for(let i=0;i<digest.length;i++){
    const digit=digest[i]==='0'?'1':'0'
    yield digest.slice(0,i)+digit+digest.slice(i+1)
  }
}

test('all 122 boards return postings but a positive count or an OK signal can mask a shortfall',()=>{
  // Synthetic replay. Growth on one board offsets all losses in the aggregate.
  const targets=Array.from({length:122},(_,i)=>target(i,{damaged:i<84?0:3}))
  const readings=targets.map((_,i)=>reading(i,{
    current:i<84?1:i===121?608:8,
    finish:i>=84&&i<98?'uncertain':'ended',
    badIds:i>=98&&i<112?1:0
  }))
  assert.ok(readings.every((row,i)=>row.current>targets[i].damaged))
  assert.equal(readings.reduce((n,row,i)=>n+row.current-targets[i].before,0),12)
  const ok=readings.filter(({current,stop,finish,badIds,complete},i)=>
    readingSignal({previous:targets[i].before,current,expected:null,stop,finish,badIds,complete}).signal==='ok')
  assert.equal(ok.length,94)

  const result=assessRecovery({targets,readings:readings.toReversed(),version})
  assert.deepEqual(result.totals,{
    checked:122,missing:0,stale:0,paused:0,failed:0,uncertain:28,lower:84,restored:10
  })
  assert.deepEqual(result.plans,[
    ...Array(84).fill('lower'),...Array(28).fill('uncertain'),...Array(10).fill('restored')
  ])
})

test('plans follow the original board order and distinguish absent, stale and failed evidence',()=>{
  const targets=[
    target(5),target(2),target(9),target(1),target(7,{before:9}),target(8),target(3)
  ]
  const readings=[
    reading(7),reading(1,{version:older,stop:'rate-limit'}),reading(3,{finish:'refused'}),
    reading(8,{current:null}),reading(9),reading(5,{badIds:null})
  ]
  targets.forEach(Object.freeze)
  readings.forEach(Object.freeze)
  const input=Object.freeze({targets:Object.freeze(targets),readings:Object.freeze(readings),version})
  const totals={checked:7,missing:1,stale:1,paused:1,failed:1,uncertain:1,lower:1,restored:1}
  const plans=['uncertain','missing','restored','stale','lower','failed','paused']
  assert.deepEqual(assessRecovery(input),{totals,plans})
  assert.deepEqual(assessRecovery({...input,readings:readings.toReversed()}),{totals,plans})
  assert.deepEqual(assessRecovery({...input,targets:targets.toReversed()}),{totals,plans:plans.toReversed()})
})

test('an empty replay leaves every selected board missing',()=>{
  assert.deepEqual(assessRecovery({targets:[target(2),target(1)],readings:[],version}),{
    totals:{checked:2,missing:2,stale:0,paused:0,failed:0,uncertain:0,lower:0,restored:0},
    plans:['missing','missing']
  })
})

function expect(changes,plan,baseline={}){
  const result=assessRecovery({targets:[target(0,baseline)],readings:[reading(0,changes)],version})
  assert.deepEqual(result.plans,[plan])
  assert.equal(result.totals.checked,1)
  assert.equal(result.totals[plan],1)
}

test('the requested version must match exactly, even if postings return or a stop is present',()=>{
  for(const other of neighbors(version))expect({version:other},'stale')
  for(const changes of [{},{stop:'suspended'},{current:null},{finish:'uncertain'},{current:1}]){
    expect({...changes,version:older},'stale')
  }
  const input={targets:[target(0)],readings:[reading(0,{version:older})],version:older}
  assert.deepEqual(assessRecovery(input).plans,['restored'])
})

test('pauses survive positive counts, failed finishes and missing or zero volumes',()=>{
  for(const current of [null,0,1,8,20]){
    for(const stop of ['rate-limit','blocked','suspended','redirect']){
      expect({stop,current,complete:true},'paused')
      expect({stop,current,finish:'fault',badIds:null},'paused')
    }
    expect({current,finish:'refused'},'paused')
    expect({current,stop:'failure',finish:'refused'},'paused')
  }
})

test('a failed attempt differs from a missing attempt and outranks uncertainty',()=>{
  for(const current of [null,0]){
    expect({current},'failed')
    expect({current,finish:'cap',badIds:1},'failed')
  }
  expect({stop:'failure',current:12,complete:true},'failed')
  expect({finish:'fault',current:12,badIds:null},'failed')
})

test('unverified references or an unconfirmed end prevent both volume decisions',()=>{
  for(const current of [1,8,12]){
    for(const finish of [null,'uncertain','short','cap'])expect({current,finish,complete:true},'uncertain')
    for(const badIds of [null,1,Number.MAX_SAFE_INTEGER])expect({current,badIds,complete:true},'uncertain')
  }
})

test('volume uses the pre-damage count and stays independent of certified coverage',()=>{
  for(const complete of [false,true]){
    for(const current of [1,5,6,7])expect({current,complete},'lower',{damaged:5})
    for(const current of [8,9])expect({current,complete},'restored',{damaged:5})
  }
  const max=Number.MAX_SAFE_INTEGER
  expect({current:1},'restored',{before:1})
  expect({current:10},'lower',{before:20})
  expect({current:max-1},'lower',{before:max,damaged:max-1})
  expect({current:max},'restored',{before:max,damaged:max-1})
})

const batch=()=>({targets:[target(0)],readings:[reading(0)],version})

function invalid(input){
  assert.throws(()=>assessRecovery(input),error=>{
    assert.equal(error.constructor,TypeError)
    assert.equal(error.message,'')
    assert.equal(error.stack,error.toString())
    assert.equal(error.cause,undefined)
    assert.deepEqual(Object.keys(error),[])
    return true
  })
}

test('foreign or duplicate readings fail the batch even when another board is missing',()=>{
  const targets=[target(0),target(1)]
  for(const other of neighbors(key(0)))invalid({...batch(),readings:[reading(0,{key:other})]})
  invalid({targets,readings:[reading(0),reading(2)],version})
  invalid({targets,readings:[reading(2,{version:older})],version})
  invalid({targets,readings:[reading(0),reading(1),reading(2)],version})
  invalid({targets:[target(0),target(0,{before:9})],readings:[],version})
  invalid({targets,readings:[reading(1),reading(1)],version})
  invalid({targets,readings:[reading(1,{version:older}),reading(1)],version})
})

test('require an authentic decline and canonical board and reader digests',()=>{
  for(const [before,damaged] of [[0,0],[1,1],[1,2],[-1,-2],[1,-1],[null,0],[1,null],
    ['8',0],[8,'0'],[1.1,1],[2,0.5],[Infinity,0],[Number.MAX_SAFE_INTEGER+1,0]]){
    invalid({...batch(),targets:[target(0,{before,damaged})]})
  }
  for(const value of [null,1,'',version.toUpperCase(),version.slice(1),version+'0',
    version+'\n','z'.repeat(64),Object(version)]){
    invalid({targets:[target(0,{key:value})],readings:[reading(0,{key:value})],version})
    invalid({...batch(),version:value,readings:[]})
    invalid({...batch(),readings:[reading(0,{version:value})]})
  }
})

test('stale or paused evidence still needs valid counts, states and a coverage flag',()=>{
  for(const revision of [older,version]){
    const reject=changes=>invalid({...batch(),readings:[reading(0,{version:revision,stop:'blocked',...changes})]})
    for(const value of [-1,0.1,Number.MAX_SAFE_INTEGER+1,Infinity,NaN,'8',1n,false]){
      reject({current:value})
      reject({badIds:value})
    }
    for(const stop of ['fault','refused','BLOCKED',429])reject({stop})
    for(const finish of ['failure','redirect','missing','ended ',false])reject({finish})
    for(const complete of [null,0,1,'true',Object(false)])reject({complete})
  }
})

test('require dense arrays and the exact projected fields, including on null-prototype records',()=>{
  invalid({...batch(),targets:[],readings:[]})
  for(const value of [null,undefined,0,false,'',{},Array(1),new Set()]){
    invalid(value)
    invalid({...batch(),targets:value})
    invalid({...batch(),readings:value})
  }
  for(const select of [input=>input,input=>input.targets[0],input=>input.readings[0]]){
    for(const name of Object.keys(select(batch()))){
      const input=batch(),row=select(input)
      delete row[name]
      invalid(input)
      row.extra='private'
      invalid(input)
    }
    const input=batch()
    Object.defineProperty(select(input),Symbol('private'),{value:'private'})
    invalid(input)
  }
  const plain=value=>Object.assign(Object.create(null),value)
  const input=plain({targets:[plain(target(0))],readings:[plain(reading(0))],version})
  assert.deepEqual(assessRecovery(input).plans,['restored'])
})

test('never invoke accessors, proxy traps, coercions or an array iterator supplied by the caller',()=>{
  let calls=0
  function trap(){calls++;throw Error('private')}
  const traps={get:trap,ownKeys:trap,getPrototypeOf:trap,getOwnPropertyDescriptor:trap}
  const accessor={get:trap}
  for(const select of [input=>input,input=>input.targets[0],input=>input.readings[0]]){
    for(const name of Object.keys(select(batch()))){
      for(const descriptor of [accessor,{set:trap},{value:{[Symbol.toPrimitive]:trap}}]){
        const input=batch()
        Object.defineProperty(select(input),name,descriptor)
        invalid(input)
      }
    }
  }
  invalid(new Proxy(batch(),traps))
  for(const name of ['targets','readings']){
    const list=batch()[name]
    invalid({...batch(),[name]:new Proxy(list,traps)})
    invalid({...batch(),[name]:[new Proxy(list[0],traps)]})
    invalid({...batch(),[name]:Object.defineProperty([...list],0,accessor)})
    invalid({...batch(),[name]:Object.defineProperty([...list],Symbol.iterator,accessor)})
    invalid({...batch(),[name]:Object.assign([...list],{[Symbol.iterator]:trap})})
  }
  assert.equal(calls,0)
})
