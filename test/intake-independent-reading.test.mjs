import assert from 'node:assert/strict'
import {test} from 'node:test'
import {compareReading} from '../intake/compare-reading.mjs'
import {describeIndependentReading as describe} from '../intake/independent-reading.mjs'

const first='2026-12-19T23:59:59Z'
const later='2026-12-20T12:00:00Z'
const cutoff='2026-12-20T12:00:00.1234567890123456789Z'
const review={status:'review',postings:0,shifted:0}
const reference=n=>'jc_'+n.toString(16).padStart(24,'0')

function reading(size=2,ats='lever',offset=0){
  const [host,region,path]={
    lever:['jobs.eu.lever.co','eu','/'],
    ashby:['jobs.ashbyhq.com',null,'/'],
    greenhouse:['job-boards.greenhouse.io','us','/jobs/'],
    workable:['apply.workable.com',null,'/j/']
  }[ats]
  const board='Synthetic'+ats, name='Synthetic Lab '+offset
  const url='https://'+host+'/'+board
  const cards=Array.from({length:size},(_,i)=>{
    const n=i+offset+1,posting_id=String(n)
    const source={kind:'employer_board',ats,board,posting_id}
    if(region)source.region=region
    return {id:reference(n),source,url:url+path+posting_id,title:'Role '+n,employer:{name},
      locations:['Madrid · Spain','Lisbon · Portugal'],posted_on:'2026-12-17',
      listing:{state:'listed',first_seen_at:first}}
  })
  return {key:['board',ats,region,board.toLowerCase()].join('\n'),url,
    profile:{name,domain:'synthetic.example'},cards}
}

function pair(size,ats,offset){
  const previous=reading(size,ats,offset)
  const current=structuredClone(previous)
  current.complete=true
  for(const card of current.cards)card.listing.first_seen_at=later
  return {previous,current,cutoff}
}

function freeze(value){
  if(value&&typeof value==='object'){
    for(const child of Object.values(value))freeze(child)
    Object.freeze(value)
  }
  return value
}

test('four independent boards keep all 27 official sightings and disclose only counts',()=>{
  let total=0
  for(const [ats,count] of [['lever',8],['greenhouse',7],['ashby',7],['workable',5]]){
    const input=pair(count,ats,total)
    input.current.cards.reverse()
    input.current.profile.intro='Reader-only presentation'
    input.current.cards[0].source=Object.fromEntries(Object.entries(input.current.cards[0].source).reverse())
    const before=structuredClone(input)
    const result=describe(freeze(input))
    assert.deepEqual(result,{status:'later-observation',postings:count,shifted:count})
    assert.deepEqual(input,before)
    total+=result.shifted
  }
  assert.equal(total,27)
})

test('card order is immaterial and mixed advances are counted by reference',()=>{
  const input=pair(3)
  input.previous.cards[1].listing.first_seen_at=later
  input.previous.cards[2].listing.first_seen_at=cutoff
  input.current.cards[2].listing.first_seen_at=cutoff
  input.current.cards.reverse()
  assert.deepEqual(describe(input),{status:'later-observation',postings:3,shifted:1})
  input.current.cards[2].listing.first_seen_at=first
  assert.deepEqual(describe(input),{status:'same',postings:3,shifted:0})
  input.current.cards[0].listing.first_seen_at=later
  assert.deepEqual(describe(input),review)
})

test('compare every fractional digit including ties and the inclusive upper bound',()=>{
  const stamp=digits=>later.slice(0,-1)+(digits?'.'+digits:'')+'Z'
  for(const [a,b,status] of [
    ['','000000','same'],['10000','1','same'],['12345678901234567890','1234567890123456789','same'],
    ['','000000000000000001','later-observation'],['09','1','later-observation'],
    ['1234567890123456788','1234567890123456789','later-observation'],
    ['1234567890123456789','1234567890123456788','review'],
    ['1234567890123456789','12345678901234567891','review']
  ]){
    const input=pair(1)
    input.previous.cards[0].listing.first_seen_at=stamp(a)
    input.current.cards[0].listing.first_seen_at=stamp(b)
    assert.deepEqual(describe(input),status==='review'?review:{status,postings:1,shifted:Number(status!=='same')})
  }
})

test('all three fractional clocks agree with a fixed-scale integer comparison',()=>{
  const digits=['','0','00000','000000000000000001','00001','09','1','10000','10000000000000000001',
    '1234567890123456789','12345678901234567890','12345678901234567891','9','99999999999999999999']
  const width=Math.max(...digits.map(f=>f.length))
  const times=digits.map(f=>({stamp:later.slice(0,-1)+(f?'.'+f:''),ticks:BigInt(f.padEnd(width,'0'))}))
  const input=pair(1)
  for(const a of times)for(const b of times)for(const c of times){
    input.previous.cards[0].listing.first_seen_at=a.stamp+'Z'
    input.current.cards[0].listing.first_seen_at=b.stamp+'Z'
    const shifted=Number(b.ticks>a.ticks)
    const expected=b.ticks<a.ticks||b.ticks>c.ticks?review:
      {status:shifted?'later-observation':'same',postings:1,shifted}
    for(const zone of ['Z','+00:00']){
      input.cutoff=c.stamp+zone
      assert.deepEqual(describe(input),expected,[a.stamp,b.stamp,input.cutoff].join(' / '))
    }
  }
})

