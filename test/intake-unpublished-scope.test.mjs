import assert from 'node:assert/strict'
import {test} from 'node:test'
import {unpublishedScope as scope} from '../intake/unpublished-scope.mjs'

const first='2026-12-17T10:00:00Z'
const later='2026-12-18T12:00:00.123456789Z'
const cutoff='2026-12-18T12:00:00.1234567890+00:00'
const keyOf=row=>row.key

function reading(n,count=2,ats='workable'){
  const [host,region,path]={
    workable:['apply.workable.com','','/j/'],
    greenhouse:['job-boards.greenhouse.io','us','/jobs/'],
    lever:['jobs.eu.lever.co','eu','/'],
    ashby:['jobs.ashbyhq.com','','/']
  }[ats]
  const board='Fictional'+n,name='Synthetic Studio '+n
  const key=['board',ats,region,board.toLowerCase()].join('\n'),url='https://'+host+'/'+board
  const cards=Array.from({length:count},(_,i)=>{
    // Posting numbers are local to the board. Card IDs are global.
    const posting_id=String(i+1)
    const source={kind:'employer_board',ats,board,posting_id}
    if(region)source.region=region
    return {id:'jc_'+(n*1000+i).toString(16).padStart(24,'0'),url:url+path+posting_id,source,
      title:'Synthetic role '+i,employer:{name},locations:['Example District'],posted_on:'2026-12-16',
      listing:{state:'listed',first_seen_at:first}}
  })
  return {key,url,profile:{name,domain:null},linked:false,complete:true,cards}
}

function batch(readings=[reading(7),reading(2)],registered=[0]){
  const decisions=readings.map(({url},i)=>({url,status:registered.includes(i)?'registered':'candidate'})).reverse()
  const observations=registered.map(i=>{
    const {key,cards}=readings[i]
    return {key,cards:structuredClone(cards).reverse()}
  }).reverse()
  return {mode:'private-never-served',readings,decisions,observations,cutoff}
}

function freeze(value){
  if(value&&typeof value==='object'){
    for(const child of Object.values(value))freeze(child)
    Object.freeze(value)
  }
  return value
}

function invalid(input){
  assert.throws(()=>scope(input),error=>{
    assert.equal(error.constructor,Error)
    assert.equal(error.message,'Invalid unpublished scope')
    assert.equal(error.stack,error.toString())
    assert.equal(error.cause,undefined)
    assert.deepEqual(Object.keys(error),[])
    return true
  })
}

test('keep the original order of eight private and four official boards with 27 later sightings',()=>{
  const readings=[reading(9),reading(8,8,'lever'),reading(3),reading(12),reading(10,7,'greenhouse'),
    reading(1),reading(6),reading(2,7,'ashby'),reading(11),reading(5),reading(4,5),reading(7)]
  const data=batch(readings,[1,4,7,10])
  for(const {cards} of data.observations)for(const card of cards)card.listing.first_seen_at=later
  const before=structuredClone(data)
  const expected={add:[0,2,3,5,6,8,9,11].map(i=>readings[i].key),
    official:[1,4,7,10].map(i=>readings[i].key),later:27}
  const result=scope(freeze(data))
  assert.deepEqual(result,expected)
  assert.deepEqual(data,before)
  assert.deepEqual(scope(data),expected)
})

test('all candidates and all official boards are valid even at the group limits',()=>{
  for(const n of [1,30]){
    const readings=Array.from({length:n},(_,i)=>reading(n-i,1))
    const keys=readings.map(keyOf)
    assert.deepEqual(scope(batch(readings,[])),{add:keys,official:[],later:0})
    assert.deepEqual(scope(batch(readings,readings.map((_,i)=>i))),{add:[],official:keys,later:0})
  }
})

test('count changed first sightings by card, preserving ties and the inclusive fractional cutoff',()=>{
  const data=batch([reading(1,3),reading(2,2)],[0,1])
  data.observations[0].cards[0].listing.first_seen_at=later
  data.observations[1].cards[0].listing.first_seen_at=first.replace('Z','.0000Z')
  data.observations[1].cards[1].listing.first_seen_at=first.replace('Z','.00000000001Z')
  assert.deepEqual(scope(data),{add:[],official:data.readings.map(keyOf),later:2})
  data.cutoff='2026-12-18T12:00:00.123456788999Z'
  invalid(data)
})

