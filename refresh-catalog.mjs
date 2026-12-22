// The refresh path separates building, verifying and selecting an edition. A running
// server keeps its immutable inputs until a deliberate restart.
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {DatabaseSync} from 'node:sqlite'
import {copyFileSync,createReadStream,existsSync,mkdirSync,mkdtempSync,readFileSync as read,renameSync,rmSync,statSync,symlinkSync,unlinkSync,writeFileSync as write} from 'node:fs'
import {fileURLToPath} from 'node:url'
import {createHash,randomUUID} from 'node:crypto'
import {basename} from 'node:path'
import {checkLocations} from './location-corrections.mjs'
import {marketSlugs} from './locations.mjs'
import {closedPublication,latestSummary,clonePublication,publication,sha} from './catalog-source.mjs'
import {editions,edition,indexes,pointer,review,revision} from './map-edition.mjs'
import {confirmedCatalog} from './intake/mcp-status.mjs'

const app=fileURLToPath(new URL('.',import.meta.url))

// Only the operator's --official refresh contacts MCP. Web searches use
// the selected local edition. A constant header distinguishes this reader
// from the CLI without adding identifiers or changing the status URL.
export async function officialCatalogDigest(request=fetch){
  let res
  try{
    res=await request('https://mcp.career-ops.org/status',{
      headers:{'User-Agent':'career-ops-map/1.0 (+https://career-ops.org/map)'},
      redirect:'error',signal:AbortSignal.timeout(12000)
    })
  }catch{throw Error('No se pudo consultar /status. Se conserva la selección local.')}
  const unconfirmed='No se pudo confirmar la edición del MCP'
  if(res?.ok!==true)throw Error(unconfirmed)
  try{return confirmedCatalog(await res.json()).digest}catch{throw Error(unconfirmed)}
}

async function sourceForUpdate(){
  if(import.meta.main&&process.argv.includes('--official'))
    return latestSummary(await officialCatalogDigest())
  return process.env.MAP_MCP_DIGEST!==undefined?latestSummary(process.env.MAP_MCP_DIGEST):closedPublication()
}
const registry=['approved.json','verified.json','identities.json']
// A correction to a place or a brand changes the map even if the upstream
// postings are identical. Seal all inputs before reading and before promotion.
const inputsForMap=[...registry.map(name=>'data/logos/'+name),'cities.py','data/places.mjs',
  'data/countries.csv','data/geo/regions.txt','data/geo/cities1000.zip']
const fingerprint=()=>sha(JSON.stringify([revision,...inputsForMap.map(name=>[name,sha(read(app+name))])]))
const json=path=>JSON.parse(read(path))
const run=(cwd,command,args,env={})=>execFileSync(command,args,{
  cwd,env:{...process.env,MAP_LOGO_LIMIT:'0',...env},stdio:'inherit'
})

// Each writer works in its own cwd. The only shared inputs are read-only.
function build(source){
  const {hash,index,dir}=source
  const built=index.built_at
  const parent=pointer().current
  assert(Date.parse(built)>Date.parse(edition(parent).built),'La publicación no es más nueva que el mapa')
  mkdirSync(editions,{recursive:true})
  const work=mkdtempSync(editions+'.work-')
  const data=work+'/data/'
  const inputs=fingerprint()
  console.log('Preparando',work,built,index.totals.listed,index.totals.sources,hash)
  try{
    mkdirSync(data+'logos',{recursive:true})
    for(const name of registry)copyFileSync(app+'data/logos/'+name,data+'logos/'+name)
    symlinkSync(app+'data/logos/profiles',data+'logos/profiles','dir')
    copyFileSync(app+'cities.py',work+'/cities.py')
    copyFileSync(app+'data/countries.csv',data+'countries.csv')
    symlinkSync(app+'data/geo',data+'geo','dir')
    // Both passes use this same immutable index, even if the publisher rotates.
    clonePublication(source,work+'/input')
    run(work,process.execPath,[app+'build.mjs',work+'/input','--joined'])
    run(work,'python3',['cities.py'])
    assert.equal(fingerprint(),inputs,'Han cambiado las marcas, los datos geográficos o la revisión')
    assert.deepEqual(json(data+'logos/identities.json'),json(app+'data/logos/identities.json'),'No se crean identidades durante una actualización')
    renameSync(data+'logos/'+Date.parse(built)+'.sqlite',data+'brands.sqlite')
    write(work+'/build.json',JSON.stringify({built,hash,inputs,parent,source:basename(dir),
      listed:index.totals.listed,boards:index.totals.sources}))
    return work
  }catch(error){
    try{rmSync(work,{recursive:true,force:true})}catch{console.warn('Pendiente de limpieza',work)}
    throw error
  }
}

