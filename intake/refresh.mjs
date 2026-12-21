// Manual refresh of one verified employer. The caller chooses its public
// org ID, never a URL to fetch. A dry run may record a provider cooldown,
// but never changes a public version or the publisher's active edition.
import {openBoardPolicy} from './registry-snapshot.mjs'
import {createHash} from 'node:crypto'
import {mkdirSync,readFileSync} from 'node:fs'
import {join} from 'node:path'
import {isDeepStrictEqual} from 'node:util'
import {atomic} from '../artifacts.mjs'
import {edition} from '../map-edition.mjs'
import {boardId} from '../search-parts.mjs'
import {compareReading} from './compare-reading.mjs'
import {activeDelivery,stageReadings} from './consolidate.mjs'
import {recheckPolicy} from './consumer.mjs'
import {lockPublisher} from './publisher-lock.mjs'
import {registry} from './registry.mjs'
import {registryReader} from './reader.mjs'
import {openInbox} from './store.mjs'

const pointer=dir=>join(dir,'trial.json')
const valid=id=>typeof id==='string'&&/^[a-f0-9]{24}$/.test(id)

export async function publishedEmployers(opts){
  const {part}=await activeDelivery(opts)
  return (part?.manifest.intake.sources??[]).map(s=>({org:boardId(s),name:s.name,jobs:s.n}))
}

async function observe({directory,registryRoot,signal,systems,eligibility},previous){
  const core=await registry(registryRoot)
  const candidate=core.candidate(previous.url)
  if(!candidate)return null
  const store=openInbox(directory)
  try{
    const read=await registryReader(registryRoot,{systems,cooldowns:store.cooldowns,eligibility})
    return await read(previous.url,candidate,{signal,accept:p=>p.name===previous.profile.name})
  }finally{store.close()}
}

// A repeat collection stamps new arrivals at a different instant. Bind the
// decision to their actual public content instead of the collection clock.
// Stable object ordering also tolerates a provider reordering JSON fields.
function planKey(id,org,change){
  const contents=change.reading?.cards.map(({listing,...card})=>card)
  const material=[id,org,change.status,change.added,change.updated,change.removed,contents]
  const bytes=JSON.stringify(material,(_,v)=>v&&typeof v==='object'&&!Array.isArray(v)
    ?Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])):v)
  return createHash('sha256').update(bytes).digest('hex').slice(0,24)
}

export async function refreshBoard({directory,primary,registryRoot,org,systems,signal,
  apply=false,expected,geocode,collect=observe,eligibility}){
  if(typeof org!=='string'||!/^[a-f0-9]{20}$/.test(org)||apply&&!valid(expected))
    throw Error('Preview an active company before applying its refresh')
  const opts={directory,primary,registryRoot,signal,eligibility}
  const {current,readings,part}=await activeDelivery(opts)
  const index=part?.manifest.intake.sources.findIndex(s=>boardId(s)===org)??-1
  if(index<0)throw Error('Unknown community employer')
  await recheckPolicy(registryRoot,readings,part,eligibility,signal)
  const previous=readings[index]
  let observed
  try{observed=await collect({...opts,systems},structuredClone(previous))}
  catch{
    signal?.throwIfAborted()
    return {from:current,org,status:'blocked',reason:'unavailable'}
  }
  signal?.throwIfAborted()
  const {reading,...change}=compareReading(previous,observed)
  const result={from:current,org,...change}
  // A complete empty board and a broken read both leave the last good
  // version available. Empty is an explicit human-review case.
  if(change.status!=='changed')return result
  const plan=planKey(current.id,org,{...change,reading})
  if(!apply)return {...result,plan}
  if(expected!==plan)throw Error('Refresh plan changed. Review the current diff first')

  // Keep the lock off the network path. If an admission completed while
  // we read the ATS, refuse to overwrite it, even for an unrelated board.
  const release=lockPublisher(directory)
  try{
    const ensureCurrent=()=>{
      signal?.throwIfAborted()
      if(!isDeepStrictEqual(JSON.parse(readFileSync(pointer(directory))),current))
        throw Error('Active edition changed')
    }
    ensureCurrent()
    const rows=readings.with(index,reading)
    await recheckPolicy(registryRoot,rows,part,eligibility,signal)
    const next=await stageReadings({...opts,readings:rows,geocode,replaces:current.id})
    await recheckPolicy(registryRoot,rows,part,eligibility,signal)
    ensureCurrent()
    const history=join(directory,'refreshes')
    mkdirSync(history,{recursive:true,mode:0o700})
    const receipt={...result,plan,next}
    atomic(join(history,current.id+'-'+next.id+'.json'),JSON.stringify(receipt))
    atomic(pointer(directory),JSON.stringify(next))
    return {...receipt,status:'applied'}
  }finally{release()}
}

if(import.meta.main){
  process.umask(0o077)
  const env=process.env
  const [org,mode,expected,...rest]=process.argv.slice(2)
  if(!env.MAP_INTAKE_DIR||!env.MAP_REGISTRY_ROOT||!valid(env.MAP_EDITION)||env.MAP_SITE_ORIGIN||
     env.MAP_API_ORIGIN||env.VERCEL||env.AWS_LAMBDA_FUNCTION_NAME||env.MAP_PUBLIC_CONTAINER||
     env.MAP_BUNDLE_FILE||!org||rest.length||mode!==undefined&&(org==='--list'||mode!=='--apply'||!valid(expected)))
    throw Error('Run privately with --list or ORG [--apply PLAN]')
  const opts={directory:env.MAP_INTAKE_DIR,registryRoot:env.MAP_REGISTRY_ROOT,
    primary:edition(env.MAP_EDITION),systems:env.MAP_INTAKE_ATS,signal:AbortSignal.timeout(120000)}
  const out=org==='--list'?await publishedEmployers(opts):
    await refreshBoard({...opts,eligibility:await openBoardPolicy(env,opts),org,apply:mode==='--apply',expected})
  console.log(JSON.stringify(out))
  if(['blocked','empty'].includes(out.status))process.exitCode=2
}
