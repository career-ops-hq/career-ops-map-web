// An employer may supply a link, never a request destination. Build both
// endpoints from a short canonical board token and a known region. Match
// the whole public URL as well, even when the caller supplied a candidate.
import {setTimeout as wait} from 'node:timers/promises'
import {parse} from 'parse5'
import {employerDomain} from './registry.mjs'
import {readerDelay} from './robots.mjs'
import {boardIntro} from './profile-text.mjs'
import {additionalEndpoints,additionalPosting} from './board-targets.mjs'
import {boardMarks} from './board-marks.mjs'

const agent='career-ops-map/1.0 (+https://career-ops.org/map)'
const maxBody=512*1024
const slugPattern=/^[a-z0-9][a-z0-9_.-]{0,89}$/i
const greenhouse='https://boards-api.greenhouse.io'
const ashby='https://jobs.ashbyhq.com'

export function boardEndpoints(board,candidate){
  const {ats,region,board:slug}=candidate??{}
  if(!['greenhouse','ashby','lever'].includes(ats))return additionalEndpoints(board,candidate)
  if(typeof slug!=='string'||!slugPattern.test(slug))return null
  const regional=region==='us'||region==='eu'
  const prefix=region==='eu'?'eu.':''
  if(ats==='ashby'&&!region&&board===ashby+'/'+slug)
    return {slug,profile:board,api:'https://api.ashbyhq.com',paths:['/posting-api/job-board/'+slug]}
  if(ats==='lever'&&regional&&board==='https://jobs.'+prefix+'lever.co/'+slug)
    return {slug,profile:board,api:'https://api.'+prefix+'lever.co',paths:['/v0/postings/'+slug]}
  if(ats==='greenhouse'&&regional&&board==='https://job-boards.'+prefix+'greenhouse.io/'+slug){
    const path='/v1/boards/'+slug
    return {slug,profile:greenhouse+path,api:greenhouse,paths:[path+'/jobs',path+'/offices']}
  }
  return null
}

async function body(response,prefix=0,max=maxBody){
  if(!prefix&&Number(response.headers.get('content-length'))>max)
    throw Error('Oversized employer page')
  const chunks=[]
  let size=0
  for await(const part of response.body){
    // For Lever only the title at the start is relevant. Leaving this
    // loop cancels the Response stream even for a very large job board.
    if(prefix&&size+part.length>=prefix){
      chunks.push(part.subarray(0,prefix-size))
      break
    }
    if((size+=part.length)>max)throw Error('Oversized employer page')
    chunks.push(part)
  }
  return Buffer.concat(chunks).toString('utf8')
}

export const metadataDelay=(text,path)=>readerDelay(text,path,'career-ops-map')

const notBefore=new Map()
// This is the side request that establishes the name. The canonical
// collector applies its own independent policies to the job list.
async function metadata(target,type,{request=fetch,signal}={},prefix=0,max=maxBody){
  const {origin,pathname}=new URL(target)
  const deadline=AbortSignal.timeout(10000)
  const opts={redirect:'error',credentials:'omit',headers:{'User-Agent':agent},
    signal:signal?AbortSignal.any([signal,deadline]):deadline}
  const left=(notBefore.get(origin)||0)-Date.now()
  if(left>0)await wait(left,undefined,{signal:opts.signal})
  const policy=await request(origin+'/robots.txt',opts)
  if(policy.redirected||policy.headers.has('cf-mitigated'))return null
  if(policy.status===200){
    const delay=metadataDelay(await body(policy),pathname)
    if(delay===null)return null
    if(delay){
      await wait(delay,undefined,{signal:opts.signal})
      notBefore.set(origin,Date.now()+delay)
    }
  }else if(![404,410].includes(policy.status))return null
  const response=await request(target,opts)
  if(response.redirected||response.headers.has('cf-mitigated')||[401,403,404,410].includes(response.status))return null
  if(!response.ok)throw Error('Employer page unavailable')
  if(response.status!==200||response.headers.get('content-type')?.split(';')[0].trim().toLowerCase()!==type)return null
  return body(response,prefix,max)
}

// Some feeds have no artwork. Their verified tenant home is the only
// additional page we may consult, after the jobs are already searchable.
// Keep the original robots limit, origin, deadline and no-redirect rule.
export async function employerHeader(candidate,board,name,options){
  if(!boardEndpoints(board,candidate))return null
  const {ats}=candidate
  if(!['greenhouse','teamtailor','recruitee'].includes(ats))return null
  const url=ats==='greenhouse'?board:board+'/'
  const html=await metadata(url,'text/html',options,0,1024*1024)
  return html?boardMarks({ats,board,url,name,bytes:Buffer.from(html)}):null
}

