import {after,beforeEach,test} from 'node:test'
import assert from 'node:assert/strict'
import {registerHooks} from 'node:module'
import {join} from 'node:path'
import {fileURLToPath,pathToFileURL} from 'node:url'
import {prepareRegistryReview} from '../intake/registry-review.mjs'

// Keep Map's proposal filter intact. Resolve only the registry entry points
// below to in-memory examples, independent of any installed checkout.
const registryRoot=join(fileURLToPath(new URL('../',import.meta.url)),'.qa','review fixture #')
const paths=new Set([
  'intake/address.mjs','catalog/read-list.mjs','catalog/registry-seed/candidates.mjs',
  'catalog/registry-seed/identity.mjs',
  'catalog/registry-seed/vendor/career-ops/seeds/employers-validate.mjs',
  'catalog/registry-seed/vendor/career-ops/seeds/employers-inbox.mjs'
].map(path=>pathToFileURL(join(registryRoot,path)).href))
const parents=new Set(['registry-review','board-proposals'].map(name=>new URL('../intake/'+name+'.mjs',import.meta.url).href))
const hooks=registerHooks({resolve(name,context,next){
  if(parents.has(context.parentURL)&&paths.has(name))return {url:import.meta.url,shortCircuit:true}
  return next(name,context)
}})
after(()=>hooks.deregister())

const day='2024-02-29'
const submit=(boards,options={})=>prepareRegistryReview({registryRoot,boards,day,...options})
const result=(accepted=[],review=[])=>({files:[],accepted,review})
const us={key:'board\nlever\nus\norchidsynthetic',url:'https://jobs.lever.co/OrchidSynthetic'}
const eu={key:'board\nlever\neu\norchidsynthetic',url:'https://jobs.eu.lever.co/OrchidSynthetic'}
const ash={key:'board\nashby\n\norchidsynthetic',url:'https://jobs.ashbyhq.com/OrchidSynthetic'}
const other={key:'board\nashby\n\nother',url:'https://jobs.ashbyhq.com/Other'}
const com={key:'board\npersonio\ncom\norchidsynthetic',url:'https://orchidsynthetic.jobs.personio.com'}
let catalog,calls,adjust,resolveKey
beforeEach(()=>{
  catalog=new Map([
    [us.url,{ats:'lever',region:'us',board:'OrchidSynthetic'}],
    [eu.url,{ats:'lever',region:'eu',board:'OrchidSynthetic'}],
    [ash.url,{ats:'ashby',board:'OrchidSynthetic'}],
    [other.url,{ats:'ashby',board:'Other'}],
    [com.url,{ats:'personio',region:'com',board:'orchidsynthetic'}]
  ])
  calls=[]
  adjust=batch=>batch
  resolveKey=({ats,region,board})=>region==='com'?null:['board',ats,region??'',board.toLowerCase()].join('\n')
})

export const loadAggregatorDomains=()=>new Set(['aggregator.example'])
export function readAddress(url,domains){
  assert.deepEqual(domains,['aggregator.example'])
  const coords=catalog.get(url)
  return coords?{ok:true,url,coords,identity:url.toLowerCase()}:{ok:false,reason:'unknown'}
}
export function inboxCareersUrl({ats,region,board}){
  for(const [url,c] of catalog)if(ats===c.ats&&region===c.region&&board===c.board)return url
  return null
}
export const identityOf=row=>inboxCareersUrl(row).toLowerCase()
export function registryBoardKey(row){
  assert.equal(row.careers_url,inboxCareersUrl(row))
  return resolveKey(row)
}
export function importCandidates(csv){
  const lines=csv.split('\n')
  assert.equal(lines.shift(),'url')
  assert.equal(lines.pop(),'')
  const urls=lines.map(line=>JSON.parse(line))
  calls.push(urls)
  const candidates=urls.map(url=>({...catalog.get(url),name:'Derived name'})).reverse()
  return adjust({candidates,rejected:[]})
}

