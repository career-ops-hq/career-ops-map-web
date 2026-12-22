import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {encodeRoleCheckpoint as encode,decodeRoleCheckpoint as decode} from '../intake/role-checkpoint.mjs'

const catalog='0a'.repeat(32),signature='b1'.repeat(32)
const digest=bytes=>createHash('sha256').update(bytes).digest()
const matched=(...ids)=>({status:'matched',ids})
const row=status=>({status,ids:[]})
function sample(){
  return {catalog,signature,table:[null,row('none'),row('generic'),row('unreviewed'),row('ambiguous'),
    matched('A-1','A.2','B:3','_X','z9'),matched('x'.repeat(128))],
    codes:Uint32Array.of(0,5,1,3,2,6,4,5)}
}
const context={catalog,signature,count:7}
const invalid=input=>assert.throws(()=>encode(input),{name:'Error',message:'Invalid role checkpoint'})

test('all statuses, repeated ordinals and independent storage round-trip deterministically',()=>{
  const input=sample(),expected=sample()
  const bytes=encode(input)
  assert.ok(Buffer.isBuffer(bytes))
  assert.deepEqual(input,expected)
  const {codes,table}=expected
  assert.deepEqual(decode(bytes,context),{codes,table})
  input.codes.fill(0)
  input.table[5].ids.pop()
  const copy=decode(bytes,context)
  assert.deepEqual(copy,{codes,table})
  assert.deepEqual(encode({catalog,signature,...copy}),bytes)
  copy.codes.fill(0)
  copy.table[5].ids.pop()
  assert.deepEqual(decode(bytes,context),{codes,table})
})

test('the empty edition still has both sentinels and requires an explicit zero count',()=>{
  const data={table:[null],codes:Uint32Array.of(0)}
  const bytes=encode({catalog,signature,...data})
  assert.deepEqual(decode(bytes,{catalog,signature,count:0}),data)
  assert.equal(decode(bytes,{catalog,signature}),null)
})

function seal(bytes){
  bytes.set(digest(bytes.subarray(32)))
  return bytes
}

// Independent version 1 fixture. Recompute the digest even for invalid data
// so failures exercise the reader's structural checks, not just the checksum.
function frame(json,codes=[0,1]){
  const body=Buffer.from(json)
  const header=Buffer.alloc(112)
  header.write('ROLE',32)
  header.writeUInt32LE(1,36)
  header.writeUInt32LE(codes.length-1,40)
  header.writeUInt32LE(body.length,44)
  header.set(Buffer.from(catalog,'hex'),48)
  header.set(Buffer.from(signature,'hex'),80)
  const words=Buffer.alloc(4*codes.length)
  codes.forEach((value,i)=>words.writeUInt32LE(value,4*i))
  return seal(Buffer.concat([header,words,body]))
}

const one={catalog,signature,count:1}
const single=table=>({catalog,signature,table,codes:Uint32Array.of(0,1)})
const json='[null,{"status":"matched","ids":["A-1"]}]'

// Synthetic output of the 2026.11.41 reader, in title order.
const readerIds=Object.freeze(['con_8ee41296dc56','con_5e74919f4e48'])

test('reader order survives Software engineer / Product manager with one posting',()=>{
  const table=[null,{status:'matched',ids:readerIds}]
  const bytes=encode(single(table))
  assert.deepEqual(bytes,frame(JSON.stringify(table)))
  assert.deepEqual(decode(bytes,one),{table,codes:Uint32Array.of(0,1)})
})

test('reader order keeps opposite permutations distinct in the same version 1 table',()=>{
  const [a,b]=readerIds
  const table=[null,matched(a,b),matched(b,a),matched('B','A'),matched('a','Z'),matched('AA','A')]
  const codes=Uint32Array.of(0,1,2,2,1,3,4,5)
  const bytes=frame(JSON.stringify(table),codes)
  assert.deepEqual(decode(bytes,context),{table,codes})
  assert.deepEqual(encode({catalog,signature,table,codes}),bytes)
})

test('reader order still rejects repeated ids within a row and repeated sequences across rows',()=>{
  const [a,b]=readerIds
  for(const table of [[null,matched(a,a)],[null,matched(a,b,a)],[null,matched(b,a,b)],
    [null,matched(a,b),matched(b,a),matched(a,b)]]){
    invalid(single(table))
    assert.equal(decode(frame(JSON.stringify(table)),one),null)
  }
})

