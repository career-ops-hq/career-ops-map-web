// Manual private publication. Consume only an already admitted, complete
// edition with its independently verified registry handoff. This command
// never fetches a board, purchases logos or advances another consumer's cursor.
import {openBoardPolicy} from './registry-snapshot.mjs'
import {withRetention} from './retained.mjs'
import {createPrivateKey,createPublicKey,sign} from 'node:crypto'
import {execFile} from 'node:child_process'
import {fileURLToPath} from 'node:url'
import {promisify} from 'node:util'
import {DatabaseSync} from 'node:sqlite'
import {copyFileSync,mkdtempSync,readFileSync,writeFileSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join,resolve} from 'node:path'
import {brotliCompressSync,constants} from 'node:zlib'
import {isDeepStrictEqual} from 'node:util'
import {activeDelivery} from './consolidate.mjs'
import {publicBoards} from './public-boards.mjs'
import {assertProductionIntake} from './import-leads.mjs'
import {refreshHistory} from './refresh-history.mjs'
import {recheckPolicy} from './consumer.mjs'
import {checkAsset,reversion} from '../community-assets.mjs'
import {exampleReader,packExamples,restoreExamples} from '../community-examples.mjs'
import {packFiles,restoreFiles} from '../community-delta.mjs'
import {checksum,inspectHead,namespace,readHead,releaseStore,transferSignal,unpack,unpackedLimit} from '../community-release.mjs'
import {edition,communityHistory,pinCommunity} from '../map-edition.mjs'

// Handoff cards and auxiliary tasks are useful to the MCP but unnecessary
// for serving searches. Drop them from a private copy with page scrubbing.
// Do not VACUUM: the search schema relies on unaliased global SQLite rowids.
export function searchFiles(part){
  const dir=mkdtempSync(join(tmpdir(),'map-publish-'))
  try{
    const path=join(dir,'catalog.sqlite')
    copyFileSync(part.catalog,path)
    const db=new DatabaseSync(path)
    try{
      db.exec('PRAGMA secure_delete=ON; DROP TABLE intake_cards')
      if(db.prepare('pragma quick_check').get().quick_check!=='ok')throw Error('Incomplete release catalog')
    }finally{db.close()}
    const catalog=readFileSync(path)
    const manifest=structuredClone(part.manifest)
    manifest.files.catalog={bytes:catalog.length,sha256:checksum(catalog)}
    const files={'manifest.json':Buffer.from(JSON.stringify(manifest)),'catalog.sqlite':catalog,
      'cities.sqlite':readFileSync(part.cities),'brands.sqlite':readFileSync(part.brands),'slugs.json':readFileSync(part.slugs)}
    return Object.fromEntries(Object.entries(files).map(([name,value])=>[name,value.toString('base64')]))
  }finally{rmSync(dir,{force:true,recursive:true})}
}

