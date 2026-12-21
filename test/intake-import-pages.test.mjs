import {test} from 'node:test'
import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {createHash} from 'node:crypto'
import {existsSync} from 'node:fs'
import {mkdir,mkdtemp,readdir,readFile,rm,stat,symlink,writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {fileURLToPath,pathToFileURL} from 'node:url'
import {blobSource,importLeads,importPages,localSource} from '../intake/import-leads.mjs'
import {openInbox} from '../intake/store.mjs'

const preview='company-intake-preview',production='company-intake'
const script=fileURLToPath(new URL('../intake/import-leads.mjs',import.meta.url))
const hash=s=>createHash('sha256').update(s).digest('hex')
const token='only-for-the-synthetic-sdk'

function records(count){
  return Array.from({length:count},(_,i)=>{
    const url='https://company'+i+'.example.com/careers'
    const body=JSON.stringify({url,status:i%2?'saved':'unreadable',first_added:'2026-12-19T10:00:00.000Z'})
    return {name:hash(url)+'.json',url,body,etag:'one'}
  }).sort((a,b)=>a.name<b.name?-1:1)
}

async function setup(t){
  const root=await mkdtemp(join(tmpdir(),'map-import-pages-'))
  t.after(()=>rm(root,{recursive:true,force:true}))
  const local=join(root,'source'),dir=join(root,'inbox')
  async function put(rows,prefix=preview,base=local){
    const folder=join(base,prefix)
    await mkdir(folder,{recursive:true})
    await Promise.all(rows.map(({name,body})=>writeFile(join(folder,name),body)))
  }
  function cli(args,extra={},fails=false){
    const env={MAP_IMPORT_LOCAL_DIR:local,MAP_INTAKE_DIR:dir,MAP_IMPORT_EDITION:'fixture',...extra}
    const result=spawnSync(process.execPath,[script,...args],{env,encoding:'utf8'})
    assert.equal(result.status,fails?1:0)
    assert.equal(result.stderr,fails?'Import failed\n':'')
    if(fails)return assert.equal(result.stdout,'')
    return JSON.parse(result.stdout)
  }
  return {root,local,dir,put,cli,options:{dir,source:localSource(local),edition:'first',apply:true}}
}

function inspect(dir){
  const db=new DatabaseSync(join(dir,'inbox.sqlite'),{readOnly:true})
  try{
    return {leads:db.prepare('SELECT * FROM lead ORDER BY url').all(),
      ledger:db.prepare('SELECT count(*) n FROM intake_import').get().n,
      cursor:db.prepare('SELECT cursor FROM intake_scan').get().cursor}
  }finally{db.close()}
}

async function snapshot(dir){
  return Promise.all((await readdir(dir)).sort().map(async name=>{
    const file=join(dir,name)
    return [name,(await stat(file)).mtimeMs,hash(await readFile(file))]
  }))
}

// Cursor order is deliberately unrelated to pathname order.
function fixture(rows){
  const starts=[],reads=rows.map(()=>0)
  const cursors=rows.map((_,i)=>'position/'+(rows.length-i)+'+==')
  const sdk={
    async list({prefix,limit,cursor,token:credential}){
      assert.equal(credential,token)
      assert.equal(prefix,preview+'/')
      const start=cursor===undefined?0:cursors.indexOf(cursor)
      assert.ok(start>=0)
      starts.push(start)
      const blobs=rows.slice(start,start+limit).map(({name,body,etag})=>({
        pathname:prefix+name,size:Buffer.byteLength(body),etag
      }))
      return {blobs,hasMore:start+limit<rows.length,cursor:cursors[start+limit]}
    },
    async get(pathname,options){
      assert.deepEqual(options,{access:'private',token,headers:{'accept-encoding':'identity'}})
      const i=rows.findIndex(row=>preview+'/'+row.name===pathname)
      assert.ok(i>=0)
      reads[i]++
      const {body,etag}=rows[i]
      return {statusCode:200,blob:{pathname,etag},stream:new Blob([body]).stream()}
    }
  }
  return {sdk,reads,starts,cursors,source:()=>blobSource(sdk,token)}
}

test('separate CLI runs finish a bounded pass, then find an earlier key without redownloading the rest',async t=>{
  const {put,local,dir,cli}=await setup(t)
  const [early,...initial]=records(68)
  await put(initial)
  const args=['--local','--apply']
  assert.deepEqual(cli(args,{MAP_IMPORT_PAGES:'2'}),{
    pages:2,examined:50,accepted:50,rejected:0,skipped:0,hasMore:true,applied:true})
  assert.equal(inspect(dir).ledger,50)
  await put([early])
  const originals=await snapshot(join(local,preview))
  assert.deepEqual(cli(args,{MAP_IMPORT_PAGES:'10'}),{
    pages:1,examined:17,accepted:17,rejected:0,skipped:0,hasMore:false,applied:true})
  assert.equal(inspect(dir).cursor,null)
  assert.deepEqual(cli(args,{MAP_IMPORT_PAGES:'3'}),{
    pages:3,examined:68,accepted:1,rejected:0,skipped:67,hasMore:false,applied:true})
  const {leads,ledger}=inspect(dir)
  assert.equal(ledger,68)
  assert.deepEqual(leads.map(row=>row.url),[early,...initial].map(row=>row.url).sort())
  assert.ok(leads.every(row=>row.state==='queued'))
  assert.deepEqual(await snapshot(join(local,preview)),originals)
})

test('a stream failure replays only the unfinished part of the page and preserves a review receipt',async t=>{
  const {options,dir}=await setup(t),rows=records(13)
  rows[4].body='{}'
  const {source,sdk,starts,reads,cursors}=fixture(rows)
  const get=sdk.get
  const run=()=>importPages({...options,source:source(),maxPages:5,limit:5,edition:'later'})
  sdk.get=async(...args)=>{
    const result=await get(...args)
    if(args[0].endsWith(rows[7].name))result.stream=new ReadableStream({
      pull(controller){controller.error(Error('Interrupted'))}
    })
    return result
  }
  await assert.rejects(importPages({...options,source:source(),maxPages:5,limit:5}),/Interrupted/)
  const before=inspect(dir)
  assert.equal(before.ledger,7)
  assert.equal(before.leads.length,6)
  assert.equal(before.cursor,cursors[5])
  const inbox=openInbox(dir)
  const job=inbox.take()
  inbox.step(job,'review',{reason:'unsupported'})
  inbox.close()
  const receipt=inspect(dir).leads.find(row=>row.ticket===job.ticket)
  sdk.get=get
  assert.deepEqual(await run(),{examined:8,skipped:2,accepted:6,rejected:0,pages:2,hasMore:false,applied:true})
  assert.deepEqual(starts,[0,5,5,10])
  assert.deepEqual(reads,rows.map((_,i)=>i===7?2:1))
  assert.equal((await run()).skipped,13)
  rows.find(row=>row.url===job.url).etag='two'
  assert.equal((await run()).accepted,1)
  const after=inspect(dir)
  assert.equal(after.ledger,13)
  assert.equal(after.leads.length,12)
  assert.deepEqual(after.leads.find(row=>row.ticket===job.ticket),receipt)
  assert.equal((await readFile(join(dir,'inbox.sqlite'))).includes(token),false)
})

test('a process exit leaves the previous cursor usable and releases the exclusive importer lock',async t=>{
  const {put,local,dir,options}=await setup(t)
  await put(records(11))
  const child=spawnSync(process.execPath,['--input-type=module','-e',[
    "import {localSource,importPages} from "+JSON.stringify(pathToFileURL(script).href),
    "const source=localSource(process.env.LOCAL),get=source.get",
    "let count=0",
    "source.get=(...args)=>{if(++count===8)process.exit(23);return get(...args)}",
    "await importPages({source,dir:process.env.INBOX,edition:'first',limit:5,maxPages:3,apply:true})"
  ].join('\n')],{env:{LOCAL:local,INBOX:dir}})
  assert.equal(child.status,23)
  assert.equal(inspect(dir).ledger,7)
  assert.deepEqual(await importPages({...options,limit:5,maxPages:3}),{
    examined:6,skipped:2,accepted:4,rejected:0,pages:2,hasMore:false,applied:true})
  assert.equal(inspect(dir).leads.length,11)
})

test('a lost checkpoint write and an expired listing can be retried or restarted without erasing the ledger',async t=>{
  const {options,dir}=await setup(t)
  const {source,reads,sdk,cursors}=fixture(records(8))
  const run=(extra={})=>importPages({...options,source:source(),limit:3,...extra})
  await run()
  const db=new DatabaseSync(join(dir,'inbox.sqlite'))
  try{
    db.exec('CREATE TRIGGER blocked BEFORE UPDATE ON intake_scan BEGIN SELECT RAISE(IGNORE); END')
    await assert.rejects(run(),/Checkpoint/)
    db.exec('DROP TRIGGER blocked')
  }finally{db.close()}
  assert.equal(inspect(dir).ledger,6)
  assert.equal(inspect(dir).cursor,cursors[3])
  assert.equal((await run()).skipped,3)
  const list=sdk.list
  sdk.list=async options=>{
    if(options.cursor===cursors[6])throw Error('Expired')
    return list(options)
  }
  await assert.rejects(run(),/Expired/)
  assert.equal(inspect(dir).cursor,cursors[6])
  assert.equal((await run({restart:true})).skipped,3)
  sdk.list=list
  assert.equal((await run({maxPages:4})).accepted,2)
  assert.deepEqual(reads,Array(8).fill(1))
  assert.equal(inspect(dir).cursor,null)
})

test('a dry run neither creates an inbox nor changes a closed WAL database, its wake file or its cursor',async t=>{
  const {dir,put,cli}=await setup(t)
  await put(records(9))
  const env={MAP_IMPORT_LIMIT:'4'}
  assert.deepEqual(cli(['--local','--dry-run'],env),{
    examined:4,accepted:4,skipped:0,rejected:0,hasMore:true,pages:1,applied:false})
  assert.equal(existsSync(dir),false)
  cli(['--local','--apply'],env)
  const before=await snapshot(dir)
  assert.deepEqual(cli(['--local'],{...env,MAP_IMPORT_PAGES:'3'}),{
    examined:5,accepted:5,skipped:0,rejected:0,hasMore:false,pages:2,applied:false})
  assert.equal(cli(['--local','--restart','--dry-run'],env).skipped,4)
  assert.deepEqual(await snapshot(dir),before)
  assert.equal(cli(['--local','--apply'],env).accepted,4)
  assert.equal(inspect(dir).ledger,8)
})

test('environment and store bindings precede listing, including previews and explicit restarts',async t=>{
  const {root,put,dir,options}=await setup(t)
  const rows=records(4),other=join(root,'other')
  await put(rows)
  await put(rows,production)
  await put(rows,preview,other)
  await importPages({...options,limit:1})
  const before=inspect(dir)
  let calls=0
  const sdk={list(){calls++},get(){calls++}}
  for(const apply of [true,false]){
    const base={...options,apply,restart:true}
    await assert.rejects(importPages({...base,prefix:production}),/explicit confirmation/)
    await assert.rejects(importPages({...base,production:true}),/explicit confirmation/)
    await assert.rejects(importPages({...base,prefix:production,production:true}),/another environment/)
    await assert.rejects(importPages({...base,source:localSource(other)}),/another store/)
    await assert.rejects(importPages({...base,source:blobSource(sdk,token)}),/another store/)
  }
  assert.deepEqual(inspect(dir),before)
  const separate=join(root,'separate')
  assert.equal((await importPages({...options,dir:separate,prefix:production,production:true})).accepted,4)
  assert.notEqual(inspect(separate).leads[0].ticket,before.leads[0].ticket)
  const remote={...options,dir:join(root,'remote'),limit:1}
  await importPages({...remote,source:fixture(rows).source()})
  await assert.rejects(importPages({...remote,source:blobSource(sdk,'other-synthetic-store')}),/another store/)
  assert.equal(calls,0)
})

test('invalid configurations and public runtimes produce only a generic CLI failure',async t=>{
  const {put,dir,cli}=await setup(t)
  await put(records(2))
  await put(records(2),production)
  const args=['--local','--apply']
  for(const name of ['MAP_SITE_ORIGIN','MAP_API_ORIGIN','MAP_BUNDLE_FILE','VERCEL','AWS_LAMBDA_FUNCTION_NAME',
    'MAP_IMPORT_CURSOR'])cli(args,{[name]:'private-fixture'},true)
  for(const extra of [{MAP_IMPORT_LIMIT:'26'},{MAP_IMPORT_PAGES:'0'},{MAP_IMPORT_PAGES:'11'},
    {MAP_IMPORT_PREFIX:production},{MAP_IMPORT_LOCAL_DIR:''},{MAP_IMPORT_PREFIX:'unknown'}])cli(args,extra,true)
  for(const flag of ['--production','--local','--dry-run','--unknown'])cli([...args,flag],{},true)
  cli(['--apply'],{},true)
  cli(['--local','--dry-run'],{MAP_IMPORT_PREFIX:production},true)
  assert.equal(existsSync(dir),false)
  assert.equal(cli([...args,'--production'],{MAP_IMPORT_PREFIX:production}).accepted,2)
  cli(args,{},true)
})

test('the first failed listing cannot pin the inbox to an unusable credential',async t=>{
  const {options,dir}=await setup(t)
  const source=blobSource({async list(){throw Error('Unavailable')}},'synthetic-bad-token')
  await assert.rejects(importPages({...options,source}),/Unavailable/)
  assert.equal((await importPages({...options,source:fixture(records(1)).source()})).accepted,1)
  assert.equal(inspect(dir).ledger,1)
})

test('malformed, cross-environment and repeating SDK pages never advance the saved cursor',async t=>{
  const {options,dir}=await setup(t)
  const {source,sdk,cursors,reads}=fixture(records(6))
  const run=(extra={})=>importPages({...options,source:source(),limit:2,...extra})
  await run()
  const list=sdk.list,previous=inspect(dir)
  for(const change of [{cursor:''},{cursor:123},{cursor:'x'.repeat(4097)},{cursor:cursors[2]},
    {hasMore:undefined},{hasMore:'false'},{blobs:[{},{},{}]},
    {blobs:[{pathname:production+'/other.json'}]}]){
    sdk.list=async params=>({...await list(params),...change})
    await assert.rejects(run(),/Invalid source page/)
    assert.deepEqual(inspect(dir),previous)
  }
  sdk.list=async params=>params.cursor===cursors[4]?
    {...await list(params),hasMore:true,cursor:cursors[2]}:list(params)
  await assert.rejects(run({maxPages:3}),/Invalid source page/)
  assert.equal(inspect(dir).cursor,cursors[4])
  assert.deepEqual(reads,[1,1,1,1,0,0])
  sdk.list=list
  assert.equal((await run()).accepted,2)
})

test('the single-page API works beside the saved scan and overlapping imports cannot race it',async t=>{
  const {options,put,dir}=await setup(t)
  await put(records(7))
  const first=await importLeads({...options,limit:2})
  assert.ok(first.cursor)
  assert.equal((await importPages({...options,limit:2})).skipped,2)
  await importLeads({...options,limit:1,cursor:first.cursor})
  assert.equal(inspect(dir).cursor,first.cursor)
  const {source}=options
  const pause=Promise.withResolvers(),started=Promise.withResolvers()
  const held=importPages({...options,limit:2,source:{...source,async list(params){
    started.resolve()
    await pause.promise
    return source.list(params)
  }}})
  await started.promise
  try{
    await assert.rejects(importPages(options),/locked/)
    const inbox=openInbox(dir)
    try{assert.ok(inbox.take())}finally{inbox.close()}
  }finally{pause.resolve()}
  assert.equal((await held).skipped,1)
  assert.equal((await importPages(options)).accepted,3)
  assert.equal(inspect(dir).ledger,7)
})

test('a replaced local file remains retryable and aliases cannot turn a source into an inbox',async t=>{
  const {options,put,local,dir,root}=await setup(t)
  const rows=records(2)
  await put(rows)
  const alias=join(root,'alias')
  await symlink(local,alias)
  for(const target of [local,join(local,preview),join(alias,'missing')])
    await assert.rejects(importPages({...options,dir:target}),/Separate local/)
  await symlink(join(local,preview),join(local,production))
  await assert.rejects(importPages({...options,prefix:production,production:true}),/Separate local/)
  const {source}=options
  const replace={...source,async get(pathname){
    await writeFile(join(local,pathname),'{}')
    return source.get(pathname)
  }}
  await assert.rejects(importPages({...options,source:replace}),/changed/)
  assert.equal(inspect(dir).ledger,0)
  await put(rows)
  assert.equal((await importPages({...options,source:localSource(alias)})).accepted,2)
})

test('legacy ledger entries and active worker claims survive migration and a manual restart',async t=>{
  const {options,dir}=await setup(t),rows=records(5)
  const {sdk,source,reads}=fixture(rows)
  // Simulate the original schema, which only knew the environment.
  const legacy={list:opts=>sdk.list({...opts,token}),get:(path,opts)=>sdk.get(path,{...opts,token,headers:{'accept-encoding':'identity'}})}
  await importLeads({...options,source:legacy,limit:2})
  const inbox=openInbox(dir)
  try{
    const job=inbox.take(),run=extra=>importPages({...options,source:source(),limit:3,...extra})
    assert.equal((await run({apply:false})).skipped,2)
    assert.equal((await run()).skipped,2)
    const db=new DatabaseSync(join(dir,'inbox.sqlite'))
    try{
      // The dry run must see the latest committed WAL frames.
      assert.equal((await run({apply:false})).examined,2)
      db.exec("UPDATE intake_scan SET cursor=''")
      await assert.rejects(run(),/Invalid import cursor/)
      assert.equal((await run({restart:true})).skipped,3)
    }finally{db.close()}
    await assert.rejects(importLeads({...options,source:legacy}),/bound source/)
    assert.equal((await run()).accepted,2)
    assert.deepEqual(reads,[1,1,2,2,2])
    const claimed=inspect(dir).leads.find(row=>row.ticket===job.ticket)
    assert.equal(claimed.lease,job.lease)
    assert.equal(claimed.state,'finding')
  }finally{inbox.close()}
})

test('an overlapping SDK page has the same counts in a dry run and an applied pass',async t=>{
  const {options,dir}=await setup(t),rows=records(3)
  const {source,reads}=fixture([rows[0],rows[1],rows[1],rows[2]])
  const run=apply=>importPages({...options,source:source(),limit:2,maxPages:2,apply})
  const dry=await run(false)
  assert.equal(existsSync(dir),false)
  assert.equal(dry.skipped,1)
  assert.deepEqual(await run(true),{...dry,applied:true})
  assert.deepEqual(reads,[2,2,0,2])
  assert.equal(inspect(dir).ledger,3)
})

test('an empty last page terminates once and invalid budgets never reach a source',async t=>{
  const {options,dir}=await setup(t),{source,starts}=fixture([])
  for(const invalid of [{limit:0},{limit:26},{maxPages:0},{maxPages:11},{maxPages:1.5},
    {maxPages:Infinity},{cursor:'foreign'},{apply:'false'},{restart:'true'}])
    await assert.rejects(importPages({...options,source:source(),...invalid}))
  assert.equal(existsSync(dir),false)
  assert.deepEqual(starts,[])
  assert.deepEqual(await importPages({...options,source:source(),maxPages:10}),{
    examined:0,skipped:0,accepted:0,rejected:0,pages:1,hasMore:false,applied:true})
  assert.deepEqual(starts,[0])
})

test('unreadable saved state is not treated as an empty inbox',async t=>{
  const {options,dir}=await setup(t),{source,starts}=fixture(records(2))
  await mkdir(dir)
  await writeFile(join(dir,'inbox.sqlite'),'invalid fixture'.repeat(100))
  const before=await snapshot(dir)
  await assert.rejects(importPages({...options,source:source(),apply:false}))
  assert.deepEqual(await snapshot(dir),before)
  await assert.rejects(importPages({...options,source:source()}))
  assert.deepEqual(starts,[])
})

test('the maximum budget stops at 250 objects and changing the next page size loses no keys',async t=>{
  const {options,dir,put,local}=await setup(t)
  const [early,...initial]=records(257)
  await put(initial)
  let reads=0
  const run=limit=>{
    const source=localSource(local),get=source.get
    source.get=async(...args)=>{reads++;return get(...args)}
    return importPages({...options,source,limit,maxPages:10})
  }
  assert.deepEqual(await run(25),{examined:250,skipped:0,accepted:250,rejected:0,pages:10,hasMore:true,applied:true})
  await put([early])
  assert.deepEqual(await run(3),{examined:6,skipped:0,accepted:6,rejected:0,pages:2,hasMore:false,applied:true})
  assert.equal((await run(25)).accepted,1)
  assert.equal((await run(25)).skipped,7)
  assert.equal(reads,257)
  const {leads,ledger,cursor}=inspect(dir)
  assert.equal(leads.length,257)
  assert.equal(ledger,257)
  assert.equal(cursor,null)
})
