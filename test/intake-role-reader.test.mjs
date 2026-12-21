import {test} from 'node:test'
import assert from 'node:assert/strict'
import {makeRoleReader} from '../intake/role-reader.mjs'
import {encodeRoleCheckpoint,decodeRoleCheckpoint} from '../intake/role-checkpoint.mjs'

const matched=(title,...ids)=>({title,status:'matched',ids})
const other=(title,status='none')=>({title,status,ids:[]})
const assigner={
  ROLES_VERSION:'synthetic-1',
  readText(){assert.fail('Unexpected fallback')}
}
const build=rows=>makeRoleReader({assigner,rows})

test('expose only row-builder fields and count repeated title entries separately from distinct keys',()=>{
  const rows=['none','generic','unreviewed','ambiguous'].map((status,i)=>other('Title '+i,status))
  rows.push(matched('Two roles','Z:2','A-1'),matched('Two roles','Z:2','A-1'),matched('Other wording','Z:2','A-1'))
  const reader=build(rows)
  assert.deepEqual(Object.keys(reader).sort(),['ROLES_VERSION','readText','stats'])
  assert.equal(reader.ROLES_VERSION,assigner.ROLES_VERSION)
  const before=reader.stats()
  assert.deepEqual(before,{indexed:7,distinct:6,hits:0,misses:0})
  for(const {title,status} of rows.slice(0,4))assert.deepEqual(reader.readText(title),{status})
  const result=reader.readText('Two roles')
  assert.deepEqual(result,{status:'matched',roles:[{id:'Z:2'},{id:'A-1'}]})
  assert.equal(reader.readText('Other wording'),result)
  assert.equal(reader.readText('Two roles'),result)
  assert.equal(before.hits,0)
  before.distinct=99
  assert.deepEqual(reader.stats(),{indexed:7,distinct:6,hits:7,misses:0})
})

test('title keys are exact strings, including normalization, case, whitespace and embedded nulls',()=>{
  const titles=['Caf\u00e9','Cafe\u0301','CAFE','Cafe',' Cafe','Cafe ','Cafe\0','Cafe\0A',
    '🧑‍💻','🧑💻','经理','管理','__proto__','constructor','toString','',' ']
  const rows=titles.map((title,i)=>matched(title,'r'+i))
  const reader=build(rows.toReversed())
  for(const [i,title] of titles.entries()){
    assert.deepEqual(reader.readText(title),{status:'matched',roles:[{id:'r'+i}]})
  }
  assert.equal(reader.stats().distinct,titles.length)
})

test('ordered ids and boundaries distinguish readings, including separators valid within an id',()=>{
  const pairs=[['b','a'],['a','b'],['x:y','z'],['x','y:z'],['AB','C'],['A','BC'],['none'],['z_1','A.-:2']]
  const rows=pairs.map((ids,i)=>matched('Pair '+i,...ids))
  const reader=build([other('Empty'),...rows])
  for(const {title,ids} of rows){
    assert.deepEqual(reader.readText(title),{status:'matched',roles:ids.map(id=>({id}))})
  }
  assert.deepEqual(reader.readText('Empty'),{status:'none'})
})

test('a later version can classify the same title differently without changing the earlier view',()=>{
  const first=build([matched('Title','A','B')])
  const second=makeRoleReader({
    assigner:{...assigner,ROLES_VERSION:'synthetic-2'},rows:[matched('Title','B','A')]
  })
  assert.equal(first.ROLES_VERSION,'synthetic-1')
  assert.equal(second.ROLES_VERSION,'synthetic-2')
  assert.deepEqual(second.readText('Title').roles,[{id:'B'},{id:'A'}])
  assert.equal(first.stats().hits,0)
  assert.deepEqual(first.readText('Title').roles,[{id:'A'},{id:'B'}])
})

