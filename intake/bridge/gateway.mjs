// Optional adapter for a private rehearsal of the host's company form.
// Host is responsible for admission, request throttling and the authoritative
// classifier. No access to operator tasks, signing keys, jobs or logo payments.
import {randomBytes} from 'node:crypto'
import address from '../../public/intake.js'
import {digest,ServiceFailure} from './client.mjs'
import {validProof} from './worker.mjs'

const ticketPattern=/^[\w-]{32}$/
const oneField=(body,key)=>!!body&&Object.hasOwn(body,key)&&Object.keys(body).length===1
const counts=()=>({saved:0,known:0,unreadable:0,not_accepted:0})
const pending=new Set(['queued','finding','checking','branding','mapping','indexing','publishing','empty','paused','excluded','review'])
const reply=(body,status=200)=>Response.json(body,{status,headers:{
  'cache-control':'private, no-store','referrer-policy':'no-referrer','x-content-type-options':'nosniff'
}})
const invalid=()=>reply({error:'Invalid submission'},400)
const unavailable=()=>reply({error:'Unavailable'},503)

// Mirror the importer's small immutable record format. A duplicate upload is
// successful only if the corresponding object already exists in this store.
export function previewInbox(sdk,token){
  if(typeof token!=='string'||!token.trim())throw Error('Missing private inbox credential')
  return async record=>{
    const pathname='company-intake-preview/'+digest(record.url)+'.json'
    try{
      await sdk.put(pathname,JSON.stringify(record),{token,access:'private',
        contentType:'application/json',allowOverwrite:false,addRandomSuffix:false})
    }catch{
      const meta=await sdk.head(pathname,{token}).catch(()=>null)
      if(meta?.pathname!==pathname||!(meta.size>0&&meta.size<=4096))throw Error('Inbox unavailable')
    }
  }
}

function clean(input){
  if(typeof input!=='string'||input.length>2048)return null
  const link=address.boardAddress(input)
  if(!link||!link.startsWith('https://')||link.length>300||/[?#]/.test(link))return null
  if(new URL(link).pathname.split('/').some(s=>s.length>40||/^[a-f0-9]{24,}$/i.test(s)))return null
  return link
}

async function bodyOf(request,limit){
  const reader=request.body?.getReader()
  if(!reader||Number(request.headers.get('content-length'))>limit)return
  let size=0,text=''
  const decoder=new TextDecoder('utf-8',{fatal:true})
  for(;;){
    const {value,done}=await reader.read()
    if(done)break
    if((size+=value.byteLength)>limit){await reader.cancel();return}
    text+=decoder.decode(value,{stream:true})
  }
  return JSON.parse(text+decoder.decode())
}

/**
 * Use the shared classifier with its pinned registry snapshot. channel comes
 * from trusted routing, never from a browser body. A ready proof is meaningful
 * only when this host still serves its version and company directory.
 */
export function createGateway({classify,store,cloud,serves,clock=Date.now,maxBoards=25}){
  if([classify,store,cloud,serves,clock].some(f=>typeof f!=='function')||
    !Number.isSafeInteger(maxBoards)||maxBoards<1||maxBoards>100)throw Error('Incomplete gateway configuration')

  async function submit(boards,channel){
    const hour=new Date(clock())
    hour.setUTCMinutes(0,0,0)
    const first_added=hour.toISOString()
    const rows=[],summary=counts(),saves=new Map()
    for(const input of boards){
      const safe=clean(input)
      if(!safe)return invalid()
      const result=classify(safe)
      if(!result||!Object.hasOwn(summary,result.status))return unavailable()
      const {status,name}=result
      const board=clean(result.board)
      if(!board)return invalid()
      const row={board,status}
      if(status==='known'&&typeof name==='string')row.name=name
      if(status==='saved'||status==='unreadable'){
        const url=clean(result.store)
        if(!url||url!==board||url!==result.store)return invalid()
        if(!saves.has(url))saves.set(url,{url,first_added,status})
      }
      rows.push(row)
      summary[status]++
    }
    // A caller can retry an interrupted write. The original hour survives.
    const writes=[...saves.values()]
    await Promise.all(Array.from({length:Math.min(6,writes.length)},async()=>{
      for(let item=writes.shift();item;item=writes.shift())await store(item)
    }))
    // There is no distributed transaction between the inbox and D1. The
    // object is durable first. On a missed notification the importer can
    // replay its digest, and the original form still reports an honest save.
    await Promise.all(rows.map(async row=>{
      if(!['saved','unreadable'].includes(row.status))return
      const ticket=randomBytes(24).toString('base64url')
      try{
        const review=row.status==='unreadable'
        const ok=await cloud('receive',{ref:digest(row.board),digest:digest(ticket),channel,...review&&{review:true}})
        if(ok?.ok!==true)return
        const current=await project(ticket,ok.progress??{state:review?'review':'queued'})
        if(!current)return
        // A previously unresolved site can point to an approved board.
        // Never announce matches under an unresolved status.
        if(review&&current.state!=='review'){
          summary.unreadable--
          summary.saved++
          row.status='saved'
        }
        row.progress={...current,host:new URL(row.board).hostname}
      }catch{/* No receipt unless its registration was acknowledged. */}
    }))
    return reply({results:rows,...summary})
  }

  async function project(ticket,result){
    const {state,...proof}=result
    // The label belongs to the browser. The state service never needs the
    // submitted hostname, path or ticket. Never forward unrecognized fields.
    if(pending.has(state))return {ticket,state}
    if(state!=='ready'||!validProof(proof))return
    if(!await serves(proof))return {ticket,state:'publishing'}
    return {ticket,state,...proof}
  }

  return async (request,channel='web')=>{
    const {pathname,search}=new URL(request.url)
    const poll=pathname==='/map/intake/progress'
    if(search||request.method!=='POST'||!['web','cli'].includes(channel)||
      (!poll&&pathname!=='/api/v1/companies'))return reply({error:'Unavailable'},404)
    if(!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(request.headers.get('content-type')||''))return invalid()
    let body
    try{body=await bodyOf(request,poll?256:65536)}catch{return invalid()}
    try{
      if(poll){
        if(!oneField(body,'ticket')||typeof body.ticket!=='string'||!ticketPattern.test(body.ticket))return invalid()
        const result=await cloud('progress',{digest:digest(body.ticket)})
        const progress=await project(body.ticket,result)
        return progress?reply({progress}):unavailable()
      }
      if(!oneField(body,'boards')||!Array.isArray(body.boards)||!body.boards.length)return invalid()
      if(body.boards.length>maxBoards)return reply({error:'Too many links'},413)
      return await submit(body.boards,channel)
    }catch(error){
      if(poll&&error instanceof ServiceFailure&&error.status===404)return reply({error:'Unavailable'},404)
      return unavailable()
    }
  }
}
