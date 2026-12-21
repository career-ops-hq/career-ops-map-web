import assert from 'node:assert/strict'
import {test} from 'node:test'
import {createHash} from 'node:crypto'
import {listingCoverage} from '../intake/listing-coverage.mjs'

const earlier='2026-02-28T15:00:00Z',later='2026-03-01T15:00:00Z'
const guid=i=>'00000000-0000-0000-0000-'+i.toString(16).padStart(12,'0')
const ids=(n,first=1)=>Array.from({length:n},(_,i)=>guid(first+i))
const sha=s=>createHash('sha256').update(s).digest('hex')

function attempt(instant,included,changes={}){
  const cards=[...new Set(included)].map(id=>'card-'+id).sort()
  return {source_key:'board\nclearcompany\n\n'+guid(0),instant,complete:false,
    included,stop:null,readers_commit:'a'.repeat(40),code:'b'.repeat(64),
    cards,cards_sha256:sha(cards.join('\n')),...changes}
}

test('a 996 to 200 drop cannot reveal the page cap or a smaller inventory',()=>{
  const prior=attempt(earlier,ids(996))
  // The reader can receive ten rows per response despite requesting 100.
  // Both walks project the same journal fields. Neither certifies coverage.
  const capped=Array.from({length:20},(_,i)=>({results:ids(10,10*i+1),totalCount:996}))
  const ended=[ids(100),ids(100,101),[]].map(results=>({results,totalCount:200}))
  const project=pages=>attempt(later,pages.flatMap(page=>page.results))
  const current=project(capped)
  assert.notEqual(capped[0].totalCount,ended[0].totalCount)
  assert.deepEqual(current,project(ended))
  const result=listingCoverage([prior,current])
  assert.equal(result.decision,'hold')
  assert.equal(result.reason,'coverage-gap')
  const unknown={duplicateIds:0,duplicateCards:0,declared:null,capped:null,badIds:null}
  assert.deepEqual(result.counts,{
    previous:{observed:996,indexed:996,...unknown},current:{observed:200,indexed:200,...unknown},
    unseenIds:796,newIds:0,unseenCards:796,newCards:0,carriedAtLeast:0
  })
  assert.deepEqual(listingCoverage([current,prior]),result)
})

function checkPair(first,second,decision,reason){
  const result=listingCoverage([first,second])
  assert.deepEqual(result,{decision,reason,counts:result.counts})
  assert.deepEqual(listingCoverage([second,first]),result)
  return result.counts
}

test('the projected index can keep earlier cards despite a much smaller attempt',()=>{
  const prior=attempt(earlier,ids(996))
  const current={...prior,instant:later,included:ids(200)}
  const counts=checkPair(prior,current,'hold','index-surplus')
  assert.equal(counts.current.observed,200)
  assert.equal(counts.current.indexed,996)
  assert.equal(counts.unseenIds,796)
  assert.equal(counts.unseenCards,0)
  assert.equal(counts.carriedAtLeast,796)

  // A later shortfall in the index alone is not evidence that fewer IDs were read.
  const projected=attempt(later,ids(200))
  const smaller=checkPair(prior,{...projected,included:ids(996)},'hold','index-shortfall')
  assert.equal(smaller.unseenIds,0)
  assert.equal(smaller.unseenCards,796)
  assert.equal(smaller.carriedAtLeast,0)
})

test('replacements at constant volume still leave previously observed references unseen',()=>{
  const a=attempt(earlier,ids(8)),b=attempt(later,ids(8,4).reverse())
  const counts=checkPair(a,b,'hold','coverage-gap')
  assert.equal(counts.unseenIds,3)
  assert.equal(counts.newIds,3)
  assert.equal(counts.unseenCards,3)
  assert.equal(counts.newCards,3)
  assert.equal(counts.carriedAtLeast,0)
  checkPair(a,attempt(later,ids(8).reverse()),'hold','coverage-unproven')
  checkPair(attempt(earlier,[]),attempt(later,[]),'hold','coverage-unproven')
})

