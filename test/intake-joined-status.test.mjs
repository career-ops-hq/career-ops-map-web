import assert from 'node:assert/strict'
import {test} from 'node:test'
import {assessJoinedStatus} from '../intake/joined-status.mjs'

const digest='a'.repeat(64),other='b'.repeat(64)
const listed=2422739

function published(){
  return {outcome:'published',actual:digest,candidate:digest}
}

function ready(built_at){
  return {
    available:true,
    catalog:{digest,built_at,listed},
    store:{phase:'ready',generation:7,
      failed:{unreachable:0,rows_missing:0,query_failed:0},
      skipped:{card_not_json:0,id_not_the_cards:0}}
  }
}

// Replay the December 20 clock gap on three synthetic days.
function fixture(day=20){
  const prefix='2026-12-'+day+'T'
  const roundAt=prefix+'00:34:27Z',joinedAt=prefix+'00:40:50Z'
  return {roundAt,joinedAt,digest,listed,kv:published(),search:published(),
    before:ready(joinedAt),after:ready(joinedAt),probe:true}
}

function legacyExit(roundAt,observations){
  return observations.some(status=>status.catalog.built_at===roundAt)?0:4
}

function check(input,state,reason){
  const output=assessJoinedStatus(input)
  assert.deepEqual(output,{state,reason,retryWrite:false})
  assert.deepEqual(Reflect.ownKeys(output).sort(),['reason','retryWrite','state'])
}

test('the intermediate clock misses the joined publication on six checks each day',()=>{
  for(const day of [18,19,20]){
    const input=fixture(day)
    const checks=Array.from({length:6},()=>ready(input.joinedAt))
    assert.equal(legacyExit(input.roundAt,checks),4)
    assert.equal(legacyExit(input.joinedAt,checks),0)
    check(input,'confirmed','intermediate-clock')
  }
})

test('equal clocks are allowed but never replace the receipts or the query',()=>{
  const input=fixture()
  input.roundAt=input.joinedAt
  check(input,'confirmed','joined')
  check({...input,probe:false},'divergent','query')
  check({...input,probe:null},'hold','incomplete')
  check({...input,search:null},'hold','incomplete')
  check({...input,kv:{...published(),actual:other}},'divergent','receipt')
})

test('the joined listed count is distinct from the totals of either index',()=>{
  for(const n of [1922913,2662279]){
    check({...fixture(),listed:n},'divergent','serving')
  }
  for(const n of [0,Number.MAX_SAFE_INTEGER]){
    const input=fixture()
    input.listed=input.before.catalog.listed=input.after.catalog.listed=n
    check(input,'confirmed','intermediate-clock')
  }
})

test('each destination must attest the published digest as both candidate and actual',()=>{
  for(const name of ['kv','search']){
    const input=fixture()
    for(const field of ['outcome','actual','candidate']){
      const partial=published()
      delete partial[field]
      check({...input,[name]:partial},'hold','incomplete')
    }
    for(const field of ['actual','candidate']){
      check({...input,[name]:{...published(),[field]:other}},'divergent','receipt')
      check({...input,[name]:{...published(),[field]:null}},'hold','incomplete')
      check({...input,[name]:{...published(),[field]:digest.toUpperCase()}},'hold','invalid')
    }
    for(const outcome of ['failed','pending','Published']){
      check({...input,[name]:{...published(),outcome}},'divergent','receipt')
    }
    check({...input,[name]:{...published(),extra:'private'}},'hold','invalid')
  }
  const stale={outcome:'published',candidate:other,actual:other}
  check({...fixture(),kv:stale,search:stale},'divergent','receipt')
})

test('a stable but wrong catalog differs from a transition in either direction',()=>{
  const changes=[
    status=>{status.catalog.digest=other},
    status=>{status.catalog.built_at=fixture().roundAt},
    status=>{status.catalog.listed++}
  ]
  for(const change of changes){
    const stale=fixture()
    change(stale.before)
    change(stale.after)
    check(stale,'divergent','serving')
    for(const side of ['before','after']){
      const moving=fixture()
      change(moving[side])
      check(moving,'divergent','unstable')
    }
  }
  const old=fixture()
  old.before.catalog.built_at=old.after.catalog.built_at=old.roundAt
  assert.equal(legacyExit(old.roundAt,[old.after]),0)
  check(old,'divergent','serving')
})

test('a generation change matters even if the catalog is unchanged',()=>{
  const input=fixture()
  input.after.store.generation++
  check(input,'divergent','unstable')
  delete input.before.store.generation
  check(input,'divergent','unstable')
  delete input.after.store.generation
  check(input,'confirmed','intermediate-clock')
})

test('missing evidence holds the decision',()=>{
  for(const name of ['before','after','kv','search','probe']){
    const input=fixture()
    delete input[name]
    check(input,'hold','incomplete')
    check({...input,[name]:null},'hold','incomplete')
  }
  for(const side of ['before','after']){
    for(const field of ['digest','built_at','listed']){
      const input=fixture()
      delete input[side].catalog[field]
      check(input,'hold','incomplete')
    }
    for(const malformed of [0,{},[],{available:true},false]){
      check({...fixture(),[side]:malformed},'hold','incomplete')
    }
  }
})

