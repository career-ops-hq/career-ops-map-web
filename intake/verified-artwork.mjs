import {join} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {operatorArtwork} from './bridge/artwork.mjs'
import {prepareCandidateReadings} from './candidate-readings.mjs'
import {employerDomain} from './registry.mjs'
import {asSource} from './snapshot.mjs'
import {openInbox} from './store.mjs'

// A logo-only purchase is keyed by board and has no kit owner. Apply the
// same employer and origin checks as reuseKit before copying a second tile.
function sharedLogo(directory,owner){
  const db=new DatabaseSync(join(directory,'inbox.sqlite'),{readOnly:true})
  try{
    return db.prepare('SELECT m.bytes,m.origin FROM brand_binding b JOIN mark m ON m.domain=b.board '+
      "WHERE b.domain=? AND b.employer=? AND m.origin IN ('logo.dev','cache') LIMIT 1")
      .get(owner.domain,owner.brandName)
  }finally{db.close()}
}

function reusable(directory,store,owner,mode){
  if(store.hasKit(owner)){
    store.reuseKit(owner)
    return true
  }
  const icon=store.brand(owner.brandKey)
  if(icon&&(mode==='logo'||['cache','logo.dev'].includes(icon.origin)))return true
  const cached=store.brand(owner.domain)??sharedLogo(directory,owner)
  if(!cached||!['cache','logo.dev'].includes(cached.origin))return false
  store.replaceBrand(owner.brandKey,{bytes:Buffer.from(cached.bytes),source:cached.origin})
  return true
}

// The caller has reviewed this board and excluded published catalog kits.
// Never use a domain or a previous inbox binding as a substitute for review.
export async function enrichVerifiedArtwork({directory,reading,reviewed,credits=0,token,request,
  assertCurrent,signal=new AbortController().signal,mode='kit'}={}){
  let store,attempted=false,revoked=false
  try{
    if(!(signal instanceof AbortSignal)||signal.aborted||typeof assertCurrent!=='function'||
       !reviewed||typeof reviewed!=='object'||!reviewed.brandName)return {state:'blocked'}
    const [row]=prepareCandidateReadings({readings:[reading],previous:[]})
    const source=asSource(row)
    const {domain,brandName}=reviewed
    const {art}=row.profile
    if(source.domain&&source.domain!==domain||art?.website&&art.website!==domain||
       art?.board&&art.board!==source.url||art?.ats&&art.ats!==row.cards[0].source.ats||
       row.cards.some(c=>c.employer.website&&employerDomain(c.employer.website)!==domain))
      return {state:'blocked'}

    // The operator checks synchronously at reservation and again before
    // saving. A resolver may catch a failed check, so keep revocation final.
    function current(){
      if(revoked||signal.aborted)throw Error('Cancelled artwork')
      revoked=true
      const valid=assertCurrent()
      if(typeof valid?.then==='function'){
        Promise.resolve(valid).catch(()=>{})
        throw TypeError('Expected a synchronous review check')
      }
      if(valid===false||signal.aborted||reviewed.domain!==domain||reviewed.brandName!==brandName||
         reviewed.board!==undefined&&reviewed.board!==source.url)
        throw Error('Expired artwork review')
      revoked=false
    }
    current()
    // Local reuse needs neither a credential nor a network transport.
    const paid=typeof request==='function'&&typeof token==='string'&&token.trim()
    const operator=operatorArtwork({mode,board:source.url,domain,credits:paid?credits:0,token,
      request(url,options){
        current()
        attempted=true
        return request(url,options)
      }})
    store=openInbox(directory)
    const owner=(operator?.observe(store)??store).bindBrand(source,domain,brandName)
    if(!owner||owner.brandConflict)return {state:'blocked'}
    if(reusable(directory,store,owner,mode))return {state:'reused'}
    if(!operator)return {state:'blocked'}

    await operator.resolve({directory,reading:row,reviewed:()=>reviewed,renew:current,assertCurrent:current,signal})
    current()
    // A concurrent writer may have won the reservation and completed first.
    if(reusable(directory,store,owner,mode))return {state:attempted?'stored':'reused'}
    return {state:attempted?'unavailable':'blocked'}
  }catch{
    // Do not leak provider or inbox errors into a job publication.
    return {state:attempted&&!revoked&&!signal?.aborted?'unavailable':'blocked'}
  }finally{store?.close()}
}
