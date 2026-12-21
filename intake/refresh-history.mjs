// A refresh can shift every global row after a removed posting. Build a
// bounded link table on the private publisher, never on a search request.
import {DatabaseSync} from 'node:sqlite'
import {pathToFileURL} from 'node:url'
import {isDeepStrictEqual} from 'node:util'
import {publishedParents,maxLinkedEditions,jobTargets} from '../map-edition.mjs'
import {verifySupplement} from './snapshot.mjs'

const sameEmployer=(a,b)=>a&&b&&['key','url','brandKey','name','domain','linked'].every(key=>a[key]===b[key])

// Counts and the first reference can stay identical after a title edit.
// Compare private cards by reference so row shifts never implicate unrelated
// employers. Only differing rows cross into JS, only on the publisher.
function changedCards(before,after,mark){
  const db=new DatabaseSync(after.supplement.catalog,{readOnly:true})
  try{
    db.prepare('attach ? as prior').run(pathToFileURL(before.supplement.catalog).href+'?mode=ro')
    const rows=db.prepare(`select b.card was,a.card now from prior.intake_cards b
      full join main.intake_cards a on a.ref=b.ref where b.card is not a.card`)
    for(const {was,now} of rows.iterate()){
      const old=was&&JSON.parse(was),next=now&&JSON.parse(now)
      if(old&&next&&isDeepStrictEqual(old,next))continue
      if(old)mark(old.employer.name)
      if(next)mark(next.employer.name)
    }
  }finally{db.close()}
}

function checkTransition(before,after,replacement){
  const old=before.manifest.intake.sources,next=after.manifest.intake.sources
  if(!replacement){
    if(old.length+1!==next.length||!isDeepStrictEqual(old,next.slice(0,-1)))throw Error('Different source prefix')
    return
  }
  // An approved refresh of a single tenant cannot introduce a new
  // employer, change identity, or make unrelated employers disappear.
  if(next.length!==old.length&&next.length!==old.length-1)throw Error('Unexpected refresh size')
  const sources=new Map(old.map(s=>[s.key,s]))
  // snapshot.mjs requires the employer name on every card and rejects
  // duplicate names. A replacement can affect at most one such employer.
  const changed=new Set()
  const mark=name=>{
    changed.add(name)
    if(changed.size>1)throw Error('Multiple refreshed sources')
  }
  for(const entry of next){
    const previous=sources.get(entry.key)
    if(!sameEmployer(entry,previous))throw Error('Unexpected refresh ownership')
    if(!isDeepStrictEqual(entry,previous))mark(entry.name)
    sources.delete(entry.key)
  }
  for(const entry of sources.values())mark(entry.name)
  changedCards(before,after,mark)
}

export async function refreshHistory(current,root,signal){
  const past=[]
  let replaced=false,child=current
  for(const prior of publishedParents(current,root)){
    signal?.throwIfAborted()
    replaced ||= child.manifest.intake.replaces!==undefined
    past.push(prior)
    child=prior
    if(past.length===maxLinkedEditions)break
  }
  // Original releases keep the cheaper certified prefix representation.
  child=current
  for(const old of past){
    if(replaced)await verifySupplement(old.supplement,signal)
    checkTransition(old,child,child.manifest.intake.replaces!==undefined)
    child=old
  }
  if(replaced)return jobTargets(current,past)
}