const open=file=>new DatabaseSync(file,{readOnly:true})
const attach=(db,alias,file)=>db.prepare('attach ? as '+alias).run('file:'+file+'?mode=ro')
// Apply reviewed geographic overrides to the staged copy before measuring coverage
// and sealing its files.
function correctLocations(data,built){
  // Only reapply a review if the original, uncorrected posting is identical.
  const raw=open(app+'data/catalog.sqlite')
  const next=open(data+'catalog.sqlite')
  const corrections=[]
  try{
    const fields='select title,company,location,posted,geo,remote from card c join facts f on c.rowid=f.rowid where url=?'
    if(review&&JSON.parse(raw.prepare('select json from metadata').get().json).built===review.edition){
      for(const row of review.corrections){
        const old=raw.prepare(fields).all(row.url)
        const fresh=next.prepare(fields).all(row.url)
        if(old.length===1&&fresh.length===1&&JSON.stringify(old)===JSON.stringify(fresh))corrections.push(row)
      }
    }
  }finally{raw.close();next.close()}
  checkLocations(data,{edition:built,corrections},{apply:true,ready:false})
  return corrections.map(row=>row.url)
}

// Fail the candidate on broken cross-database relationships before any page or
// in-memory index can reference it.
function inspect(data,info,id){
  const db=open(data+'catalog.sqlite')
  try{
    attach(db,'cities',data+'cities.sqlite')
    attach(db,'brands',data+'brands.sqlite')
    attach(db,'prior',edition(info.parent).brands)
    db.exec('pragma temp_store=memory')
    const n=sql=>db.prepare('select count(*) n from '+sql).get().n
    const meta=JSON.parse(db.prepare('select json from metadata').get().json)
    assert.equal(meta.built,info.built)
    assert.equal(meta.seal,info.hash)
    assert.equal(meta.boards,info.boards)
    assert.equal(meta.total,info.listed)
    assert.equal(db.prepare('select built from cities.info').get().built,info.built)
    assert.equal(db.prepare('select id from brands.edition').get().id,id)
    assert.equal(db.prepare('pragma brands.quick_check').get().quick_check,'ok')
    for(const table of ['card','facts','words','posting'])assert.equal(n(table),meta.total,table)
    assert.equal(n('brands.logos b left join card c on b.card=c.rowid where b.label is not c.company'),0,'Mismatched employers')
    assert.equal(n('brands.logos b left join brands.companies c on c.id=b.identity where b.identity is not null and c.id is null'),0)
    assert.equal(n('brands.companies b join prior.companies p on b.id=p.id where b.slug!=p.slug'),0,'Company slug changed')
    assert.equal(n('brands.companies b join prior.companies p on b.slug=p.slug where b.id!=p.id'),0,'Company slug reassigned')
    const lost=db.prepare('select slug from prior.companies except select slug from brands.companies').all().map(row=>row.slug)
    const approved=new Map(json(app+'data/logos/identities.json').map(c=>[c.id,c]))
    for(const row of db.prepare('select id,slug,record from brands.companies').iterate()){
      const original=approved.get(row.id)
      assert(original?.slug===row.slug&&original.domains.includes(JSON.parse(row.record).domain),'Unreviewed identity '+row.slug)
    }
    const stats={names:db.prepare("select count(distinct nullif(company,'')) n from card").get().n,
      unique:meta.unique,mapped:meta.mapped,cities:n('cities.places'),
      located:db.prepare('select count(distinct card) n from cities.links').get().n,
      verified:n('brands.companies'),branded:n('brands.logos where identity is not null'),lost}
    console.log('Cobertura',stats)
    assert(stats.verified>0&&stats.located>0)
    return stats
  }finally{db.close()}
}

