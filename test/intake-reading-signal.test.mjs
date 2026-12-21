import assert from 'node:assert/strict'
import {test} from 'node:test'
import {readingSignal} from '../intake/reading-signal.mjs'

const reading=changes=>({
  previous:8,current:8,expected:null,badIds:0,stop:null,finish:'ended',complete:false,...changes
})

test('an uncertified reader can lose some references without going empty',()=>{
  // Synthetic day with all coverage flags off. Losing one of eight is
  // below both the volume and the percentage thresholds for a sharp drop.
  const day=[
    ...Array.from({length:84},()=>reading({badIds:8,current:0})),
    ...Array.from({length:38},()=>reading({badIds:1,current:7})),
    ...Array.from({length:38},()=>reading({badIds:1})),
    ...Array.from({length:1280},()=>reading())
  ]
  const counts={}
  for(const row of day){
    const {signal,mayRetire}=readingSignal(row)
    assert.equal(mayRetire,false)
    counts[signal]=(counts[signal]??0)+1
  }
  assert.equal(day.length,1440)
  assert.deepEqual(counts,{'invalid-loss':122,watch:38,ok:1280})
})

function expect(changes,signal,mayRetire=false){
  const row=Object.freeze(reading(changes))
  assert.deepEqual(readingSignal(row),{signal,mayRetire})
}

test('explicit pauses outrank refusal, redirect, faults and missing counts',()=>{
  const absent={current:null,expected:8,badIds:1,complete:true}
  for(const stop of ['rate-limit','blocked','suspended']){
    for(const finish of [null,'ended','refused','fault','cap','short','uncertain']){
      expect({...absent,stop,finish},stop)
    }
  }
  for(const stop of [null,'redirect','failure'])expect({...absent,stop,finish:'refused'},'blocked')
  expect({...absent,stop:'redirect',finish:'fault'},'redirect')
  expect({...absent,stop:'failure'},'fault')
  expect({...absent,finish:'fault'},'fault')
  for(const finish of [null,'ended','cap','short','uncertain'])expect({...absent,finish},'missing')
})

test('bad references plus any measured loss outrank page, total and drop signals',()=>{
  for(const finish of [null,'ended','uncertain','cap','short']){
    for(const current of [0,10,19]){
      expect({previous:20,current,expected:20,badIds:1,finish,complete:true},'invalid-loss')
    }
  }
  const loss={previous:20,current:19,badIds:1,finish:'short',complete:true}
  expect({...loss,expected:19,finish:'ended'},'invalid-loss')
  expect({...loss,stop:'rate-limit'},'rate-limit')
  expect({...loss,finish:'refused'},'blocked')
  expect({...loss,stop:'redirect'},'redirect')
  expect({...loss,stop:'failure'},'fault')
  expect({...loss,finish:'fault'},'fault')
})

test('pagination, verifiable totals and drop thresholds precede a watch',()=>{
  const max=Number.MAX_SAFE_INTEGER,half=Math.floor(max/2)
  for(const finish of ['cap','short']){
    expect({finish,current:0,expected:8,complete:true},'partial')
    expect({finish,badIds:2},'partial')
  }
  expect({current:0,expected:8,complete:true},'total-mismatch')
  expect({previous:20,current:10,expected:9,finish:'uncertain'},'total-mismatch')
  expect({previous:null,current:1,expected:0,badIds:1},'total-mismatch')
  for(const [previous,current,signal] of [
    [1,0,'empty-after-active'],[20,0,'empty-after-active'],[19,1,'ok'],
    [20,10,'sharp-drop'],[20,11,'ok'],[21,10,'sharp-drop'],[21,11,'ok'],
    [max,half,'sharp-drop'],[max,half+1,'ok']
  ]){
    expect({previous,current,expected:current,complete:true},signal,signal==='ok')
  }
  expect({current:0,finish:'uncertain'},'empty-after-active')
  expect({previous:20,current:10,badIds:null,finish:'uncertain'},'sharp-drop')
})

