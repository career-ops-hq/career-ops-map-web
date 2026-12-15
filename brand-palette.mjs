// Optional local accent for icon-only purchases. Return actual opaque pixels
// instead of treating compression noise or a white background as brand colors.
export function iconColors(rgba){
  const bins=new Map()
  let ink=0
  for(let i=0;i<rgba.length;i+=4){
    if(rgba[i+3]<224)continue
    ink++
    const r=rgba[i],g=rgba[i+1],b=rgba[i+2]
    if(Math.max(r,g,b)-Math.min(r,g,b)<35)continue
    const key=(r>>4)*256+(g>>4)*16+(b>>4)
    if(!bins.has(key))bins.set(key,{count:0,sample:[r,g,b]})
    bins.get(key).count++
  }
  const result=[]
  for(const {count,sample} of [...bins.values()].sort((a,b)=>b.count-a.count)){
    if(count<Math.max(12,ink*.015)||result.length>=3)break
    if(result.every(c=>Math.hypot(...c.map((v,i)=>v-sample[i]))>=78))result.push(sample)
  }
  return result.map(c=>'#'+c.map(v=>v.toString(16).padStart(2,'0')).join(''))
}

// Derive a legible accent for the dark map. Preserve original logo files and
// palette, even when the accessible UI tint needs to be lighter.
export function accentColor(colors){
  const rgb=colors.filter(hex=>/^#[0-9a-f]{6}$/i.test(hex)).map(hex=>hex.slice(1).match(/../g).map(x=>parseInt(x,16)))
  const chroma=c=>Math.max(...c)-Math.min(...c)
  const base=rgb.sort((a,b)=>chroma(b)-chroma(a))[0]
  if(!base||chroma(base)<22)return '#e7e5df'
  for(let step=0;step<=20;step++){
    const c=base.map(v=>Math.round(v+(255-v)*step/20))
    const [r,g,b]=c.map(v=>v<=10?v/3294.6:((v/255+.055)/1.055)**2.4)
    if(.2126*r+.7152*g+.0722*b>=.39)return '#'+c.map(v=>v.toString(16).padStart(2,'0')).join('')
  }
}
