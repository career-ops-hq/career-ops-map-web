// Stage exactly one immutable edition and the release UI in a fresh private
// directory. This command never talks to Vercel, GitHub or a logo provider.
// Always run it from the repository root with the prepared bundle selected.
import {createHash} from 'node:crypto'
import {execFileSync} from 'node:child_process'
import {chmodSync,copyFileSync,createReadStream,existsSync,lstatSync,mkdirSync,mkdtempSync,
  readFileSync as read,readdirSync,utimesSync,writeFileSync as write} from 'node:fs'
import {tmpdir} from 'node:os'
import {dirname,join,relative} from 'node:path'
import {mapEdition} from '../../map-edition.mjs'
import {loadSite} from '../../map-bundle.mjs'
import {site,api,terrainLab,atlas} from '../../site.mjs'
import {containerOptions,publicPath} from '../../single-origin.mjs'
import assert from 'node:assert/strict'

const {id,manifest}=mapEdition()
assert(manifest&&process.env.MAP_EDITION===id,'Pin a promoted MAP_EDITION')
containerOptions({site,api,env:{...process.env,MAP_PUBLIC_CONTAINER:'1'},argv:['--public-container']})
assert(/^https:\/\/[a-z0-9.-]+$/.test(site),'Use a plain production hostname')
const release=loadSite() // refuse different client sources, editions or origin policies
for(const key of release.assets.keys())assert(publicPath(key),key)

const scratch=mkdtempSync(join(tmpdir(),'map-container-'))
assert(relative(process.cwd(),scratch).startsWith('..'),'Keep upload files outside the repository')
const stage=join(scratch,'upload'),payload=join(scratch,'payload'),parts=join(stage,'parts')
mkdirSync(parts,{recursive:true})
async function hash(path){
  const sum=createHash('sha256')
  for await(const chunk of createReadStream(path))sum.update(chunk)
  return sum.digest('hex')
}
const payloadFiles=[]
function copy(root,file,source=file){
  const path=join(root,file)
  assert(lstatSync(source).isFile(),source)
  mkdirSync(dirname(path),{recursive:true})
  copyFileSync(source,path)
  if(root===payload){
    // Only the fresh copies are normalized. Otherwise every tar member
    // embeds today's staging time, invalidating otherwise identical parts.
    chmodSync(path,0o644)
    utimesSync(path,0,0)
    payloadFiles.push(file)
  }
  return path
}

// No tests, local scripts, credentials, cost reports, caches or prior editions.
const modules=`artifacts brand-palette cache catalog companies company-community entity-filters entity-index filters locations
community-assets community-delta community-examples community-release community-origin intake/depot logos lru map-bundle map-cache map-edition map-experience map-insights media role-fields orbit-deck orbit-icons origin-metrics project-stars
poster-service poster-worker preview-address recommendations search-columns search-demand search-geography search-parts search-ranking search-request
search-results search-service search-summary search-worker server sharing site single-origin snapshot`
const sources=['package.json','package-lock.json','public/index.html','public/flags.png','public/flags.webp',
  'public/flags-LICENSE.txt',
  'experiments/story/agents/LICENSE',...modules.split(/\s+/).map(key=>key+'.mjs')]
// Media and portraits are private release inputs. A deployment without
// them should behave exactly like the source checkout.
const audio=['public/audio/map-ambient-loop.webm','public/audio/map-ambient-loop.m4a']
if(audio.every(existsSync))sources.push(...audio)
for(const dir of ['public','public/fonts','experiments/story','experiments/story/people','experiments/story/agents','experiments/entities']){
  if(dir==='experiments/story/people'&&!existsSync(dir))continue
  for(const name of readdirSync(dir).sort()){
    if(!/^[a-zA-Z0-9_-]+\.(js|css|svg|txt|woff2|jpg|png)$/.test(name)&&name!=='index.json')continue
    if(name!=='company-data.js')sources.push(dir+'/'+name)
  }
}
if(atlas){
  sources.push(...terrainLab.releaseSources)
  for(const name of atlas.files)copy(payload,'data/atlas/'+name,join(atlas.dir,name))
}
for(const file of new Set(sources))copy(join(stage,'app'),file)
const edition='data/editions/'+id+'/'
for(const file of ['data/LICENSE','data/countries.csv','data/places.mjs','data/geo/regions.txt',
  'data/geo/world.geojson','data/geo/subdivisions.json','data/prepared/rechecks.json',edition+'manifest.json']){
  if(file.endsWith('rechecks.json')&&!existsSync(file))continue
  copy(payload,file)
}
for(const key of ['catalog','cities','brands','slugs']){
  const file=edition+key+(key==='slugs'?'.json':'.sqlite')
  const path=copy(payload,file)
  assert.equal(await hash(path),key==='slugs'?manifest.slugs:manifest.files[key].sha256,file)
}
copy(payload,'map-bundle.sqlite',process.env.MAP_BUNDLE_FILE)

// Preserve copy order, with the frequently changing UI bundle last. Passing
// individual files also excludes directory timestamps and incidental files.
// Compression is local. The remote builder only verifies and extracts.
execFileSync('/bin/bash',['-o','pipefail','-c',
  'dir=$1; shift; tar --format=ustar --no-xattrs -cf - "$@" | zstd -q -T4 -10 -c | split -b 90m - "$dir/data.tar.zst."',
  'pack',parts,...payloadFiles],
  {cwd:payload,env:{PATH:process.env.PATH,COPYFILE_DISABLE:'1'}})
const sums=[],partHashes=new Map()
for(const part of readdirSync(parts).sort()){
  const digest=await hash(join(parts,part))
  partHashes.set(join('parts',part),digest)
  sums.push(digest+'  '+part)
}
assert(sums.length)
write(join(parts,'SHA256SUMS'),sums.join('\n')+'\n')
write(join(stage,'Dockerfile.vercel'),read(new URL('./Dockerfile.vercel',import.meta.url),'utf8')
  .replace('__EDITION__',id).replaceAll('__SITE__',site)
  .replace('# __ATLAS__',atlas?'ENV MAP_ATLAS_DIR=/srv/app/data/atlas MAP_ATLAS_ORIGIN='+atlas.origin:''))
write(join(stage,'.vercelignore'),'app/node_modules\napp/data\n')
// Compare this identifier locally before submitting another paid build.
const tree=createHash('sha256')
let bytes=0
for(const name of readdirSync(stage,{recursive:true}).sort()){
  const path=join(stage,name),entry=lstatSync(path)
  if(!entry.isFile())continue
  bytes+=entry.size
  tree.update(name).update('\0').update(partHashes.get(name)??await hash(path))
}
assert(bytes<=990_000_000,'Map upload exceeds the deployment budget')
console.log(JSON.stringify({stage,edition:id,site,atlas:atlas?.url,parts:sums.length,postings:manifest.listed,bytes,sha256:tree.digest('hex')}))
