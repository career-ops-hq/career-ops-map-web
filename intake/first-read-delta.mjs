import {createHash} from 'node:crypto'
import {isAsyncFunction,isMap,isProxy} from 'node:util/types'

const fields=['sources','cards','expected','sourceKey']
const partFields=['prefix','before','after']
const limit=16*1024*1024
const utf8=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true})
const sha=value=>createHash('sha256').update(value,'utf8').digest('hex')
const check=ok=>{if(!ok)throw Error()}
const count=n=>Number.isSafeInteger(n)&&n>=0
const board=/^board\n[a-z0-9]{2,40}\n(?:[a-z]{2})?\n[a-z0-9._/-]{2,200}$/
const portal=/^portal\n[a-z0-9][a-z0-9-]{0,62}$/

function record(value,names){
  check(value&&typeof value==='object'&&!isProxy(value)&&!Array.isArray(value))
  const proto=Object.getPrototypeOf(value)
  check((proto===null||proto===Object.prototype)&&Reflect.ownKeys(value).length===names.length)
  return names.map(name=>{
    const field=Object.getOwnPropertyDescriptor(value,name)
    check(field?.enumerable&&Object.hasOwn(field,'value'))
    return field.value
  })
}

function file(bytes){
  return !isProxy(bytes)&&Buffer.isBuffer(bytes)&&bytes.length<=limit&&
    (!bytes.length||bytes.at(-1)===10)&&!bytes.includes(13)
}

// In a strictly ordered native file, all old lines must occur unchanged
// and in sequence. Match the LF too. Fully consuming before proves that
// every old line passed the same identity and prefix checks as its copy.
function compare(parts,inspect){
  let index=0,added=0,kept=0
  for(const part of parts){
    const [prefix,before,after]=record(part,partFields)
    check(index<256&&prefix===index.toString(16).padStart(2,'0')&&file(before)&&file(after))
    index++
    let consumed=0,previous=''
    for(let start=0;start<after.length;){
      const end=after.indexOf(10,start)
      check(end>start)
      const line=after.subarray(start,end+1)
      const same=line.equals(before.subarray(consumed,consumed+line.length))
      const order=inspect(JSON.parse(utf8.decode(line)),prefix,!same)
      check(order>previous)
      previous=order
      if(same){
        consumed+=line.length
        kept++
      }else added++
      start=end+1
    }
    check(consumed===before.length)
  }
  check(index===256)
  return {added,kept}
}

/** Compare two natively validated 2.0/1.0 catalogs. The caller pins the
 * sourceKey implementation, headers, file digests, clocks and join seal. */
export function verifyFirstReadDelta(input){
  try{
    const [sources,cards,expected,sourceKey]=record(input,fields)
    check(isMap(expected)&&typeof sourceKey==='function'&&!isAsyncFunction(sourceKey)&&!isProxy(sourceKey))
    const remaining=new Map()
    for(const [key,n] of Map.prototype.entries.call(expected)){
      check(typeof key==='string'&&board.test(key)&&count(n)&&n>0)
      remaining.set(key,n)
    }

    function identity(source){
      const key=sourceKey(source)
      check(typeof key==='string'&&(source.kind==='employer_board'?board.test(key):
        source.kind==='portal'&&portal.test(key)))
      return key
    }

    const owners=compare(sources,(row,prefix,added)=>{
      const key=identity(row),hash=sha(key)
      check(hash.startsWith(prefix)&&count(row.listed)&&count(row.not_listed)&&row.other_states===0)
      if(added)check(remaining.get(key)===row.listed&&row.not_listed===0)
      else check(!remaining.has(key))
      // Native keys are ASCII. The full digest sorts first, then the key.
      return hash+key
    })
    // Strict order and the hash prefix make these a unique subset of the plan.
    check(owners.added===remaining.size)

    const postings=compare(cards,({id,source,listing},prefix,added)=>{
      const key=identity(source),state=listing.state
      check(typeof id==='string'&&/^jc_[a-f0-9]{24}$/.test(id)&&id.slice(3,5)===prefix)
      // Card 1.0 appends the posting ID to the native source key with one LF.
      check(typeof source.posting_id==='string'&&/^[!-~]{1,200}$/.test(source.posting_id)&&
        id==='jc_'+sha(key+'\n'+source.posting_id).slice(0,24))
      if(added){
        const left=remaining.get(key)
        check(state==='listed'&&left>0)
        remaining.set(key,left-1)
      }else check(!remaining.has(key)&&(state==='listed'||state==='not_listed'))
      return id
    })
    for(const n of remaining.values())check(n===0)
    return {addedSources:owners.added,addedCards:postings.added,keptSources:owners.kept,keptCards:postings.kept}
  }catch{
    const error=Error('First read delta verification failed')
    error.stack=error.toString()
    throw error
  }
}
