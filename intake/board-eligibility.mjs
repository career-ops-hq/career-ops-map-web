// A proposal identifies a board. Its status in the checked registry is a
// separate decision, and never grants permission to read or publish jobs.
import {join} from 'node:path'
import {pathToFileURL} from 'node:url'
import {isAsyncFunction,isPromise} from 'node:util/types'

const text=value=>typeof value==='string'&&value.trim().length>0
const record=value=>value!==null&&typeof value==='object'&&!Array.isArray(value)
const token=value=>typeof value==='string'&&value.length>0&&value===value.trim()
const coordinates=value=>record(value)&&token(value.ats)&&token(value.board)&&
  (value.region==null||token(value.region))

function synchronous(fn){
  if(typeof fn!=='function'||isAsyncFunction(fn))throw Error()
  return (...args)=>{
    const result=fn(...args)
    if(isPromise(result)){
      // An incompatible wrapper must not leak its rejection diagnostics.
      result.catch(()=>{})
      throw Error()
    }
    return result
  }
}

function index(rows,stopList,identityOfRow,identityOf){
  const states=new Map(),systems=new Set()
  for(const row of rows){
    if(!coordinates(row)||!text(row.careers_url)||row.retired!==undefined&&typeof row.retired!=='boolean')
      throw Error()
    // The full registry includes systems outside Map. Do not parse each
    // careers URL or infer tenant casing or regional defaults here.
    const id=identityOfRow(row)
    if(!text(id))throw Error()
    if(row.retired===true)states.set(id,'retired')
    else if(!states.has(id))states.set(id,'registered')
  }
  for(const rule of stopList){
    if(!record(rule))throw Error()
    // Owner checks require independent name and domain evidence later.
    if(rule.kind==='employer'||rule.kind==='portal')continue
    if(rule.kind==='system'){
      if(!token(rule.ats))throw Error()
      systems.add(rule.ats)
    }else if(rule.kind==='employer_board'){
      // Do not silently choose one account if both forms supply coordinates.
      const coords=Object.hasOwn(rule,'coords')?rule.coords:rule
      if(!coordinates(coords))throw Error()
      if(coords!==rule&&['ats','board','region'].some(k=>Object.hasOwn(rule,k)&&rule[k]!==coords[k]))throw Error()
      const id=identityOf(coords)
      if(!text(id))throw Error()
      states.set(id,'stopped')
    }else throw Error()
  }
  return {states,systems}
}

export async function boardEligibility(options){
  try{
    const {registryRoot,rows,stopList,checkedSystems}=options
    const checked=checkedSystems&&new Set(checkedSystems)
    if(!text(registryRoot)||!Array.isArray(rows)||!Array.isArray(stopList))throw Error()
    const load=file=>import(pathToFileURL(join(registryRoot,file)))
    const [identities,address,validation]=await Promise.all([
      load('catalog/registry-seed/identity.mjs'),
      load('intake/address.mjs'),
      load('catalog/registry-seed/vendor/career-ops/seeds/employers-validate.mjs')
    ])
    const identityOf=synchronous(identities.identityOf)
    const readAddress=synchronous(address.readAddress)
    const loaded=synchronous(validation.loadAggregatorDomains)()
    if(!(loaded instanceof Set))throw Error()
    const domains=[...loaded]
    if(!domains.every(text))throw Error()
    const {states,systems}=index(rows,stopList,synchronous(identities.identityOfRow),identityOf)

    return function classify(proposal){
      try{
        if(!record(proposal))return 'review'
        const {identity,url}=proposal
        if(!text(identity)||!text(url))return 'review'
        const page=readAddress(url,[...domains])
        if(!record(page)||page.ok!==true||page.url!==url||page.identity!==identity||
          !coordinates(page.coords)||identityOf(page.coords)!==identity)return 'review'
        if(systems.has(page.coords.ats))return 'stopped'
        // Only supported ATS rows have been through the pinned round validator.
        return states.get(identity)??(checked&&!checked.has(page.coords.ats)?'review':'candidate')
      }catch{return 'review'}
    }
  }catch{
    // An incomplete index could silently turn a withdrawal into a candidate.
    throw Error('Unable to verify board eligibility')
  }
}
