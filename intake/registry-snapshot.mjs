// Private publisher only. The registry pin is distinct from the version of
// the ATS readers. Never infer eligibility from the current Map edition:
// a board absent from search may already have been explicitly withdrawn.
import {execFileSync} from 'node:child_process'
import {createHash} from 'node:crypto'
import {mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {dirname,isAbsolute,join} from 'node:path'
import {pathToFileURL} from 'node:url'
import {supportedBoards} from './board-work.mjs'
import {boardProposals} from './board-proposals.mjs'

const utf8=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true})
const boardsRoot='employers/boards'

// Read the immutable Git objects, never the worktree, remote or staging area.
// A single batch also avoids one process per registry file. Reject incomplete
// copies, links, submodules and ambiguous filenames before running validation.
function readPinnedEmployers(repo,commit,{boardsOnly=false}={}){
  if(!isAbsolute(repo)||typeof commit!=='string'||!/^[a-f0-9]{40}$/.test(commit))throw Error()
  const git=(args,input)=>execFileSync('git',['--no-lazy-fetch','--no-optional-locks','-C',repo,...args],{
    input,timeout:30000,maxBuffer:128*1024*1024,stdio:['pipe','pipe','ignore'],
    env:{PATH:process.env.PATH,GIT_NO_REPLACE_OBJECTS:'1',GIT_NO_LAZY_FETCH:'1',
      GIT_CEILING_DIRECTORIES:dirname(repo),
      GIT_TERMINAL_PROMPT:'0',GIT_ALLOW_PROTOCOL:'',GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null'}
  })
  const scope=boardsOnly?boardsRoot:'employers'
  const paths=utf8.decode(git(['ls-tree','-rz',commit,'--',scope])).split('\0')
  if(paths.pop()!==''||!paths.length)throw Error()
  const seen=new Set()
  const files=paths.map(entry=>{
    const [,id,name]=/^100(?:644|755) blob ([a-f0-9]{40})\t([^\p{Cc}\\\ufffd]+)$/u.exec(entry)||[]
    if(!name?.startsWith(scope+'/')||seen.has(name)||name.split('/').some(s=>!s||s==='.'||s==='..'))throw Error()
    seen.add(name)
    return {id,name}
  })
  // ls-tree also accepts tree and tag IDs. Check the operator's explicit
  // commit in the same batch, without adding a third process.
  const ids=files.map(file=>file.id)
  if(boardsOnly)ids.unshift(commit)
  const batch=git(['cat-file','--batch'],ids.join('\n')+'\n')
  let pos=0
  function object(id,kind,verify){
    const line=batch.indexOf(10,pos)
    if(line<0||line-pos>64)throw Error()
    const header=batch.toString('latin1',pos,line)
    const [,hash,type,size]=/^([a-f0-9]{40}) (blob|commit) (0|[1-9]\d*)$/.exec(header)||[]
    const start=line+1,end=start+Number(size)
    if(hash!==id||type!==kind||!Number.isSafeInteger(end)||batch[end]!==10)throw Error()
    const bytes=batch.subarray(start,end)
    // A damaged local copy can contain a valid prefix of a board file.
    // cat-file echoes the requested ID even then. Check Git's object bytes
    // before either consumer can mistake an omitted withdrawal for a new lead.
    if(verify&&createHash('sha1').update(kind+' '+size+'\0').update(bytes).digest('hex')!==id)throw Error()
    pos=end+1
    return bytes
  }
  if(boardsOnly)object(commit,'commit',true)
  for(const file of files)file.bytes=object(file.id,'blob',file.name.startsWith(boardsRoot+'/'))
  if(pos!==batch.length)throw Error()
  return files
}

/**
 * The merged core can add exclusions before the reader pin catches up.
 * Preserve every claim, including withdrawals. Nothing here grants access.
 */
export function readCoreBoards(repo,commit){
  try{
    const rows=[]
    for(const {name,bytes} of readPinnedEmployers(repo,commit,{boardsOnly:true})){
      const [,ats,part]=/^employers\/boards\/([a-z0-9]+(?:-[a-z0-9]+)*)\/([^/]+)\.ndjson$/u.exec(name)||[]
      if(!part||part.trim()!==part||part==='.'||part==='..')throw Error()
      // Only a final line terminator may produce an empty split item.
      // A blank line or an empty part could otherwise hide an omission.
      const text=utf8.decode(bytes)
      if(/\r(?!\n)/.test(text))throw Error()
      const lines=text.split('\n')
      if(lines.at(-1)==='')lines.pop()
      if(!lines.length)throw Error()
      for(const line of lines){
        const row=JSON.parse(line)
        if(field(row,'ats')!==ats)throw Error()
        for(const key of ['board','careers_url']){
          const value=field(row,key)
          if(typeof value!=='string'||!value.trim()||!value.isWellFormed())throw Error()
        }
        if(Object.hasOwn(row,'retired')&&typeof row.retired!=='boolean')throw Error()
        rows.push(row)
      }
    }
    return rows
  }catch{
    // Both Git and JSON errors can contain private paths or row contents.
    const error=Error('Unable to read core boards')
    error.stack=error.toString()
    throw error
  }
}

function validatedSnapshot(repo,commit,stopListPath,startChecks,systems){
  const files=readPinnedEmployers(repo,commit)
  const tmp=mkdtempSync(join(tmpdir(),'map-pinned-boards-'))
  try{
    for(const {name,bytes} of files){
      const file=join(tmp,name)
      mkdirSync(dirname(file),{recursive:true})
      writeFileSync(file,bytes,{flag:'wx',mode:0o600})
    }
    const result=startChecks({registry:join(tmp,'employers'),registryCommit:commit,
      stopListPath,today:new Date(),systems})
    const {inputs,registryPin}=result
    // A round tolerates a small invalid fraction. For an intake decision
    // even one omitted withdrawal could look exactly like a brand new board.
    if(result.refused!==false||registryPin.commit!==commit||!(inputs.registry_rows_checked>0)||
      inputs.registry_rows_not_valid!==0||!/^[a-f0-9]{64}$/.test(inputs.stop_list_sha256))throw Error()
    return result
  }finally{rmSync(tmp,{recursive:true,force:true})}
}

const digest=file=>createHash('sha256').update(readFileSync(file)).digest('hex')

function field(object,key,optional=false){
  const entry=Object.getOwnPropertyDescriptor(object,key)
  if(!entry&&optional)return
  if(!entry||!Object.hasOwn(entry,'value'))throw Error()
  return entry.value
}

function captureSystems(options){
  if(!options||typeof options!=='object'||Array.isArray(options))throw Error()
  const list=field(options,'systems')
  if(!Array.isArray(list))throw Error()
  const count=field(list,'length')
  if(!Number.isInteger(count)||count<1||count>64)throw Error()
  const names=new Set()
  for(let i=0;i<count;i++){
    const name=field(list,i)
    if(typeof name!=='string'||!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name)||
      name==='icims'||name==='rippling'||names.has(name))throw Error()
    names.add(name)
  }
  return Object.freeze([...names].sort())
}

