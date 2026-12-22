// Build-time projection of one sealed board. Only the kit reader may resolve
// a shared brand. Neither the inbox nor a caller-supplied kit owner is public.
import {isProxy} from 'node:util/types'
import {digest} from '../artifacts.mjs'
import {accentColor} from '../brand-palette.mjs'
import {monogram} from '../logos.mjs'
import {boardId} from '../search-parts.mjs'
import address from '../public/intake.js'
import {kitReader,profileSlug} from './company-kit.mjs'
import {domainName} from './company-keys.mjs'
import {companyLinkedIn,profileBio} from './profile-text.mjs'
import {markStyle} from './brand.mjs'

const check=ok=>{if(!ok)throw Error('Invalid compact company profile')}
const maxBytes=2_000_000
const plain=row=>row&&typeof row==='object'&&!isProxy(row)&&
  [Object.prototype,null].includes(Object.getPrototypeOf(row))&&!Array.isArray(row)

// Check own data properties before reading values. JSON alone would silently
// drop extra symbols, array properties, holes and undefined fields.
function data(row,key){
  const property=Object.getOwnPropertyDescriptor(row,key)
  check(property?.enumerable&&Object.hasOwn(property,'value'))
  return property.value
}
function record(row,required,optional=[]){
  check(plain(row)&&required.every(key=>Object.hasOwn(row,key)))
  for(const key of Reflect.ownKeys(row))
    check((required.includes(key)||optional.includes(key))&&data(row,key)!==undefined)
}
function list(values,max){
  check(!isProxy(values)&&Array.isArray(values)&&Object.getPrototypeOf(values)===Array.prototype&&
    values.length<=max&&Reflect.ownKeys(values).length===values.length+1)
  for(let i=0;i<values.length;i++)data(values,i)
}

