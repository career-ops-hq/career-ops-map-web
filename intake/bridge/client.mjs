// Trusted server-side clients. Keep the form and operator credentials in
// different processes. Never allow a user-supplied path, query or redirect.
import {createHash} from 'node:crypto'

export const digest=value=>createHash('sha256').update(value).digest('hex')
const formOps=new Set(['receive','progress','notice'])
const operatorOps=new Set(['pending','recover','route','withdraw','claim','advance','inspect','evidence','replace','exclude','revalidate','expire','overview'])
export class ServiceFailure extends Error{
  constructor(code){
    super('Receipt service unavailable')
    this.status=code
  }
}

// Keep raw inbox data on the form host even if a caller passes a whole
// submission. Copy only validated digests into the outgoing JSON.
function noticeBody(row){
  const refs=row?.refs
  if(!Array.isArray(refs)||!refs.length||refs.length>50||Array.isArray(row)||
     !Object.hasOwn(row,'refs')||Object.keys(row).length!==1)throw new ServiceFailure(400)
  const copy=[...refs]
  if(!copy.every(ref=>typeof ref==='string'&&/^[a-f0-9]{64}$/.test(ref)))throw new ServiceFailure(400)
  return {refs:copy}
}

export function bridgeClient({origin,role,secret,request=fetch}){
  const allowed=role==='form'?formOps:role==='studio'?operatorOps:null
  if(!allowed||typeof secret!=='string'||!/^[a-f0-9]{64}$/.test(secret)||
    typeof origin!=='string'||!/^https:\/\/[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(origin))throw Error('Invalid bridge settings')
  return async (op,row={},signal)=>{
    if(!allowed.has(op))throw Error('Unsupported bridge operation')
    const timeout=AbortSignal.timeout(role==='form'?3500:15000)
    try{
      const response=await request(origin+'/v1/'+op,{
        method:'POST',redirect:'error',cache:'no-store',credentials:'omit',
        headers:{Authorization:'Bearer '+secret,'Content-Type':'application/json'},
        signal:signal?AbortSignal.any([signal,timeout]):timeout,body:JSON.stringify(op==='notice'?noticeBody(row):row)
      })
      if(!response.ok)throw new ServiceFailure(response.status)
      return await response.json()
    }catch(error){
      if(error instanceof ServiceFailure)throw error
      // An upstream error can contain private headers or object paths.
      throw new ServiceFailure(503)
    }
  }
}