test('invalid UTC clocks, missing evidence and a single rollback invalidate all counts',()=>{
  for(const at of [undefined,null,123,[later],'','2026-01-01','2026-02-29T12:00:00Z',
    '2026-04-31T12:00:00Z','2026-12-19T24:00:00Z','2026-12-19T12:60:00Z',
    '2026-12-19T12:00:60Z','0000-01-01T00:00:00Z','2026-12-19T12:00:00.Z',
    '2026-12-19T12:00:00+02:00',later+'\n']){
    const input=pair()
    assert.deepEqual(describe({...input,cutoff:at}),review)
    for(const side of ['previous','current']){
      const bad=pair()
      bad[side].cards[1].listing.first_seen_at=at
      assert.deepEqual(describe(bad),review)
    }
  }
  const input=pair()
  input.current.cards[1].listing.first_seen_at='2026-12-19T23:59:58.999999Z'
  assert.equal(compareReading(input.previous,input.current).status,'unchanged')
  assert.deepEqual(describe(freeze(input)),review)
})

test('literal content, source, employer and posting date cannot change',()=>{
  for(const edit of [
    c=>c.title+=' ',c=>c.employer.name+=' II',c=>c.locations.reverse(),
    c=>c.locations=[c.locations.join(' · ')],c=>c.locations[0]='Madrid · Spain ',
    c=>c.posted_on=null,c=>delete c.posted_on,c=>c.posted_on='2026-12-18',
    c=>c.id=reference(5),c=>c.source.posting_id='5',c=>c.url+='/',
    c=>c.source.kind='portal',c=>c.source.ats='other',c=>c.source.board+='other',
    c=>c.source.region='us',c=>c.listing.state='not_listed',
    c=>c.listing.missing_since=first,c=>c.listing.last_seen_at=later
  ]){
    const input=pair()
    edit(input.current.cards[1])
    const snapshot=structuredClone(input)
    assert.deepEqual(describe(input),review)
    assert.deepEqual(input,snapshot)
  }
  const input=pair()
  for(const row of [input.previous,input.current])delete row.cards[0].posted_on
  assert.deepEqual(describe(input),{status:'later-observation',postings:2,shifted:2})
  input.current.cards[0].posted_on=null
  assert.deepEqual(describe(input),review)
})

test('an unchanged comparator verdict cannot conceal changes elsewhere in listing',()=>{
  const input=pair()
  input.current.cards[1].listing.missing_since=later
  assert.equal(compareReading(input.previous,input.current).status,'unchanged')
  assert.deepEqual(describe(input),review)
  input.previous.cards[1].listing.missing_since=later
  assert.deepEqual(describe(input),review)
})

test('the registry key must describe the actual provider, region and folded account',()=>{
  for(const key of ['board\nlever\nus\nsyntheticlever','board\nlever\neu\nother',
    'board\nashby\n\nsyntheticlever','board\nlever\neu\nSyntheticLever','opaque']){
    const input=pair()
    input.previous.key=input.current.key=key
    assert.equal(compareReading(input.previous,input.current).status,'unchanged')
    assert.deepEqual(describe(input),review)
  }
  const input=pair(1,'ashby')
  for(const row of [input.previous,input.current])row.cards[0].source.region=false
  assert.equal(compareReading(input.previous,input.current).status,'unchanged')
  assert.deepEqual(describe(input),review)
})

test('empty, partial, missing, duplicated, ambiguous and withdrawn readings stay in review',()=>{
  for(const edit of [
    row=>row.cards=[],row=>row.cards.pop(),row=>row.complete=false,row=>row.partial=true,
    row=>row.cards[1]=null,row=>row.cards.push(structuredClone(row.cards[0])),
    row=>row.cards[1].id=row.cards[0].id,row=>row.cards[1].url=row.cards[0].url+'?source=other',
    row=>row.cards[1].source.posting_id=row.cards[0].source.posting_id,
    row=>row.url+='/other',row=>row.key+='other',row=>row.profile.domain='other.example',
    row=>{row.profile.name='Other';for(const c of row.cards)c.employer.name='Other'},
    row=>row.cards[1].listing.state='not_listed'
  ]){
    for(const side of ['previous','current']){
      const input=pair(2,'ashby')
      edit(input[side])
      assert.deepEqual(describe(input),review)
    }
  }
  assert.deepEqual(describe(pair(0)),review)
  assert.deepEqual(describe(pair(501)),review)
})

