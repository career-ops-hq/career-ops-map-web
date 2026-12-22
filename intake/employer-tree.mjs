// Local Git objects only. The referral operator can install this module
// independently of the Map publisher and its board readers.
import {execFileSync} from 'node:child_process'
import {createHash} from 'node:crypto'
import {dirname,isAbsolute} from 'node:path'

const utf8=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true})
const boardsRoot='employers/boards'
const inboxRoot='employers/inbox'

function unavailable(message){
  // Git errors may carry private paths and JSON diagnostics may quote a row.
  const error=Error(message)
  error.stack=error.toString()
  return error
}

function objectId(kind,bytes){
  return createHash('sha1').update(kind+' '+bytes.length+'\0').update(bytes).digest('hex')
}

// Read the immutable Git objects, never the worktree, remote or staging area.
// A single batch also avoids one process per registry file. Reject incomplete
// copies, links, submodules and ambiguous filenames before running validation.
function readTree(repo,commit,scope,run){
  if(!isAbsolute(repo)||typeof commit!=='string'||!/^[a-f0-9]{40}$/.test(commit))throw Error()
  const git=(args,input)=>run('git',['--no-lazy-fetch','--no-optional-locks','-C',repo,...args],{
    input,timeout:30000,maxBuffer:128*1024*1024,stdio:['pipe','pipe','ignore'],
    env:{PATH:process.env.PATH,GIT_NO_REPLACE_OBJECTS:'1',GIT_NO_LAZY_FETCH:'1',
      GIT_CEILING_DIRECTORIES:dirname(repo),
      GIT_TERMINAL_PROMPT:'0',GIT_ALLOW_PROTOCOL:'',GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null'}
  })
  // Include ancestor trees for the optional inbox. Even when it has no
  // entries, the employers tree must exist in the requested revision.
  const inbox=scope===inboxRoot
  const paths=utf8.decode(git(['ls-tree','-rz',...(inbox?['-t']:[]),commit,'--',scope])).split('\0')
  if(paths.pop()!==''||!paths.length)throw Error()
  let inboxId
  if(inbox){
    if(!/^040000 tree [a-f0-9]{40}\temployers$/.test(paths.shift()))throw Error()
    if(paths.length){
      inboxId=/^040000 tree ([a-f0-9]{40})\temployers\/inbox$/.exec(paths.shift())?.[1]
      if(!inboxId)throw Error()
    }
  }
  const seen=new Set(),entries=[]
  const files=paths.map(entry=>{
    const [,mode,id,name]=/^(100(?:644|755)) blob ([a-f0-9]{40})\t([^\p{Cc}\\\ufffd]+)$/u.exec(entry)||[]
    if(!name?.startsWith(scope+'/')||seen.has(name)||name.split('/').some(s=>!s||s==='.'||s==='..'))throw Error()
    if(inbox){
      const [,part]=/^employers\/inbox\/([^/]+)\.ndjson$/u.exec(name)||[]
      if(!part||part.trim()!==part||part==='.'||part==='..')throw Error()
      entries.push(Buffer.from(mode+' '+part+'.ndjson\0'),Buffer.from(id,'hex'))
    }
    seen.add(name)
    return {id,name}
  })
  // The inbox is flat, so these entries describe the entire Git tree.
  // Checking its ID also detects a listing truncated at a file boundary.
  if(inboxId&&objectId('tree',Buffer.concat(entries))!==inboxId)throw Error()
  // ls-tree also accepts tree and tag IDs. Check the operator's explicit
  // commit in the same batch, without adding a third process.
  const ids=files.map(file=>file.id)
  const scoped=scope!=='employers'
  if(scoped)ids.unshift(commit)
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
    // A valid prefix can omit a withdrawal or a merged proposal. cat-file
    // echoes the requested ID even then, so check the actual object bytes.
    if(verify&&objectId(kind,bytes)!==id)throw Error()
    pos=end+1
    return bytes
  }
  if(scoped)object(commit,'commit',true)
  for(const file of files)file.bytes=object(file.id,'blob',inbox||file.name.startsWith(boardsRoot+'/'))
  if(pos!==batch.length)throw Error()
  return files
}

export function readPinnedEmployers(repo,commit,{boardsOnly=false,run=execFileSync}={}){
  try{
    return readTree(repo,commit,boardsOnly?boardsRoot:'employers',run)
  }catch{throw unavailable('Unable to read pinned employers')}
}

function coordinate(row,key){
  const value=Object.getOwnPropertyDescriptor(row,key)?.value
  if(typeof value!=='string'||!value||value.trim()!==value||!value.isWellFormed()||/\p{Cc}/u.test(value))throw Error()
  return value
}

function coordinates(line){
  const row=JSON.parse(line)
  if(!row||typeof row!=='object'||Array.isArray(row))throw Error()
  // JSON.parse keeps the last value of a repeated key, even if its spelling
  // uses escapes. Count top-level members outside strings in the validated
  // JSON so nested metadata cannot hide or impersonate a coordinate.
  let depth=0,fields=0
  for(const [token] of line.matchAll(/"(?:[^"\\]|\\.)*"|[{}:]/gu)){
    if(token==='{')depth++
    else if(token==='}')depth--
    else if(token===':'&&depth===1)fields++
  }
  if(fields!==Object.keys(row).length)throw Error()
  const entry={ats:coordinate(row,'ats'),board:coordinate(row,'board')}
  if(Object.hasOwn(row,'region'))entry.region=coordinate(row,'region')
  return entry
}

// Merged proposals can veto duplicates. Never promote names, domains or
// other inbox metadata to an employer identity or an admission decision.
export function readInboxCoordinates(repo,commit){
  try{
    const rows=[]
    for(const {bytes} of readTree(repo,commit,inboxRoot,execFileSync)){
      const text=utf8.decode(bytes)
      if(/\r(?!\n)/.test(text))throw Error()
      const lines=text.split('\n')
      if(lines.at(-1)==='')lines.pop()
      if(!lines.length)throw Error()
      for(const line of lines)rows.push(coordinates(line))
    }
    return rows
  }catch{throw unavailable('Unable to read inbox coordinates')}
}
