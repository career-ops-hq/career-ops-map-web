import {after,before,test} from 'node:test'
import assert from 'node:assert/strict'
import {registerHooks} from 'node:module'
import {withRetention} from '../intake/retained.mjs'

// Keep the real Map policy boundary, with an in-memory registry and stop list.
const root='/synthetic',consumer=new URL('../intake/consumer.mjs?retained',import.meta.url).href
let hooks,recheckPolicy
before(async()=>{
  const fixtures=new Set(['node:fs/promises','file:///synthetic/catalog/read-list.mjs',
    'file:///synthetic/catalog/registry-seed/gate.mjs'])
  hooks=registerHooks({resolve(name,context,next){
    if(context.parentURL===consumer&&fixtures.has(name))return {url:import.meta.url,shortCircuit:true}
    return next(name,context)
  }})
  recheckPolicy=(await import(consumer)).recheckPolicy
})
after(()=>hooks.deregister())

export const readFile=async()=>'[{"kind":"employer","domain":"withdrawn.example"}]'
export const checkStopList=()=>[]
export const leftByOwner=(_,owner,rules)=>rules.some(rule=>rule.domain===owner.board_website)
export const buildReadList=({rows,readSystems})=>rows.filter(r=>readSystems.includes(r.ats)).map(r=>({key:r.board}))

function reading(key,n=1){
  return {key,url:'https://apply.workable.com/'+key,profile:{name:key},
    cards:Array.from({length:n},()=>({source:{ats:'workable',board:key}}))}
}
const old=reading('previous',2),fresh=reading('fresh'),other=reading('other')
const rows=[old,fresh,other]
const part={manifest:{intake:{sources:rows.map(({key,url})=>({key,url,domain:key+'.example'}))}}}
const verify=(policy,input=rows,layer=part,signal)=>recheckPolicy(root,input,layer,policy,signal)
const review=/^Error: A source now requires registry review$/
const decision=url=>({url,identity:'tenant:'+url,status:url===fresh.url?'candidate':'registered'})
function policy(overrides={}){
  return Object.freeze({
    snapshot:{},assertCurrent(){},status:url=>decision(url).status,
    audit:async urls=>({boards:urls.map(decision).reverse(),review:0,duplicates:0}),
    async requireCandidates(items){
      if(items.some(row=>row.url!==fresh.url))throw Error('Candidate required')
    },...overrides
  })
}

test('only sealed projection checks can use a prior publication',async()=>{
  const strict=policy(),audits=[],admissions=[],calls=[]
  const base=policy({
    audit(urls,signal){audits.push({urls,signal});return strict.audit(urls)},
    requireCandidates(items,signal){admissions.push({items,signal});return strict.requireCandidates(items)}
  })
  assert.equal(withRetention(base),base)
  assert.throws(()=>withRetention(base,true),TypeError)
  const wrapped=withRetention(base,async input=>{calls.push(input);return true})
  for(const key of ['snapshot','status','audit','assertCurrent','requireCandidates'])assert.equal(wrapped[key],base[key])
  await assert.rejects(verify(base),/Candidate required/)
  await assert.rejects(wrapped.requireCandidates([old]),/Candidate required/)
  await assert.rejects(verify(wrapped,rows,{manifest:{intake:{...part.manifest.intake,replaces:'previous'}}}),/Candidate required/)
  await verify(wrapped,[fresh])
  assert.equal(calls.length,0)
  audits.length=admissions.length=0
  const {signal}=new AbortController()
  await verify(wrapped,rows,part,signal)
  assert.deepEqual(audits,[{urls:rows.map(r=>r.url),signal}])
  assert.deepEqual(admissions,[{items:[fresh],signal}])
  assert.equal(calls.length,1)
  const [call]=calls
  assert.equal(call.eligibility,base)
  assert.equal(call.part,part)
  assert.equal(call.signal,signal)
  assert.deepEqual(call.registered,[old,other].map(row=>({row,identity:decision(row.url).identity})))
  assert.equal(call.registered[0].row,old)
  await verify(wrapped,[old])
  assert.equal(calls.length,2)
  assert.equal(admissions.length,1)
})

test('the full audit must match each input once and every candidate must still pass',async()=>{
  let calls=0
  const retain=base=>withRetention(base,()=>{calls++;return true})
  for(const status of ['stopped','retired','review','unknown',undefined]){
    const audit=async urls=>({boards:urls.map(url=>({...decision(url),status})),duplicates:0,review:0})
    await assert.rejects(verify(retain(policy({audit}))),review)
  }
  const [a,b,c]=rows.map(r=>decision(r.url))
  for(const patch of [{review:1},{duplicates:1},{boards:[a,b]},{boards:[a,b,c,a]},
    {boards:[a,a,c]},{boards:[a,b,{...c,url:'another'}]},{boards:[a,b,{...c,identity:b.identity}]},
    {boards:[a,b,{...c,identity:' '}]},{boards:[a,b,null]}]){
    const audit=async()=>({boards:[a,b,c],duplicates:0,review:0,...patch})
    await assert.rejects(verify(retain(policy({audit}))),review)
  }
  await assert.rejects(verify(retain(policy()),[old,old]),review)
  await assert.rejects(verify(retain(policy()),[]),review)
  await assert.rejects(verify(retain(policy()),[old,{...fresh,key:old.key}]),review)
  await assert.rejects(verify(retain(policy({requireCandidates:()=>false}))),review)
  assert.equal(calls,0)
})

test('retention cannot override owner, system, source or empty-board checks',async()=>{
  const wrapped=withRetention(policy(),()=>true)
  const withdrawn=structuredClone(part)
  withdrawn.manifest.intake.sources[0].domain='withdrawn.example'
  await assert.rejects(verify(wrapped,rows,withdrawn),review)
  for(const source of [{ats:'other',board:old.key},{ats:'workable',board:'different'}])
    await assert.rejects(verify(wrapped,[{...old,cards:[{source}]}]),review)
  await assert.rejects(verify(wrapped,[{...old,cards:[]}]),/empty board/)
})

test('only literal true succeeds and private failures never escape',async()=>{
  const fail=()=>{throw Error('Private fixture')}
  for(const value of [false,null,undefined,1,'true',{},[true]])
    await assert.rejects(verify(withRetention(policy(),async()=>value)),review)
  for(const key of ['audit','requireCandidates','assertCurrent'])
    await assert.rejects(verify(withRetention(policy({[key]:fail}),()=>true)),review)
  await assert.rejects(verify(withRetention(policy(),fail)),review)
})

test('a stale pin or cancellation before, during or after the audit stops the check',async()=>{
  for(const stage of ['start','audit','candidate','proof'])for(const abort of [true,false]){
    const controller=new AbortController()
    let current=true,proofs=0
    const change=at=>{
      if(at!==stage)return
      if(abort)controller.abort(Error('Private fixture'))
      else current=false
    }
    const base=policy({assertCurrent:()=>current,
      async audit(urls){change('audit');return policy().audit(urls)},
      async requireCandidates(){change('candidate')}})
    const wrapped=withRetention(base,async()=>{proofs++;change('proof');return true})
    change('start')
    await assert.rejects(verify(wrapped,rows,part,controller.signal),abort?{name:'AbortError'}:review)
    assert.equal(proofs,stage==='proof'?1:0)
  }
})
