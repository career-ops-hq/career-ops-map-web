// The inbox binds a lead to the directory and the serving edition at the
// time it entered the worker. A deployment can queue a batch without guessing
// this string or opening a port. A later promotion rechecks the actual cards.
import {existsSync,readFileSync} from 'node:fs'
import {join} from 'node:path'
import {edition,joinEdition} from '../map-edition.mjs'
import {openDirectory} from './registry.mjs'

export function queueVersion(digest,version){
  return digest+'-'+version+'-profiles-v1'
}

export function importEdition(dir,id){
  if(!dir||!id||!/^[a-f0-9]{24}$/.test(id))throw Error('Missing intake edition')
  const primary=edition(id)
  const file=join(dir,'trial.json')
  const current=existsSync(file)?JSON.parse(readFileSync(file)):{id,base:id}
  if(current.base!==id||primary.manifest?.intake)throw Error('Check active intake edition')
  const selected=current.id===id?primary:
    joinEdition(primary,edition(current.id,join(dir,'editions')+'/'))
  const sources=openDirectory(join(dir,'sources.sqlite'))
  try{
    if(sources.digest!==primary.manifest.hash)throw Error('Check the prepared directory')
    return queueVersion(sources.digest,Date.parse(primary.built).toString(36)+'-'+selected.version)
  }finally{sources.close()}
}
