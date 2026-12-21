// Wire format between the private publisher and read-only search replicas.
// The store is transport. Only the publisher has the Ed25519 signing key.
// An envelope pins a closed base, a deployable app build and an environment.
// Verify it before decompressing untrusted bytes or opening any SQLite file.
import {createHash,createPublicKey,verify} from 'node:crypto'
import {brotliDecompressSync} from 'node:zlib'
import {mkdirSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {edition,joinEdition} from './map-edition.mjs'
import {createDepot} from './intake/depot.mjs'

export const checksum=bytes=>createHash('sha256').update(bytes).digest('hex')
const hex=(s,n)=>typeof s==='string'&&s.length===n&&/^[a-f0-9]+$/.test(s)
const max=32*1024*1024
export const unpackedLimit=96*1024*1024
export const parts=['manifest.json','catalog.sqlite','cities.sqlite','brands.sqlite','slugs.json']
const positive=n=>Number.isSafeInteger(n)&&n>0
const reject=()=>{throw Error('Unexpected community release')}

// Startup prioritizes the pinned catalog. Once a reader can serve it,
// give upgrades a longer deadline. A private publisher must also prove
// it can read the pointer and the artifact inside that second budget.
export function transferSignal(parent,cold=false){
  const limit=AbortSignal.timeout(cold?4500:15000)
  return parent?AbortSignal.any([parent,limit]):limit
}

export function namespace({channel,base,build}){
  if(!['local','preview','production'].includes(channel)||!hex(base,24)||!hex(build,64))reject()
  return checksum(JSON.stringify(['community-v1',channel,base,build])).slice(0,24)
}

// Operators must opt into a dedicated store. Never fall back to the site's
// company inbox, usage storage or the SDK's default credential.
export function releaseStore(env){
  const token=env.MAP_COMMUNITY_TOKEN,directory=env.MAP_COMMUNITY_DIR
  if(token&&[env.BLOB_READ_WRITE_TOKEN,env.MAP_INTAKE_SOURCE_TOKEN,env.MAP_DEMAND_BLOB_TOKEN].includes(token))
    throw Error('A dedicated release store is required')
  if((env.MAP_COMMUNITY_CHANNEL==='local')!==!!directory||directory&&(env.VERCEL||env.AWS_LAMBDA_FUNCTION_NAME))
    throw Error('Only local rehearsals can use a directory')
  return createDepot({token,directory})
}

export function releaseKey(spki){
  if(typeof spki!=='string'||spki.length>256)reject()
  const key=createPublicKey({key:Buffer.from(spki,'base64'),type:'spki',format:'der'})
  if(key.asymmetricKeyType!=='ed25519')reject()
  return key
}

export function readHead(bytes,context,key){
  const {body,signature}=JSON.parse(bytes)
  if(typeof body!=='string'||typeof signature!=='string'||key.asymmetricKeyType!=='ed25519'||
     !verify(null,Buffer.from(body),key,Buffer.from(signature,'base64')))reject()
  const h=JSON.parse(body)
  if(h.format!==1||h.namespace!==namespace(context)||h.base!==context.base||h.build!==context.build||
     !hex(h.id,24)||h.id===h.base||!hex(h.digest,64)||!positive(h.sequence)||!positive(h.size)||
     h.size>max||!positive(h.listed)||!positive(h.sources))reject()
  return h
}

export async function inspectHead({store,context,key,signal,previous}){
  const row=await store.latest(namespace(context),{signal})
  if(!row){
    if(previous)reject()
    return null
  }
  const head=readHead(row.bytes,context,key)
  if(previous&&(head.sequence<previous.sequence||
    head.sequence===previous.sequence&&head.digest!==previous.digest))reject()
  return {head,etag:row.etag}
}

// Paths are fixed by the reader. A malicious filename in an archive can
// never escape its private temporary directory. No tar, symlinks or URLs.
export function unpack(bytes,head,primary,root){
  if(head.base!==primary.id||bytes.length!==head.size||checksum(bytes)!==head.digest)reject()
  const raw=brotliDecompressSync(bytes,{maxOutputLength:unpackedLimit})
  const {files,ui,history,links}=JSON.parse(raw)
  if(!files||!ui||ui.build!==head.build||ui.version!==Date.parse(primary.built).toString(36)+'-r'+head.id||
     !Array.isArray(history)||Object.keys(files).length!==parts.length)reject()
  const dir=join(root,head.id)
  mkdirSync(dir,{mode:0o700})
  for(const name of parts){
    if(typeof files[name]!=='string')reject()
    writeFileSync(join(dir,name),Buffer.from(files[name],'base64'),{flag:'wx',mode:0o600})
  }
  const part=edition(head.id,root+'/')
  const joined=joinEdition(primary,part)
  if(joined.manifest.listed!==head.listed||joined.manifest.intake.sources.length!==head.sources)reject()
  for(const key of ['catalog','cities','brands']){
    if(checksum(Buffer.from(files[key+'.sqlite'],'base64'))!==part.manifest.files[key].sha256)reject()
  }
  return {primary,part,root,ui,history,...(links?{links}:{})}
}