test('the adapter must project each observed listed count independently',()=>{
  const input=fixture()
  for(const status of [input.before,input.after]){
    status.cards={listed}
    delete status.catalog.listed
  }
  check(input,'hold','incomplete')
  const project=status=>({...status,catalog:{...status.catalog,listed:status.cards.listed}})
  const assess=(state,reason)=>check({...input,before:project(input.before),after:project(input.after)},state,reason)
  assess('confirmed','intermediate-clock')
  input.after.cards.listed--
  assess('divergent','unstable')
  input.before.cards.listed--
  assess('divergent','serving')
})

test('malformed public values are unusable even when repeated on both reads',()=>{
  for(const patch of [{digest:digest.toUpperCase()},{built_at:'2026-02-29T00:40:50Z'},
    {built_at:'2026-12-20T00:40:50.000Z'},{listed:String(listed)},{listed:-1},{listed:1.5}]){
    const input=fixture()
    for(const status of [input.before,input.after])Object.assign(status.catalog,patch)
    check(input,'hold','incomplete')
  }
  const input=fixture()
  input.before.store.generation=input.after.store.generation='7'
  check(input,'hold','incomplete')
})

test('both public observations need full readiness and every counter at zero',()=>{
  for(const side of ['before','after']){
    for(const phase of ['adding','settling','Ready',null]){
      const input=fixture()
      input[side].store.phase=phase
      check(input,'hold','incomplete')
    }
    for(const available of [false,1,'true',null]){
      const input=fixture()
      input[side].available=available
      check(input,'hold','incomplete')
    }
    for(const group of ['failed','skipped']){
      const fields=Object.keys(fixture()[side].store[group])
      for(const field of fields){
        const missing=fixture()
        delete missing[side].store[group][field]
        check(missing,'hold','incomplete')
      }
      for(const field of [...fields,'future']){
        for(const count of [1,-1,false,'0',null]){
          const input=fixture()
          Object.defineProperty(input[side].store[group],field,{value:count,enumerable:false})
          check(input,'hold','incomplete')
        }
      }
      const extra=fixture()
      extra[side].store[group].future=0
      check(extra,'confirmed','intermediate-clock')
    }
  }
})

test('the sealed target requires exact UTC seconds, a lowercase SHA-256 and a safe count',()=>{
  for(const field of ['roundAt','joinedAt']){
    for(const time of [null,0,{},'2026-02-29T00:00:00Z','2026-12-20T24:00:00Z',
      '2026-12-20T00:40:50.000Z','2026-12-20T00:40:50+01:00','2026-12-20T00:40Z',
      '2026-12-20T00:40:50','2026-12-20T00:40:50Z\n']){
      check({...fixture(),[field]:time},'hold','invalid')
    }
  }
  for(const value of [digest.slice(1),digest+'0',digest.toUpperCase(),'g'.repeat(64),[digest],null]){
    check({...fixture(),digest:value},'hold','invalid')
  }
  for(const n of [null,false,-1,1.5,'2422739',NaN,Infinity,Number.MAX_SAFE_INTEGER+1]){
    check({...fixture(),listed:n},'hold','invalid')
  }
  for(const probe of ['true',0,1,{},[]])check({...fixture(),probe},'hold','invalid')
  const leap=fixture()
  leap.joinedAt=leap.before.catalog.built_at=leap.after.catalog.built_at='2028-02-29T00:00:00Z'
  check(leap,'confirmed','intermediate-clock')
})

test('a summary counter or an audit flag cannot be used as evidence in the projection',()=>{
  for(const value of [true,false,42,0]){
    check({...fixture(),complete:value},'hold','invalid')
  }
  for(const input of [null,undefined,{},[],42,'private',Object.create(fixture()),
    {...fixture(),[Symbol('private')]:true}])check(input,'hold','invalid')
})

test('unreadable fields and private diagnostics never escape or invoke user code',()=>{
  let reads=0
  function fail(){reads++;throw Error('private-detail')}
  const fake={toString:fail}
  check({...fixture(),digest:fake},'hold','invalid')
  check({...fixture(),get joinedAt(){return fail()}},'hold','invalid')
  check({...fixture(),search:{...published(),get actual(){return fail()}}},'hold','invalid')
  check(new Proxy(fixture(),{get:fail,ownKeys:fail,getPrototypeOf:fail}),'hold','invalid')
  for(const side of ['before','after']){
    const input=fixture()
    Object.defineProperty(input[side].store.failed,'query_failed',{get:fail})
    check(input,'hold','incomplete')
    input[side]={get catalog(){return fail()}}
    check(input,'hold','incomplete')
  }
  assert.equal(reads,0)
})

test('replays are independent and input snapshots can be frozen',()=>{
  const input=fixture()
  const original=structuredClone(input)
  function freeze(value){
    if(!value||typeof value!=='object')return
    for(const field of Object.values(value))freeze(field)
    Object.freeze(value)
  }
  freeze(input)
  const result=assessJoinedStatus(input)
  result.retryWrite=true
  check(input,'confirmed','intermediate-clock')
  check({...input,probe:false},'divergent','query')
  check(input,'confirmed','intermediate-clock')
  assert.deepEqual(input,original)
})