test('a later refusal preserves partial counts and pauses even if the other attempt succeeded',()=>{
  const a=attempt(earlier,ids(5))
  for(const stop of ['status 401','status 403','status 407','status 429','refused','denied',
    'challenge','challenge, status 200','redirect','redirected','request_stopped','private-marker']){
    const b=attempt(later,ids(2),{stop})
    const counts=checkPair(a,b,'pause','stop')
    assert.equal(counts.current.observed,2)
    assert.equal(counts.unseenIds,3)
    checkPair({...a,stop},attempt(later,ids(8)),'pause','stop')
  }
  checkPair(a,attempt(later,[],{stop:'request_stopped'}),'pause','stop')
  checkPair({...a,stop:'refused'},attempt(later,ids(2),{code:'c'.repeat(64)}),'pause','stop')
  checkPair({...a,stop:'refused'},null,'pause','stop')
})

test('scope includes region and board, and both reader provenance fields must agree',()=>{
  const a=attempt(earlier,ids(5)),b=attempt(later,ids(2))
  for(const source_key of ['board\nclearcompany\nus\n'+guid(0),'board\nclearcompany\n\n'+guid(1)]){
    assert.equal(checkPair(a,{...b,source_key},'hold','different-source'),null)
  }
  for(const field of ['code','readers_commit']){
    for(let i=0;i<b[field].length;i++){
      const changed=b[field].slice(0,i)+'0'+b[field].slice(i+1)
      const counts=checkPair(a,{...b,[field]:changed},'hold','different-reader')
      assert.equal(counts.previous.observed,5)
      assert.equal(counts.current.observed,2)
      for(const name of ['unseenIds','newIds','unseenCards','newCards','carriedAtLeast']){
        assert.equal(counts[name],null)
      }
    }
  }
  assert.equal(checkPair(a,a,'hold','same-instant'),null)
  assert.equal(checkPair(a,attempt(earlier,ids(3)),'hold','same-instant'),null)
})

test('only two explicitly complete, comparable attempts distinguish an inventory decrease',()=>{
  // The pinned ClearCompany adapter emits false even after an empty page.
  // Synthetic positive flags exercise the comparison boundary independently.
  const a=attempt(earlier,ids(996),{complete:true})
  const b=attempt(later,ids(200),{complete:true})
  const counts=checkPair(a,b,'compare','inventory-decrease')
  assert.equal(counts.unseenIds,796)
  checkPair({...a,complete:false},b,'hold','coverage-gap')
  checkPair(a,{...b,complete:false},'hold','coverage-gap')
  checkPair(a,{...b,stop:'status 429'},'pause','stop')
  checkPair(a,{...a,instant:later},'compare','comparable')
  const turnover=checkPair(a,attempt(later,ids(996,2),{complete:true}),'compare','comparable')
  assert.equal(turnover.unseenIds,1)
  assert.equal(turnover.newIds,1)
  checkPair({...b,instant:earlier},{...a,instant:later},'compare','comparable')
})

test('duplicate entries, mismatched identities and impossible projections cannot certify coverage',()=>{
  const a=attempt(earlier,ids(3),{complete:true}),b=attempt(later,ids(3),{complete:true})
  const repeated=checkPair(a,{...b,included:[...b.included,guid(2),guid(2)]},'hold','duplicate-ids')
  checkPair({...a,included:[...a.included,guid(3)]},b,'hold','duplicate-ids')
  assert.equal(repeated.current.duplicateIds,2)
  assert.equal(repeated.current.observed,3)
  assert.equal(repeated.unseenIds,0)
  const duplicates=checkPair({...a,cards:[...a.cards,a.cards[0]]},b,'hold','duplicate-cards')
  checkPair(a,{...b,cards:[...b.cards,b.cards[2]]},'hold','duplicate-cards')
  assert.equal(duplicates.previous.duplicateCards,1)
  assert.equal(duplicates.previous.indexed,3)
  checkPair(a,{...b,included:ids(3,2)},'hold','identity-mismatch')
  checkPair(a,attempt(later,ids(1),{cards_sha256:a.cards_sha256}),'hold','inconsistent-digest')
  // An empty NDJSON projection has exactly zero bytes.
  checkPair(a,attempt(later,[],{cards_sha256:sha('nonempty')}),'hold','inconsistent-digest')
  checkPair({...a,cards_sha256:sha('')},b,'hold','inconsistent-digest')
  checkPair({...a,included:ids(2)},b,'hold','index-surplus')
  checkPair({...a,included:ids(4)},b,'hold','index-shortfall')
})

