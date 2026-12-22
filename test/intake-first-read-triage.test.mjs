import assert from 'node:assert/strict'
import {test} from 'node:test'
import {firstReadTriage} from '../intake/first-read-triage.mjs'

const union={provider:'workday',reason:'split_union'}
const feed={provider:'teamtailor',reason:'at_feed_cap'}
const base={...union,listed:8,before:null,earlier:null,matched:true,stopped:false}

function expect(changes,action){
  const result=firstReadTriage(Object.freeze({...base,...changes}))
  assert.deepEqual(result,{action})
  assert.deepEqual(Reflect.ownKeys(result),['action'])
}

test('only the two exact reader outcomes with visible cards are expected partial reads',()=>{
  // The feed limit applies to items before card validation. The visible
  // count need not equal the cap, and Workday unions have no fixed size.
  for(const row of [union,feed]){
    for(const listed of [1,99,100,101,2400,Number.MAX_SAFE_INTEGER]){
      expect({...row,listed},'partial')
      expect({...row,listed,before:listed,earlier:0},'partial')
    }
    expect({...row,listed:0},'review')
    for(const reason of [row.reason.toUpperCase(),row.reason+' ',row.reason+'\n','adapter: '+row.reason])
      expect({...row,reason},'review')
  }
  expect({...union,provider:feed.provider},'review')
  expect({...feed,provider:union.provider},'review')
  for(const provider of ['x','workday_extra','teamtailor2','constructor','a'+'_0'.repeat(20)])
    for(const reason of [union.reason,feed.reason])expect({provider,reason},'review')
})

test('compare against the latest known count and keep a second zero visible after a loss',()=>{
  for(const row of [union,feed,{reason:null},{reason:'reader failed'}]){
    const steady=row.reason===union.reason||row.reason===feed.reason?'partial':'review'
    for(const [earlier,before,listed,action] of [
      [10,null,9,'loss'],[10,null,10,steady],[10,8,9,steady],[10,8,8,steady],
      [10,0,1,steady],[10,0,0,'loss'],[10,null,0,'loss'],[null,1,0,'loss'],
      [0,10,9,'loss'],[0,0,0,'review'],[null,null,0,'review'],[null,0,2,steady],
      [null,Number.MAX_SAFE_INTEGER,Number.MAX_SAFE_INTEGER-1,'loss']
    ])expect({...row,earlier,before,listed},action)
  }
})

test('a current veto wins over identity, a decline and both partial methods',()=>{
  for(const row of [union,feed,{provider:'other',reason:null}]){
    for(const matched of [false,true])for(const listed of [0,7,8,9]){
      expect({...row,matched,listed,before:8,stopped:true},'hold')
      if(!matched)expect({...row,matched,listed,before:8},'identity')
    }
  }
})

test('native stops, refusals and robots restrictions apply even with cards or a missing match',()=>{
  for(const [provider,reasons] of [
    ['greenhouse',['stop: status 401','stop: status 403','stop: status 407','stop: status 429',
      'stop: challenge, status 200','stop: waiting']],
    ['join',['stop: too many requests']],
    ['workday',['split_refused','not_allowed','robots_wildcard','robots_unreadable']],
    ['jazzhr',['refused','refused_locally']],
    ['taleez',['rate_limited','denied','challenge','waiting']],
    ['applicantpro',['refused_503','block_page','outside_window']],
    ['successfactors',['adapter: denied','adapter: refused']],
    ['avature',['adapter: challenge','adapter: request_stopped']]
  ]){
    for(const reason of reasons){
      expect({provider,reason},'hold')
      expect({provider,reason,listed:0,before:1,matched:false},'hold')
      expect({provider,reason,listed:7,before:8},'hold')
    }
  }
})

test('faults, other limits and unrecognized reasons stay under review unless a count fell',()=>{
  for(const reason of [null,'','unknown','reader failed','reader cannot be called','list cut short',
    'postings without identity','adapter: fault','adapter: at_page_cap','split_budget','split_failed',
    'split_short','split_moved','at_cap','empty_unconfirmed','reader_disagrees','malformed_posting',
    'status_500','not refused','unrelated stop: status 429','private\nsplit_union']){
    expect({reason},'review')
    expect({reason,listed:0},'review')
    expect({reason,before:9},'loss')
  }
})

function invalid(row){
  assert.throws(()=>firstReadTriage(row),error=>{
    assert.equal(error.constructor,TypeError)
    assert.equal(error.message,'Invalid first read triage input')
    assert.equal(error.stack,error.toString())
    assert.equal(error.cause,undefined)
    assert.deepEqual(Object.keys(error),[])
    return true
  })
}

test('validate the full projection before any priority shortcut',()=>{
  const row={...base,stopped:true,reason:'private'}
  for(const value of [undefined,null,0,false,'',{},Object.assign([],row),Object.create(row),
    Object.assign(Object.create({}),row),{...row,extra:1},{...row,[Symbol()]:1},
    Object.defineProperty({...row},'hidden',{value:1})])invalid(value)
  for(const name of Object.keys(row)){
    const missing={...row}
    delete missing[name]
    invalid(missing)
    invalid({...missing,extra:1})
    invalid({...row,[name]:undefined})
    invalid(Object.defineProperty({...row},name,{enumerable:false}))
  }
  for(const provider of [null,'','0a','_workday','WORKDAY','work-day','a b','a\n','a'.repeat(42),Object('x')])
    invalid({...row,provider})
  for(const reason of [0,false,Symbol(),[],{},Object('split_union')])invalid({...row,reason})
  invalid({...row,listed:null})
  for(const key of ['listed','before','earlier']){
    for(const value of [-1,0.5,NaN,Infinity,-Infinity,Number.MAX_SAFE_INTEGER+1,'1',true,1n,Object(1)])
      invalid({...row,[key]:value})
  }
  for(const key of ['matched','stopped']){
    for(const value of [null,0,1,'true',Object(false)])invalid({...row,[key]:value})
  }
})

test('no accessor, proxy, coercion or untrusted reason can escape through diagnostics',()=>{
  let visits=0
  function trap(){visits++;throw Error('private')}
  const hostile=new Proxy(base,{get:trap,getPrototypeOf:trap,ownKeys:trap,getOwnPropertyDescriptor:trap})
  invalid(hostile)
  const revoked=Proxy.revocable({},{})
  revoked.revoke()
  invalid(revoked.proxy)
  for(const name of Object.keys(base)){
    invalid(Object.defineProperty({...base},name,{get:trap}))
    invalid(Object.defineProperty({...base},name,{set:trap}))
    invalid({...base,[name]:{[Symbol.toPrimitive]:trap}})
    invalid({...base,[name]:hostile})
  }
  assert.equal(visits,0)
})

test('frozen facts without a prototype can be replayed independently',()=>{
  const row=Object.freeze(Object.assign(Object.create(null),base))
  const first=firstReadTriage(row),second=firstReadTriage(row)
  assert.deepEqual(first,{action:'partial'})
  assert.deepEqual(first,second)
  assert.notEqual(first,second)
})
