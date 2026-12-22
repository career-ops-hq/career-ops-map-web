// An immutable, private handoff. The Map never imports an employer into the
// official registry itself. This adapter emits candidates for that registry,
// an independently queryable MCP index and identifiers for later enrichment.
import {DatabaseSync} from 'node:sqlite'
import {mkdir,mkdtemp,writeFile,rename,rm,readFile} from 'node:fs/promises'
import {join,dirname,resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import {sha} from '../catalog-source.mjs'
import {edition,joinEdition} from '../map-edition.mjs'
import {atomic} from '../artifacts.mjs'
import {verifySupplement} from './snapshot.mjs'
import {batchWriter,candidateApp,confirmCards} from './mcp.mjs'

const load=(root,file)=>import(pathToFileURL(join(root,file)))
const pathAllowed=path=>/^(?:index\.json|(?:cards|sources)\/[a-z0-9._-]+\.ndjson)$/.test(path)

// Use the same input parser as registry maintainers. Match by source,
// not array position. Never substitute a board slug for the verified name.
async function suggestions(root,entries){
  const {importList}=await load(root,'catalog/registry-seed/vendor/career-ops/seeds/employers-import.mjs')
  const escape=value=>'"'+value.replaceAll('"','""')+'"'
  const csv=['url,name',...entries.map(x=>[x.url,x.name].map(escape).join(','))].join('\n')
  const batch=importList(csv)
  const signature=({ats,board,region},name)=>JSON.stringify([ats,board,region??null,name])
  const wanted=new Set(entries.map(row=>signature(row.source,row.name)))
  if(batch.rejected.length||batch.lines.length!==entries.length||
     batch.lines.some(line=>!wanted.delete(signature(line,line.name)))||wanted.size)
    throw Error('Registry importer rejected suggestions')
  return batch.lines
}

async function persist(root,id,files,signal){
  await mkdir(root,{recursive:true,mode:0o700})
  const dir=join(root,id)
  const temp=await mkdtemp(join(root,'.handoff-'))
  try{
    for(const [path,bytes] of files){
      signal?.throwIfAborted()
      const target=join(temp,path)
      await mkdir(dirname(target),{recursive:true,mode:0o700})
      await writeFile(target,bytes,{mode:0o600,flag:'wx'})
    }
    signal?.throwIfAborted()
    try{await rename(temp,dir)}
    catch(e){
      if(!['EEXIST','ENOTEMPTY'].includes(e.code))throw e
      // Retrying a completed batch is safe. A corrupt or older export
      // cannot silently acquire a new receipt under the same name.
      for(const [path,bytes] of files){
        if(!(await readFile(join(dir,path))).equals(Buffer.from(bytes)))throw Error('Existing handoff differs')
      }
    }
    return dir
  }finally{await rm(temp,{recursive:true,force:true})}
}

function workFor(card,{sourceKey,canonicalJson}){
  // The revision covers the public card, not the content of its linked page.
  return {source:sourceKey(card.source),posting_id:card.source.posting_id,card_id:card.id,
    revision:sha(canonicalJson(card))}
}

export async function prepareHandoff({root,registryRoot,readings,signal}){
  signal?.throwIfAborted()
  if(!root||!readings?.length||readings.some(r=>!r?.url||!r.profile?.name))throw Error('Missing handoff input')
  if(readings.some(r=>!r.cards?.length))throw Error('Empty board in job delivery')
  const compile=await batchWriter(registryRoot)
  const {entries,cards,files,canonicalJson,sourceKey}=await compile(readings,signal)
  for(const path of files.keys())if(!pathAllowed(path))throw Error('Unexpected index path')
  const lines=await suggestions(registryRoot,entries)
  // Revisions let an enrichment consumer skip unchanged work without ever
  // storing descriptions, names of contributors or browsing data in tasks.
  const tasks=cards.map(card=>workFor(card,{sourceKey,canonicalJson}))
  files.set('text-tasks.json',Buffer.from(canonicalJson(tasks)+'\n'))
  files.set('suggestions.ndjson',Buffer.from(lines.map(line=>canonicalJson(line)).join('\n')+'\n'))
  const hashes=Object.fromEntries([...files].map(([path,data])=>[path,sha(data)]))
  const id=sha(canonicalJson(hashes))
  const manifest={id,sources:entries.length,postings:cards.length,hashes}
  files.set('manifest.json',Buffer.from(canonicalJson(manifest)+'\n'))
  const dir=await persist(root,id,files,signal)
  return {id,dir,sources:entries.length,postings:cards.length}
}

// The public cards and their source keys are written in the same edition
// as the searchable rows. This is the durable queue. Never replay a form,
// resolve a domain again or charge for a logo just to deliver pending work.
export async function admittedReadings(active,registryRoot){
  const {sourceKey}=await load(registryRoot,'contracts/03-index/rules.mjs')
  const sources=active.manifest.intake.sources
  const boards=new Map(sources.map(({key,url,name})=>[key,{key,url,profile:{name},cards:[]}]))
  if(boards.size!==sources.length)throw Error('Duplicate board')
  const db=new DatabaseSync(active.catalog,{readOnly:true})
  try{
    for(const row of db.prepare('select card from intake_cards order by ref').iterate()){
      const card=JSON.parse(row.card)
      const board=boards.get(sourceKey(card.source))
      if(!board||card.employer.name!==board.profile.name)throw Error('Unknown employer')
      board.cards.push(card)
    }
  }finally{db.close()}
  if(sources.some(s=>boards.get(s.key).cards.length!==s.n))throw Error('Incomplete admission')
  // An empty board can be suggested to the registry separately. It supplies
  // no job identity, no searchable card and no enrichment task.
  if(sources.some(s=>!s.n))throw Error('Empty board in job delivery')
  return [...boards.values()]
}

// Query the materialized files through the official app again. A receipt
// may only name a directory that works after closing the producing process.
export async function verifyHandoff({dir,registryRoot,readings,signal}){
  const {createApp}=await load(registryRoot,'server/app.mjs')
  const rules=await load(registryRoot,'contracts/03-index/rules.mjs')
  const {canonicalJson}=rules
  const manifest=JSON.parse(await readFile(join(dir,'manifest.json')))
  const {id,hashes}=manifest
  if(id!==sha(canonicalJson(hashes))||resolve(dir)!==resolve(dirname(dir),id))
    throw Error('Incorrect handoff manifest')
  const files=new Map(),reports=new Map()
  for(const [path,hash] of Object.entries(hashes)){
    signal?.throwIfAborted()
    const index=pathAllowed(path)
    if(!index&&!['suggestions.ndjson','text-tasks.json'].includes(path))throw Error('Unexpected handoff path')
    const bytes=await readFile(join(dir,path))
    if(sha(bytes)!==hash)throw Error('Incorrect handoff checksum')
    if(index)files.set(path,bytes)
    else reports.set(path,bytes.toString('utf8'))
  }
  if(readings.some(r=>!r.cards?.length))throw Error('Empty board in job delivery')
  const cards=readings.flatMap(x=>x.cards)
  if(manifest.sources!==readings.length||manifest.postings!==cards.length||
    !hashes['text-tasks.json']||!hashes['suggestions.ndjson'])throw Error('Incomplete handoff')
  // Reconcile both consumers with the admitted records. A valid checksum
  // alone would not reveal a missing task or a proposal for the wrong board.
  const byKey=(a,b)=>a.key<b.key?-1:a.key>b.key?1:0
  const lines=await suggestions(registryRoot,readings.map(row=>({
    key:row.key,url:row.url,name:row.profile.name,source:row.cards[0].source
  })).sort(byKey))
  const tasks=cards.map(card=>workFor(card,rules)).sort((a,b)=>a.card_id<b.card_id?-1:a.card_id>b.card_id?1:0)
  if(reports.get('suggestions.ndjson')!==lines.map(row=>canonicalJson(row)).join('\n')+'\n'||
     reports.get('text-tasks.json')!==canonicalJson(tasks)+'\n')throw Error('Incorrect handoff report')
  return confirmCards(candidateApp(createApp,files),cards,signal)
}

// Resolve only a committed edition. Ready markers are keyed by edition, so
// a slow completion can never replace a newer delivery or a rollback.
export async function dispatch({directory,registryRoot,signal}){
  const {id,base}=JSON.parse(await readFile(join(directory,'trial.json')))
  const part=edition(id,join(directory,'editions')+'/')
  return deliverPart({directory,registryRoot,primary:edition(base),part,signal})
}

// Staging a migration also needs a verified handoff, before moving the
// pointer. A ready file belongs to this exact edition, never to a cursor.
export async function deliverPart({directory,registryRoot,primary,part,signal}){
  const {id}=part,base=primary.id
  joinEdition(primary,part)
  await verifySupplement(part,signal)
  const root=join(directory,'outbox')
  const readings=await admittedReadings(part,registryRoot)
  const batch=await prepareHandoff({root,registryRoot,readings,signal})
  await verifyHandoff({dir:batch.dir,registryRoot,readings,signal})
  signal?.throwIfAborted()
  const receipt={edition:id,base,batch:batch.id,sources:batch.sources,postings:batch.postings}
  atomic(join(root,id+'.ready.json'),JSON.stringify(receipt))
  return receipt
}

if(import.meta.main){
  process.umask(0o077)
  const env=process.env
  if(env.MAP_SITE_ORIGIN||env.VERCEL||env.AWS_LAMBDA_FUNCTION_NAME)throw Error('Private publisher required')
  console.log(await dispatch({directory:env.MAP_INTAKE_DIR,registryRoot:env.MAP_REGISTRY_ROOT}))
}