test('keep attempts separate and bound carry-over only by cards shared across both index snapshots',()=>{
  const a=attempt(earlier,ids(5))
  const b=attempt(later,ids(5,6))
  const disjoint=checkPair(a,b,'hold','coverage-gap')
  assert.equal(disjoint.current.observed,5)
  assert.equal(disjoint.newIds,5)
  assert.equal(disjoint.unseenIds,5)
  const mixed={...attempt(later,ids(7,3)),included:ids(2,8)}
  const counts=checkPair(a,mixed,'hold','index-surplus')
  // Only three old cards remain. At most two could have been read again.
  assert.equal(counts.carriedAtLeast,1)
  assert.equal(counts.unseenCards,2)
  assert.equal(counts.newCards,4)
  assert.equal(counts.unseenIds,5)
})

test('incomplete evidence remains unknown, even when both card counts are available',()=>{
  const a=attempt(earlier,ids(2)),b=attempt(later,ids(2))
  const unknown={decision:'hold',reason:'insufficient-evidence',counts:null}
  for(const pair of [null,undefined,{},[],[a],[a,b,b],Array(2),[a,null],[a,{record:'skip'}]]){
    assert.deepEqual(listingCoverage(pair),unknown)
  }
  for(const name of Object.keys(b)){
    const missing={...b}
    delete missing[name]
    assert.deepEqual(listingCoverage([a,missing]),unknown)
    assert.deepEqual(listingCoverage([a,{...b,[name]:undefined}]),unknown)
  }
  for(const changes of [
    {source_key:'board\nother\n\n'+guid(0)},{source_key:a.source_key+'\nextra'},
    {instant:'2026-02-29T15:00:00Z'},{instant:'2026-03-01T24:00:00Z'},
    {instant:later+'\n'},{instant:'2026-03-01T15:00:00+00:00'},{instant:0},
    {stop:''},{stop:429},{complete:1},{complete:null},{complete:'true'},
    {code:a.code.toUpperCase()},{code:a.code.slice(1)},{readers_commit:'?'},{cards_sha256:null},
    {included:2},{included:[null]},{included:['private-marker']},{included:Array(3)},
    {cards:-1},{cards:[{}]},{cards:['']},{cards:['private text']},{cards:Array(1)},
    {record:'brake'},{total:200},{adapter_reason:'at_page_cap'},{adapter_facts:{bad_id:1}}
  ]){
    assert.deepEqual(listingCoverage([a,{...b,...changes}]),unknown)
  }
})

test('frozen frames replay without mutation and no accessor, proxy or coercion can run',()=>{
  const a=attempt(earlier,ids(2)),b=attempt(later,ids(2))
  for(const row of [a,b]){
    Object.freeze(row.cards)
    Object.freeze(row.included)
    Object.freeze(row)
  }
  const pair=Object.freeze([a,b])
  const first=listingCoverage(pair)
  assert.equal(first.reason,'coverage-unproven')
  assert.deepEqual(listingCoverage(pair),first)
  let calls=0
  function trap(){calls++;throw Error('private-marker')}
  const traps={get:trap,getPrototypeOf:trap,ownKeys:trap,getOwnPropertyDescriptor:trap}
  const accessor={get:trap}
  const invalid=pair=>assert.deepEqual(listingCoverage(pair),{
    decision:'hold',reason:'insufficient-evidence',counts:null
  })
  invalid(new Proxy(pair,traps))
  invalid([new Proxy(a,traps),b])
  invalid(Object.defineProperty([...pair],0,accessor))
  for(const name of Object.keys(a)){
    invalid([Object.defineProperty({...a},name,accessor),b])
    invalid([{...a,[name]:{[Symbol.toPrimitive]:trap}},b])
  }
  for(const name of ['cards','included']){
    invalid([{...a,[name]:new Proxy(a[name],traps)},b])
    invalid([{...a,[name]:Object.defineProperty([...a[name]],0,accessor)},b])
    invalid([{...a,[name]:Object.defineProperty([...a[name]],Symbol.iterator,accessor)},b])
  }
  assert.equal(calls,0)
})
