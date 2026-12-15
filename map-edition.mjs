// Map-only derived indexes are tied to the source edition and exact reviewed evidence.
// A fresh catalog cannot inherit overrides for old postings.
import {DatabaseSync} from 'node:sqlite'
import {existsSync,readFileSync as read,statSync} from 'node:fs'
import {createHash} from 'node:crypto'
import {fileURLToPath} from 'node:url'
const data=fileURLToPath(new URL('./data/',import.meta.url))
const evidence=data+'prepared/location-evidence.json'
export const review=existsSync(evidence)?JSON.parse(read(evidence)):null
export const revision=createHash('sha256').update(JSON.stringify(review)).digest('hex').slice(0,12)
export const directory=data+'prepared/map-geo-'+revision
export function activeDirectory(){
  if(!existsSync(directory+'.json'))return null
  const {suffix}=JSON.parse(read(directory+'.json'))
  if(!/^-[A-Za-z0-9]{6}$/.test(suffix))throw Error('Invalid map edition')
  return directory+suffix
}
export const editions=data+'editions/'
// The pointer is the only mutable part of a promoted edition. Read current and
// previous together so rollback never mixes three SQLite files.
export function pointer(root=editions){
  const file=root+'active.json'
  if(!existsSync(file))return {current:'base',previous:null}
  const state=JSON.parse(read(file))
  for(const id of [state.current,state.previous]){
    if(id!=='base'&&!/^[a-f0-9]{24}$/.test(id))throw Error('Invalid map pointer')
  }
  return state
}
export const indexes=['catalog','cities','brands']
// Check the inexpensive release invariants on open. refresh-catalog.mjs does the
// full digest and relational checks before activation.
export function edition(id,root=editions){
  if(id==='base')return baseEdition()
  if(!/^[a-f0-9]{24}$/.test(id))throw Error('Invalid map revision')
  const dir=root+id+'/'
  const manifest=JSON.parse(read(dir+'manifest.json'))
  if(manifest.id!==id||manifest.schema!==1)throw Error('Unexpected map edition')
  const files={id,manifest,version:'r'+id,built:manifest.built,slugs:dir+'slugs.json'}
  if(createHash('sha256').update(read(files.slugs)).digest('hex')!==manifest.slugs)throw Error('Invalid city paths')
  for(const key of indexes){
    files[key]=dir+key+'.sqlite'
    if(statSync(files[key]).size!==manifest.files[key].bytes)throw Error('Incomplete map edition: '+key)
  }
  return files
}
// Support a checkout created before atomic editions, including the isolated
// contributor demo. Use reviewed geography only for its matching build.
function baseEdition(){
  if(!existsSync(data+'catalog.sqlite'))throw Error('No map catalog installed. Run npm run demo for a fictional local map or npm run test:public for offline checks.')
  const raw=new DatabaseSync(data+'catalog.sqlite',{readOnly:true})
  const meta=JSON.parse(raw.prepare('select json from metadata').get().json)
  raw.close()
  const active=review?.edition===meta.built&&activeDirectory()
  const dir=active?active+'/':data
  return {id:'base',built:meta.built,catalog:dir+'catalog.sqlite',cities:dir+'cities.sqlite',
    brands:data+'logos/'+Date.parse(meta.built)+'.sqlite',version:active?'geo'+revision:'geo1'}
}

// Resolve once, including the rowid-to-company bridge, even during a promotion.
let selected
export const mapEdition=()=>selected??=edition(process.env.MAP_EDITION??pointer().current)
