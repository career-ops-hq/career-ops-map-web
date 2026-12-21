// Run next to a durable, private edition of the publication. Do not mount
// untrusted registry code or put a local queue on serverless temporary disk.
import {join} from 'node:path'
import {watch} from 'node:fs'
import {mapEdition} from '../map-edition.mjs'
import {registry,openDirectory} from './registry.mjs'
import {openInbox} from './store.mjs'
import {profileReceipt,reviewedKits} from './company-kit.mjs'
import {reviewedBrands} from './brand-identity.mjs'
import {logoAllowance,profileAllowance,markStyle} from './brand.mjs'
import {companyProcess,iconPath,mapProbe} from './process.mjs'
import {createLookup} from './lookup.mjs'

export async function localPublisher({published,searches,version,env=process.env}){
  if(env.VERCEL||env.AWS_LAMBDA_FUNCTION_NAME)throw Error('Company publisher requires persistent storage')
  const base=mapEdition()
  if(base.supplement){
    const {verifySupplement}=await import('./snapshot.mjs')
    await verifySupplement(base.supplement)
  }
  const core=await registry(env.MAP_REGISTRY_ROOT)
  const directory=openDirectory(join(env.MAP_INTAKE_DIR,'sources.sqlite'))
  const store=openInbox(env.MAP_INTAKE_DIR)
  const map=mapProbe(base,version,input=>searches.run('search',input))
  const added=base.manifest.intake?.sources||[]
  const trial=env.MAP_INTAKE_TRIAL_MAX?
    await (await import('./pilot.mjs')).pilot({env,base,map,directory,cooldowns:store.cooldowns}):null
  if(added.length&&!trial)throw Error('Private editions require an intake preview')
  const {logos,assets}=published
  const receipt=profileReceipt(published.companies,version)
  const reader=createLookup({base,directory,core,map,receipt,store})
  const superseded=new Set(added.filter(s=>store.brandSource(s).brandConflict).map(s=>s.brandKey))
  const onIcon=(domain,id)=>{
    if(superseded.has(domain))return
    const logo=iconPath(id)
    if(logos.addedIcons.get(domain)?.logo===logo)return
    try{
      const style=markStyle(store.image(id))
      if(style){
        const current=logos.addedIcons.get(domain)
        logos.addedIcons.set(domain,{...current,logo,brand:{accent:style.accent,inset:style.inset,...current?.brand}})
      }
    }catch{
      // A damaged tile must never prevent access to the posting or the map.
    }
  }
  for(const {domain,id} of store.icons())onIcon(domain,id)
  const {limit,token}=logoAllowance(env)
  const kit=profileAllowance(env)
  function lookup(domain){
    const path=logos.brands.get(domain)?.logo
    // A manually selected monogram is a fallback, not proof we found a logo.
    const bytes=path?.endsWith('-logo.webp')?assets.get(path):logos.localIcon(domain)
    return bytes&&{bytes:Buffer.from(bytes),mime:'image/webp'}
  }
  for(const source of added){
    // Exercise the same search worker as /api/map before serving this edition.
    const identity=map.identify(source)
    if(!identity?.org||(await map.verify(source.name,identity.org))?.matches!==source.n)
      throw Error('New employer search did not reconcile')
  }
  const worker=companyProcess({store,directory,core,map,trial,added,activeEdition:base.id,onIcon,network:env.MAP_INTAKE_DISCOVERY==='1',
    reviewed:reviewedBrands(env.MAP_INTAKE_BRAND_IDENTITIES,core),
    repairMissing:env.MAP_INTAKE_RECHECK_LOGOS==='1',brand:{limit,token,allowPaid:limit>0,lookup},
    kit:{...kit,allowPaid:kit.limit>0,lookup:reviewedKits(published),home:env.MAP_INTAKE_DISCOVERY==='1'}})
  // A local reviewer can supply a board long after the contributor left.
  // Subscribe only after promotion. Queue ownership never overlaps with
  // the retiring process. A missed notification is recovered on startup.
  let notices
  function ownInbox(){
    try{
      notices=watch(env.MAP_INTAKE_DIR,{persistent:false},(_event,file)=>{
        if(file==='.intake-wake')worker.wake()
      })
      notices.on('error',()=>notices.close())
    }catch{ /* Read the durable queue on startup and on the next visit. */ }
    worker.start()
  }
  return {
    // Do not reclaim another worker's leases while this revision warms.
    // The supervisor first commits the pointer, then grants queue ownership.
    start(){
      if(!trial)return ownInbox()
      const begin=message=>{
        if(message?.serving!==base.id)return
        process.off('message',begin)
        ownInbox()
      }
      process.on('message',begin)
    },
    count:env.MAP_INTAKE_COUNTS==='1'?event=>store.count(event):null,
    submit:url=>receipt(worker.submit(url)),
    status(ticket,retry){
      if(retry)return receipt(worker.retry(ticket))
      const view=store.status(ticket)
      if(view?.state==='queued')worker.wake()
      return receipt(view)
    },
    lookup:(board,job)=>reader.lookup(board,job),
    highlight:reader.highlight,
    icon:id=>store.image(id),
    async close(){notices?.close();await worker.close();reader.close();map.close();directory.close();store.close()}
  }
}
