// One saved board. Use the complete source key, including the ATS region.
// admissionIdentity(source) binds the owner. Registry admission is separate.
const digest=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value)
const reference=value=>typeof value==='string'&&/^jc_[a-f0-9]{24}$/.test(value)
const boardKey=value=>typeof value==='string'&&/^board\n\S+\n\S*\n\S+$/.test(value)
const mapVersion=value=>typeof value==='string'&&/^[a-z0-9]{1,11}-r[a-f0-9]{24}$/.test(value)
// A failed read with old data attached must not become positive evidence.
const only=(row,fields)=>Object.keys(row).every(key=>fields.includes(key))

// Keep the exact text-tasks.json tuple. Neither a count nor a stable ID
// catches a title correction, and posting IDs are only unique per source.
function index(tasks,key){
  if(!Array.isArray(tasks))return null
  const rows=new Map(),postings=new Set()
  for(const task of tasks){
    if(task?.source!==key||!only(task,['source','posting_id','card_id','revision'])||
       !reference(task.card_id)||!digest(task.revision)||
       typeof task.posting_id!=='string'||!task.posting_id.trim()||
       rows.has(task.card_id)||postings.has(task.posting_id))return null
    rows.set(task.card_id,task)
    postings.add(task.posting_id)
  }
  return rows
}

function exclusions(ids,rows){
  if(!rows||!Array.isArray(ids))return null
  const unique=new Set()
  for(const id of ids){
    if(!reference(id)||rows.has(id)||unique.has(id))return null
    unique.add(id)
  }
  return unique
}

function expected(entry,reading){
  if(reading===undefined)return {state:entry?.status==='saved'?'saved':'invalid'}
  if(reading?.complete!==true)return {state:'partial'}
  const {key,n,identity,batch,tasks,removed}=reading
  if(!only(reading,['key','identity','batch','complete','n','tasks','removed'])||!boardKey(key)||
     !Number.isSafeInteger(n)||n<0||n>500||!Array.isArray(tasks))return {state:'invalid'}
  if(tasks.length<n)return {state:'partial'}
  if(tasks.length!==n)return {state:'invalid'}
  if(!n)return {state:'empty'}
  const rows=index(tasks,key),withdrawn=exclusions(removed,rows)
  if(!withdrawn||!digest(identity)||!digest(batch))return {state:'invalid'}
  return {state:'complete',key,identity,batch,rows,withdrawn}
}

function check(destination,target,board){
  if(target!=null&&!only(target,['version','receipt','community']))return {status:'invalid'}
  const proof=target?.receipt
  if(proof==null)return {status:'pending'}
  const validVersion=destination==='map'?mapVersion:digest
  const {scope,version}=proof
  if(!only(proof,['destination','key','identity','batch','scope','version','complete','verified','absent'])||
     proof.destination!==destination||proof.key!==board.key||proof.identity!==board.identity||
     !validVersion(version)||!digest(proof.batch)||!['local','published'].includes(scope))
    return {status:'invalid'}
  // Never obtain the current head from a saved receipt. A new base needs
  // a new Map read even if the supplement disappeared and every ID survived.
  if(proof.batch!==board.batch||scope==='published'&&version!==target.version)return {status:'stale'}
  if(proof.complete!==true)return {status:'partial'}
  const found=index(proof.verified,board.key),absent=exclusions(proof.absent,found)
  if(!absent)return {status:'invalid'}
  const counts={verified:0,missing:0,changed:0,absent:0,stale:0,extra:0,unchecked:0}
  for(const [id,task] of board.rows){
    const observed=found.get(id)
    if(!observed){
      if(absent.has(id))counts.missing++
      else counts.unchecked++
    }else if(observed.posting_id!==task.posting_id)return {status:'invalid'}
    else if(observed.revision!==task.revision)counts.changed++
    else counts.verified++
  }
  // Only an explicit negative read proves a withdrawal. An omitted key
  // might just be on the next page, even in an ostensibly complete report.
  for(const id of board.withdrawn){
    if(found.has(id))counts.stale++
    else if(absent.has(id))counts.absent++
    else counts.unchecked++
  }
  for(const id of found.keys())if(!board.rows.has(id)&&!board.withdrawn.has(id))counts.extra++
  for(const id of absent)if(!board.rows.has(id)&&!board.withdrawn.has(id))return {status:'invalid'}
  const status=counts.unchecked?'partial':
    counts.missing||counts.changed||counts.stale||counts.extra?'mismatch':
    scope==='local'?'projected':'confirmed'
  return {status,version,...counts}
}

/**
 * Before a read, pass the saved entry. Use reading:null on reader failure.
 * Otherwise supply a current owner decision bound to the same key/identity,
 * the sealed board's key/n, its verified handoff batch and tasks, and its
 * removed IDs from reconciliation ([] for the initial delivery).
 *
 * Each target is {version,receipt}. Pin the live Map meta.version or MCP
 * catalog.digest independently. Persist the receipt, never this verdict.
 * The caller attests the scope and the reads (Map projection and search,
 * or MCP search and details). Only include revisions actually checked.
 * Nothing here accepts a source, advances a checkpoint or publishes it.
 */
export function destinationReceipts({entry,owner,reading,map,mcp}={}){
  const board=expected(entry,reading)
  const permission=owner?.decision==='rejected'?'rejected':
    owner?.decision==='approved'&&only(owner,['decision','key','identity'])&&
      digest(owner.identity)&&owner.identity===reading?.identity&&
      boardKey(owner.key)&&owner.key===reading.key?'approved':'review'
  const inspect=(name,target)=>permission==='approved'&&board.state==='complete'?
    check(name,target,board):{status:'blocked'}
  return {permission,reading:board.state,map:inspect('map',map),mcp:inspect('mcp',mcp)}
}