async function checksum(path){
  const hash=createHash('sha256')
  for await(const part of createReadStream(path))hash.update(part)
  return {bytes:statSync(path).size,sha256:hash.digest('hex')}
}
// Keep existing public company URLs stable when names or the set of verified
// employers change between editions.
export function makeSlugs(out,parent){
  const before=edition(parent)
  const prior=open(before.cities)
  const next=open(out+'cities.sqlite')
  try{
    const old=before.slugs?json(before.slugs):marketSlugs(prior)
    const reserved=json(app+'data/logos/identities.json').flatMap(c=>[c.slug,...(c.oldSlugs||[])])
    const names=marketSlugs(next,old,reserved)
    const bytes=JSON.stringify([...names])
    write(out+'slugs.json',bytes)
    return sha(bytes)
  }finally{prior.close();next.close()}
}
const key=({hash,inputs,parent})=>sha(JSON.stringify([1,hash,inputs,parent])).slice(0,24)
// Seal the candidate from its actual file checksums. Install the manifest last so an
// interrupted copy cannot be mistaken for a usable edition.
export async function finish(work){
  const info=json(work+'/build.json')
  const id=key(info)
  const data=work+'/data/'
  assert.equal(info.inputs,fingerprint())
  // A brand refresh can reuse an already corrected, sealed catalog. Preserve
  // its evidence only if both databases remain byte-for-byte identical.
  const parent=edition(info.parent).manifest
  const reuse=parent?.hash===info.hash
  const corrections=reuse?parent.corrections:correctLocations(data,info.built)
  const brands=new DatabaseSync(data+'brands.sqlite')
  brands.exec('create table edition(id text not null)')
  brands.prepare('insert into edition values(?)').run(id)
  brands.close()
  const stats=inspect(data,info,id)
  const files={}
  const out=work+'/ready/'
  mkdirSync(out)
  for(const name of indexes){
    const file=name+'.sqlite'
    renameSync(data+file,out+file)
    files[name]=await checksum(out+file)
    if(reuse&&name!=='brands')assert.deepEqual(files[name],parent.files[name],name+' changed in a brand refresh')
  }
  const slugs=makeSlugs(out,info.parent)
  write(out+'manifest.json',JSON.stringify({schema:1,id,...info,stats,corrections,files,slugs},null,2)+'\n',{flush:true})
  install(out,id)
  console.log('Candidata',id)
  return id
}
// A candidate cannot be selected until the last atomic rename of its manifest.
export function install(out,id){
  const dest=editions+id+'/'
  assert(!existsSync(dest+'manifest.json'))
  mkdirSync(dest,{recursive:true})
  for(const name of [...indexes.map(k=>k+'.sqlite'),'slugs.json','manifest.json'])renameSync(out+name,dest+name)
}

// Reopen the sealed files and run the map checks under the candidate ID. The active
// pointer is still unchanged at this point.
export async function verify(id){
  const files=edition(id)
  const m=files.manifest
  if(m){
    assert.equal(key(m),id)
    for(const name of indexes)assert.deepEqual(await checksum(files[name]),m.files[name],name+' checksum')
    const db=open(files.catalog)
    try{
      const meta=JSON.parse(db.prepare('select json from metadata').get().json)
      assert.equal(meta.seal,m.hash)
      assert.equal(meta.total,m.listed)
      assert.equal(meta.boards,m.boards)
    }finally{db.close()}
  }
  const env={MAP_EDITION:id,MAP_API_ORIGIN:'',MAP_SITE_ORIGIN:''}
  if(m)run(app,process.execPath,['brand-gallery.mjs'],env)
  run(app,process.execPath,['verify.mjs','3296','--in-process','--story-trial'],env)
}

