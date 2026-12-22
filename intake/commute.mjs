// Only the private supervisor selects a menu. The worker's loadDepartures
// checks the selected file against the joined catalog and both road tables.
import {lstatSync,readFileSync} from 'node:fs'
import {dirname,join} from 'node:path'
import {atomic} from '../artifacts.mjs'

const menuFile=part=>join(dirname(part.slugs),'menu.json')
const versionOf=part=>Date.parse(part.built).toString(36)+'-'+part.version

export function previewMenu(configured,part){
  if(!configured)return
  const file=menuFile(part)
  // Consolidation seals the additions without building a private menu.
  // Only absence permits inheritance. Never search older siblings or hide
  // a damaged private file by reading a different edition in its place.
  const entry=lstatSync(file,{throwIfNoEntry:false})
  if(!entry)return configured
  if(!entry.isFile())throw Error('Invalid private commute menu')
  return file
}

export function reuseMenu({base,next,version,file,names}){
  // An optional menu rejected on startup must not block the next intake
  // just because its file is missing or truncated. Request a fresh build.
  let menu
  try{menu=JSON.parse(readFileSync(file))}
  catch(error){
    if(error.code==='ENOENT'||error instanceof SyntaxError)return false
    throw error
  }
  if(menu?.schema!==1||!Array.isArray(menu.origins)||!Array.isArray(menu.commute))return false
  const inherited=base.primary&&menu.version===versionOf(base.primary)
  if(!inherited&&menu.version!==version)return false
  // A rebuild without the optional names list would drop every departure.
  // The closed edition may also be active directly after full absorption.
  if(!names&&menu.origins.length&&(inherited||!base.supplement))return true
  const before=base.supplement?readFileSync(base.supplement.slugs,'utf8'):'[]'
  if(before!==readFileSync(next.slugs,'utf8'))return false
  // Only a menu for the current edition covers all its supplemental cities.
  if(!inherited)atomic(menuFile(next),JSON.stringify({...menu,version:versionOf(next)}))
  return true
}
