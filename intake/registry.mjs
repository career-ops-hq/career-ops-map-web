// Offline bridge to the very same employer import rules used by the registry.
// Keep its checkout out of the web bundle. No new ATS reader lives in Map.
import {pathToFileURL} from 'node:url'
import {join,resolve,dirname} from 'node:path'
import {openPostingSites} from './posting-sites.mjs'
import {mkdirSync,readFileSync,renameSync,rmSync} from 'node:fs'
import {randomUUID} from 'node:crypto'
import {DatabaseSync} from 'node:sqlite'
import {closedPublication,listedCards,sourceRows,sourceKey} from '../catalog-source.mjs'
import {companyKey} from '../filters.mjs'
import address from '../public/intake.js'

export async function registry(root){
  if(!root)throw Error('Set MAP_REGISTRY_ROOT to the checked-out registry')
  const core=resolve(root,'catalog/registry-seed/vendor/career-ops')
  const load=file=>import(pathToFileURL(join(core,file)))
  const {parseBoardUrl,importList}=await load('seeds/employers-import.mjs')
  const {buildBoardUrl}=await load('lib/ats-board-url.mjs')
  const {loadAggregatorDomains}=await load('seeds/employers-validate.mjs')
  const {cardAtsByRegistryAts}=await load('../../../adp/source-key.mjs')
  const sources=new Map(Object.entries(cardAtsByRegistryAts).map(([system,id])=>[id,system]))
  const aggregatorDomains=loadAggregatorDomains()
  function recognize(value){
    const cleaned=address.boardAddress(value)
    if(!cleaned)return null
    const url=parseBoardUrl(cleaned).careers_url
    return url&&address.boardAddress(url)===cleaned?cleaned:null
  }
  function candidate(url){
    // Feed the canonical CSV reader, including its platform and address rules.
    // Never use a guessed name or a discovered domain as evidence of ownership.
    if(!url||url!==recognize(url)||/[\r\n,"]/.test(url))return null
    const {lines,rejected}=importList(url+'\n',{aggregatorDomains})
    return !rejected.length&&lines.length===1?lines[0]:null
  }
  const boardURL=source=>buildBoardUrl({...source,ats:sources.get(source.ats)??source.ats})
  // Some systems require a company name from a human before they can
  // become a candidate. Keep the provider for triage, never as proof.
  const system=url=>recognize(url)?parseBoardUrl(url).ats:null
  return {recognize,candidate,boardURL,aggregatorDomains,system}
}

// Example sites are legitimate form inputs but not evidence of employer
// identity. Several real boards contain a documentation placeholder.
export function exampleSite(domain){
  return /(?:^|\.)example\.(?:com|org|net)$/.test(domain)
}

export function employerDomain(input){
  if(!input||typeof input!=='string')return null
  const url=address.boardAddress(input)
  return url?new URL(url).hostname.replace(/^www\./,''):null
}

// Compile a small reverse index only from a completed, joined publication. A
// search must still confirm the posting in the active Map edition. No job title,
// application link, CV, description or browser data goes into this directory.
export function buildDirectory(file,{dir,index,hash},core,overrides={}){
  const sources=new Map(),names=new Map()
  for(const part of index.source_files)for(const s of sourceRows(dir,part)){
    const key=sourceKey(s)
    if(sources.has(key))throw Error('Duplicate source')
    sources.set(key,{...s,n:0,domain:null,name:null,ref:null,url:core.boardURL(s)})
  }
  let listed=0
  for(const part of index.shards)for(const c of listedCards(dir,part)){
    const s=sources.get(sourceKey(c.source))
    if(!s||++s.n>s.listed||!/^jc_[a-f0-9]{24}$/.test(c.id))throw Error('Unaccounted registry posting')
    listed++
    if(s.kind!=='employer_board')continue
    const name=c.employer?.name
    const key=s.ats+':'+s.board
    const domain=Object.hasOwn(overrides,key)?overrides[key]:c.employer?.website
    if(!s.ref){
      s.ref=c.id
      s.name=name
      s.raw=domain
      s.domain=employerDomain(domain)
      // Some source records omit the Workday host. Let the pinned parser
      // recover it from an actual posting only when the board agrees.
      if(!s.url&&c.url){
        const url=core.recognize(c.url)
        if(url&&['jobs','site'].some(workday_host=>core.boardURL({...s,workday_host})===url))s.url=url
      }
      if(name){
        const k=companyKey(name)
        names.set(k,(names.get(k)||0)+1)
      }
    }else{
      if(name!==s.name)s.conflict=true
      if(domain!==s.raw&&employerDomain(domain)!==s.domain)s.domain=null
    }
  }
  if(sources.size!==index.totals.sources||listed!==index.totals.listed)throw Error('Incomplete publication')
  const tmp=file+'.'+randomUUID()+'.tmp'
  let db
  try{
    db=new DatabaseSync(tmp)
    // A missing public URL or conflicting names must suppress the lookup
    // result without inviting another collection of a known source.
    db.exec('CREATE TABLE edition (digest TEXT PRIMARY KEY, built TEXT);'+
      'CREATE TABLE source_exclusion (key TEXT PRIMARY KEY) WITHOUT ROWID;'+
      'CREATE TABLE source (key TEXT PRIMARY KEY,url TEXT,domain TEXT,name TEXT,n INTEGER,ref TEXT,uniqueName INTEGER); BEGIN')
    db.prepare('INSERT INTO edition VALUES(?,?)').run(hash,index.built_at)
    const insert=db.prepare('INSERT INTO source VALUES(?,?,?,?,?,?,?)')
    const exclude=db.prepare('INSERT INTO source_exclusion VALUES(?)')
    let indexed=0
    for(const [key,s] of sources){
      if(s.n!==s.listed)throw Error('Source totals differ')
      if(s.kind!=='employer_board')continue
      const url=!s.conflict&&s.url&&(!s.n||s.name)&&address.boardAddress(s.url)
      if(!url){
        exclude.run(key)
        continue
      }
      const name=s.name??null
      insert.run(key,url,s.domain,name,s.n,s.ref,Number(!!name&&names.get(companyKey(name))===1))
      indexed++
    }
    db.exec('CREATE INDEX by_url ON source(url); CREATE INDEX by_domain ON source(domain); COMMIT')
    db.close()
    db=null
    renameSync(tmp,file)
    return {digest:hash,built:index.built_at,indexed,listed}
  }finally{
    db?.close()
    rmSync(tmp,{force:true})
  }
}

export function openDirectory(file,sitesFile=join(dirname(file),'posting-sites.sqlite')){
  const db=new DatabaseSync(file,{readOnly:true})
  const {digest,built}=db.prepare('SELECT * FROM edition').get()
  const byURL=db.prepare('SELECT * FROM source WHERE url=? LIMIT 2')
  const byDomain=db.prepare('SELECT * FROM source WHERE domain=? ORDER BY n DESC LIMIT 20')
  const alternate=openPostingSites(sitesFile,digest)
  // Keep the small set of mixed-case tenant names once per edition.
  // Never run lower(url) on the directory for each website a visitor checks.
  // The caller must additionally prove that this spelling is printed on an
  // actual listing from that source. This is not a general hostname alias.
  const variants=new Map()
  for(const {url} of db.prepare("SELECT url FROM source WHERE url<>lower(url) AND "+
    "(url GLOB 'https://job-boards.*' OR url GLOB 'https://jobs.*')").iterate()){
    const lower=url.toLowerCase()
    variants.set(lower,variants.has(lower)?null:url)
  }
  function variant(board){
    if(!/^https:\/\/(?:job-boards\.(?:eu\.)?greenhouse\.io|jobs\.(?:(?:eu\.)?lever\.co|ashbyhq\.com))\/[\w.-]+$/.test(board))return null
    const lower=board.toLowerCase(),mixed=variants.get(lower)
    if(mixed===null||mixed===board)return null
    const rows=byURL.all(lower)
    if(mixed)rows.push(...byURL.all(mixed))
    return rows.length===1&&rows[0].url!==board&&rows[0].ref?rows[0]:null
  }
  return {digest,built,variant,close(){alternate.close();db.close()},lookup(url,board){
    const rows=board?byURL.all(board):byURL.all(url)
    if(board||rows.length)return rows.length===1?rows[0]:null
    // A company domain is never a substitute for a particular tenant on a
    // hosting platform. A shared domain must resolve to just one employer.
    const domain=employerDomain(url)
    if(!domain||exampleSite(domain))return null
    const sites=byDomain.all(domain)
    if(sites.length)return sites.length<20&&sites.every(s=>s.name===sites[0].name)?sites[0]:null
    // The optional posting-site index can return a known board. Resolve it
    // against this directory again. It cannot grant an alias or logo lookup.
    const suggested=alternate.lookup(url)
    if(!suggested?.url)return null
    const [match,other]=byURL.all(suggested.url)
    return match&&!other&&!match.domain&&match.key===suggested.key&&match.ref===suggested.ref&&
      match.n===suggested.n&&match.uniqueName===1&&match.name===suggested.name?match:null
  }}
}

if(import.meta.main){
  process.umask(0o077)
  const dir=process.env.MAP_INTAKE_DIR
  if(!dir)throw Error('Set MAP_INTAKE_DIR to a private persistent directory')
  mkdirSync(dir,{recursive:true,mode:0o700})
  const core=await registry(process.env.MAP_REGISTRY_ROOT)
  const verified=process.env.MAP_INTAKE_VERIFIED
  const overrides=verified?JSON.parse(readFileSync(verified)):undefined
  console.log(buildDirectory(join(dir,'sources.sqlite'),closedPublication(),core,overrides))
}