test('conflicting explicit employer identities are distinct from reader-only metadata',()=>{
  const input=pair(1,'ashby')
  input.previous.linked=true
  input.current.profile.id='org-a'
  input.current.profile.image=null
  const expected={status:'later-observation',postings:1,shifted:1}
  assert.deepEqual(describe(input),expected)
  input.previous.profile.id='org-a'
  input.current.linked=true
  assert.deepEqual(describe(input),expected)
  input.current.profile.id='org-b'
  assert.deepEqual(describe(input),review)
  input.current.profile.id='org-a'
  input.current.linked=false
  assert.deepEqual(describe(input),review)
})

test('identical invalid dates cannot corroborate each other',()=>{
  for(const stamp of ['2025-02-29T05:10:00Z','2026-02-30T12:15:00Z','2026-12-19T24:00:00Z',
    '0000-01-01T00:00:00Z','2026-12-20T12:00:00.1+01:00']){
    const input=pair(1)
    input.previous.cards[0].listing.first_seen_at=input.current.cards[0].listing.first_seen_at=stamp
    input.cutoff=stamp
    assert.deepEqual(describe(input),review)
  }
  for(const date of [false,{},'','2026-02-29','2026-04-31','2026-12-21']){
    const input=pair()
    input.previous.cards[1].posted_on=input.current.cards[1].posted_on=date
    assert.deepEqual(describe(input),review)
  }
  for(const stamp of [first,'2026-02-30T12:15:00Z','2026-12-20T12:00:00.123456789012345679Z']){
    const input=pair()
    input.previous.cards[1].listing.last_seen_at=input.current.cards[1].listing.last_seen_at=stamp
    assert.deepEqual(describe(input),review)
  }
})

test('the closing instant is inclusive with UTC offset zero and a valid leap day',()=>{
  const input=pair()
  for(const row of [input.previous,input.current]){
    row.cards[0].posted_on='2024-02-29'
    row.cards[1].posted_on=null
    row.cards[0].listing.last_seen_at=cutoff
  }
  input.current.cards[0].listing.first_seen_at=cutoff
  input.cutoff=cutoff.replace('Z','0+00:00')
  assert.deepEqual(describe(input),{status:'later-observation',postings:2,shifted:2})
  input.cutoff=cutoff.replace('Z','+01:00')
  assert.deepEqual(describe(input),review)
})

test('invalid envelopes and active properties fail without running caller code',()=>{
  for(const input of [undefined,null,[],{},pair().current,{...pair(),approve:true},
    {...pair(),previous:null},{...pair(),current:null},{...pair(),cutoff:undefined}])
    assert.deepEqual(describe(input),review)
  let calls=0
  const get=()=>{calls++;return first}
  for(const change of [
    p=>Object.defineProperty(p,'cutoff',{get}),
    p=>Object.defineProperty(p.current.cards[0].listing,'first_seen_at',{get}),
    p=>Object.defineProperty(p.previous.cards,'1',{get}),
    p=>Object.defineProperty(p.previous,'complete',{value:false}),
    p=>p.previous.profile=new Proxy(p.previous.profile,{get}),
    p=>p.current.cards[0][Symbol('hidden')]=true,
    p=>p.current.profile.extra=p.current,
    p=>delete p.previous.cards[1],
    p=>delete p.current.cards[0].locations[1]
  ]){
    const input=pair()
    change(input)
    assert.deepEqual(describe(input),review)
  }
  assert.equal(calls,0)
})

test('valid references, paths and posting IDs cannot exchange their owners',()=>{
  const rotate=([a,b],key)=>{[a[key],b[key]]=[b[key],a[key]]}
  for(const reassign of [
    cards=>rotate(cards,'id'),
    cards=>rotate(cards,'url'),
    cards=>rotate(cards.map(c=>c.source),'posting_id'),
    cards=>{rotate(cards,'url');rotate(cards.map(c=>c.source),'posting_id')}
  ]){
    const input=pair(3,'ashby')
    reassign(input.current.cards)
    assert.deepEqual(describe(input),review)
  }
  for(const duplicate of [
    cards=>cards[1].id=cards[0].id,
    cards=>cards[1].source.posting_id=cards[0].source.posting_id,
    cards=>cards[1].url=cards[0].url+'?source=other'
  ]){
    const input=pair(2,'ashby')
    duplicate(input.previous.cards)
    duplicate(input.current.cards)
    assert.deepEqual(describe(input),review)
  }
})

test('500 postings fit and a failure on the last one clears the entire verdict',()=>{
  const input=pair(500)
  const expected={status:'later-observation',postings:500,shifted:500}
  assert.deepEqual(describe(input),expected)
  const last=input.current.cards.at(-1)
  last.listing.first_seen_at='2026-12-20T12:00:00.123456789012345678901Z'
  const failed=describe(input)
  assert.deepEqual(failed,review)
  failed.postings=500
  assert.deepEqual(describe(input),review)
})