// Recheck the selector after expensive verification and replace the entire pointer
// in one rename. Run only one activation at a time.
export function commit(expected,next,root=editions){
  assert.deepEqual(pointer(root),expected,'La edición activa cambió durante la comprobación')
  assert(next==='base'||/^[a-f0-9]{24}$/.test(next))
  const temp=root+randomUUID()+'.tmp'
  write(temp,JSON.stringify({current:next,previous:expected.current})+'\n',{flag:'wx',flush:true})
  renameSync(temp,root+'active.json')
}

// Prepare is deliberately idempotent for a matching publication. It leaves the
// running process and active pointer alone.
async function prepare(){
  const source=await sourceForUpdate()
  const parent=pointer().current
  const old=edition(parent)
  if(old.manifest?.hash===source.hash){
    console.log('La edición cerrada ya está activa',old.id)
    return
  }
  if(Date.parse(old.built)>Date.parse(source.index.built_at)){
    console.log('La fuente cerrada es anterior a la selección local. Se conserva',old.id)
    return
  }
  const id=key({hash:source.hash,parent,inputs:fingerprint()})
  if(!existsSync(editions+id+'/manifest.json')){
    const work=build(source)
    try{assert.equal(await finish(work),id)}
    finally{
      try{rmSync(work,{recursive:true,force:true})}catch{console.warn('Pendiente de limpieza',work)}
    }
  }
  await verify(id)
  console.log('Comprobada sin activar',id,edition(id).manifest.stats)
  console.log('npm run catalog -- activate '+id+(process.argv.includes('--official')?' --official':''))
}

// Build a local candidate without inventing KV or search publication receipts.
// The caller supplies an isolated application tree whose pointer is still on
// the approved parent. The normal activation path still needs real receipts.
export async function rehearseCatalog(dir,expected){
  const {index,hash}=publication(dir)
  const bytes=read(dir+'/join-summary.json'),report=JSON.parse(bytes)
  const parent=pointer().current
  const prior=edition(parent).manifest
  assert(report.kind==='map-local-candidate-v1'&&hash===expected&&report.candidate===hash)
  assert(prior&&prior.hash===report.base&&index.totals.listed===prior.listed+report.joined.new_cards)
  assert.equal(index.totals.sources,prior.boards+report.joined.new_sources)
  return rehearse({dir,index,hash,summary:sha(bytes)},parent)
}

// Operator-only rehearsal in an isolated copy. A real collection cut has
// removals as well as additions. Never synthesize an additive receipt or an
// official publication to feed this rehearsal. The supervisor pins the plan,
// rechecks the input files and supplies two independent build observations.
async function validatedCollection(dir,evidence){
  const {checkJoinedCut}=await import('./intake/join-gate.mjs')
  const {order,plan,seal,digest,proof,replay}=evidence
  const parent=pointer().current
  assert.equal(edition(parent).manifest?.hash,plan.previous)
  const {index,hash}=publication(dir)
  const bytes=read(dir+'/join-summary.json')
  const {sources,listed,not_listed,other_states}=index.totals
  const header={digest:hash,sources,listed,cards:listed+not_listed+other_states,built:index.built_at}
  const checked=checkJoinedCut({order,plan,seal,header,summary:JSON.parse(bytes)})
  assert(checked.ready&&checked.fingerprint===proof&&proof===replay&&digest===hash,
    'Incomplete or inconsistent collection rehearsal')
  assert.equal(pointer().current,parent)
  return {source:{dir,index,hash,summary:sha(bytes)},parent}
}

