// Read a committed, verified batch without the browser inbox or network.
// Consumers keep separate checkpoints. A ready file means the private files
// work, never that a registry PR, public MCP update or text read succeeded.
import {openBoardPolicy} from './registry-snapshot.mjs'
import {recheckProjection} from './retained.mjs'
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {join} from 'node:path'
import {isDeepStrictEqual} from 'node:util'
import {pathToFileURL} from 'node:url'
import {supportedBoards} from './board-work.mjs'
import {verifySupplement} from './snapshot.mjs'
import {edition,joinEdition,priorAdditions} from '../map-edition.mjs'
import {admittedReadings,prepareHandoff,verifyHandoff} from './handoff.mjs'

export async function verifiedDelivery({directory,registryRoot,primary,part,signal}){
  const joined=joinEdition(primary,part)
  const supplementBytes=await verifySupplement(part,signal)
  const root=join(directory,'outbox')
  const receipt=JSON.parse(await readFile(join(root,part.id+'.ready.json')))
  const {batch}=receipt
  assert.match(batch,/^[a-f0-9]{64}$/)
  const readings=await admittedReadings(part,registryRoot)
  const postings=part.manifest.listed-primary.manifest.listed
  assert.deepEqual(receipt,{edition:part.id,base:primary.id,batch,sources:readings.length,postings})
  const handoff=await verifyHandoff({dir:join(root,batch),registryRoot,readings,signal})
  assert.equal(handoff,postings)
  return {joined,readings,supplementBytes,receipt}
}

// The additions consumer still requires all accepted employers to match.
// A changed or removed employer must never look like an empty export.
export function unseenBoards(current,previous){
  const byKey=new Map(current.map(row=>[row.key,row]))
  if(byKey.size!==current.length)throw Error('Duplicate employer source')
  for(const row of previous){
    if(!isDeepStrictEqual(byKey.get(row.key),row))throw Error('Changed employer requires reconciliation')
    byKey.delete(row.key)
  }
  return [...byKey.values()]
}

export async function recheckPolicy(root,readings,part,eligibility,signal){
  const projection=part.manifest.intake.replaces===undefined&&eligibility?.[recheckProjection]
  return checkSources(root,readings,part,eligibility,signal,projection)
}

async function checkSources(root,readings,part,eligibility,signal,projection){
  if(projection)await projection.call(eligibility,readings,part,signal)
  else if(await eligibility?.requireCandidates(readings,signal)===false)
    throw Error('A source now requires registry review')
  const load=name=>import(pathToFileURL(join(root,'catalog',name+'.mjs')))
  const [{buildReadList,checkStopList},{leftByOwner}]=await Promise.all([load('read-list'),load('registry-seed/gate')])
  const stopList=JSON.parse(await readFile(join(root,'catalog','stop-list.json')))
  if(checkStopList(stopList).length)throw Error('Invalid registry stop list')
  const leaving=stopList.filter(e=>e.kind==='employer')
  const boundaries=new Map(part.manifest.intake.sources.map(s=>[s.key,s.domain]))
  for(const {url,key,profile,cards} of readings){
    if(!cards?.length)throw Error('An empty board requires separate registry review')
    const {board,region,ats}=cards[0].source
    const row={board,ats,name:profile.name,careers_url:url,...(region?{region}:{})}
    // Match reader.mjs. The registry's default round can cover fewer
    // systems than the Map. Keep the Map allowlist and every stop rule.
    const list=buildReadList({rows:[row],portals:[],stopList,readSystems:supportedBoards})
    if(list.length!==1||list[0].key!==key||leftByOwner(row,{board_name:row.name,board_website:boundaries.get(key)},leaving))
      throw Error('A source now requires registry review')
  }
  if(signal?.aborted)throw new DOMException('Projection check cancelled','AbortError')
  if(eligibility?.assertCurrent()===false)throw Error('A source now requires registry review')
}

// A checkpoint is the last edition a downstream consumer *accepted*. Use
// only its immutable ancestors and reject a sibling, rollback or new base.
// The dated registry proposal and text processor can therefore catch up
// independently after downtime without reposting completed employers.
export async function pendingAdditions({directory,registryRoot,after,signal,eligibility}){
  const pointer=join(directory,'trial.json')
  const observed=JSON.parse(await readFile(pointer,{signal}))
  const {id,base}=observed
  async function checked(result){
    if(!isDeepStrictEqual(observed,JSON.parse(await readFile(pointer,{signal}))))
      throw Error('Active edition changed')
    signal?.throwIfAborted()
    eligibility?.assertCurrent()
    return result
  }
  const root=join(directory,'editions')
  const primary=edition(base)
  if(id===base){
    if(after&&after!==base)throw Error('Unrelated or expired checkpoint')
    return checked({base,after:base,edition:id,sources:0,postings:0})
  }
  const part=edition(id,root+'/')
  const options={directory,registryRoot,primary,signal}
  const current=await verifiedDelivery({...options,part})
  let previous=[]
  if(after===id)previous=current.readings
  else if(after&&after!==base){
    const lineage=[current.joined,...priorAdditions(current.joined,root)]
    const accepted=lineage.findIndex(p=>p.id===after&&p.supplement)
    if(accepted<0)throw Error('Unrelated or expired checkpoint')
    // Equal endpoint batches can hide a withdrawal followed by a return.
    // Each replaces marker belongs to the transition into that edition.
    // The consumer has already accepted the checkpoint's own transition.
    for(let i=0;i<accepted;i++){
      if(lineage[i].manifest.intake.replaces!==undefined)throw Error('Changed employer requires reconciliation')
    }
    previous=(await verifiedDelivery({...options,part:lineage[accepted].supplement})).readings
  }
  const readings=unseenBoards(current.readings,previous)
  const cursor={base,after:after||base,edition:id}
  // A checkpoint is a receipt, not permanent permission. Check the entire
  // active layer, including the accepted prefix and a no-change replay.
  // A prior Map publication cannot authorize another proposal or text task.
  await checkSources(registryRoot,current.readings,part,eligibility,signal)
  if(!readings.length)return checked({...cursor,sources:0,postings:0})
  const result=await prepareHandoff({root:join(directory,'outbox','changes'),registryRoot,readings,signal})
  await verifyHandoff({dir:result.dir,registryRoot,readings,signal})
  return checked({...cursor,batch:result.id,sources:result.sources,postings:result.postings})
}

if(import.meta.main){
  process.umask(0o077)
  const env=process.env
  try{
    if(env.MAP_SITE_ORIGIN||env.MAP_API_ORIGIN||env.VERCEL||env.MAP_PUBLIC_CONTAINER||
       env.AWS_LAMBDA_FUNCTION_NAME||!env.MAP_INTAKE_DIR)throw Error()
    const args=process.argv.slice(2)
    if(args.length>1||args.length&&!/^[a-f0-9]{24}$/.test(args[0]))throw Error()
    console.log(JSON.stringify(await pendingAdditions({
      directory:env.MAP_INTAKE_DIR,registryRoot:env.MAP_REGISTRY_ROOT,after:args[0],eligibility:await openBoardPolicy(env)
    })))
  }catch(error){
    // Report an actionable hold without leaking the underlying private entry.
    const hold=error?.message==='A source now requires registry review'
    console.error(hold?'Pending additions require registry review':
      'Unable to verify pending additions. Check the registry, base and accepted checkpoint')
    process.exitCode=1
  }
}
