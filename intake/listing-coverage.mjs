import {createHash} from 'node:crypto'
import {isProxy} from 'node:util/types'

const fields=['source_key','instant','stop','complete','readers_commit','code','included','cards','cards_sha256']
const board=/^board\nclearcompany\n(?:[a-z]{2})?\n([^\n]+)$/
const guid=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/
const hash=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value)
const emptyFile=createHash('sha256').digest('hex')
const fitsSize=row=>(row.index.size===0)===(row.cards_sha256===emptyFile)
const isStop=value=>typeof value==='string'&&value.trim().length>0
const check=ok=>{if(!ok)throw Error()}

function field(object,key){
  const entry=Object.getOwnPropertyDescriptor(object,key)
  check(entry&&Object.hasOwn(entry,'value'))
  return entry.value
}

function list(value){
  return !isProxy(value)&&Array.isArray(value)&&Reflect.ownKeys(value).length===value.length+1
}

function unique(values,posting){
  check(list(values))
  const ids=new Set()
  for(let i=0;i<values.length;i++){
    const id=field(values,i)
    check(typeof id==='string'&&(posting?guid.test(id):/^\S+$/.test(id)))
    ids.add(id)
  }
  return ids
}

function attempt(row){
  check(row&&typeof row==='object'&&!isProxy(row)&&!Array.isArray(row))
  const proto=Object.getPrototypeOf(row)
  check((proto===null||proto===Object.prototype)&&Reflect.ownKeys(row).length===fields.length)
  const data=Object.create(null)
  for(const name of fields)data[name]=field(row,name)
  const {source_key,instant,complete,stop,code,readers_commit,included,cards,cards_sha256}=data
  const source=typeof source_key==='string'&&board.exec(source_key)
  check(source&&guid.test(source[1]))
  check(typeof instant==='string'&&/^(?!0000)\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(instant)&&
    new Date(instant).toISOString()===instant.slice(0,-1)+'.000Z')
  check(typeof complete==='boolean'&&(stop===null||isStop(stop)))
  check(hash(code)&&hash(cards_sha256)&&typeof readers_commit==='string'&&/^[a-f0-9]{40}$/.test(readers_commit))
  const ids=unique(included,true),index=unique(cards,false)
  // ClearCompany omits adapter facts from collect's journal. Even a multiple
  // of 100 cannot distinguish a cap from a provisional end or quarantine.
  const counts={observed:ids.size,indexed:index.size,duplicateIds:included.length-ids.size,
    duplicateCards:cards.length-index.size,declared:null,capped:null,badIds:null}
  return {source_key,instant,complete,code,readers_commit,cards_sha256,ids,index,counts}
}

function common(left,right){
  let n=0
  for(const id of left)if(right.has(id))n++
  return n
}

function compare(a,b){
  const previous=a.counts,current=b.counts
  // Posting GUIDs and index card IDs are different namespaces. At most one
  // retained card per distinct observed posting can be explained by this walk.
  const ids=common(a.ids,b.ids),cards=common(a.index,b.index)
  return {previous,current,unseenIds:previous.observed-ids,newIds:current.observed-ids,
    unseenCards:previous.indexed-cards,newCards:current.indexed-cards,
    carriedAtLeast:Math.max(0,cards-current.observed)}
}

/** Pass two closed ClearCompany collect reading lines in either order.
 * Keep the nine original fields, including both ID arrays with multiplicity.
 * Exclude non-reading records. Never pool attempts or substitute a card file
 * from another instant. The pinned adapter always reports complete=false.
 * A comparison never authorizes retirement or contact. */
export function listingCoverage(pair){
  let stopped=false
  const hold=(reason,counts=null)=>stopped?{decision:'pause',reason:'stop',counts}:{decision:'hold',reason,counts}
  try{
    check(list(pair)&&pair.length===2)
    const rows=[field(pair,0),field(pair,1)]
    // Preserve a refusal even if other evidence is incomplete or incompatible.
    stopped=rows.some(row=>row&&typeof row==='object'&&!isProxy(row)&&
      isStop(Object.getOwnPropertyDescriptor(row,'stop')?.value))
    const left=attempt(rows[0]),right=attempt(rows[1])
    if(left.source_key!==right.source_key)return hold('different-source')
    if(left.instant===right.instant)return hold('same-instant')
    const [a,b]=left.instant<right.instant?[left,right]:[right,left]
    // Keep individual counts across reader changes without inferring losses.
    if(a.code!==b.code||a.readers_commit!==b.readers_commit){
      return hold('different-reader',{previous:a.counts,current:b.counts,
        unseenIds:null,newIds:null,unseenCards:null,newCards:null,carriedAtLeast:null})
    }
    const counts=compare(a,b)
    const {previous,current,unseenIds,newIds,unseenCards,newCards}=counts
    if(stopped)return hold('stop',counts)
    if(previous.duplicateCards||current.duplicateCards)return hold('duplicate-cards',counts)
    if(previous.duplicateIds||current.duplicateIds)return hold('duplicate-ids',counts)
    // Empty NDJSON is zero bytes. Equal hashes require equal card sets,
    // while content edits can change the hash without changing any ID.
    if(!fitsSize(a)||!fitsSize(b)||a.cards_sha256===b.cards_sha256&&(unseenCards||newCards)){
      return hold('inconsistent-digest',counts)
    }
    if(previous.observed>previous.indexed||current.observed>current.indexed)return hold('index-shortfall',counts)
    if(previous.observed<previous.indexed||current.observed<current.indexed)return hold('index-surplus',counts)
    if(unseenIds!==unseenCards||newIds!==newCards)return hold('identity-mismatch',counts)
    if(!a.complete||!b.complete)return hold(unseenIds?'coverage-gap':'coverage-unproven',counts)
    return {decision:'compare',reason:current.observed<previous.observed?'inventory-decrease':'comparable',counts}
  }catch{
    return hold('insufficient-evidence')
  }
}
