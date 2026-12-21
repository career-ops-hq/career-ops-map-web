// The Map owns the durable queue and serializes changes to its live catalog.
// Provider code lives in the pinned registry. Adding a parser to the registry
// alone cannot enable outbound requests or publication on the Map.
import {boardEndpoints} from './boards.mjs'
import {readerDelay} from './robots.mjs'
import {boardIntro} from './profile-text.mjs'

const original=['ashby','greenhouse','lever']
const direct=['smartrecruiters','workable','recruitee','pinpoint','breezy',
  'personio','teamtailor','jazzhr','join']
export const supportedBoards=Object.freeze([...original,...direct])

// An operator can stop just one worker or put all new links in review.
// This does not disable lookup of companies already on the map.
export function boardPolicy(setting){
  const list=setting===undefined||setting==='all'?supportedBoards:
    setting==='none'?[]:String(setting).split(',').map(s=>s.trim())
  if(list.some(s=>!supportedBoards.includes(s)))throw Error('Invalid MAP_INTAKE_ATS')
  const enabled=new Set(list)
  return (board,candidate)=>enabled.has(candidate?.ats)?boardEndpoints(board,candidate):null
}

export const hasBoardIdentity=ats=>direct.includes(ats)

// Bound the work performed by one queue lease, including registry pacing.
// A collector can ask to wait for hours after a 429. Keep that instruction
// for the host, but let the next company's receipt proceed in the meantime.
export function boundedClock(base,signal,budget=25000){
  const now=()=>base.now(),end=now()+budget
  function remaining(){
    signal?.throwIfAborted()
    const left=end-now()
    if(left<=0)throw Object.assign(Error('Board read timed out'),{overBudget:true})
    return left
  }
  return {now,end,remaining,async sleep(ms){
    if(ms>remaining())throw Object.assign(Error('Board wait exceeds lease'),{overBudget:true})
    await base.sleep(ms)
    remaining()
  }}
}

// Compare the employer check with the *collector's* responses. A second
// page may contain a different company's vacancies on the same host.
// Workable repeats a shortcode for every location. Its canonical reader
// folds those rows. Verify every distinct ID survived instead of comparing
// raw row counts, which would reject valid multi-location employers.
export function listingWitness(candidate,row,classifyDirect){
  const widget=candidate.ats==='workable'
  const paged=candidate.ats==='smartrecruiters'
  const publicIds=paged?new Set():null
  let account,codes,intro,declared
  function inspect(url,record){
    if(!widget&&!paged)return true
    if(record.status!==200)return false
    const info=classifyDirect(row,record,{address:url})
    // The bare profile can repeat the first PUBLIC page. Count only the
    // collector's pages, including any total on the empty terminal page.
    if(paged&&url.includes('?')){
      let data
      try{data=JSON.parse(record.body.toString('utf8'))}catch{return false}
      if(!Array.isArray(data?.content))return false
      if(Object.hasOwn(data,'totalFound')){
        const total=data.totalFound
        if(!Number.isSafeInteger(total)||total<0||declared!==undefined&&total!==declared)return false
        declared=total
      }
      for(const entry of data.content){
        const id=entry?.id
        if(typeof id!=='string'||!id.trim()||publicIds.has(id))return false
        publicIds.add(id)
      }
    }
    if(paged&&account&&info.outcome==='empty')return true
    if(!info.board_name||info.outcome!=='live'||account&&info.board_name!==account)return false
    account=info.board_name
    if(widget){
      const data=JSON.parse(record.body.toString('utf8'))
      // This is the account's own introduction, never a job description.
      // Keep at most one qualifying sentence using the same profile rules
      // as Greenhouse. Never infer a domain from marketing text.
      intro??=boardIntro(account,data.description)
      const ids=new Map()
      for(const entry of data.jobs){
        const id=entry?.shortcode,title=typeof entry?.title==='string'&&entry.title.trim()
        if(typeof id!=='string'||!/^[a-z0-9]+$/i.test(id)||!title||ids.has(id)&&ids.get(id)!==title)return false
        ids.set(id,title)
      }
      if(codes&&(ids.size!==codes.size||[...ids].some(([id,title])=>codes.get(id)!==title)))return false
      codes=ids
    }
    return true
  }
  function covers(line,received){
    if(!widget){
      const enough=line.postings_capped?received.length>=line.postings:received.length===line.postings
      if(!paged||!enough)return enough
      if(declared!==undefined&&received.length!==declared)return false
    }
    const ids=paged?publicIds:codes
    if(ids?.size!==received.length)return false
    // A duplicated row can preserve the total while silently hiding a
    // different vacancy. Consume each independent witness exactly once.
    const unseen=new Set(ids.keys())
    return received.every(job=>unseen.delete(job.posting_id))&&unseen.size===0
  }
  return {inspect,covers,summary:()=>intro}
}

