// Private HTTP surface, mounted only *after* the owner's access checks. All
// documents, slugs and readers come from the operator. This module cannot
// discover companies, construct paths from URLs, or start a provider read.
import {readFile} from 'node:fs/promises'

const assets=new Map([
  ['/candidata',['text/html; charset=utf-8','candidate.html']],
  ['/candidata/recorrido',['text/html; charset=utf-8','journey.html']],
  ['/candidata/mark.svg',['image/svg+xml','../../public/career-ops.svg']],
  ['/candidata/sans.woff2',['font/woff2','../../public/fonts/Inter-latin.woff2']],
  ['/favicon.png',['image/png','../../public/favicon.png']],
  ...['screen','release','journey'].flatMap(x=>[
    ['/candidata/'+x+'.mjs',['text/javascript; charset=utf-8',x+'.mjs']],
    ['/candidata/'+x+'.css',['text/css; charset=utf-8',x+'.css']]
  ])
])
const rest=/^\/candidata\/empresa\/([a-z0-9]+(?:-[a-z0-9]+)*)$/
const defaults={'cache-control':'private, no-store','x-content-type-options':'nosniff',
  'x-robots-tag':'noindex, nofollow','referrer-policy':'no-referrer',
  'content-security-policy':"default-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'; object-src 'none'"}
const reject=code=>new Response(null,{status:code,headers:defaults})
const json=record=>Response.json(record,{headers:defaults})
const doc=(bytes,name)=>new Response(bytes,{headers:{...defaults,'content-type':'text/markdown; charset=utf-8',
  'content-disposition':'attachment; filename="'+name+'"'}})

// An optional dossier is already-rendered Markdown explicitly selected for
// sharing with the owner, never the directory of raw evidence or private keys.
export function candidateView({report,dossier}){
  const slugs=new Set(report.slugs)
  if(!slugs.size||slugs.size!==report.slugs.length||slugs.size>30||
     [...slugs].some(s=>typeof s!=='string'||s.length>120||!rest.test('/candidata/empresa/'+s)))
    throw Error('Expected unique approved company links')
  return async(method,url)=>{
    if(method!=='GET')return reject(405)
    try{
      const asset=assets.get(url)
      if(asset)return new Response(await readFile(new URL(asset[1],import.meta.url)),
        {headers:{...defaults,'content-type':asset[0]}})
      if(url==='/candidata/architecture.md')
        return doc(await readFile(new URL('../../ARCHITECTURE.md',import.meta.url)),'ARCHITECTURE.md')
      if(url==='/candidata/dossier.md'&&typeof dossier==='string'&&dossier.trim())return doc(dossier,'DOSSIER.md')
      if(url==='/candidata/resumen')return json(await report.summary())
      const slug=typeof url==='string'&&url.length<=150&&rest.exec(url)?.[1]
      if(slugs.has(slug)){
        const proof=await report.check(slug)
        if(proof?.href!=='/map/company/'+slug)return reject(503)
        return json(proof)
      }
      return reject(404)
    }catch{return reject(503)}
  }
}
