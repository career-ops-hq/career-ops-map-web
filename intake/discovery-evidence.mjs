// Private leads only. The caller still has to verify the citation, registry
// identity, eligibility and permission to read the board.
import {isIP} from 'node:net'
import {isProxy} from 'node:util/types'
import address from '../public/intake.js'

const channels=new Set(['agy','grok','directory','repository'])
const maxRows=5000
const privateHost=/(?:^|\.)(?:home\.arpa|private|internal|intranet|localhost|local|login|profiles?|people|personal|users?|candidates?)(?:\.|$)/
const redirectHost=/^(?:go|short|shortener|redirect(?:or)?|redir)\./
const shortLink=/(?:^|\.)(?:bit\.ly|t\.co|tinyurl\.com|goo\.gl|lnkd\.in|ow\.ly|is\.gd|rb\.gy|cutt\.ly|wa\.me|t\.me)$/
const privatePart=/^(?:private|internal|intranet|admin|account|users?|profiles?|people|persons?|personal|members?|contacts?|phone|mobile|email|tmp|var|etc|home)(?:\.|$)/i
const access=/^(?:log-?in|sign-?in|password|token|api[-_]?key|reset|invite|auth|oauth2?|session|unsubscribe|register|sign-?up)(?:[._-]|$)/i
const application=/^(?:apply(?:now|online|form)?|applications?(?:form|status)?|applicants?|candidates?(?:login|portal|profile)?|job[-_]?(?:apply|app(?:lication)?)|resumes?|cv)(?:[._-]|$)/i
const redirect=/^(?:redirect(?:or|[-_]?to)?|redir|go|goto|away|out|jump|forward|url|proxy|linkout|track)(?:\.|$)/i
const tracking=/^(?:utm(?:_(?:source|medium|campaign|id|term|content))?|gh_src|ref|source|gclid|fbclid)$/i
const greenhouse=/^(?:job-)?boards\.(?:eu\.)?greenhouse\.io$/
const sharedPortal=/(?:^|\.)(?:greenhouse\.io|myworkdayjobs\.com|myworkdaysite\.com|oraclecloud\d*\.com|lever\.co|ashbyhq\.com|clearcompany\.com|workable\.com|smartrecruiters\.com|jobs\.jobvite\.com)$/
const repository=/(?:^|\.)(?:github\.com|gitlab\.com|bitbucket\.org)$/

function publicHost(host){
  if(isIP(host)||host.endsWith('.')||privateHost.test(host)||redirectHost.test(host)||shortLink.test(host))return false
  if(host.startsWith('apply.')&&host!=='apply.workable.com')return false
  return !!address.boardAddress('https://'+host+'/')
}

// A public site ID or an explicit repository revision has a known purpose.
// Elsewhere, avoid retaining opaque hex strings and phone-like identifiers.
function publicIdentifier(host,parts,i,text){
  if(/^(?:\d[.-]?){8,14}\d$/.test(text))return false
  if(!/^[a-f0-9]{24,}$/i.test(text))return true
  if(host==='careers-api.clearcompany.com'&&i===1&&parts[0]==='v1')return true
  return /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(text)&&
    (repository.test(host)&&['blob','tree','commit','raw'].includes(parts[i-1])||
     host==='raw.githubusercontent.com'&&i===2)
}

