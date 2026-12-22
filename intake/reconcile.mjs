import {DatabaseSync} from 'node:sqlite'
import {pathToFileURL} from 'node:url'
import {placesOf} from '../data/places.mjs'
import {companyKey} from '../filters.mjs'
import {boardEndpoints,samePosting} from './boards.mjs'
import address from '../public/intake.js'

const text=value=>typeof value==='string'&&value.trim().length>0
const reference=value=>typeof value==='string'&&/^jc_[a-f0-9]{24}$/.test(value)
const domainName=value=>typeof value==='string'&&/^[a-z0-9][a-z0-9.-]*\.[a-z]{2,}$/.test(value)

// Keep the comparison in the same read snapshot as the identity checks.
// Match indexCards' literal public fields, not search-normalized strings.
// A newer base has a different clock for facts.day. Only compare absolute
// first-seen seconds and the searchable geography, never relative ages.
function sameContent(row,card){
  if(!Object.hasOwn(row,'title'))return !['title','locations','posted_on'].some(k=>Object.hasOwn(card,k))
  const locations=card.locations??[],posted=card.posted_on??null
  if(!text(card.title)||!Array.isArray(locations)||!Array.from(locations).every(text)||
     posted!==null&&!text(posted)||row.title!==card.title||row.location!==locations.join(' · ')||
     row.posted!==posted)return false
  if(!Object.hasOwn(row,'seen'))return true
  const place=placesOf(card)
  return row.seen===Math.floor(Date.parse(card.listing.first_seen_at)/1000)&&
    row.geo===place.in.join(' ')&&row.remote===Number(place.remote)
}

// Brand keys omit the region. Use the actual tenant URL first, including
// aliases. An unbound Workable shortcode under the same name is ambiguous
// even if the board has disappeared from the latest supplement.
function possibleBoardMatch(row,reading){
  const parts={}
  if(text(row.url))address.boardAddress(row.url,parts)
  if(parts.board?.toLowerCase()===reading.url.toLowerCase())return true
  const {ats,board,region}=reading.cards[0].source
  if(!text(row.board))return ats==='workable'&&/^https:\/\/apply\.workable\.com\/j\//.test(row.url)
  if(row.board.toLowerCase()!==ats+':'+board.toLowerCase())return false
  // A conflicting URL cannot override a positive board binding. Only a
  // recognized alternative region can legitimately share that binding.
  const other=ats==='personio'?(region==='com'?null:'com'):(region==='eu'?'us':'eu')
  return !boardEndpoints(parts.board,{ats,board,region:other})
}

// The official builder only stores a logo row when it has domain evidence.
// A reviewed identity is optional, and is not the supplement's boardId.
function ownership(rows,reading,matched,board){
  const {name,domain}=reading.profile
  const domains=new Set(),identities=new Set()
  let covered=0
  for(const row of rows){
    if(row.company!==name)return 'name-collision'
    if(row.brandCard!=null&&row.label!==name)return 'source-conflict'
    if(matched.has(row.id)){
      if(row.brandCard!=null&&row.board!==board)return 'source-conflict'
      covered++
    }else{
      if(possibleBoardMatch(row,reading))return 'unexpected-posting'
      if(!row.identity||!text(row.board))return 'name-collision'
    }
    if(row.brandCard!=null){
      if(!domainName(row.domain)||domain&&row.domain!==domain)return 'unverified-identity'
      domains.add(row.domain)
    }
    if(row.identity!=null&&(!row.domain||typeof row.identity!=='string'||!/^[a-f0-9]{20}$/.test(row.identity)))return 'unverified-identity'
    identities.add(row.identity)
    // Other boards can only share this employer if the reviewed identity
    // agrees. Mixing it with name-only rows would omit some of the jobs.
    if(domains.size>1||identities.size>1)return 'unverified-identity'
  }
  if(covered!==matched.size)return 'unverified-identity'
  return null
}

