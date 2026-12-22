// Read-only additions to a prepared origin. Only data and content-addressed
// artwork change. The original bundle remains the source of approved profiles,
// the soundtrack, styles and application code.
import {digest} from './artifacts.mjs'
import {restoreFiles} from './community-delta.mjs'

// A reviewed company's listings cannot change on a new employer admission.
// Reconstruct only its new snapshot metadata, lazily on the serving replica.
// The publisher checks the bytes against a normal build for each alias.
export function reversion(bytes,meta){
  const entry=JSON.parse(Buffer.from(bytes))
  entry.profile.version=meta.version
  entry.data.meta=meta
  return Buffer.from(JSON.stringify(entry).replaceAll('<','\\u003c'))
}

export function checkAsset(path,bytes){
  if(typeof path!=='string'||!/^\/map-assets\/[a-f0-9]{24}-[a-zA-Z0-9_-]+\.(?:json|webp|png|js)$/.test(path)||
     path.endsWith('.js')&&!path.endsWith('-openings.js')||
     !path.startsWith('/map-assets/'+digest(bytes)+'-'))throw Error('Invalid community asset')
  return bytes
}

// Attach additions to the same asset API used by a prebuilt production
// bundle. Existing paths are immutable. Private filenames are never assets.
export function extendAssets({ui,info,meta,assets,logos}){
  if(ui.version!==meta.version||ui.build!==info.key||ui.files.length>25000||
     ui.profiles.length!==info.index.length||!ui.companies.length||
     ui.companies.length!==ui.icons.length)throw Error('Incomplete community presentation')
  const extra=new Map(),aliases=new Map()
  const valid=path=>typeof path==='string'&&/^\/map-assets\/[a-f0-9]{24}-company\.json$/.test(path)
  for(const [path,value] of restoreFiles(ui.files,assets)){
    if(extra.has(path)||assets.has(path))throw Error('Duplicate community asset')
    extra.set(path,checkAsset(path,Buffer.from(value,'base64')))
  }
  if(ui.community!==undefined&&(!/^\/map-assets\/[a-f0-9]{24}-community\.json$/.test(ui.community)||!extra.has(ui.community)))
    throw Error('Missing published employer dictionary')
  const index=info.index.map((row,i)=>{
    const file=ui.profiles[i]
    if(!valid(file)||!valid(row.file)||!assets.has(row.file)||assets.has(file)||extra.has(file)||aliases.has(file))
      throw Error('Invalid reviewed profile alias')
    aliases.set(file,row.file)
    return {...row,file}
  })
  const paths=new Set([...assets.keys(),...aliases.keys(),...extra.keys()])
  const merged={...assets,size:paths.size,keys:()=>paths.keys(),has:p=>paths.has(p),
    get(path){
      if(extra.has(path))return extra.get(path)
      const original=aliases.get(path)
      if(original)return checkAsset(path,reversion(assets.get(original),meta))
      return assets.get(path)
    },
    *[Symbol.iterator](){for(const path of paths)yield [path,this.get(path)]}
  }
  const slugs=new Set(index.map(r=>r.slug))
  for(const row of ui.companies){
    if(!row.community||row.seo!==false||slugs.has(row.slug)||!valid(row.file)||!extra.has(row.file)||
       !paths.has(row.logo))throw Error('Invalid community profile')
    slugs.add(row.slug)
    index.push(row)
  }
  for(const [key,card] of ui.icons){
    if(!/^board:[a-f0-9]{64}$/.test(key)||logos.addedIcons.has(key)||!card.community||
       !paths.has(card.logo)||card.brand?.mark&&!paths.has(card.brand.mark))throw Error('Invalid community brand')
    logos.addedIcons.set(key,card)
  }
  for(const file of [ui.companyIndex,ui.entityIndex,ui.templates.cover,...Object.values(ui.hints)]){
    if(!paths.has(file))throw Error('Missing community resource')
  }
  index.sort((a,b)=>a.name.localeCompare(b.name,'en'))
  return {assets:merged,index}
}