test('version 1 contains only two digests, framing, little-endian ordinals and reduced rows',()=>{
  const table=[null,{ids:['A-1'],status:'matched'}]
  const bytes=encode(single(table))
  assert.deepEqual(bytes,frame(json))
  assert.equal(bytes.length,112+8+41)
  assert.deepEqual([...bytes.subarray(36,48)],[1,0,0,0,1,0,0,0,41,0,0,0])
  assert.deepEqual([...bytes.subarray(112,120)],[0,0,0,0,1,0,0,0])
  assert.equal(bytes.toString('utf8',120),json)
  assert.deepEqual(decode(frame(json),one),{table,codes:Uint32Array.of(0,1)})
})

test('only the supplied region of a typed view participates, even at an odd byte offset',()=>{
  const table=Object.freeze([null,Object.freeze({status:'none',ids:Object.freeze([])})])
  const codes=Uint32Array.of(4,0,1,3).subarray(1,3)
  const bytes=encode({catalog,signature,table,codes})
  assert.deepEqual(bytes,encode(single(table)))
  const padded=new Uint8Array(bytes.length+4).fill(255)
  padded.set(bytes,1)
  const output=decode(padded.subarray(1,-3),one)
  padded.fill(0)
  assert.deepEqual(output,{table,codes})
  assert.equal(output.codes.buffer.byteLength,8)
})

test('every one-byte alteration, truncation and trailing data invalidates the frame',()=>{
  const bytes=encode(sample())
  for(let i=0;i<bytes.length;i++){
    assert.equal(decode(bytes.subarray(0,i),context),null)
    bytes[i]^=1
    assert.equal(decode(bytes,context),null)
    bytes[i]^=1
  }
  assert.equal(decode(Buffer.concat([bytes,Buffer.of(0)]),context),null)
  assert.ok(decode(bytes,context))
})

test('the caller must supply both exact lowercase fingerprints and the exact edition count',()=>{
  const bytes=encode(sample())
  for(const key of ['catalog','signature']){
    for(const value of [undefined,null,12,'',catalog.slice(1),signature+'0','g'.repeat(64),
      'A'.repeat(64),catalog+'\n',new String(catalog)]){
      invalid({...sample(),[key]:value})
      assert.equal(decode(bytes,{...context,[key]:value}),null)
    }
    const partial={...context}
    delete partial[key]
    assert.equal(decode(bytes,partial),null)
    const other={...context,[key]:'f'.repeat(64)}
    assert.equal(decode(bytes,other),null)
    assert.equal(decode(encode({...sample(),[key]:other[key]}),context),null)
  }
  for(const count of [undefined,null,'7',7n,-1,0,6,8,7.1,NaN,Infinity,10_000_001]){
    assert.equal(decode(bytes,{...context,count}),null)
  }
  for(const arg of [null,undefined,{},[],Object.create(context)]){
    assert.equal(decode(bytes,arg),null)
    invalid(arg)
  }
  for(const raw of [null,undefined,'',{},Array.from(bytes),bytes.buffer,new DataView(bytes.buffer),
    new Uint32Array(60),new Proxy(bytes,{})]){
    assert.equal(decode(raw,context),null)
  }
})

test('valid digests cannot authorize another version, count, byte length or reserved ordinal',()=>{
  for(const [offset,value] of [[32,0],[36,0],[36,2],[40,0],[40,0xffffffff],[44,0],[44,40],
    [44,42],[44,0xffffffff],[112,1],[116,0],[116,2],[116,0xffffffff]]){
    const bytes=frame(json)
    bytes.writeUInt32LE(value,offset)
    assert.equal(decode(seal(bytes),one),null)
  }
  assert.equal(decode(seal(Buffer.concat([frame(json),Buffer.from(' ')])),one),null)
})

test('codes must be Uint32Array with the reserved zero and a valid nonzero row for every posting',()=>{
  for(const codes of [undefined,[],[0,1],Uint16Array.of(0,1),Int32Array.of(0,1),
    Float32Array.of(0,1),Buffer.of(0,1),new Uint32Array(),Uint32Array.of(1),
    Uint32Array.of(1,1),Uint32Array.of(0,0),Uint32Array.of(0,1,2),Uint32Array.of(0,0xffffffff)]){
    invalid({...single([null,row('none')]),codes})
  }
  invalid(single([null]))
  assert.equal(decode(frame('[null]'),one),null)
})