function verifyCoverage(rows,systems,checked){
  // The round reports an aggregate. Require evidence for each requested ATS
  // and a complete check of the selected rows or of the whole registry.
  const requested=new Set(systems),seen=new Set()
  let selected=0
  for(const {ats} of rows){
    if(!requested.has(ats))continue
    seen.add(ats)
    selected++
  }
  if(seen.size!==requested.size||(checked!==selected&&checked!==rows.length))throw Error()
}

/**
 * The operator supplies the registry-approved systems. A candidate here
 * may only be forwarded for review. No collection methods are exposed.
 */
export async function openRegistryReviewPolicy(env,options){
  let systems,signal
  try{
    // Take one private copy before the first import can yield to the caller.
    systems=captureSystems(options)
    signal=field(options,'signal',true)
    if(signal!=null&&!(signal instanceof AbortSignal))throw Error()
  }catch{throw TypeError('Invalid registry review options')}
  return openPolicy(env,signal,systems)
}

export async function openBoardPolicy(env,{signal}={}){
  // Only Map's fixed reader policy can authorize a collection.
  const {snapshot,assertCurrent,audit}=await openPolicy(env,signal)
  async function status(url,cancel){
    const {boards}=await audit([url],cancel)
    return boards[0]?.status??'review'
  }
  async function requireCandidates(sources,cancel){
    const {boards,duplicates,review}=await audit(sources.map(s=>s.url),cancel)
    if(review||duplicates||boards.length!==sources.length||boards.some(b=>b.status!=='candidate'))
      throw Error('A source now requires registry review')
  }
  return Object.freeze({snapshot,status,audit,requireCandidates,assertCurrent})
}

async function openPolicy(env,signal,reviewSystems){
  try{
    signal?.throwIfAborted()
    const systems=reviewSystems??supportedBoards
    const registryRoot=env.MAP_REGISTRY_ROOT,repo=env.MAP_EMPLOYER_REPO
    if(!isAbsolute(registryRoot)||!isAbsolute(repo))throw Error()
    const dir=join(registryRoot,'catalog'),stops=join(dir,'stop-list.json')
    const {registryPin,startChecks,pinCommit,READERS_PIN_FILE,SEED_PIN_FILE}=
      await import(pathToFileURL(join(dir,'round-inputs.mjs')))
    signal?.throwIfAborted()
    const {commit}=registryPin()
    const {rows,stopList,inputs}=validatedSnapshot(repo,commit,stops,startChecks,systems)
    if(reviewSystems)verifyCoverage(rows,systems,inputs.registry_rows_checked)
    const {boardEligibility}=await import('./board-eligibility.mjs')
    const classify=await boardEligibility({registryRoot,rows,stopList,checkedSystems:systems})
    const {stop_list_sha256:stopHash,readers_commit:readers,validator_commit:validator}=inputs
    if(inputs.registry_commit!==commit||![readers,validator].every(id=>/^[a-f0-9]{40}$/.test(id)))throw Error()
    const snapshot=Object.freeze({commit,readers,validator,stopHash,rows:rows.length,
      checked:inputs.registry_rows_checked,...(reviewSystems?{systems}:{})})
    // Rebuild on the next operator restart. Never combine a new pin or
    // stop list with an index created for an earlier decision.
    function assertCurrent(){
      try{
        if(registryPin().commit===commit&&pinCommit(READERS_PIN_FILE).commit===readers&&
          pinCommit(SEED_PIN_FILE).commit===validator&&digest(stops)===stopHash)return
      }catch{ /* Suppress paths and registry diagnostics. */ }
      throw Error('Registry policy changed or unavailable. Reload the private publisher')
    }
    async function audit(urls,cancel){
      assertCurrent()
      const batch=await boardProposals({registryRoot,urls,signal:cancel})
      const decisions=batch.boards.map(board=>({...board,status:classify(board)}))
      assertCurrent()
      return {...batch,boards:decisions}
    }
    signal?.throwIfAborted()
    assertCurrent()
    return Object.freeze({snapshot,assertCurrent,audit})
  }catch{
    let aborted=false
    try{aborted=signal?.aborted===true}catch{ /* Invalid signal. */ }
    if(aborted)throw new DOMException('Registry policy cancelled','AbortError')
    throw Error('Cannot verify the pinned employer registry. Check MAP_EMPLOYER_REPO and MAP_REGISTRY_ROOT')
  }
}