// Indexed URL ranges catch a tenant already present under a different name
// even if none of its old posting IDs survive. Include the aliases emitted
// by the supported ATS. Global shortcodes have no tenant in their URL.
function boardPrefixes(url,source){
  const prefixes=[url+'/']
  if(source.ats==='greenhouse'){
    const legacy=url.replace('https://job-boards.','https://boards.')
    prefixes.push(legacy+'/')
    for(const host of [url,legacy])prefixes.push(new URL(host).origin+'/embed/job_app?for='+source.board+'&')
  }
  if(source.ats==='smartrecruiters')prefixes.push(url.replace('https://careers.','https://jobs.')+'/')
  if(source.ats==='join')prefixes.push(url.replace('https://join.','https://www.join.')+'/')
  // The registry folds tenant tokens, while the URL index is binary.
  return new Set(prefixes.flatMap(prefix=>[prefix,prefix.toLowerCase()]))
}
// Every generated prefix ends in '/' or '&'. Increment that ASCII byte for
// an exclusive upper bound on the same BINARY URL index.
const prefixEnd=prefix=>prefix.slice(0,-1)+String.fromCharCode(prefix.charCodeAt(prefix.length-1)+1)

// Stop at the first unaccounted row. Neither the employer label nor a
// missing search tag may hide a withdrawal still present under this tenant.
function extraPosting(byPrefix,reading,matched){
  for(const prefix of boardPrefixes(reading.url,reading.cards[0].source)){
    for(const {id} of byPrefix.iterate(prefix,prefixEnd(prefix)))if(!matched?.has(id))return true
  }
  return false
}

function indexed(db,sql){
  // SQLite describes a constrained FTS5 MATCH as a virtual-table scan.
  // All physical tables must be reached through an index or a rowid.
  if(db.prepare('EXPLAIN QUERY PLAN '+sql).all().some(row=>/^SCAN (?!w VIRTUAL TABLE INDEX )/.test(row.detail)))
    throw Error('Missing reconciliation index')
  return db.prepare(sql)
}

function referenceLookup(db,primary,meta){
  // Small identity-only fixtures have neither a build nor a listing count.
  // A closed product edition must always provide both card and facts columns.
  const edition=primary.built!=null||primary.manifest?.listed!=null||primary.manifest?.schema!=null||meta?.built!=null
  const minimal=!edition&&db.prepare('select * from card limit 0').columns().length===2
  const fields=minimal?'':',c.title,c.location,c.posted'
  const facts=edition?',f.seen,f.geo,f.remote':''
  const join=edition?' left join facts f on f.rowid=p.rowid':''
  const query=indexed(db,'select p.ref,p.rowid id,c.company,c.url'+fields+facts+
    ' from posting p left join card c on c.rowid=p.rowid'+join+' where p.ref=? limit 2')
  if(query.columns()[0].type!=='BLOB')throw Error('Expected binary posting references')
  return query
}

function stillListed(reading,active,{byId,byUrl,byName,byPrefix}){
  // Check both keys even after a rename, move or change of source.
  for(const {id,url} of reading.cards){
    if(byId.get(Buffer.from(id.slice(3),'hex'))||byUrl.get(url))return true
  }
  // For an active board, ownership and extraPosting below compare the
  // complete set. An omitted board must have no remaining rows at all.
  if(active)return false
  if(extraPosting(byPrefix,reading))return true
  for(const row of byName.iterate('tags:'+companyKey(reading.profile.name))){
    if(possibleBoardMatch(row,reading))return true
  }
  return false
}