function display(text,max){
  check(typeof text==='string'&&text.length<=max&&text.isWellFormed())
  const visible=text.normalize('NFKC')
  // Keep URLs in the dedicated, checked fields. A display name like AC/DC
  // or a sentence containing "data:" can still be ordinary public copy.
  check(!/[<>\p{Cc}\p{Cf}\p{Zl}\p{Zp}\\]|\S@\S/u.test(visible))
  check(!/\/\/|\b(?:https?|file|javascript|mailto):|\bdata:[^\s,]*,|www\.|\.[a-z]{2,}[/?#]/i.test(visible))
  check(!/(?:^|[\s("'=:])\.{0,2}\/\S|[?&#][\w-]+=/i.test(visible))
  check(!/\b(?:authorization|token|secret|password|api[_-]?key)\s*[:=]|\bbearer\s+\S+/i.test(visible))
}
function employer(name){
  display(name,150)
  check(name.trim()===name&&/[\p{L}\p{N}]/u.test(name))
}

export function projectProfile(inbox,source){
  check(plain(source))
  const url=data(source,'url'),name=data(source,'name'),brandKey=data(source,'brandKey')
  const domain=Object.hasOwn(source,'domain')?data(source,'domain'):null
  const linked=Object.hasOwn(source,'linked')?data(source,'linked'):false
  check(typeof url==='string'&&url&&address.boardAddress(url)===url&&
    (domain==null||typeof domain==='string')&&typeof linked==='boolean')
  employer(name)
  const board={url,brandKey,name,domain,linked}
  const id=boardId(board),assets=[]
  const {card,fields}=kitReader(inbox)(board,(file,bytes)=>{
    const path='/map-assets/'+digest(bytes)+'-'+file
    assets.push({path,body:bytes.toString('base64')})
    return path
  })
  // The original card may point to a private, short-lived inbox route.
  card.logo=fields.logo
  return validateProfile({id,name,slug:profileSlug(name,id),brandKey,card,fields,assets})
}

// Local encoders emit a single still image, sometimes with a color profile
// and an alpha plane. A successful decode alone also accepts trailing data.
function chunks(bytes){
  check(bytes.length>=20&&bytes.length<=maxBytes&&bytes.toString('latin1',0,4)==='RIFF'&&
    bytes.readUInt32LE(4)===bytes.length-8&&bytes.toString('latin1',8,12)==='WEBP')
  // Lengths alone cannot rule out a second container inside a declared frame.
  for(let i=bytes.indexOf('RIFF',12);i!==-1;i=bytes.indexOf('RIFF',i+4))
    check(bytes.toString('latin1',i+8,i+12)!=='WEBP')
  const parts=new Map()
  for(let i=12;i<bytes.length;){
    check(i+8<=bytes.length&&parts.size<4)
    const tag=bytes.toString('latin1',i,i+4),size=bytes.readUInt32LE(i+4),end=i+8+size
    check(!parts.has(tag)&&size&&end<=bytes.length&&(!(size&1)||bytes[end]===0))
    parts.set(tag,bytes.subarray(i+8,end))
    i=end+(size&1)
  }
  return parts
}
let colorProfile
function pixels(bytes){
  const parts=chunks(bytes)
  check(/^(?:VP8X(?:ICCP)?(?:ALPH)?)?(?:VP8 |VP8L)$/.test([...parts.keys()].join('')))
  if(parts.has('ICCP')){
    // Compare with the local encoder rather than accepting arbitrary metadata.
    colorProfile??=chunks(monogram('C')).get('ICCP')
    check(colorProfile&&parts.get('ICCP').equals(colorProfile))
  }
  // Bound both the canvas and the encoded frame before invoking the decoder.
  let width,height,alpha=parts.has('ALPH')
  if(parts.has('VP8 ')){
    const frame=parts.get('VP8 ')
    // The local VP8 encoder writes a visible keyframe and flushes with zeros.
    check(frame.length>10&&(frame[0]&17)===16&&frame.at(-1)===0&&
      frame.subarray(3,6).equals(Buffer.from('9d012a','hex'))&&(frame.readUIntLE(0,3)>>>5)<frame.length-10)
    width=frame.readUInt16LE(6)&16383
    height=frame.readUInt16LE(8)&16383
  }else{
    const frame=parts.get('VP8L')
    check(!alpha&&frame.length>=5&&frame[0]===47&&frame[4]<32)
    const dimensions=frame.readUInt32LE(1)
    width=1+(dimensions&16383)
    height=1+((dimensions>>>14)&16383)
    alpha=!!(dimensions&0x10000000)
  }
  check(width&&height&&width<=2048&&height<=2048)
  const canvas=parts.get('VP8X')
  if(canvas)check(canvas.length===10&&canvas.readUInt32LE(0)===(parts.has('ICCP')?32:0)+(alpha?16:0)&&
    canvas.readUIntLE(4,3)+1===width&&canvas.readUIntLE(7,3)+1===height)
  const style=markStyle(bytes)
  check(style)
  return style
}

function artwork({assets,fields,card,name}){
  list(assets,3)
  const files=new Map()
  for(const item of assets){
    record(item,['path','body'])
    const {path,body}=item
    check(typeof path==='string'&&!files.has(path)&&typeof body==='string'&&body.length<=4*Math.ceil(maxBytes/3))
    const bytes=Buffer.from(body,'base64')
    check(bytes.length&&bytes.length<=maxBytes&&bytes.toString('base64')===body)
    files.set(path,bytes)
  }
  function take(path,file){
    const bytes=files.get(path)
    check(bytes&&path==='/map-assets/'+digest(bytes)+'-'+file+'.webp')
    files.delete(path)
    return bytes
  }
  let tile,mark
  if(fields.logo.endsWith('-initials.webp')){
    const initials=name.normalize('NFKD').toUpperCase().match(/\b[A-Z]/g)?.slice(0,2).join('')||'C'
    check(take(fields.logo,'initials').equals(monogram(initials)))
  }else tile=pixels(take(fields.logo,'logo'))
  if(card.brand.mark!==undefined)mark=pixels(take(card.brand.mark,'brandmark'))
  if(fields.banner!==undefined)pixels(take(fields.banner,'banner'))
  check(!files.size&&fields.inset===!!tile?.inset&&card.brand.darkMark===mark?.light)
  const sampled=tile?.colors.length?tile.colors:mark?.colors||[]
  if(fields.derived)check(sampled.length&&sampled.length===fields.colors.length&&sampled.every((c,i)=>c===fields.colors[i]))
  else check(fields.colors.length||!sampled.length)
}

function details(fields){
  record(fields,['logo','colors','accent','inset','bio'],
    ['derived','fromBoard','fromWebsite','banner','linkedin','indexed','domain'])
  check(typeof fields.logo==='string'&&typeof fields.inset==='boolean')
  list(fields.colors,12)
  check(fields.colors.every(c=>typeof c==='string'&&/^#[a-f0-9]{6}$/i.test(c))&&fields.accent===accentColor(fields.colors))
  for(const key of ['derived','fromBoard','fromWebsite'])if(Object.hasOwn(fields,key))check(fields[key]===true)
  // kitReader clips after normalizing. The final character can be a space.
  const limit=fields.fromBoard||fields.fromWebsite?400:800
  display(fields.bio,limit)
  const clipped=fields.bio.length===limit&&fields.bio.endsWith(' ')
  check(profileBio(fields.bio)===(clipped?fields.bio.slice(0,-1):fields.bio))
  if(fields.fromBoard||fields.fromWebsite)check(fields.bio&&!(fields.fromBoard&&fields.fromWebsite))
  const {domain,linkedin,indexed}=fields
  if(domain!==undefined)check(typeof domain==='string'&&domainName(domain)===domain&&!domain.startsWith('www.')&&
    /\.[a-z]{2,}$/.test(domain)&&address.boardAddress('https://'+domain+'/'))
  if(linkedin!==undefined)check(linkedin&&companyLinkedIn(linkedin)===linkedin)
  if(indexed!==undefined)check(typeof indexed==='string'&&/^\d{4}-\d\d-\d\d$/.test(indexed)&&
    Number.isFinite(Date.parse(indexed))&&new Date(indexed).toISOString().slice(0,10)===indexed)
  // A board alone can supply an introduction, an image and sampled colors.
  // Kit and website fields require the domain admitted by the reader.
  if(!domain)check(!linkedin&&!indexed&&!fields.banner&&!fields.fromWebsite&&
    (!fields.bio||fields.fromBoard)&&(!fields.colors.length||fields.derived))
}

export function validateProfile(profile){
  record(profile,['id','name','slug','brandKey','card','fields','assets'])
  const {id,name,slug,brandKey,card,fields}=profile
  employer(name)
  check(typeof brandKey==='string'&&/^board:[a-f0-9]{64}$/.test(brandKey)&&
    id===brandKey.slice(6,26)&&slug===profileSlug(name,id))
  record(card,['org','community','brand','logo'])
  record(card.brand,['accent','inset'],['mark','darkMark'])
  details(fields)
  check(card.org===id&&card.community===true&&card.logo===fields.logo&&
    card.brand.accent===fields.accent&&card.brand.inset===fields.inset)
  artwork(profile)
  return profile
}
