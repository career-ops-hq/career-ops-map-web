import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {test} from 'node:test'
import {verifyFirstReadDelta as verify} from '../intake/first-read-delta.mjs'

const sha=text=>createHash('sha256').update(text).digest('hex')
const hex=i=>i.toString(16).padStart(2,'0')
const empty={addedSources:0,addedCards:0,keptSources:0,keptCards:0}
const clock='2026-03-01T10:00:00Z'
const marker='PRIVATE_SYNTHETIC'
const board=(board,region)=>({kind:'employer_board',ats:'test',board,...(region&&{region})})
const prior=board('SAMPLE','us'),portal={kind:'portal',provider:'sample'}
const east=board('Sample','eu'),west=board('New/Site')

// Keep the test portable. Production callers inject the pinned registry function.
function sourceKey(source){
  if(source.kind==='portal')return 'portal\n'+source.provider
  if(source.kind==='employer_board')return ['board',source.ats,source.region??'',source.board.toLowerCase()].join('\n')
  return null
}

const record=(owner,listed,not_listed=0)=>({...owner,listed,not_listed,other_states:0,last_reading_at:clock})
function card(owner,n,withdrawn=false){
  const posting_id='role-'+n,source={...owner,posting_id}
  const id='jc_'+sha(sourceKey(source)+'\n'+posting_id).slice(0,24)
  const listing=withdrawn?{state:'not_listed',first_seen_at:'2026-02-01T00:00:00Z',
    last_seen_at:'2026-02-02T00:00:00Z',missing_since:'2026-02-03T00:00:00Z',confirmed_at:clock}:
    {state:'listed',first_seen_at:clock}
  return {id,listing,source,title:marker+' 雪',employer:{name:'Synthetic'},url:'https://synthetic.invalid/'+id}
}

function line(row){
  return JSON.stringify(row,(_,v)=>v&&typeof v==='object'&&!Array.isArray(v)
    ?Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])):v)+'\n'
}

function files(before,after,rank){
  const parts=Array.from({length:256},(_,i)=>({prefix:hex(i),before:[],after:[]}))
  for(const [side,rows] of Object.entries({before,after})){
    for(const row of rows){
      const order=rank(row)
      parts[parseInt(order.slice(0,2),16)][side].push({order,row})
    }
    for(const part of parts){
      part[side].sort((a,b)=>a.order<b.order?-1:a.order>b.order?1:0)
      part[side]=Buffer.from(part[side].map(({row})=>line(row)).join(''))
    }
  }
  return parts
}

function input({before,after=before,expected=new Map()}={}){
  return {sources:files(before?.sources??[],after?.sources??[],row=>sha(sourceKey(row))),
    cards:files(before?.cards??[],after?.cards??[],row=>row.id.slice(3)),expected,sourceKey}
}

function batch(){
  const rows=(owner,n)=>Array.from({length:n},(_,i)=>card(owner,i))
  const before={sources:[record(prior,68),record(portal,0,1),record(board('Empty'),0)],
    cards:[...rows(prior,68),card(portal,0,true)]}
  const after={sources:[...before.sources,record(east,41),record(west,27)],
    cards:[...before.cards,...rows(east,41),...rows(west,27)]}
  return {before,after,expected:new Map([[sourceKey(east),41],[sourceKey(west),27]])}
}

function invalid(value){
  assert.throws(()=>verify(value),error=>{
    assert.equal(error.message,'First read delta verification failed')
    assert.equal(error.stack,error.toString())
    assert.equal(error.cause,undefined)
    assert.deepEqual(Object.keys(error),[])
    return true
  })
}

test('count 68 inserted cards across independent one-shot streams and preserve every old byte',()=>{
  const data=input(batch()),expected=new Map(data.expected)
  let visited=0
  function* once(parts){
    for(const part of parts){
      const old=Buffer.from(part.before),next=Buffer.from(part.after)
      yield Object.freeze(part)
      assert.deepEqual(part.before,old)
      assert.deepEqual(part.after,next)
      visited++
    }
  }
  const value=Object.freeze({...data,sources:once(data.sources),cards:once(data.cards)})
  assert.deepEqual(verify(value),{addedSources:2,addedCards:68,keptSources:3,keptCards:69})
  assert.equal(visited,512)
  assert.deepEqual(data.expected,expected)
})