// Read stable posting references and URLs; rowids are only used for joins.
// The registry key and the map's internal catalog tuple have different
// encodings. Require the exact rule that verified the input handoff.
export function planReconciliation({primary,readings,sourceKey,withdrawn=[]}){
  if(typeof sourceKey!=='function')throw Error('Missing registry source identity')
  if(!primary?.catalog||!primary?.brands||primary.supplement||primary.manifest?.intake||!Array.isArray(readings))
    throw Error('Expected a closed primary edition and readings')
  const db=new DatabaseSync(primary.catalog,{readOnly:true})
  try{
    db.prepare('attach ? as brands').run(pathToFileURL(primary.brands).href+'?mode=ro')
    // A transient automatic index would itself require a full-table pass.
    db.exec('PRAGMA automatic_index=OFF; BEGIN')
    const meta=primary.manifest&&JSON.parse(db.prepare('select json from metadata').get().json)
    if(primary.manifest&&(db.prepare('select id from brands.edition').get()?.id!==primary.id||
      meta.seal!==primary.manifest.hash))
      throw Error('Catalog and brands edition mismatch')
    const byId=referenceLookup(db,primary,meta)
    const byUrl=indexed(db,'select rowid id from card where url=? limit 2')
    const byName=indexed(db,'select c.rowid id,c.company,c.url,l.card brandCard,l.board,l.label,l.domain,l.identity '+
      'from words w join card c on c.rowid=w.rowid left join brands.logos l on l.card=c.rowid where words match ?')
    const byPrefix=indexed(db,'select rowid id from card where url>=? and url<?')
    const counts=new Map()
    const mark=(kind,value)=>{if(text(value)){const k=kind+':'+value;counts.set(k,(counts.get(k)||0)+1)}}
    const duplicate=(kind,value)=>counts.get(kind+':'+value)>1
    for(const r of readings){
      mark('key',r?.key);mark('board',r?.url)
      if(text(r?.profile?.name))mark('name',companyKey(r.profile.name))
      if(Array.isArray(r?.cards))for(const c of r.cards){mark('id',c?.id);mark('url',c?.url)}
    }
    const carry=[],absorbed=[],conflicts=[]
    const stale=new Set()
    for(const r of withdrawn){
      const active=counts.has('key:'+r.key)
      if(!stillListed(r,active,{byId,byUrl,byName,byPrefix}))continue
      if(active)stale.add(r.key)
      else conflicts.push({key:r.key,reason:'withdrawn-posting'})
    }
    for(const r of readings){
      let reason=null
      const {name,domain}=r?.profile??{},cards=r?.cards
      if(!text(r?.key)||!text(r.url)||!text(name)||!Array.isArray(cards)||!cards.length||
        Object.hasOwn(r,'complete')&&r.complete!==true||
        domain!=null&&domain!==''&&!domainName(domain))reason='invalid-reading'
      else if(duplicate('key',r.key)||duplicate('board',r.url)||duplicate('name',companyKey(name))||
        cards.some(c=>duplicate('id',c?.id)||duplicate('url',c?.url)))reason='duplicate-reading'
      else if(Array.from(cards).some(c=>!reference(c?.id)||!text(c.url)||c.employer?.name!==name||
        c.listing?.state!=='listed'||!text(c.source?.posting_id)))reason='invalid-card'
      else{
        const source=cards[0].source
        if(!boardEndpoints(r.url,source)||new Set(cards.map(c=>c.source.posting_id)).size!==cards.length||
          cards.some(c=>sourceKey(c.source)!==r.key||!samePosting(c,r.url,source)||
            source.ats==='ashby'&&address.boardAddress(c.url)!==r.url))reason='source-conflict'
        else{
          const matched=new Set()
          let changed=false
          for(const c of cards){
            const ids=byId.all(Buffer.from(c.id.slice(3),'hex')), urls=byUrl.all(c.url)
            if(!ids.length&&!urls.length)continue
            if(ids.length!==1||urls.length!==1||ids[0].id!==urls[0].id||ids[0].url!==c.url||ids[0].company!==name){
              reason='posting-collision';break
            }
            if(!sameContent(ids[0],c))changed=true
            matched.add(ids[0].id)
          }
          if(!reason&&matched.size&&matched.size!==cards.length)reason='partial-admission'
          if(!reason&&changed)reason='posting-changed'
          if(!reason&&stale.has(r.key))reason='withdrawn-posting'
          if(!reason&&matched.size){
            reason=ownership(byName.iterate('tags:'+companyKey(name)),r,matched,source.ats+':'+source.board)
            if(!reason&&extraPosting(byPrefix,r,matched))reason='unexpected-posting'
            if(!reason)absorbed.push(r)
          }else if(!reason){
            if(byName.get('tags:'+companyKey(name)))reason='name-collision'
            else if(extraPosting(byPrefix,r))reason='source-conflict'
            else carry.push(r)
          }
        }
      }
      if(reason)conflicts.push({key:r?.key??null,reason})
    }
    return {carry,absorbed,conflicts}
  }finally{db.close()}
}