test('a joint import keeps both regional keys and exact case, but cannot certify a seed',async()=>{
  const rows=Object.freeze([Object.freeze({...us,origin:'unverified'}),eu,ash])
  const expected=result([ash,eu,us])
  assert.deepEqual(await submit(rows),expected)
  assert.deepEqual(calls.at(-1),[ash.url,eu.url,us.url])
  assert.deepEqual(calls.slice(0,-1).flat().sort(),[ash.url,eu.url,us.url].sort())
  assert.deepEqual(await submit([...rows].reverse()),expected)
  assert.deepEqual(await submit([], {registryRoot:'unused'}),result())
})

test('a wrong ATS, tenant, case in the key or region never replaces the claimed key',async()=>{
  for(const key of [eu.key,ash.key,'board\nlever\nus\nother','board\nlever\nus\nOrchidSynthetic']){
    assert.deepEqual(await submit([{key,url:us.url}]),result([],[key]))
  }
  assert.deepEqual(await submit([us,com]),result([us],[com.key]))
})

test('neither a URL shared between keys nor a key shared between URLs has a winner',async()=>{
  for(const [rows,review] of [
    [[us,us],[us.key]],
    [[us,{...us,url:eu.url}],[us.key]],
    [[us,{...eu,url:us.url}],[eu.key,us.key]],
    [[us,{...us,url:eu.url},eu],[eu.key,us.key]]
  ]){
    const expected=result([other],review)
    assert.deepEqual(await submit([...rows,other]),expected)
    assert.deepEqual(await submit([other,...rows.reverse()]),expected)
  }
})

test('two case variants of one registry identity block each other before the joint import',async()=>{
  const alias={key:'board\nashby\n\nOrchidSynthetic',url:ash.url.toLowerCase()}
  catalog.set(alias.url,{ats:'ashby',board:'orchidsynthetic'})
  assert.deepEqual(await submit([alias,ash,us]),result([us],[alias.key,ash.key]))
})

test('every permutation accounts for each key exactly once despite a late conflict',async()=>{
  const rows=[ash,eu,us,other,com,{key:other.key,url:us.url}]
  const expected=result([ash,eu],[other.key,us.key,com.key])
  let checked=0
  async function permute(i){
    if(i===rows.length){
      assert.deepEqual(await submit(rows),expected)
      checked++
      return
    }
    for(let j=i;j<rows.length;j++){
      ;[rows[i],rows[j]]=[rows[j],rows[i]]
      await permute(i+1)
      ;[rows[i],rows[j]]=[rows[j],rows[i]]
    }
  }
  await permute(0)
  assert.equal(checked,720)
})

test('unsafe links, missing boards and posting URLs go to review without disclosing them',async()=>{
  for(const url of ['',us.url+'?private=1',us.url+'#fragment',us.url+'/123',us.url+'\n"secret"',
    'https://name:password@jobs.lever.co/OrchidSynthetic','http://jobs.lever.co/OrchidSynthetic',
    'https://jobs.lever.co:443/OrchidSynthetic','https://unrecognized.example/board']){
    assert.deepEqual(await submit([ash,{key:us.key,url}]),result([ash],[us.key]))
  }
  assert(calls.every(urls=>urls.every(url=>url===ash.url)))
})

test('a partial import or different spelling retains the affected key for review',async()=>{
  adjust=batch=>{
    if(batch.candidates.length>1){
      batch.candidates.shift()
      batch.rejected.push({reason:'private diagnostic'})
    }
    return batch
  }
  assert.deepEqual(await submit([us,ash]),result([ash],[us.key]))
  const alias={board:'orchidsynthetic',ats:'ashby'}
  catalog.set(ash.url.toLowerCase(),alias)
  adjust=batch=>{
    if(batch.candidates.length>1)batch.candidates[1]=alias
    return batch
  }
  assert.deepEqual(await submit([us,ash]),result([us],[ash.key]))
})

