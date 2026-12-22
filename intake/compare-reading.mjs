import {isDeepStrictEqual} from 'node:util'
import {boardEndpoints,samePosting} from './boards.mjs'
import address from '../public/intake.js'

const text=value=>typeof value==='string'&&value.trim().length>0
const fields=new Set(['key','url','profile','linked','cards','complete'])

function blocked(reason){
  return {status:'blocked',reason,added:[],updated:[],removed:[],reading:null}
}

// Only accept the two reading envelopes. In particular a partial result,
// error or page of cards must never be treated as evidence of withdrawals.
function envelope(row){
  return row&&Object.getPrototypeOf(row)===Object.prototype&&Object.keys(row).every(key=>fields.has(key))&&
    (!Object.hasOwn(row,'complete')||row.complete===true)&&Array.isArray(row.cards)&&
    text(row.key)&&text(row.url)&&text(row.profile?.name)&&(row.profile.domain==null||text(row.profile.domain))&&
    (row.linked===undefined||typeof row.linked==='boolean')
}

function validDate(value){
  return typeof value==='string'&&/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z$/.test(value)&&
    Number.isFinite(Date.parse(value))&&new Date(value).toISOString().slice(0,10)===value.slice(0,10)
}

function index(row,source,previous){
  const ids=new Map(),urls=new Map(),postings=new Map()
  for(const card of row.cards){
    if(typeof card?.id!=='string'||!/^jc_[a-f0-9]{24}$/.test(card.id)||!text(card.url)||!text(card.title)||
      !Array.isArray(card.locations)||!Array.from(card.locations).every(text)||
      card.listing?.state!=='listed'||!validDate(card.listing.first_seen_at)||
      card.employer?.name!==row.profile.name||card.source?.kind!=='employer_board'||
      !text(card.source.posting_id))return {error:'invalid-card'}
    const url=new URL(card.url)
    if(url.href!==card.url||url.hash||!samePosting(card,row.url,source)||
      source.ats==='ashby'&&!address.searchLink(card.url)?.job)return {error:'source-conflict'}

    // A query or trailing slash cannot make a second posting on these ATS.
    // Keep the original URL for exact link continuity across readings.
    const path=url.origin+url.pathname.replace(/\/$/,'')
    const posting=card.source.posting_id
    if(ids.has(card.id)||urls.has(path)||postings.has(posting))return {error:'duplicate-posting'}
    if(previous){
      const old=previous.ids.get(card.id)
      // The three lookups must all be absent or point to the same old card.
      if(old!==previous.urls.get(path)||old!==previous.postings.get(posting)||old&&old.url!==card.url)
        return {error:'posting-collision'}
    }
    ids.set(card.id,card)
    urls.set(path,card)
    postings.set(posting,card)
  }
  return {ids,urls,postings}
}

/**
 * The caller supplies the current activeDelivery row and a fresh, unfiltered
 * result from the read function returned by registryReader for that board.
 * Rely on its policy, completeness, checkCard and registry key checks. Pass
 * null on failure or an incomplete read. A sliced array is indistinguishable
 * here from genuine withdrawals.
 *
 * For changed, check policy and cross-board collisions, replace just this
 * row in the ordered readings and pass them to stageReadings on the closed
 * primary. Skip unchanged, retain the active version on blocked and require
 * explicit review for empty. Never backdate additions to accommodate a
 * writer that only supports initial batches.
 */
export function compareReading(previous,observed){
  try{
    if(!envelope(previous)||!previous.cards.length||!envelope(observed))return blocked('invalid-reading')
    if(previous.cards.length>500||observed.cards.length>500)return blocked('limit')
    const {key,url,profile:{name,domain},linked=false}=previous
    const source=previous.cards[0]?.source
    if(observed.key!==key||observed.url!==url||observed.profile.name!==name||
       (observed.profile.domain??null)!==(domain??null)||!boardEndpoints(url,source))
      return blocked('source-conflict')
    const before=index(previous,source)
    if(before.error)return blocked(before.error)
    const after=index(observed,source,before)
    if(after.error)return blocked(after.error)
    const added=[],updated=[],removed=[],cards=[]
    for(const [id,old] of before.ids){
      const fresh=after.ids.get(id)
      if(!fresh){removed.push(id);continue}
      // A fresh collection starts from an empty registry. Reuse the entire
      // old listing for comparison so the read clock cannot create an edit.
      if(isDeepStrictEqual(old,{...fresh,listing:old.listing}))cards.push(old)
      else{
        updated.push(id)
        cards.push({...fresh,listing:{...fresh.listing,first_seen_at:old.listing.first_seen_at}})
      }
    }
    removed.sort()
    if(!after.ids.size)return {status:'empty',reason:'empty-board',added,updated,removed,reading:null}
    for(const id of after.ids.keys())if(!before.ids.has(id))added.push(id)
    for(const id of added.sort())cards.push(after.ids.get(id))
    updated.sort()
    const changed=added.length+updated.length+removed.length>0
    // Keep the approved identity. Fresh profile artwork and reader-only
    // metadata cannot be restored by the sealed delivery.
    const reading=structuredClone({key,url,profile:{name,domain},linked,cards})
    return {status:changed?'changed':'unchanged',reason:changed?'postings-changed':'same-postings',
      added,updated,removed,reading}
  }catch{
    return blocked('invalid-reading')
  }
}
