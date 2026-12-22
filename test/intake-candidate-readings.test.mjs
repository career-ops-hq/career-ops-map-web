import {test} from 'node:test'
import assert from 'node:assert/strict'
import {prepareCandidateReadings} from '../intake/candidate-readings.mjs'
import {compareReading} from '../intake/compare-reading.mjs'

const first='2026-12-17T10:00:00Z',later='2026-12-19T10:00:00Z'
const ref=n=>'jc_'+n.toString(16).padStart(24,'0')

function reading(board='StudioNorth',numbers=[1,2]){
  const name='Synthetic '+board,url='https://apply.workable.com/'+board
  const cards=numbers.map(n=>{
    const posting_id='ROLE'+n
    return {id:ref(n),url:url+'/j/'+posting_id,employer:{name},title:'Position '+n,
      source:{kind:'employer_board',ats:'workable',board,posting_id},
      locations:['Madrid'],posted_on:'2026-12-15',listing:{state:'listed',first_seen_at:first}}
  })
  return {key:'board\nworkable\n\n'+board.toLowerCase(),url,cards,linked:true,
    profile:{name,domain:board.toLowerCase()+'.example'}}
}

function reread(row){
  const {key,url,profile,cards}=structuredClone(row)
  for(const card of cards)card.listing={state:'listed',first_seen_at:later,last_seen_at:later}
  return {key,url,profile:{...profile,intro:'New profile',image:{width:64}},cards:cards.reverse()}
}

function freeze(value){
  for(const child of Object.values(value))if(child&&typeof child==='object')freeze(child)
  return Object.freeze(value)
}

test('restore all 18 distinct first sightings by ID while keeping the new order and evidence',()=>{
  const old=reading('StudioNorth',Array.from({length:18},(_,i)=>i+1))
  for(const [i,card] of old.cards.entries())
    card.listing.first_seen_at=new Date(Date.parse(first)+i*1001).toISOString()
  const fresh=reread(old),added=reading('StudioSouth',[20]),omitted=reading('StudioEast',[21])
  fresh.complete=true
  fresh.cards[0].source=Object.fromEntries(Object.entries(fresh.cards[0].source).reverse())
  const input=freeze({readings:[added,fresh],previous:[old,omitted]})
  const expected=structuredClone(input.readings)
  for(const [i,card] of expected[1].cards.entries())
    card.listing.first_seen_at=old.cards.at(-1-i).listing.first_seen_at
  const result=prepareCandidateReadings(input)
  assert.deepEqual(result,expected)
  assert.deepEqual(prepareCandidateReadings({readings:result,previous:input.previous}),expected)
  result[1].profile.image.width=0
  result[1].cards[0].locations.length=0
  result[1].cards[0].listing.last_seen_at=first
  result[0].cards[0].source.board='Edited'
  assert.equal(fresh.profile.image.width,64)
  assert.deepEqual(fresh.cards[0].locations,['Madrid'])
  assert.equal(fresh.cards[0].listing.last_seen_at,later)
  assert.equal(added.cards[0].source.board,'StudioSouth')
})

test('an explicitly empty delivery preserves the entire fresh reading in a deep copy',()=>{
  const readings=freeze([reread(reading())])
  const copy=prepareCandidateReadings({readings,previous:[]})
  assert.deepEqual(copy,readings)
  copy[0].cards[0].employer.name='Edited'
  assert.notEqual(copy[0].cards[0].employer.name,readings[0].cards[0].employer.name)
})

test('a clock shared by the reader cannot merge the ages of different cards',()=>{
  const old=reading(),fresh=reread(old)
  old.cards[1].listing.first_seen_at=later
  fresh.cards[1].listing=fresh.cards[0].listing
  const [copy]=prepareCandidateReadings({previous:[old],readings:[fresh]})
  assert.deepEqual(copy.cards.map(c=>c.listing.first_seen_at),[later,first])
  assert.equal(fresh.cards[1].listing.first_seen_at,later)
})

test('reject rollbacks at any accepted precision and keep the verified spelling on a tie',()=>{
  for(const [verified,earlier,accepted] of [
    [first,'2026-12-16T23:59:59Z','2026-12-17T10:00:00.000Z'],
    ['2026-12-17T10:00:00.123400Z','2026-12-17T10:00:00.123399999Z','2026-12-17T10:00:00.1234Z'],
    ['2026-12-17T10:00:00.0000000001Z',first,'2026-12-17T10:00:00.0000000002Z']
  ]){
    const old=reading(),fresh=reread(old)
    old.cards[0].listing.first_seen_at=verified
    fresh.cards[1].listing.first_seen_at=earlier
    assert.equal(compareReading(old,fresh).status,'unchanged')
    assert.throws(()=>prepareCandidateReadings({previous:[old],readings:[fresh]}),/predates/)
    fresh.cards[1].listing.first_seen_at=accepted
    const [copy]=prepareCandidateReadings({previous:[old],readings:[fresh]})
    assert.equal(copy.cards[1].listing.first_seen_at,verified)
  }
})

test('any substantive change stops the whole selection before promotion',()=>{
  const other=reading('StudioSouth',[3])
  for(const change of [
    r=>r.cards.push(reading('StudioNorth',[4]).cards[0]),
    r=>r.cards.pop(),
    r=>r.cards.length=0,
    r=>r.cards[0].title='Revised',
    r=>r.cards[0].locations.push('Paris'),
    r=>r.cards[0].posted_on='2026-12-16',
    r=>r.cards[0].id=ref(18),
    r=>r.cards[0].url+='/',
    r=>r.profile.domain='changed.example',
    r=>{r.profile.name='Renamed';for(const c of r.cards)c.employer.name=r.profile.name}
  ]){
    const old=reading(),fresh=reread(old)
    change(fresh)
    const input={readings:[reread(other),fresh],previous:[old,other]}
    const before=structuredClone(input)
    assert.throws(()=>prepareCandidateReadings(input),/review/)
    assert.deepEqual(input,before)
  }
})

