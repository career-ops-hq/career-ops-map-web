import assert from 'node:assert/strict'
import {test} from 'node:test'
import {discoveryAccounts} from '../intake/discovery-accounts.mjs'

const key=(ats,board,region='')=>['board',ats,region,board].join('\n')
const workday=(tenant,instance,site)=>key('workday',[tenant,instance,site].join('/'))
const oracle=(host,site)=>key('oraclecloud',host+'/'+site)

test('known sites always win and a known instance wins over another instance of the same tenant',()=>{
  const retired=workday('cedar','wd5','Open')
  const pending=workday('cedar','wd72','Campus')
  const known=Object.freeze([retired,pending,retired])
  const same=workday('cedar','wd5','Campus')
  const migrated=workday('cedar','wd105','Open')
  const leads=Object.freeze([retired,same,migrated,pending,workday('cedar','wd72','Open'),
    workday('cedar','wd105','Other'),same,pending,migrated,retired])
  const expected=['known','secondary','alternate','known','secondary','alternate',
    'repeat','known','repeat','known']
  assert.deepEqual(discoveryAccounts(known,leads),expected)
  assert.deepEqual(discoveryAccounts(known.toReversed(),leads),expected)
})

test('only the first site of a new Workday tenant is a new account across all instances',()=>{
  const first=workday('Lab_A','wd5','Site_US')
  const next=workday('Lab_A','wd12','Site_US')
  const leads=[first,next,workday('Lab_A','wd5','Site_UK'),workday('lab_a','wd5','Site_US'),
    workday('Lab_A','wd12','Site_UK'),next,first]
  assert.deepEqual(discoveryAccounts([],leads),[
    'first','additional','additional','first','additional','repeat','repeat'
  ])
  const variants=[workday('Lab_A','wd05','Site_US'),workday('Lab_A','wd5','site_us'),
    workday('Lab_B','wd5','Site_US')]
  assert.deepEqual(discoveryAccounts([first],variants),['alternate','secondary','first'])
})

test('Oracle retains the whole host and never merges namesakes across systems or zones',()=>{
  const host='cedar.fa.oraclecloud.com'
  const us='cedar.fa.us2.oraclecloud.com'
  const eu='cedar.fa.eu.ocs.oraclecloud2.com'
  const ocs='cedar.fa.ocs.oraclecloud.com'
  const known=[oracle(host,'Open'),oracle(ocs,'Open'),workday('birch','wd1','Open')]
  const leads=[oracle(host,'Open'),oracle(host,'Other'),oracle(us,'Open'),oracle(eu,'Open'),
    oracle(us,'Other'),oracle(us,'Open'),oracle(ocs,'New'),oracle('birch.fa.oraclecloud.com','Open'),
    workday('cedar','wd1','Open'),workday('cedar','wd1','Campus'),oracle(eu,'Campus')]
  assert.deepEqual(discoveryAccounts(known,leads),[
    'known','secondary','first','first','additional','repeat','secondary','first',
    'first','additional','additional'
  ])
})

test('exact keys still distinguish unsupported systems, regions and legacy identifiers',()=>{
  const legacy=key('workday','cedar'),other=key('lever','cedar','us')
  const regional=key('workday','cedar/wd5/Open','eu')
  const peer=key('lever','cedar','eu')
  const leads=[legacy,legacy,key('workday','birch'),other,peer,peer,regional,
    key('workday','cedar/wd5/Other','eu'),key('workday','cedar/wd5/Open','us'),
    workday('cedar','wd5','Open'),key('ashby','cedar'),other]
  assert.deepEqual(discoveryAccounts([other,regional,legacy,legacy],leads),[
    'known','known','unknown','known','unknown','repeat','known','unknown','unknown',
    'first','unknown','known'
  ])
})

test('uncertain coordinates keep exact evidence but cannot seed an account',()=>{
  const uncertain=[
    key('workday','cedar/wd5'),key('workday','cedar/wd5/'),
    key('workday','cedar/wd5/Site/extra'),key('workday','cedar/wd1234/Site'),
    key('workday','cedar/WD5/Site'),key('workday','cedar/wd5/../Other'),
    key('workday','cedar/wd5/Site','us'),key('workday','cedar'),
    key('oraclecloud','cedar.fa.oraclecloud.com'),key('oraclecloud','cedar'),
    key('oraclecloud','cedar.fa.oraclecloud.com/Site','eu'),
    key('oraclecloud','cedar.fa.oraclecloud.com/Site/extra'),
    key('oraclecloud','cedar.fa.oraclecloud.com.invalid/Site'),
    key('oraclecloud','cedar.fa.oraclecloud01.com/Site'),
    key('oraclecloud','cedar.fa.oraclecloud.com/%2f'),
    key('other','cedar/wd5/Site'),key('other','cedar.fa.oraclecloud.com/Site'),
    'portal\nworkday\n\ncedar/wd5/Site',key('workday','cedar/wd5/Site')+'\nextra'
  ]
  const valid=[workday('cedar','wd5','Site'),oracle('cedar.fa.oraclecloud.com','Site')]
  const labels=expected=>uncertain.map(()=>expected)
  assert.deepEqual(discoveryAccounts(valid,[...uncertain,...uncertain]),[...labels('unknown'),...labels('repeat')])
  assert.deepEqual(discoveryAccounts(uncertain,[...uncertain,...valid]),[...labels('known'),'first','first'])
  assert.deepEqual(discoveryAccounts([],[...uncertain,...valid]),[...labels('unknown'),'first','first'])
})

