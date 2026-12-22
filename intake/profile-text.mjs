// Collect display text from verified company-level sources only. A job
// description is never an input here. Nothing in page markup authorizes
// a URL fetch, a cross-company alias, or a call to a paid service.
import {parseFragment} from 'parse5'

export function profileBio(text){
  if(typeof text!=='string'||text.length>2000||/[<>]|https?:|www\.|[\w.+-]+@[\w.-]+\.[a-z]{2,}|(?:\+?\d[\d ()-]{7,}\d)/i.test(text))return ''
  return text.replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]+/g,' ').replace(/\s+/g,' ').trim()
}
// Keep only a public Company URL. Normalizing the decoded path allows real
// accented names, apostrophes and ampersands without admitting a second path,
// a redirect, URL credentials or tracking parameters.
export function companyLinkedIn(value){
  if(typeof value!=='string'||value.length>512)return ''
  try{
    const url=new URL(value)
    if(url.protocol!=='https:'||url.port||url.username||url.password||url.search||url.hash||
       !['www.linkedin.com','linkedin.com'].includes(url.hostname))return ''
    const slug=decodeURIComponent(/^\/company\/([^/]+)\/?$/.exec(url.pathname)?.[1]||'').trim()
    if(!/^[\p{L}\p{N}][\p{L}\p{M}\p{N}_. '&-]{0,149}$/u.test(slug))return ''
    return url.origin+'/company/'+encodeURIComponent(slug)+(url.pathname.endsWith('/')?'/':'')
  }catch{return ''}
}

// A homepage is a fallback for missing fields, never for a brand lookup
// by name. Call only after verifying the website and ATS link to each other.
export function homepageProfile(source,home){
  if(!home||home.domain!==source.domain||!source.domain)return null
  const fold=s=>String(s||'').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu,' ').trim()
  const name=fold(source.name)
  const title=fold(home['og:site_name']||home['og:title']||home.title)
  if(name.length<3||!(title===name||title.startsWith(name+' ')||title.endsWith(' '+name)))return null
  const bio=profileBio(home['og:description'])||profileBio(home.description)
  // Ignore a login prompt, a generic tagline or text without the employer.
  const text=bio.length>=35&&bio.length<=400&&(' '+fold(bio)+' ').includes(' '+name+' ')?bio:''
  const pages=new Set((home.socials||[]).map(companyLinkedIn).filter(Boolean))
  const linkedin=pages.size===1?[...pages][0]:''
  return text||linkedin?{bio:text,linkedin}:null
}
// Greenhouse's board endpoint returns an optional introduction formatted
// as HTML, independently of its job postings. Extract a short self-description
// as plain text. Ignore ads, scripts, contacts and unrelated announcements.
export function boardIntro(name,content){
  if(typeof content!=='string'||content.length>16384||name.trim().length<2)return ''
  const clean=s=>s.normalize('NFKC').toLowerCase().replace(/\s+/g,' ').trim()
  const id=clean(name)
  const blocks=new Set(['p','div','li','section','article','br','h1','h2','h3','hr'])
  const ignored=new Set(['style','script','template','svg','iframe','noscript','form','nav','footer','button','textarea'])
  const queue=[parseFragment(content)],text=[]
  while(queue.length){
    const item=queue.pop()
    if(item===null){text.push('\n');continue}
    if(item.nodeName==='#text'){
      text.push(item.value.replace(/\s+/g,' '))
      continue
    }
    if(ignored.has(item.tagName)||item.attrs?.some(a=>a.name==='hidden'||a.name==='aria-hidden'&&a.value==='true'||
      a.name==='style'&&/(?:display\s*:\s*none|visibility\s*:\s*hidden)/i.test(a.value)))continue
    if(blocks.has(item.tagName)){text.push('\n');queue.push(null)}
    for(let i=(item.childNodes?.length||0)-1;i>=0;i--)queue.push(item.childNodes[i])
  }
  for(const row of text.join('').split('\n')){
    const line=profileBio(row)
    if(line.length<40||line.length>400)continue
    const s=clean(line)
    if(!s.startsWith(id+' ')&&!s.startsWith('at '+id+', '))continue
    if(/\b(?:is hiring|now hiring|apply now|job alerts?|open positions|equal opportunity|privacy policy|submit your|current openings)\b/i.test(s))continue
    return line
  }
  return ''
}
