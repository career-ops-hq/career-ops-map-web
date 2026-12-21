// Preview reads files locally. Public builds have only indexes and time tables.
// Never fetch a mapping service or route a drive on behalf of a search.
import {readFileSync} from 'node:fs'
import {readFile} from 'node:fs/promises'
import {delimiter,join} from 'node:path'
import {coverageLookup} from './coverage.mjs'
import {address,worldIndex} from './world-grid.mjs'
import {gunzipSync} from 'node:zlib'
import terrainRenderer from './paint.js'
import {departureIndex} from './departures.mjs'
import {drivingIndex} from './driving-table.mjs'
import {drivingDatabase} from './driving-library.mjs'

import {readAtlas} from './release.mjs'
export {releaseSources} from './release.mjs'
export const atlas=process.env.MAP_SITE_ORIGIN?
  readAtlas(process.env.MAP_ATLAS_DIR,process.env.MAP_ATLAS_ORIGIN):null
const folder=atlas?.dir||process.env.MAP_CONTEXT_DIR
const manifest=folder&&join(folder,'index.json')
const globe=!atlas&&process.env.MAP_WORLD_DIR
let background
// Optional data must never be able to take the normal search down. A
// broken file disables just its own layer for this process.
function optional(file,parse,label){
  if(!file)return null
  try{
    const data=file.endsWith('.drive')?readFileSync(file):JSON.parse(readFileSync(file,'utf8'))
    return parse(data,file)
  }catch{
    console.warn('Skipping unavailable '+label+' in the map preview')
    return null
  }
}
export const urbanEdition=optional(manifest,edition=>{
  if(!Array.isArray(edition.countries)||!edition.grids||
     !/^\/map-urban\/[a-f0-9]{8,64}\/$/.test(edition.path)||
     Object.values(edition.versions||{}).some(v=>typeof v!=='string'||!/^\/map-urban\/[a-f0-9]{8,64}\/$/.test(v)))throw Error('Invalid map index')
  const area={...edition,contains:coverageLookup(edition.grids)}
  if(atlas)area.world=atlas.world
  if(globe)try{
    background=worldIndex(globe,readFileSync(manifest))
    area.world=background.path
  }catch{
    console.warn('Using the regional map without its optional global extension')
  }
  return area
},'urban layer')

// A prepared table can be read without allocating an object for every
// origin-destination link. Small JSON pilots use the same validated format.
export {drivingIndex}
export {coverageManifest} from './coverage.mjs'

// Each regional build owns a different set of origins. Border towns can
// appear as destinations in several files. Resolve ownership only at
// startup. An ambiguous origin must never silently use the last file.
export function drivingLibrary(tables){
  const regions=new Map(),dates=new Set(),origins=new Map()
  for(const table of tables){
    if(!table?.origins.length)continue
    dates.add(table.asOf)
    if(!regions.has(table.country))regions.set(table.country,new Map())
    const area=regions.get(table.country)
    for(const id of table.origins){
      area.set(id,area.has(id)?null:table)
    }
  }
  const files=new Map()
  for(const [country,area] of regions){
    for(const [id,table] of area){
      if(!table){area.delete(id);continue}
      const path=table.paths?.get(id)
      if(path)files.set(path.key,path.file)
      if(path?.more)files.set(path.more.key,path.more.file)
    }
    if(area.size)origins.set(country,area.size)
  }
  if(!origins.size)return null
  function from(source,lookup){
    return source&&regions.get(source.country)?.get(source.id)?.from(source,lookup)
  }
  const route=source=>source&&regions.get(source.country)?.get(source.id)?.route(source)
  return {countries:[...origins.keys()].sort(),asOf:[...dates].sort().join(', '),from,route,files}
}
function openDrives(paths){
  if(!urbanEdition||!paths)return null
  const files=paths.split(delimiter).filter(Boolean)
  if(files.length===1&&files[0].endsWith('.sqlite')){
    try{return drivingDatabase(files[0])}
    catch{
      console.warn('Skipping unavailable driving database in the map preview')
      return null
    }
  }
  return drivingLibrary([...new Set(files)].map(file=>optional(file,drivingIndex,'driving data')))
}
export const drives=openDrives(atlas?atlas.drive:process.env.MAP_DRIVE_TIMES)
// A supplemental origin never owns a catalog city's network. Separate
// namespaces let a new edition promote a town without a routing conflict.
export const extraDrives=drives&&openDrives(atlas?atlas.extra:process.env.MAP_ORIGIN_DRIVES)
if(atlas&&(!urbanEdition||!drives||(atlas.extra&&!extraDrives)||
  drives.files.size+(extraDrives?.files.size||0)!==atlas.counts.networks))
  throw Error('Incomplete atlas release')
