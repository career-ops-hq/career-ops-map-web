import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,mkdirSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {dirname,join} from 'node:path'
import {pathToFileURL} from 'node:url'
import {boardProposals} from '../intake/board-proposals.mjs'

const us='https://jobs.lever.co/studio',eu='https://jobs.eu.lever.co/studio'
const comma='https://careers.example.org/alpha,beta'
const unknown='https://pending.example.org/careers'
const paths={
  loadAggregatorDomains:'catalog/registry-seed/vendor/career-ops/seeds/employers-validate.mjs',
  readAddress:'intake/address.mjs',
  importCandidates:'catalog/registry-seed/candidates.mjs',
  identityOf:'catalog/registry-seed/identity.mjs'
}

// Each checkout has its own ESM state. Exercise the real path resolution
// without a registry installation, module interception or global settings.
async function fixture(t){
  const registryRoot=mkdtempSync(join(tmpdir(),'board proposals #'))
  t.after(()=>rmSync(registryRoot,{recursive:true,force:true}))
  const state=join(registryRoot,'fixture.mjs')
  writeFileSync(state,'export const api={}')
  const target=pathToFileURL(state)
  const {api}=await import(target)
  for(const [name,path] of Object.entries(paths)){
    const file=join(registryRoot,path)
    mkdirSync(dirname(file),{recursive:true})
    writeFileSync(file,'import {api} from '+JSON.stringify(target.href)+'\n'+
      'export const '+name+'=(...args)=>api.'+name+'(...args)')
  }
  const identities=new Map([[us,'system\nus\nstudio'],[eu,'system\neu\nstudio'],[comma,'Z:opaque']])
  const calls={domains:0,read:0,csv:0,identity:0}
  Object.assign(api,{
    loadAggregatorDomains(){
      calls.domains++
      return new Set(['aggregator.example.org'])
    },
    readAddress(url,domains){
      calls.read++
      assert.deepEqual(domains,['aggregator.example.org'])
      domains.pop()
      if(!identities.has(url))return {ok:false,reason:'unknown'}
      return {ok:true,coords:{tenant:'opaque'},url,identity:identities.get(url)}
    },
    importCandidates(csv){
      calls.csv++
      const field=/^url\n"((?:[^"\r\n]|"")*)"\n$/.exec(csv)
      assert.ok(field,'Expected a header and one quoted CSV field')
      return {candidates:[{page:field[1].replaceAll('""','"'),extra:'catalog only'}],rejected:[]}
    },
    identityOf(row){
      calls.identity++
      return identities.get(row.page)
    }
  })
  const run=(urls,signal)=>boardProposals({registryRoot,urls,signal})
  return {api,calls,identities,registryRoot,run}
}

const reviewed=review=>({boards:[],duplicates:0,review})
const failed=error=>{
  assert.equal(error.message,'Unable to verify board proposals')
  assert.equal(error.cause,undefined)
  return true
}

test('opaque identities keep regions distinct, order stable and duplicates out of the CSV importer',async t=>{
  const {run,calls}=await fixture(t)
  const input=Object.freeze([us,unknown,comma,us,eu,unknown,eu,us])
  const expected={boards:[
    {identity:'Z:opaque',url:comma},{identity:'system\neu\nstudio',url:eu},{identity:'system\nus\nstudio',url:us}
  ],duplicates:3,review:2}
  assert.deepEqual(await run(input),expected)
  assert.deepEqual(calls,{domains:1,read:4,csv:3,identity:3})
  assert.deepEqual(await run(input.toReversed()),expected)
})

test('every occurrence in a collision stays in review even after a third spelling',async t=>{
  const {run,identities,calls}=await fixture(t)
  const alias='https://jobs.lever.co/alias',third='https://jobs.lever.co/third'
  for(const url of [alias,third])identities.set(url,identities.get(us))
  const input=[us,us,alias,alias,eu,third,us,eu]
  const expected={boards:[{identity:identities.get(eu),url:eu}],duplicates:1,review:6}
  assert.deepEqual(await run(input),expected)
  assert.deepEqual(calls,{domains:1,read:4,csv:4,identity:4})
  assert.deepEqual(await run(input.toReversed()),expected)
})

test('a disputed canonical claim cannot leave another URL with the same identity approved',async t=>{
  const {run,identities,api}=await fixture(t)
  const alias='https://jobs.lever.co/alias'
  identities.set(alias,identities.get(us))
  const parse=api.importCandidates
  for(const candidate of [null,{page:eu}]){
    api.importCandidates=csv=>{
      const row=parse(csv)
      if(row.candidates[0].page!==alias)return row
      return candidate?{candidates:[candidate],rejected:[]}:{candidates:[],rejected:['conflict']}
    }
    const input=[us,us,alias,comma,eu]
    const boards=[{identity:identities.get(comma),url:comma}]
    if(!candidate)boards.push({identity:identities.get(eu),url:eu})
    for(const urls of [input,input.toReversed()])
      assert.deepEqual(await run(urls),{boards,duplicates:0,review:urls.length-boards.length})
  }
})