test('no change retains empty boards and withdrawn cards, even when the plan is empty',()=>{
  assert.deepEqual(verify(input()),empty)
  const {before,expected}=batch()
  assert.deepEqual(verify(input({before})),{...empty,keptSources:3,keptCards:69})
  invalid(input({before,expected}))
})

test('68 losses and 68 additions can balance both totals and still fail',()=>{
  const data=batch()
  data.after.sources.splice(0,3,data.before.sources[1])
  data.after.cards.splice(0,68)
  assert.equal(data.before.sources.length,data.after.sources.length)
  assert.equal(data.before.cards.length,data.after.cards.length)
  invalid(input(data))
  const missing=input(batch())
  for(const part of missing.cards)part.after=Buffer.from(part.after.toString().replace(line(card(portal,0,true)),''))
  invalid(missing)
})

test('preserve field order, escaping, whitespace and content of existing rows literally',()=>{
  const before={sources:[record(prior,1)],cards:[card(prior,0)]}
  for(const name of ['sources','cards']){
    const row=before[name][0]
    const original=line(row)
    const reversed=JSON.stringify(Object.fromEntries(Object.entries(JSON.parse(original)).reverse()))+'\n'
    for(const text of [reversed,' '+original,original.replace('}\n','} \n'),
      name==='sources'?original.replace('SAMPLE','sample'):original.replace('雪','\\u96ea'),
      name==='sources'?original.replace('10:00','10:01'):original.replace(marker,'Changed')]){
      assert.notEqual(text,original)
      const data=input({before})
      data[name].find(part=>part.after.length).after=Buffer.from(text)
      invalid(data)
    }
  }
})

test('balance each new board independently and reject extra, missing or previously known owners',()=>{
  for(const change of [
    ({after})=>after.sources.push(record(board('Unexpected'),0)),
    ({after})=>after.sources.pop(),
    ({after})=>after.sources.splice(3,2,record(east,40),record(west,28)),
    ({after})=>after.sources[3].not_listed=1,
    ({after})=>after.sources[3].other_states=1,
    ({after})=>after.cards.pop(),
    ({after})=>after.cards.push(card(west,88)),
    ({after})=>after.cards[69]=card(west,88),
    ({after})=>after.cards[69]=card(prior,88),
    ({after})=>after.cards[69]=card(east,0,true),
    ({after})=>after.cards[69].listing.state='unknown',
    ({after})=>after.cards[69].source.posting_id='other',
    ({expected})=>expected.delete(sourceKey(east)),
    ({expected})=>expected.set(sourceKey(prior),68),
    ({expected})=>expected.set(sourceKey(board('Unseen')),1)
  ]){
    const fixture=batch()
    change(fixture)
    invalid(input(fixture))
  }
  const after={sources:[record(portal,1)],cards:[card(portal,0)]}
  invalid(input({after,expected:new Map([[sourceKey(portal),1]])}))
})

test('duplicates, board casing aliases and forged IDs fail even in byte-identical pairs',()=>{
  const source=record(prior,1),original=card(prior,0)
  const forged={...original,id:original.id.slice(0,-1)+(original.id.endsWith('0')?'1':'0')}
  for(const rows of [[source,source],[source,{...source,board:'sample'}]])
    invalid(input({before:{sources:rows,cards:[original]}}))
  for(const cards of [[original,original],[forged],[{...original,id:original.id.toUpperCase()}]])
    invalid(input({before:{sources:[source],cards}}))
  const fixture=batch()
  fixture.after.cards[70]=fixture.after.cards[69]
  invalid(input(fixture))
})

