// An inbox receipt can outlive a Map supplement. At catalog rollover, keep
// the approved company URLs, but derive membership from today's listings.
// This batch-only step never adds, reactivates or changes an official card.
import {isAbsolute} from 'node:path'
import {isProxy} from 'node:util/types'
import {publication,listedCards,sourceRows} from '../catalog-source.mjs'
import {registryPresence} from './registry-presence.mjs'
import {validBrandBoard} from './company-keys.mjs'
import {registryKeyCoordinates} from './registry-delivery.mjs'

const requireValue=valid=>{if(!valid)throw Error()}
const fields=['key','board','id','domain','name','slug','oldSlug']
const legacyBoard=source=>source.ats+':'+source.board

// The operator passes a closed JSON projection after verifying the private
// receipt and the review inventory. Never copy unrelated receipt fields.
function selectedCompanies(rows){
  requireValue(Array.isArray(rows)&&!isProxy(rows)&&rows.length>0&&rows.length<=200)
  const wanted=new Map(),claims=new Set()
  for(let i=0;i<rows.length;i++){
    const item=Object.getOwnPropertyDescriptor(rows,i)?.value
    requireValue(item&&typeof item==='object'&&!isProxy(item))
    const record={}
    for(const field of fields){
      const value=Object.getOwnPropertyDescriptor(item,field)?.value
      requireValue(typeof value==='string'&&value.length<=1024&&value.trim()===value&&value.length)
      record[field]=value
    }
    const {key,board,...company}=record
    requireValue(registryKeyCoordinates(key)&&validBrandBoard(board)&&!wanted.has(key)&&!claims.has(board))
    const [,ats,,account]=key.split('\n')
    requireValue(board.startsWith(ats+':')&&board.slice(ats.length+1).toLowerCase()===account.toLowerCase())
    claims.add(board)
    wanted.set(key,{...company,board})
  }
  return wanted
}

/**
 * Select active, unambiguous accounts for carryReviewedCompanies. The
 * registry's sourceKey includes region, but the existing brand index keys
 * use only ATS and account. Refuse collisions before creating any mapping.
 * expected is private input for verifyCompanyBindings, including fresh IDs.
 */
export function publishedCompanies({dir,hash,reviewed,sourceKey}={}){
  try{
    requireValue(isAbsolute(dir))
    const wanted=selectedCompanies(reviewed)
    const cut={dir,...publication(dir)}
    requireValue(cut.hash===hash)
    const totals=registryPresence({publication:cut,sourceKey,keys:[...wanted.keys()]})
    if(!totals.active)return {selected:[],expected:[],totals}

    const active=new Map(),counts=new Map()
    for(const part of cut.index.source_files){
      for(const row of sourceRows(dir,part)){
        if(!row.listed)continue
        const board=legacyBoard(row)
        counts.set(board,(counts.get(board)??0)+1)
        const key=sourceKey(row)
        if(!wanted.has(key))continue
        const company=wanted.get(key)
        requireValue(company.board===board&&!active.has(board))
        active.set(board,{company,key,listed:row.listed,refs:[]})
      }
    }
    requireValue(active.size===totals.active)
    for(const board of active.keys())requireValue(counts.get(board)===1)

    const identifiers=new Set()
    for(const part of cut.index.shards){
      for(const card of listedCards(dir,part)){
        const match=active.get(legacyBoard(card.source))
        if(!match)continue
        requireValue(card.source.kind==='employer_board'&&sourceKey(card.source)===match.key)
        requireValue(card.employer.name===match.company.name)
        requireValue(typeof card.id==='string'&&/^jc_[a-f0-9]{24}$/.test(card.id)&&!identifiers.has(card.id))
        identifiers.add(card.id)
        match.refs.push(card.id)
      }
    }
    requireValue(identifiers.size===totals.listed)
    const selected=[],expected=[]
    for(const company of wanted.values()){
      const match=active.get(company.board)
      if(!match)continue
      requireValue(match.refs.length===match.listed)
      selected.push(company)
      expected.push({...company,refs:match.refs})
    }
    return {selected,expected,totals}
  }catch{
    // Keep submitted URLs and accounts out of build logs.
    throw Error('Cannot reconcile reviewed company pages with this publication')
  }
}
