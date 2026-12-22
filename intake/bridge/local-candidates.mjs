// Private, low-priority leads only. A matching URL does not establish
// ownership, freshness, registry eligibility or permission to read.
import address from '../../public/intake.js'
import {domainName} from '../company-keys.mjs'
import {discoveryEvidence} from '../discovery-evidence.mjs'

const check=ok=>{if(!ok)throw Error()}
const maxBytes=256*1024
const maxRows=100
const jsonString=/"(?:[^"\\]|\\.)*"/g

// Keep the Studio's private receipt and fixture markers out of both fields.
const receipt=/(?:^|[^\w-])(?:[\w-]{32}|[a-f0-9]{64}|(?:receipts?|tickets?)(?:[._:-][\w-]+)?)(?![\w-])/i
const fixture=/^(?:test(?:ing)?|example(?:co)?|localhost|demo|sandbox|staging|placeholder|fixture|synthetic|dummy|sample|template|your[-_]?company)(?:\d+|[-_].*)?$/i
const sampleAccount=/^(?:demo|test|example|sample|acme)(?:account|tenant|board|company|corp|org|inc)$/i
const reservedAccount=/^(?:\d+|embed|wday|jobs|careers|api|www|null|undefined|none|nan|unknown|acme|pruebas?|ejemplo|exemple|beispiel)$/i
const nonEmployer=/(?:^|\.)(?:corp|arpa|alt|ts\.net|github\.com|githubusercontent\.com|gitlab\.com|bitbucket\.org|linkedin\.com|forms\.gle|typeform\.com)$/

// Use the common two-label suffixes from community-inbox. This catches
// sibling and parent hosts without claiming to resolve site ownership.
function domain(host){
  const labels=host.split('.')
  const compound=/^(?:ac|co|com|edu|gov|gob|net|org|ne|or|go)\.[a-z]{2}$/.test(labels.slice(-2).join('.'))
  const count=compound?3:2
  check(labels.length>=count)
  return labels.slice(-count).join('.')
}

function page(value){
  const site=new URL(value)
  const path=decodeURIComponent(site.pathname).normalize('NFKC')
  const labels=site.hostname.split('.')
  check(!receipt.test(site.hostname+path)&&!labels.some(s=>/^\d{9,15}$/.test(s)))
  for(const part of [...labels,...path.split('/')])
    check(!fixture.test(part)&&!sampleAccount.test(part)&&!/^forms?(?:[._-]|$)/i.test(part))
  return site
}

// Check the origin alone before interpreting "jobs" as a shared host.
// Subdomain boards may use fixed paths such as JazzHR's /apply.
function checkAccount(board){
  const origin={}
  address.boardAddress(board.origin,origin)
  const shared=!origin.board&&(/^(?:jobs|job-boards|careers|apply)\./.test(board.hostname)||board.hostname==='join.com')
  const account=shared?board.pathname.split('/').at(-1):board.hostname.split('.')[0]
  check(!reservedAccount.test(account))
}

function pair(line){
  check(!line.includes('\r'))
  const row=JSON.parse(line)
  check(row&&Object.hasOwn(row,'url')&&Object.hasOwn(row,'evidence'))
  const {url,evidence}=row
  // JSON.parse keeps the last occurrence of a repeated name. Two string
  // values and their names already account for all four string tokens.
  check(typeof url==='string'&&typeof evidence==='string'&&line.match(jsonString)?.length===4)

  // Validate one pair at a time. Batch normalization or an earlier citation
  // for the same board must never conceal a rewrite on a later line.
  const {candidates:[candidate]}=discoveryEvidence([{channel:'directory',url,evidence}])
  check(candidate?.url===url&&candidate.sources[0].evidence===evidence)
  const board=page(url),citation=page(evidence),target={},source={}
  address.boardAddress(url,target)
  address.boardAddress(evidence,source)
  check(target.board===url&&!source.board)
  checkAccount(board)
  const host=citation.hostname
  check(domainName(host)===host&&!nonEmployer.test(host)&&domain(host)!==domain(board.hostname))
  return {url,evidence}
}

/** Validate a complete NDJSON file before returning the first citation per board. */
export function localCandidates(text){
  try{
    check(typeof text==='string'&&text.length<=maxBytes&&text.isWellFormed()&&
      Buffer.byteLength(text,'utf8')<=maxBytes)
    const lines=text.split(/\r?\n/)
    if(lines.at(-1)==='')lines.pop()
    check(lines.length<=maxRows)
    const first=new Map()
    for(const line of lines){
      const item=pair(line)
      if(!first.has(item.url))first.set(item.url,item)
    }
    return [...first.values()]
  }catch{
    const error=TypeError('Invalid local candidates')
    error.stack=error.toString()
    throw error
  }
}
