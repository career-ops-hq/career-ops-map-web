// On career-ops.org the website owns /api/v1/companies. The Mac serves
// /map directly, so it must carry the same form submit to that same inbox.
// Forward one clean public board, never cookies, arbitrary URLs or headers.
import intake from './public/intake.js'
import {quota} from './cache.mjs'

const endpoint='https://career-ops.org/api/v1/companies'
const statuses=new Set(['known','saved','unreadable','not_accepted'])
export function companyRelay(send=fetch){
  const limit=quota(10,10)
  return async function submit(req,res){
    const end=(code,value)=>{
      res.writeHead(code,{'Content-Type':'application/json','Cache-Control':'no-store'})
      res.end(JSON.stringify(value??{}))
    }
    // The map server already checks allowed hosts and the Tailscale peer.
    if(req.method!=='POST')return end(405)
    const headers=req.headers
    if(headers.origin!=='http://'+headers.host||
       headers['sec-fetch-site']&&headers['sec-fetch-site']!=='same-origin')return end(403)
    if(!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(headers['content-type']||'')||
       headers['content-encoding'])return end(415)
    const max=2048
    if(Number(headers['content-length'])>max)return end(413)
    let board
    try{
      const chunks=[]
      let size=0
      for await(const piece of req){
        size+=Buffer.byteLength(piece)
        if(size>max)return end(413)
        chunks.push(Buffer.from(piece))
      }
      const payload=JSON.parse(Buffer.concat(chunks).toString('utf8'))
      if(!Array.isArray(payload?.boards)||payload.boards.length!==1||Object.keys(payload).length!==1)return end(400)
      board=payload.boards[0]
      if(typeof board!=='string'||!board||intake.boardAddress(board)!==board)return end(400)
    }catch{return end(400)}
    try{limit(req.socket.remoteAddress)}catch(e){
      res.setHeader('Retry-After',String(e.retryAfter))
      return end(429)
    }
    try{
      // The registry can store a new address. Never replay a timed-out POST.
      const response=await send(endpoint,{method:'POST',redirect:'error',credentials:'omit',
        headers:{'Content-Type':'application/json'},body:JSON.stringify({boards:[board]}),
        signal:AbortSignal.timeout(8000)})
      if(!response.ok){
        await response.body?.cancel()
        return end(response.status===429?429:502)
      }
      const data=await response.json()
      if(data?.paused===true)return end(200,{paused:true})
      const result=data?.results?.[0]
      if(!statuses.has(result?.status))return end(502)
      const {status,name}=result
      if(status==='known'&&(typeof name!=='string'||!name.trim()))return end(502)
      return end(200,{results:[status==='known'?{status,name}:{status}]})
    }catch{return end(502)}
  }
}
