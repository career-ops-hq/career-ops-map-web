import {DatabaseSync} from 'node:sqlite'
import {randomUUID} from 'node:crypto'
import {join} from 'node:path'
import {renameSync,rmSync,chmodSync} from 'node:fs'
import {companyKey} from '../filters.mjs'

// Only conventional employer-owned hostnames qualify. Do not infer a site from
// arbitrary subdomains or from an address containing credentials or a port.
function host(value){
  try{
    const u=new URL(/^[a-z][\w+.-]*:\/\//i.test(value)?value:'https://'+value)
    if(!['http:','https:'].includes(u.protocol)||u.username||u.password||u.port)return null
    const h=u.hostname.toLowerCase().replace(/\.$/,'').replace(/^(?:careers?|jobs?|talent|work|people|join|www)\./,'')
    return /^(?:[a-z0-9-]+\.)+[a-z]{2,}$/.test(h)?h:null
  }catch{return null}
}
const label=name=>name.normalize('NFKD').toLowerCase().replace(/[^a-z0-9]/g,'')

export function buildPostingSites(file,sourcesFile,catalogFile){
  const sources=new DatabaseSync(sourcesFile,{readOnly:true}), catalog=new DatabaseSync(catalogFile,{readOnly:true})
  const tmp=file+'.'+randomUUID()+'.tmp'
  let out
  try{
    const {digest}=sources.prepare('SELECT digest FROM edition').get()
    const metadata=catalog.prepare('SELECT json FROM metadata').all()
    if(!digest||metadata.length!==1||JSON.parse(metadata[0].json).seal!==digest)
      throw Error('Catalog edition does not match sources')
    const candidates=sources.prepare('SELECT * FROM source WHERE domain IS NULL AND uniqueName=1 AND n>=2 AND ref IS NOT NULL').all()
    const byCompany=catalog.prepare('SELECT c.company,c.url,p.ref FROM words w JOIN card c ON c.rowid=w.rowid LEFT JOIN posting p ON p.rowid=c.rowid WHERE words MATCH ?')
    const groups=new Map()
    for(const s of candidates){
      const cards=byCompany.all('tags:'+companyKey(s.name))
      if(cards.length!==s.n||cards.some(c=>c.company!==s.name)||!cards.some(c=>'jc_'+Buffer.from(c.ref??[]).toString('hex')===s.ref))continue
      const domain=host(cards[0].url)
      if(!domain||label(s.name).length<3||/(?:^|\.)example\.(?:com|org|net)$/.test(domain)||domain.split('.')[0].replaceAll('-','')!==label(s.name)||host(s.url)===domain)continue
      if(cards.some(c=>!/^https?:\/\//i.test(c.url)||host(c.url)!==domain))continue
      const urls=new Set(cards.map(c=>c.url))
      if(urls.size!==cards.length)continue
      const list=groups.get(domain)||[]; list.push(s); groups.set(domain,list)
    }
    // Scan the entire edition once, including companies that have no source
    // candidate. Any foreign company on the same host or a subdomain vetoes it.
    const owners=new Map()
    function recordOwner(url,company){
      let h=host(url)
      while(h&&h.includes('.')){
        if(groups.has(h)){
          let set=owners.get(h); if(!set)owners.set(h,set=new Set())
          set.add(company)
        }
        h=h.slice(h.indexOf('.')+1)
      }
    }
    for(const {company,url} of catalog.prepare('SELECT company,url FROM card').iterate())recordOwner(url,company)
    for(const {name,url,domain} of sources.prepare('SELECT name,url,domain FROM source').iterate()){
      if(domain)recordOwner(domain,name)
      if(url)recordOwner(url,name)
    }
    out=new DatabaseSync(tmp)
    chmodSync(tmp,0o600)
    out.exec('CREATE TABLE edition(digest TEXT NOT NULL); CREATE TABLE site(domain TEXT PRIMARY KEY, source TEXT NOT NULL); BEGIN')
    out.prepare('INSERT INTO edition VALUES(?)').run(digest)
    const insert=out.prepare('INSERT INTO site VALUES(?,?)')
    let sites=0,postings=0
    for(const [domain,rows] of groups){
      const names=owners.get(domain)
      if(rows.length!==1||!names||names.size!==1||!names.has(rows[0].name))continue
      insert.run(domain,JSON.stringify(rows[0])); sites++; postings+=rows[0].n
    }
    out.exec('COMMIT'); out.close(); out=null
    renameSync(tmp,file)
    return {digest,sites,postings}
  }finally{out?.close();sources.close();catalog.close();rmSync(tmp,{force:true})}
}

export function openPostingSites(file,digest){
  let db
  try{
    db=new DatabaseSync(file,{readOnly:true})
    const editions=db.prepare('SELECT digest FROM edition').all()
    if(editions.length!==1||!digest||editions[0].digest!==digest)throw Error('Incorrect edition')
    const get=db.prepare('SELECT source FROM site WHERE domain=?')
    return {close(){db.close()},lookup(website){const domain=host(website); if(!domain)return null; const row=get.get(domain); return row?JSON.parse(row.source):null}}
  }catch{db?.close();return {close(){},lookup(){return null}}}
}

if(import.meta.main){
  process.umask(0o077)
  const {MAP_INTAKE_DIR:dir,VERCEL,AWS_LAMBDA_FUNCTION_NAME,MAP_SITE_ORIGIN,MAP_API_ORIGIN}=process.env
  if(!dir||VERCEL||AWS_LAMBDA_FUNCTION_NAME||MAP_SITE_ORIGIN||MAP_API_ORIGIN)
    throw Error('Run next to a private, prepared company directory')
  const {mapEdition}=await import('../map-edition.mjs')
  const edition=mapEdition()
  console.log(buildPostingSites(join(dir,'posting-sites.sqlite'),join(dir,'sources.sqlite'),
    (edition.primary||edition).catalog))
}
