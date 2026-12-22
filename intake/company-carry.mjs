// The caller has already checked the private receipt and the active regional
// source. Only its literal ATS:account is present in the brand index.
import {isDeepStrictEqual} from 'node:util'
import {isProxy} from 'node:util/types'
import {domainName,profileSlug,validBrandBoard} from './company-keys.mjs'

const check=ok=>{if(!ok)throw Error()}
const fields=['id','name','domain','slug','oldSlug','board']
const route=s=>/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(s)&&!/^(world|remote|country-.*)$/.test(s)
const record=value=>value!==null&&typeof value==='object'&&!isProxy(value)&&!Array.isArray(value)&&
  [Object.prototype,null].includes(Object.getPrototypeOf(value))

function field(object,key){
  const entry=Object.getOwnPropertyDescriptor(object,key)
  check(entry?.enumerable&&Object.hasOwn(entry,'value'))
  return entry.value
}

// Read only own data properties. A getter, custom iterator or coercion must
// never get an opportunity to change the batch being approved.
function selection(list){
  check(!isProxy(list)&&Array.isArray(list)&&list.length>=1&&list.length<=200&&
    Reflect.ownKeys(list).length===list.length+1)
  const ids=new Map(),domains=new Map(),boards=new Set(),paths=new Set(),providers=new Set()
  for(let i=0;i<list.length;i++){
    const row=field(list,i)
    check(record(row)&&Reflect.ownKeys(row).length===fields.length)
    const [id,name,domain,slug,oldSlug,board]=fields.map(key=>{
      const value=field(row,key)
      check(typeof value==='string'&&value.isWellFormed()&&value&&value.trim()===value)
      return value
    })
    check(/^[a-f0-9]{20}$/.test(id)&&name.length<=150&&!/[\x00-\x1f\x7f<>]|:\/\//.test(name)&&
      domainName(domain)===domain&&!domain.startsWith('www.')&&/\.[a-z]{2,}$/.test(domain)&&
      validBrandBoard(board)&&route(slug)&&route(oldSlug)&&oldSlug===profileSlug(name,id)&&slug!==oldSlug)
    check(!ids.has(id)&&!domains.has(domain)&&!boards.has(board)&&!paths.has(slug)&&!paths.has(oldSlug))
    const item={id,name,domain,slug,oldSlug,board}
    ids.set(id,item)
    domains.set(domain,item)
    boards.add(board)
    paths.add(slug).add(oldSlug)
    providers.add('board:'+id)
  }
  return {ids,domains,boards,paths,providers}
}

function exact({id,name,domain,slug,oldSlug,board},{identity,approval}){
  const {reviewedAt,banner,bio}=approval
  check(typeof reviewedAt==='string'&&/^\d{4}-\d\d-\d\d$/.test(reviewedAt)&&
    new Date(reviewedAt).toISOString().slice(0,10)===reviewedAt&&
    typeof banner==='boolean'&&typeof bio==='boolean')
  const expected={name,domain,reviewedAt,banner,bio}
  if(Object.hasOwn(approval,'initials')){
    check(typeof approval.initials==='string'&&/^[A-Z]{1,2}$/.test(approval.initials))
    expected.initials=approval.initials
  }
  check(isDeepStrictEqual(approval,expected)&&isDeepStrictEqual(identity,{
    id,name,slug,domains:[domain],aliases:[],boards:[board],oldSlugs:[oldSlug],
    provider:'board:'+id,reviewedAt,banner,bio,status:'verified'
  }))
}

const free=(keys,claimed)=>keys===undefined||Array.isArray(keys)&&keys.every(key=>!claimed.has(key))

// Index only the requested bindings. Historical rows can have several boards,
// redirects and domains, even while absent from the current publication.
function bindings(inventory,{ids,domains,boards,paths,providers}){
  check(record(inventory))
  const identities=field(inventory,'identities')
  const approved=field(inventory,'approved'),verified=field(inventory,'verified')
  check(Array.isArray(identities)&&Array.isArray(approved)&&record(verified))
  const found=new Map()
  for(const identity of identities){
    check(record(identity))
    const item=ids.get(identity.id)
    if(!item){
      check(!providers.has(identity.provider)&&!paths.has(identity.slug)&&free(identity.oldSlugs,paths)&&
        free(identity.domains,domains)&&free(identity.boards,boards))
      continue
    }
    check(!found.has(item))
    found.set(item,{identity})
  }
  for(const approval of approved){
    check(record(approval))
    const item=domains.get(approval.domain)
    if(!item){
      check(!domains.has(approval.resolved))
      continue
    }
    const pair=found.get(item)
    check(pair&&!pair.approval)
    pair.approval=approval
  }
  // An override in either direction reserves the pair, even without a row.
  for(const [board,domain] of Object.entries(verified)){
    const item=domains.get(domain)
    if(item||boards.has(board))check(item&&item.board===board&&found.has(item))
  }
  for(const [item,pair] of found){
    check(pair.approval&&Object.hasOwn(verified,item.board)&&verified[item.board]===item.domain)
    exact(item,pair)
  }
  return found
}

export function carryReviewedCompanies(options){
  try{
    check(record(options))
    const chosen=selection(field(options,'selected'))
    const base=field(options,'base')
    const source=bindings(field(options,'reviewed'),chosen)
    check(source.size===chosen.ids.size)
    const current=bindings(base,chosen)
    const identities=[...base.identities],approved=[...base.approved],verified={...base.verified}
    for(const item of chosen.ids.values()){
      const pair=source.get(item)
      if(current.has(item)){
        check(isDeepStrictEqual(current.get(item),pair))
        continue
      }
      identities.push(pair.identity)
      approved.push(pair.approval)
      verified[item.board]=item.domain
    }
    return structuredClone({identities,approved,verified})
  }catch{
    const error=Error('Invalid reviewed company selection')
    error.stack=error.toString()
    throw error
  }
}
