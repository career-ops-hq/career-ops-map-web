// Cover the Mac's same-origin adapter without delivering test employers to
// the production inbox. Public deployments leave this route to the website.
import {Readable} from 'node:stream'
import assert from 'node:assert/strict'
import test from 'node:test'
import {companyRelay} from '../preview-companies.mjs'

const board='https://job-boards.greenhouse.io/vercel'
const payload=JSON.stringify({boards:[board]})
async function submit(relay,{host='127.0.0.1:3306',body=payload,method='POST',headers={}}={}){
  const req=Object.assign(Readable.from([Buffer.from(body)]),{
    method,socket:{remoteAddress:'127.0.0.1'},
    headers:{host,origin:'http://'+host,'sec-fetch-site':'same-origin','content-type':'application/json',...headers}
  })
  let status,data
  const sent={}
  const res={
    setHeader(name,value){sent[name]=value},
    writeHead(code,fields){status=code;Object.assign(sent,fields)},
    end(value){data=JSON.parse(value)}
  }
  await relay(req,res)
  assert.equal(sent['Cache-Control'],'no-store')
  return {status,data,sent}
}

test('Loopback and the tailnet relay the same single board without forwarding headers or private fields',async()=>{
  const calls=[]
  const relay=companyRelay(async(url,init)=>{
    calls.push({url,...init})
    return Response.json({internal:'discard',results:[{board,status:'known',name:'Vercel',id:'discard'}]})
  })
  for(const host of ['127.0.0.1:3306','preview.example.ts.net:3307']){
    const {status,data}=await submit(relay,{host,headers:{cookie:'discard',authorization:'discard',referer:'discard'}})
    assert.equal(status,200)
    assert.deepEqual(data,{results:[{status:'known',name:'Vercel'}]})
  }
  assert.equal(calls.length,2)
  for(const sent of calls){
    assert.equal(sent.url,'https://career-ops.org/api/v1/companies')
    assert.equal(sent.method,'POST')
    assert.deepEqual(sent.headers,{'Content-Type':'application/json'})
    assert.equal(sent.credentials,'omit')
    assert.equal(sent.redirect,'error')
    assert.equal(sent.body,payload)
    assert(sent.signal instanceof AbortSignal)
  }
})

test('Unrelated origins, invalid bodies and unclean links cannot trigger a submission',async()=>{
  let sends=0
  const relay=companyRelay(()=>{sends++})
  for(const [options,code] of [
    [{method:'GET'},405],
    [{headers:{origin:'http://another.example'}},403],
    [{headers:{origin:undefined}},403],
    [{headers:{'sec-fetch-site':'cross-site'}},403],
    [{headers:{'content-type':'text/plain'}},415],
    [{headers:{'content-encoding':'gzip'}},415],
    [{headers:{'content-length':'3000'}},413],
    [{body:'x'.repeat(2049)},413],
    [{body:'{'},400],
    ...[null,{},[],{boards:[]},{boards:[null]},{boards:[board,board]},{boards:[board],email:'not allowed'},
      {boards:[board+'?tracking=discard']},{boards:[board+'/jobs/123']},{boards:['https://localhost/']},
      {boards:['https://user@example.com/jobs']},{boards:['https://example.com/token/private']}
    ].map(value=>[{body:JSON.stringify(value)},400])
  ])assert.equal((await submit(relay,options)).status,code)
  assert.equal(sends,0)
})

test('Forward only recognized registry receipts, and never retry an uncertain submission',async()=>{
  for(const status of ['saved','unreadable','not_accepted']){
    const relay=companyRelay(()=>Response.json({results:[{status,name:'discard'}]}))
    const result=await submit(relay)
    assert.equal(result.status,200)
    assert.deepEqual(result.data,{results:[{status}]})
  }
  const paused=await submit(companyRelay(()=>Response.json({paused:true,other:'discard'})))
  assert.deepEqual(paused.data,{paused:true})
  for(const [response,code] of [
    [()=>new Response('',{status:429}),429],
    [()=>new Response('',{status:500}),502],
    [()=>Response.json({results:[{status:'unknown'}]}),502],
    [()=>Response.json({results:[{status:'known'}]}),502],
    [()=>new Response('not json'),502],
    [()=>{throw Error('timeout')},502]
  ]){
    let attempts=0
    const relay=companyRelay(()=>{attempts++;return response()})
    assert.equal((await submit(relay)).status,code)
    assert.equal(attempts,1)
  }
})

test('The submission budget is separate from search and limits repeated clicks',async()=>{
  let sends=0
  const relay=companyRelay(()=>{sends++;return Response.json({results:[{status:'saved'}]})})
  for(let i=0;i<10;i++)assert.equal((await submit(relay)).status,200)
  const limited=await submit(relay)
  assert.equal(limited.status,429)
  assert(Number(limited.sent['Retry-After'])>0)
  assert.equal(sends,10)
})
