// A receipt advances only on evidence. New sources require a verified
// publication, or an explicitly isolated rehearsal with the registry reader.
// Spend only on published domains or a website and board that link
// to one another. The submitted URL is never sent to the logo provider.
import {DatabaseSync} from 'node:sqlite'
import {pathToFileURL} from 'node:url'
import {discoverCareers} from './discover.mjs'
import {companyArtwork} from './artwork.mjs'
import {companyKey} from '../filters.mjs'
import {boardId} from '../search-parts.mjs'
import {asSource} from './snapshot.mjs'
import {admissionIdentity} from './store.mjs'
import {employerDomain} from './registry.mjs'
import {queueVersion} from './queue-version.mjs'
import {publishedSource} from './lookup.mjs'
import {boardEndpoints} from './boards.mjs'
import address from '../public/intake.js'

export const iconPath=id=>'/map/intake/'+id+'.webp'

export function mapProbe(edition,version,search){
  const primary=edition.supplement?mapProbe(edition.primary,version,search):null
  edition=edition.supplement??edition
  const db=new DatabaseSync(edition.catalog,{readOnly:true})
  db.prepare('ATTACH ? AS brands').run(pathToFileURL(edition.brands).href+'?mode=ro')
  if(!edition.manifest||db.prepare('SELECT id FROM brands.edition').get()?.id!==edition.id||
    JSON.parse(db.prepare('SELECT json FROM metadata').get().json).seal!==edition.manifest.hash){
    db.close()
    primary?.close()
    throw Error('Company lookup requires a single verified Map edition')
  }
  // The byte key is stable across reorders. A name match alone could send
  // someone to a namesake, especially after an interrupted deployment.
  const locate=db.prepare('SELECT c.company,c.url,l.domain,l.identity FROM posting p '+
    'JOIN card c ON c.rowid=p.rowid LEFT JOIN brands.logos l ON l.card=p.rowid WHERE p.ref=?')
  // A verified employer can operate more than one board. An exact name
  // is safe across boards only when every result has the same domain and
  // there are no competing identities. Missing domain evidence is a veto.
  const ownership=db.prepare('SELECT count(*) n,count(distinct l.identity) ids,'+
    'sum(c.company IS NOT ? OR l.domain IS NOT ?) other FROM words w JOIN card c ON w.rowid=c.rowid '+
    'LEFT JOIN brands.logos l ON l.card=c.rowid WHERE words MATCH ?')
  return {
    version,digest:edition.manifest.intake?.joined??edition.manifest.hash,
    hasName:name=>primary?.hasName(name)||!!db.prepare('SELECT rowid FROM words WHERE words MATCH ? LIMIT 1').get('tags:'+companyKey(name)),
    close:()=>{db.close();primary?.close()},
    printedBoard(source,board){
      const row=locate.get(Buffer.from(source.ref.slice(3),'hex'))
      if(!row)return primary?.printedBoard(source,board)??false
      return row.company===source.name&&address.searchLink(row.url)?.lookup===board
    },
    identify(source){
      const row=locate.get(Buffer.from(source.ref.slice(3),'hex'))
      if(!row)return primary?.identify(source)??null
      if(row.company!==source.name)return null
      if(!row.identity&&!source.uniqueName){
        if(!source.domain||source.brandKey)return null
        const owners=ownership.get(source.name,source.domain,'tags:'+companyKey(source.name))
        if(!owners.n||owners.other||owners.ids>1)return null
      }
      const key=source.brandKey||source.domain
      if(source.brandKey&&row.domain!==key)return null
      return {org:source.brandKey?boardId(source):row.identity,domain:row.domain===key?key:null}
    },
    async verify(name,org,preview=false){
      const filters={employer:name,exact:'1'}
      if(org)filters.org=org
      const result=await search(new URLSearchParams(filters).toString())
      if(result.meta?.version!==version||!result.matches||!result.cards?.length)return null
      const countries=result.countries?.length||0
      const country=countries===1&&result.countries[0].n===result.matches?result.countries[0].code:null
      const proof={matches:result.matches,countries,country,version}
      if(!preview)return proof
      // Only public fields from the actual first result page, never the
      // submitted URL, a guessed location or an earlier board ordering.
      // Keep the first job users will actually see. On a board with many
      // similar openings, show another country or city when the same page
      // has one. No second query and no duplicate title/location pairs.
      const [first,...rest]=result.cards
      const another=rest.find(c=>c.location&&c.location!==first.location&&first.geo&&c.geo&&c.geo!==first.geo)
        ||rest.find(c=>c.location&&c.location!==first.location)
        ||rest.find(c=>c.title!==first.title)
      proof.examples=[first,another].filter(Boolean).map(card=>({
        ...(preview==='link'?{id:card.id}:{}),title:card.title?.slice(0,128),location:card.location?.slice(0,96)
      }))
      // A city deep link is safe only when it preserves *all* jobs. The
      // first page alone cannot establish that for a distributed company.
      // The link preview opens the employer worldwide. Only a receipt
      // can use the automatic city focus, which requires a second read.
      if(country&&preview!=='link'){
        const {places}=await search(new URLSearchParams({...filters,cities:'world'}).toString())
        const only=places?.length===1&&places[0]
        if(only&&only.n===result.matches&&only.country===country)
          proof.city={id:only.id,name:only.name}
      }
      return proof
    }
  }
}

