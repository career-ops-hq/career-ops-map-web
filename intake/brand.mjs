import {domainName} from './company-keys.mjs'
export {domainName} from './company-keys.mjs'
import {execFile} from 'node:child_process'
import {fileURLToPath} from 'node:url'
import {allowedMark} from './board-marks.mjs'
import {bigWordmark,resize} from './resize.mjs'
import {Image,createCanvas} from '@napi-rs/canvas'
import {thumbnail,darkTile} from '../logos.mjs'
import {iconColors,accentColor} from '../brand-palette.mjs'
import {profileBio,companyLinkedIn} from './profile-text.mjs'
export {profileBio,companyLinkedIn,homepageProfile} from './profile-text.mjs'

// A Logo API lookup costs two credits. This is a cumulative bound on
// attempts for one persistent inbox. Do not share the browser icon budget.
const logoCost=2
export function logoAllowance(env){
  const token=env.LOGO_DEV_SECRET_KEY
  const credits=Number(env.MAP_INTAKE_LOGO_CREDITS||0)
  const attempts=Number(env.MAP_INTAKE_LOGO_LIMIT||0)
  if([credits,attempts].some(n=>!Number.isSafeInteger(n)||n<0)||credits&&attempts)
    throw Error('Configure one non-negative company logo allowance')
  const limit=attempts||Math.floor(credits/logoCost)
  if(limit&&!token?.trim())throw Error('Missing company logo credential')
  return {limit,token:limit?token:undefined}
}

const pending=new Map(), limit=512000
// Inspect dimensions before invoking the native image decoder.
function dimensions(b){
  if(b.length>=24&&b.subarray(0,8).equals(Buffer.from('89504e470d0a1a0a','hex')))return [b.readUInt32BE(16),b.readUInt32BE(20),'image/png']
  if(b.length>=30&&b.toString('ascii',0,4)==='RIFF'&&b.toString('ascii',8,12)==='WEBP'){
    const kind=b.toString('ascii',12,16)
    if(kind==='VP8X')return [1+b.readUIntLE(24,3),1+b.readUIntLE(27,3),'image/webp']
    if(kind==='VP8 '&&b.subarray(23,26).equals(Buffer.from('9d012a','hex')))return [b.readUInt16LE(26)&16383,b.readUInt16LE(28)&16383,'image/webp']
    if(kind==='VP8L'&&b[20]===47){const n=b.readUInt32LE(21);return [(n&16383)+1,((n>>>14)&16383)+1,'image/webp']}
  }
  if(b[0]===255&&b[1]===216){let i=2;while(i+9<b.length){if(b[i++]!==255)break;let m=b[i++];while(m===255)m=b[i++];if(m===217||m===218)break;const n=b.readUInt16BE(i);if(n<2||i+n>b.length)break;if([192,193,194,195,197,198,199,201,202,203,205,206,207].includes(m))return [b.readUInt16BE(i+5),b.readUInt16BE(i+3),'image/jpeg'];i+=n}}
  return []
}
// Sample only local WebPs. Generated colors use the same legibility
// threshold as approved profiles. They do not imply a verified identity.
export function markStyle(bytes){
  const image=new Image()
  image.src=bytes
  if(!image.width||!image.height)return null
  // A gradient glyph at the edge of a wide wordmark can disappear if
  // squeezed into a square. Preserve up to four times as many columns.
  const height=48,width=Math.round(height*Math.max(1,Math.min(4,image.width/image.height)))
  const ctx=createCanvas(width,height).getContext('2d')
  ctx.drawImage(image,0,0,width,height)
  const pixels=ctx.getImageData(0,0,width,height).data
  let ink=0,visible=0
  for(let i=0;i<pixels.length;i+=4){
    if(pixels[i+3]<96)continue
    ink++
    if(Math.min(pixels[i],pixels[i+1],pixels[i+2])<228)visible++
  }
  const inset=ink<width*height*.9
  if(ink<8||!inset&&!visible)return null
  const colors=iconColors(pixels)
  return {colors,accent:accentColor(colors),inset,light:inset&&visible<ink*.1}
}