async function presentation({directory,selected,db,info,readings}){
  // Selection is complete before importing any module that opens the catalog.
  const [{meta,installSupplementColumns,cityDB},{fingerprint},{prepareSite},{publicPresentation}]=await Promise.all([
    import('../catalog.mjs'),import('../map-bundle.mjs'),import('../site.mjs'),import('./presentation.mjs')
  ])
  const baseVersion=Date.parse(selected.primary.built).toString(36)+'-'+selected.primary.version
  if(info.version!==baseVersion||info.key!==fingerprint({},baseVersion))
    throw Error('Prepare the closed bundle with the same code, edition, atlas and origins first')
  installSupplementColumns(db.prepare('select payload from search_index').get().payload)
  const {assets,companies,logos,templates,initial,popular,revision,hints,css,land,directoryJS,entityIndex}=
    prepareSite(publicPresentation({db,info,selected,directory}))
  const existing=new Set(db.prepare('select path from resources').all().map(row=>row.path))
  const lookup=db.prepare('select bytes from resources where path=?')
  // Only metadata changes on the closed profiles. Do not copy thousands
  // of biographies, pictures and first pages on every new contribution.
  const bySlug=new Map(companies.index.map(row=>[row.slug,row]))
  const profiles=info.index.map(row=>{
    const current=bySlug.get(row.slug)
    if(current?.id!==row.id||!assets.get(current.file)?.equals(reversion(lookup.get(row.file).bytes,meta)))
      throw Error('A community addition changed a reviewed employer')
    assets.delete(current.file)
    return current.file
  })
  const files=[]
  for(const [path,bytes] of assets){
    if(existing.has(path))continue
    files.push([path,checkAsset(path,bytes).toString('base64')])
  }
  const additions=companies.index.filter(row=>row.community)
  if(additions.length!==selected.manifest.intake.sources.length||additions.length!==logos.addedIcons.size)
    throw Error('Community directory mismatch')
  const boardIndex=publicBoards({version:meta.version,sources:selected.manifest.intake.sources,readings,profiles:additions})
  files.push([boardIndex.path,boardIndex.bytes.toString('base64')])
  files.sort(([a],[b])=>a<b?-1:a>b?1:0)
  // The reader can reconstruct the geography from its existing examples.
  // Check byte equality before trusting the compact representation.
  const read=exampleReader(db,info)
  const lists={cityOrder:cityDB.dictionary().map(p=>p.id),popular}
  const packed=packExamples(lists,info.cityOrder,read)
  if(JSON.stringify(restoreExamples(packed,info.cityOrder,read))!==JSON.stringify(lists))
    throw Error('A community example changed during preparation')
  const closed={
    keys:()=>existing.keys(),has:path=>existing.has(path),
    get:path=>Buffer.from(lookup.get(path).bytes)
  }
  const compactFiles=packFiles(files,closed)
  if(!isDeepStrictEqual(restoreFiles(compactFiles,closed),files))throw Error('Community assets changed during preparation')
  return {version:meta.version,build:info.key,...packed,templates,
    initial,entityIndex,revision,hints,css,land,directoryJS,profiles,companies:additions,companyIndex:companies.file,community:boardIndex.path,
    icons:[...logos.addedIcons],files:compactFiles}
}

