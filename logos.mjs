// Resolve a catalog row to reviewed local artwork. Only the optional icon reader can
// call a provider. Decorating a result must stay synchronous and offline.
import {cachePath} from './map-cache.mjs'
import {DatabaseSync} from 'node:sqlite'
import {existsSync,readFileSync,mkdirSync,readdirSync} from 'node:fs'
import {createCanvas,Image,loadImage} from '@napi-rs/canvas'
import {atomic,digest} from './artifacts.mjs'
import {accentColor} from './brand-palette.mjs'
import {tileLogo} from './orbit-icons.mjs'

const day=86400000
// A transparent or rejected provider image must never become an empty tile.
export function monogram(initials){
  if(!/^[A-Z]{1,2}$/.test(initials))throw Error('Invalid employer initials')
  const tile=createCanvas(192,192),g=tile.getContext('2d')
  g.fillStyle='#192630';g.fillRect(0,0,192,192)
  g.font='bold 86px Arial, sans-serif';g.textAlign='center';g.textBaseline='middle'
  g.fillStyle='#ffffff';g.fillText(initials,96,96)
  return tile.toBuffer('image/webp',95)
}
// Reject oversized inputs before resizing and preserve the original aspect ratio
// inside the square tile.
export async function thumbnail(bytes,maxSide=2048){
  if(bytes.length>512000||!(/^(89504e47|ffd8ff|52494646)/.test(bytes.toString('hex',0,4))))throw Error('Use a PNG, JPEG or WebP icon')
  const image=await loadImage(bytes)
  if(Math.min(image.width,image.height)<64||Math.max(image.width,image.height)>maxSide)throw Error('Invalid icon size')
  const scale=96/Math.max(image.width,image.height),w=image.width*scale,h=image.height*scale
  const canvas=createCanvas(96,96)
  canvas.getContext('2d').drawImage(image,(96-w)/2,(96-h)/2,w,h)
  return canvas.encode('webp',88)
}

// Decide once per bundled image, before serving search results. A tile with
// rounded transparent corners still fills its square. A bare glyph needs space.
function needsInset(bytes,ctx){
  const image=new Image()
  image.src=bytes
  ctx.clearRect(0,0,16,16)
  ctx.drawImage(image,0,0,16,16)
  const rgba=ctx.getImageData(0,0,16,16).data
  let transparent=0
  for(let i=3;i<rgba.length;i+=4)transparent+=255-rgba[i]
  return transparent>16*16*255*.1
}

// Some approved transparent marks contain white lettering. Composite those
// once during packaging so small search rows, OG cards and full profiles show
// the same contrast. The provider file and its original color samples stay intact.
export function darkTile(bytes){
  const image=new Image()
  image.src=bytes
  if(!image.width||!image.height)throw Error('Missing icon pixels')
  const tile=createCanvas(192,192),g=tile.getContext('2d')
  const scale=156/Math.max(image.width,image.height)
  g.fillStyle='#252735';g.fillRect(0,0,192,192)
  const w=image.width*scale,h=image.height*scale
  g.drawImage(image,(192-w)/2,(192-h)/2,w,h)
  return tile.toBuffer('image/webp',95)
}

