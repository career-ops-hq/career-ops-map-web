import assert from 'node:assert/strict'
import {test} from 'node:test'
import {carryReviewedCompanies as carry} from '../intake/company-carry.mjs'
import {profileSlug} from '../intake/company-keys.mjs'

function company(n,changes={}){
  const item={id:n.toString(16).padStart(8,'0')+'abcdef012345',name:'Cedar '+n,
    domain:'cedar-'+n+'.example',slug:'cedar-'+n,board:'ashby:Cedar_'+n,...changes}
  return {...item,oldSlug:profileSlug(item.name,item.id)}
}

function inventory(...items){
  const identities=[],approved=[],verified={}
  for(const {id,name,domain,slug,oldSlug,board} of items){
    const review={reviewedAt:'2026-03-19',banner:false,bio:true}
    identities.push({id,name,slug,domains:[domain],aliases:[],boards:[board],oldSlugs:[oldSlug],
      provider:'board:'+id,...review,status:'verified'})
    approved.push({name,domain,...review})
    verified[board]=domain
  }
  return {identities,approved,verified}
}

function legacy(){
  const data=inventory(company(7),company(8))
  const [first,second]=data.identities
  first.domains.push('archive.example')
  first.boards.push('lever:archive')
  first.oldSlugs.push('archive')
  first.aliases.push('Cedar Research')
  first.group={names:['Historic']}
  data.approved[0].resolved='archive.example'
  data.approved[0].darkIcon=true
  data.verified['lever:archive']='archive.example'
  delete second.oldSlugs
  second.status='pending'
  data.approved.reverse()
  return data
}

function freeze(value){
  if(value&&typeof value==='object'){
    for(const child of Object.values(value))freeze(child)
    Object.freeze(value)
  }
  return value
}

const north=company(1,{name:'Órbita & Cía',slug:'orbita-north'})
const south=company(2,{name:north.name,slug:'orbita-south',board:'lever:South.Co'})
const other=company(3,{name:north.name})
const batch=()=>({base:legacy(),reviewed:inventory(other,south,north),selected:[north,south]})

test('only explicit namesakes travel in selection order, preserving both independent base orders',()=>{
  const input=batch()
  const {reviewed,base}=input
  reviewed.approved[2].initials='OC'
  reviewed.approved.reverse()
  reviewed.identities[0].group='unselected'
  const stale=legacy()
  stale.identities[0].slug='stale-path'
  stale.approved[0].banner=true
  reviewed.identities.push(...stale.identities)
  reviewed.approved.push(...stale.approved)
  Object.assign(reviewed.verified,stale.verified)
  const expected=legacy()
  expected.identities.push(reviewed.identities[2],reviewed.identities[1])
  expected.approved.push(reviewed.approved[0],reviewed.approved[1])
  Object.assign(expected.verified,{[north.board]:north.domain,[south.board]:south.domain})
  const result=carry(freeze(input))
  assert.deepEqual(result,expected)
  assert.equal(result.identities[2].oldSlugs[0],'orbita-cia-00000001')
  assert.deepEqual(Object.keys(result.verified),[...Object.keys(base.verified),north.board,south.board])
  result.identities[0].group.names.push('edit')
  result.identities[2].domains.pop()
  result.approved[2].initials='X'
  assert.deepEqual(base,legacy())
  assert.deepEqual(reviewed.identities[2].domains,[north.domain])
  assert.equal(reviewed.approved[0].initials,'OC')
})

test('replays keep the original positions and append only absent complete bindings',()=>{
  const input=batch()
  const one=carry({...input,selected:[south]})
  const both=carry({...input,base:freeze(one)})
  assert.deepEqual(both.identities.slice(-2),inventory(south,north).identities)
  assert.deepEqual(both.approved.slice(-2),inventory(south,north).approved)
  const again=carry({...input,base:freeze(both)})
  assert.equal(JSON.stringify(again),JSON.stringify(both))
})

function rejects(input){
  assert.throws(()=>carry(input),error=>{
    assert(error instanceof Error)
    assert.equal(error.message,'Invalid reviewed company selection')
    assert.equal(error.stack,error.toString())
    assert.equal(error.cause,undefined)
    assert.deepEqual(Object.keys(error),[])
    return true
  })
}

test('even both unchanged paths do not prove a new owner, domain or board',()=>{
  for(const change of [{name:south.name.toUpperCase()},{id:south.id.slice(0,8)+'e'.repeat(12)},
    {domain:'changed.example'},{board:'ashby:Changed'},{board:south.board.toLowerCase()}]){
    const replacement=company(2,{...south,...change})
    assert.equal(replacement.slug,south.slug)
    assert.equal(replacement.oldSlug,south.oldSlug)
    const input=batch()
    input.reviewed=inventory(north,replacement)
    const before=structuredClone(input)
    rejects(freeze(input))
    assert.deepEqual(input,before)
  }
})

