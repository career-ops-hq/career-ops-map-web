import {parse} from 'parse5'
import {additionalEndpoints} from './board-targets.mjs'

// A CDN URL is not itself proof of tenant ownership. The listing or
// named header must associate it with the tenant we just verified.
function target(ats,board){
  if(typeof board!=='string')return null
  try{
    const u=new URL(board), suffix={breezy:'breezy.hr',recruitee:'recruitee.com',pinpoint:'pinpointhq.com',teamtailor:'teamtailor.com',jazzhr:'applytojob.com'}[ats]
    if(!suffix||!u.hostname.endsWith('.'+suffix))return null
    const slug=u.hostname.slice(0,-suffix.length-1)
    return additionalEndpoints(board,{ats,board:slug})?{slug}:null
  }catch{return null}
}
export function tenantAsset(ats,board,url){
  if(!target(ats,board)||typeof url!=='string')return false
  if(ats==='teamtailor')return /^https:\/\/images\.teamtailor-cdn\.com\/images\/s3\/teamtailor-production\/logotype-v3\/image_uploads\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/original\.(?:png|jpe?g|webp)$/.test(url)
  if(ats==='recruitee')return /^https:\/\/careers\.recruiteecdn\.com\/image\/upload\/q_auto,f_auto,w_400,c_limit\/production\/images\/[A-Za-z0-9_-]+\/[A-Za-z0-9_-]+\.(?:png|jpe?g|webp)$/.test(url)
  if(ats==='jazzhr')return /^https:\/\/s3\.amazonaws\.com\/resumator\/customer_[0-9]{14}_[A-Z0-9]+\/logos\/[A-Za-z0-9_-]+\.(?:png|jpe?g|webp)$/.test(url)
  if(ats==='breezy')return /^https:\/\/gallery-cdn\.breezy\.hr\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/logo\.(?:png|jpg|jpeg|webp)$/.test(url)
  return false
}
export function tenantMarks({ats,board,name,url,bytes}={}){
  const t=target(ats,board)
  if(!t||typeof name!=='string'||!name.trim()||!Buffer.isBuffer(bytes)||bytes.length>2_000_000)return null
  if(ats!=='breezy')return homeMarks({ats,board,name,url,bytes})
  if(url!==board+'/json')return null
  try{
    const data=JSON.parse(bytes.toString('utf8'))
    if(!Array.isArray(data)||!data.length)return null
    const norm=s=>typeof s==='string'?s.normalize('NFKC').trim().toLowerCase():''
    let logo
    for(const item of data){
      const c=item?.company
      if(!c||c.friendly_id!==t.slug||norm(c.name)!==norm(name)||!tenantAsset(ats,board,c.logo_url))return null
      if(logo&&logo!==c.logo_url)return null
      logo=c.logo_url
    }
    return logo?{wordmark:logo}:null
  }catch{return null}
}

// Read only explicitly designated company-logo elements in the portal header.
function homeMarks({ats,board,name,url,bytes}){
  if(url!==(ats==='jazzhr'?board:board+'/'))return null
  if(!['teamtailor','recruitee','jazzhr'].includes(ats))return null
  try{
    const queue=[parse(bytes.toString('utf8'))], found=[],sites=new Set()
    const attr=(n,k)=>n.attrs?.find(a=>a.name===k)?.value
    const has=(n,k)=>attr(n,'class')?.split(/\s+/).includes(k)
    while(queue.length){
      const node=queue.pop()
      if(['script','template','noscript','iframe'].includes(node.tagName))continue
      // Only a named corporate link may suggest a domain. A job link,
      // social icon or generic marketing link cannot select a brand.
      if(node.tagName==='a'){
        const href=attr(node,'href')
        if(/^https:\/\/[a-z0-9.-]+\/$/.test(href)){
          const host=new URL(href).hostname.replace(/^www\./,'')
          const label=node.childNodes[0]?.value?.trim().toLowerCase()
          if(ats==='teamtailor'&&has(node,'focus-visible-header')&&label===host||
             ats==='recruitee'&&attr(node,'data-cy')==='footer-link-item'&&/\bcorporate website$/.test(label))
            sites.add(host)
        }
      }
      if(node.tagName==='img'){
        const ancestors=[]
        for(let parent=node.parentNode;parent;parent=parent.parentNode)ancestors.push(parent)
        if(ancestors.some(n=>n.tagName==='footer'))continue
        const alt=attr(node,'alt'), src=attr(node,'src')
        let match=false
        if(ats==='teamtailor')match=alt===name+' career site'&&ancestors.some(n=>n.tagName==='a'&&attr(n,'data-test')==='company-logo'&&attr(n,'href')===board+'/')
        if(ats==='recruitee')match=alt===name+' logo'&&has(node,'custom-css-style-navigation-logo-image')&&ancestors.some(n=>has(n,'custom-css-style-navigation-logo'))
        if(ats==='jazzhr')match=alt==='brand logo'&&ancestors.some(n=>has(n,'brand-logo'))&&ancestors.some(n=>has(n,'logo-container'))
        if(match){
          const candidate=ats==='jazzhr'&&src?.startsWith('//')?'https:'+src:src
          found.push(candidate)
        }
      }
      for(const child of node.childNodes||[])queue.push(child)
    }
    if(!found.length||found.some(x=>x!==found[0]||!tenantAsset(ats,board,x)))return null
    return {wordmark:found[0],...sites.size===1&&{website:[...sites][0]}}
  }catch{return null}
}
