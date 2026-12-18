// Local export only. Run from the repository root with exactly the same pinned
// bundle as the public container. Never stage a workspace or database as static.
import {mkdirSync,mkdtempSync,writeFileSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join,relative} from 'node:path'
import assert from 'node:assert/strict'
import {digest} from '../../artifacts.mjs'
import {loadSite} from '../../map-bundle.mjs'
import {site,api,policy,immutable,publicPage} from '../../site.mjs'
import {meta} from '../../catalog.mjs'
import {companyDocuments,containerOptions} from '../../single-origin.mjs'
import {assetPattern,companyPattern,staticConfig} from './delivery.mjs'

const [origin]=process.argv.slice(2)
containerOptions({site,api,argv:['--public-container']})
const config=staticConfig(origin,{site,policy,immutable,publicPage,version:meta.version})
const bundle=loadSite()
const company=companyDocuments(bundle,site)
const root=mkdtempSync(join(tmpdir(),'map-public-'))
const out=join(root,'.vercel','output'),files=join(out,'static')
let assets=0,pages=0,bytes=0

function publish(path,body){
  // The allowlist rejects directory separators in a name, query strings,
  // user input and private bundle tables, including the search projection.
  assert(assetPattern.test(path)||companyPattern.test(path))
  writeFileSync(join(files,path),body,{flag:'wx'})
  bytes+=body.length
}
try{
  assert(relative(process.cwd(),root).startsWith('..'),'Keep public output outside the checkout')
  mkdirSync(join(files,'map-assets'),{recursive:true})
  mkdirSync(join(files,'map/company'),{recursive:true})
  for(const path of bundle.assets.keys()){
    // The container verifies If-Range and supports partial playback.
    if(/\.(?:m4a|webm)$/.test(path))continue
    assert(assetPattern.test(path),'Unexpected asset name '+path)
    const data=bundle.assets.get(path)
    assert.equal(digest(data),path.slice('/map-assets/'.length,'/map-assets/'.length+24),path)
    publish(path,data)
    assets++
  }
  for(const entry of bundle.companies.index){
    if(!entry.seo)continue
    const path='/map/company/'+entry.slug
    assert.equal(entry.path,path)
    assert(companyPattern.test(path)&&!bundle.companies.redirects.has(entry.slug),path)
    const doc=company(entry.slug)
    assert(doc.index&&doc.bytes.includes('href="'+site+path+'"')&&doc.bytes.includes('content="index,follow"'),path)
    publish(path,doc.bytes)
    config.overrides[path.slice(1)]={contentType:'text/html; charset=utf-8'}
    pages++
  }
  // Leave room for the deployment manifest. A hard failure is safer than
  // silently shipping only part of an edition or breaking legacy tabs.
  const manifest=JSON.stringify(config)
  bytes+=Buffer.byteLength(manifest)
  assert(assets+pages+1<=14900&&bytes<=990_000_000,'Static output exceeds the deployment budget')
  writeFileSync(join(out,'config.json'),manifest,{flag:'wx'})
  console.log(JSON.stringify({root,version:meta.version,assets,pages,bytes}))
}catch(error){
  rmSync(root,{recursive:true,force:true})
  throw error
}
