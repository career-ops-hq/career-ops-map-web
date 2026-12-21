import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createCanvas} from '@napi-rs/canvas'
import {resolveBrand,boardIcon} from '../intake/brand.mjs'
const imageURL=id=>'https://app.ashbyhq.com/api/images/org-theme-logo/'+id+'/aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa/bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb.png'
const tile=createCanvas(80,80)
tile.getContext('2d').fillRect(8,8,64,64)
const bytes=tile.toBuffer('image/png')
test('cache is normalized and converted offline',async()=>{
 let key;const result=await resolveBrand('EXAMPLE.COM',{lookup:d=>(key=d,{bytes,mime:'image/png'})})
 assert.equal(key,'example.com');assert.equal(result.source,'cache');assert.equal(result.mime,'image/webp')
})
test('invalid domains and cache failures never send paid requests by default',async()=>{
 let calls=0;const request=()=>{calls++;throw Error()}
 for(const domain of ['jobs.lever.co','127.0.0.1','https://example.com','user@example.com','foo.myworkdayjobs.com'])assert.equal(await resolveBrand(domain,{allowPaid:true,token:'secret',request}),null)
 assert.equal(await resolveBrand('example.com',{lookup:()=>{throw Error()},request}),null);assert.equal(calls,0)
})
test('fixed provider and bounded image download',async()=>{
 const calls=[];const request=async(url,options)=>{calls.push([String(url),options]);return calls.length===1?new Response(JSON.stringify({data:{url:'https://img.logo.dev/assets/id'}})):new Response(bytes,{headers:{'content-type':'image/png'}})}
 const r=await resolveBrand('example.com',{request,token:'test',allowPaid:true});assert.equal(r.source,'logo.dev');assert.equal(calls.length,2);assert.equal(calls[0][1].redirect,'error')
})
test('rejects invalid images and provider URLs',async()=>{
 assert.equal(await resolveBrand('example.com',{lookup:()=>({bytes:Buffer.from('bad'),mime:'image/png'})}),null)
 let calls=0;assert.equal(await resolveBrand('example.com',{allowPaid:true,token:'x',request:async()=>{calls++;return new Response(JSON.stringify({data:{url:'https://evil.example/assets/x'}}))}}),null);assert.equal(calls,1)
})
test('concurrent misses do not duplicate paid requests',async()=>{
 let release,calls=0;const gate=new Promise(r=>release=r)
 const request=async()=>{calls++;await gate;return new Response('',{status:404})}
 const first=resolveBrand('example.com',{allowPaid:true,token:'x',request})
 await new Promise(r=>setImmediate(r))
 assert.equal(await resolveBrand('EXAMPLE.COM',{allowPaid:true,token:'x',request}),null)
 release();assert.equal(await first,null);assert.equal(calls,1)
})

test('board icon uses only the fixed public endpoint and converts the image',async()=>{
 const id='12345678-1234-1234-1234-123456789abc'
 let called=0
 const result=await boardIcon(id,{url:imageURL(id),request:async(url,options)=>{
  called++;assert.equal(url,imageURL(id))
  assert.equal(options.redirect,'error');assert.equal(options.credentials,'omit');assert.equal(options.headers,undefined)
  return new Response(bytes,{headers:{'content-type':'image/png'}})
 }})
 assert.equal(called,1);assert.equal(result.source,'board');assert.equal(result.mime,'image/webp');assert.ok(Buffer.isBuffer(result.bytes))
})
test('board icon rejects invalid identifiers, content and cancellation',async()=>{
 let calls=0;const request=async()=>{calls++;return new Response(bytes,{headers:{'content-type':'image/png'}})}
 for(const id of ['https://app.ashbyhq.com/api/images/org-theme-logo/123','12345678-1234-1234-1234-123456789ABC','12345678-1234-1234-1234-123456789abc?x'])assert.equal(await boardIcon(id,{url:imageURL(id),request}),null)
 const controller=new AbortController();controller.abort()
 assert.equal(await boardIcon('12345678-1234-1234-1234-123456789abc',{url:imageURL('12345678-1234-1234-1234-123456789abc'),request,signal:controller.signal}),null);assert.equal(calls,0)
 const id='12345678-1234-1234-1234-123456789abc'
 for(const response of [new Response(bytes,{status:302,headers:{location:'https://example.com'}}),new Response(bytes,{headers:{'content-type':'image/svg+xml'}}),new Response(Buffer.alloc(512001),{headers:{'content-type':'image/png'}})])
  assert.equal(await boardIcon(id,{url:imageURL(id),request:async()=>response}),null)
})
test('board icon returns promptly on cancellation even if request ignores it',async()=>{
 const controller=new AbortController()
 const result=boardIcon('12345678-1234-1234-1234-123456789abc',{url:imageURL('12345678-1234-1234-1234-123456789abc'),signal:controller.signal,request:()=>new Promise(()=>{})})
 controller.abort();assert.equal(await result,null)
})
test('failed reservation prevents paid request without throwing',async()=>{
 let calls=0
 assert.equal(await resolveBrand('example.com',{allowPaid:true,token:'x',reserve:()=>{throw Error()},request:()=>{calls++}}),null)
 assert.equal(calls,0)
})

