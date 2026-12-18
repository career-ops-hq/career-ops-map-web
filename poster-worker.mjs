// A worker belongs to a single immutable release. Reuse its fonts, land
// geometry and drawing context across requests. Never fetch external assets.
import {parentPort} from 'node:worker_threads'
import {loadImage} from '@napi-rs/canvas'
import {renderImage} from './sharing.mjs'

// A detailed city poster can finish without reading the world geometry.
// Keep the transferred bytes until the first ordinary country poster
// has projected them. The renderer then owns the cached projection.
let hasLand=false,pendingLand
parentPort.on('message',async job=>{
  if(!job)return parentPort.close()
  try{
    const {data,filters,format,branding,rings}=job
    if(branding)branding.logo=await loadImage(Buffer.from(branding.logo))
    if(rings)pendingLand=rings
    let projected=false
    const bytes=await renderImage(data,filters,format,()=>{
      projected=true
      return JSON.parse(Buffer.from(pendingLand))
    },branding)
    if(projected)pendingLand=undefined
    if(rings)hasLand=true
    // The encoder owns its native buffer. Transfer an exact-size copy.
    const png=Uint8Array.from(bytes)
    parentPort.postMessage({bytes:png,hasLand},[png.buffer])
  }catch{
    parentPort.postMessage({hasLand})
  }
})
