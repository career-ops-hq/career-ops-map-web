// Private, synchronous selection only. A matching file digest proves which
// bytes were supplied. The operator owns the send record and any later receipt.
import {createHash} from 'node:crypto'
import {isProxy} from 'node:util/types'
import address from '../../public/intake.js'
import {discoveryEvidence} from '../discovery-evidence.mjs'
import {dayProposal} from './day.mjs'

const inboxSource='buzón web o CLI de career-ops'
const limit=200
const check=ok=>{if(!ok)throw Error()}

function field(value,key){
  const entry=Object.getOwnPropertyDescriptor(value,key)
  check(entry?.enumerable&&Object.hasOwn(entry,'value'))
  return entry.value
}

function record(value,fields,optional){
  check(value&&typeof value==='object'&&!isProxy(value)&&!Array.isArray(value))
  const proto=Object.getPrototypeOf(value)
  check(proto===Object.prototype||proto===null)
  if(optional&&Object.hasOwn(value,optional))fields=[...fields,optional]
  check(Reflect.ownKeys(value).length===fields.length)
  for(const key of fields)field(value,key)
  return value
}

function list(value){
  check(!isProxy(value)&&Array.isArray(value)&&Object.getPrototypeOf(value)===Array.prototype&&
    Reflect.ownKeys(value).length===value.length+1)
  for(let i=0;i<value.length;i++)field(value,i)
  return value
}

// Match the private markers in dayProposal for older three-column files.
// A public URL is evidence only for that address. Never infer a board key.
const receipt=/(?:^|[^\w-])(?:[\w-]{32}|[a-f0-9]{64}|(?:receipts?|tickets?)(?:[._:-][\w-]+)?)(?![\w-])/i
const fixture=/^(?:test(?:ing)?|example(?:co)?|localhost|demo|sandbox|staging|placeholder)(?:\d+|[-_].*)?$/i

function page(value){
  check(value.length<=4096)
  const site=URL.parse(value)
  check(site?.protocol==='https:'&&!site.port&&(value===site.origin||value===site.origin+site.pathname))
  const path=decodeURIComponent(site.pathname).normalize('NFKC')
  check(!receipt.test(site.hostname+path)&&!site.hostname.split('.').some(s=>fixture.test(s))&&
    !path.split('/').some(s=>fixture.test(s)))
  const parts={}
  address.boardAddress(value,parts)
  return parts.board
}

function unkeyed(url,name,evidence){
  check(page(url)===url)
  if(name){
    const visible=name.normalize('NFKC').trim()
    check(name.trim()===name&&visible&&!/^[=+−"'/\\-]|^[a-z]:[\\/]|@|:\/\/|www\./i.test(visible)&&
      !receipt.test(visible)&&!/\p{Nd}(?:[\s().+/\p{Pd}]*\p{Nd}){6}/u.test(visible))
  }
  if(evidence)check(!page(evidence)&&!address.searchLink(evidence)?.job)
  const {candidates}=discoveryEvidence([{channel:'directory',url,evidence:evidence||url}])
  check(candidates[0]?.url===url)
}

function exclusions(day,history){
  const urls=new Set(),keys=new Set()
  for(const file of list(history)){
    const {kind,content,digest}=record(file,['kind','content','digest'],'keys')
    check((kind==='inbox'||kind==='public')&&typeof content==='string'&&content.isWellFormed()&&
      createHash('sha256').update(content,'utf8').digest('hex')===digest&&content.endsWith('\n'))
    const lines=content.slice(0,-1).split('\n')
    const aligned=Object.hasOwn(file,'keys')?list(file.keys):null
    check(!aligned||aligned.length===lines.length)
    for(const [i,line] of lines.entries()){
      const cells=line.split('\t')
      check(cells.length===3&&cells.every(s=>!/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]/u.test(s)))
      const [url,name,source]=cells
      check(kind==='inbox'?source===inboxSource:source!=='')
      const evidence=kind==='public'?source:''
      if(aligned){
        check(typeof aligned[i]==='string'&&aligned[i].length<=1024&&/^[\x00-\x7f]+$/.test(aligned[i]))
        const key=aligned[i].toLowerCase()
        // Check the actual pair, including region, wherever the local policy
        // knows the ATS. Legacy exports allow a blank name. Use the channel
        // solely to exercise the pair validator, never to populate a row.
        dayProposal({day,rows:[{key,url,name:name||kind,origin:kind,evidence}],delivered:[]})
        keys.add(key)
      }else unkeyed(url,name,evidence)
      urls.add(url.toLowerCase())
    }
  }
  return {urls,keys}
}

function cut(input){
  const {day,rows,history}=record(input,['day','rows','history'])
  // Conflicts in a covered row, a losing citation or the tail still matter.
  const all=dayProposal({day,rows,delivered:[]})
  const {urls,keys}=exclusions(day,history)
  const unique=new Map()
  // Keep the first position within each channel. As in dayProposal, the
  // empty inbox citation wins, then the ordinally first public citation.
  for(const origin of ['inbox','public']){
    for(const row of rows){
      if(row.origin!==origin)continue
      const prior=unique.get(row.key)
      if(!prior||row.evidence<prior.evidence)unique.set(row.key,row)
    }
  }
  const selected=[],remaining=[],covered=[]
  for(const row of unique.values()){
    if(urls.has(row.url.toLowerCase())||keys.has(row.key.toLowerCase()))covered.push(row)
    else if(selected.length<limit)selected.push(row)
    else remaining.push(row)
  }
  const proposal=!selected.length?null:selected.length===all.keys.length?all:
    dayProposal({day,rows:selected,delivered:[]})
  return {proposal,remaining,covered}
}

/**
 * History contains the exact UTF-8 TSV strings and optional verified keys
 * in each file's line order. Both output lists contain current rows only.
 * Select up to 200 distinct boards in stable inbox-first order. The proposal
 * uses dayProposal's canonical order within each file, or null if empty.
 */
export function dayCut(input){
  try{return cut(input)}catch{
    const error=TypeError('Invalid day cut')
    error.stack=error.toString()
    throw error
  }
}
