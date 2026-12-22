import {registryKeyCoordinates} from './registry-delivery.mjs'

function* keys(input){
  if(typeof input==='string')throw Error()
  for(const key of input){
    if(typeof key!=='string'||!key.isWellFormed()||!key.trim())throw Error()
    yield key
  }
}

function account(key){
  const coords=registryKeyCoordinates(key)
  if(!coords||coords.region||!['workday','oraclecloud'].includes(coords.ats))return null
  const site=key.lastIndexOf('/')
  if(site<0)return null // A legacy single identifier cannot establish site ownership.

  // The registry has checked the components. Keeping the exact prefix
  // preserves the provider, Workday instance and complete Oracle host.
  const instance=key.slice(0,site)
  const tenant=coords.ats==='workday'?key.slice(0,key.indexOf('/')):null
  return {instance,tenant}
}

/**
 * Prioritize leads in input order. The caller includes pending and retired
 * sources in known. Exact known keys outrank repeats, then uncertain
 * accounts stay unknown. A known instance wins over a possible migration.
 * Only the original inventory establishes known instances and tenants.
 * The labels confer neither identity nor admission.
 */
export function discoveryAccounts(known,leads){
  try{
    const exact=new Map(),instances=new Set(),tenants=new Set()
    for(const key of keys(known)){
      if(exact.has(key))continue
      exact.set(key,'known')
      const group=account(key)
      if(!group)continue
      instances.add(group.instance)
      if(group.tenant)tenants.add(group.tenant)
    }

    const fresh=new Set()
    return Array.from(keys(leads),key=>{
      // Exact evidence wins even when the account shape is uncertain.
      const prior=exact.get(key)
      if(prior)return prior
      exact.set(key,'repeat')
      const group=account(key)
      if(!group)return 'unknown'
      if(instances.has(group.instance))return 'secondary'
      if(tenants.has(group.tenant))return 'alternate'

      // A new Workday tenant counts once across all of its instances.
      const owner=group.tenant??group.instance
      if(fresh.has(owner))return 'additional'
      fresh.add(owner)
      return 'first'
    })
  }catch{
    const error=Error('Unable to classify discovery accounts')
    error.stack=error.toString()
    throw error
  }
}