test('both arrays are mandatory and no caller clock or delivery wrapper is accepted',()=>{
  const readings=[reading()]
  for(const input of [{},{readings},{readings,previous:null},{readings,previous:{readings}},
    {readings:[],previous:readings},{readings,previous:[],now:first},
    {readings,previous:[],first_seen_at:later},{readings:[null],previous:[]},
    {readings,previous:[null]},{readings:new Array(1),previous:[]},
    {readings:Array.from({length:31},(_,i)=>reading('Studio'+i,[i])),previous:[]}]){
    assert.throws(()=>prepareCandidateReadings(input))
  }
})

test('validate first-time and omitted boards, including the registry key and full envelope',()=>{
  for(const corrupt of [
    r=>r.complete=false,r=>r.partial=true,r=>r.error='incomplete',r=>r.cards=[],
    r=>r.key='board\nworkable\n\nother',r=>r.url+='/',
    r=>r.cards[1].source.board='Other',r=>r.cards[0].source.posting_id='UNKNOWN',
    r=>r.cards[0].url='https://apply.workable.com/other/j/ROLE1',
    r=>r.cards[1].employer.name='Different',r=>r.cards[0].id='invalid',
    r=>r.cards[0].listing.state='closed',r=>r.cards[0].listing.first_seen_at='2026-02-31T12:00:00Z',
    r=>r.cards[0].id=r.cards[1].id,r=>r.cards.push(structuredClone(r.cards[0]))
  ]){
    const invalid=reading(),other=reading('StudioSouth',[5])
    corrupt(invalid)
    assert.throws(()=>prepareCandidateReadings({readings:[invalid],previous:[]}))
    assert.throws(()=>prepareCandidateReadings({readings:[other],previous:[invalid]}))
    assert.throws(()=>prepareCandidateReadings({readings:[invalid],previous:[structuredClone(invalid)]}))
  }
})

test('duplicate keys fail separately in each input, even for an omitted board',()=>{
  const row=reading(),twice=[row,structuredClone(row)]
  assert.throws(()=>prepareCandidateReadings({readings:twice,previous:[row]}),/duplicate/)
  assert.throws(()=>prepareCandidateReadings({readings:[reading('StudioSouth',[3])],previous:twice}),/duplicate/)
})

test('a folded key cannot authorize a different board URL even when both readings are valid',()=>{
  const old=reading(),fresh=reread(old)
  fresh.url=fresh.url.toLowerCase()
  for(const card of fresh.cards){
    card.source.board=card.source.board.toLowerCase()
    card.url=fresh.url+'/j/'+card.source.posting_id
  }
  assert.equal(compareReading(fresh,fresh).status,'unchanged')
  assert.throws(()=>prepareCandidateReadings({readings:[fresh],previous:[old]}),/review/)
})

test('an unregionalized source cannot introduce a region through string coercion',()=>{
  const row=reading('StudioNorth',[1]),card=row.cards[0]
  row.key='board\nashby\n\nstudionorth'
  row.url='https://jobs.ashbyhq.com/StudioNorth'
  card.url=row.url+'/ROLE1'
  card.source.ats='ashby'
  assert.deepEqual(prepareCandidateReadings({readings:[row],previous:[]}),[row])
  for(const region of [false,0]){
    card.source.region=region
    row.key=['board','ashby',region,'studionorth'].join('\n')
    assert.throws(()=>prepareCandidateReadings({readings:[row],previous:[]}))
  }
})

test('reserve IDs, normalized posting paths and employer names across the whole delivery',()=>{
  for(const collide of [
    (a,b)=>b.cards[0].id=a.cards[0].id,
    (a,b)=>{
      a.cards[0].url='https://apply.workable.com/j/ROLE1'
      b.cards[0].url=a.cards[0].url+'/'
      b.cards[0].source.posting_id='ROLE1'
    },
    (a,b)=>b.cards[0].employer.name=b.profile.name=' '+a.profile.name.toUpperCase()+' '
  ]){
    const a=reading(),b=reading('StudioSouth',[3])
    collide(a,b)
    assert.equal(compareReading(a,a).status,'unchanged')
    assert.equal(compareReading(b,b).status,'unchanged')
    assert.throws(()=>prepareCandidateReadings({readings:[b],previous:[a]}),/identity/)
    assert.throws(()=>prepareCandidateReadings({readings:[a,b],previous:[]}),/identity/)
    assert.throws(()=>prepareCandidateReadings({readings:[a],previous:[a,b]}),/identity/)
  }
})

test('posting numbers are scoped to a verified board, including its region',()=>{
  const rows=['us','eu'].map((region,i)=>{
    const row=reading('Studio'+region,[i+1]),card=row.cards[0]
    row.key='board\nlever\n'+region+'\nnewstudio'
    row.url='https://jobs.'+(region==='eu'?'eu.':'')+'lever.co/NewStudio'
    Object.assign(card.source,{ats:'lever',region,board:'NewStudio',posting_id:'ROLE1'})
    card.url=row.url+'/ROLE1'
    return row
  })
  const fresh=rows.map(reread).reverse()
  const copy=prepareCandidateReadings({readings:fresh,previous:rows})
  assert.deepEqual(copy.map(r=>r.key),[rows[1].key,rows[0].key])
  assert.deepEqual(copy.map(r=>r.cards[0].listing.first_seen_at),[first,first])
  fresh[0].key=rows[0].key
  assert.throws(()=>prepareCandidateReadings({readings:[fresh[0]],previous:[]}),/key/)
})
