// An employer name or a guessed domain alone cannot select a logo. This
// module only inspects the verified tenant's own response. The URL in the
// resulting hint is transient, and must pass the same checks at download.
import {parse} from 'parse5'
import {tenantMarks,tenantAsset} from './tenant-marks.mjs'
import {sharedMarks,sharedAsset} from './shared-marks.mjs'

const personio=/^https:\/\/[a-z0-9][a-z0-9-]{0,61}[a-z0-9]\.jobs\.personio\.(?:de|com)$/
const personioLogo=/^https:\/\/assets\.cdn\.personio\.(?:de|com)\/logos\/([1-9]\d{0,11})\/social\/[a-f0-9]{32}\.(?:png|jpe?g|webp)$/
const attrs=node=>Object.fromEntries(node.attrs?.map(a=>[a.name,a.value])||[])

// The image in the footer and the favicon belong to Personio. Only use
// the tenant's named home link inside the page banner. A conflicting
// logo preload or tenant number on the header invalidates that image.
function personioMarks({board,url,name,bytes}){
  if(!personio.test(board)||url!==board+'/')return null
  const queue=[parse(bytes.toString('utf8'))],preloads=new Set(),ids=new Set()
  let wordmark,headers=0
  const sites=new Set()
  while(queue.length){
    const node=queue.pop()
    if(['script','template','noscript','iframe','main'].includes(node.tagName))continue
    // An imprint is at most a hint. Only an independent reciprocal
    // link or an exact operator approval can authorize this domain.
    if(node.tagName==='a'){
      const {href}=attrs(node)
      if(/^https:\/\/[a-z0-9.-]+\/(?:legal|imprint|impressum|aviso-legal)\/?$/.test(href)){
        let parent=node.parentNode
        while(parent&&parent.tagName!=='footer')parent=parent.parentNode
        if(parent)sites.add(new URL(href).hostname.replace(/^www\./,''))
      }
    }
    if(node.tagName==='link'&&node.parentNode?.tagName==='head'){
      const {rel,href,as}=attrs(node)
      if(rel==='preload'&&as==='image'&&personioLogo.test(href))preloads.add(href)
      if(rel==='canonical'&&href?.split('?')[0]!==board+'/')return null
    }
    if(node.tagName==='style'){
      const css=node.childNodes[0]?.value||''
      for(const m of css.matchAll(/assets\.cdn\.personio\.(?:de|com)\/career-site\/header\/(\d+)\//g))ids.add(m[1])
    }
    if(node.tagName==='header'&&attrs(node).role==='banner')headers++
    if(node.tagName==='img'){
      const link=node.parentNode
      const {src,alt}=attrs(node)
      const attr=attrs(link)
      if(link?.tagName!=='a'||!attr.class?.split(/\s+/).includes('logo-wrapper'))continue
      let parent=link.parentNode
      while(parent&&parent.tagName!=='header')parent=parent.parentNode
      if(!parent||attrs(parent).role!=='banner')continue
      if(![board,board+'/'].includes(attr.href)||attr['aria-label']!==name||alt!==name||
         !personioLogo.test(src)||wordmark&&wordmark!==src)return null
      wordmark=src
      ids.add(personioLogo.exec(src)[1])
    }
    for(const child of node.childNodes||[])queue.push(child)
  }
  if(!wordmark||headers!==1||ids.size!==1||preloads.size>1||preloads.size&&!preloads.has(wordmark))return null
  return {wordmark,...sites.size===1&&{website:[...sites][0]}}
}

// Restrict downloads to fixed provider hosts and image paths, even when
// the board's HTML came from a valid provider. The URL is never followed
// as a redirect and it is never sent to the browser or a logo service.
export function allowedMark(ats,board,url){
  if(typeof board!=='string'||typeof url!=='string'||url.length>1024||/[\s\\]/.test(url))return false
  if(ats==='personio')return personio.test(board)&&personioLogo.test(url)
  return tenantAsset(ats,board,url)||sharedAsset(ats,board,url)
}

export function boardMarks(input){
  try{
    const {ats,board,bytes,name}=input
    if(!Buffer.isBuffer(bytes)||bytes.length>2_000_000||typeof name!=='string'||!name.trim())return null
    // A very small compressed document can still contain an enormous tree.
    let count=0
    for(let i=bytes.indexOf(60);i!==-1;i=bytes.indexOf(60,i+1))if(++count>32000)return null
    const hint=ats==='personio'?personioMarks(input):tenantMarks(input)||sharedMarks(input)
    if(!hint||!allowedMark(ats,board,hint.wordmark))return null
    return {ats,board,wordmark:hint.wordmark,...hint.website&&{website:hint.website}}
  }catch{return null}
}