test('never converts a posting, free text, credentials, query or cleaned address into a proposal',async t=>{
  const {run,api,calls}=await fixture(t)
  const invalid=['','free text',us+' ',us+'\n',us+'\n'+eu,' '+us,us+'/role-1',us+'/../studio',
    us+'?private',us+'#private',us+'?',us+'#',us+'/',us.replace('https:','http:'),
    us.replace('jobs.','user:pass@jobs.'),us.replace('.co/','.co:443/')]
  assert.deepEqual(await run(invalid),reviewed(invalid.length))
  assert.equal(calls.csv,0)
  api.readAddress=()=>({ok:true,coords:{},identity:'opaque',url:us})
  assert.deepEqual(await run([eu,eu]),reviewed(2))
  assert.equal(calls.csv,0)
})

test('catalog disagreement, rejection or ambiguity never supplies a fallback identity',async t=>{
  const {api,run}=await fixture(t)
  for(const candidates of [[],[{page:eu}],[{page:us},{page:us}]]){
    api.importCandidates=()=>({candidates,rejected:[]})
    assert.deepEqual(await run([us,us]),reviewed(2))
  }
  api.importCandidates=()=>({candidates:[{page:us}],rejected:['private reason']})
  assert.deepEqual(await run([us]),reviewed(1))
})

test('the entire collection is validated before reading any URL, including holes and the 5000 entry limit',async t=>{
  const {run,calls}=await fixture(t)
  const invalid={name:'TypeError',message:'Invalid board proposal input'}
  const unreadable=Object.defineProperty([us],0,{get(){throw Error('private reason')}})
  for(const input of [null,undefined,us,{},new Set([us]),[us,null],[us,{}],[us,42],new Array(2),unreadable,Array(5001).fill(us)])
    await assert.rejects(run(input),invalid)
  await assert.rejects(boardProposals({registryRoot:'',urls:[]}),invalid)
  await assert.rejects(run([us],{}),invalid)
  assert.equal(calls.domains,0)
  assert.deepEqual(await run([]),reviewed(0))
  const result=await run(Array(5000).fill(us))
  assert.deepEqual(result,{boards:[{identity:'system\nus\nstudio',url:us}],duplicates:4999,review:0})
  assert.equal(calls.read,1)
  assert.equal(calls.csv,1)
})

test('cancellation before loading, during a batch and on the last candidate never returns partial results',async t=>{
  const {api,calls,run}=await fixture(t)
  const cancelled={name:'AbortError',message:'Board proposal check cancelled'}
  await assert.rejects(run([us],AbortSignal.abort(new Error('private reason'))),cancelled)
  assert.equal(calls.domains,0)
  const controller=new AbortController()
  const read=api.readAddress
  api.readAddress=(...args)=>{
    if(!calls.read)setImmediate(()=>controller.abort())
    return read(...args)
  }
  const batch=Array.from({length:500},(_,i)=>'https://careers.example.org/tenant-'+i)
  await assert.rejects(run(batch,controller.signal),cancelled)
  assert.ok(calls.read>0&&calls.read<batch.length)
  const last=new AbortController(),identity=api.identityOf
  api.identityOf=row=>{last.abort('private reason');return identity(row)}
  await assert.rejects(run([eu],last.signal),cancelled)
})

test('invalid synchronous contracts fail the batch instead of counting missing evidence as review',async t=>{
  const {api,run}=await fixture(t)
  for(const [name,values] of [
    ['loadAggregatorDomains',[[],new Set([null])]],
    ['readAddress',[null,{ok:false},{ok:true,url:us,identity:'id'},{ok:true,coords:{},url:us,identity:1}]],
    ['importCandidates',[{},null,{candidates:[]},{candidates:[null],rejected:[]}]],
    ['identityOf',['',null,{},Promise.resolve('id')]]
  ]){
    const original=api[name]
    for(const value of values){
      api[name]=()=>value
      await assert.rejects(run([us]),failed)
    }
    api[name]=original
  }
})

test('reader and importer errors after a match discard the batch without exposing private diagnostics',async t=>{
  const {api,run,registryRoot}=await fixture(t)
  for(const name of ['readAddress','importCandidates','identityOf']){
    const original=api[name]
    let calls=0
    api[name]=(...args)=>{
      if(++calls===2)throw Error(registryRoot+' '+eu)
      return original(...args)
    }
    await assert.rejects(run([us,eu]),failed)
    assert.equal(calls,2)
    api[name]=original
  }
  api.importCandidates=()=>Promise.reject(Error('private asynchronous diagnostic'))
  await assert.rejects(run([us]),failed)
})

test('missing files and incompatible exports fail even when there are no accepted addresses',async t=>{
  for(const body of [null,'export const identityOf=42','export async function identityOf(){}']){
    const {registryRoot,run}=await fixture(t)
    const path=join(registryRoot,paths.identityOf)
    if(body===null)rmSync(path)
    else writeFileSync(path,body)
    await assert.rejects(run([unknown]),failed)
  }
})
