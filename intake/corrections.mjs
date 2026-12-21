// Private, read-only reconciliation. Only the consumer knows which sealed
// edition it last accepted. Never advance that checkpoint or build a batch.
import {readFile} from 'node:fs/promises'
import {join} from 'node:path'
import {companyKey} from '../filters.mjs'
import {edition,priorAdditions} from '../map-edition.mjs'
import {compareReading} from './compare-reading.mjs'
import {activeDelivery,restoreReadings} from './consolidate.mjs'
import {recheckPolicy,verifiedDelivery} from './consumer.mjs'
import {admittedReadings} from './handoff.mjs'
import {verifySupplement} from './snapshot.mjs'

const valid=id=>typeof id==='string'&&/^[a-f0-9]{24}$/.test(id)

function claim(index,key,id){
  if(index.has(key)&&index.get(key)!==id)throw Error('Conflicting posting identity')
  index.set(key,id)
}

// Keep the first reading of each employer for net changes, and identities
// across the entire interval. Comparing endpoints alone would turn a reused
// reference after a withdrawal into a plausible edit of the original job.
function correctionHistory(){
  const employers=new Map(),refs=new Map(),paths=new Map(),postings=new Map()
  let step=0
  return readings=>{
    const keys=new Set(),names=new Set(),boards=new Set()
    const added=[],updated=[],removed=[]
    for(const row of readings){
      const {key,url,profile,cards}=row
      const first=employers.get(key)??{reading:row,accepted:step===0}
      const diff=compareReading(first.reading,row)
      if(diff.status==='blocked'||diff.status==='empty'||first.reading.linked!==row.linked)
        throw Error('Conflicting employer reading')
      const name=companyKey(profile.name)
      if(keys.has(key)||names.has(name)||boards.has(url))throw Error('Duplicate employer')
      keys.add(key)
      names.add(name)
      boards.add(url)
      employers.set(key,first)
      for(const card of cards){
        const {id,url,source:{posting_id}}=card
        const last=refs.get(id)
        if(last&&(last.step!==step-1||last.key!==key||last.url!==url||last.posting!==posting_id))
          throw Error('Discontinuous posting identity')
        refs.set(id,{step,key,url,posting:posting_id})
        // As in compareReading, a query or a trailing slash cannot make
        // an old posting URL available to another reference after a gap.
        const link=new URL(url)
        claim(paths,link.origin+link.pathname.replace(/\/$/,''),id)
        claim(postings,JSON.stringify([key,posting_id]),id)
        if(!first.accepted)added.push(id)
      }
      if(first.accepted){
        added.push(...diff.added)
        updated.push(...diff.updated)
        removed.push(...diff.removed)
      }
    }
    if(!keys.size||keys.size!==employers.size)throw Error('Missing employer')
    step++
    return {added,updated,removed}
  }
}

export async function pendingCorrections({directory,registryRoot,primary,after,signal}){
  signal?.throwIfAborted()
  if(!directory||!registryRoot||!valid(primary?.id)||!valid(after)||after===primary.id)
    throw Error('Expected a closed base and an accepted supplement')
  const options={directory,registryRoot,primary,signal}
  const live=await activeDelivery(options)
  if(!live.part)throw Error('Expected an active supplement')
  const visit=correctionHistory()
  if(after!==live.current.id){
    const prior=priorAdditions(live.joined,join(directory,'editions'))
    const start=prior.findIndex(p=>p.id===after&&p.supplement)
    if(start<0)throw Error('Unrelated or expired checkpoint')
    for(let i=start;i>=0;i--){
      signal?.throwIfAborted()
      const part=prior[i].supplement
      // Both endpoints need verified handoffs. An intermediate prefix can
      // be sealed without a batch of its own when several boards are staged.
      let readings
      if(i===start)readings=(await verifiedDelivery({...options,part})).readings
      else{
        await verifySupplement(part,signal)
        readings=await admittedReadings(part,registryRoot)
      }
      const rows=restoreReadings(part,readings)
      await recheckPolicy(registryRoot,rows,part)
      visit(rows)
    }
  }
  await recheckPolicy(registryRoot,live.readings,live.part)
  const {added,updated,removed}=visit(live.readings)
  // A read-only consumer cannot take the publisher lock during validation.
  const current=JSON.parse(await readFile(join(directory,'trial.json'),{signal}))
  if(current.id!==live.current.id||current.base!==primary.id)throw Error('Active delivery changed')
  return {base:primary.id,after,edition:current.id,added:added.sort(),updated:updated.sort(),removed:removed.sort()}
}

if(import.meta.main){
  try{
    const env=process.env
    const [after,...rest]=process.argv.slice(2)
    if(env.MAP_SITE_ORIGIN||env.MAP_API_ORIGIN||env.VERCEL||env.AWS_LAMBDA_FUNCTION_NAME||
       !env.MAP_INTAKE_DIR||!env.MAP_REGISTRY_ROOT||!valid(env.MAP_EDITION)||!valid(after)||rest.length)
      throw Error('Expected a private checkpoint')
    const result=await pendingCorrections({directory:env.MAP_INTAKE_DIR,registryRoot:env.MAP_REGISTRY_ROOT,
      primary:edition(env.MAP_EDITION),after})
    console.log(JSON.stringify(result))
  }catch{
    // Filesystem and registry errors can contain private paths and URLs.
    console.error('Unable to verify private corrections')
    process.exitCode=1
  }
}