test('a late conflict in either inventory rejects the full selection, including dormant claims',()=>{
  const changes=[
    row=>{row.id=south.id},
    row=>{row.provider='board:'+south.id},
    row=>{row.domains.push(south.domain)},
    row=>{row.boards.push(south.board)},
    row=>{row.slug=south.slug},
    row=>{row.slug=south.oldSlug},
    row=>{row.oldSlugs.push(south.slug)},
    row=>{row.oldSlugs.push(south.oldSlug)}
  ]
  for(const side of ['base','reviewed']){
    for(const change of changes){
      const input=batch()
      change(input[side].identities[0])
      const before=structuredClone(input)
      rejects(freeze(input))
      assert.deepEqual(input,before)
    }
    for(const change of [
      data=>{data.approved[0].domain=south.domain},
      data=>{data.approved[0].resolved=south.domain},
      data=>{data.verified[south.board]=other.domain},
      data=>{data.verified[other.board]=south.domain}
    ]){
      const input=batch()
      change(input[side])
      rejects(input)
    }
  }
})

test('no subset of the three records authorizes a repair or a carry',()=>{
  for(const side of ['base','reviewed']){
    for(let mask=1;mask<7;mask++){
      const input=batch()
      const data=input[side]=inventory(south)
      if(mask&1)data.identities.pop()
      if(mask&2)data.approved.pop()
      if(mask&4)delete data.verified[south.board]
      input.selected=[south]
      rejects(input)
    }
    for(const key of ['identities','approved']){
      const input=batch()
      const data=input[side]=inventory(south)
      data[key].push(structuredClone(data[key][0]))
      input.selected=[south]
      rejects(input)
    }
  }
})

test('a replay cannot replace a different approval, even with the same routes and portal',()=>{
  for(const alter of [
    data=>{data.approved[0].initials='L'},
    data=>{for(const row of [data.identities[0],data.approved[0]])row.reviewedAt='2026-03-20'},
    data=>{for(const row of [data.identities[0],data.approved[0]])row.banner=true},
    data=>{data.identities[0].aliases.push('Historic')},
    data=>{data.identities[0].domains.push('secondary.example')},
    data=>{data.approved[0].darkIcon=true}
  ]){
    const input=batch()
    input.base=inventory(south)
    alter(input.base)
    const before=structuredClone(input)
    rejects(input)
    assert.deepEqual(input,before)
  }
})

test('pilot rows need the exact identity, review fields, approval and single override',()=>{
  for(const [key,changes] of [
    ['identities',[
      {id:north.id},{name:'Different'},{slug:'different'},{aliases:['Another']},
      {domains:[south.domain,other.domain]},{boards:[]},{boards:[south.board,other.board]},
      {oldSlugs:[north.oldSlug]},{oldSlugs:[south.oldSlug,'extra']},{status:'pending'},
      {provider:'board:'+other.id},{reviewedAt:'2026-02-01'},{banner:true},{bio:false},{group:null}
    ]],
    ['approved',[
      {name:'Different'},{domain:other.domain},{reviewedAt:'2026-02-01'},{bio:false},{banner:true},
      {initials:1},{initials:'Ab'},{initials:'ABC'},{initials:''},{initials:undefined},
      {resolved:south.domain},{asset:'unrequested'}
    ]]
  ]){
    const valid=inventory(south)[key][0]
    for(const patch of changes){
      const input=batch()
      Object.assign(input.reviewed[key][1],patch)
      rejects(input)
    }
    for(const field of Object.keys(valid)){
      const input=batch()
      delete input.reviewed[key][1][field]
      rejects(input)
    }
  }
  for(const change of [{reviewedAt:'2026-02-29'},{reviewedAt:'invalid'},{reviewedAt:null},
    {bio:'true'},{banner:0},{banner:null}]){
    const input=batch()
    Object.assign(input.reviewed.identities[1],change)
    Object.assign(input.reviewed.approved[1],change)
    rejects(input)
  }
})

test('a second selection cannot reuse any identifier or either kind of route',()=>{
  rejects({...batch(),selected:[north,{...north}]})
  for(const row of [north,company(3,{id:north.id}),company(3,{board:north.board}),
    company(3,{domain:north.domain}),company(3,{slug:north.slug}),company(3,{slug:north.oldSlug}),
    company(3,{name:north.name,id:north.id.slice(0,8)+'0'.repeat(12)})]){
    const selected=[north,row]
    rejects({base:inventory(),reviewed:inventory(...selected),selected})
  }
})

