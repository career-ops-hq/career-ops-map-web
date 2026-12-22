// An ATS identifies the listings. A brand identifies the employer. Keep
// these two keys separate so a new ATS does not create another purchase,
// change a search alias or require a new edition of the jobs database.
import {readFileSync,statSync} from 'node:fs'
import {dirname,join} from 'node:path'
import {createHash} from 'node:crypto'
import {sha} from '../catalog-source.mjs'
import {domainName} from './brand.mjs'
import {boardEndpoints} from './boards.mjs'

const label=s=>typeof s==='string'&&s.trim()===s&&s.length>0&&s.length<=150&&!/[\x00-\x1f\x7f<>]/.test(s)
const safeBoard=s=>s?.url&&s.brandKey==='board:'+sha(s.url)

// Optional publisher-only inventory. Its entries require an independent
// review of the named board and the employer's website. A visitor never
// supplies this inventory. Even a reviewer resolving an intake link does
// not implicitly approve a domain, an alias, a local icon or a purchase.
export function reviewedBrands(file,core){
  if(!file)return ()=>null
  const invalid=()=>{throw Error('Invalid reviewed company brand inventory')}
  if(statSync(file).size>1_000_000)invalid()
  const records=JSON.parse(readFileSync(file,'utf8'))
  if(!Array.isArray(records))invalid()
  const rows=new Map()
  for(const entry of records){
    const {board,name,domain,brandName=name,icon}=entry||{}
    if(typeof board!=='string'||!boardEndpoints(board,core.candidate(board))||rows.has(board)||
       !label(name)||!label(brandName)||!domain||domainName(domain)!==domain||domain.startsWith('www.')||
       icon!==undefined&&(typeof icon!=='string'||!/^[a-f0-9]{64}$/.test(icon)))invalid()
    rows.set(board,{domain,name,brandName,icon})
  }
  return source=>{
    const row=rows.get(source?.url)
    if(!row||!safeBoard(source)||row.name!==source.name||source.domain&&row.domain!==source.domain)return null
    return {domain:row.domain,brandName:row.brandName,icon:row.icon&&(()=>{
      // Digests are filenames. Never open a path taken from a web page.
      const path=join(dirname(file),row.icon)
      if(statSync(path).size>512000)return null
      const bytes=readFileSync(path)
      return createHash('sha256').update(bytes).digest('hex')===row.icon?bytes:null
    })}
  }
}

// A private binding is created only after verification. Re-read it by
// *both* tenant and name. An unrelated source with the same spelling or
// a changed tenant cannot inherit the original brand, even after restart.
export function brandReader(db){
  const exists=db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?")
  const binding=exists.get('brand_binding')?
    db.prepare('SELECT name,domain,employer FROM brand_binding WHERE board=?'):null
  const owner=binding&&exists.get('kit')?db.prepare(
    'SELECT k.board,k.name FROM kit k LEFT JOIN brand_binding b ON b.board=k.board AND b.domain=k.domain AND b.name=k.name '+
    'WHERE k.domain=? AND COALESCE(b.employer,k.name)=?'):null
  return source=>{
    if(!binding||!safeBoard(source))return source
    const row=binding.get(source.brandKey)
    if(!row)return source
    if(source.name!==row.name||source.domain&&source.domain!==row.domain)
      return {...source,brandConflict:true,kitOwner:undefined,kitName:undefined}
    const match=owner?.get(row.domain,row.employer)
    return {...source,domain:row.domain,brandName:row.employer,kitOwner:match?.board,kitName:match?.name}
  }
}

export function brandWriter(db){
  db.exec('CREATE TABLE IF NOT EXISTS brand_binding (board TEXT PRIMARY KEY,name TEXT NOT NULL,'+
    'domain TEXT NOT NULL,employer TEXT NOT NULL)')
  const read=brandReader(db)
  const put=db.prepare('INSERT OR IGNORE INTO brand_binding VALUES(?,?,?,?)')
  const byEmployer=db.prepare(
    'SELECT k.domain FROM kit k LEFT JOIN brand_binding b ON b.board=k.board AND b.domain=k.domain AND b.name=k.name '+
    'WHERE COALESCE(b.employer,k.name)=? LIMIT 2')
  return {
    brandSource:read,
    // This is a hint for reciprocal discovery only. Neither a name match
    // nor another tenant's old approval can authorize a kit transfer.
    knownBrandDomain(name){
      const rows=byEmployer.all(name)
      return rows.length>1?null:rows[0]?.domain
    },
    bindBrand(source,domain,employer=source.name){
      if(!safeBoard(source)||!label(source.name)||!label(employer)||!domain||domainName(domain)!==domain||
         source.domain&&source.domain!==domain)return null
      put.run(source.brandKey,source.name,domain,employer)
      const row=read(source)
      return row.domain===domain&&row.brandName===employer?row:null
    }
  }
}
