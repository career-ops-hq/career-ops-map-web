import {parse} from 'parse5'

const ghBoard=/^https:\/\/job-boards\.(?:eu\.)?greenhouse\.io\/[A-Za-z0-9][A-Za-z0-9_.-]{0,89}$/
const leverBoard=/^https:\/\/jobs\.(?:eu\.)?lever\.co\/[A-Za-z0-9][A-Za-z0-9_.-]{0,89}$/
const joinBoard=/^https:\/\/join\.com\/companies\/[a-z0-9][a-z0-9-]*$/
export function sharedAsset(ats,board,url){
  if(typeof board!=='string'||typeof url!=='string')return false
  if(ats==='join'&&joinBoard.test(board))return /^https:\/\/cdn\.join\.com\/[0-9a-f]{24}\/[a-z0-9][a-z0-9-]*-logo-(?:m|l|xl)\.(?:png|jpg|jpeg|webp)$/.test(url)
  if(ats==='greenhouse'&&ghBoard.test(board))return /^https:\/\/s[0-9]{1,3}-recruiting\.cdn\.greenhouse\.io\/external_greenhouse_job_boards\/logos\/[0-9]{3}\/[0-9]{3}\/[0-9]{3}\/original\/[A-Za-z0-9_-]+\.(?:png|jpg|jpeg|webp)\?[0-9]{10,13}$/.test(url)
  if(ats==='lever'&&leverBoard.test(board))return /^https:\/\/lever-client-logos\.s3\.us-west-2\.amazonaws\.com\/[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}-[0-9]{13}\.(?:png|jpg|jpeg|webp)$/.test(url)
  return false
}
export function sharedMarks({ats,board,name,url,bytes}={}){
  if(typeof name!=='string'||!name.trim()||url!==board||!Buffer.isBuffer(bytes)||bytes.length>1024*1024)return null
  if(!(ats==='join'&&joinBoard.test(board)||ats==='greenhouse'&&ghBoard.test(board)||ats==='lever'&&leverBoard.test(board)))return null
  const queue=[{node:parse(bytes.toString('utf8')),main:false}], matches=[],meta=Object.create(null)
  while(queue.length){
    const {node,main}=queue.pop(), attrs=Object.fromEntries((node.attrs||[]).map(a=>[a.name,a.value]))
    if(['template','noscript','iframe','footer'].includes(node.tagName))continue
    if(node.tagName==='meta'&&node.parentNode?.tagName==='head'){
      const key=attrs.property||attrs.name
      if(['twitter:title','twitter:image','og:url','og:title'].includes(key))
        (meta[key]??=[]).push(attrs.content)
    }
    if(ats==='join'&&node.tagName==='script'&&attrs.type==='application/ld+json'){
      try{
        const data=JSON.parse(node.childNodes?.[0]?.value??'')
        if(data?.['@type']==='Organization'){
          if(data.name!==name||data.url!==board||!sharedAsset(ats,board,data.logo))return null
          matches.push(data.logo)
        }
      }catch{ /* Ignore unrelated malformed metadata. */ }
    }
    if(ats==='greenhouse'&&main&&node.tagName==='img'&&attrs.class?.split(/\s+/).includes('logo')){
      if(attrs.alt!==name+' Logo'||!sharedAsset(ats,board,attrs.src))return null
      matches.push(attrs.src)
    }
    if(node.childNodes)for(const child of node.childNodes)queue.push({node:child,main:main||node.tagName==='main'})
  }
  const one=(key,value)=>meta[key]?.length===1&&meta[key][0]===value
  if(ats==='greenhouse'&&!one('og:title',name))return null
  if(ats==='lever'){
    const imgs=meta['twitter:image']
    if(!one('twitter:title',name)||!one('og:url',board)||imgs?.length!==1||!sharedAsset(ats,board,imgs[0]))return null
    matches.push(imgs[0])
  }
  return matches.length===1?{wordmark:matches[0]}:null
}