export function companyProcess(options){
  const {store,directory,core,map,onIcon=()=>{},discover=discoverCareers,network=false,trial,added=[],repairMissing=false}=options
  const edition=queueVersion(directory.digest,map.version)
  const recognize=core.recognize
  const {seed,boardAssets,logoFor,repairIcon,forbidden,completeKit}=companyArtwork(options)
  // Older publishers without an independent profile refresh must finish
  // artwork before handing off. The supervised publisher has both methods.
  const background=!!(trial?.refresh&&trial.profile&&options.activeEdition)
  // Only service pending kit work on an active, supervised edition with
  // a configured allowance. A browser never gets a retry operation.
  const nextKit=()=>options.kit?.allowPaid&&trial?.refresh&&added.length?store.nextKit(added):null
  const lookup=(url,board)=>publishedSource({directory,added,store,map},url,board)
  let retiring=false
  const repairs=repairMissing&&trial?.profile?[...added]:[]

  async function importBoard(job,board,candidate,{step,phase,signal,logoFor,website},linked,home){
    // Persist the discovered address before the first provider call so
    // transient failures leave something the operator can act on.
    const ats=candidate.ats
    await phase('checking',{careers:board,ats,linked})
    if(!boardEndpoints(board,candidate)||trial.handles&&!trial.handles(board,candidate))return step('review',{reason:'unsupported'})
    if(trial.atCapacity?.())return step('review',{reason:'limit'})
    const submitted=recognize(job.url)?null:employerDomain(job.url)
    let reason='unverified'
    // A verified, one-way employer link can lead us to an ATS which
    // does not expose a website. Admitting the board in this case
    // confers no domain identity, artwork rights or spend authority.
    const accept=({name,domain})=>!map.hasName(name)&&
      (!submitted||domain===submitted||!domain&&(linked||job.data.reviewed))&&
      (!domain||!lookup('https://'+domain+'/',null))
    const result=await trial.read(board,candidate,{
      signal,onHold:why=>{reason=why},onProfile:name=>step('checking',{name}),accept
    })
    if(!result)return step('review',{reason})
    // A replayed capture may not have called the live reader's accept hook.
    if(website&&(result.url!==board||!accept(result.profile)||result.cards.some(c=>c.employer?.website&&
      employerDomain(c.employer.website)!==submitted)))return step('review',{reason:'unverified'})
    // A tenant's unconfirmed website can never route a future submission
    // to its jobs. Domain lookup requires observed site → board evidence.
    const reading={...result,linked:Boolean(linked&&submitted&&submitted===result.profile.domain)}
    const source=asSource(reading)
    if(!source.n)return step('empty')
    const titles=[...new Set(reading.cards.map(card=>card.title))].slice(0,2)
    await phase('branding',{name:source.name,source:source.key,ref:source.ref,foundJobs:source.n,titles})
    // The scoped website check authorizes neither a graphic download nor
    // a domain binding. Keep artwork on its independent approval path.
    const icon=website?null:background?seed(source,reading.profile,home):
      await logoFor(source,signal,{profile:reading.profile,linked:source.linked,home})
    signal.throwIfAborted()
    await phase('mapping',{icon})
    const deferred=background&&!website
    const early=deferred?new AbortController():null
    if(early)void boardAssets(source,reading.profile,AbortSignal.any([signal,early.signal])).catch(()=>{})
    let next
    try{next=await trial.stage(reading,signal)}
    finally{early?.abort()}
    const admission=job.data.admission??admissionIdentity(source)
    await phase('indexing',{next,admission,background:deferred,icon:store.brand(source.brandKey)?.id||icon})
    await trial.activate(next,signal)
    // The successor reclaims this ticket only after a real search passes.
    retiring=true
  }

  async function processOne(job,signal,manual){
    const step=(state,details)=>{
      if(manual)signal.throwIfAborted()
      store.step(job,state,details)
    }
    // Keep onProfile synchronous: it enriches checking without requesting
    // a second Studio transition. Only phase boundaries can authorize I/O.
    let last
    const phase=async(state,details)=>{
      step(state,details)
      if(manual&&state!==last){
        await manual.advance(state)
        last=state
      }
    }
    const website=manual?.website
    const artwork=manual?.logoFor??logoFor
    if(forbidden(job.url))return step('excluded')
    let home,linked=job.data.linked===true
    const direct=recognize(job.url)
    // An unscoped Workable job link has no tenant. Search can still open
    // an exact posted job. A new lead needs a board confirmed by review,
    // never a discovery request to the shared host as if it were the firm.
    if(!direct&&(website||!job.data.reviewed)&&job.url.startsWith('https://apply.workable.com/j/'))
      return step('review',{ats:'workable',reason:'unverified'})
    let careers=job.data.careers
    // Resolve a reviewed tenant first. A coincidental hostname match must
    // not redirect the review to a different tenant.
    let board=direct||(job.data.reviewed&&careers?recognize(careers):null)
    let source=lookup(job.url,website?null:board)
    let reason=network?'no-board':'discovery-off'
    if(job.data.reviewed&&!board)return step('review',{reason:'unverified'})
    if(website){
      // Reconfirm even a saved board under this lead's lease. A stale
      // review or a different catalog owner cannot redirect the claim.
      const prior=careers&&recognize(careers)
      const expected=website.board
      if(direct||address.boardAddress(job.url)!==job.url||!expected||recognize(expected)!==expected||forbidden(expected)||
         prior&&prior!==expected||source&&source.url!==expected)
        return step('review',{reason:'unverified',linked:false})
      source=lookup(expected,expected)
      if(source&&source.url!==expected)return step('review',{reason:'unverified',linked:false})
      await phase('checking')
      trial.assertCurrent()
      const found=await manual.wait(async()=>{
        try{return await website.resolve(signal)}catch{return null}
      })
      trial.assertCurrent()
      if(found?.board!==expected)return step('review',{reason:'unverified',linked:false})
      board=expected
      linked=true
    }
    if(!source&&!board&&careers){
      board=recognize(careers)
      if(board)source=lookup(careers,board)
    }
    // A stored employer page (as opposed to a recognized board) may
    // acquire a new ATS between catalog releases. Re-read the website
    // on an explicit retry or base change, never during a status poll.
    if(!source&&!board&&network){
      if(manual)await phase('checking')
      const found=await discover(job.url,{recognize,signal,onHold:why=>{reason=why},onHome:row=>{home=row}})
      if(found.board){
        board=recognize(found.board)
        linked=!!board
      }
      if(found.careers)careers=address.boardAddress(found.careers)
      if(board)source=lookup(board,board)
      else if(careers&&reason!=='ambiguous')source=lookup(careers,null)
    }
    careers=source?.url||board||careers||null
    if(!source){
      const candidate=board&&core.candidate(board)
      // A recognized board may need an employer name or a human check.
      // Keep that public lead on the same receipt, just like a website.
      if(board&&!candidate)return step('review',{careers,reason:'unverified',ats:core.system?.(board)})
      if(trial&&candidate)return importBoard(job,board,candidate,{step,phase,signal,logoFor:artwork,website},linked,home)
      return step('review',{careers,reason:candidate?'unsupported':reason,ats:candidate?.ats})
    }
    // A reviewer can identify an existing board, but cannot redirect
    // a receipt to an unrelated employer that declares a different domain.
    if(source.brandKey&&job.data.imported&&job.data.admission!==admissionIdentity(source))
      return step('review',{careers,reason:'unverified'})
    if((job.data.reviewed||linked)&&source.domain&&employerDomain(job.url)!==source.domain&&!direct)
      return step('review',{careers,reason:'unverified'})
    await phase('checking',{careers,name:source.name,source:source.key,ref:source.ref,seal:directory.digest,
      added:!!source.brandKey,foundJobs:source.n})
    if(!source.n)return step('empty')
    if(map.digest!==directory.digest)return step('publishing')
    const match=map.identify(source)
    if(!match)return step('review',{reason:'ambiguous'})
    const {domain,org}=match
    await phase('branding',{org})
    const icon=domain&&!website?(source.brandKey?store.brand(domain)?.id||null:await artwork(source,signal)):null
    manual?.check()
    if(icon)onIcon(domain,icon)
    await phase('mapping',{icon})
    const result=await map.verify(source.name,org,true)
    if(!result||source.brandKey&&result.matches!==source.n)return step('publishing')
    // A Studio handoff needs positive evidence from this serving reader,
    // even if an injected search adapter returns a stale or empty proof.
    if(manual&&(result.version!==map.version||!Number.isSafeInteger(result.matches)||result.matches<1))
      return step('publishing')
    step('ready',result)
  }

  let task,timer,closed=false
  const controller=new AbortController()
  // One explicit Studio reservation, independent of start/wake. Share the
  // worker's lifetime and single publisher slot, never its drain or timers.
  async function processLead(url,{signal,advance,website}={}){
    if(closed||retiring||task)return null
    // Missing Studio authorization must not spend an attempt or a credit.
    if(typeof advance!=='function')throw new TypeError('Studio advance callback required')
    const stop=signal?AbortSignal.any([controller.signal,signal]):controller.signal
    let job,lost=false
    function check(){
      stop.throwIfAborted()
      if(!store.ownsLead(job))throw Error('Lost company lease')
    }
    // Neither an acknowledgement nor the operator's website reader may
    // hold shutdown open or let an expired owner continue.
    async function wait(operation){
      stop.throwIfAborted()
      let cancel
      const cancelled=new Promise(resolve=>{
        cancel=resolve
        stop.addEventListener('abort',cancel,{once:true})
      })
      try{
        const answer=await Promise.race([operation(),cancelled])
        check()
        return answer
      }finally{stop.removeEventListener('abort',cancel)}
    }
    async function report(state){
      const ack=await wait(()=>advance(state))
      if(ack===false||ack?.ok===false){
        lost=true
        throw Error('Studio declined the transition')
      }
    }
    try{
      stop.throwIfAborted()
      job=store.takeLead(url,edition)
      if(!job)return null
      // A cache miss or a reciprocal site check can itself outlive the
      // lease. Recheck immediately before the existing one-off reservation.
      const art=companyArtwork({...options,trial:{assertCurrent(){check();trial?.assertCurrent?.()}}})
      const run=Promise.resolve().then(()=>{
        check()
        return processOne(job,stop,{advance:report,check,wait,logoFor:art.logoFor,website})
      })
      task=run.catch(()=>{})
      await run
      if(job.state==='indexing')check()
      return {state:job.state}
    }catch{
      // Never pass callback errors, URLs or the local receipt to the Studio.
      // Keep a committed activation for reconciliation by the next reader.
      if(job&&!retiring)try{
        if(store.ownsLead(job))store.failed(job)
        else lost=true
      }catch{ /* A replaced lease belongs to its new owner. */ }
      if(stop.aborted)throw new DOMException('Company processing cancelled','AbortError')
      throw Error(lost?'Lost company lease':'Company processing failed')
    }finally{task=null}
  }

  async function drain(){
    while(!closed&&!retiring){
      const job=store.take()
      if(!job){
        // A verified, searchable employer wins over its artwork. The
        // successor picks up work even if the submitting tab has closed.
        // Consume a task before asking the supervisor to refresh so the new
        // worker cannot repeat the same lookup during handover.
        const task=background&&store.nextArtwork(added)
        if(task){
          const changed=await repairIcon(task.source,controller.signal)
          if(closed)return
          store.finishArtwork(task)
          if(changed){
            await trial.refresh(controller.signal)
            retiring=true
            break
          }
          continue
        }
        if(repairs.length){
          await repairIcon(repairs.shift(),controller.signal)
          continue
        }
        // Jobs win over artwork. A late kit only replaces the presentation
        // on this same edition. No new import, search index or MCP batch.
        const pending=nextKit()
        if(!pending||pending.wait>0)break
        if(await completeKit(pending,controller.signal)){
          await trial.refresh(controller.signal)
          retiring=true
        }
        break
      }
      try{await processOne(job,controller.signal)}
      catch{store.failed(job)}
    }
  }
  function wake(){
    if(closed||task||retiring)return
    clearTimeout(timer)
    // Keep requests independent of worker lifetime. A disconnected visitor can
    // return later and the durable queue resumes after a restart or lost lease.
    task=new Promise(resolve=>setImmediate(resolve)).then(drain).catch(()=>{
      console.error('Company queue temporarily unavailable')
    }).finally(()=>{
      task=null
      if(closed||retiring)return
      const due=store.due()
      const delay=Math.min(due==null?Infinity:due-Date.now(),nextKit()?.wait??Infinity)
      if(Number.isFinite(delay))timer=setTimeout(wake,Math.max(20,delay)).unref()
    })
  }
  return {
    edition,processLead,
    start(){store.reconcile(edition,added,options.activeEdition);wake()},
    submit(url){
      const receipt=store.submit(recognize(url)||url,edition,{markFresh:true})
      wake()
      return receipt
    },
    retry(ticket){store.retry(ticket);wake();return store.status(ticket)},
    wake,
    async idle(){await task},
    async close(){closed=true;clearTimeout(timer);controller.abort();await task}
  }
}
