// Optional operator transport. Create one reader per verification so both
// status reads cover the same store generation, even for an unchanged digest.
import {addAbortListener} from 'node:events'
import {isProxy} from 'node:util/types'
import {confirmedCatalog} from '../mcp-status.mjs'

const origin='https://mcp.career-ops.org'
const fail=()=>{throw Error('Official MCP read failed')}
const check=ok=>{if(!ok)fail()}
const text=s=>typeof s==='string'&&s.trim().length>0&&s.isWellFormed()&&!/[\x00-\x1f\x7f]/.test(s)
const record=x=>x!==null&&typeof x==='object'&&!Array.isArray(x)

function field(row,key){
  const property=Object.getOwnPropertyDescriptor(row,key)
  check(property?.enumerable&&Object.hasOwn(property,'value'))
  return property.value
}

function list(values,max){
  check(!isProxy(values)&&Array.isArray(values)&&Object.getPrototypeOf(values)===Array.prototype&&
    values.length>0&&values.length<=max&&Reflect.ownKeys(values).length===values.length+1)
  return Array.from({length:values.length},(_,i)=>field(values,i))
}

// Copy only the exact arguments produced by observeMcp. Never serialize an
// operator object, invoke its accessors or fall back to an unscoped search.
function parameters(name,args){
  check(!isProxy(args)&&record(args)&&[null,Object.prototype].includes(Object.getPrototypeOf(args)))
  const size=Reflect.ownKeys(args).length
  if(name==='search_postings'){
    const [employer]=list(field(args,'employers'),1)
    check(field(args,'limit')===50&&text(employer)&&employer.length<=100&&/[\p{L}\p{N}]/u.test(employer))
    const result={employers:[employer],limit:50}
    if(size===2)return result
    check(size===3)
    const cursor=field(args,'cursor')
    check(text(cursor)&&Buffer.byteLength(cursor)<=2048)
    return {...result,cursor}
  }
  check(name==='get_postings'&&size===1)
  const ids=list(field(args,'ids'),50)
  check(new Set(ids).size===ids.length&&ids.every(id=>typeof id==='string'&&/^jc_[a-f0-9]{24}$/.test(id)))
  return {ids}
}

async function download(request,body,signal){
  const timeout=AbortSignal.timeout(12000)
  const active=signal===undefined?timeout:AbortSignal.any([signal,timeout])
  active.throwIfAborted()
  const url=origin+(body?'/mcp':'/status'),limit=body?1024*1024:64*1024
  const headers={Accept:'application/json','User-Agent':'career-ops-map/1.0 (+https://career-ops.org/map)'}
  if(body)Object.assign(headers,{'Content-Type':'application/json','MCP-Protocol-Version':'2025-06-18'})

  let reader
  async function read(){
    const response=await request(url,{method:body?'POST':'GET',headers,...(body?{body}:{}),
      signal:active,redirect:'error',credentials:'omit',cache:'no-store',referrerPolicy:'no-referrer'})
    if(active.aborted){
      response.body?.cancel().catch(()=>{})
      active.throwIfAborted()
    }
    reader=response.body.getReader()
    check(response.ok&&response.status===200&&!response.redirected&&(!response.url||response.url===url))
    const type=response.headers.get('content-type'),size=response.headers.get('content-length')
    check(/^application\/json(?:\s*;\s*charset\s*=\s*(?:utf-8|"utf-8"))?$/i.test(type)&&
      !response.headers.has('content-range')&&(size===null||/^\d+$/.test(size)&&Number(size)<=limit))

    // Fetch can transparently decompress responses. Bound the decoded bytes
    // independently and compare lengths only for unencoded representations.
    const compressed=/^(?:br|gzip|deflate|zstd)$/i.test(response.headers.get('content-encoding'))
    const bytes=new Uint8Array(limit)
    let used=0
    for(;;){
      const {done,value}=await reader.read()
      active.throwIfAborted()
      if(done)break
      check(value instanceof Uint8Array&&value.length>0&&used+value.length<=limit)
      bytes.set(value,used)
      used+=value.length
    }
    check(size===null||compressed||Number(size)===used)
    return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes.subarray(0,used)))
  }

  // Stop waiting even for a transport that ignores its signal. A late
  // response must release its body without exposing it to the caller.
  const stopped=Promise.withResolvers()
  const listener=addAbortListener(active,()=>stopped.reject(Error()))
  try{
    const reply=await Promise.race([read(),stopped.promise])
    active.throwIfAborted()
    return reply
  }catch(error){
    reader?.cancel().catch(()=>{})
    throw error
  }finally{
    listener[Symbol.dispose]()
    reader?.releaseLock()
  }
}

export function officialMcpReader({request=fetch}={}){
  check(typeof request==='function')
  let sequence=0,generation
  async function read(signal,tool){
    try{
      if(!tool){
        const status=await download(request,undefined,signal)
        const catalog=confirmedCatalog(status),current=status.store.generation
        check(text(catalog.built_at)&&text(catalog.contracts?.index)&&text(catalog.contracts?.job_card))
        check(current===undefined||Number.isSafeInteger(current)&&current>=0)
        // A missing generation must also agree across the two reads.
        generation??={value:current}
        check(generation.value===current)
        return catalog
      }
      const {name,args}=tool,params={name,arguments:parameters(name,args)}
      const id=++sequence
      const packet=await download(request,JSON.stringify({jsonrpc:'2.0',id,method:'tools/call',params}),signal)
      const result=packet?.result,data=result?.structuredContent
      check(packet?.jsonrpc==='2.0'&&packet.id===id&&!Object.hasOwn(packet,'error')&&record(result)&&
        !result.error&&(result.isError===undefined||result.isError===false)&&record(data)&&
        !data.error&&!data.isError&&Array.isArray(data.results)&&data.results.length<=50)
      // Preserve the full response for observeMcp's catalog, completeness,
      // pagination and per-card checks. Never parse a text alternative.
      return data
    }catch{
      fail()
    }
  }
  return {readVersion:signal=>read(signal),call:(name,args,signal)=>read(signal,{name,args})}
}