test('the same site label, region or name fragment alone cannot imply common ownership',()=>{
  const hosts=['orchid.fa.oraclecloud.com','orchid.fa.us2.oraclecloud.com',
    'orchid.fa.ocs.oraclecloud.com','orchid.fa.eu.ocs.oraclecloud99.com']
  const known=[workday('orchid','wd7','Careers'),oracle('orchid.fa.oraclecloud2.com','Careers')]
  const leads=[...hosts.map(host=>oracle(host,'Careers')),...hosts.map(host=>oracle(host,'careers')),
    workday('orchid-labs','wd7','Careers'),workday('orchid_labs','wd7','Careers'),
    workday('orchid','wd7','careers'),workday('orchid','wd8','Careers')]
  assert.deepEqual(discoveryAccounts(known,leads),[
    'first','first','first','first','additional','additional','additional','additional',
    'first','first','secondary','alternate'
  ])
})

test('both inputs are traversed once and only positional labels escape',()=>{
  const a=workday('private','wd5','Campus'),b=workday('private','wd5','Public')
  const c=workday('private','wd1','Campus'),d=key('unknown','private')
  let reads=0
  function once(values){
    let started=false
    return {*[Symbol.iterator](){
      assert.equal(started,false)
      started=true
      reads++
      yield* values
    }}
  }
  const labels=discoveryAccounts(once([a,a]),once([b,a,c,d,c,b,d,a]))
  assert.equal(reads,2)
  assert.deepEqual(labels,['secondary','known','alternate','unknown','repeat','repeat','repeat','known'])
  assert.doesNotMatch(JSON.stringify(labels),/private|wd5|Campus|workday|board/)
  assert.deepEqual(discoveryAccounts([],[]),[])
  assert.deepEqual(discoveryAccounts(new Set([a,b]),[]),[])
  assert.deepEqual(discoveryAccounts([],new Set([b,c])),['first','additional'])
})

function rejects(known,leads){
  assert.throws(()=>discoveryAccounts(known,leads),error=>{
    assert(error instanceof Error)
    assert.equal(error.message,'Unable to classify discovery accounts')
    assert.equal(error.stack,error.toString())
    assert.equal(error.cause,undefined)
    assert.deepEqual(Object.keys(error),[])
    return true
  })
}

test('unreadable inputs abort even late in a stream without exposing private data',()=>{
  const valid=workday('private','wd5','Site')
  const fail=()=>{throw Error('private https://private.example/careers')}
  const failing={*[Symbol.iterator](){yield valid;fail()}}
  let coerced=0
  const object={toString(){coerced++;return valid}}
  for(const input of [null,undefined,0,false,{},'',valid,Array(1),[valid,null],[object],
    [1],[['text']],[Symbol()],[''],['  '],['\ud800'],{get [Symbol.iterator](){fail()}},failing]){
    rejects(input,[valid])
    rejects([valid],input)
  }
  assert.equal(coerced,0)
  let closed=false
  function* partial(){
    try{
      yield valid
      yield undefined
    }finally{closed=true}
  }
  rejects([],partial())
  assert.equal(closed,true)
})

test('80,000 known keys and 80,000 leads retain all positions across namesakes',()=>{
  const host=n=>'unit-'+n+'.fa.us2.oraclecloud.com'
  function* inventory(){
    for(let i=0;i<20000;i++){
      const tenant='unit-'+i
      yield workday(tenant,'wd1','Open')
      yield workday(tenant,'wd72','Campus')
      yield oracle(host(i),'Open')
      yield key('lever',tenant)
    }
  }
  function* leads(){
    for(let i=0;i<10000;i++){
      const tenant='unit-'+(19999-i)
      const other='unit-'+i+'.fa.oraclecloud.com'
      yield workday('unit-'+i,'wd1','Open')
      yield workday(tenant,'wd72','New')
      yield workday(tenant,'wd3','Campus')
      yield oracle(host(i),'New')
      yield oracle(other,'Open')
      yield oracle(other,'Campus')
      yield key('lever',tenant,'eu')
      yield workday(tenant,'wd3','Campus')
    }
  }
  const labels=discoveryAccounts(inventory(),leads())
  const expected=['known','secondary','alternate','secondary','first','additional','unknown','repeat']
  assert.equal(labels.length,80000)
  for(const [i,label] of labels.entries())assert.equal(label,expected[i%expected.length])
})
