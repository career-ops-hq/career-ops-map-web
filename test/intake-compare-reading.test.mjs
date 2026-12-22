import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {compareReading} from '../intake/compare-reading.mjs'
import {restoreReadings} from '../intake/consolidate.mjs'
import {asSource} from '../intake/snapshot.mjs'
import {readings} from './fixtures/board-readings.mjs'

// Use the offline widget and the registry envelopes from the consolidation
// fixtures. Only the registry reader can certify an actual complete batch.
const {workable}=readings
const [job]=JSON.parse(workable.respond('https://apply.workable.com/api/v1/widget/accounts/example-tenant').body).jobs
const first='2026-12-18T15:24:26Z',later='2026-12-19T10:00:00Z'
const ref=n=>'jc_'+n.toString(16).padStart(24,'0')

function active(...numbers){
  const url=workable.board,board=new URL(url).pathname.slice(1),name=workable.name
  const cards=numbers.map(n=>{
    const posting_id=n===1?job.shortcode:'ROLE'+n
    return {id:ref(n),url:job.url.replace(job.shortcode,posting_id),title:job.title,employer:{name},
      source:{kind:'employer_board',ats:'workable',board,posting_id},locations:[job.city+' · '+job.country],
      listing:{state:'listed',first_seen_at:first}}
  })
  return {key:['board','workable','',board].join('\n'),url,profile:{name,domain:null},linked:false,cards}
}

function observed(...numbers){
  const {key,url,profile,cards}=active(...numbers)
  for(const card of cards)card.listing.first_seen_at=later
  return {key,url,profile:{...profile,id:null,image:null,intro:'Reader only'},cards}
}

function freeze(object){
  for(const value of Object.values(object))if(value&&typeof value==='object')freeze(value)
  return Object.freeze(object)
}

function blocked(previous,fresh){
  const result=compareReading(previous,fresh)
  assert.match(result.reason,/^[a-z-]+$/)
  assert.deepEqual(result,{status:'blocked',reason:result.reason,added:[],updated:[],removed:[],reading:null})
}

test('a later clock, reordered cards and fresh profile evidence do not change a sealed reading',()=>{
  const previous=active(8,1),fresh=observed(1,8)
  previous.linked=true
  previous.profile.domain=fresh.profile.domain='observatory.example'
  fresh.cards[1].listing.last_seen_at=later
  fresh.cards[0].source=Object.fromEntries(Object.entries(fresh.cards[0].source).reverse())
  const result=compareReading(freeze(previous),freeze(fresh))
  assert.deepEqual(result,{status:'unchanged',reason:result.reason,added:[],updated:[],removed:[],reading:previous})
  assert.ok(result.reason)
  result.reading.cards[0].locations.length=0
  result.reading.profile.name='Edited copy'
  assert.equal(previous.cards[0].locations.length,1)
  assert.equal(previous.profile.name,workable.name)
})

test('update A, withdraw B and add C without reusing a link or resetting the age of A',()=>{
  const previous=active(1,2),fresh=observed(3,1)
  fresh.cards[1].title='Senior engineer'
  const result=compareReading(freeze(previous),freeze(fresh))
  assert.equal(result.status,'changed')
  assert.deepEqual(result.added,[ref(3)])
  assert.deepEqual(result.updated,[ref(1)])
  assert.deepEqual(result.removed,[ref(2)])
  assert.deepEqual(result.reading,{...previous,cards:[{...previous.cards[0],title:'Senior engineer'},fresh.cards[0]]})
  const replay=compareReading(result.reading,{...fresh,cards:fresh.cards.toReversed()})
  assert.equal(replay.status,'unchanged')
  assert.deepEqual(replay.reading,result.reading)
  result.reading.cards[1].employer.name='Edited copy'
  assert.equal(fresh.cards[0].employer.name,workable.name)
})

