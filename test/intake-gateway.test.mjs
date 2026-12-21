import test from 'node:test'
import assert from 'node:assert/strict'
import {bridgeClient,digest,ServiceFailure} from '../intake/bridge/client.mjs'
import {createGateway,previewInbox} from '../intake/bridge/gateway.mjs'

const company='https://jobs.lever.co/Example'
const site='https://example.org/careers'
const progress='/map/intake/progress',form='/api/v1/companies'
const proof={name:'Example',org:'e'.repeat(20),countries:1,matches:2,version:'t-r'+'a'.repeat(24),
  profile:{index:'/map-assets/'+'c'.repeat(24)+'-companies.json',path:'/map/company/example'}}
const classify=board=>{
  if(board.includes('blocked.'))return {board,status:'not_accepted',store:board}
  if(board.includes('known.'))return {board,status:'known',name:'Known'}
  return {board,status:board===company?'saved':'unreadable',store:board}
}
function gateway(overrides={}){
  const kept=[],calls=[]
  const run=createGateway({clock:()=>Date.parse('2026-03-19T13:42:11.029Z'),classify,
    store:async row=>kept.push(row),serves:()=>true,
    cloud:async (op,row)=>{
      calls.push({op,row})
      if(op==='progress')return {state:'ready',...proof}
      return {ok:true}
    },...overrides})
  const send=(data,channel='web',path=form,extra={})=>run(new Request('https://host.example'+path,{
    method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(data),...extra}),channel)
  return {calls,kept,send}
}

test('store before acknowledgment, one immutable address, independent web and CLI tickets',async()=>{
  const {calls,kept,send}=gateway()
  const r=await send({boards:[company+'/100?private=hidden',company,site+'#secret',
    'https://known.example','https://blocked.example']},'cli')
  assert.equal(r.status,200)
  assert.equal(r.headers.get('cache-control'),'private, no-store')
  const {results,...counts}=await r.json()
  assert.deepEqual(counts,{saved:2,known:1,unreadable:1,not_accepted:1})
  assert.deepEqual(kept,[{url:company,status:'saved',first_added:'2026-03-19T13:00:00.000Z'},
    {url:site,status:'unreadable',first_added:'2026-03-19T13:00:00.000Z'}])
  assert.equal(calls.length,3)
  for(const [i,row] of results.slice(0,3).entries()){
    const {ticket,host,state}=row.progress
    assert.match(ticket,/^[\w-]{32}$/)
    assert.equal(state,i===2?'review':'queued')
    assert.equal(host,new URL(row.board).hostname)
    assert.deepEqual(calls[i],{op:'receive',row:{ref:digest(row.board),digest:digest(ticket),channel:'cli',...i===2&&{review:true}}})
  }
  assert.notEqual(results[0].progress.ticket,results[1].progress.ticket)
  assert.ok(!JSON.stringify({results,calls,kept}).match(/hidden|secret/))
  const {ticket}=results[0].progress
  const ack=await send({ticket},'web',progress)
  assert.deepEqual(await ack.json(),{progress:{ticket,state:'ready',...proof}})
  assert.deepEqual(calls.at(-1),{op:'progress',row:{digest:digest(ticket)}})
  const another=(await (await send({boards:[company]})).json()).results[0].progress.ticket
  assert.notEqual(another,ticket)
  assert.equal(calls.at(-1).row.channel,'web')
})

test('inbox outage never creates phantom work, receipt outage still preserves the URL',async()=>{
  const {send,calls}=gateway({store:async()=>{throw Error('private-path')}})
  const r=await send({boards:[company]})
  assert.equal(r.status,503)
  assert.doesNotMatch(await r.text(),/private-path/)
  assert.equal(calls.length,0)
  const g=gateway({cloud:()=>{throw Error('not in output')}})
  const accepted=await g.send({boards:[site]})
  assert.deepEqual((await accepted.json()).results,[{board:site,status:'unreadable'}])
  assert.equal(g.kept.length,1)
  assert.equal((await g.send({ticket:'x'.repeat(32)},'web',progress)).status,503)
})

