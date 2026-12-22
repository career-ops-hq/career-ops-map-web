import assert from 'node:assert/strict'
import {test} from 'node:test'
import {reviewExclusion} from '../intake/exclusion-review.mjs'

const before='2024-02-28T23:59:58Z'
const excludedAt='2024-02-28T23:59:59Z'
const after='2024-02-29T00:00:00Z'
const code='0123456789abcdef'.repeat(4)
const reading=changes=>({at:after,code,count:3,coverage:'complete',...changes})
const input=changes=>({kind:'reader',excludedAt,active:true,held:false,reading:reading(),...changes})

function invalid(value){
  assert.throws(()=>reviewExclusion(value),error=>{
    assert.equal(error.constructor,TypeError)
    assert.equal(error.message,'Invalid exclusion review input')
    assert.equal(error.stack,error.toString())
    assert.equal(error.cause,undefined)
    assert.deepEqual(Object.keys(error),[])
    return true
  })
}

test('holds, inactivity and other exclusions take precedence across every reading outcome',()=>{
  const attempts=[[null,'no-new-evidence']]
  for(const [coverage,empty,positive] of [
    ['complete','empty-review','complete-review'],
    ['observed','empty-review','observed-review'],
    ['partial','incomplete-review','incomplete-review'],
    ['ambiguous','incomplete-review','incomplete-review'],
    ['failed','failed','failed']
  ]){
    for(const count of [0,1,Number.MAX_SAFE_INTEGER]){
      for(const at of [before,excludedAt]){
        attempts.push([reading({at,coverage,count}),'no-new-evidence'])
      }
      attempts.push([reading({coverage,count}),count===0?empty:positive])
    }
  }

  // Each column fixes active and held. Only one falls through to the reading.
  const columns=[[true,false],[false,false],[true,true],[false,true]]
  for(const [kind,expected] of [
    ['reader',[null,'inactive','hold','hold']],
    ['other',['other','inactive','hold','hold']],
    ['access',['hold','hold','hold','hold']],
    ['policy',['hold','hold','hold','hold']]
  ]){
    for(const [i,[active,held]] of columns.entries()){
      for(const [last,outcome] of attempts){
        const row=input({kind,active,held,reading:last})
        assert.equal(reviewExclusion(row),expected[i]??outcome)
      }
    }
  }
})

test('the latest interruption cannot reuse earlier success or certify observed volume',()=>{
  const original=reading()
  const failed=reading({at:'2024-02-29T00:00:01Z',coverage:'failed',count:3})
  assert.equal(reviewExclusion(input({reading:original})),'complete-review')
  assert.equal(reviewExclusion(input({held:true,reading:failed})),'hold')
  assert.equal(reviewExclusion(input({reading:failed})),'failed')
  assert.equal(reviewExclusion(input({reading:null})),'no-new-evidence')
  assert.equal(reviewExclusion(input({reading:reading({coverage:'observed'})})),'observed-review')
  invalid(input({reading:[original,failed]}))
  invalid(input({reading:failed,previous:original}))
  invalid(input({reading:{...failed,previous:original}}))
})

test('only strictly newer UTC seconds count across calendar boundaries',()=>{
  for(const [early,late] of [
    ['0001-01-01T00:00:00Z','0001-01-01T00:00:01Z'],
    ['1999-12-31T23:59:59Z','2000-01-01T00:00:00Z'],
    ['2000-02-29T23:59:59Z','2000-03-01T00:00:00Z'],
    ['2100-02-28T23:59:59Z','2100-03-01T00:00:00Z'],
    ['9999-12-31T23:59:58Z','9999-12-31T23:59:59Z']
  ]){
    for(const [cut,at,expected] of [[early,late,'complete-review'],[early,early,'no-new-evidence'],
      [late,early,'no-new-evidence']]){
      assert.equal(reviewExclusion(input({excludedAt:cut,reading:reading({at})})),expected)
    }
  }
})