export async function publishBytes({store,context,privateKey,bytes,id,listed,sources,history,links,replace,
  apply=false,refresh=false,signal,check,beforeActivate}){
  if(privateKey.asymmetricKeyType!=='ed25519')throw Error('An Ed25519 publication key is required')
  const key=createPublicKey(privateKey)
  const space=namespace(context)
  const current=await inspectHead({store,context,key,signal})
  const prev=current?.head
  const head={format:1,namespace:space,base:context.base,build:context.build,sequence:(prev?.sequence||0)+1,
    id,listed,sources,size:bytes.length,digest:checksum(bytes)}
  const body=JSON.stringify(head)
  const pointer=Buffer.from(JSON.stringify({body,signature:sign(null,Buffer.from(body),privateKey).toString('base64')}))
  readHead(pointer,context,key)
  if(replace!==undefined&&(!prev||refresh||typeof replace!=='string'||!/^[a-f0-9]{24}$/.test(replace)))
    throw Error('Expected the published supplement to replace')
  const sameEdition=prev&&prev.id===id&&prev.listed===listed&&prev.sources===sources
  if(prev?.digest===head.digest){
    if(!sameEdition)throw Error('Inconsistent release')
    const saved=await store.load(space,prev.digest,{signal})
    if(!saved.equals(bytes))throw Error('Invalid active release')
    await check(saved,prev)
    // Cold verification may outlive another publisher's activation.
    const tip=await inspectHead({store,context,key,signal,previous:prev})
    if(tip.etag!==current.etag)throw Object.assign(Error('Newer release already active'),{code:'PRECONDITION_FAILED'})
    return {...prev,status:'current'}
  }
  if(refresh){
    // Even a valid append would change the jobs in an artwork-only refresh.
    if(!sameEdition)throw Error('Unrelated or stale community edition')
  }else if(prev){
    // A decrease, a change in place or a rebuilt prefix requires a separate
    // operator decision tied to the exact public head. The signed link table
    // proves that this edition actually descends from that head.
    const parent=p=>p.id===prev.id&&p.listed===prev.listed
    const amended=replace===prev.id&&id!==prev.id&&links?.some(parent)
    const appended=replace===undefined&&listed>prev.listed&&sources>prev.sources&&history.some(parent)&&
      (!links||links.some(parent))
    if(!amended&&!appended)throw Error('Unrelated or stale community edition')
  }
  if(!apply){
    await check(bytes,head)
    return {...head,status:'ready'}
  }
  const saved=await store.save(space,bytes,{signal})
  if(saved!==head.digest)throw Error('Release write mismatch')
  // Read through the same transport as a replica. A crash or a failed
  // verification can leave an orphan, never a pointer to a partial object.
  const timeout=transferSignal(signal)
  const observed=await inspectHead({store,context,key,signal:timeout})
  if(observed?.etag!==current?.etag)throw Object.assign(Error('The active release changed'),{code:'PRECONDITION_FAILED'})
  const remote=await store.load(space,saved,{signal:timeout})
  timeout.throwIfAborted()
  if(!remote.equals(bytes))throw Error('Release read-back mismatch')
  await check(remote,head)
  signal?.throwIfAborted()
  // A slow cold verification can outlive a Studio reservation. Recheck
  // immediately before the conditional pointer write. The immutable upload
  // is harmless by itself and a later attempt can reuse it.
  if(beforeActivate)await beforeActivate(head.id)
  signal?.throwIfAborted()
  await store.activate(space,pointer,current?.etag??null,{signal})
  const active=await inspectHead({store,context,key,signal,previous:head})
  if(active.head.digest!==head.digest)throw Error('Newer release already active')
  return {...head,status:'published'}
}

// The last precondition is a genuine cold origin, with a different process,
// fresh search workers and no access to the inbox or any store credential.
async function checkOrigin(bytes,head,dir,env,signal){
  const payload=join(dir,'check.br')
  writeFileSync(payload,bytes,{flag:'wx',mode:0o600})
  writeFileSync(payload+'.json',JSON.stringify(head),{flag:'wx',mode:0o600})
  const clean={PATH:env.PATH,MAP_PUBLIC_CONTAINER:'1',MAP_SEARCH_WORKERS:'1',MAP_CACHE_DIR:join(dir,'cache')}
  for(const key of ['MAP_SITE_ORIGIN','MAP_API_ORIGIN','MAP_EDITION','MAP_ATLAS_ORIGIN',
    'MAP_ATLAS_DIR','MAP_BUNDLE_FILE','MAP_COMMUNITY_CHANNEL','MAP_LOGO_LIMIT']){
    if(env[key])clean[key]=env[key]
  }
  const main=fileURLToPath(new URL('../community-origin.mjs',import.meta.url))
  await promisify(execFile)(process.execPath,[main,'--public-container','--verify-release',payload],
    {signal,env:clean,timeout:60000,maxBuffer:16384})
}

