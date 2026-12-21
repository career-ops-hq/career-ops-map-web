import {isProxy} from 'node:util/types'

// Topological order is also the public order of both result lists.
const needs={
  source:['catalog'],
  pages:['source'],
  map:['source','pages'],
  mcp:['source'],
  compare:['map','mcp']
}
const names=Object.keys(needs)
const hash=value=>typeof value==='string'&&/^[0-9a-f]{64}$/.test(value)

function invalid(){
  const error=TypeError('Invalid daily cut')
  error.stack=error.toString()
  throw error
}

function field(object,key){
  const descriptor=Object.getOwnPropertyDescriptor(object,key)
  if(!descriptor?.enumerable||!Object.hasOwn(descriptor,'value'))invalid()
  return descriptor.value
}

function record(value,keys){
  if(!value||typeof value!=='object'||isProxy(value)||Array.isArray(value))invalid()
  const proto=Object.getPrototypeOf(value)
  if((proto!==null&&proto!==Object.prototype)||Reflect.ownKeys(value).length!==keys.length)invalid()
  for(const key of keys)field(value,key)
  return value
}

// Validate even stale or blocked entries. A seal identifies a single step,
// never a catalog. Siblings may reference the same parent across receipts.
function validate(input){
  const {previous,catalog,kv,search,steps}=record(input,['previous','catalog','kv','search','steps'])
  if(!hash(previous)||![catalog,kv,search].every(id=>id===null||hash(id)))invalid()
  record(steps,names)
  const catalogs=new Set([previous,catalog,kv,search])
  const seals=new Set()
  for(const name of names){
    if(steps[name]===null)continue
    const {digest,seal,parents}=record(steps[name],['digest','seal','parents'])
    if(!hash(digest)||!hash(seal)||seals.has(seal))invalid()
    catalogs.add(digest)
    seals.add(seal)
    const n=needs[name].length
    if(isProxy(parents)||!Array.isArray(parents)||Object.getPrototypeOf(parents)!==Array.prototype||
       parents.length!==n||Reflect.ownKeys(parents).length!==n+1)invalid()
    const seen=new Set([seal])
    for(let i=0;i<n;i++){
      const parent=field(parents,i)
      if(!hash(parent)||seen.has(parent))invalid()
      seen.add(parent)
    }
  }
  for(const seal of seals)if(catalogs.has(seal))invalid()
  return input
}

/**
 * previous is the last collected SHA-256. Missing catalog, kv, search and
 * individual step proofs are null. The caller verifies the bytes and named
 * step of every {digest,seal,parents} proof before passing it here.
 * Malformed input throws. A valid proof with stale links is a cache miss.
 * Only accepted seals unlock children. Ready work needs a later observation.
 * Local completion neither publishes nor advances the previous digest.
 */
export function dailyCut(input){
  const {previous,catalog,kv,search,steps}=validate(input)
  const ready=[],accepted=[]
  if(catalog===null||catalog===previous||kv!==catalog||search!==catalog){
    return {state:'waiting',ready,accepted}
  }

  const known=new Map([['catalog',catalog]])
  for(const name of names){
    const parents=needs[name]
    if(!parents.every(key=>known.has(key)))continue
    const proof=steps[name]
    if(proof?.digest===catalog&&parents.every((key,i)=>proof.parents[i]===known.get(key))){
      accepted.push(name)
      known.set(name,proof.seal)
    }else ready.push(name)
  }
  const state=accepted.length===names.length?'verified-locally':'running'
  return {state,ready,accepted}
}
