import {cachePath} from './map-cache.mjs'
// Both rankings use only public title and location fields. No device or CV data.
import {createHash,randomUUID} from 'node:crypto'
import {partsOf,byCard} from './search-parts.mjs'
import {mapEdition} from './map-edition.mjs'
import {existsSync,readFileSync as read,writeFileSync as write,renameSync,mkdirSync,statSync} from 'node:fs'

const stop=new Set(('the and with are for our you now join from all any new per part full time remote hybrid flexible work home onsite teletrabajo office contract temp temporary permanent hiring immediate shift hourly day night days weeks month months years salary bonus entry level hours job jobs career careers opportunity positions position team services online available paid based location roles role internship junior mid senior staff lead principal director manager specialist associate assistant asst experienced graduate intern trainee fulltime parttime london india usa europe paris madrid berlin york canada australia germany america deutschland france españa trabajo trabajar tiempo completo los las una con del para por que sus contrato jornada turno tarde prácticas beca und mit zur zum von der den das fur als teilzeit vollzeit aus des les une aux sur dans pour chez stage alternance cdi cdd stagiaire poste recherche con alla della delle per sul full universite').split(' '))
export function tokens(title){
  const words=(title||'').normalize('NFD').replace(/\p{M}/gu,'').toLowerCase().match(/[\p{L}\p{N}]+/gu)||[]
  return [...new Set(words.filter(w=>!stop.has(w)&&!/^\d+$/.test(w)&&w.length<=32&&(w.length>=3||/^(ai|ml|ux|ui|rn|qa|hr|it|bi|er|pr)$/.test(w))))]
}
// Keep career level out of company similarity. Use it when ranking individual jobs.
function level(title){
  if(/\b(junior|jr|entry[- ]level|trainee|intern|graduate|prácticas|apprentice|alternance|stagiaire)\b/i.test(title))return 'early'
  if(/\b(senior|sr|staff|principal|lead)\b/i.test(title))return 'senior'
  return ''
}
function roleTerms(title){
  const words=tokens(title)
  const role=title.match(/\b(manager|specialist|director|assistant|associate|coordinator|supervisor)\b/i)?.[0].toLowerCase()
  if(role&&words.length&&!words.includes(role))words.splice(1,0,role)
  return words.slice(0,6)
}
const test=/^(?:test(?: job| uat| posting| position)?|do not apply|prueba|dummy job|test requisition|test vacancy)(?:\s*[-–:]\s*.*)?$/i
function add(counts,k){counts.set(k,(counts.get(k)||0)+1)}
function top(counts,n){
  return [...counts].sort((a,b)=>b[1]-a[1]||a[0].localeCompare(b[0],'en')).slice(0,n)
}
function vector(values){
  const norm=Math.hypot(...values.map(([,v])=>v))
  return new Map(values.map(([key,v])=>[key,v/norm]))
}
export function usableTitle(title){
  const normal=(title||'').trim().replace(/\s+/g,' ')
  return normal&&!test.test(normal)?normal:''
}
function overlap(a,b){
  let score=0,term='',highest=0
  for(const [k,v] of a){
    const value=(b.get(k)||0)*v
    score+=value
    if(value>highest){term=k;highest=value}
  }
  return {score,term}
}
// The cache contains aggregate counts and terms. It is local to this exact verified index.
export function companySignals(db,meta){
  const root=cachePath('prepared')
  const stamp=statSync(mapEdition().brands)
  const id=createHash('sha256').update(read(new URL(import.meta.url))).update(JSON.stringify([meta.built,stamp.size,stamp.mtimeMs])).digest('hex').slice(0,20)
  const file=root+'/company-stats-'+id+'.json'
  if(existsSync(file))return JSON.parse(read(file))
  const groups=new Map(),df=new Map()
  const rows=db.prepare(`select identity as id,title,day from brands.logos b join card c on c.rowid=b.card join facts f on f.rowid=b.card where identity is not null order by identity`)
  for(const r of rows.iterate()){
    if(!groups.has(r.id))groups.set(r.id,{dated:0,old:0,usable:0,terms:new Map(),titles:new Map()})
    const g=groups.get(r.id)
    if(r.day!=null)g.dated++
    if(r.day>365){g.old++;continue}
    const title=usableTitle(r.title)
    if(!title)continue
    g.usable++
    if(title.length<=80&&title.split(' ').length<=10)add(g.titles,title)
    for(const word of tokens(title))add(g.terms,word)
  }
  for(const g of groups.values())for(const k of g.terms.keys())add(df,k)
  const result={}
  for(const [id,g] of groups){
    const terms=top(g.terms,72).map(([k,n])=>[k,Math.sqrt(n)*Math.log(1+groups.size/df.get(k))])
    result[id]={dated:g.dated,old:g.old,usable:g.usable,terms,roles:top(g.titles,3).map(([title,n])=>({title,n}))}
  }
  mkdirSync(root,{recursive:true})
  const tmp=file+'.'+randomUUID()
  write(tmp,JSON.stringify(result));renameSync(tmp,file)
  return result
}
export function connectCompanies(entries,signals){
  const groups=[...entries.values()].map(({profile:p,data})=>({
    p,roles:vector(signals[p.id].terms),places:vector(data.countries.map(c=>[c.code,Math.sqrt(c.n)]))
  }))
  // Accumulate the same dot products in source-term order. Only visit employers
  // sharing a title term, and compute geography once the title score qualifies.
  const postings=new Map()
  for(const b of groups)if(b.p.seo)for(const [term,weight] of b.roles){
    if(!postings.has(term))postings.set(term,[])
    postings.get(term).push([b,weight])
  }
  for(const a of groups){
    const matches=new Map()
    for(const [term,weight] of a.roles)for(const [b,value] of postings.get(term)||[]){
      if(a===b)continue
      let title=matches.get(b)
      if(!title)matches.set(b,title={score:0,highest:0,term:''})
      const part=weight*value
      title.score+=part
      if(part>title.highest){title.highest=part;title.term=term}
    }
    const ranking=[]
    for(const [b,title] of matches){
      if(!title.term||title.score<.08)continue
      const area=overlap(a.places,b.places)
      const {id,path,name,total,logo}=b.p
      ranking.push({score:.8*title.score+.2*area.score,company:{id,path,name,total,logo,term:title.term,country:area.term}})
    }
    a.p.related=ranking.sort((x,y)=>y.score-x.score||x.company.name.localeCompare(y.company.name,'en')).slice(0,3).map(r=>r.company)
  }
}
// Candidate generation stays bounded. Rerank only a small FTS posting list, never the full catalog.
export function relatedJobs(db,readJob,id){
  if(!Number.isSafeInteger(id)||id<1)throw Error('Missing source job')
  const source=readJob(id)
  const terms=roleTerms(source.title),experience=level(source.title),subject=tokens(source.title)
  if(!terms.length)return {cards:[]}
  const cities=new Set(source.cities)
  const countries=new Set(source.geo.split(' ').filter(Boolean))
  const ranked=new Map()
  const matches=partsOf(db).map(part=>part.prepare(`select c.rowid as id,c.title,c.company,c.url,c.location,f.day,f.geo,f.remote
    from (select rowid as id from words where words match ? limit 240) w
    join card c on c.rowid=w.id join facts f on f.rowid=w.id`))
  const token=t=>'title:"'+t+'"'
  function consider(list){
    for(const fetch of matches)for(const r of fetch.iterate(list.map(token).join(' AND '))){
      if(r.id===id||r.url===source.url||r.day>365||!r.company||!/^https:\/\//.test(r.url)||test.test(r.title.trim())||ranked.has(r.id))continue
      const seniority=level(r.title)
      if(experience&&seniority&&experience!==seniority)continue
      const words=roleTerms(r.title)
      const same=terms.filter(t=>words.includes(t)).length
      if(same<Math.min(2,terms.length)||!subject.some(t=>words.includes(t)))continue
      const country=r.geo.split(' ').find(k=>countries.has(k))
      const score=2*same/(words.length+terms.length)+(experience&&seniority===experience ? .17 : 0)+(country ? .34 : 0)+(r.day!=null&&r.day<45 ? .08 : 0)
      ranked.set(r.id,{...r,country,score})
    }
  }
  consider(terms)
  if(terms.length>2&&ranked.size<20){
    // Preserve the profession when a generic qualifier interrupts a phrase like "supply chain".
    const pair=subject.slice(0,2)
    if(pair.length===2&&pair[1]!==terms[1])consider(pair)
    if(ranked.size<20)consider(terms.slice(-2))
    if(ranked.size<20)consider(terms.slice(0,2))
    if(ranked.size<20)consider([terms[0],terms.at(-1)])
  }
  const order=(a,b)=>b.score-a.score||a.id-b.id
  const best=[...ranked.values()].sort(order).slice(0,36)
  const locals=byCard(db,'select city from cities.links where card=?')
  if(cities.size)for(const r of best)if(r.country&&locals.all(r.id).some(p=>cities.has(p.city))){r.city=true;r.score+=.24}
  const urls=new Set(),names=new Set(),cards=[]
  for(const r of best.sort(order)){
    const employer=r.company.toLowerCase().trim()
    if(urls.has(r.url)||names.has(employer))continue
    if(employer===source.company.toLowerCase().trim()&&r.title===source.title&&r.location===source.location)continue
    const card=readJob(r.id)
    if(card.availability)continue
    urls.add(r.url);names.add(employer)
    card.reason=r.city?'Same city':r.country?'Same country':'Similar title'
    cards.push(card)
    if(cards.length===3)break
  }
  return {cards}
}
