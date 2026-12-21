// An operator can authorize one reviewed board and one product. Never
// spread provider settings from a submission or inherit a process budget.
import {DatabaseSync} from 'node:sqlite'
import {join} from 'node:path'
import {isDeepStrictEqual} from 'node:util'
import {domainName,logoAllowance,profileAllowance,resolveBrand,resolveProfile} from '../brand.mjs'
import {employerDomain} from '../registry.mjs'
import {asSource} from '../snapshot.mjs'
import {openInbox} from '../store.mjs'

const fields=new Set(['mode','board','domain','credits','token','request'])

export function operatorArtwork(options){
  if(options==null)return null
  const {mode,board,domain,credits,token,request}=Object.assign(Object.create(null),options)
  if(Object.keys(options).some(k=>!fields.has(k))||!['kit','logo'].includes(mode)||
    typeof board!=='string'||!board||!domain||domainName(domain)!==domain||domain.startsWith('www.')||
    !Number.isSafeInteger(credits)||credits<0||token!==undefined&&typeof token!=='string'||
    request!==undefined&&typeof request!=='function')throw TypeError('Invalid operator artwork permission')
  const kit=mode==='kit'
  const {limit}=kit?profileAllowance({MAP_INTAKE_BRAND_CREDITS:credits,LOGO_DEV_SECRET_KEY:token}):
    logoAllowance({MAP_INTAKE_LOGO_CREDITS:credits,LOGO_DEV_SECRET_KEY:token})
  if(!limit)return null

  let verified
  return {
    board,
    // Observe the existing reader's successful identity check. A previous
    // binding alone cannot override a conflicting website in this ATS read.
    observe(store){
      return {...store,bindBrand(source,host,name){
        const owner=store.bindBrand(source,host,name)
        if(owner&&source.url===board&&host===domain)verified={source,name}
        return owner
      }}
    },
    async resolve({directory,reading,reviewed,renew,signal,assertCurrent}){
      if(!verified||!reading.cards.length||!isDeepStrictEqual(verified.source,asSource(reading)))return
      const {source,name}=verified
      if(reading.cards.some(c=>c.employer.website&&employerDomain(c.employer.website)!==domain))return

      // Publication has already validated the complete local handoff. Renew
      // before the final approval check. A review can change while waiting.
      await renew()
      const approval=reviewed?.(source)
      if(approval?.domain!==domain||(approval.brandName||source.name)!==name)return
      const store=openInbox(directory)
      let db
      try{
        const owner=store.brandSource(source)
        if(owner.brandConflict||owner.domain!==domain||owner.brandName!==name||store.hasKit(owner))return
        const icon=store.brand(owner.brandKey)
        if(icon&&(!kit||icon.origin==='logo.dev'))return
        db=new DatabaseSync(join(directory,'inbox.sqlite'),{readOnly:true})
        const prior=db.prepare('SELECT 1 FROM spend WHERE domain=? UNION ALL SELECT 1 FROM kit WHERE domain=? OR board=?')
        const used=()=>prior.get(domain,domain,owner.brandKey)
        function reserve(host){
          assertCurrent()
          if(host!==domain||signal.aborted||used())return false
          // The logo ledger already refuses a kit reservation. Recheck
          // the opposite direction after claiming a kit to fence a writer
          // that reserved a logo between our read and the atomic insert.
          return kit?store.reserveKit(domain,limit)&&!used():store.reserve(domain,limit)
        }
        const access={allowPaid:true,token,request,signal,reserve}
        // No domain search, fallback purchase or deferred 202 retry.
        const result=kit?await resolveProfile(domain,{...access,name}):await resolveBrand(domain,access)
        assertCurrent()
        if(!result||signal.aborted)return
        if(kit)store.saveKit(owner,result)
        else store.saveBrand(owner.brandKey,result)
      }finally{db?.close();store.close()}
    }
  }
}