test('all 30 distinct keys round-trip, while the limit applies before any deduplication',async()=>{
  const rows=Array.from({length:30},(_,i)=>{
    const board='Synthetic'+String(i).padStart(2,'0')
    const url='https://jobs.ashbyhq.com/'+board
    catalog.set(url,{ats:'ashby',board})
    return {key:'board\nashby\n\n'+board.toLowerCase(),url}
  })
  await assert.rejects(submit([...rows,rows[0]]),TypeError)
  assert.deepEqual(calls,[])
  assert.deepEqual(await submit([...rows].reverse()),result(rows))
  assert.equal(calls.at(-1).length,30)
})

test('an all-review batch returns its keys explicitly, with no artifacts',async()=>{
  adjust=()=>({candidates:[],rejected:[{reason:'sensitive'}]})
  assert.deepEqual(await submit([us,ash]),result([],[ash.key,us.key]))
  assert.equal(calls.length,2)
})

test('input is captured once before the registry modules load',async()=>{
  const rows=[{...us}]
  const pending=submit(rows)
  rows[0].key=ash.key
  rows[0].url=ash.url
  rows.push(eu)
  assert.deepEqual(await pending,result([us]))
})

const invalid={name:'TypeError',message:'Invalid registry review input'}
const failure={name:'Error',message:'Unable to prepare registry review'}
const abort={name:'AbortError',message:'Registry review cancelled'}

test('only real calendar days, dense arrays and complete board keys are accepted',async()=>{
  for(const day of ['2025-02-29','2024-02-30','2026-04-31','2026-13-01','2026-1-01',
    '2026-01-01T00:00:00Z','2026-01-01\n','private',0,undefined])
    await assert.rejects(submit([us],{day}),invalid)
  for(const key of ['','portal\nlever','board\\nlever\\nus\\ntest','board\na\nb','board\na\n\n',
    'board\nats\n\nprivate name','board\nats\n\n\ud800','board\nats\n\n'+('a'.repeat(1025)),null])
    await assert.rejects(submit([{...us,key}]),invalid)
  for(const boards of [null,{},new Array(1),[null],['private'],[{}],[{key:us.key}],[Object.create(us)]])
    await assert.rejects(submit(boards),invalid)
  for(const options of [{signal:{}},{registryRoot:' '},{registryRoot:null}])
    await assert.rejects(submit([us],options),invalid)
  await assert.rejects(prepareRegistryReview(),invalid)
  assert.deepEqual(calls,[])
})

test('no property getter supplies a board or suppresses an abort signal',async()=>{
  let touched=false
  const hidden=()=>{touched=true;throw Error('private')}
  await assert.rejects(submit([Object.defineProperty({...us},'url',{get:hidden})]),invalid)
  await assert.rejects(prepareRegistryReview(Object.defineProperty({registryRoot,boards:[us],day},
    'signal',{get:hidden})),invalid)
  assert.equal(touched,false)
  assert.deepEqual(calls,[])
})

test('cancellation before loading, during proposal checks or during key verification is sanitized',async()=>{
  const reason=Error('private abort')
  await assert.rejects(submit([ash],{signal:AbortSignal.abort(reason)}),abort)
  assert.deepEqual(calls,[])
  const first=new AbortController(),last=new AbortController()
  adjust=batch=>{first.abort(reason);return batch}
  await assert.rejects(submit([us],{signal:first.signal}),abort)
  adjust=batch=>batch
  resolveKey=()=>{last.abort(reason);return us.key}
  await assert.rejects(submit([us],{signal:last.signal}),abort)
})

test('incompatible responses, private paths and importer diagnostics never escape',async()=>{
  await assert.rejects(submit([us],{registryRoot:join(registryRoot,'private')}),failure)
  adjust=()=>{throw Error('private importer details')}
  await assert.rejects(submit([us]),failure)
  adjust=batch=>batch.candidates.length===1?batch:{candidates:[],rejected:[]}
  await assert.rejects(submit([ash,us]),failure)
  adjust=batch=>batch
  resolveKey=async()=>{throw Error('private key details')}
  await assert.rejects(submit([eu]),failure)
})

test('an unreadable cancellation object cannot leak its diagnostics from an error handler',async()=>{
  const signal=new Proxy(new AbortController().signal,{get(){throw Error('private cancellation details')}})
  await assert.rejects(submit([us],{signal}),failure)
})
