// Read-only listener for the operator. Run separately from the interactive
// dashboard so a reporting tab has no route to a submission or a collector.
import {createServer} from 'node:http'
import {readFile} from 'node:fs/promises'
import {join} from 'node:path'

const headers={
  'Content-Security-Policy':"default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
  'Cross-Origin-Resource-Policy':'same-origin','X-Content-Type-Options':'nosniff',
  'Cache-Control':'private, no-store','X-Robots-Tag':'noindex, nofollow, noarchive',
  'X-Frame-Options':'DENY','Referrer-Policy':'no-referrer'
}
// Pin both the route and the files here. Requests can select only a single
// asset from this report. Never pass a request path into the filesystem.
const routes=new Map([['recovery','/api/recovery'],['growth','/status'],['operations','/status']])
const check=ok=>{if(!ok)throw Error('Invalid report configuration')}

export function reportHost(name,{network,port,observe,flow},project,flowProject){
  const api=routes.get(name)
  check(api&&typeof project==='function')
  const files=new Map([
    ['/',['text/html',name+'.html']],
    ['/'+name+'.css',['text/css',name+'.css']],
    ['/'+name+'.mjs',['text/javascript',name+'.mjs']],
    ['/favicon.png',['image/png','../../public/favicon.png']]
  ])
  check(Number.isInteger(port)&&port>=1&&port<=65535&&network?.ip&&network.dns&&
    typeof network.allows==='function'&&typeof observe==='function')
  const host=network.dns+':'+port,origin='http://'+host
  let pending,flowPending
  async function handle(req,res){
    for(const [key,value] of Object.entries(headers))res.setHeader(key,value)
    const {url,method,headers:h}=req
    const deny=code=>{res.writeHead(code);res.end()}
    if(h.host!==host||!await network.allows(req.socket.remoteAddress))return deny(403)
    if(method!=='GET'&&method!=='HEAD')return deny(405)
    // WebKit can use a null Origin for a same-origin module under no-referrer.
    if(h.origin&&h.origin!==origin&&!(h.origin==='null'&&h['sec-fetch-site']==='same-origin'))return deny(403)
    if(h['sec-fetch-site']==='cross-site'&&!(h['sec-fetch-mode']==='navigate'&&url==='/'))return deny(403)
    // Only the operations listener can project an independent heartbeat.
    // Do not block this cheap local read on a slow or unavailable report.
    if(name==='operations'&&url==='/flow'&&typeof flow==='function'&&typeof flowProject==='function'){
      flowPending??=Promise.resolve().then(flow).then(flowProject).finally(()=>{flowPending=null})
      const sample=await flowPending
      // Validate the entire sample first, even for an older tab. Pick a
      // projection per request without mutating the shared observation.
      const requested=h['x-studio-flow']
      const supported=requested==='4'?4:requested==='3'?3:2
      let reply=sample
      if(sample.version>supported){
        const {at,started,state,counts,recent}=sample
        reply={version:supported,at,started,state,counts,recent}
        if(supported===3){
          reply.release=sample.release
          reply.handoff=sample.handoff
        }
      }
      res.writeHead(200,{'Content-Type':'application/json; charset=utf-8','Vary':'X-Studio-Flow'})
      return res.end(JSON.stringify(reply))
    }
    if(url===api){
      // Concurrent views share one read. A failed sample is never memoized.
      pending??=Promise.resolve().then(observe).then(project).finally(()=>{pending=null})
      const sample=await pending
      res.writeHead(200,{'Content-Type':'application/json; charset=utf-8'})
      return res.end(JSON.stringify(sample))
    }
    const asset=files.get(url)
    if(!asset)return deny(404)
    const [mime,path]=asset
    const bytes=await readFile(join(import.meta.dirname,path))
    res.writeHead(200,{'Content-Type':mime.startsWith('text/')?mime+'; charset=utf-8':mime,
      'Content-Length':bytes.length})
    res.end(bytes)
  }
  const server=createServer({requestTimeout:12000,headersTimeout:8500,maxHeaderSize:8192},(req,res)=>{
    handle(req,res).catch(()=>{
      if(res.headersSent)return res.destroy()
      res.writeHead(503)
      res.end()
    })
  })
  server.on('clientError',(_,socket)=>socket.destroy())
  return {origin,
    listen:()=>new Promise((resolve,reject)=>{
      server.once('error',reject)
      server.listen(port,network.ip,()=>{server.off('error',reject);resolve()})
    }),
    close:()=>new Promise(resolve=>server.close(resolve))
  }
}