test('both directions enforce the exact row shape, unique rows and ASCII id alphabet',()=>{
  const bad=[
    null,{},[],[row('none')],[0,row('none')],[null,null],[null,{}],[null,[]],
    [null,{status:'none'}],[null,{status:'matched'}],[null,row('unknown')],
    [null,{...matched('X'),title:'not a code'}],[null,{...row('generic'),ref:'private'}],
    [null,row('none'),row('none')],[null,matched('x'),{ids:['x'],status:'matched'}],
    [null,{status:'matched',ids:'A'}],[null,matched()],[null,matched('A','A')],
    ...['none','generic','unreviewed','ambiguous'].map(status=>[null,{status,ids:['a']}]),
    ...[null,1,false,{},['a'],'',' ','a b','a/b','a+','a\n','a\0','é','\ud800',
      'A'.repeat(129)].map(id=>[null,matched(id)])
  ]
  for(const table of bad){
    invalid(single(table))
    assert.equal(decode(frame(JSON.stringify(table)),one),null)
  }
  for(const text of ['[null,','\ufeff'+json,json+' ',json+'\0',json.replace('A-1','\\u0041-1'),
    json.replace('"status"','"status":"none","status"')]){
    assert.equal(decode(frame(text),one),null)
  }
  const corrupted=Buffer.from(json)
  corrupted[corrupted.indexOf('A-1')]|=0x80
  assert.equal(decode(frame(corrupted),one),null)
})

test('a Map posting reference is not a classifier id even though it fits the alphabet',()=>{
  const table=[null,matched('jc_'+'0'.repeat(24))]
  invalid(single(table))
  assert.equal(decode(frame(JSON.stringify(table)),one),null)
})

test('metadata, holes, getters and custom serializers cannot add text or cause a private diagnostic',()=>{
  let calls=0
  function trap(){calls++;throw Error('private')}
  const extra={...sample(),title:'private'}
  invalid(extra)
  const hidden=Object.defineProperty(row('none'),'note',{value:'private'})
  const computed=Object.defineProperty(row('none'),'ids',{enumerable:true,get:trap})
  const custom=Object.assign(['A'],{toJSON:trap})
  const inherited=Object.create({toJSON:trap},Object.getOwnPropertyDescriptors(row('generic')))
  const sparse=[null,,row('none')]
  const odd=Object.assign([null,row('none')],{[Symbol()]:1})
  for(const table of [[null,hidden],[null,computed],[null,inherited],[null,{status:'matched',ids:custom}],
    [null,{status:'matched',ids:[,'A']}],[null,new Proxy(row('none'),{ownKeys:trap})],sparse,odd]){
    invalid(single(table))
  }
  invalid(Object.defineProperty(sample(),'codes',{get:trap}))
  assert.equal(decode(encode(sample()),Object.defineProperty({...context},'signature',{get:trap})),null)
  assert.equal(calls,0)
})

test('exactly 100,000 distinct data rows and a multi-byte ordinal fit, the next row fails',()=>{
  const table=[null,...Array.from({length:100_000},(_,i)=>matched('R'+i))]
  const codes=Uint32Array.of(0,100_000)
  const bytes=encode({catalog,signature,table,codes})
  assert.deepEqual([...bytes.subarray(116,120)],[0xa0,0x86,1,0])
  const restored=decode(bytes,one)
  assert.equal(restored.table.length,100_001)
  assert.deepEqual(restored.table[restored.codes[1]],table.at(-1))
  table.push(row('none'))
  invalid(single(table))
  assert.equal(decode(frame(JSON.stringify(table)),one),null)
})

test('the 8 MiB limit includes every JSON delimiter and is enforced on both sides',()=>{
  const limit=8*1024*1024
  // Each id adds its bytes, two quotes and a comma except the first one.
  const available=limit-JSON.stringify([null,matched()]).length+1
  const n=Math.ceil(available/131),width=Math.floor(available/n)-3
  const ids=Array.from({length:n},(_,i)=>String(i).padStart(6,'0').padEnd(width+Number(i<available%n),'x'))
  const table=[null,{status:'matched',ids}]
  const bytes=encode(single(table))
  assert.equal(bytes.length,120+limit)
  assert.deepEqual(decode(bytes,one).table,table)
  ids[n-1]+='x'
  assert.equal(ids[n-1].length,128)
  const text=JSON.stringify(table)
  assert.equal(text.length,limit+1)
  invalid(single(table))
  assert.equal(decode(frame(text),one),null)
  invalid(single([null,{status:'matched',ids:Array(0xffffffff)}]))
})

test('the maximum posting count round-trips with a bounded frame and no count coercion',()=>{
  const count=10_000_000,table=[null,row('none'),matched('A')]
  const oversized=new Uint32Array(count+2).fill(1,1)
  const codes=oversized.subarray(0,count+1)
  codes[count]=2
  const bytes=encode({catalog,signature,table,codes})
  assert.equal(bytes.length,112+4*(count+1)+JSON.stringify(table).length)
  const result=decode(bytes,{catalog,signature,count})
  assert.deepEqual(result.table,table)
  assert.ok(Buffer.from(result.codes.buffer).equals(Buffer.from(codes.buffer,0,codes.byteLength)))
  invalid({catalog,signature,table,codes:oversized})
  assert.equal(decode(bytes,{catalog,signature,count:count+1}),null)
})
