import {isDeepStrictEqual} from 'node:util'
import {isProxy} from 'node:util/types'
import {compareReading} from './compare-reading.mjs'
import {registryKeyCoordinates} from './registry-delivery.mjs'

const review=()=>({status:'review',postings:0,shifted:0})

// Inspect plain data before handing it to the comparator. A getter must not
// supply different evidence to the identity and observation checks.
function plain(value,parents=new Set()){
  if(value===null||typeof value!=='object')return !['function','symbol'].includes(typeof value)
  if(isProxy(value)||parents.has(value))return false
  const array=Array.isArray(value),proto=Object.getPrototypeOf(value)
  if(array?proto!==Array.prototype:proto!==Object.prototype&&proto!==null)return false
  const keys=Reflect.ownKeys(value)
  if(array&&keys.length!==value.length+1)return false
  parents.add(value)
  for(const [i,key] of keys.entries()){
    if(array&&key==='length')continue
    if(typeof key!=='string'||array&&key!==String(i))return false
    const field=Object.getOwnPropertyDescriptor(value,key)
    if(!field.enumerable||!Object.hasOwn(field,'value')||!plain(field.value,parents))return false
  }
  parents.delete(value)
  return true
}

// Whole UTC seconds are fixed width. Drop trailing fractional zeroes only,
// so a later digit still orders observations below millisecond precision.
function instant(value){
  const match=typeof value==='string'&&
    /^((?!0000)\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(?:\.(\d+))?(?:Z|\+00:00)$/.exec(value)
  if(!match||new Date(match[1]+'Z').toISOString()!==match[1]+'.000Z')throw Error()
  const fraction=match[2]??''
  let end=fraction.length
  while(end&&fraction[end-1]==='0')end--
  return match[1]+fraction.slice(0,end)
}

function content({listing:{first_seen_at,...listing},...card}){
  return {...card,listing}
}

// A sealed profile can lack the reader's organization ID. A fresh reader
// can lack the prior link decision. Explicit contradictions still matter.
function agreeIfPresent(left,right,key){
  return !Object.hasOwn(left,key)||!Object.hasOwn(right,key)||left[key]===right[key]
}

function validDates({posted_on,listing},observed,limit){
  if(listing.missing_since!=null)return false
  // An ad may predate either reading. Its date is never an observation.
  if(posted_on!=null){
    if(typeof posted_on!=='string')return false
    const posted=posted_on.length===10?posted_on+'T00:00:00Z':posted_on
    if(instant(posted)>limit)return false
  }
  if(listing.last_seen_at!=null){
    const last=instant(listing.last_seen_at)
    if(last<observed||last>limit)return false
  }
  return true
}

/**
 * Describe one pair of caller-verified complete readings after close.
 * Keep both original clocks. This verdict grants no publication rights.
 */
export function describeIndependentReading(input){
  try{
    if(!input||!plain(input)||Object.keys(input).length!==3||
       !['previous','current','cutoff'].every(k=>Object.hasOwn(input,k)))return review()
    const {previous,current,cutoff}=input
    const limit=instant(cutoff)
    if(compareReading(previous,current).status!=='unchanged')return review()
    const board=registryKeyCoordinates(previous.key)
    if(!board||previous.key!==current.key||previous.url!==current.url||
       previous.profile.name!==current.profile.name||
       (previous.profile.domain??null)!==(current.profile.domain??null)||
       !agreeIfPresent(previous.profile,current.profile,'id')||
       !agreeIfPresent(previous,current,'linked'))return review()

    const prior=new Map(previous.cards.map(card=>[card.id,card]))
    let shifted=0
    for(const card of current.cards){
      const old=prior.get(card.id)
      if(!old||!isDeepStrictEqual(content(old),content(card)))return review()
      prior.delete(card.id)
      const {ats,region,board:account}=card.source
      if(ats!==board.ats||(region??'')!==board.region||
         current.key!==['board',ats,board.region,account.toLowerCase()].join('\n'))return review()

      const before=instant(old.listing.first_seen_at),after=instant(card.listing.first_seen_at)
      if(after<before||after>limit||!validDates(card,after,limit))return review()
      if(after>before)shifted++
    }
    if(prior.size)return review()
    return {status:shifted?'later-observation':'same',postings:current.cards.length,shifted}
  }catch{
    return review()
  }
}