test('unreadable references without evidence of loss only warrant observation',()=>{
  for(const [previous,current] of [[null,0],[null,8],[0,0],[8,8],[8,9]]){
    expect({previous,current,badIds:1,complete:true},'watch')
  }
  expect({badIds:Number.MAX_SAFE_INTEGER},'watch')
  expect({current:7,badIds:0,finish:'uncertain',complete:true},'watch')
  expect({previous:null,expected:null,badIds:null,finish:'uncertain'},'watch')
})

test('an otherwise clean reading needs certified coverage, an end and zero bad references for inference',()=>{
  for(const complete of [false,true]){
    for(const finish of [null,'ended']){
      for(const badIds of [null,0]){
        const enabled=complete&&finish==='ended'&&badIds===0
        expect({complete,finish,badIds},'ok',enabled)
      }
    }
  }
  expect({previous:null,current:0,expected:0,complete:true},'ok',true)
  expect({previous:0,current:0,expected:null},'ok')
  expect({previous:8,current:7,expected:null,badIds:null,complete:true},'ok')
  expect({previous:null,current:null,badIds:null,finish:null},'missing')
  expect({previous:0,current:Number.MAX_SAFE_INTEGER,expected:Number.MAX_SAFE_INTEGER,complete:true},'ok',true)
})

function invalid(row){
  assert.throws(()=>readingSignal(row),error=>{
    assert.equal(error.constructor,TypeError)
    assert.equal(error.message,'Invalid reading signal input')
    assert.equal(error.stack,error.toString())
    assert.equal(error.cause,undefined)
    assert.deepEqual(Object.keys(error),[])
    return true
  })
}

test('even a stopped reading must be a closed projection of typed facts',()=>{
  const base=reading({stop:'rate-limit'})
  for(const row of [null,undefined,0,false,'',{},Object.assign([],base),Object.create(base),
    Object.assign(Object.create({extra:true}),base),{...base,body:'private'},
    Object.defineProperty({...base},'hidden',{value:1}),{...base,[Symbol('extra')]:1}])invalid(row)
  for(const name of Object.keys(base)){
    const row={...base}
    delete row[name]
    invalid(row)
    invalid({...row,extra:1})
    invalid({...row,[name]:undefined})
  }
  for(const name of ['previous','current','expected','badIds']){
    for(const value of [-1,0.5,NaN,Infinity,-Infinity,Number.MAX_SAFE_INTEGER+1,'1',true,1n,{}]){
      invalid({...base,[name]:value})
    }
  }
  for(const stop of [false,429,'429','BLOCKED','failure ','fault','refused','constructor'])invalid({...base,stop})
  for(const finish of [false,0,'ENDED','ended\n','blocked','failure','redirect','missing'])invalid({...base,finish})
  for(const complete of [null,0,1,'true',Object(false)])invalid({...base,complete})
})

test('getters, proxy traps and implicit conversions never run',()=>{
  let calls=0
  function trap(){calls++;throw Error('private')}
  const base=reading({stop:'blocked'})
  for(const name of Object.keys(base)){
    invalid(Object.defineProperty({...base},name,{get:trap}))
    invalid(Object.defineProperty({...base},name,{set:trap}))
    invalid({...base,[name]:{[Symbol.toPrimitive]:trap}})
  }
  invalid(Object.defineProperty({...base},'extra',{get:trap}))
  invalid(new Proxy(base,{get:trap,ownKeys:trap,getPrototypeOf:trap,getOwnPropertyDescriptor:trap}))
  assert.equal(calls,0)
})

test('replaying frozen facts with a null prototype yields independent decisions',()=>{
  const row=Object.freeze(Object.assign(Object.create(null),reading({stop:'rate-limit',complete:true})))
  const first=readingSignal(row)
  assert.deepEqual(first,{signal:'rate-limit',mayRetire:false})
  const second=readingSignal(row)
  assert.notEqual(second,first)
  assert.deepEqual(second,first)
})
