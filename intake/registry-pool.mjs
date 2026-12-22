// Private inbox path for the registry owner. A merged employer can be
// missing both from today's reader pin and from the last published catalog.
// The newer tree and open proposals can veto a referral, never grant one.
import {join} from 'node:path'
import {pathToFileURL} from 'node:url'
import {registry} from './registry.mjs'
import {screenRegistryInbox} from './registry-screen.mjs'
import {registryConcern} from './registry-triage.mjs'
import {readCoreBoards} from './registry-snapshot.mjs'

const check=ok=>{if(!ok)throw Error()}
const text=value=>typeof value==='string'&&value.trim().length>0
const lower=value=>value.toLowerCase()

// Read only the coordinates of pending proposals. In particular, never
// substitute an author, board account or unverified label for a company name.
function proposed(row){
  const {ats,board,region}=row
  check(text(ats)&&text(board)&&(region==null||text(region)))
  return {ats,board,...(region==null?{}:{region})}
}

async function exclusions({env,core,community,policy,signal}){
  const root=env.MAP_REGISTRY_ROOT
  const load=path=>import(pathToFileURL(join(root,path)))
  const [adapter,{identityOf,identityOfRow},{registryBoardKey},{mayAsk,CHECKED_SYSTEMS}]=await Promise.all([
    registry(root),load('catalog/registry-seed/identity.mjs'),load('catalog/read-list.mjs'),
    load('catalog/registry-seed/systems.mjs')
  ])
  signal?.throwIfAborted()
  const current=new Set(),pending=new Set(),urls=new Set(),keys=new Set(),active=new Set()
  const cover=(row,identity,set)=>{
    check(text(identity))
    set.add(identity)
    const address=row.careers_url??adapter.boardURL(row)
    if(address!=null){
      check(text(address))
      urls.add(lower(address))
      const key=registryBoardKey({...row,careers_url:address})
      if(key!=null){
        check(text(key))
        keys.add(lower(key))
      }
    }
  }
  for(const row of readCoreBoards(env.MAP_EMPLOYER_REPO,core)){
    if(row.retired!==true)active.add(row.ats)
    cover(row,identityOfRow(row),current)
  }
  for(const input of community){
    const row=proposed(input)
    cover(row,identityOf(row),pending)
  }
  for(const ats of policy.snapshot.systems)
    check(active.has(ats)&&Object.hasOwn(CHECKED_SYSTEMS,ats)&&CHECKED_SYSTEMS[ats].enabled!==false)

  return ({key,url})=>{
    // Require the independent employer importer to agree with the inbox
    // importer. Never try to repair an unexpected site or region by hand.
    const row=adapter.candidate(url)
    if(!row||registryBoardKey({...row,careers_url:url})!==key||!mayAsk(row))return 'review'
    const identity=identityOf(row)
    check(text(identity))
    if(current.has(identity))return 'merged'
    if(pending.has(identity))return 'pending'
    if(keys.has(lower(key))||urls.has(lower(url)))return 'review'
    return null
  }
}

/** Inputs come from one frozen operator manifest. No network, ATS reading,
 * ledger claim, or name resolution. The caller still enforces the active
 * directory, supplements, journal, ledger and joint handoff approval. */
export async function inboxReferralPool({env,review,policy,signal}){
  try{
    const {core,day,urls,community,manual=[]}=review
    check(!Object.hasOwn(review,'entries')&&Array.isArray(community)&&community.length<=12500)
    check(Array.isArray(manual)&&manual.length<=5000&&manual.every(text)&&new Set(manual).size===manual.length)
    const holds=new Set(manual)
    const screen=await screenRegistryInbox({urls,registryRoot:env.MAP_REGISTRY_ROOT,policy,day,signal})
    const {received,registered,retired,stopped,review:unresolved}=screen.summary
    const screening={received,registered,retired,stopped,review:unresolved,merged:0,pending:0,screened:0}
    const exclude=await exclusions({env,core,community,policy,signal})
    const entries=[],questions=[]
    for(const entry of screen.entries){
      const reason=exclude(entry)
      if(reason)screening[reason]++
      else{
        entries.push(entry)
        if(holds.has(entry.key)||registryConcern(entry.key)!==null)questions.push(entry.key)
      }
    }
    signal?.throwIfAborted()
    await policy.assertCurrent()
    screening.screened=entries.length
    check(received===registered+retired+stopped+screening.review+screening.merged+screening.pending+entries.length)
    return {entries,manual:questions,screening}
  }catch{
    if(signal?.aborted)throw new DOMException('Inbox review cancelled','AbortError')
    throw Error('Cannot reconcile the inbox with the approved registry inputs')
  }
}
