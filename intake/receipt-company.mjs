// Resolve a verified receipt against the pinned Map files. Admission,
// withdrawals and publication consent belong to the caller.
import {DatabaseSync} from 'node:sqlite'
import {pathToFileURL} from 'node:url'
import {regionsOf} from '../data/places.mjs'
import {joinEdition} from '../map-edition.mjs'
import {boardId} from '../search-parts.mjs'
import address from '../public/intake.js'
import {boardEndpoints} from './boards.mjs'
import {additionalPosting} from './board-targets.mjs'
import {domainName} from './brand.mjs'
import {profileSlug} from './company-kit.mjs'

const text=value=>typeof value==='string'&&value.length>0&&value.trim()===value
const validRef=id=>typeof id==='string'&&/^jc_[a-f0-9]{24}$/.test(id)
const validDomain=d=>text(d)&&domainName(d)===d&&!d.startsWith('www.')

// Both the named base index and SQLite's UNIQUE autoindex are valid.
// Check before execution so a missing index cannot turn a miss into a scan.
function indexed(db,sql,...params){
  const plan=db.prepare('EXPLAIN QUERY PLAN '+sql).all(...params)
  if(plan.some(row=>/\b(SCAN|AUTOMATIC)\b/i.test(row.detail)))throw Error('Missing receipt index')
  return db.prepare(sql)
}

function open(part){
  const db=new DatabaseSync(part.catalog,{readOnly:true})
  try{
    db.prepare('ATTACH ? AS brands').run(pathToFileURL(part.brands).href+'?mode=ro')
    db.exec('BEGIN')
    const meta=JSON.parse(db.prepare('SELECT json FROM metadata WHERE rowid=1').get().json)
    if(!text(part.id)||!text(part.manifest.hash)||meta.seal!==part.manifest.hash||
       part.manifest.id!=null&&part.manifest.id!==part.id||!Number.isSafeInteger(meta.total)||meta.total<0||
       meta.total!==part.manifest.listed||meta.built!==part.built||
       db.prepare('SELECT id FROM brands.edition WHERE rowid=1').get()?.id!==part.id)
      throw Error('Mismatched receipt edition')
    const find=indexed(db,`SELECT p.ref,p.rowid id,c.company,c.url,b.label,b.board,b.domain,b.identity
      FROM posting p LEFT JOIN card c ON c.rowid=p.rowid
      LEFT JOIN brands.logos b ON b.card=p.rowid WHERE p.ref=? LIMIT 2`,Buffer.alloc(12))
    if(find.columns()[0].type!=='BLOB')throw Error('Incompatible posting key')
    return {db,find}
  }catch(error){db.close();throw error}
}

// The closed bridge stores ATS:tenant without the region. Bind it to
// the canonical URL as well, even if the same tenant exists in both regions.
function ownsBoard(key,board){
  if(!text(key))return false
  const [ats,slug]=key.split(':')
  return key===ats+':'+slug&&[undefined,'eu','us','com'].some(region=>
    boardEndpoints(board,{ats,board:slug,region}))
}

function onBoard(url,board){
  if(!text(url)||!url.startsWith('https://'))return false
  const link=address.searchLink(url)
  if(link?.board===board){
    if(link.job)return true
    // The public paste parser exposes numeric SmartRecruiters links only.
    // Validate the full alphanumeric path with the intake reader. The
    // stable binary reference, never this URL token, selects the posting.
    const u=new URL(url)
    if(u.hostname!=='jobs.smartrecruiters.com')return false
    const [,tenant,post]=u.pathname.split('/')
    return additionalPosting({url,source:{posting_id:post?.split('-')[0]}},board,
      {ats:'smartrecruiters',board:tenant})
  }
  // A global Workable shortcode needs the separate tenant proof from
  // the sealed bridge. Never infer an account from that link by itself.
  return board.startsWith('https://apply.workable.com/')&&link?.host==='apply.workable.com'&&link.board===link.job
}

// supplement-v1 appends a contiguous range per source. Its sealed logos
// have no identity index. Seek just that range instead of rebuilding the
// in-memory search bridge for every receipt.
function boardRange(edition,board){
  let end=edition.primary.manifest.listed,range=null
  for(const source of edition.manifest.intake.sources){
    if(!Number.isSafeInteger(source.n)||source.n<1||source.n>500)throw Error('Invalid source size')
    if(source.url===board){
      if(range||!text(source.key))throw Error('Ambiguous receipt board')
      range={source,org:boardId(source),first:end+1,last:end+source.n}
    }
    end+=source.n
  }
  return range
}

