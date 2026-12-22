// Produce one small public dictionary for *all* readers of this version.
// Matching happens in the browser. No receipt, submitted address, inbox
// state, or per-company query is needed to check an already published job.
import {maxPublishedBoards,maxBoardPostings,maxPublishedPostings,communityIndexBytes} from './publication-capacity.mjs'
import {digest} from '../artifacts.mjs'
import {boardId} from '../search-parts.mjs'
import {boardEndpoints} from './boards.mjs'
import address from '../public/intake.js'

export function publicBoards({version,sources,readings,profiles}){
  if(!version||!sources.length||sources.length>maxPublishedBoards||sources.length!==readings.length||
     profiles.length!==sources.length)throw Error('Incomplete publication index')
  const rows=new Map(profiles.map(row=>[row.id,row]))
  const byKey=new Map(readings.map(row=>[row.key,row]))
  const companies=sources.map(source=>{
    const board=source.url,org=boardId(source),profile=rows.get(org)
    const reading=byKey.get(source.key)
    if(!reading||reading.url!==board||address.boardAddress(board)!==board||
       !boardEndpoints(board,reading.cards[0]?.source)||!profile?.community||
       !/^\/map\/company\/[a-z0-9-]+$/.test(profile.path)||profile.name!==source.name||
       !Number.isSafeInteger(profile.markets)||profile.markets<0||
       !Number.isSafeInteger(source.n)||source.n<1||source.n>maxBoardPostings||
       profile.total!==source.n||source.n!==reading.cards.length)
      throw Error('Cannot confirm a published employer')
    rows.delete(org)
    byKey.delete(source.key)
    // Only the two-way association checked at admission authorizes a
    // website lookup. Artwork metadata and one-way links never do.
    const host=source.domain
    const domain=source.linked===true&&typeof host==='string'&&host.length<=253&&
      /^(?:[a-z0-9][a-z0-9-]*\.)+[a-z]{2,}$/.test(host)&&!host.startsWith('www.')&&
      host!==new URL(board).hostname?host:null
    // Reuse the immutable tile already packaged with the employer profile.
    // No original website, image URL from the ATS or paid lookup is needed.
    const {path,logo,inset,accent}=profile
    if(logo!=null&&(typeof logo!=='string'||!/^\/map-assets\/[a-f0-9]{24}-(?:logo|initials)\.webp$/.test(logo))||
       inset!=null&&typeof inset!=='boolean'||accent!=null&&(typeof accent!=='string'||!/^#[0-9a-f]{6}$/i.test(accent)))
      throw Error('Invalid published employer artwork')
    return {board,domain,name:profile.name,matches:profile.total,countries:profile.markets,org,
      profile:{path,logo:logo??undefined,inset:inset??undefined,accent:accent??undefined}}
  })
  // Some corporate groups have several tenants. The public domain alone
  // would be ambiguous. A specific tenant URL can still open its own jobs.
  const seen=new Set(),duplicates=new Set()
  for(const row of companies){
    if(row.domain&&seen.has(row.domain))duplicates.add(row.domain)
    seen.add(row.domain)
  }
  for(const row of companies)if(duplicates.has(row.domain))row.domain=null
  const bytes=Buffer.from(JSON.stringify({version,companies}))
  if(bytes.length>communityIndexBytes||companies.reduce((n,c)=>n+c.matches,0)>maxPublishedPostings)
    throw Error('Consolidate the published boards before adding more')
  return {path:'/map-assets/'+digest(bytes)+'-community.json',bytes}
}
