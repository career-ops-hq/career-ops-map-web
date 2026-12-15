// Reviewed employer identities persist across catalog rebuilds and brand changes.
import {DatabaseSync} from 'node:sqlite'
import {createHash} from 'node:crypto'
import {readFileSync as read,writeFileSync,renameSync,existsSync} from 'node:fs'
import {cityIndex} from './locations.mjs'
import links from './public/links.js'

export const companyId=d=>createHash('sha256').update('company:'+d).digest('hex').slice(0,20)
const json=p=>JSON.parse(read(p))
const root='data/logos/'
const invalidBanner=new Set(['tsmg.io','circlek.com','panerabread.com','uhaul.com','adeebaeservices.com','drivenbrands.com','dominos.com'])
const invalidBio=new Set(['panerabread.com','sysco.com'])
const reserved=/^(world|remote|country-.*)$/
export function companyIndex(out,db,meta,boards,overrides,{registry=root+'identities.json',approvals}={}){
  // A fresh build creates the city index later. Existing identities never need it.
  let cities
  // Reserve both current and historical names before allocating a URL. An employer
  // may disappear for a while and later start hiring again.
  const records=existsSync(registry)?json(registry):[]
  const used=new Set(records.flatMap(c=>[c.slug,...(c.oldSlugs||[])]))
  const seen=new Set()
  const assignments=new Map()
  out.exec('create table companies(id text primary key,slug text unique,record text); create index by_identity on logos(identity) where identity is not null')
  const insert=out.prepare('insert into companies values(?,?,?)')
  // A locally approved profile is only the first gate. The relevant domain, provider
  // identifier and source board also have to agree.
  for(const a of approvals??(existsSync(root+'approved.json')?json(root+'approved.json'):[])){
    const {name,domain}=a
    const file=root+'profiles/'+createHash('sha256').update(domain).digest('hex').slice(0,24)+'/profile.json'
    if(!existsSync(file))continue
    const profile=json(file)
    if(profile.domain!==domain||!profile.id||!profile.assets?.logo||!profile.name||/coming soon|domain for sale/i.test(profile.name))continue
    let record=records.find(c=>c.domains.includes(domain))
    if(!record){
      // Resolve city and company slug collisions once during indexing. Only use city
      // names from the same publication.
      const base=links.placeSlug(name).replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'')||'employer'
      if(!cities&&existsSync('data/cities.sqlite')){
        const check=new DatabaseSync('data/cities.sqlite',{readOnly:true})
        const current=check.prepare('select built from info').get()?.built===meta.built
        check.close()
        if(current)cities=cityIndex(db,meta)
      }
      let slug=!cities||cities.slug(base)||reserved.test(base)?base+'-jobs':base
      if(used.has(slug)||cities?.slug(slug))slug+='-'+companyId(domain).slice(0,6)
      const verified=Object.keys(overrides).filter(k=>overrides[k]===domain)
      // For the original Ashby pilot the source itself gives the domain.
      for(const key of boards.get(domain+'|'+name)||[])
        if(['openai.com','airwallex.com','snowflake.com'].includes(domain)&&key.startsWith('ashby:')&&!verified.includes(key))verified.push(key)
      const domains=[domain]
      if(a.resolved&&a.resolved!==domain){
        if(profile.resolved!==a.resolved||records.some(c=>c.domains.includes(a.resolved)))throw Error('Ambiguous company redirect '+domain)
        domains.push(a.resolved)
      }
      record={id:companyId(domain),name,slug,domains,aliases:[],boards:verified,group:a.group||undefined,
        provider:profile.id,reviewedAt:a.reviewedAt||new Date().toISOString().slice(0,10),banner:a.banner===true&&!invalidBanner.has(domain)&&!!profile.assets['banner-0'],
        bio:a.bio===true&&!invalidBio.has(domain)&&!!profile.description,status:verified.length?'verified':'pending'}
      records.push(record);used.add(slug)
    }
    if(record.status!=='verified'||profile.id!==record.provider||!record.domains.includes(profile.resolved))continue
    // A company page may group multiple sources. Bind each assignment to the
    // reviewed domain, board and exact employer label to avoid namesakes.
    if(!/^[a-f0-9]{20}$/.test(record.id)||!/^[-\p{L}\p{N}]+$/u.test(record.slug)||seen.has(record.id))throw Error('Invalid company identity '+name)
    seen.add(record.id)
    const row={...record,domain}
    insert.run(row.id,row.slug,JSON.stringify(row))
    for(const key of record.boards)for(const label of [record.name,...record.aliases]){
      const token=JSON.stringify([domain,key,label])
      if(assignments.has(token))throw Error('Conflicting board '+key)
      assignments.set(token,row.id)
    }
  }
  // Persist identities even when a company has no current opening. Omit those empty
  // pages from the public edition below.
  writeFileSync(registry+'.tmp',JSON.stringify(records,null,2)+'\n')
  renameSync(registry+'.tmp',registry)
  const save=out.prepare('update logos set identity=? where card=?')
  for(const {card,domain,board,label} of out.prepare('select card,domain,board,label from logos').iterate()){
    const id=assignments.get(JSON.stringify([domain,board,label]))
    if(id)save.run(id,card)
  }
  out.exec('delete from companies where not exists(select 1 from logos where identity=companies.id)')
  console.log('Verified companies',out.prepare('select count(*) n from companies').get().n)
}