// The public hiring page contains inert bootstrap data. Treat its contents
// as JSON only. A changed format, conflicting tenant or hidden board requires
// review. Never evaluate script or retain the rest of the bootstrap data.
export function boardProfile(html,slug){
  if(typeof html!=='string'||Buffer.byteLength(html)>maxBody)return null
  const queue=[parse(html)]
  while(queue.length){
    const node=queue.pop()
    if(node.tagName!=='script'){
      if(node.childNodes)for(const child of node.childNodes)queue.push(child)
      continue
    }
    const raw=node.childNodes[0]?.value?.match(/^\s*window\.__appData\s*=\s*(\{[^\n\r]*\})\s*;?\s*(?:\r?\n|$)/)?.[1]
    if(!raw)continue
    let org
    try{org=JSON.parse(raw).organization}catch{return null}
    if(!org||org.hostedJobsPageSlug!==slug||org.isDemoOrg!==false||org.allowJobPostIndexing!==true||
       typeof org.name!=='string'||org.name.length>150||!org.name.trim()||/[\x00-\x1f<>]/.test(org.name))return null
    const domain=employerDomain(org.publicWebsite)
    const profile={name:org.name.trim(),domain,id:org.organizationId,image:org.theme?.logoSquareImageUrl}
    // An ATS theme may keep its default colors. Use the actual icon's
    // colors until we have the employer's own approved palette.
    if(org.theme?.logoWordmarkImageUrl)profile.wordmark=org.theme.logoWordmarkImageUrl
    return profile
  }
  return null
}

export async function employerProfile(board,options){
  const slug=typeof board==='string'&&board.startsWith(ashby+'/')&&board.slice(ashby.length+1)
  if(!slug||!slugPattern.test(slug))return null
  return boardProfile(await metadata(ashby+'/'+slug,'text/html',options),slug)
}

// The title or name is evidence for this board only. It never grants
// ownership of a website, paid branding or a public company identity.
function nameOnly(name){
  if(typeof name!=='string'||!name.trim()||name.length>150||/[\x00-\x1f\x7f<>]/.test(name))return null
  return {name:name.trim(),domain:null,id:null,image:null}
}

export async function greenhouseProfile(slug,options){
  if(typeof slug!=='string'||!slugPattern.test(slug))return null
  const text=await metadata(greenhouse+'/v1/boards/'+slug,'application/json',options)
  let data
  try{data=JSON.parse(text)}catch{return null}
  const profile=nameOnly(data?.name)
  if(profile){
    const intro=boardIntro(profile.name,data.content)
    if(intro)profile.intro=intro
  }
  return profile
}

export async function verifiedProfile(candidate,target,policy,options){
  // Require our restricted endpoint to agree with the registry's own
  // side request. Future ATS changes must be reviewed before admission.
  if(policy.sideUrlOf(candidate)!==target)return null
  let profile
  if(candidate.ats==='ashby')profile=await employerProfile(target,options)
  else if(candidate.ats==='greenhouse')profile=await greenhouseProfile(candidate.board,options)
  else if(candidate.ats==='lever'){
    const html=await metadata(target,'text/html',options,Math.min(maxBody,policy.PAGE_MAX_BYTES.lever))
    if(html){
      profile=nameOnly(policy.leverName(html))
      if(profile){
        const art=boardMarks({ats:'lever',board:target,url:target,name:profile.name,bytes:Buffer.from(html)})
        if(art)profile.art=art
      }
    }
  }
  return profile&&!policy.isGenericName(profile.name,{label:candidate.ats},candidate.board)?profile:null
}

// Greenhouse serves both regions through a shared API. Every posting must
// corroborate the region, board token and id before the map accepts it.
export function greenhousePosting(url,slug,postingId,region='us'){
  try{
    if(!['us','eu'].includes(region))return false
    const u=new URL(url)
    const parts=u.pathname.replace(/\/$/,'').split('/')
    const host=region==='eu'?'boards.eu.greenhouse.io':'boards.greenhouse.io'
    return u.protocol==='https:'&&!u.username&&!u.password&&!u.port&&
      [host,'job-'+host].includes(u.hostname)&&parts.length===4&&
      parts[1].toLowerCase()===slug.toLowerCase()&&parts[2]==='jobs'&&/^[0-9]+$/.test(parts[3])&&
      parts[3]===postingId
  }catch{return false}
}

export function samePosting(card,board,candidate){
  const {ats,region,board:slug}=candidate
  const id=card.source.posting_id
  if(card.source.board!==slug||card.source.ats!==ats||(card.source.region??null)!==(region??null))return false
  if(ats==='greenhouse')return greenhousePosting(card.url,slug,id,region)
  if(ats==='lever')return typeof id==='string'&&/^[a-z0-9_-]+$/i.test(id)&&card.url===board+'/'+id
  if(ats==='ashby')return card.url.startsWith(board+'/')
  return additionalPosting(card,board,candidate)
}