async function convert(bytes,mime,source,fullProfile=false){
  if(!Buffer.isBuffer(bytes)||bytes.length>limit)return null
  const [w,h,type]=dimensions(bytes)
  // Some official square board marks are 4k PNGs despite being very small
  // on the wire. Permit only that bounded format on the verified ATS host.
  const side=source==='board'&&type==='image/png'&&w===h?4096:2048
  if(type!==mime||!w||!h||w<64||w>side||h>side)return null
  // In some kits both assets are wordmarks. Preserve the full lettering
  // in the square slot, without loosening the generic logo reader.
  if(h<64){
    if(!fullProfile||h<32||w<96||w>8*h)return null
    const img=new Image()
    img.src=bytes
    if(img.width!==w||img.height!==h)return null
    const padded=createCanvas(w,64)
    padded.getContext('2d').drawImage(img,0,(64-h)/2)
    bytes=await padded.encode('webp',95)
  }
  try{
    const tile=await thumbnail(bytes,side)
    const style=markStyle(tile)
    if(!style)return null
    const icon=style.light?await thumbnail(darkTile(tile)):tile
    return {bytes:icon,mime:'image/webp',source}
  }catch{return null}
}
// A reviewed square may fill a missing icon, never replace a paid kit.
// Use the same byte, format, visibility and pixel limits as remote logos.
export async function reviewedIcon(bytes){
  if(!Buffer.isBuffer(bytes))return null
  const [w,h,mime]=dimensions(bytes)
  if(!w||w!==h||!mime)return null
  return convert(bytes,mime,'reviewed')
}
async function read(response,max){
  if(Number(response.headers.get('content-length'))>max)throw Error('size')
  const chunks=[];let n=0
  for await(const part of response.body){n+=part.length;if(n>max)throw Error('size');chunks.push(part)}
  return Buffer.concat(chunks)
}
export async function resolveBrand(domain,{lookup,request=fetch,token,allowPaid=false,reserve,signal}={}){
  const d=domainName(domain);if(!d||signal?.aborted)return null
  try{const item=await lookup?.(d);if(signal?.aborted)return null;if(item){const result=await convert(item.bytes,item.mime,'cache');if(result)return result}}catch{}
  if(!allowPaid||typeof token!=='string'||!token||signal?.aborted||!reserve&&request===fetch)return null
  // Calls with distinct request/token/signal contexts must not share credentials or cancellation.
  if(pending.has(d))return null
  try{if(reserve&&!reserve(d))return null}catch{return null}
  const task=(async()=>{try{
    const combined=signal?AbortSignal.any([signal,AbortSignal.timeout(16000)]):AbortSignal.timeout(16000)
    const meta=await request('https://api.logo.dev/v2/brands/logo?domain='+encodeURIComponent(d),{headers:{authorization:'Bearer '+token},redirect:'error',signal:combined})
    if(meta.status!==200){await meta.body?.cancel();return null}
    const data=JSON.parse((await read(meta,32768)).toString()).data
    const url=new URL(data.url)
    if(url.origin!=='https://img.logo.dev'||url.username||url.password||!url.pathname.startsWith('/assets/')||url.hash)return null
    url.searchParams.set('format','webp');url.searchParams.set('size','128')
    const image=await request(url,{redirect:'error',credentials:'omit',signal:combined})
    if(!image.ok)return null
    const mime=image.headers.get('content-type')?.split(';')[0].trim().toLowerCase()
    return await convert(await read(image,limit),mime,'logo.dev')
  }catch{return null}})()
  pending.set(d,task)
  try{return await task}finally{pending.delete(d)}
}

function largeMark(bytes,signal){
  return new Promise(resolve=>{
    const child=execFile(process.execPath,[fileURLToPath(new URL('./resize.mjs',import.meta.url))],
      {signal,timeout:3000,maxBuffer:limit,encoding:'buffer',env:{PATH:process.env.PATH}},
      (error,result)=>resolve(error||!result?.length?null:result))
    child.stdin.on('error',()=>resolve(null))
    child.stdin.end(bytes)
  })
}

// Accept only the verified portal image path for this organization.
// No credentials are needed for this public image endpoint.
export const boardIcon=(id,options)=>boardArtwork('logo',id,options)
export const boardMark=(id,options)=>boardArtwork('wordmark',id,options)
async function boardArtwork(kind,orgID,{url,request=fetch,signal}={}){
  if(typeof orgID!=='string'||! /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(orgID)||signal?.aborted)return null
  if(typeof url!=='string')return null
  const uuid='[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'
  const allowed=new RegExp('^https://app\\.ashbyhq\\.com/api/images/org-theme-'+kind+'/'+orgID+'/'+uuid+'/'+uuid+'\\.(?:png|webp|jpeg)$')
  if(!allowed.test(url))return null
  return downloadBoardImage(kind,url,{request,signal})
}

