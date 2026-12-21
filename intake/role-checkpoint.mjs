// Version 1: SHA-256 of everything that follows, ROLE, version, count,
// table byte length, raw catalog and classifier digests, count+1 ordinals,
// then compact JSON. Ordinals are local to the sealed edition.
// All integers are unsigned 32-bit little endian. The checksum detects damage
// to trusted local data. Only the caller can attest the two expected digests.
import {createHash} from 'node:crypto'
import {isProxy,isUint8Array,isUint32Array} from 'node:util/types'

const version=1,header=112,maxCount=10_000_000,maxRows=100_000,maxJSON=8*1024*1024
const statuses=new Set(['none','generic','unreviewed','ambiguous','matched'])
const check=ok=>{if(!ok)throw Error()}
const fingerprint=s=>typeof s==='string'&&/^[0-9a-f]{64}$/.test(s)
const checksum=bytes=>createHash('sha256').update(bytes.subarray(32)).digest()
// The posting keys accepted by build.mjs also fit the classifier alphabet.
// The caller remains responsible for supplying actual classifier vocabulary.
const posting=/^jc_[0-9a-f]{24}$/

function field(object,key){
  const entry=Object.getOwnPropertyDescriptor(object,key)
  check(entry?.enumerable&&Object.hasOwn(entry,'value'))
  return entry.value
}

function record(object,size){
  check(object&&typeof object==='object'&&!isProxy(object)&&
    [Object.prototype,null].includes(Object.getPrototypeOf(object))&&Reflect.ownKeys(object).length===size)
}

function list(array,max){
  check(!isProxy(array)&&Array.isArray(array)&&array.length<=max&&
    Object.getPrototypeOf(array)===Array.prototype&&Reflect.ownKeys(array).length===array.length+1)
}

// All rows have an ids array. Only matched rows contain classifier ids.
// Check the budget before stringifying any row. The alphabet needs no JSON
// escaping and every allowed character takes exactly one byte in UTF-8.
function tableJSON(table){
  list(table,maxRows+1)
  check(field(table,0)===null)
  const rows=new Set(['null'])
  let left=maxJSON-'[null]'.length
  for(let i=1;i<table.length;i++){
    const row=field(table,i)
    record(row,2)
    const status=field(row,'status'),ids=field(row,'ids')
    check(statuses.has(status))
    left-=`,{"status":"${status}","ids":[]}`.length
    // Each id needs at least one character and two quotes, plus separators.
    check(left>=0)
    list(ids,Math.floor((left+1)/4))
    check((status==='matched')===(ids.length>0))
    // The reader emits roles in title order. Check uniqueness within each
    // row while keeping different permutations distinct in the serialized table.
    const seen=new Set()
    for(let j=0;j<ids.length;j++){
      const id=field(ids,j)
      check(typeof id==='string'&&/^[A-Za-z0-9._:-]{1,128}$/.test(id)&&!posting.test(id)&&!seen.has(id))
      left-=id.length+(j?3:2)
      check(left>=0)
      seen.add(id)
    }
    const text=JSON.stringify({status,ids})
    check(!rows.has(text))
    rows.add(text)
  }
  return '['+[...rows].join(',')+']'
}

function context(input,size){
  record(input,size)
  const catalog=field(input,'catalog'),signature=field(input,'signature')
  check(fingerprint(catalog)&&fingerprint(signature))
  return {catalog,signature}
}

function tableOffset(count){
  check(Number.isSafeInteger(count)&&count>=0&&count<=maxCount)
  return header+4*(count+1)
}

export function encodeRoleCheckpoint(input){
  try{
    const {catalog,signature}=context(input,4)
    const codes=field(input,'codes'),table=field(input,'table')
    check(isUint32Array(codes)&&codes[0]===0)
    const count=Reflect.get(Uint32Array.prototype,'length',codes)-1
    const start=tableOffset(count),json=tableJSON(table)
    const bytes=Buffer.alloc(start+json.length)
    bytes.write('ROLE',32)
    bytes.writeUInt32LE(version,36)
    bytes.writeUInt32LE(count,40)
    bytes.writeUInt32LE(json.length,44)
    bytes.write(catalog,48,32,'hex')
    bytes.write(signature,80,32,'hex')
    // Zero is reserved in both arrays. A missing classification still has
    // a real row (none), never the sentinel.
    for(let i=1;i<=count;i++){
      const code=codes[i]
      check(code>0&&code<table.length)
      bytes.writeUInt32LE(code,header+4*i)
    }
    bytes.write(json,start)
    bytes.set(checksum(bytes))
    return bytes
  }catch{throw Error('Invalid role checkpoint')}
}

export function decodeRoleCheckpoint(input,expected){
  try{
    const {catalog,signature}=context(expected,3)
    const count=field(expected,'count'),start=tableOffset(count)
    // Use the caller's count to bound the entire frame before parsing JSON
    // or allocating codes. Typed views need not start at an aligned offset.
    check(isUint8Array(input))
    const length=Reflect.get(Uint8Array.prototype,'byteLength',input)
    check(length>=start+6&&length<=start+maxJSON)
    const bytes=Buffer.from(Reflect.get(Uint8Array.prototype,'buffer',input),
      Reflect.get(Uint8Array.prototype,'byteOffset',input),length)
    check(bytes.toString('latin1',32,36)==='ROLE'&&bytes.readUInt32LE(36)===version&&
      bytes.readUInt32LE(40)===count&&bytes.readUInt32LE(44)===length-start&&
      bytes.toString('hex',48,80)===catalog&&bytes.toString('hex',80,112)===signature&&
      bytes.readUInt32LE(header)===0&&checksum(bytes).equals(bytes.subarray(0,32)))

    // Exact ASCII spelling rejects hidden duplicate keys and discarded data.
    const json=bytes.toString('latin1',start),table=JSON.parse(json)
    check(tableJSON(table)===json)
    const codes=new Uint32Array(count+1)
    for(let i=1;i<=count;i++){
      const code=bytes.readUInt32LE(header+4*i)
      check(code>0&&code<table.length)
      codes[i]=code
    }
    return {codes,table}
  }catch{return null}
}