function reviewed(db,org,board,domain){
  const [row,duplicate]=indexed(db,'SELECT slug,record FROM brands.companies WHERE id=? LIMIT 2',org).all(org)
  if(!row||duplicate)return null
  const c=JSON.parse(row.record)
  if(c.id!==org||c.status!=='verified'||c.slug!==row.slug||!validDomain(c.domain)||
     domain!=null&&c.domain!==domain||!Array.isArray(c.domains)||!c.domains.includes(c.domain)||
     !Array.isArray(c.boards)||!c.boards.includes(board)||!Array.isArray(c.aliases))return null
  return c
}

// Count the whole current @org, including other approved boards and
// aliases. Each logo has one card, even when geo covers several markets.
function summary(db,org,range,company,version){
  const {name}=company
  const slug=range?profileSlug(name,org):company.slug
  if(!text(name)||name.length>150||/[\x00-\x1f<>]|:\/\//.test(name)||
     !text(slug)||!/^([a-z0-9]+-)*[a-z0-9]+$/.test(slug))return null
  const args=range?[range.first,range.last]:[org]
  const rows=indexed(db,`SELECT b.domain,b.board,b.label,b.identity,c.company,f.geo
    FROM brands.logos b LEFT JOIN card c ON c.rowid=b.card LEFT JOIN facts f ON f.rowid=b.card
    WHERE `+(range?'b.card BETWEEN ? AND ?':'b.identity=?'),...args)
  const countries=new Set()
  let matches=0
  for(const row of rows.iterate(...args)){
    if(row.label!==row.company||typeof row.geo!=='string')return null
    if(range){
      if(row.identity!==null||row.domain!==company.brandKey||row.board!==company.key||row.label!==name)return null
    }else if(row.domain!==company.domain||!company.boards.includes(row.board)||
      row.label!==name&&!company.aliases.includes(row.label))return null
    if(row.geo)for(const cc of row.geo.split(' ')){
      if(!countries.has(cc)&&!regionsOf(cc).length)return null
      countries.add(cc)
    }
    matches++
  }
  if(!matches||range&&matches!==company.n)return null
  return {org,name,matches,countries:countries.size,profile:{path:'/map/company/'+slug},version}
}

// The edition fixes the identity, route and counts. A reviewed employer
// may still be omitted from the site (e.g. unavailable brand). Confirm
// the route against the serving companies index before issuing ready.
export function resolveReceiptCompany(options){
  const parts=[]
  try{
    const {edition,board,refs,domain}=options??{}
    const target={}
    // The intake reader verifies at most 500 distinct postings per cut.
    if(!text(board)||address.boardAddress(board,target)!==board||target.board!==board||
       domain!=null&&!validDomain(domain)||!Array.isArray(refs)||!refs.length||
       refs.length>500||new Set(refs).size!==refs.length||!Array.from(refs).every(validRef))return null
    const primary=edition.primary??edition
    const current=edition.supplement?joinEdition(primary,edition.supplement):edition
    if(primary.manifest.intake||current.id!==edition.id||current.version!==edition.version||
       current.manifest.hash!==edition.manifest.hash||current.built!==edition.built||
       !text(current.version)||!Number.isFinite(Date.parse(current.built)))return null
    const version=Date.parse(current.built).toString(36)+'-'+current.version
    const range=current.supplement&&boardRange(current,board)
    if(range&&domain!=null&&range.source.domain!==domain)return null
    parts.push(open(primary))
    if(current.supplement)parts.push(open(current.supplement))

    // Missing references may simply have expired. Every surviving one
    // must independently point to the same owner in exactly one layer.
    const active=range?parts[1]:parts[0]
    let owner
    for(const id of refs){
      const ref=Buffer.from(id.slice(3),'hex')
      for(const part of parts){
        const [row,duplicate]=part.find.all(ref)
        if(!row)continue
        if(duplicate||!ref.equals(row.ref)||part!==active||row.company!==row.label||
           !onBoard(row.url,board))return null
        if(range){
          if(row.id<range.first||row.id>range.last)return null
        }else if(row.id<1||row.id>primary.manifest.listed||!text(row.identity)||
          !/^[a-f0-9]{20}$/.test(row.identity)||!ownsBoard(row.board,board)||
          owner&&owner.identity!==row.identity)return null
        owner=row
      }
    }
    if(!owner)return null
    const org=range?range.org:owner.identity
    const company=range?range.source:reviewed(active.db,org,owner.board,domain)
    return company?summary(active.db,org,range,company,version):null
  }catch{
    // Missing evidence or a failed read must never confirm a receipt or
    // expose a local path, a reference or a SQLite error to the visitor.
    return null
  }finally{for(const {db} of parts)db.close()}
}
