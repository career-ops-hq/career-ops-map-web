// The opening can rotate through many companies. Its 36px tiles need far
// fewer pixels than a job detail. Make the smaller variants once, offline.
import {Image,createCanvas} from '@napi-rs/canvas'

const edge=128,display=36*3
function decode(bytes){
  const image=new Image()
  image.src=bytes
  return image
}

// Compare on the actual white tile at 3x pixel density. The error budget
// also protects fine lettering and transparent edges against color bleed.
function pixels(image){
  const ctx=createCanvas(display,display).getContext('2d')
  ctx.fillStyle='#fff'
  ctx.fillRect(0,0,display,display)
  ctx.imageSmoothingQuality='high'
  ctx.drawImage(image,0,0,display,display)
  return ctx.getImageData(0,0,display,display).data
}

function acceptable(reference,bytes){
  const result=pixels(decode(bytes))
  let squared=0
  for(let i=0;i<reference.length;i++)squared+=(result[i]-reference[i])**2
  // The white background makes alpha constant. Measure three channels.
  return squared<=3**2*display*display*3
}

export function tileLogo(bytes){
  if(!bytes||bytes.length<2048)return
  const source=decode(bytes)
  // Keep the original for non-square logos and small or unusual glyphs.
  if(source.width!==source.height||source.width<=edge)return
  const canvas=createCanvas(edge,edge),ctx=canvas.getContext('2d')
  ctx.imageSmoothingQuality='high'
  ctx.drawImage(source,0,0,edge,edge)
  const reference=pixels(source)
  for(const quality of [96,100]){
    const candidate=canvas.toBuffer('image/webp',quality)
    if(candidate.length+512>=bytes.length)break
    if(acceptable(reference,candidate))return candidate
  }
}