export async function publish(env,{apply=false,production=false,refresh=false,replace,signal,beforeActivate,verifyRetained}={}){
  if(env.VERCEL||env.AWS_LAMBDA_FUNCTION_NAME||env.MAP_PUBLIC_CONTAINER||env.MAP_PRIVATE_EDITION_ROOT||
     !env.MAP_SITE_ORIGIN||env.MAP_SITE_ORIGIN!==env.MAP_API_ORIGIN||env.MAP_LOGO_LIMIT!=='0'||
     !env.MAP_COMMUNITY_SIGNING_FILE||!env.MAP_COMMUNITY_PUBLISHER||!env.MAP_REGISTRY_ROOT||
     !env.MAP_BUNDLE_FILE||!env.MAP_EDITION||env.MAP_INTAKE_DIR)
    throw Error('Run on a private publisher with a matching closed bundle and logo downloads disabled')
  const channel=env.MAP_COMMUNITY_CHANNEL
  if(production!==(channel==='production'&&apply))throw Error('Confirm production only for a live write')
  const directory=resolve(env.MAP_COMMUNITY_PUBLISHER)
  const privateKey=createPrivateKey(readFileSync(env.MAP_COMMUNITY_SIGNING_FILE))
  const store=releaseStore(env)
  const primary=edition(env.MAP_EDITION)
  const opts={directory,registryRoot:env.MAP_REGISTRY_ROOT,primary,signal}
  const {current,readings,part,joined}=await activeDelivery(opts)
  if(!part)throw Error('No active community supplement')
  // A local rehearsal can have valid boards, artwork and a real registry
  // handoff. Only a production intake receipt may authorize its promotion.
  const eligibility=withRetention(await openBoardPolicy(env,{signal}),replace===undefined?verifyRetained:undefined)
  const confirmSources=async()=>{
    if(channel==='production')assertProductionIntake(directory,part.manifest.intake.sources,
      Date.parse(primary.built).toString(36)+'-'+part.version)
    await recheckPolicy(opts.registryRoot,readings,part,eligibility,signal)
  }
  await confirmSources()
  const root=join(directory,'editions'),history=communityHistory(joined,root)
  const links=await refreshHistory(joined,root,signal)
  const selected=pinCommunity({primary,part,root,ui:null,history,links})
  const db=new DatabaseSync(env.MAP_BUNDLE_FILE,{readOnly:true})
  let ui
  try{
    const info=JSON.parse(db.prepare('select payload from info').get().payload)
    ui=await presentation({directory,selected,db,info,readings})
  }finally{db.close()}
  const raw=Buffer.from(JSON.stringify({files:searchFiles(part),history,links,ui}))
  if(raw.length>unpackedLimit)throw Error('Consolidate first. Release exceeds the unpacked size limit')
  const bytes=brotliCompressSync(raw,{params:{[constants.BROTLI_PARAM_QUALITY]:6}})
  const context={channel,base:primary.id,build:ui.build}
  const check=async (bytes,head)=>{
    const dir=mkdtempSync(join(tmpdir(),'map-check-'))
    try{
      const data=unpack(bytes,head,primary,dir)
      if(!isDeepStrictEqual(data.history,history)||!isDeepStrictEqual(data.links,links)||data.part.id!==part.id)throw Error('Inconsistent edition')
      // The verification worker does its own cold extraction. Free these
      // databases first to avoid needing space for two complete copies.
      rmSync(join(dir,head.id),{recursive:true})
      await checkOrigin(bytes,head,dir,env,signal)
    }finally{rmSync(dir,{recursive:true,force:true})}
    await confirmSources()
    if(!isDeepStrictEqual(JSON.parse(readFileSync(join(directory,'trial.json'))),current))
      throw Error('The active supplement changed during preparation')
  }
  return publishBytes({store,context,privateKey,bytes,id:part.id,listed:part.manifest.listed,
    sources:readings.length,history,links,replace,apply,refresh,signal,check,beforeActivate})
}

if(import.meta.main){
  process.umask(0o077)
  const args=process.argv.slice(2)
  const offset=args.indexOf('--replace')
  const replace=offset<0?undefined:args.splice(offset,2)[1]
  if(offset>=0&&(!/^[a-f0-9]{24}$/.test(replace)||args.includes('--refresh-assets')))throw Error('Expected --replace CURRENT_SUPPLEMENT')
  if(args.some(a=>!['--apply','--production','--refresh-assets'].includes(a)))throw Error('Invalid options')
  const result=await publish(process.env,{apply:args.includes('--apply'),production:args.includes('--production'),
    refresh:args.includes('--refresh-assets'),replace,signal:AbortSignal.timeout(240000)})
  const {status,sequence,listed,sources,size}=result
  console.log(JSON.stringify({status,sequence,listed,sources,bytes:size}))
}