test('reject impossible dates, normalized times, offsets and fractions on both sides',()=>{
  for(const time of [null,0,true,'',Object(after),[after],'0000-01-01T00:00:00Z',
    '1900-02-29T12:00:00Z','2100-02-29T00:00:00Z','2024-02-30T00:00:00Z',
    '2024-04-31T12:00:00Z','2024-13-01T00:00:00Z','2024-00-01T00:00:00Z',
    '2024-01-00T00:00:00Z','2024-2-29T00:00:00Z','2024-02-29T24:00:00Z',
    '2024-02-29T00:60:00Z','2024-02-29T23:59:60Z','2024-02-29','2024-02-29 00:00:00Z',
    '2024-02-29T00:00:00','2024-02-29T00:00:00.000Z','2024-02-29T00:00:00.1Z',
    '2024-02-29T00:00:00+00:00','2024-02-29T01:00:00+01:00',after.toLowerCase(),after+'\n']){
    invalid(input({held:true,excludedAt:time,reading:null}))
    invalid(input({active:false,reading:reading({at:time})}))
  }
})

test('invalid primitives have no shortcut through a hold, a stale attempt or a failure',()=>{
  for(const kind of [null,1,false,'','Reader','reader ','constructor','__proto__',Object('reader')])
    invalid(input({kind,held:true}))
  for(const value of [null,0,1,'true','false',Object(false),{}]){
    invalid(input({kind:'policy',active:value}))
    invalid(input({kind:'access',held:value}))
  }
  for(const coverage of [null,false,'COMPLETE','observed ','complete\n','paused','success','constructor',Object('failed')])
    invalid(input({reading:reading({coverage,at:excludedAt})}))
  for(const count of [null,NaN,-1,0.5,Infinity,-Infinity,Number.MAX_SAFE_INTEGER+1,'1',true,1n,Object(0)])
    invalid(input({kind:'other',reading:reading({coverage:'failed',count})}))
  for(const digest of [null,0,'',code.slice(1),code+'a',code+'\n',code.toUpperCase(),'g'.repeat(64),Object(code)]){
    for(const held of [true,false]){
      invalid(input({held,reading:reading({at:before,coverage:'failed',code:digest})}))
    }
  }
})

test('both records require exactly their own data fields without exposing extra keys',()=>{
  for(const [sample,wrap] of [[input(),row=>row],[reading(),row=>input({held:true,reading:row})]]){
    const reject=row=>invalid(wrap(row))
    for(const value of [false,0,'',undefined,{},Object.assign([],sample),Object.create(sample),
      Object.assign(Object.create({other:true}),sample),{...sample,privateMarker:code},
      Object.defineProperty({...sample},'privateMarker',{value:code}),{...sample,[Symbol('privateMarker')]:1}])
      reject(value)
    for(const key of Object.keys(sample)){
      const missing={...sample}
      delete missing[key]
      reject(missing)
      reject({...missing,privateMarker:code})
      reject({...sample,[key]:undefined})
      reject(Object.defineProperty({...sample},key,{enumerable:false}))
    }
  }
  invalid(null)
  invalid()
})

test('accessors, proxy traps and implicit conversions never execute',()=>{
  let calls=0
  function trap(){calls++;throw Error('privateMarker')}
  const traps={get:trap,getPrototypeOf:trap,getOwnPropertyDescriptor:trap,ownKeys:trap}
  for(const [sample,wrap] of [[input(),row=>row],[reading(),row=>input({held:true,reading:row})]]){
    invalid(wrap(new Proxy(sample,traps)))
    invalid(wrap(Object.defineProperty({...sample},'privateMarker',{get:trap})))
    for(const name of Object.keys(sample)){
      invalid(wrap(Object.defineProperty({...sample},name,{get:trap})))
      invalid(wrap(Object.defineProperty({...sample},name,{set:trap})))
      invalid(wrap({...sample,[name]:{[Symbol.toPrimitive]:trap}}))
    }
  }
  assert.equal(calls,0)
})

test('frozen records with null prototypes replay without mutation or dependence on field order',()=>{
  const freeze=object=>Object.freeze(Object.assign(Object.create(null),object))
  const last=freeze({coverage:'observed',count:1,code:'0'.repeat(64),at:after})
  const row=freeze({reading:last,held:false,active:true,excludedAt,kind:'reader'})
  assert.equal(reviewExclusion(row),'observed-review')
  assert.equal(reviewExclusion({...row,held:true}),'hold')
  assert.equal(reviewExclusion(row),'observed-review')
})