// The same decoder processes every verified tenant. Produce both shapes
// from one bounded response. Avoid a second fetch for a list thumbnail.
export async function employerArtwork(art,{request=fetch,signal}={}){
  if(!art||signal?.aborted||!allowedMark(art.ats,art.board,art.wordmark))return null
  return downloadBoardImage('combined',art.wordmark,{request,signal})
}
async function downloadBoardImage(kind,url,{request,signal}){
  const deadline=signal?AbortSignal.any([signal,AbortSignal.timeout(3500)]):AbortSignal.timeout(3500)
  const work=(async()=>{
    try{
      const response=await request(url,
        {redirect:'error',credentials:'omit',signal:deadline})
      if(response.status!==200||response.redirected||response.headers.has('cf-mitigated')||deadline.aborted){
        await response.body?.cancel()
        return null
      }
      const mime=response.headers.get('content-type')?.split(';')[0].trim().toLowerCase()
      const bytes=await read(response,limit)
      if(deadline.aborted)return null
      if(kind==='logo')return await convert(bytes,mime,'board')
      const large=mime==='image/png'&&bigWordmark(bytes)
      const mark=large?await largeMark(bytes,deadline):await displayImage(bytes,mime,'mark')
      if(deadline.aborted||large&&(!mark||!markStyle(mark)))return null
      if(kind==='wordmark')return mark
      const icon=large?await convert(mark,'image/webp','board',true):await convert(bytes,mime,'board',true)
      return !deadline.aborted&&(icon||mark)?{icon,mark}:null
    }catch{return null}
  })()
  // Also bound injected implementations that do not honor AbortSignal.
  let onAbort
  const aborted=new Promise(resolve=>{
    onAbort=()=>resolve(null)
    if(deadline.aborted)onAbort()
    else deadline.addEventListener('abort',onAbort,{once:true})
  })
  try{return await Promise.race([work,aborted])}
  finally{deadline.removeEventListener('abort',onAbort)}
}

// Brand requests have a separate cumulative five-credit allowance.
export function profileAllowance(env){
  const credits=Number(env.MAP_INTAKE_BRAND_CREDITS||0), token=env.LOGO_DEV_SECRET_KEY
  if(!Number.isSafeInteger(credits)||credits<0)throw Error('Invalid company brand allowance')
  const limit=Math.floor(credits/5)
  if(limit&&!token?.trim())throw Error('Missing company brand credential')
  const searchLimit=Number(env.MAP_INTAKE_BRAND_SEARCH_LIMIT||0)
  if(!Number.isSafeInteger(searchLimit)||searchLimit<0||searchLimit&&(!limit||env.MAP_INTAKE_DISCOVERY!=='1'))
    throw Error('Company name searches require discovery and a separate brand allowance')
  return {limit,token:limit?token:undefined,...searchLimit&&{searchLimit}}
}
function assetURL(value){
  try{
    const u=new URL(value)
    if(u.origin!=='https://img.logo.dev'||u.username||u.password||u.hash||
       !/^\/assets\/[a-zA-Z0-9_-]+(?:\.[a-zA-Z0-9_-]+)*$/.test(u.pathname))return null
    return u
  }catch{return null}
}

// Banners carry more pixels than icons. Limit bytes before decode, dimensions
// before allocating a canvas and the long edge again before caching locally.
async function displayImage(bytes,mime,kind){
  const [w,h,type]=dimensions(bytes)
  if(type!==mime||!w||!h||w<64||h<32||w>2048||h>2048||w<h*.6)return null
  const result=await resize(bytes,w,h,kind==='mark'?480:800)
  return result&&markStyle(result)?result:null
}

async function profileAsset(item,kind,request,signal){
  try{
    const u=assetURL(item?.url)
    if(!u||signal.aborted)return null
    u.searchParams.set('format','webp')
    u.searchParams.set('size',kind==='icon'?'256':kind==='mark'?'480':'800')
    const response=await request(u,{redirect:'error',credentials:'omit',signal})
    if(!response.ok||signal.aborted){await response.body?.cancel();return null}
    const mime=response.headers.get('content-type')?.split(';')[0].trim().toLowerCase()
    const bytes=await read(response,kind==='banner'?1024*1024:limit)
    if(signal.aborted)return null
    return kind==='icon'?await convert(bytes,mime,'logo.dev',true):await displayImage(bytes,mime,kind)
  }catch{return null}
}
const norm=x=>typeof x==='string'?x.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu,''):''