test('complete boards can grow or shrink without any business edits',()=>{
  const initial=active(2)
  const growth=compareReading(initial,observed(1,2))
  assert.equal(growth.status,'changed')
  assert.deepEqual([growth.added,growth.updated,growth.removed],[[ref(1)],[],[]])
  const smaller=compareReading(growth.reading,observed(1))
  assert.equal(smaller.status,'changed')
  assert.deepEqual([smaller.added,smaller.updated,smaller.removed],[[],[],[ref(2)]])
  assert.deepEqual(smaller.reading.cards,[growth.reading.cards[1]])
  assert.equal(smaller.reading.cards[0].listing.first_seen_at,later)
})

test('a location or publication date alone changes the posting, including clearing a value',()=>{
  const previous=active(1,2,3),fresh=observed(1,2,3)
  previous.cards[2].posted_on='2026-11-07'
  fresh.cards[0].locations=['Lisbon · Portugal']
  fresh.cards[1].posted_on='2026-12-10'
  fresh.cards[2].posted_on=null
  const {reading,updated,status}=compareReading(previous,fresh)
  assert.equal(status,'changed')
  assert.deepEqual(updated,[1,2,3].map(ref))
  assert.deepEqual(reading.cards,fresh.cards.map(c=>({...c,listing:{state:'listed',first_seen_at:first}})))
})

test('only additions are appended by ID and the proposal round-trips through delivery ordering',t=>{
  const previous=active(9,8,7,6,5),fresh=observed(7,4,5,9,1)
  fresh.cards[0].locations=[]
  fresh.cards[3].title='Analyst'
  const {added,removed,updated,reading}=compareReading(previous,fresh)
  assert.deepEqual([added,updated,removed],[[1,4],[7,9],[6,8]].map(ids=>ids.map(ref)))
  assert.deepEqual(reading.cards.map(c=>c.id),[9,7,5,1,4].map(ref))
  const directory=mkdtempSync(join(tmpdir(),'compare-reading-'))
  t.after(()=>rmSync(directory,{recursive:true,force:true}))
  const catalog=join(directory,'catalog.sqlite'),db=new DatabaseSync(catalog)
  try{
    db.exec('create table posting(ref blob not null unique)')
    const insert=db.prepare('insert into posting values(?)')
    for(const c of reading.cards)insert.run(Buffer.from(c.id.slice(3),'hex'))
  }finally{db.close()}
  const part={catalog,manifest:{intake:{sources:[asSource(reading)]}}}
  const {key,url,profile:{name}}=reading
  const cards=reading.cards.toSorted((a,b)=>a.id<b.id?-1:1)
  assert.deepEqual(restoreReadings(part,[{key,url,profile:{name},cards}]),[reading])
})

test('only a verified empty board proposes all withdrawals for review',()=>{
  const previous=active(2,1),empty=observed()
  const result=compareReading(previous,empty)
  assert.ok(result.reason)
  assert.deepEqual(result,{status:'empty',reason:result.reason,added:[],updated:[],removed:[ref(1),ref(2)],reading:null})
  blocked(active(),empty)
  blocked(active(1,1),empty)
  for(const edit of [r=>r.key+='other',r=>r.url+='/other',r=>r.profile.name+=' other',r=>r.profile.domain='other.example']){
    for(const row of [observed(),observed(1)]){
      edit(row)
      blocked(previous,row)
    }
  }
})

test('a failed reader, page or malformed card never authorizes even one withdrawal',()=>{
  const previous=active(1,2)
  for(const row of [null,undefined,new Error('private'),{},[],{...observed(1),cards:null},
    {...observed(),error:'private'},{...observed(1),partial:true},{...observed(),complete:false},
    {...observed(1),hasMore:true},{...observed(1),total:2},{...observed(1),cards:new Array(1)}])blocked(previous,row)
  for(const edit of [c=>c.id='invalid',c=>c.url='invalid',c=>c.title=' ',c=>c.locations=[null],
    c=>c.employer.name+=' other',c=>c.source.kind='portal',c=>c.source.board+='other',c=>c.source.region='eu',
    c=>c.source.posting_id='',c=>c.listing.state='closed',c=>c.listing.first_seen_at='2026-02-31T12:00:00Z']){
    const row=observed(3,1)
    edit(row.cards[1])
    blocked(previous,row)
    blocked(row,observed())
  }
})