test('only 27 of 1000 decision and observation combinations classify three boards unambiguously',()=>{
  const readings=freeze([reading(9,1),reading(1,1,'ashby'),reading(5,1,'greenhouse')])
  const cases=[
    ['candidate','absent','add'],['candidate','empty'],['candidate','same'],['candidate','later'],['candidate','changed'],
    ['registered','absent'],['registered','empty'],['registered','same','official'],['registered','later','official'],['registered','changed']
  ]
  let accepted=0,rejected=0
  for(const a of cases)for(const b of cases)for(const c of cases){
    const states=[a,b,c]
    const data={mode:'private-never-served',readings,decisions:[],observations:[],cutoff}
    const expected={add:[],official:[],later:0}
    for(const [i,[status,seen,kind]] of states.entries()){
      const {key,url,cards}=readings[i]
      data.decisions.unshift({url,status})
      if(seen!=='absent'){
        const snapshot=seen==='empty'?[]:structuredClone(cards)
        if(seen==='later')snapshot[0].listing.first_seen_at=later
        if(seen==='changed')snapshot[0].title+=' changed'
        data.observations.push({key,cards:snapshot})
      }
      if(kind)expected[kind].push(key)
      if(kind&&seen==='later')expected.later++
    }
    if(states.some(([,,kind])=>!kind)){
      invalid(data)
      rejected++
    }else{
      assert.deepEqual(scope(data),expected)
      accepted++
    }
  }
  assert.equal(accepted,27)
  assert.equal(rejected,973)
})

test('a registered board needs its own nonempty catalog evidence and any row blocks a candidate',()=>{
  const data=batch(),candidate=data.readings[1]
  invalid({...data,observations:[]})
  invalid({...data,observations:[{key:data.readings[0].key,cards:[]}]})
  for(const cards of [[],candidate.cards]){
    const row={key:candidate.key,cards}
    invalid({...data,observations:[...data.observations,row]})
    invalid({...data,observations:[row]})
  }
  invalid({...data,observations:[...data.observations,{key:reading(99).key,cards:[]}]})
  invalid({...data,decisions:data.decisions.map(({url})=>({url,status:'candidate'}))})
})

test('an active, unspecified or ambiguous mode cannot use this partition',()=>{
  for(const mode of [null,false,1,{},'active','served','private','private-never-served ','PRIVATE-NEVER-SERVED'])
    invalid({...batch(),mode})
  for(const data of [undefined,null,[],{},batch([],[]),batch(Array.from({length:31},(_,i)=>reading(i)),[]),
    {...batch(),active:false},{...batch(),publish:true}])invalid(data)
  for(const key of Object.keys(batch())){
    const data=batch()
    delete data[key]
    invalid(data)
    for(const bad of [null,{},''])invalid({...batch(),[key]:bad})
  }
})

test('a candidate-only batch cannot bypass validation of the UTC close',()=>{
  for(const bad of [0,false,'0000-01-01T00:00:00Z','2026-02-29T10:00:00Z','2026-11-31T10:00:00Z',
    '2026-12-20T24:00:00Z','2026-12-20T12:00:60Z','2026-12-20T12:00:00+01:00','2026-12-20',first+'\n'])
    invalid({...batch([reading(1)],[]),cutoff:bad})
})

test('match the closed decisions once by exact URL, without aliases, extra fields or fallback statuses',()=>{
  const data=batch()
  const [candidate,registered]=data.decisions
  for(const decisions of [[],[candidate],[registered,candidate,registered],[candidate,candidate],
    [candidate,{...candidate,status:'registered'}],[candidate,{url:reading(99).url,status:'registered'}]])
    invalid({...data,decisions})
  for(const row of [null,[],{},registered.url,{url:registered.url},{status:'registered'},
    {...registered,url:registered.url.toLowerCase()},{...registered,url:registered.url+'/'},
    {...registered,key:data.readings[0].key},{...registered,url:[registered.url]}])
    invalid({...data,decisions:[candidate,row]})
  for(const status of ['review','retired','stopped','REGISTERED','candidate ',true,null,['registered']])
    invalid({...data,decisions:[candidate,{...registered,status}]})
})

test('observations must be unique, complete and owned by the exact key',()=>{
  const data=batch(),[known]=data.observations
  for(const row of [null,[],{},{key:known.key},{cards:known.cards},{...known,cards:{}},{...known,complete:true},
    {...known,key:known.key.toUpperCase()},{...known,key:reading(99).key},{...known,cards:data.readings[1].cards}])
    invalid({...data,observations:[row]})
  invalid({...data,observations:[known,structuredClone(known)]})
  const both=batch(data.readings,[0,1])
  const [a,b]=both.observations
  invalid({...both,observations:[{...a,cards:b.cards},{...b,cards:a.cards}]})
  invalid({...both,observations:[{...a,cards:[a.cards[0],b.cards[1]]},b]})
})

