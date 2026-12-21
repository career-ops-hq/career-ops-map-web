import {digest} from './artifacts.mjs'

// Match recommendations.usableTitle without importing its edition reader.
// The compact builder must also work with no active catalog or review files.
const placeholder=/^(?:test(?: job| uat| posting| position)?|do not apply|prueba|dummy job|test requisition|test vacancy)(?:\s*[-–:]\s*.*)?$/i
const mismatch=()=>{throw Error('Profile and search results disagree')}

function postingSignals(rows,total){
  let seen=0,dated=0,old=0
  const counts=new Map()
  for(const row of rows){
    if(++seen>total)mismatch()
    if(row.day!=null)dated++
    if(row.day>365){old++;continue}
    const title=(row.title||'').trim().replace(/\s+/g,' ')
    if(title&&title.length<=80&&title.split(' ').length<=10&&!placeholder.test(title))
      counts.set(title,(counts.get(title)||0)+1)
  }
  if(seen!==total)mismatch()
  const roles=[...counts].sort((a,b)=>b[1]-a[1]||a[0].localeCompare(b[0],'en'))
    .slice(0,3).map(([title,n])=>({title,n}))
  return {old,dated,roles}
}

function checkPage(data,{id,name,card},version){
  const {total,remote,unplaced,countries,cards}=data??{}
  if(!Number.isSafeInteger(total)||total<1||!Array.isArray(countries)||
     ![remote,unplaced].every(n=>Number.isSafeInteger(n)&&n>=0&&n<=total)||
     !Array.isArray(cards)||!cards.length||cards.length>total||
     (data.offset!==undefined&&data.offset!==0)||(data.matches!==undefined&&data.matches!==total)||
     (data.meta?.version!==undefined&&data.meta.version!==version))mismatch()
  const seen=new Set()
  for(const job of cards){
    if(job?.org!==id||job.company!==name||
       (job.logo!==undefined&&job.logo!==card.logo)||
       (job.brand?.mark!==undefined&&job.brand.mark!==card.brand?.mark))mismatch()
    if(job.id!=null){
      if(seen.has(job.id))mismatch()
      seen.add(job.id)
    }
  }
}

function collectArtwork({card,fields,assets},images){
  const links=new Set([fields.logo])
  if(fields.banner)links.add(fields.banner)
  if(card.brand?.mark)links.add(card.brand.mark)
  if(card.logo!==fields.logo)throw Error('Invalid community asset')
  for(const {path,body} of assets){
    const file=/^\/map-assets\/[a-f0-9]{24}-([a-zA-Z0-9_-]+\.webp)$/.exec(path)?.[1]
    if(!file||!links.delete(path))throw Error('Invalid community asset')
    const bytes=Buffer.from(body,'base64')
    if(!bytes.length||bytes.toString('base64')!==body||path!=='/map-assets/'+digest(bytes)+'-'+file)
      throw Error('Invalid community asset')
    images.set(path,{file,bytes})
  }
  if(links.size)throw Error('Missing community asset')
}

// The caller supplies validated public kits and a decorated first page per
// tenant. Never infer identity, aliases or editorial approval from a name.
export function addCommunityPages({profiles,entries,index,redirects,version,search,asset,citySlug,rows}){
  const ids=new Set(index.map(c=>c.id)),slugs=new Set(index.map(c=>c.slug))
  const pending=[],images=new Map()
  for(const source of profiles){
    const {id,name,slug,fields,card}=source
    if(entries.has(slug)||slugs.has(slug)||redirects.has(slug)||citySlug(slug))
      throw Error('Community profile URL collision')
    if(ids.has(id)||card.org!==id)throw Error('Community profile identity collision')
    slugs.add(slug)
    ids.add(id)
    collectArtwork(source,images)
    const data=search(id)
    checkPage(data,source,version)
    const {total,remote,countries,unplaced}=data
    const {old,dated,roles}=postingSignals(rows(id),total)
    const path='/map/company/'+slug
    const summary={id,name,slug,path,total,remote,unplaced,markets:countries.length,aliases:[],
      logo:fields.logo,inset:fields.inset,accent:fields.accent,community:true,seo:false}
    const profile={...summary,...fields,old,dated,roles,top:countries.slice(0,5),related:[],version}
    // The page and the directory must agree even if the kit gains new fields.
    if(Object.keys(summary).some(key=>profile[key]!==summary[key]))
      throw Error('Community profile and directory disagree')
    pending.push({summary,entry:{profile,data}})
  }
  // A later mismatch must never leave a partial directory or dangling links.
  for(const [path,{file,bytes}] of images){
    if(asset(file,bytes)!==path)throw Error('Invalid community asset')
  }
  for(const {summary,entry} of pending){
    entries.set(summary.slug,entry)
    index.push(summary)
  }
  return {entries,index,redirects}
}