export async function rehearseJoinedCut(dir,evidence){
  const {source,parent}=await validatedCollection(dir,evidence)
  return rehearse(source,parent)
}

// Build a sibling, never advance the clock to make an older reading look
// new. Preserve the normal publication, refresh and activation paths.
export async function rehearseCarriedCut(dir,baseDir,evidence){
  const {checkCarriedCut}=await import('./intake/carry-gate.mjs')
  const {source,parent}=await validatedCollection(baseDir,evidence.collection)
  const {index,hash}=publication(dir)
  const bytes=read(dir+'/join-summary.json')
  assert.equal(evidence.supplement.summary,source.summary)
  checkCarriedCut(source,{index,hash},JSON.parse(bytes),evidence.supplement)
  assert.equal(pointer().current,parent)
  return rehearse({dir,index,hash,summary:sha(bytes)},parent)
}

async function rehearse(source,parent){
  const {hash}=source
  const id=key({hash,parent,inputs:fingerprint()})
  if(!existsSync(editions+id+'/manifest.json')){
    const work=build(source)
    try{assert.equal(await finish(work),id)}
    finally{rmSync(work,{recursive:true,force:true})}
  }
  await verify(id)
  assert.equal(pointer().current,parent)
  return id
}

// Activation and rollback share the verification path. Never flip the pointer solely
// because a directory with the requested ID exists.
async function change(requested,rollback){
  const state=pointer()
  const id=rollback?state.previous:requested
  assert(id,rollback?'No hay una edición anterior':'Indica el identificador de la candidata')
  if(id===state.current)return console.log('Ya activa',id)
  const target=edition(id)
  const m=target.manifest
  if(!rollback){
    assert(m&&m.parent===state.current,'La candidata no se preparó sobre la edición activa')
    assert(Date.parse(target.built)>Date.parse(edition(state.current).built),'Usa rollback para volver atrás')
    assert.equal(fingerprint(),m.inputs,'Las revisiones cambiaron. Vuelve a preparar')
  }
  await verify(id)
  if(!rollback){
    assert.equal((await sourceForUpdate()).hash,m.hash,'La publicación cerrada cambió. Vuelve a preparar')
    assert.equal(fingerprint(),m.inputs)
  }
  commit(state,id)
  console.log('Selección guardada',pointer(),'· Reinicia el servidor para cargarla.')
}

async function status(){
  const state=pointer()
  const current=edition(state.current)
  const db=open(current.catalog)
  const meta=JSON.parse(db.prepare('select json from metadata').get().json)
  db.close()
  console.log('Selección local',state,meta.built,meta.total,'ofertas,',meta.boards,'fuentes')
  const {index,hash}=await sourceForUpdate()
  if(Date.parse(meta.built)>Date.parse(index.built_at))return console.log('La selección local va por delante de la copia del auditor',index.built_at)
  console.log('Última publicación cerrada',index.built_at,index.totals.listed,'ofertas,',index.totals.sources,'fuentes')
  console.log('Diferencia',index.totals.listed-meta.total,'ofertas,',index.totals.sources-meta.boards,'fuentes')
  if(current.manifest?.hash===hash)console.log('Al día con la copia cerrada')
}

if(import.meta.main){
  const [action='status',id]=process.argv.slice(2).filter(s=>s!=='--official')
  if(action==='status')await status()
  else if(action==='verify')await verify(id||pointer().current)
  else{
    assert(['prepare','activate','rollback'].includes(action),'Usa status, prepare, verify [id], activate <id> o rollback')
    mkdirSync(editions,{recursive:true})
    const lock=editions+'refresh.lock'
    write(lock,String(process.pid),{flag:'wx'})
    try{
      if(action==='prepare')await prepare()
      else await change(id,action==='rollback')
    }finally{unlinkSync(lock)}
  }
}
