// Grant brand access to the verified employer only. The submitting
// visitor can never choose a hostname for an image or a paid URL.
import {discoverCareers} from './discover.mjs'
import {sha} from '../catalog-source.mjs'
import {boardIcon,boardMark,employerArtwork,reviewedIcon,resolveBrand,resolveProfile,domainName,candidateDomain} from './brand.mjs'
import {homepageProfile} from './profile-text.mjs'
import {employerDomain} from './registry.mjs'

export function companyArtwork({store,core,brand={},kit={},network=false,discover=discoverCareers,
  artwork=boardIcon,wordmark=boardMark,portalArtwork=employerArtwork,onIcon=()=>{},trial,reviewed=()=>null}){
  const recognize=core.recognize
  const forbidden=url=>{
    const host=employerDomain(url)
    return !host||[...core.aggregatorDomains].some(domain=>host===domain||host.endsWith('.'+domain))
  }
  // A background repair may run long after the worker loaded the pin.
  // Never reserve credit using an obsolete approval.
  function reserve(claim){
    trial?.assertCurrent?.()
    return claim()
  }

  async function fetchKit(source,signal,round=0){
    return resolveProfile(source.domain,{...kit,signal,name:source.brandName||source.name,
      reserve:domain=>reserve(()=>round?domain===source.domain:store.reserveKit(domain,kit.limit)),
      onIndexing:wait=>store.deferKit(source,wait,round+1)})
  }

  // A full kit is optional for displaying a profile. Its evidence and its
  // credit allowance are stricter than for the free, board-specific tile.
  async function fullKit(source,signal,verified,identity){
    if(!identity||signal.aborted||store.hasKit(source))return
    const {domain,brandName}=identity
    const cached=kit.lookup?.(domain,brandName)
    const evidence=await verified()
    if(!evidence||signal.aborted)return
    const owner=store.bindBrand(source,domain,brandName)
    if(!owner||store.reuseKit(owner))return
    const facts=kit.home&&homepageProfile(owner,evidence.home)
    if(facts)store.saveSite(owner,facts)
    if(!cached&&!kit.allowPaid)return
    const result=cached||await fetchKit(owner,signal)
    if(result&&!signal.aborted)store.saveKit(owner,result)
  }

  // This is the only bridge from a tenant to a brand. Domain hints from
  // a careers page require an independent link back from the employer.
  // Never infer a host from a company name, slug or submitted link.
  function identityFor(source,profile){
    if(!source.brandKey||!profile||profile.name!==source.name||profile.domain!==source.domain||
       source.brandKey!=='board:'+sha(source.url))return null
    const approval=reviewed(source)
    const hint=profile.art?.board===source.url&&profile.art.ats===core.candidate(source.url)?.ats?
      profile.art.website:null
    const domain=domainName(source.domain||approval?.domain||hint)
    if(!domain||forbidden('https://'+domain+'/')||hint&&hint!==domain)return null
    return {domain,brandName:approval?.brandName||source.name,approval}
  }
  // A verified employer with no web field can still have a corporate
  // site. Ask for one candidate at most and check its careers link below.
  // A disagreement with an explicit website always blocks this shortcut.
  const canSearch=network&&kit.allowPaid&&kit.searchLimit>0
  function cachedDomain(name){
    if(!network)return
    const base=kit.lookup?.knownDomain?.(name),local=store.knownBrandDomain(name)
    if(base===null||local===null||base&&local&&base!==local)return null
    return base||local
  }
  async function findIdentity(source,profile,signal){
    const identity=identityFor(source,profile)
    if(identity||!network||signal.aborted||!source.brandKey||source.domain||!profile||profile.domain||
       profile.name!==source.name||profile.art?.website||reviewed(source)||!core.candidate(source.url)||
       store.hasKit(source)||store.brandSource(source).domain)return identity
    const known=cachedDomain(source.name)
    if(known&&domainName(known)&&!forbidden('https://'+known+'/'))
      return {domain:known,brandName:source.name,existing:true}
    if(known===null||!canSearch)return null
    const domain=await candidateDomain(source.name,{...kit,signal,
      reserve:()=>reserve(()=>store.reserveBrandSearch(source,kit.searchLimit,kit.limit))})
    return domain&&!forbidden('https://'+domain+'/')?{domain,brandName:source.name}:null
  }
  // This path is synchronous. Only evidence already in the board read,
  // verified home and approved local catalog may be used before promotion.
  function seed(source,profile,home){
    try{
      if(profile?.intro&&profile.name===source.name)store.saveIntro(source,profile.intro)
      const identity=identityFor(source,profile)
      if(identity&&(identity.approval||source.linked&&source.domain)){
        const owner=store.bindBrand(source,identity.domain,identity.brandName)
        if(owner&&!store.reuseKit(owner)){
          const facts=kit.home&&homepageProfile(owner,home)
          if(facts)store.saveSite(owner,facts)
          const cached=kit.lookup?.(owner.domain,owner.brandName)
          if(cached&&!store.hasKit(owner))store.saveKit(owner,cached)
        }
      }
    }catch{ /* The asynchronous pass can recover a missing profile. */ }
    return store.brand(source.brandKey)?.id||null
  }
  // The tenant's public artwork is free. Let either file finish during
  // indexing, independently. Cancellation leaves remaining work for the
  // promoted process. No URLs, access tokens or unresolved promises cross
  // the handoff and this helper cannot reach the paid provider.
  async function boardAssets(source,profile,signal){
    if(signal.aborted||!source.brandKey||profile?.name!==source.name||store.brandSource(source).brandConflict)return
    const icon=identityFor(source,profile)?.approval?.icon
    const original=icon&&store.brand(source.brandKey)
    if(icon&&(!original||original.origin==='board'))try{
      const item=await reviewedIcon(icon())
      const current=store.brand(source.brandKey)
      if(!signal.aborted&&item&&(!current||current.origin==='board'))store.replaceBrand(source.brandKey,item)
    }catch{ /* A stale local icon cannot block a verified header. */ }
    if(signal.aborted)return
    if(profile.art){
      const art=profile.art
      if(art.board!==source.url||source.brandKey!=='board:'+sha(source.url)||
         core.candidate(source.url)?.ats!==art.ats)return
      if(store.brand(source.brandKey)&&store.hasWordmark(source))return
      try{
        const files=await portalArtwork(art,{signal})
        if(!files||signal.aborted)return
        // A provider kit may have arrived in the meantime. Only fill gaps.
        if(files.icon&&!store.brand(source.brandKey))store.saveBrand(source.brandKey,files.icon)
        if(files.mark&&!store.hasWordmark(source))store.saveWordmark(source,files.mark)
      }catch{ /* Missing artwork cannot hold up an import. */ }
      return
    }
    const load=async(get,url,save)=>{
      try{
        const item=await get(profile.id,{url,signal})
        if(item&&!signal.aborted)save(item)
      }catch{ /* The other slot and the jobs can still be published. */ }
    }
    await Promise.all([
      !store.brand(source.brandKey)&&load(artwork,profile.image,value=>store.saveBrand(source.brandKey,value)),
      profile.wordmark&&!store.hasWordmark(source)&&load(wordmark,profile.wordmark,value=>store.saveWordmark(source,value))
    ])
  }
  async function logoFor(source,signal,{profile,linked=false,home}={}){
    const key=source.brandKey||source.domain
    if(!key||source.brandKey&&store.brandSource(source).brandConflict)return null
    if(source.brandKey&&profile?.intro&&profile.name===source.name)
      store.saveIntro(source,profile.intro)
    // At most one reciprocal discovery, even when both kit and icon
    // resolution need an answer. Keep submitted paths out of lookups.
    const identity=await findIdentity(source,profile,signal)
    const known=!!identity&&(!!identity.approval||linked&&source.domain===identity.domain)
    let checked=known,ok=known
    async function verified(){
      if(!checked&&network&&identity){
        checked=true
        const page=await discover('https://'+identity.domain+'/',{recognize,signal,onHome:row=>{home=row}})
        ok=!!page.board&&recognize(page.board)===source.url
      }
      return ok?{home}:null
    }
    if(identity&&(kit.lookup||kit.allowPaid||kit.home||identity.approval||identity.existing)){
      try{await fullKit(source,signal,verified,identity)}catch{ /* Artwork never blocks an otherwise complete import. */ }
    }
    try{
      if(profile)await boardAssets(source,profile,signal)
      const saved=store.brand(key)
      if(saved)return saved.id
      // Never pay for a second endpoint after selecting the full kit.
      if(source.brandKey&&(kit.allowPaid||store.hasKit(source)))return null
      const domain=source.brandKey?identity?.domain:source.domain
      if(!domain||forbidden('https://'+domain+'/')||signal.aborted)return null
      if(source.brandKey&&!await verified())return null
      const found=store.brand(domain)||await resolveBrand(domain,{
        ...brand,signal,reserve:d=>reserve(()=>store.reserve(d,brand.limit))
      })
      if(found)return store.saveBrand(key,{bytes:found.bytes,source:found.source||found.origin})
    }catch{
      // An unavailable provider or a full budget cannot prevent a listing.
    }
    return null
  }
  // The publisher or an operator may request a pass over missing artwork. An ordinary
  // repeat submission should return the existing receipt without new I/O.
  // Do not trust a stale website claim when consulting the domain provider.
  async function repairIcon(source,signal){
    try{
      if(signal.aborted||!source.brandKey||forbidden(source.url)||store.brandSource(source).brandConflict)return
      const candidate=core.candidate(source.url)
      if(!candidate)return
      const current=store.brand(source.brandKey)
      const approval=reviewed(source)
      const domain=source.domain||approval?.domain
      const cached=!domain&&cachedDomain(source.name)
      const wantKit=!store.hasKit(source)&&(domain?
        kit.allowPaid||kit.lookup?.(domain,approval?.brandName||source.name)||kit.home&&!store.hasSite(source):
        cached||network&&kit.allowPaid)
      const wantMark=['board','reviewed'].includes(current?.origin)&&!store.hasWordmark(source)
      const wantSquare=approval?.icon&&current?.origin==='board'
      if(current&&!wantKit&&!wantMark&&!wantSquare)return
      if(!approval&&!source.domain&&!cached&&!canSearch&&['pinpoint','smartrecruiters','workable'].includes(candidate.ats))return
      // Restarting the presentation worker has a cost. Distinguish new
      // metadata from a no-op, even when the small tile is unchanged.
      const signature=()=>[store.brand(source.brandKey)?.id,store.hasKit(source),
        store.hasIntro(source),store.hasSite(source),store.hasWordmark(source)].join('|')
      const before=signature()
      const profile=await trial.profile(source,candidate,signal)
      if(!profile||profile.name!==source.name||profile.domain!==source.domain)return
      const icon=await logoFor(source,signal,{profile})
      if(icon)onIcon(source.brandKey,icon)
      return before!==signature()
    }catch{
      // Keep the listing, search and receipt usable if an image is unavailable.
    }
  }

  async function completeKit({source,round},signal){
    if(!kit.allowPaid||![1,2].includes(round)||signal.aborted||!store.claimKit(source,round))return false
    if(forbidden('https://'+source.domain+'/'))return false
    const result=await fetchKit(source,signal,round)
    return !!result&&store.saveKit(source,result)
  }
  return {seed,boardAssets,logoFor,repairIcon,forbidden,completeKit}
}