test('missing and non-string inputs delegate unchanged every time with the original receiver',()=>{
  class Original{
    #calls=[]
    ROLES_VERSION='synthetic-2'
    readText(title){
      this.#calls.push(title)
      return this.result
    }
    get calls(){return this.#calls}
    result={status:'generic',extra:true}
  }
  const original=new Original()
  const {readText,stats}=makeRoleReader({assigner:original,rows:[other('Known')]})
  const inputs=['known','known','Known ',null,undefined,0,false,new String('Known'),Symbol(),
    {toString(){assert.fail('No coercion')}}]
  for(const input of inputs)assert.equal(readText(input),original.result)
  assert.deepEqual(original.calls,inputs)
  assert.deepEqual(readText('Known'),{status:'none'})
  assert.deepEqual(stats(),{indexed:1,distinct:1,hits:1,misses:inputs.length})
})

function rejects(action,message='Invalid role reader input'){
  assert.throws(action,error=>{
    assert.equal(error.message,message)
    assert.equal(error.stack,error.toString())
    assert.equal(error.cause,undefined)
    assert.deepEqual(Object.keys(error),[])
    return true
  })
}

test('do not cache absent titles, classifier errors or empty fallback results',()=>{
  let calls=0
  const original={ROLES_VERSION:'unchanged',readText(title){
    calls++
    if(calls===1)throw Error(title)
    if(calls===2)return null
    return {status:'none',calls}
  }}
  const reader=makeRoleReader({assigner:original,rows:[]})
  const missing='Private synthetic wording'
  rejects(()=>reader.readText(missing),'Role classification failed')
  assert.equal(reader.readText(missing),null)
  assert.deepEqual(reader.readText(missing),{status:'none',calls:3})
  assert.deepEqual(reader.readText(missing),{status:'none',calls:4})
  assert.deepEqual(reader.stats(),{indexed:0,distinct:0,hits:0,misses:4})
})

test('one traversal snapshots reused rows and shares immutable copies without freezing the input',()=>{
  const entry=Object.assign(Object.create(null),matched('First','Z','A'))
  let passes=0
  const rows={*[Symbol.iterator](){
    passes++
    yield entry
    entry.title='Second'
    entry.ids.reverse()
    yield entry
    entry.title='Third'
    entry.ids.reverse()
    yield entry
    entry.title='After'
    entry.ids.length=0
  }}
  const reader=build(rows)
  assert.equal(passes,1)
  const result=reader.readText('First')
  assert.deepEqual(result,{status:'matched',roles:[{id:'Z'},{id:'A'}]})
  assert.deepEqual(reader.readText('Second').roles,[{id:'A'},{id:'Z'}])
  assert.equal(reader.readText('Third'),result)
  assert.throws(()=>{result.status='none'},TypeError)
  assert.throws(()=>result.roles.pop(),TypeError)
  assert.throws(()=>{result.roles[0].id='other'},TypeError)
  assert.equal(reader.readText('Third').roles[0].id,'Z')
  assert.deepEqual(reader.stats(),{indexed:3,distinct:3,hits:4,misses:0})
})

test('reject the whole view on conflicting statuses, ids or order, in either traversal order',()=>{
  const title='Private synthetic wording',first=matched(title,'Z','A')
  for(const [a,b] of [[first,matched(title,'A','Z')],[first,matched(title,'Z','B')],
    [first,other(title)],[other(title),other(title,'ambiguous')]]){
    const rows=[a,other('Unrelated'),a,b]
    rejects(()=>build(rows))
    rejects(()=>build(rows.toReversed()))
  }
  function* broken(){
    yield first
    throw Error(title)
  }
  rejects(()=>build(broken()))
  const rows=[first]
  rows[Symbol.iterator]=function*(){yield first;yield other(title)}
  rejects(()=>build(rows))
})

test('snapshots from a decoded checkpoint agree for all states, repeated codes and both orders',()=>{
  const catalog='01'.repeat(32),signature='b2'.repeat(32)
  const table=[null,...['none','ambiguous','generic','unreviewed'].map(status=>({status,ids:[]})),
    {status:'matched',ids:['Z:2','A-1']},{status:'matched',ids:['A-1','Z:2']}]
  const codes=Uint32Array.of(0,5,2,1,6,5,4,3,6)
  const bytes=encodeRoleCheckpoint({catalog,signature,table,codes})
  const data=decodeRoleCheckpoint(bytes,{catalog,signature,count:codes.length-1})
  function* rows(){
    for(let i=1;i<data.codes.length;i++)yield {title:'Example '+i,...data.table[data.codes[i]]}
  }
  const reader=build(rows())
  for(let i=1;i<codes.length;i++){
    const {status,ids}=table[codes[i]]
    const expected=ids.length?{status,roles:ids.map(id=>({id}))}:{status}
    assert.deepEqual(reader.readText('Example '+i),expected)
  }
  assert.deepEqual(reader.stats(),{indexed:8,distinct:8,hits:8,misses:0})
})

test('the checkpoint and reader reject the same invalid statuses and classifier ids',()=>{
  const title='Private synthetic wording'
  const invalid=[
    ...['none','generic','ambiguous','unreviewed'].map(status=>({title,status,ids:['a']})),
    other(title,'matched'),other(title,'unknown'),other(title,'toString'),other(title,new String('none')),
    matched(title,'a','b','a'),matched(title,'Z','Z'),matched(title,'jc_'+'0'.repeat(24)),
    ...[null,1,false,'',' ',{},['x'],'a\n','a\0b','a/b','a,b','Ü','x'.repeat(129)].map(id=>matched(title,id)),
    ...[null,{},'x',[,'x'],new Set(['x'])].map(ids=>({title,status:'matched',ids}))
  ]
  for(const entry of invalid){
    rejects(()=>build([other('Earlier'),entry]))
    const {status,ids}=entry
    assert.throws(()=>encodeRoleCheckpoint({catalog:'0'.repeat(64),signature:'1'.repeat(64),
      table:[null,{status,ids}],codes:Uint32Array.of(0,1)}),/Invalid role checkpoint/)
  }
  const id='a'.repeat(128)
  assert.deepEqual(build([matched(title,id)]).readText(title).roles,[{id}])
})

test('a single row must fit the checkpoint JSON budget even when every id fits individually',()=>{
  const limit=8*1024*1024
  const room=limit-JSON.stringify([null,{status:'matched',ids:[]}]).length+1
  const n=Math.ceil(room/131),width=Math.floor(room/n)-3
  const ids=Array.from({length:n},(_,i)=>String(i).padStart(6,'0').padEnd(width+Number(i<room%n),'x'))
  const row={title:'Many roles',status:'matched',ids}
  const reader=build([row])
  assert.equal(reader.readText(row.title).roles.length,n)
  ids[n-1]+='x'
  assert.equal(ids[n-1].length,128)
  rejects(()=>build([row]))
  rejects(()=>build([{...row,ids:Array(0xffffffff)}]))
})

test('construction rejects invalid classifiers, iterables and non-string indexed titles',()=>{
  for(const original of [null,undefined,{},{ROLES_VERSION:'v'},{readText(){}},
    {readText:true,ROLES_VERSION:'v'}]){
    rejects(()=>makeRoleReader({assigner:original,rows:[]}))
  }
  for(const rows of [undefined,null,{},'',new String(''),Array(1),[null],[{}],[{title:'t',status:'none'}],
    [{...other('t'),extra:'private'}],[Object.create(other('t'))]]){
    rejects(()=>build(rows))
  }
  for(const title of [false,null,undefined,0,{},new String('x'),Symbol()])rejects(()=>build([other(title)]))
})

test('reading untrusted row projections never invokes hooks or exposes diagnostics',()=>{
  let calls=0
  function trap(){calls++;throw Error('Private synthetic wording')}
  const accessor=(item,key)=>Object.defineProperty(item,key,{get:trap})
  const proxy=value=>new Proxy(value,{ownKeys:trap,getOwnPropertyDescriptor:trap,get:trap})
  for(const key of ['title','status','ids'])rejects(()=>build([accessor(other('Title'),key)]))
  rejects(()=>build(accessor([other('Title')],0)))
  rejects(()=>build(proxy([other('Title')])))
  rejects(()=>build([proxy(other('Title'))]))
  rejects(()=>build([Object.defineProperty(other('Title'),'extra',{value:'private'})]))
  for(const ids of [accessor(['x'],0),proxy(['x']),Object.assign(['x'],{toJSON:trap})]){
    rejects(()=>build([{title:'Title',status:'matched',ids}]))
  }
  assert.equal(calls,0)
})

test('many distinct titles with repeated outputs share only one immutable object per reading',()=>{
  const size=20_000
  let calls=0
  const original={ROLES_VERSION:'synthetic-3',readText(){calls++;return {status:'none'}}}
  function* rows(){
    for(let i=0;i<3*size;i++){
      const title='Repeated '+(i%size)
      yield i%2?matched(title,'r.2','r.1'):other(title,'generic')
    }
  }
  const reader=makeRoleReader({assigner:original,rows:rows()})
  const results=new Set()
  for(let i=0;i<size;i++)results.add(reader.readText('Repeated '+i))
  assert.equal(results.size,2)
  assert.equal(calls,0)
  assert.deepEqual(reader.stats(),{indexed:3*size,distinct:size,hits:size,misses:0})
  reader.readText('Unavailable')
  assert.equal(calls,1)
  assert.equal(reader.stats().misses,1)
})
