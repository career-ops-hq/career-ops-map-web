// An operator action may request a link, never an approval, target, lease,
// upload path or spending allowance. Approved examples come from server data.
import address from '../../public/intake.js'
import {validProof} from '../bridge/worker.mjs'
import {digest} from '../bridge/client.mjs'

const exact=(v,fields)=>v&&typeof v==='object'&&!Array.isArray(v)&&
  Object.keys(v).length===fields.length&&fields.every(f=>Object.hasOwn(v,f))

export function publicLink(input){
  if(typeof input!=='string'||input.length>2048)return null
  let board
  try{board=address.boardAddress(input.trim())}catch{return null}
  if(!board||!board.startsWith('https://')||board.length>300||/[?#]/.test(board))return null
  const {hostname,pathname:path}=new URL(board)
  // Never retain an opaque label or a long identifier as a display name.
  if(hostname.length>150||hostname.split('.').some(s=>s.length>=32)||!/\.[a-z]{2,}$/.test(hostname))return null
  if(path.split('/').some(s=>s.length>40||/^[a-f0-9]{24,}$/i.test(s)))return null
  return board
}

export function trialRequest(body,examples){
  if(!exact(body,['url','kind','key'])||!['test','pilot'].includes(body.kind)||
    typeof body.key!=='string'||!/^[a-f0-9]{32}$/.test(body.key))return null
  const url=publicLink(body.url)
  if(!url)return null
  const example=examples.find(x=>x.url===url)
  if(!example&&body.kind==='test')return null
  const host=new URL(url).hostname
  return {url,example,record:{key:body.key,kind:body.kind,host,label:example?.name||host,sample:example?.id??null}}
}

const stopped=(state,reason)=>({state,reason})

// The dashboard has no direct job discovery or approval path. A real submission
// uses the private map form; a rehearsal takes a short-lived, local copy only.
// All durable writes and observations are made by the regular pilot adapters.
export async function oneTrial({request,stage,submit,execute,readers,signal,connectBoard}){
  const {example,url,record:{kind}}=request
  const offline=kind==='test'
  if(!offline){
    const row=await submit(url,signal)
    signal.throwIfAborted()
    if(row?.status==='known')return {state:'known',reason:'known',label:row.name}
    if(row?.status==='not_accepted')return stopped('excluded','rejected')
    if(!['saved','unreadable'].includes(row?.status))return stopped('failed','invalid')
    // The gateway may normalize an employer's URL. Link the attempt only to
    // the normalized address it actually stored, never to a similar domain.
    if(row.board&&publicLink(row.board)===row.board)connectBoard?.(digest(row.board))
    const outcome=row.progress
    if(!outcome)return stopped('pending','unconfirmed')
    const {state,ticket,host,...proof}=outcome
    if(state==='ready'){
      stage('verifying')
      if(!validProof(proof)||!(await readers(proof,signal))?.verified)return stopped('pending','waiting')
      return {state,reason:'existing',proof}
    }
    if(state==='excluded')return stopped('excluded','rejected')
    if(state==='review'||row.status==='unreadable')return stopped('review','review')
    if(state==='empty')return stopped('empty','empty')
    // A user-provided URL must match both the reviewed canonical address and
    // the URL accepted by the gateway. Unknown links remain in the inbox.
    if(!example||example.url!==url||row.board!==url)return stopped('pending','waiting')
    if(!['queued','paused','publishing'].includes(state))return stopped('pending','waiting')
  }
  if(!example||example.url!==url)return stopped('failed','invalid')
  signal.throwIfAborted()
  stage('queued')
  const result=await execute({id:example.id,kind,stage,signal})
  signal.throwIfAborted()
  if(result?.state==='ready'&&validProof(result.proof)){
    if(result.proof.matches!==example.n)return stopped('paused','changed')
    return {state:'ready',reason:offline?'replayed':result.uploaded?'published':'existing',
      proof:result.proof,items:result.items}
  }
  if(result?.state==='review')return stopped('review','review')
  if(result?.state==='excluded')return stopped('excluded','rejected')
  if(result?.state==='empty')return stopped('empty','empty')
  return stopped('paused',result?.reason==='changed'?'changed':'retry')
}

// At most one manual publication can hold the Studio at a time. Returning an
// id immediately lets clients subscribe to the same run after a page reload.
export function manualRuns({journal,examples,submit,execute,readers,notify,timeout=300000}){
  let pending=null
  function start(body,send,received){
    const request=trialRequest(body,examples)
    if(!request)return {status:'invalid'}
    const started=journal.start(request.record,received)
    if(started.status!=='new')return started
    const {id}=started
    const controller=new AbortController()
    const signal=AbortSignal.any([controller.signal,AbortSignal.timeout(timeout)])
    const stage=state=>{
      signal.throwIfAborted()
      if(!['queued','finding','checking','branding','mapping','indexing','publishing','verifying'].includes(state))
        throw Error('Unexpected stage')
      if(journal.record(id,state))notify()
    }
    const finish=outcome=>{
      if(journal.record(id,outcome.state,outcome))notify()
    }
    notify()
    const connectBoard=ref=>journal.associate(id,ref)
    const task=Promise.resolve().then(()=>oneTrial({request,stage,submit:send,execute,readers,signal,connectBoard})).then(finish)
      .catch(()=>finish(stopped(signal.aborted?'paused':'failed',signal.aborted?'interrupted':'error')))
      .finally(()=>{if(pending?.id===id)pending=null})
    pending={id,controller,task}
    return started
  }
  return {
    begin:body=>start(body,submit),
    // Trusted host callback only. A map POST that has already been accepted
    // must not be sent through the public form a second time. No HTTP route
    // on the dashboard accepts a caller's receipt or publisher state.
    accepted({url,key,received,row}){
      return start({kind:'pilot',url,key},async()=>row,received)
    },
    async stop(){
      const job=pending
      if(job){job.controller.abort();await job.task}
    }
  }
}
