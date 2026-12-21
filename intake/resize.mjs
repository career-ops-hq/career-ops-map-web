// Some verified Ashby wordmarks are 10,000 px wide even though the
// compressed PNG is small. Decode those only in a short-lived child.
// The child receives neither publisher credentials nor remote paths.
import {createCanvas,Image} from '@napi-rs/canvas'

export function bigWordmark(bytes){
  if(bytes.length>512000||bytes.length<33||!bytes.subarray(0,8).equals(Buffer.from('89504e470d0a1a0a','hex'))||
    bytes.readUInt32BE(8)!==13||bytes.toString('ascii',12,16)!=='IHDR')return false
  const w=bytes.readUInt32BE(16),h=bytes.readUInt32BE(20)
  return w>2048&&w<=10240&&h>=32&&h<=4096&&w>h&&w*h<=32000000
}

export async function resize(bytes,w,h,edge){
  const img=new Image()
  img.src=bytes
  if(img.width!==w||img.height!==h)return null
  const scale=Math.min(1,edge/Math.max(w,h))
  const width=Math.round(w*scale),height=Math.round(h*scale)
  if(height<8)return null
  const canvas=createCanvas(width,height)
  const ctx=canvas.getContext('2d')
  ctx.imageSmoothingQuality='high'
  ctx.drawImage(img,0,0,width,height)
  return canvas.encode('webp',88)
}

if(import.meta.main){
  const parts=[]
  let size=0
  for await(const bytes of process.stdin){
    if((size+=bytes.length)>512000)throw Error('Oversized board wordmark')
    parts.push(bytes)
  }
  const bytes=Buffer.concat(parts)
  if(!bigWordmark(bytes))throw Error('Invalid board wordmark')
  const result=await resize(bytes,bytes.readUInt32BE(16),bytes.readUInt32BE(20),480)
  if(result)process.stdout.write(result)
}