test('a later cut, missing receipt and untrusted fields cannot return a stale ready result',async()=>{
  const ticket='a'.repeat(32)
  const poll=({serves=()=>true,cloud}={})=>gateway({serves,...cloud&&{cloud}}).send({ticket},'web',progress)
  assert.deepEqual(await (await poll({serves:()=>false})).json(),{progress:{ticket,state:'publishing'}})
  assert.deepEqual(await (await poll({cloud:()=>({state:'review',path:'/private'})})).json(),{progress:{ticket,state:'review'}})
  assert.equal((await poll({cloud:()=>({state:'ready',...proof,internal:'hidden'})})).status,503)
  assert.equal((await poll({cloud:()=>{throw new ServiceFailure(404)}})).status,404)
})

test('rejects invalid batches before storage, rejects stray fields and URL capabilities',async()=>{
  const {send,calls,kept}=gateway()
  for(const [body,channel,path] of [
    [{boards:[company,'https://me:password@example.org']}],[{boards:[site],user:1}],
    [{boards:[site,'https://example.org/login/123']}],[{boards:[]}],[{boards:[site]},'catalog'],
    [{boards:[site]},'web',form+'?extra=1'],[{ticket:'x'.repeat(32),retry:true},'web',progress],
    [{ticket:'a'.repeat(31)},'web',progress],[{ticket:'x'.repeat(300)},'web',progress],
    [{boards:Array(26).fill(site)}],[{boards:['x'.repeat(66000)]}]
  ])assert.ok((await send(body,channel,path)).status>=400)
  assert.deepEqual([calls.length,kept.length],[0,0])
})

test('private Blob requires a successful put or an existing matching object',async()=>{
  const record={url:site,status:'unreadable',first_added:'2026-03-19T13:00:00.000Z'}
  let exists=false
  const seen=[]
  const sdk={
    put:(path,bytes,opts)=>{seen.push({path,bytes,opts});throw Error('conflict')},
    head:async(path,{token})=>{assert.equal(token,'test');return exists?{pathname:path,size:120}:null}
  }
  assert.throws(()=>previewInbox(sdk,''))
  const store=previewInbox(sdk,'test')
  await assert.rejects(store(record),/Inbox unavailable/)
  exists=true
  await store(record)
  assert.deepEqual(seen[1],{path:'company-intake-preview/'+digest(site)+'.json',bytes:JSON.stringify(record),
    opts:{token:'test',access:'private',contentType:'application/json',allowOverwrite:false,addRandomSuffix:false}})
})

test('bridge does not follow redirects, forward upstream errors or confuse roles',async()=>{
  const config={origin:'https://worker.example',secret:'a'.repeat(64),role:'form'}
  const calls=[]
  const form=bridgeClient({...config,request:async(url,options)=>{
    calls.push({url,options})
    return Response.json({details:'private'},{status:409})
  }})
  await assert.rejects(form('inspect'),/Unsupported/)
  await assert.rejects(form('receive',{}),e=>e.status===409&&!e.message.includes('private'))
  assert.equal(calls[0].url,config.origin+'/v1/receive')
  assert.equal(calls[0].options.redirect,'error')
  assert.throws(()=>bridgeClient({...config,origin:'http://example.org'}))
  const studio=bridgeClient({...config,role:'studio',request:()=>{throw Error('private')}})
  await assert.rejects(studio('receive'),/Unsupported/)
  await assert.rejects(studio('pending'),e=>e.status===503&&!e.message.includes('private'))
})

test('only an already visible edition can promote an unrecognized link to its verified jobs',async()=>{
  const ready={ok:true,progress:{state:'ready',...proof}}
  const {send}=gateway({cloud:()=>ready})
  const response=await (await send({boards:[site]})).json()
  assert.equal(response.saved,1)
  assert.equal(response.unreadable,0)
  assert.equal(response.results[0].progress.matches,2)
  assert.equal(response.results[0].progress.host,'example.org')
  const stale=gateway({cloud:()=>ready,serves:()=>false})
  const result=await (await stale.send({boards:[site]})).json()
  assert.equal(result.results[0].progress.state,'publishing')
  assert.equal(result.results[0].progress.matches,undefined)
})
