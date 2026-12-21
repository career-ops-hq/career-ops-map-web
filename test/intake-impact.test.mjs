import {test} from 'node:test'
import assert from 'node:assert/strict'
import {Readable} from 'node:stream'
import {mkdtempSync,rmSync,mkdirSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {openInbox} from '../intake/store.mjs'
import {intakeImpact} from '../intake/impact.mjs'
import {companyRoutes} from '../intake/http.mjs'
import {sha} from '../catalog-source.mjs'

const site='https://map.test'
function fixture(t){
  const dir=mkdtempSync(join(tmpdir(),'map-company-impact-'))
  let time=1000
  const store=openInbox(dir,{now:()=>time})
  t.after(()=>{store.close();rmSync(dir,{recursive:true,force:true})})
  return {dir,store,advance:n=>time+=n}
}

test('counter endpoint rejects arbitrary dimensions and honors both privacy signals',async t=>{
  const {dir,store}=fixture(t)
  const serve=count=>companyRoutes({count},{site,client:()=>1})
  const disabled=serve(null),enabled=serve(store.count)
  const event='added_job_open'
  async function send(body,extra={},handler=enabled){
    const req=Readable.from([JSON.stringify(body)])
    Object.assign(req,{method:'POST',url:'/map/intake/impact',
      headers:{'content-type':'application/json',origin:site,'sec-fetch-site':'same-origin',...extra}})
    const res={headers:{},setHeader(k,v){this.headers[k]=v},writeHead(s){this.status=s},end(){}}
    await handler(req,res)
    assert.equal(res.headers['Cache-Control'],'private, no-store')
    return res.status
  }
  assert.equal(await send({event},{},disabled),404)
  assert.equal(await send({event},{origin:'https://other.test'}),403)
  for(const payload of [{event,url:'https://private.example'},{event,ticket:'x'.repeat(32)},
    {event:'company:other'},{event:[event]},{event:'__proto__'},{}])assert.equal(await send(payload),400)
  for(const headers of [{dnt:'1'},{'sec-gpc':'1'},{dnt:'0, 1, 0'}])assert.equal(await send({event},headers),200)
  assert.throws(()=>store.count('not-an-event'))
  for(let n=0;n<4;n++)assert.equal(await send({event}),200)
  assert.equal(intakeImpact(dir).observedActions[event],'<5')
  assert.equal(await send({event}),200)
  assert.equal(intakeImpact(dir).observedActions[event],5)
})

test('verified additions, unique inbox links, observed actions and spending remain separate',t=>{
  const {dir,store,advance}=fixture(t)
  const id='a'.repeat(24),base='b'.repeat(24)
  const url='https://company.example/',board='https://jobs.ashbyhq.com/Company'
  const brandKey='board:'+sha(board)
  const root=join(dir,'editions',id)
  mkdirSync(root,{recursive:true})
  const evidence={format:'supplement-v1',base,sources:[{url:board,brandKey,n:8}]}
  writeFileSync(join(dir,'trial.json'),JSON.stringify({id,base}))
  writeFileSync(join(root,'manifest.json'),JSON.stringify({id,intake:evidence}))
  const r=store.submit(url,'v1')
  assert.equal(store.submit(url,'v1').ticket,r.ticket)
  store.step(store.take(),'indexing',{careers:board,foundJobs:8})
  assert.equal(intakeImpact(dir).confirmation.medianMs,null)
  advance(211000)
  store.step(store.take(),'ready',{added:true,imported:brandKey,careers:board,matches:8})
  store.submit('https://review.example/','v2')
  store.step(store.take(),'review',{reason:'no-board'})
  store.reserveKit('company.example',2)
  store.reserve('second.example',1)
  const totals=intakeImpact(dir)
  assert.deepEqual(totals.active,{companies:1,postings:8})
  assert.deepEqual(totals.confirmation,{observations:1,medianMs:211000})
  assert.equal(totals.links.distinct,2)
  assert.equal(totals.links.review,1)
  assert.equal(totals.links.ready,1)
  assert.deepEqual(totals.reservations,{kits:1,logos:1,maximumCredits:7})
  assert.equal(totals.observedActions.link_published,'<5')
  const text=JSON.stringify(totals)
  for(const raw of [r.ticket,'review.example','company.example',brandKey,board,id,'no-board'])assert(!text.includes(raw))
})
