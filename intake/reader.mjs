// An opt-in rehearsal on a private Map. Resolve public employer metadata on
// the ATS itself. Only the registry's own reader may turn it into job cards.
// No registry writes, employer applications, publication credentials or CVs.
import {readFileSync} from 'node:fs'
import {join} from 'node:path'
import {pathToFileURL} from 'node:url'
import {verifiedProfile,samePosting,employerHeader} from './boards.mjs'
import {boardMarks} from './board-marks.mjs'
import {boardPolicy,hasBoardIdentity,boundedClock,boardTransport,listingWitness} from './board-work.mjs'
export {boardProfile,employerProfile} from './boards.mjs'

// Load the pinned checkout only on the opt-in worker. This deliberately does
// not reimplement a single ATS listing request, parser, listing rule or card ID.
export async function registryReader(root,{request=fetch,transport,clock:injectedClock,systems,cooldowns,eligibility}={}){
  const directory=join(root,'catalog')
  const load=name=>import(pathToFileURL(join(directory,name+'.mjs')))
  const [{readSource,judgeReading},{createHttp,userAgent,networkTransport,parseRetryAfter,ROBOTS_TOKEN},{BOARD_SYSTEMS},
    {buildReadList,checkStopList},{systemClock,instantOf},{emptyCatalog,applyReading},{checkCard},{leftByOwner}]=
    await Promise.all(['reading','fetch','systems','read-list','clock','listing','contract-check','registry-seed/gate'].map(load))
  const [names,{isGenericName}]=await Promise.all(['registry-seed/check','registry-seed/board-name-policy'].map(load))
  const [{CHECKED_SYSTEMS,mayAsk},{directChecker,classifyDirect},{ownNameGate},{coordsOf}]=await Promise.all(
    ['systems','direct','batch','identity'].map(name=>load('registry-seed/'+name)))
  const clock=injectedClock||systemClock
  const route=boardPolicy(systems)
  const policy={...names,isGenericName}
  const hosts={}
  const ua=userAgent('1.0','https://career-ops.org/map')
  // Source URLs come from the registry's importer. Independently re-derive
  // the only allowed destinations here before the worker gets a connection.
  async function checkDirect(board,candidate,endpoints,signal,onHold){
    const row=CHECKED_SYSTEMS[candidate.ats],coords=coordsOf(candidate)
    if(row?.kind!=='direct'||!mayAsk(candidate)||row.address(endpoints.slug,coords)!==endpoints.profile)return null
    const identityPage=row.namePage?.(endpoints.slug,coords)
    if(identityPage&&identityPage!==endpoints.api)return null
    const timer=boundedClock(clock,signal)
    const {inspect,covers,summary}=listingWitness(candidate,row,classifyDirect)
    const host=new URL(endpoints.api).host
    const state=hosts[host]??={}
    if(cooldowns?.get(host)>clock.now()||Date.parse(state.not_before)>clock.now()){
      onHold('blocked')
      return null
    }
    // A provider can ask the queue to wait. Keep working on other hosts
    // and record the pause without retaining any response or visitor data.
    function paused(response){
      const now=clock.now()
      const until=parseRetryAfter(response.headers?.['retry-after'],now)
      const rateLimited=response.status===429
      if(!(until>now)&&!rateLimited)return false
      const next=Math.max(until||0,rateLimited?now+60000:now)
      state.not_before=instantOf(Math.ceil(next/1000)*1000)
      cooldowns?.hold(host,next)
      return true
    }
    // Keep at most one bounded response until the registry confirms the
    // employer. Reuse it for the logo without a second trip to the ATS.
    let header
    const guard=boardTransport({candidate,endpoints,identityPage,clock:timer,transport:transport||networkTransport,
      onHold,paused,agent:ROBOTS_TOKEN,inspect(url,answer){
        if(!inspect(url,answer))return false
        if(url===endpoints.profile&&['personio','breezy','join','jazzhr'].includes(candidate.ats)&&
           answer.body?.length<=2_000_000)header=answer.body
        return true
      }})
    // Require fresh robots evidence inside this read so an old timestamp
    // cannot stand in for permission.
    delete state.robots_read_at
    const http=createHttp({transport:guard.request,clock:timer,userAgent:ua,hosts})
    const checker=directChecker({http,clock:timer,row,budgetEnd:timer.end})
    const line=await checker.check(candidate)
    if(guard.stopped()||line?.outcome!=='live'||line.status!==200||line.leaveHost||
      line.leaveSystem||line.wait||line.saysNo||!Number.isSafeInteger(line.postings)||line.postings<1)return null
    if(line.postings>500){onHold('limit');return null}
    // The importer's provisional name can be a guess from a slug. Only a
    // name witnessed on this tenant may become a public employer identity.
    const name=line.board_name
    if(typeof name!=='string'||!name.trim()||name.length>150||/[\x00-\x1f<>]/.test(name)||
       ownNameGate({...candidate,name},line))return null
    const profile={name:name.trim(),domain:null,id:null,image:null}
    if(header){
      const art=boardMarks({ats:candidate.ats,board,url:endpoints.profile,name:profile.name,bytes:header})
      if(art)profile.art=art
      header=null
    }
    if(summary())profile.intro=summary()
    return {profile,http,timer,guard,line,covers}
  }
  async function resolve(board,candidate,signal,onHold){
    const endpoints=route(board,candidate)
    if(!endpoints||!BOARD_SYSTEMS[candidate.ats])return null
    // An empty stop list does not imply consent to reinstate a retired
    // board. Consult the pinned registry before the first provider call.
    if(eligibility&&await eligibility.status(board,signal)!=='candidate')return null
    const stopList=JSON.parse(readFileSync(join(directory,'stop-list.json'),'utf8'))
    if(checkStopList(stopList).length)throw Error('Invalid registry stop list')
    const row={...candidate,careers_url:board}
    const options={rows:[row],portals:[],stopList,readSystems:[candidate.ats]}
    if(!buildReadList(options).length)return null
    const direct=hasBoardIdentity(candidate.ats)
    const session=direct?await checkDirect(board,candidate,endpoints,signal,onHold):null
    const profile=direct?session?.profile:await verifiedProfile(candidate,endpoints.profile,policy,{request,signal})
    eligibility?.assertCurrent()
    if(!profile||leftByOwner(candidate,{board_name:profile.name,board_website:profile.domain},stopList.filter(e=>e.kind==='employer')))return null
    row.name=profile.name
    const [item]=buildReadList(options)
    return item?{endpoints,item,profile,session}:null
  }
  async function collect(board,candidate,{signal,accept=()=>true,onProfile=()=>{},onHold}){
    const resolved=await resolve(board,candidate,signal,onHold)
    if(!resolved||!accept(resolved.profile))return null
    const {endpoints,item,profile,session}=resolved
    onProfile(profile.name)
    const system=BOARD_SYSTEMS[item.source.ats]
    const network=(url,init)=>{
      signal?.throwIfAborted()
      const target=new URL(url)
      if(target.origin!==endpoints.api||target.username||target.password||
         target.pathname!=='/robots.txt'&&!endpoints.paths.includes(target.pathname))
        throw Error('Unexpected collector destination')
      return (transport||networkTransport)(url,{...init,timeoutMs:10000})
    }
    const http=session?.http||createHttp({transport:network,clock,userAgent:ua,hosts})
    const result=await readSource({item,system,http,clock:session?.timer||clock,state:{},roundInstant:instantOf(clock.now())})
    signal?.throwIfAborted()
    if(session?.guard.stopped())return null
    const complete=result&&judgeReading(result).complete
    if(!complete){onHold('incomplete');return null}
    eligibility?.assertCurrent()
    if(session&&!session.covers(session.line,result.received)){
      onHold('incomplete')
      return null
    }
    const catalog=emptyCatalog()
    applyReading({catalog,item,system,result,complete,boardKeys:new Set([item.key]),checkCard})
    const cards=[...catalog.cards.values()].map(({card})=>card)
    // The Greenhouse API uses a single host. An empty response cannot
    // establish a European tenant and partial sets stay in review.
    if(cards.length>500||cards.length!==result.received.length||
       !cards.length&&candidate.ats==='greenhouse'&&candidate.region==='eu')return null
    if(cards.some(card=>checkCard(card).length||card.listing.state!=='listed'||
      card.employer.name!==profile.name||!samePosting(card,board,candidate)))return null
    return {url:board,profile,cards,key:item.key}
  }
  async function read(board,candidate,options={}){
    let held=false
    const onHold=reason=>{
      if(!held)options.onHold?.(reason)
      held=true
    }
    options.signal?.throwIfAborted()
    try{
      const answer=await collect(board,candidate,{...options,onHold})
      options.signal?.throwIfAborted()
      return answer
    }catch(error){
      options.signal?.throwIfAborted()
      if(!hasBoardIdentity(candidate?.ats))throw error
      onHold(error.overBudget?'limit':'unavailable')
      return null
    }
  }
  read.handles=(board,candidate)=>Boolean(route(board,candidate))
  // An operator can retry a missing icon independently of the listings.
  // Re-run the stop list and tenant checks even for a previously seen board.
  read.profile=async(source,candidate,signal)=>{
    // A previous receipt is not a license to trust a URL. Check the
    // exact current tenant again and drop artwork if ownership changed.
    if(!source?.key||!candidate)return null
    const resolved=await resolve(source.url,candidate,signal,()=>{})
    if(!resolved||resolved.item.key!==source.key||source.name!=null&&resolved.profile.name!==source.name)return null
    const profile=resolved.profile
    if(!profile.art&&source.name)try{
      const art=await employerHeader(candidate,source.url,profile.name,{request,signal})
      if(art)profile.art=art
    }catch{ /* Optional metadata cannot invalidate the checked employer. */ }
    return profile
  }
  return read
}
