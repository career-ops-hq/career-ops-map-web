// An explicit public switch. The regional preview variables cannot publish
// anything. Deployment and runtime use the same allowlists and fingerprints.
import {join} from 'node:path'
import {lstatSync,readFileSync as read} from 'node:fs'
import {sha} from './world-grid.mjs'
import assert from 'node:assert/strict'

export const releaseSources=[
  'release.mjs','files.mjs','world-grid.mjs','coverage.mjs','driving-library.mjs',
  'driving-table.mjs','departures.mjs','origin-index.mjs','routes.mjs',
  'archive.js','control.js','explore.js','paint.js','references.js','travel.js',
  'layer.css','explore.css','credits.html','driving.html'
].map(file=>'experiments/terrain/'+file)

export function readAtlas(dir,origin){
  assert(dir&&origin,'Set MAP_ATLAS_DIR and MAP_ATLAS_ORIGIN together')
  // Only a build setting may become a CSP source, a worker URL or an ENV
  // instruction. Reject ports, userinfo, wildcard hosts and path components.
  assert(/^https:\/\/[a-z0-9][a-z0-9.-]*\.[a-z]+$/.test(origin)&&
    !origin.includes('..')&&new URL(origin).origin===origin,'Expected an HTTPS static origin')
  const file=key=>join(dir,key)
  const manifest=read(file('atlas.json'))
  const {format,release,world,hashes,counts,countries,dates}=JSON.parse(manifest)
  assert(format===1&&/^[a-f0-9]{24}$/.test(release)&&/^\/map-urban\/[a-f0-9]{16}\/$/.test(world))
  const names=['index.json','world.json','times.sqlite']
  if(hashes['menu.json'])names.push('menu.json','extra.drive')
  assert.deepEqual(Object.keys(hashes).sort(),[...names].sort(),'Unexpected private atlas files')
  for(const name of names){
    const src=file(name)
    assert(lstatSync(src).isFile()&&sha(read(src))===hashes[name],'Atlas digest mismatch for '+name)
  }
  const global=JSON.parse(read(file('world.json')))
  assert(global.format===1&&global.path===world&&global.base===hashes['index.json'],'Mixed world and regional grids')
  assert(counts.cells>0&&counts.sheets===256&&counts.networks>0&&counts.estimates>0&&countries.length&&dates.length)
  return {dir,origin,url:origin+'/'+release+'/',files:['atlas.json',...names],world,
    digest:sha(manifest),counts,countries,dates,drive:file('times.sqlite'),
    menu:hashes['menu.json']?file('menu.json'):undefined,
    extra:hashes['extra.drive']?file('extra.drive'):undefined}
}