// The registry checks a board's name from its public answer or its own
// front page. The very same listing is often the collector's next GET.
// Keep that single response for this submission only. Never cache cookies,
// errors, partial pages or responses from a different URL across employers.
export function boardTransport({candidate,endpoints,identityPage,clock,transport,onHold,inspect,paused,agent}){
  let requests=0,stopped=false,listing,robots
  const {api,profile,paths}=endpoints
  function stop(reason){
    if(!stopped)onHold(reason)
    stopped=true
    throw Error('Board requires review')
  }
  const send=async(url,init,maxBytes)=>{
    if(++requests>10)return stop('limit')
    const timeoutMs=Math.min(10000,clock.remaining())
    let response
    try{response=await transport(url,{...init,maxBytes,timeoutMs})}
    catch{return stop('unavailable')}
    if(paused(response))return stop('blocked')
    clock.remaining()
    if(response.cut||response.bodyError||response.body?.length>maxBytes)return stop('incomplete')
    return response
  }
  return {
    stopped:()=>stopped,
    async request(url,init){
      if(stopped)throw Error('Board check already stopped')
      clock.remaining()
      const target=new URL(url)
      const method=init.method||'GET'
      const policy=url===api+'/robots.txt'
      const listingPath=paths.includes(target.pathname)
      // No submitted path, tracking parameter or redirect chooses a
      // request. JOIN's pinned reader may issue its fixed listing query.
      const queryOK=!target.search||
        candidate.ats==='workable'&&url===profile+'?details=true'||
        candidate.ats==='smartrecruiters'&&listingPath&&/^\?limit=100&offset=\d+&status=PUBLIC$/.test(target.search)
      const post=candidate.ats==='join'&&target.pathname==='/candidate-api/graphql'
      if(!queryOK||target.origin!==api||target.username||target.password||target.hash||
        !policy&&url!==profile&&url!==identityPage&&!listingPath||method!==(post?'POST':'GET'))
        return stop('unverified')
      if(policy){
        if(!robots){
          robots=await send(url,init,512*1024)
          if(![200,404,410].includes(robots.status)||robots.headers?.['cf-mitigated'])return stop('blocked')
          robots={...robots,body:robots.status===200?robots.body:Buffer.alloc(0),at:clock.now()}
        }
        return {...robots,headers:{...robots.headers}}
      }
      // Never interpret missing policy evidence after a network error as
      // consent. A policy which actually returned 404/410 has no rules.
      if(!robots)return stop('unavailable')
      const delay=readerDelay(robots.body.toString('utf8'),target.pathname+target.search,agent)
      if(delay===null)return stop('blocked')
      const cap=Math.min(init.maxBytes??10*1024*1024,10*1024*1024+1)
      if(listing&&method==='GET'&&url===profile&&listing.body.length<=cap){
        const cached=listing
        listing=null
        return cached
      }
      if(delay>0&&robots.at+delay>clock.now())await clock.sleep(robots.at+delay-clock.now())
      const answer=await send(url,init,cap)
      robots.at=clock.now()
      if(answer.status===403||answer.headers?.['cf-mitigated'])return stop('blocked')
      if(answer.status!==200)return stop('unavailable')
      if(!inspect(url,answer))return stop('unverified')
      if(method==='GET'&&url===profile&&answer.status===200&&answer.body&&
        !answer.headers?.['set-cookie']&&!answer.headers?.['cf-mitigated']){
        listing={...answer,headers:{...answer.headers}}
      }
      return answer
    }
  }
}
