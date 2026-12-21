import {realpathSync,statSync} from 'node:fs'
import {isAbsolute} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {pathToFileURL} from 'node:url'
import {domainName,profileSlug,validBrandBoard} from './company-keys.mjs'

const text=value=>typeof value==='string'&&value.length>0&&value.trim()===value
const single=(values,value)=>Array.isArray(values)&&values.length===1&&values[0]===value
// Take only data properties from the review, including dense array entries.
function field(item,key){
  const descriptor=Object.getOwnPropertyDescriptor(item,key)
  if(!descriptor||!Object.hasOwn(descriptor,'value'))throw Error()
  return descriptor.value
}

function unique(seen,value){
  if(seen.has(value))throw Error()
  seen.add(value)
}

function selection(expected){
  if(!Array.isArray(expected)||!expected.length||expected.length>200)throw Error()
  const ids=new Set(),domains=new Set(),boards=new Set(),paths=new Set(),refs=new Set()
  const companies=[]
  for(let i=0;i<expected.length;i++){
    const item=field(expected,i)
    if(!item||typeof item!=='object'||Array.isArray(item))throw Error()
    const fields=['id','name','slug','oldSlug','board','domain'].map(key=>field(item,key))
    const [id,name,slug,oldSlug,board,domain]=fields
    if(!fields.every(text)||!/^[a-f0-9]{20}$/.test(id)||!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)||
       oldSlug!==profileSlug(name,id)||domainName(domain)!==domain||domain.startsWith('www.')||
       !validBrandBoard(board)||!/\.[a-z]{2,}$/.test(domain))throw Error()
    unique(ids,id)
    unique(domains,domain)
    unique(boards,board)
    unique(paths,slug)
    unique(paths,oldSlug)
    const input=field(item,'refs'),keys=[]
    if(!Array.isArray(input)||!input.length)throw Error()
    for(let j=0;j<input.length;j++){
      const key=field(input,j)
      if(typeof key!=='string'||!/^jc_[a-f0-9]{24}$/.test(key))throw Error()
      unique(refs,key)
      keys.push(key)
    }
    companies.push({id,name,slug,oldSlug,board,domain,keys})
  }
  return companies
}

function immutable(path){
  if(typeof path!=='string'||!isAbsolute(path)||path.includes('\0'))throw Error()
  const file=realpathSync(path)
  // Immutable reads ignore uncheckpointed frames. Require closed, standalone
  // files so the check can neither miss committed work nor create sidecars.
  if(!statSync(file).isFile()||['-wal','-journal'].some(s=>statSync(file+s,{throwIfNoEntry:false})?.size))
    throw Error()
  return pathToFileURL(file).href+'?mode=ro&immutable=1'
}

function indexed(db,sql,sample){
  const plan=db.prepare('EXPLAIN QUERY PLAN '+sql).all(sample)
  if(plan.some(row=>!row.detail.startsWith('SEARCH ')))throw Error()
  return db.prepare(sql)
}

function verifyRecord(statement,{id,name,slug,oldSlug,board,domain}){
  const [row,duplicate]=statement.all(id)
  if(!row||duplicate||row.id!==id||row.slug!==slug||typeof row.record!=='string')throw Error()
  const c=JSON.parse(row.record)
  if(c.id!==id||c.name!==name||c.slug!==slug||c.domain!==domain||c.status!=='verified'||
     c.provider!=='board:'+id||!single(c.oldSlugs,oldSlug)||!single(c.boards,board)||
     !single(c.domains,domain)||!Array.isArray(c.aliases)||c.aliases.length||
     !text(c.reviewedAt)||typeof c.banner!=='boolean'||typeof c.bio!=='boolean')throw Error()
}

function verify(db,companies){
  // An indexed view can still filter out unexpected assignments.
  for(const [schema,table] of [['main','posting'],['main','card'],['brands','logos'],['brands','companies']])
    if(db.prepare(`PRAGMA ${schema}.table_list(${table})`).get()?.type!=='table')throw Error()
  const profile=indexed(db,'SELECT id,slug,record FROM brands.companies WHERE id=? LIMIT 2','')
  const total=indexed(db,'SELECT count(*) AS n FROM brands.logos WHERE identity=?','')
  const find=indexed(db,`SELECT p.ref,c.rowid AS card,c.company,b.identity,b.label,b.board,b.domain
    FROM main.posting p LEFT JOIN main.card c ON c.rowid=p.rowid
    LEFT JOIN brands.logos b ON b.card=p.rowid WHERE p.ref=? LIMIT 2`,Buffer.alloc(12))
  if(find.columns()[0].type!=='BLOB')throw Error()
  find.setReadBigInts(true)
  let postings=0
  for(const company of companies){
    verifyRecord(profile,company)
    const {id,name,domain,board,keys}=company
    // Equal totals rule out extras only if every key reaches a different
    // card. Keep the 64-bit local numbers exact even for a sparse catalog.
    if(total.get(id).n!==keys.length)throw Error()
    const cards=new Set()
    for(const key of keys){
      const ref=Buffer.from(key.slice(3),'hex')
      const [row,duplicate]=find.all(ref)
      if(!row||duplicate||!ref.equals(row.ref)||typeof row.card!=='bigint'||row.company!==name||row.label!==name||
         row.identity!==id||row.domain!==domain||row.board!==board)throw Error()
      unique(cards,row.card)
      postings++
    }
  }
  return {companies:companies.length,postings}
}

export function verifyCompanyBindings(options){
  try{
    const companies=selection(field(options,'expected'))
    const catalog=immutable(field(options,'catalog')),brands=immutable(field(options,'brands'))
    const db=new DatabaseSync(catalog,{readOnly:true})
    try{
      db.exec('PRAGMA trusted_schema=OFF; PRAGMA temp_store=MEMORY; PRAGMA automatic_index=OFF; PRAGMA query_only=ON')
      db.prepare('ATTACH ? AS brands').run(brands)
      db.exec('BEGIN')
      return verify(db,companies)
    }finally{db.close()}
  }catch{
    // Discard caller, JSON, filesystem and SQLite diagnostics together.
    const failure=Error('Unable to verify company bindings')
    failure.stack=failure.toString()
    throw failure
  }
}
