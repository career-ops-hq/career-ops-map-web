// Same-origin adapter for a durable publisher. No URL or receipt is ever sent
// in a query string, referrer, analytics event or shared-cache key.
import {quota} from '../cache.mjs'
import address from '../public/intake.js'
import {validLookup} from './lookup.mjs'
import {validImpact} from './impact.mjs'

export function companyRoutes(service,{site,client=req=>req.socket.remoteAddress}={}){
  const sends=quota(10,10),checks=quota(100,100),actions=quota(30,30)
  return async function handle(req,res){
    res.setHeader('Cache-Control','private, no-store')
    res.setHeader('X-Robots-Tag','noindex, nofollow')
    res.setHeader('X-Content-Type-Options','nosniff')
    const end=(code,value)=>{
      res.writeHead(code,{'Content-Type':'application/json; charset=utf-8'})
      res.end(JSON.stringify(value??{}))
    }
    const image=/^\/map\/intake\/([a-f0-9]{24})\.webp$/.exec(req.url)
    const submit=req.url==='/map/intake/submit'||req.url==='/api/v1/companies'
    const lookup=req.url==='/map/intake/lookup',highlight=req.url==='/map/intake/highlight'
    const impact=!!service.count&&req.url==='/map/intake/impact'
    if(!image&&!submit&&!lookup&&!highlight&&!impact&&req.url!=='/map/intake/progress')return end(404)
    try{
      if(image){
        if(!['GET','HEAD'].includes(req.method))return end(405)
        const bytes=await service.icon(image[1])
        if(!bytes)return end(404)
        res.writeHead(200,{'Content-Type':'image/webp','Content-Length':bytes.length,
          'Cache-Control':'public, max-age=86400, immutable'})
        return res.end(req.method==='HEAD'?undefined:bytes)
      }
      if(highlight){
        if(req.method!=='GET')return end(405)
        checks(client(req))
        return end(200,{company:await service.highlight()})
      }
      if(req.method!=='POST')return end(405)
      const h=req.headers
      if(h.origin!==(site||'http://'+h.host)||h['sec-fetch-site']&&h['sec-fetch-site']!=='same-origin')
        return end(403)
      if(!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(h['content-type']||'')||h['content-encoding'])return end(415)
      if(Number(h['content-length'])>2048)return end(413)
      const limit=submit?sends:impact?actions:checks
      limit(client(req))
      let payload
      try{
        const body=[]
        let n=0
        for await(const part of req){
          n+=Buffer.byteLength(part)
          if(n>2048)return end(413)
          body.push(Buffer.from(part))
        }
        payload=JSON.parse(Buffer.concat(body).toString('utf8'))
        if(!payload||typeof payload!=='object'||Array.isArray(payload))return end(400)
      }catch{return end(400)}
      if(impact){
        if(Object.keys(payload).length!==1||!validImpact(payload.event))return end(400)
        // The browser's preferences and the request headers can disagree.
        // Observe either signal without persisting it in the counter table.
        if(![h.dnt,h['sec-gpc']].some(v=>v&&/(?:^|,)\s*1\s*(?:,|$)/.test(v)))service.count(payload.event)
        return end(200,{})
      }
      if(lookup){
        const {board,job}=payload
        if(Object.keys(payload).some(k=>k!=='board'&&k!=='job')||!validLookup(board,job))return end(400)
        return end(200,{company:await service.lookup(board,job)})
      }
      if(submit){
        const {boards}=payload
        if(Object.keys(payload).length!==1||!Array.isArray(boards)||boards.length!==1||
          typeof boards[0]!=='string'||!boards[0]||address.boardAddress(boards[0])!==boards[0])return end(400)
        const progress=await service.submit(boards[0])
        return end(202,{results:[{status:'saved',progress}]})
      }
      const {ticket,retry}=payload
      if(typeof ticket!=='string'||!/^[\w-]{32}$/.test(ticket)||retry!==undefined&&retry!==true||
        Object.keys(payload).length!==(retry?2:1))return end(400)
      if(retry)sends(client(req))
      const progress=await service.status(ticket,!!retry)
      return progress?end(200,{progress}):end(404)
    }catch(error){
      if(error?.retryAfter){
        res.setHeader('Retry-After',String(error.retryAfter))
        return end(429)
      }
      return end(503)
    }
  }
}