test('both inputs must exhaust exactly 00 through ff and every row must belong to its file',()=>{
  for(const name of ['sources','cards']){
    for(const change of [
      parts=>parts.pop(),parts=>parts.push(parts[0]),parts=>parts.reverse(),
      parts=>parts[1].prefix='00',parts=>parts[255].prefix='FF',parts=>parts[0].prefix='0',
      parts=>parts[0].extra=marker,parts=>parts[0].after=new Uint8Array(),
      parts=>parts[0].before=null
    ]){
      const data=input()
      change(data[name])
      invalid(data)
    }
    const before={sources:[record(prior,1)],cards:[card(prior,0)]}
    const data=input({before})
    const parts=data[name],from=parts.find(p=>p.after.length),to=parts.find(p=>!p.after.length)
    for(const side of ['before','after']){
      to[side]=from[side]
      from[side]=Buffer.alloc(0)
    }
    invalid(data)
  }
})

test('native order is strict even within a shared prefix',()=>{
  const sources=Array.from({length:257},(_,i)=>record(board('B'+i),0))
  const cards=Array.from({length:257},(_,i)=>card(prior,i))
  sources.push(record(prior,cards.length))
  const before={sources,cards}
  assert.deepEqual(verify(input({before})),{...empty,keptSources:258,keptCards:257})
  for(const name of ['sources','cards']){
    const data=input({before})
    const part=data[name].find(({after})=>after.indexOf(10)!==after.length-1&&after.length>0)
    const reversed=Buffer.from(part.after.toString().trimEnd().split('\n').reverse().join('\n')+'\n')
    part.after=part.before=reversed
    invalid(data)
  }
})

test('reject corrupt framing or encoding even in identical buffers and suppress parser details',()=>{
  const before={sources:[record(prior,1)],cards:[card(prior,0)]}
  for(const name of ['sources','cards']){
    const data=input({before}),part=data[name].find(p=>p.after.length)
    const text=part.after.toString()
    const bytes=Buffer.from(text)
    bytes[bytes.indexOf('SAMPLE')]=255
    for(const bad of [bytes,Buffer.from(text.trimEnd()),Buffer.from(text+'\n'),Buffer.from(text.trimEnd()+'\r\n'),
      Buffer.from('\ufeff'+text),Buffer.from(' '+marker+'\n'),Buffer.from('null\n'),Buffer.from(' \t\n')]){
      part.before=part.after=bad
      invalid(data)
    }
  }
})

test('neither side may exceed the 16 MiB native file limit',()=>{
  const data=input({before:{sources:[record(prior,0)]}})
  const part=data.sources.find(p=>p.after.length)
  const large=Buffer.alloc(16*1024*1024+1,32)
  part.after.copy(large,large.length-part.after.length)
  part.before=part.after=large
  invalid(data)
})

test('reject invalid plans and incomplete or failing streams without leaking inputs',()=>{
  const data=input()
  for(const bad of [null,undefined,{},[],{...data,extra:marker},{...data,cards:undefined},
    {...data,sources:null},{...data,sourceKey:null},{...data,sourceKey:async()=>marker}])invalid(bad)
  for(const expected of [null,{},[],new Set(),new Map([[marker,1]]),new Map([[sourceKey(portal),1]])])
    invalid({...data,expected})
  for(const n of [0,-1,1.5,NaN,Infinity,Number.MAX_SAFE_INTEGER+1,'1',true,1n])
    invalid({...data,expected:new Map([[sourceKey(east),n]])})
  function* fail(){
    yield* data.cards
    throw Error(marker)
  }
  invalid({...data,cards:fail()})
  let closed=false
  function* corrupt(){
    try{yield data.sources[1]}finally{closed=true}
  }
  invalid({...data,sources:corrupt()})
  assert.equal(closed,true)
  const valid=input(batch())
  for(const sourceKey of [()=>null,()=>({}),()=>{throw Error(marker)}])invalid({...valid,sourceKey})
  assert.deepEqual(verify(valid),{addedSources:2,addedCards:68,keptSources:3,keptCards:69})
})
