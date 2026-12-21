// Pure projection of the Studio's verified selection. The coordinator still
// certifies each key/URL pair against the registry and owns the daily receipt.
import {isProxy} from 'node:util/types'
import address from '../../public/intake.js'
import {additionalEndpoints} from '../board-targets.mjs'
import {discoveryEvidence} from '../discovery-evidence.mjs'
import {registryKeyCoordinates} from '../registry-delivery.mjs'

const inboxSource='buzón web o CLI de career-ops'
const fields=['key','url','name','origin','evidence']
const check=ok=>{if(!ok)throw Error()}
const invisible=/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]/u
const receipt=/(?:^|[^\w-])(?:[\w-]{32}|[a-f0-9]{64}|(?:receipts?|tickets?)(?:[._:-][\w-]+)?)(?![\w-])/i
const fixture=/^(?:test(?:ing)?|example(?:co)?|localhost|demo|sandbox|staging|placeholder)(?:\d+|[-_].*)?$/i
const direct=new Set(['smartrecruiters','workable','join','jazzhr','teamtailor','personio',
  'recruitee','pinpoint','breezy'])

function field(value,key){
  const entry=Object.getOwnPropertyDescriptor(value,key)
  check(entry?.enumerable&&Object.hasOwn(entry,'value'))
  return entry.value
}

function record(value,keys){
  check(value&&typeof value==='object'&&!isProxy(value)&&!Array.isArray(value))
  const proto=Object.getPrototypeOf(value)
  check((proto===Object.prototype||proto===null)&&Reflect.ownKeys(value).length===keys.length)
  for(const key of keys)field(value,key)
  return value
}

function* list(value){
  check(!isProxy(value)&&Array.isArray(value)&&Object.getPrototypeOf(value)===Array.prototype&&
    Reflect.ownKeys(value).length===value.length+1)
  for(let i=0;i<value.length;i++)yield field(value,i)
}

function boardKey(key,url){
  const coords=registryKeyCoordinates(key)
  check(coords&&!receipt.test(key)&&/^[a-z0-9._-]*$/.test(coords.region))
  const {ats,region}=coords,account=key.split('\n')[3]
  check(/^[a-z0-9._/-]+$/.test(account)&&!fixture.test(account))
  // Catch contradicted pilot coordinates locally. Preserve the exact URL
  // spelling for the registry's independent case-sensitive round trip.
  if(ats==='ashby'||ats==='greenhouse'||ats==='lever'){
    check(ats==='ashby'?!region:region==='us'||region==='eu')
    check(/^[a-z0-9][a-z0-9._-]{0,89}$/.test(account)&&!/^\d+$/.test(account))
    const area=region==='eu'?'eu.':''
    const host=ats==='ashby'?'jobs.ashbyhq.com':ats==='lever'?'jobs.'+area+'lever.co':
      'job-boards.'+area+'greenhouse.io'
    if(url)check(url.toLowerCase()==='https://'+host+'/'+account)
  }else if(url&&direct.has(ats)){
    check(additionalEndpoints(url.toLowerCase(),{ats,region:region||undefined,board:account}))
  }
  return key
}

function company(name){
  check(typeof name==='string'&&name&&name.isWellFormed()&&name.trim()===name&&!invisible.test(name))
  const visible=name.normalize('NFKC').trim()
  check(visible&&!/^[=+−"'/\\-]|^[a-z]:[\\/]|@|:\/\/|www\./i.test(visible)&&!receipt.test(visible)&&
    !/\p{Nd}(?:[\s().+/\p{Pd}]*\p{Nd}){6}/u.test(visible))
}

function page(value){
  check(typeof value==='string'&&value.length<=4096&&value.isWellFormed())
  const site=URL.parse(value)
  // Comparing the original spelling also catches empty ? and #, stripped
  // credentials, default ports, dot segments and repaired whitespace.
  check(site?.protocol==='https:'&&!site.port&&(value===site.origin||value===site.origin+site.pathname))
  const path=decodeURIComponent(site.pathname).normalize('NFKC')
  check(!receipt.test(site.hostname+path)&&!site.hostname.split('.').some(s=>fixture.test(s))&&
    !path.split('/').some(s=>fixture.test(s)))
  return site
}

function validate(row){
  const {key,url,name,origin,evidence}=record(row,fields)
  company(name)
  const site=page(url),parts={}
  check(address.boardAddress(url,parts)===url&&parts.board===url)
  boardKey(key,url)
  if(origin==='public'){
    const citation=page(evidence),source={}
    address.boardAddress(evidence,source)
    check(citation.href!==site.href&&source.board!==evidence&&!address.searchLink(evidence)?.job)
  }else check(origin==='inbox'&&evidence==='')

  // Reuse the public path and privacy checks, never their URL rewrites.
  // For inbox rows the board itself is checked in both URL slots. Neither
  // the temporary channel nor a derived citation goes into the handoff.
  const {candidates}=discoveryEvidence([{channel:'directory',url,evidence:evidence||url}])
  check(candidates[0]?.url===url)
  return row
}

function proposal(input){
  const {day,rows,delivered}=record(input,['day','rows','delivered'])
  check(typeof day==='string'&&/^(?!0000)\d{4}-\d\d-\d\d$/.test(day)&&
    new Date(day+'T00:00:00Z').toJSON()===day+'T00:00:00.000Z')
  const sent=new Set(),byKey=new Map(),byUrl=new Map()
  for(const key of list(delivered))sent.add(boardKey(key))
  for(const value of list(rows)){
    const row=validate(value)
    const {key,url,name,origin,evidence}=row
    const prior=byKey.get(key),addressKey=url.toLowerCase()
    // Match the ledger's independent URL veto. A delivered row or a losing
    // citation still owns its identity and cannot hide a contradiction.
    check(!byUrl.has(addressKey)||byUrl.get(addressKey)===key)
    byUrl.set(addressKey,key)
    if(prior){
      check(prior.url===url&&prior.name===name)
      if(prior.origin==='inbox'||origin==='public'&&prior.evidence<=evidence)continue
    }
    byKey.set(key,row)
  }

  const result={inbox:'',public:'',keys:[]}
  const keys=[...byKey.keys()].filter(key=>!sent.has(key)).sort()
  // Keep the same three cells and LF as prepareRegistryBatch, whose async
  // registry checks are a separate step. Derive keys and lines together.
  for(const part of ['inbox','public']){
    for(const key of keys){
      const {url,name,origin,evidence}=byKey.get(key)
      if(origin!==part)continue
      result[part]+=[url,name,part==='inbox'?inboxSource:evidence].join('\t')+'\n'
      result.keys.push(key)
    }
  }
  return result
}

export function dayProposal(input){
  try{return proposal(input)}catch{
    const error=TypeError('Invalid day proposal')
    error.stack=error.toString()
    throw error
  }
}