export const drivingFor=place=>place?.originOnly?extraDrives:drives
export function loadDepartures(cities,version,{primaryVersion}={}){
  const menuFile=atlas?atlas.menu:process.env.MAP_COMMUTE_MENU
  const result=drives&&optional(menuFile,
    menu=>departureIndex(menu,{cities,version,primaryVersion,drives,extra:extraDrives}),'commute menu')
  if(atlas?.menu&&!result)throw Error('Departure menu does not match the catalog')
  return result
}

// One compressed set per origin. Larger regions may also have an optional
// supplement for drives over an hour, requested only on inspection.
// Only files that survived the edition and ownership checks are addressable.
export async function serveRoutes(req,res,pathname){
  const key=/^\/map-roads\/([a-f0-9]{24})$/.exec(pathname)?.[1]
  const file=key&&(drives?.files.get(key)||extraDrives?.files.get(key))
  if(!file){res.writeHead(404);res.end();return}
  // The same endpoint serves the legacy JSON bytes and compact RTE1.
  return compressed(req,res,file,'application/octet-stream')
}

const {block,tileRoot,surface}=terrainRenderer()
function worldCell(key){
  if(!background||!/^(?:[7-9]|10)(?:-(?:0|[1-9]\d{0,3})){2}$/.test(key))return
  const [z,x,y]=key.split('-').map(Number)
  if(x>=2**z||y>=2**z)return
  return background.grid[address(z,x,y)]
}

// The local poster renderer reads the same data without a round trip
// to the web server. A flat square has no file in the extension.
export async function readTile(key){
  const kind=worldCell(key)
  if(kind===2||kind===4)return surface(kind===2?6:7)
  const file=kind===0?join(globe,key):tileFile(key)
  if(!file)throw Error('Missing local tile')
  return gunzipSync(await readFile(file),{maxOutputLength:131072})
}
export function tileFile(key,root){
  if(!urbanEdition)return
  const match=/^(?:([qhv])-)?((?:[7-9]|10)-(?:0|[1-9]\d{0,3})-(?:0|[1-9]\d{0,3}))$/.exec(key)
  if(!match)return
  const [,kind,cell]=match
  if(kind&&urbanEdition.blocks!==1)return
  if(root&&tileRoot(urbanEdition.path,urbanEdition.versions,cell)!==root)return
  const keys=kind?block(kind,cell)?.keys:[cell]
  if(keys?.every(k=>urbanEdition.contains(...k.split('-').map(Number))))return join(folder,key)
}

// Mirror the static host for a private preview. No request parameter can
// choose a filename outside the published tile index.
export async function serveUrban(req,res,pathname){
  const match=/^(\/map-urban\/[a-f0-9]{8,64}\/)([^/]+)$/.exec(pathname)
  if(background&&match?.[1]===background.path){
    const key=match[2]
    if(/^g-(?:[0-9]|1[0-5])-(?:[0-9]|1[0-5])-coverage\.json$/.test(key))
      return compressed(req,res,join(globe,key),'application/json')
    if(worldCell(key)===0)return compressed(req,res,join(globe,key),'application/octet-stream')
    res.writeHead(404);res.end();return
  }
  const file=match&&tileFile(match[2],match[1])
  if(!file){res.writeHead(404);res.end();return}
  return compressed(req,res,file,'application/octet-stream')
}
async function compressed(req,res,file,contentType){
  const bytes=await readFile(file).catch(()=>null)
  if(!bytes){res.writeHead(404);res.end();return}
  res.writeHead(200,{'Content-Type':contentType,'Content-Encoding':'gzip',
    'Content-Length':bytes.length,'X-Content-Type-Options':'nosniff','Cache-Control':'private, max-age=604800, immutable'})
  res.end(req.method==='HEAD'?undefined:bytes)
}
