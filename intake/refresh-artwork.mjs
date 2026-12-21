// Optional maintenance pass for *existing* private boards, including those
// imported before profile support. Run before building the presentation so
// the profile, immutable assets, search and OG card agree on the first load.
import {openBoardPolicy} from './registry-snapshot.mjs'
import {readFileSync} from 'node:fs'
import {join,resolve} from 'node:path'
import {edition} from '../map-edition.mjs'
import {verifiedDelivery,recheckPolicy} from './consumer.mjs'
import {openInbox} from './store.mjs'
import {registry} from './registry.mjs'
import {registryReader} from './reader.mjs'
import {companyArtwork} from './artwork.mjs'
import {reviewedBrands} from './brand-identity.mjs'
import {logoAllowance,profileAllowance} from './brand.mjs'

export async function refreshArtwork(env=process.env,signal=AbortSignal.timeout(90000)){
  if(!env.MAP_INTAKE_DIR||!env.MAP_REGISTRY_ROOT||env.VERCEL||env.AWS_LAMBDA_FUNCTION_NAME||
    env.MAP_BUNDLE_FILE||env.MAP_SITE_ORIGIN||env.MAP_API_ORIGIN)
    throw Error('Use a private company publication')
  const directory=resolve(env.MAP_INTAKE_DIR)
  const {id,base}=JSON.parse(readFileSync(join(directory,'trial.json')))
  if(env.MAP_EDITION!==base)throw Error('Use the active private base')
  const part=edition(id,join(directory,'editions')+'/')
  // A targeted repair can only select a source in this sealed edition.
  // Never take a fetch target or create a missing job board from this flag.
  const board=env.MAP_INTAKE_RECHECK_BOARD
  const sources=part.manifest.intake.sources.filter(s=>board===undefined||s.url===board)
  if(board!==undefined&&sources.length!==1)throw Error('Choose a board in the active company edition')
  const registryRoot=env.MAP_REGISTRY_ROOT
  const {readings}=await verifiedDelivery({directory,registryRoot,primary:edition(base),part,signal})
  const eligibility=await openBoardPolicy(env,{signal})
  await recheckPolicy(registryRoot,readings,part,eligibility,signal)
  const core=await registry(registryRoot)
  const brand=logoAllowance(env)
  const kit=profileAllowance(env)
  const network=env.MAP_INTAKE_DISCOVERY==='1'
  const store=openInbox(directory)
  try{
    const read=await registryReader(registryRoot,{systems:env.MAP_INTAKE_ATS,cooldowns:store.cooldowns,eligibility})
    const {repairIcon}=companyArtwork({store,core,network,trial:{profile:read.profile,assertCurrent:eligibility.assertCurrent},
      reviewed:reviewedBrands(env.MAP_INTAKE_BRAND_IDENTITIES,core),
      brand:{...brand,allowPaid:brand.limit>0},kit:{...kit,home:network,allowPaid:kit.limit>0}})
    const result={checked:0,icons:0,wordmarks:0,sites:0,kits:0}
    for(const source of sources){
      if(signal.aborted)break
      await repairIcon(source,signal)
      result.checked++
      if(store.brand(source.brandKey))result.icons++
      if(store.hasWordmark(source))result.wordmarks++
      if(store.hasSite(source))result.sites++
      if(store.hasKit(source))result.kits++
    }
    return result
  }finally{store.close()}
}

if(import.meta.main)console.log(await refreshArtwork())