// Search can suggest a domain, never a logo, an identity or permission to
// buy a kit. Its input is a verified board's public employer name. Exclude
// contacts, URLs and unusually long strings before reserving any budget.
export async function candidateDomain(name,{token,allowPaid,reserve,request=fetch,signal}={}){
  if(!allowPaid||!token?.trim()||signal?.aborted||typeof name!=='string'||
     !/^[\p{L}\p{N}][\p{L}\p{M}\p{N} &'’.,+()-]{1,93}$/u.test(name)||
     !/\p{L}/u.test(name)||/\d{6}|\.[a-z]{2,}\b/i.test(name))return null
  try{
    if(!reserve?.()||signal?.aborted)return null
    const u=new URL('https://api.logo.dev/v2/search')
    u.searchParams.set('q',name)
    u.searchParams.set('method','match')
    u.searchParams.set('limit','5')
    const timeout=AbortSignal.timeout(4500)
    const deadline=signal?AbortSignal.any([signal,timeout]):timeout
    const response=await request(u.href,{headers:{authorization:'Bearer '+token},
      redirect:'error',credentials:'omit',signal:deadline})
    if(response.status!==200||response.redirected){await response.body?.cancel();return null}
    const {data}=JSON.parse((await read(response,32768)).toString())
    if(deadline.aborted||!Array.isArray(data)||data.length>=5)return null
    const hits=data.filter(row=>row?.object==='search_result'&&norm(row.name)===norm(name))
    if(hits.length!==1||hits[0].is_profane===true)return null
    const domain=domainName(hits[0].domain)
    return domain&&!domain.startsWith('www.')?domain:null
  }catch{return null}
}

export async function resolveProfile(domain,{name,token,allowPaid=false,reserve,request=fetch,signal,onIndexing}={}){
  const d=domainName(domain)
  if(!d||!norm(name)||!allowPaid||typeof token!=='string'||!token.trim()||typeof reserve!=='function'||signal?.aborted)return null
  try{
    if(!await reserve(d)||signal?.aborted)return null
    const deadline=signal?AbortSignal.any([signal,AbortSignal.timeout(16000)]):AbortSignal.timeout(16000)
    const response=await request('https://api.logo.dev/v2/brands?domain='+encodeURIComponent(d)+'&nosubscribe=true',{headers:{authorization:'Bearer '+token},redirect:'error',signal:deadline})
    // A documented 202/not_indexed is not billed. Only that explicit
    // acknowledgement can unlock a follow-up against the same reservation.
    // Timeouts and unknown status codes never risk a second paid request.
    if(response.status===202&&onIndexing){
      const seconds=response.headers.get('retry-after')
      const data=JSON.parse((await read(response,8192)).toString()).data
      if(data?.status==='not_indexed'&&!deadline.aborted){
        const wait=!seconds?60000:/^\d+$/.test(seconds)?Number(seconds)*1000:Date.parse(seconds)-Date.now()
        if(Number.isFinite(wait))onIndexing(Math.max(5000,Math.ceil(wait)))
      }
      return null
    }
    if(response.status!==200){await response.body?.cancel();return null}
    const data=JSON.parse((await read(response,65536)).toString()).data
    // A provider can resolve an alias to another brand or a parent. Do
    // not silently give this employer another organization's artwork.
    if(deadline.aborted||!data||data.status!=='ready'||data.is_profane===true||
       domainName(data.domain)!==d||norm(data.name)!==norm(name))return null
    const result={colors:Array.isArray(data.colors)?[...new Set(data.colors.map(c=>c?.hex).filter(x=>typeof x==='string'&&/^#[a-f\d]{6}$/i.test(x)).map(x=>x.toLowerCase()))].slice(0,12):[]}
    const bio=profileBio(data.description);if(bio)result.bio=bio
    if(typeof data.indexed_at==='string'&&/^\d{4}-\d\d-\d\d(T|$)/.test(data.indexed_at)&&Number.isFinite(Date.parse(data.indexed_at)))
      result.indexed=new Date(data.indexed_at).toISOString().slice(0,10)
    const linkedin=companyLinkedIn(data.socials?.linkedin)
    if(linkedin)result.linkedin=linkedin
    const [icon,mark,banner]=await Promise.all([profileAsset(data.logo,'icon',request,deadline),profileAsset(data.brandmark,'mark',request,deadline),profileAsset(data.social_banners?.[0],'banner',request,deadline)])
    if(signal?.aborted)return null
    if(icon)result.icon={bytes:icon.bytes,source:icon.source}
    if(mark)result.mark=mark
    if(banner)result.banner=banner
    return result
  }catch{return null}
}