test('board icon rejects mismatched or untrusted URLs',async()=>{
 const id='12345678-1234-1234-1234-123456789abc';let calls=0
 for(const url of [imageURL(id)+'?x=1',imageURL(id).replace(id,'99999999-9999-9999-9999-999999999999'),imageURL(id).replace('app.ashbyhq.com','evil.example')])assert.equal(await boardIcon(id,{url,request:()=>{calls++}}),null)
 assert.equal(calls,0)
})

test('a square 4000 px board logo becomes a small WebP, with the old cap everywhere else',async()=>{
  const canvas=createCanvas(4000,4000),ctx=canvas.getContext('2d')
  ctx.fillStyle='#1369e3'
  ctx.fillRect(0,0,4000,4000)
  const data=canvas.toBuffer('image/png')
  const id='12345678-1234-1234-1234-123456789abc'
  const read=buffer=>boardIcon(id,{url:imageURL(id),request:async()=>
    new Response(buffer,{headers:{'content-type':'image/png'}})})
  const logo=await read(data)
  assert.equal(logo.source,'board')
  assert.equal(logo.mime,'image/webp')
  assert.ok(logo.bytes.length<4096)
  assert.equal(await resolveBrand('example.com',{lookup:()=>({bytes:data,mime:'image/png'})}),null)
  // Reject large or rectangular inputs before asking a native decoder.
  for(const [w,h] of [[4097,4097],[4000,3999]]){
    const header=Buffer.from(data.subarray(0,24))
    header.writeUInt32BE(w,16)
    header.writeUInt32BE(h,20)
    assert.equal(await read(header),null)
  }
})

test('credits never turn into more than the authorized number of attempts',async()=>{
  const {logoAllowance}=await import('../intake/brand.mjs')
  const key={LOGO_DEV_SECRET_KEY:'unused'}
  assert.equal(logoAllowance(key).limit,0)
  assert.equal(logoAllowance({...key,MAP_INTAKE_LOGO_CREDITS:'1'}).limit,0)
  assert.equal(logoAllowance({...key,MAP_INTAKE_LOGO_CREDITS:'101'}).limit,50)
  assert.throws(()=>logoAllowance({MAP_INTAKE_LOGO_CREDITS:'2'}))
  assert.throws(()=>logoAllowance({...key,MAP_INTAKE_LOGO_CREDITS:'-100'}))
  assert.throws(()=>logoAllowance({...key,MAP_INTAKE_LOGO_CREDITS:'100',MAP_INTAKE_LOGO_LIMIT:'10'}))
})

test('reject invisible logos and preserve contrast for light marks on transparent artwork',async()=>{
  const {markStyle}=await import('../intake/brand.mjs')
  const board=createCanvas(96,96)
  const draw=board.getContext('2d')
  const resolve=()=>resolveBrand('example.com',{lookup:()=>({bytes:board.toBuffer('image/png'),mime:'image/png'})})
  assert.equal(await resolve(),null)
  draw.fillStyle='#ffffff'
  draw.fillRect(22,22,52,52)
  const bright=await resolve()
  assert.equal(markStyle(bright.bytes).inset,false)
  draw.fillStyle='#2735a0'
  draw.fillRect(22,22,52,52)
  const {inset,accent}=markStyle((await resolve()).bytes)
  assert.equal(inset,true)
  assert.match(accent,/^#[0-9a-f]{6}$/)
  assert.notEqual(accent,'#e7e5df')
})
