// A worker belongs to a single immutable release. Reuse its fonts, land
// geometry and drawing context across requests. Never fetch external assets.
import {parentPort} from 'node:worker_threads'
import {loadImage} from '@napi-rs/canvas'
import {renderImage} from './sharing.mjs'

let hasLand=false
parentPort.on('message',async job=>{
  if(!job)return parentPort.close()
  try{
    const {data,filters,format,branding,rings}=job
    if(branding)branding.logo=await loadImage(Buffer.from(branding.logo))
    const bytes=await renderImage(data,filters,format,()=>JSON.parse(Buffer.from(rings)),branding)
    if(rings)hasLand=true
    // The encoder owns its native buffer. Transfer an exact-size copy.
    const png=Uint8Array.from(bytes)
    parentPort.postMessage({bytes:png,hasLand},[png.buffer])
  }catch{
    parentPort.postMessage({hasLand})
  }
})
