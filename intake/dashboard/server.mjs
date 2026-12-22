// Separate, operator-only HTTP server. Nothing here is mounted by Map or
// reachable through the public host. The owner adapter binds to one address.
import {createServer} from 'node:http'
import {readFile} from 'node:fs/promises'
import {join} from 'node:path'
import {liveFeed,observePilot} from './feed.mjs'
import {manualRuns} from './run.mjs'
import {openJournal} from './journal.mjs'

const ui=import.meta.dirname,assets=join(ui,'../../public')
const paths=new Map([
  ['/',['text/html; charset=utf-8',join(ui,'index.html')]],
  ['/app.mjs',['text/javascript; charset=utf-8',join(ui,'app.mjs')]],
  ['/activity.mjs',['text/javascript; charset=utf-8',join(ui,'activity.mjs')]],
  ['/timing.mjs',['text/javascript; charset=utf-8',join(ui,'timing.mjs')]],
  ['/icons.mjs',['text/javascript; charset=utf-8',join(ui,'icons.mjs')]],
  ['/panel.css',['text/css; charset=utf-8',join(ui,'panel.css')]],
  ['/brand.svg',['image/svg+xml',join(assets,'career-ops.svg')]],
  ['/favicon.png',['image/png',join(assets,'favicon.png')]],
  ['/sans.woff2',['font/woff2',join(assets,'fonts/Inter-latin.woff2')]],
  ['/mono.woff2',['font/woff2',join(assets,'fonts/JetBrainsMono-400.woff2')]]
])
const headers={
  'Content-Security-Policy':"default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; form-action 'none'; base-uri 'none'",
  'Referrer-Policy':'same-origin','X-Content-Type-Options':'nosniff',
  'Cache-Control':'private, no-store','X-Robots-Tag':'noindex, nofollow, noarchive',
  'Cross-Origin-Resource-Policy':'same-origin','X-Frame-Options':'DENY'
}
function respond(res,status,body){
  res.writeHead(status,{'Content-Type':'application/json; charset=utf-8'})
  res.end(JSON.stringify(body))
}
async function requestBody(req){
  if(!/^application\/json(?:;\s*charset=utf-8)?$/i.test(req.headers['content-type']||'')||
    req.headers['content-encoding']||Number(req.headers['content-length'])>4096)return null
  const body=[]
  let bytes=0
  for await(const part of req){
    if((bytes+=part.length)>4096)return null
    body.push(part)
  }
  try{return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(body)))}catch{return null}
}

// Fixed routes only. Query parameters never contain submissions or tickets.
export function dashboardHost({network,port,directory,examples,links,observeOptions,submit,execute,readers,
  logo,allowance=null,clock=Date.now}){
  if(!Number.isInteger(port)||port<1||port>65535||!network?.ip||!network?.dns||!network?.allows)throw Error('Missing private interface')
  const host=network.dns+':'+port,origin='http://'+host
  const journal=openJournal(directory,{clock})
  const observe=observePilot({...observeOptions,journal,clock})
  const feed=liveFeed({journal,observe,clock})
  const runs=manualRuns({examples,journal,submit,execute,readers,notify:feed.changed})
  const streams=new Set()
  let minute=-1,posts=0,stopping=false
  async function handle(req,res){
    for(const [key,value] of Object.entries(headers))res.setHeader(key,value)
    const {url,method,headers:h}=req
    const deny=(status=403)=>respond(res,status,{error:'Unavailable'})
    const ip=req.socket.remoteAddress
    if(stopping||h.host!==host||h.origin&&h.origin!==origin||
      h['sec-fetch-site']==='cross-site'&&method!=='GET'||!await network.allows(ip))return deny()
    if(method==='POST'){
      // Non-simple origin-bound request. No CORS, cookies or bearer tokens
      // in storage. Reject requests from any other Tailscale service too.
      if(url!=='/api/run'||h.origin!==origin||h['x-map-action']!=='trial')return deny()
      const current=Math.floor(clock()/60000)
      if(current!==minute){minute=current;posts=0}
      if(++posts>12)return deny(429)
      const input=await requestBody(req)
      if(!input)return deny(400)
      const result=runs.begin(input)
      return respond(res,({invalid:400,busy:409,repeat:200,new:202})[result.status],result)
    }
    if(!['GET','HEAD'].includes(method))return deny(405)
    if(url==='/robots.txt'){res.writeHead(200,{'Content-Type':'text/plain'});return res.end('User-agent: *\nDisallow: /\n')}
    if(paths.has(url)){
      const [type,file]=paths.get(url)
      const bytes=await readFile(file)
      res.writeHead(200,{'Content-Type':type,'Content-Length':bytes.length})
      return res.end(bytes)
    }
    if(method!=='GET')return deny(405)
    if(url==='/api/config')return respond(res,200,{examples,links,allowance})
    if(url==='/api/live'){
      if(streams.size>=12)return deny(429)
      streams.add(res)
      res.writeHead(200,{'Content-Type':'text/event-stream; charset=utf-8','X-Accel-Buffering':'no'})
      res.write('retry: 2500\n\n')
      let stop,last=-1
      const end=()=>{stop?.();streams.delete(res)}
      res.on('close',end)
      stop=feed.watch(frame=>{
        if(res.destroyed||res.writableLength>512*1024){res.destroy();return}
        // Recheck identity for long-lived connections too. Skip any update
        // older than the last delivered frame after a slow owner lookup.
        Promise.resolve(network.allows(ip)).then(yes=>{
          if(!yes){res.end();return}
          if(res.destroyed||res.writableEnded||frame.revision<=last)return
          last=frame.revision
          res.write('data: '+JSON.stringify(frame)+'\n\n')
        }).catch(()=>res.end())
      })
      return
    }
    if(/^\/api\/history\/(?:0|[1-9]\d{0,7})$/.test(url))return respond(res,200,journal.page(30,Number(url.slice(13))))
    if(/^\/api\/run\/[a-f0-9-]{36}$/.test(url)){
      const value=journal.run(url.slice(9))
      return value?respond(res,200,value):deny(404)
    }
    if(/^\/map-assets\/[0-9a-f]{24}-logo\.webp$/.test(url)&&logo){
      const selected=feed.state().remote?.queue?.rows?.some(r=>r.result?.logo===url)
      if(!selected)return deny(404)
      const data=await logo(url)
      if(!Buffer.isBuffer(data)||data.length>256*1024)return deny(404)
      res.writeHead(200,{'Content-Type':'image/webp','Content-Length':data.length})
      return res.end(data)
    }
    return deny(404)
  }
  const server=createServer({requestTimeout:12000,headersTimeout:8500,maxHeaderSize:8192},(req,res)=>{
    handle(req,res).catch(()=>res.headersSent?res.destroy():respond(res,503,{error:'Unavailable'}))
  })
  server.on('clientError',(_,socket)=>socket.destroy())
  return {origin,accepted:entry=>stopping?{status:'busy'}:runs.accepted(entry),async listen(){
    await new Promise((ok,fail)=>{
      server.once('error',fail)
      server.listen(port,network.ip,()=>{server.off('error',fail);ok()})
    })
    journal.recover()
  },async close(){
    if(stopping)return
    stopping=true
    for(const res of streams)res.end()
    const done=new Promise(resolve=>server.close(resolve))
    await runs.stop()
    await feed.stop()
    journal.close()
    await done
  }}
}