test('reject duplicate cards, reused references, URL aliases and changes of posting identity atomically',()=>{
  const previous=active(1,2)
  blocked(previous,observed(3,3))
  blocked(active(1,1),observed(3))
  for(const edit of [c=>c.id=ref(1),c=>c.id=ref(4),c=>c.url=c.url.slice(0,-1),
    c=>c.url='https://apply.workable.com/j/'+c.source.posting_id+'/']){
    const row=observed(4,2)
    edit(row.cards[1])
    blocked(previous,row)
  }
  const global=active(1)
  global.cards[0].url='https://apply.workable.com/j/'+job.shortcode+'/'
  assert.equal(compareReading(global,structuredClone(global)).status,'unchanged')
})

test('the registry posting ID and public URL must remain independently unambiguous',()=>{
  const previous=active(1,2)
  const url='https://jobs.ashbyhq.com/testworks'
  previous.url=url
  previous.key='board\nashby\n\ntestworks'
  for(const card of previous.cards){
    Object.assign(card.source,{ats:'ashby',board:'testworks'})
    card.url=url+'/'+card.source.posting_id
  }
  assert.equal(compareReading(previous,structuredClone(previous)).status,'unchanged')
  // Neither new card overlaps the baseline. Duplicates inside this batch
  // must be caught independently of the cross-reading collision checks.
  const baseline=structuredClone(previous)
  baseline.cards.length=1
  const [unrelated]=baseline.cards
  unrelated.id=ref(3)
  unrelated.source.posting_id='prior'
  unrelated.url=url+'/prior'
  assert.equal(compareReading(baseline,previous).status,'changed')
  for(const key of ['url','id','posting_id']){
    const fresh=structuredClone(previous)
    const [a,b]=fresh.cards
    if(key==='posting_id')b.source.posting_id=a.source.posting_id
    else b[key]=a[key]
    blocked(baseline,fresh)
    blocked(fresh,baseline)
  }
  for(const edit of [c=>c.url=previous.cards[0].url,c=>c.url=previous.cards[0].url+'?source=other',
    c=>c.source.posting_id=previous.cards[0].source.posting_id,c=>c.source.posting_id='other',
    c=>c.url=url+'/other',c=>c.url=url+'/../another/role',c=>c.url=url+'/']){
    const fresh=structuredClone(previous)
    edit(fresh.cards[1])
    blocked(previous,fresh)
    fresh.cards.shift()
    blocked(previous,fresh)
  }
})

test('a different region or tenant cannot take over a board even after complete turnover',()=>{
  const previous=active(1)
  previous.key='board\nlever\neu\nexample-tenant'
  previous.url='https://jobs.eu.lever.co/example-tenant'
  const [card]=previous.cards
  Object.assign(card.source,{ats:'lever',region:'eu'})
  card.url=previous.url+'/'+card.source.posting_id
  const fresh=structuredClone(previous)
  const [replacement]=fresh.cards
  replacement.id=ref(2)
  replacement.source.posting_id='new-role'
  replacement.url=previous.url+'/new-role'
  assert.equal(compareReading(previous,fresh).status,'changed')
  replacement.url='https://jobs.lever.co/example-tenant/new-role'
  replacement.source.region='us'
  blocked(previous,fresh)
  replacement.url='https://jobs.eu.lever.co/other/new-role'
  Object.assign(replacement.source,{region:'eu',board:'other'})
  blocked(previous,fresh)
})

test('500 postings fit on either side, 501 block the whole reading',()=>{
  const batch=Array.from({length:500},(_,i)=>i+1)
  const full=active(...batch)
  assert.equal(compareReading(full,observed(...batch.toReversed())).status,'unchanged')
  const replacement=compareReading(full,observed(...batch.map(n=>n+500)))
  assert.equal(replacement.status,'changed')
  assert.equal(replacement.removed.length,500)
  assert.equal(replacement.added.length,500)
  blocked(full,observed(...batch,501))
  blocked(active(...batch,501),observed())
})
