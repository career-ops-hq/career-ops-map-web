// Read-only lookup for pasted links. Use the same canonicalization and
// evidence as an import. This module has no HTTP client, queue or budget.
import {DatabaseSync} from 'node:sqlite'
import address from '../public/intake.js'
import {employerDomain} from './registry.mjs'

export function validLookup(board,job){
  const target=typeof board==='string'&&address.searchLink(board)
  if(!board||target?.lookup!==board)return false
  // A global Workable shortcode is only a posting key. A missing job
  // must never turn it into a company lookup on the shared ATS domain.
  if(job===undefined)return !target.job
  if(typeof job!=='string'||job.length>300)return false
  const link=address.searchLink(job)
  return link?.board===board&&link.job===job
}

// An existing employer may have been added using an ATS link first.
// Site evidence is written only after verifying the reciprocal link,
// scoped to the same board, declared domain and employer name.
export function publishedSource({directory,added=[],store,map},url,board){
  let existing=directory.lookup(url,board||undefined)
  if(!existing&&board&&map?.printedBoard){
    // Use the stable reference, never a case-insensitive name match alone.
    const variant=directory.variant?.(board)
    if(variant&&map.printedBoard(variant,board))existing=variant
  }
  const domain=!board&&employerDomain(url)
  const matches=added.filter(s=>board?s.url===board:
    domain&&s.domain===domain&&(s.linked||store?.hasSite(s)))
  if(matches.length>1||matches.length&&existing&&existing.key!==matches[0].key)return null
  return matches[0]||existing||null
}

export function createLookup({base,directory,core,map,receipt,store}){
  const editions=base.supplement?[base.supplement,base.primary]:[base]
  const added=base.manifest.intake?.sources||[]
  const dbs=editions.map(e=>new DatabaseSync(e.catalog,{readOnly:true}))
  // by_url exists on both editions. Do not inspect every job at a
  // large employer, or guess at a listing by matching title or city.
  const fields='SELECT c.rowid id,c.company,p.ref,c.title,c.location '+
    'FROM card c JOIN posting p ON p.rowid=c.rowid WHERE '
  const queries=dbs.map(db=>({
    reference:db.prepare(fields+'p.ref=? LIMIT 2'),
    exact:db.prepare(fields+'c.url=? LIMIT 2'),
    range:db.prepare(fields+'c.url>=? AND c.url<? LIMIT 2')
  }))
  function postings(job){
    // Greenhouse publishes both boards.* and job-boards.*. Some stored
    // URLs also carry a source query. Keep the region, tenant and whole
    // posting ID exact. A bounded index range for '?' through (but not
    // including) '@' matches only the query suffix under SQLite BINARY.
    // Do not guess on a collision between two jobs or two editions.
    // Some official listings end in a slash. Treat both spellings as
    // potential matches and refuse an exact hit if they resolve to two jobs.
    const paths=[job,job+'/']
    if(/^https:\/\/job-boards\.(?:eu\.)?greenhouse\.io\//.test(job))
      paths.push(job.replace('https://job-boards.','https://boards.'))
    // A legacy embed can be the catalog's only copy. Rebuild its
    // indexed URL from the clean public ID, never from a pasted query.
    const gh=job.match(/^https:\/\/job-boards\.((?:eu\.)?greenhouse\.io)\/([\w.-]+)\/jobs\/(\d{1,20})$/)
    const embed=gh&&'https://boards.'+gh[1]+'/embed/job_app?for='+gh[2]+'&token='+gh[3]+'&gh_jid='+gh[3]
    const rows=[]
    for(const {exact,range} of queries){
      if(embed)rows.push(...exact.all(embed))
      for(const path of paths){
        rows.push(...exact.all(path),...range.all(path+'?',path+'@'))
        if(rows.length>1)return []
      }
    }
    return rows
  }
  const posting=row=>({name:row.company,version:map.version,jobId:row.id,
    jobTitle:row.title?.slice(0,128),jobLocation:row.location?.slice(0,96)})
  function boardExample(source){
    // A verified directory reference is enough to open one published
    // example, even when grouping the employer would merge namesakes.
    // Only a board lookup may return an example. A request for a
    // specific posting must never surface another job in its place.
    if(!source?.n||!/^jc_[a-f0-9]{24}$/.test(source.ref))return null
    const ref=Buffer.from(source.ref.slice(3),'hex')
    const [row,other]=queries.flatMap(q=>q.reference.all(ref))
    if(other||!row?.title||row.company!==source.name)return null
    return {state:'board',...posting(row)}
  }
  async function company(source,row){
    if(!source)return null
    if(!source.n)return {state:'empty',...(source.name?{name:source.name}:{})}
    const identity=map.identify(source)
    if(!identity)return null
    const result=await map.verify(source.name,identity.org,'link')
    if(!result||source.brandKey&&result.matches!==source.n)return null
    const view=receipt({state:'ready',name:source.name,...(identity.org?{org:identity.org}:{}),...result})
    if(!row)return view
    if(row.company!==source.name)return null
    const found=map.identify({...source,ref:'jc_'+Buffer.from(row.ref).toString('hex')})
    return found&&found.org===identity.org&&found.domain===identity.domain?view:null
  }
  let featured
  async function highlight(){
    // Only the active supplement can substantiate this story. Skip
    // placeholder tiles and never infer a contribution from a receipt.
    for(const source of added.toReversed()){
      if(!source.brandKey)continue
      const result=await company(source)
      if(result?.state==='ready'&&result.matches===source.n&&
        result.profile?.logo?.endsWith('-logo.webp')&&result.countries>1)return result
    }
    return null
  }
  return {
    async lookup(board,job){
      if(!validLookup(board,job))throw Error('Invalid lookup')
      if(map.digest!==directory.digest)throw Error('Catalog changed')
      const source=job===board?null:publishedSource({directory,added,store,map},board,core.recognize(board))
      const row=job&&postings(job)[0]
      const view=await company(source,row)
      if(!row){
        if(view)return view
        if(!job)return boardExample(source)
        return source?.n>0?{state:'unmatched',name:source.name,version:map.version}:null
      }
      // An exact link can prove one job even when it cannot prove the
      // employer (for example two companies with the same name). Opening
      // that card must not attach an ambiguous company filter or profile.
      const hit=posting(row)
      return view?.state==='ready'?{...hit,...view}:{state:'posting',...hit}
    },
    // The publisher is replaced atomically with every revision. Collapse
    // simultaneous visitors to one validation, clearing transient failures.
    highlight:()=>featured??=highlight().catch(error=>{featured=null;throw error}),
    close(){for(const db of dbs)db.close()}
  }
}