test('any withdrawal, extra posting, changed evidence or rollback rejects the whole proposal',()=>{
  for(const change of [
    cards=>cards.pop(),cards=>cards.push(reading(7,3).cards[2]),cards=>cards[1]=cards[0],
    cards=>cards[0].title+=' ',cards=>cards[0].locations=[],cards=>cards[0].posted_on='2026-12-15',
    cards=>cards[0].employer.name='Other studio',cards=>cards[0].id=reading(99).cards[0].id,
    cards=>cards[0].url+='/',cards=>cards[0].source.posting_id='other',cards=>cards[0].source.board='other',
    cards=>cards[0].listing.state='not_listed',cards=>cards[0].listing.last_seen_at=later,
    cards=>cards[0].listing.first_seen_at='2026-12-17T09:59:59.999999Z',
    cards=>cards[0].listing.first_seen_at='2026-12-18T12:00:00.12345678901Z'
  ]){
    const data=batch([reading(1),reading(7)],[1])
    change(data.observations[0].cards)
    const snapshot=structuredClone(data)
    invalid(freeze(data))
    assert.deepEqual(data,snapshot)
  }
})

test('reject duplicate or malformed original readings even on the candidate side',()=>{
  const row=reading(1)
  invalid(batch([row,structuredClone(row)],[]))
  for(const change of [
    r=>r.complete=false,r=>r.partial=true,r=>r.cards=[],r=>r.cards.push(r.cards[0]),
    r=>r.key=reading(8).key,r=>r.url=reading(8).url,r=>r.cards[1].source.board='Foreign',
    r=>r.cards[1].employer.name='Foreign',r=>r.cards[1].listing.state='not_listed',
    r=>r.cards[1].listing.first_seen_at='2026-02-29T00:00:00Z',r=>r.cards[1].id='invalid',
    r=>r.cards[0].url=reading(99).cards[0].url,r=>r.cards[1].source.posting_id='1'
  ]){
    const data=batch()
    change(data.readings[1])
    invalid(data)
  }
})

test('reserve card IDs, public paths and employer names across both sides of the partition',()=>{
  for(const collide of [
    (a,b)=>{b.cards[0].id=a.cards[0].id},
    (a,b)=>{a.cards[0].url='https://apply.workable.com/j/1';b.cards[0].url=a.cards[0].url+'/'},
    (a,b)=>{b.profile.name=b.cards[0].employer.name=' '+a.profile.name.toUpperCase()+' '}
  ]){
    const a=reading(1,1),b=reading(2,1)
    collide(a,b)
    for(const row of [a,b])assert.deepEqual(scope(batch([row])),{add:[],official:[row.key],later:0})
    for(const registered of [[],[0],[1],[0,1]])invalid(batch([a,b],registered))
  }
})

test('only inert JSON is accepted and a failed check never invokes input code or exposes its data',()=>{
  let visits=0
  function trap(){visits++;throw Error('private data')}
  const proxy=new Proxy({},{get:trap,getPrototypeOf:trap,ownKeys:trap,getOwnPropertyDescriptor:trap})
  for(const change of [
    x=>Object.defineProperty(x,'mode',{get:trap}),
    x=>Object.defineProperty(x.decisions[0],'url',{get:trap}),
    x=>Object.defineProperty(x.observations[0].cards,'0',{get:trap}),
    x=>Object.defineProperty(x.readings[1].cards[0],'url',{get:trap}),
    x=>x.observations[0].cards[0].source=proxy,x=>x.readings[1].profile=proxy,
    x=>x.readings[1].profile.toJSON=trap,x=>x.decisions[Symbol.iterator]=trap,
    x=>x.readings[1].profile.extra=x,x=>x.observations[0].cards.extra=true,
    x=>delete x.observations[0].cards[1],x=>delete x.readings[1],x=>delete x.decisions[0]
  ]){
    const data=batch()
    change(data)
    invalid(data)
  }
  for(const extra of [undefined,Infinity,NaN,1n,Symbol(),new Date(first),new Map(),'\ud800']){
    const data=batch()
    data.readings[1].profile.extra=extra
    invalid(data)
  }
  invalid(proxy)
  assert.equal(visits,0)
})