// Inspect the original segments before URL parsing can remove dot segments
// and before an ATS rewrite can turn an application into a plausible board.
function publicPath(host,path){
  // Encoded ASCII route names can change which segment the ATS parser selects.
  if(path.includes('//')||sharedPortal.test(host)&&/%[0-7][a-f0-9]/i.test(path))return false
  const parts=path.split('/').filter(Boolean)
  for(const [i,part] of parts.entries()){
    let text
    try{text=decodeURIComponent(part).normalize('NFKC')}catch{return false}
    if(!/^[\p{L}\p{N}_-][\p{L}\p{M}\p{N}._~-]*$/u.test(text)||
       /\p{Default_Ignorable_Code_Point}/u.test(text)||isIP(text)||
       privatePart.test(text)||access.test(text)||redirect.test(text)||
       !publicIdentifier(host,parts,i,text))return false
    // JazzHR's public board itself lives at /apply.
    if(application.test(text)&&!(host.endsWith('.applytojob.com')&&/^\/apply\/?$/.test(path)))return false
  }
  if(repository.test(host)&&parts.length===1)return false
  if(/(?:^|\.)linkedin\.com$/.test(host)&&!/^\/company\//.test(path))return false
  if(host.endsWith('.myworkdayjobs.com')&&path.startsWith('/wday/cxs/')&&
     parts[2]?.toLowerCase()!==host.split('.')[0])return false
  if(/\.oraclecloud\d*\.com$/.test(host)&&parts.indexOf('sites')!==parts.lastIndexOf('sites'))return false
  return !/(?:^|\.)(?:x\.com|twitter\.com|instagram\.com|facebook\.com)$/.test(host)
}

// Only these query fields are consumed by boardAddress. A second identity
// (even under another alias) or an unknown parameter must not collapse into
// the first account or into the origin of a multi-tenant portal.
function queryIdentity(site){
  if(/^\?&|&&|&$/.test(site.search))return null
  const embed=greenhouse.test(site.hostname)&&/^\/(?:embed(?:\/job_board(?:\/js)?)?\/?)?$/.test(site.pathname)
  const clear=site.hostname==='careers-content.clearcompany.com'
  let identity=false
  for(const [name,value] of site.searchParams){
    if(!/^[\w.-]{1,100}$/.test(value)||value==='.'||value==='..')return null
    if(tracking.test(name))continue
    if(identity||!(embed&&name==='for'||clear&&(name==='siteId'||name==='siteid')))return null
    identity=true
  }
  if((embed||clear)&&!identity)return null
  return identity
}

function publicLink(value,board){
  if(typeof value!=='string'||value.length>4096||!value.isWellFormed()||/[\s\\\p{C}]/u.test(value))return
  // An explicit HTTPS authority excludes credentials, ports and repaired
  // schemes. Fragments can themselves select a different page or account.
  const match=/^https:\/\/([a-z0-9.-]+)(\/[^?#]*)?(?:\?([^#]+))?$/i.exec(value)
  if(!match)return
  const host=match[1].toLowerCase(),path=match[2]??'/'
  if(!publicHost(host)||!publicPath(host,path))return
  const site=URL.parse(value)
  if(!site||site.hostname!==host||site.href.length>4096)return
  const identity=queryIdentity(site)
  if(identity===null)return
  // A directory or repository is evidence at its own path, not at an
  // employer root inferred from a familiar hostname.
  if(!board&&!identity)return site.origin+site.pathname

  const parts={},again={}
  const url=address.boardAddress(value,parts)
  // A reserved tenant such as "embed" can round-trip as a generic URL
  // after losing its recognized board identity.
  if(!url||address.boardAddress(url,again)!==url||parts.board!==again.board)return
  if(!parts.board&&(identity||sharedPortal.test(host)))return
  const clean=new URL(url)
  if(!publicHost(clean.hostname)||!publicPath(clean.hostname,clean.pathname))return
  return url
}

function read(row){
  if(!row||typeof row!=='object'||isProxy(row)||Array.isArray(row))return
  const field=name=>Object.getOwnPropertyDescriptor(row,name)?.value
  const channel=field('channel')
  if(!channels.has(channel))return
  const url=publicLink(field('url'),true)
  if(!url)return
  const evidence=publicLink(field('evidence'),false)
  if(evidence)return {url,channel,evidence}
}

/**
 * Collect up to 5,000 observations in one pass. Both boards and distinct
 * (channel, citation) pairs keep first-seen order. A replay is not a rejection.
 */
export function discoveryEvidence(rows){
  const byUrl=new Map()
  let count=0,rejected=0
  try{
    if(!rows||typeof rows!=='object')throw Error()
    for(const row of rows){
      if(++count>maxRows)throw Error()
      const item=read(row)
      if(!item){rejected++;continue}
      const {url,channel,evidence}=item
      if(!byUrl.has(url))byUrl.set(url,new Map())
      const sources=byUrl.get(url)
      sources.set(channel+'\n'+evidence,{channel,evidence})
    }
  }catch{
    // Never return a partial batch or expose an iterator's diagnostics.
    const error=TypeError('Invalid discovery evidence input')
    error.stack=error.toString()
    throw error
  }
  const candidates=Array.from(byUrl,([url,sources])=>({url,sources:[...sources.values()]}))
  return {candidates,rejected}
}