test('composite accounts keep the literal site and case from the brand index',()=>{
  const first=company(4,{name:'東京',board:'workday:cedar/wd5/Open_Roles'})
  const second=company(5,{board:'oraclecloud:cedar.fa.ocs.oraclecloud.com/SITE_1'})
  const selected=[first,second]
  const reviewed=inventory(...selected)
  for(const row of [reviewed.identities[1],reviewed.approved[1]])Object.assign(row,{banner:true,bio:false})
  reviewed.approved[0].initials='C'
  assert.deepEqual(carry({base:inventory(),reviewed,selected}),reviewed)
  for(const board of ['workday:cedar/wd5/open_roles','workday:cedar/wd6/Open_Roles']){
    rejects({base:inventory(),reviewed,selected:[{...first,board}]})
  }
})

test('invalid selectors fail even when the reviewed inventory repeats the same value',()=>{
  for(const change of [
    {id:'a'.repeat(19)},{id:'A'.repeat(20)},{id:'z'.repeat(20)},{id:'a'.repeat(21)},
    {name:''},{name:' Company'},{name:'A\nB'},{name:'<tag>'},{name:'a'.repeat(151)},
    {domain:'www.invalid.example'},{domain:'Upper.example'},{domain:'http://site.example'},
    {domain:'127.0.0.1'},{domain:'tenant.ashbyhq.com'},{domain:'bad..example'},
    {board:'board\nashby\n\nTenant'},{board:'lever:eu:tenant'},{board:'lever:'},{board:':tenant'},
    {board:'ashby:a b'},{board:'ashby:../other'},{board:'https://tenant.example'},
    {board:'lever:tenant/subsite'},{board:'workday:cedar/wd5/..'},{board:'oraclecloud:host/site'},
    {board:'oraclecloud:cedar.fa.ocs.oraclecloud.com'},
    {slug:'invalid--path'},{slug:'Mixed'},{slug:'remote'},{slug:'country-es'},{slug:'../x'},
    {slug:north.oldSlug},{oldSlug:'different'},{oldSlug:'orbita-cia-00000002'}
  ]){
    const row={...company(1,{...north,...change}),...change}
    rejects({base:inventory(),reviewed:inventory(row),selected:[row]})
  }
})

test('the selection must be a dense, bounded list of records with exactly six data fields',()=>{
  for(const input of [null,undefined,{},[],{...batch(),base:null},{...batch(),reviewed:{}},
    {...batch(),base:{...legacy(),identities:{}}},{...batch(),base:{...legacy(),approved:null}},
    {...batch(),base:{...legacy(),verified:[]}}])rejects(input)
  for(const selected of [null,{},[],Array(1),[north,,south],[null],[[north]],
    [Object.create(north)],[{...north,extra:1}],[{...north,[Symbol()]:true}],
    [Object.defineProperty({...north},'extra',{value:true})],
    Object.assign([north],{[Symbol.iterator]:function*(){yield south}})])
    rejects({...batch(),selected})
  for(const key of Object.keys(north)){
    const row={...north}
    delete row[key]
    rejects({...batch(),selected:[row]})
    rejects({...batch(),selected:[{...north,[key]:null}]})
  }
})

test('both inventories require record rows and own registry collections',()=>{
  for(const side of ['base','reviewed']){
    const input=batch()
    rejects({...input,[side]:Object.create(input[side])})
    for(const key of ['identities','approved']){
      for(const row of [42,'string',null,[]]){
        const data=batch()
        data[side][key].push(row)
        rejects(data)
      }
    }
  }
})

test('rejects accessors and proxies without evaluating a getter, iterator or coercion hook',()=>{
  let reads=0
  function trap(){reads++;throw Error('private receipt')}
  const accessor={get:trap,enumerable:true}
  for(const key of Object.keys(north)){
    const row=Object.defineProperty({...north},key,accessor)
    rejects({...batch(),selected:[south,row]})
    rejects({...batch(),selected:[{...north,[key]:{[Symbol.toPrimitive]:trap}}]})
  }
  const proxy={get:trap,ownKeys:trap,getPrototypeOf:trap,getOwnPropertyDescriptor:trap}
  for(const selected of [
    Object.defineProperty([north],0,accessor),
    Object.defineProperty([north],Symbol.iterator,accessor),
    [Object.defineProperty({...north},'extra',accessor)],
    [new Proxy(north,proxy)],new Proxy([north],proxy)
  ])rejects({...batch(),selected})
  rejects(Object.defineProperty(batch(),'selected',accessor))
  assert.equal(reads,0)
})

test('the 200-company bound applies only to selection, including after a full replay',()=>{
  const selected=Array.from({length:200},(_,i)=>company(i+1))
  const prior=Array.from({length:3750},(_,i)=>company(1000+i))
  const base=inventory(...prior)
  const reviewed=inventory(...prior,...selected.toReversed(),company(5000))
  const merged=carry({base,reviewed,selected})
  assert.deepEqual(merged,inventory(...prior,...selected))
  assert.deepEqual(carry({base:merged,reviewed,selected:selected.toReversed()}),merged)
  rejects({base,reviewed,selected:[...selected,company(5000)]})
})