// A prepared release supplies the domain and brand maps directly. Local builds
// derive them from the edition-specific registry and approved files.
export function logoStore(built,{root='data/logos',secret=process.env.LOGO_DEV_SECRET_KEY,
  budget=Number(process.env.MAP_LOGO_LIMIT||0),request=fetch,asset,preparedBrands,preparedDomains,additionalBrands,
  cacheRoot=root==='data/logos'?cachePath('logos'):root,file=root+'/'+Date.parse(built)+'.sqlite'}={}){
  const registry=existsSync(file)?new DatabaseSync(file,{readOnly:true}):null
  const verified=registry?.prepare("select 1 from sqlite_master where name='companies'").get()
  const company=registry?.prepare('select domain'+(verified?',identity':'')+' from logos where card=?')
  const additions=additionalBrands?new DatabaseSync(additionalBrands,{readOnly:true}):null
  const board=additions?.prepare('select domain from logos where card=? and identity is null')
  const domains=new Map(preparedDomains),pending=new Map()
  if(!preparedDomains){
    for(const {domain} of registry?.prepare('select distinct domain from logos').iterate()||[])
      if(domain&&!domain.startsWith('board:'))domains.set(digest(domain),domain)
  }
  // Only reviewed brands may decorate cards. No network requests at build time.
  const brands=new Map(preparedBrands)
  // The intake worker can add a verified, locally persisted icon after a build.
  // Approved artwork above the fallback always wins.
  const addedIcons=new Map()
  // Only the compact card fields are needed on the server. Images and
  // profile copy already live in the bundle's fingerprinted assets.
  const compacted=new Map()
  if(verified&&registry.prepare("select 1 from sqlite_master where type='table' and name='community'").get()){
    const rows=registry.prepare("select id,json_extract(record,'$.card') card from community")
    for(const {id,card} of rows.iterate()){
      const item=JSON.parse(card)
      if(item.org!==id||item.community!==true)throw Error('Community card does not match its company')
      compacted.set(id,item)
    }
  }
  if(!preparedBrands&&asset&&existsSync(root+'/approved.json')){
    const sample=createCanvas(16,16).getContext('2d')
    for(const entry of JSON.parse(readFileSync(root+'/approved.json'))){
      const id=digest(entry.domain)
      const dir=root+'/profiles/'+id+'/'
      if(!domains.has(id)||!existsSync(dir+'profile.json'))continue
      const profile=JSON.parse(readFileSync(dir+'profile.json'))
      if(profile.domain!==entry.domain)continue
      const local=type=>profile.assets[type]&&existsSync(dir+type+'.webp')?
        readFileSync(dir+type+'.webp'):undefined
      const icon=entry.initials?monogram(entry.initials):local('logo')
      if(!icon)continue
      const tile=entry.darkIcon?darkTile(icon):icon
      const logo=asset(entry.initials?'initials.webp':'logo.webp',tile,
        !entry.initials&&!entry.darkIcon?dir+'logo.webp':undefined)
      // Encode the small tile once when building the release. A prepared
      // server only reads the two URLs. The original stays on detail pages.
      const small=!entry.initials&&tileLogo(tile)
      const thumb=small?asset('orbit.webp',small):undefined
      const inset=!entry.darkIcon&&needsInset(icon,sample)||undefined
      const wordmark=!entry.skipMark&&local('brandmark')
      const mark=wordmark?asset('brandmark.webp',wordmark,dir+'brandmark.webp'):undefined
      const derived=!profile.colors.length&&!!entry.iconColors?.length
      const colors=(derived?entry.iconColors:profile.colors.map(c=>c.hex)).filter(hex=>/^#[0-9a-f]{6}$/i.test(hex))
      brands.set(entry.domain,{logo,thumb,inset,mark,colors,derived:derived||undefined,accent:accentColor(colors),darkMark:mark&&entry.darkMark||undefined,employer:entry.name,
        skipLinkedin:entry.skipLinkedin||undefined})
    }
  }
  // A secret alone never enables paid reads. Reserve each monthly attempt in SQLite
  // before sending a request, including requests that might time out.
  const enabled=Boolean(secret&&Number.isSafeInteger(budget)&&budget>0)
  mkdirSync(cacheRoot+'/icons',{recursive:true})
  const cache=new DatabaseSync(cacheRoot+'/cache.sqlite')
  cache.exec('create table if not exists attempts(month text primary key,n integer);create table if not exists icons(id text primary key,etag text,refresh integer,provider integer)')
  const reserve=cache.prepare('insert into attempts values(?,1) on conflict(month) do update set n=n+1 where n<? returning n')
  const status=cache.prepare('select * from icons where id=?')
  const store=cache.prepare('insert or replace into icons values(?,?,?,?)')
  const path=id=>cacheRoot+'/icons/'+id+'.webp'
  const source=id=>cacheRoot!==root&&!existsSync(path(id))?root+'/icons/'+id+'.webp':path(id)
  function get(id){return existsSync(source(id))?readFileSync(source(id)):null}
  async function update(id,domain,current){
    if(!reserve.get(new Date().toISOString().slice(0,7),budget))return current
    const record=status.get(id)
    try{
      const meta=await request('https://api.logo.dev/v2/brands/logo?domain='+encodeURIComponent(domain),{
        headers:{authorization:'Bearer '+secret},redirect:'error',signal:AbortSignal.timeout(16000)})
      if(meta.status===404&&!current){
        store.run(id,null,Date.now()+7*day,1)
        return null
      }
      if(meta.status!==200)throw Error('Try later')
      const {data}=await meta.json()
      const etag=data.etag||null
      let bytes=current
      if(!current||!etag||record?.etag!==etag){
        const url=new URL(data.url)
        if(url.origin!=='https://img.logo.dev'||url.username||url.password||!url.pathname.startsWith('/assets/'))throw Error('Unexpected image host')
        url.searchParams.set('format','webp')
        url.searchParams.set('size','128')
        const image=await request(url,{redirect:'error',signal:AbortSignal.timeout(3500)})
        if(!image.ok||!image.headers.get('content-type')?.startsWith('image/'))throw Error('Invalid download')
        const parts=[]
        let size=0
        for await(const part of image.body){
          if((size+=part.length)>512000)throw Error('File too large')
          parts.push(part)
        }
        bytes=await thumbnail(Buffer.concat(parts))
        atomic(path(id),bytes)
      }
      store.run(id,etag,Date.now()+90*day,1)
      return bytes
    }catch{
      store.run(id,record?.etag||null,Date.now()+15*60000,1)
      return current
    }
  }
  // Merge simultaneous misses for one domain. When the small download pool is full,
  // return the existing icon so the search UI can keep its fallback.
  async function read(id){
    if(!domains.has(id))return null
    const current=get(id),record=status.get(id)
    if(!enabled||record?.provider===0||record?.refresh>Date.now())return current
    if(pending.has(id))return pending.get(id)
    if(pending.size>=5)return current
    const task=update(id,domains.get(id),current).finally(()=>pending.delete(id))
    pending.set(id,task)
    return task
  }
  // An operator can supply approved local files without contacting the provider.
  // Mark them as local so a background refresh cannot replace them.
  async function importFiles(){
    const dir=root+'/source'
    for(const file of readdirSync(dir)){
      const id=digest(file.replace(/\.(webp|png|jpe?g)$/,''))
      if(!domains.has(id))continue
      atomic(path(id),await thumbnail(readFileSync(dir+'/'+file)))
      store.run(id,null,0,0)
    }
  }
  // Attach public IDs and precomputed colors to visible results only. Keep the
  // provider credentials and private registry outside the response.
  function attach(card,asset,usage){
    if(!card||!company)return
    const row=company.get(card.id)??board?.get(card.id)
    if(verified&&!row?.identity){
      // A private addition can carry a tenant-scoped profile and kit.
      // It never inherits a reviewed brand by display name or domain.
      if(row?.domain?.startsWith('board:'))Object.assign(card,addedIcons.get(row.domain))
      return
    }
    const domain=row?.domain
    if(row?.identity&&compacted.has(row.identity)){
      Object.assign(card,compacted.get(row.identity))
      return
    }
    if(row?.identity)card.org=row.identity
    if(!domain)return
    const brand=brands.get(domain)
    const added=!asset&&addedIcons.get(domain)
    if(brand&&(row.identity||brand.employer===card.company)&&!(added&&brand.logo?.endsWith('-initials.webp'))){
      // Preview-only markers need one URL. Search cards also open a job
      // detail, where the full-resolution square is the wordmark fallback.
      card.logo=usage==='pin'&&brand.thumb?brand.thumb:brand.logo
      if(usage==='card'&&brand.thumb)card.thumb=brand.thumb
      card.brand={accent:brand.accent,mark:brand.mark,darkMark:brand.darkMark,inset:brand.inset}
      return
    }
    const id=digest(domain)
    if(added)Object.assign(card,added)
    else if(asset&&existsSync(source(id)))card.logo=asset('icon.webp',get(id))
    else if(enabled||existsSync(source(id)))card.logo='/map-icons/'+id+'.webp'
  }
  function decorate(data,asset){
    for(const card of data.cards||[])attach(card,asset,'card')
    for(const pin of data.vicinity?.employers||[])attach(pin,asset,'pin')
    for(const pin of data.vicinity?.examples||[])attach(pin,asset,'pin')
    attach(data.job,asset,'detail')
    attach(data.featured,asset,'detail')
    return data
  }
  // Intake may consult previously purchased artwork without enabling reads
  // on the general-purpose icon route or refreshing it on a page view.
  function localIcon(domain){return get(digest(domain))}
  return {read,decorate,importFiles,brands,domains,addedIcons,localIcon,attribution:brands.size>0||enabled||!!cache.prepare('select 1 from icons where provider=1 limit 1').get()}
}
