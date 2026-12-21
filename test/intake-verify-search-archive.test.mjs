import {test} from 'node:test'
import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {existsSync,mkdirSync,mkdtempSync,readFileSync,realpathSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {fileURLToPath} from 'node:url'
import {sha} from '../catalog-source.mjs'
import {verifySearchArchive} from '../intake/verify-search-archive.mjs'

const script=fileURLToPath(new URL('../intake/verify-search-archive.mjs',import.meta.url))
const reader=fileURLToPath(new URL('../catalog-source.mjs',import.meta.url))
const failure='Search archive verification failed'
const built='2026-03-01T10:00:00.123Z',marker='PRIVATE_SYNTHETIC'
const board=region=>({kind:'employer_board',ats:'test',board:marker,region})
const owners=[board('us'),board('eu'),{kind:'portal',provider:'test'},board('empty')]
function sourceKey(source){
  if(source.kind==='portal')return 'portal\n'+source.provider
  return ['board',source.ats,source.region,source.board.toLowerCase()].join('\n')
}
const card=(owner,hex,active)=>({
  id:'jc_'+hex,source:{...owners[owner],posting_id:hex},listing:{state:active?'listed':'not_listed'},
  title:marker+' 雪',url:'https://synthetic.invalid/'+marker
})
const sample=[card(0,'00'+'f'.repeat(22),true),card(0,'0'.repeat(24),false),
  card(1,'f'.repeat(24),false),card(2,'80'+'0'.repeat(22),true)]
// Source records are reserialized by the store. Card lines are not.
const line=row=>' '+JSON.stringify(row).replace('雪','\\u96ea')+' '
const body=rows=>rows.map(row=>line(row)+'\n').join('')
const file=(f,kind,part)=>join(f.directory,kind,part.prefix+'.'+part.sha256+'.ndjson')
function fragment(f,kind,i,bytes,n){
  const part={prefix:i.toString(16).padStart(2,'0'),sha256:sha(bytes),bytes:Buffer.byteLength(bytes),[kind]:n}
  writeFileSync(file(f,kind,part),bytes)
  return part
}
function edit(f,change){
  const db=new DatabaseSync(f.database)
  try{
    db.exec('BEGIN')
    if(typeof change==='function')change(db)
    else db.exec(change)
    db.exec('COMMIT')
  }finally{db.close()}
}
function save(f){
  const bytes=JSON.stringify(f.index)+'\n'
  writeFileSync(join(f.directory,'index.json'),bytes)
  writeFileSync(join(f.directory,'join-summary.json'),JSON.stringify(f.summary))
  f.digest=sha(bytes)
}

function fixture(t,cards=sample){
  // Match the physical paths Node resolves for imports under --permission.
  const root=realpathSync(mkdtempSync(join(tmpdir(),marker+' #? ')))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const f={directory:join(root,'joined'),database:join(root,'search.sqlite'),registryRoot:join(root,'registry')}
  mkdirSync(join(f.registryRoot,'contracts/03-index'),{recursive:true})
  writeFileSync(join(f.registryRoot,'contracts/03-index/rules.mjs'),'export '+sourceKey.toString())
  function parts(kind,rows,key){
    mkdirSync(join(f.directory,kind),{recursive:true})
    const groups=Map.groupBy(rows,key)
    return Array.from({length:256},(_,i)=>{
      const group=groups.get(i)??[]
      return fragment(f,kind,i,body(group),group.length)
    })
  }
  const active=rows=>rows.filter(c=>c.listing.state==='listed').length
  f.sources=owners.map(owner=>{
    const rows=cards.filter(c=>sourceKey(c.source)===sourceKey(owner))
    return {...owner,listed:active(rows),not_listed:rows.length-active(rows)}
  })
  const sources=f.sources.length,listed=active(cards),withdrawn=cards.length-listed
  f.index={contracts:{index:'2.0',job_card:'1.0'},shard_prefix_length:2,source_prefix_length:2,built_at:built,
    totals:{sources,listed,not_listed:withdrawn,other_states:0},
    source_files:parts('sources',f.sources,(_,i)=>[0,0,128,255][i]),
    shards:parts('cards',cards,c=>parseInt(c.id.slice(3,5),16))}
  f.summary={joined:{sources,cards:cards.length}}
  save(f)
  f.expected={digest:f.digest,built,sources,cards:cards.length,listed,withdrawn}
  edit(f,db=>{
    // Deliberately omit uniqueness constraints. Insert in reverse physical order.
    db.exec(`CREATE TABLE store_state(store_contract,index_contract,job_card_contract,part,parts,phase,
        catalog_version,built_at,cards,listed,sources_rows,sources_end);
      CREATE TABLE sources(version TEXT,position INTEGER,source_key TEXT,record TEXT);
      CREATE INDEX by_position ON sources(version,position);
      CREATE TABLE postings(id TEXT,source_key TEXT,listed,card TEXT,card_sha256 TEXT);
      CREATE INDEX by_id ON postings(id)`)
    db.prepare("INSERT INTO store_state VALUES('0.4','2.0','1.0',0,1,'ready',?,?,?,?,?,?)")
      .run(f.digest,built,cards.length,listed,sources,sources)
    const source=db.prepare('INSERT INTO sources VALUES(?,?,?,?)')
    source.run('0'.repeat(64),0,sourceKey(owners[0]),'stale')
    for(let i=sources-1;i>=0;i--)source.run(f.digest,i,sourceKey(f.sources[i]),JSON.stringify(f.sources[i]))
    const posting=db.prepare('INSERT INTO postings VALUES(?,?,?,?,?)')
    for(const row of cards.toReversed()){
      const text=line(row)
      posting.run(row.id,sourceKey(row.source),Number(row.listing.state==='listed'),text,sha(text))
    }
  })
  return f
}

function rejects(options){
  return assert.rejects(verifySearchArchive(options),error=>{
    assert.equal(error.message,failure)
    assert.equal(error.stack,error.toString())
    return true
  })
}
async function mutations(f,changes){
  const original=readFileSync(f.database)
  for(const change of changes){
    edit(f,change)
    await rejects(f)
    writeFileSync(f.database,original)
  }
  assert.deepEqual(await verifySearchArchive(f),f.expected)
}

test('all sources, both states, exact lines, edge IDs and only the pinned version',async t=>{
  for(const cards of [sample,[sample[2]],[]]){
    const f=fixture(t,cards),before=readFileSync(f.database)
    assert.deepEqual(await verifySearchArchive(f),f.expected)
    assert.deepEqual(readFileSync(f.database),before)
  }
})

test('require one complete store header and the actual lowercase index digest',async t=>{
  const f=fixture(t)
  for(const digest of [null,[f.digest],f.digest.toUpperCase(),f.digest.slice(1),'b'.repeat(64)])
    await rejects({...f,digest})
  await mutations(f,[
    'DELETE FROM store_state','INSERT INTO store_state SELECT * FROM store_state',
    ...["store_contract='0.3'","index_contract='1.0'","job_card_contract='0.9'",'part=1','parts=2',
      "phase='loading'","catalog_version='bad'","built_at='2026-03-01T10:00:00Z'",
      'cards=2','listed=4','sources_rows=3','sources_end=5','sources_end=NULL']
      .map(set=>'UPDATE store_state SET '+set)
  ])
  writeFileSync(join(f.directory,'index.json'),JSON.stringify(f.index))
  await rejects(f)
})

test('source versions, positions, keys and serialized records must all match',async t=>{
  const f=fixture(t),where=' WHERE version=(SELECT catalog_version FROM store_state)'
  await mutations(f,[
    'DELETE FROM sources'+where+' AND position=3',
    'INSERT INTO sources SELECT * FROM sources'+where+' AND position=0',
    'UPDATE sources SET position=position+1'+where,
    'UPDATE sources SET position=1-position'+where+' AND position<2',
    'UPDATE sources SET position=0'+where+' AND position=1',
    "UPDATE sources SET version='old'"+where+' AND position=2',
    "UPDATE sources SET source_key='other'"+where+' AND position=3',
    'UPDATE sources SET source_key=CAST(source_key AS BLOB)'+where+' AND position=1',
    'UPDATE sources SET record=CAST(record AS BLOB)'+where+' AND position=0',
    "UPDATE sources SET record=record||' '"+where+' AND position=1',
    "UPDATE sources SET record='{}'"+where+' AND position=2'
  ])
})

test('matching totals cannot hide changed, missing, duplicated or unindexed postings',async t=>{
  const f=fixture(t),retired=" WHERE id='"+sample[2].id+"'"
  await mutations(f,[
    'DELETE FROM postings'+retired,
    "INSERT INTO postings VALUES('outside','',0,'','')",
    'INSERT INTO postings SELECT * FROM postings WHERE rowid=1; DELETE FROM postings WHERE rowid=2',
    'UPDATE postings SET listed=1-listed',
    ...["listed='0'",'listed=2','listed=NULL',"source_key='other'",'source_key=CAST(source_key AS BLOB)',"card='{}'",
      'card=CAST(card AS BLOB)','card_sha256=upper(card_sha256)',"card_sha256='bad'",
      "id='outside'",'id=upper(id)','id=NULL'].map(set=>'UPDATE postings SET '+set+retired),
    ...[JSON.stringify(sample[2]),line({...sample[2],title:'Changed'})].map(text=>db=>
      db.prepare('UPDATE postings SET card=?,card_sha256=?'+retired).run(text,sha(text)))
  ])
})

// Pin both sides to the changed bytes. A stale digest must not mask a bad invariant.
async function repinned(f,change){
  const saved={index:f.index,summary:f.summary,sources:f.sources},bytes=readFileSync(f.database)
  Object.assign(f,structuredClone(saved))
  edit(f,db=>{
    const previous=f.digest
    change(f,db)
    save(f)
    db.prepare('UPDATE store_state SET catalog_version=?').run(f.digest)
    db.prepare('UPDATE sources SET version=? WHERE version=?').run(f.digest,previous)
  })
  await rejects(f)
  Object.assign(f,saved)
  save(f)
  writeFileSync(f.database,bytes)
}

test('check both per-source balances and canonical ownership even when both inputs agree',async t=>{
  const f=fixture(t)
  for(const change of [
    ([a,b])=>{a.listed--;b.listed++},
    ([a,b])=>{a.not_listed--;b.not_listed++},
    ([a,b])=>{b.region=a.region;b.board=a.board.toLowerCase()},
    ([a])=>{a.other_states=1},
    ([a])=>{a.listed='1'}
  ])await repinned(f,({sources,index,digest},db)=>{
    change(sources)
    const rows=sources.slice(0,2)
    index.source_files[0]=fragment(f,'sources',0,body(rows),2)
    rows.forEach((s,i)=>db.prepare('UPDATE sources SET source_key=?,record=? WHERE version=? AND position=?')
      .run(sourceKey(s),JSON.stringify(s),digest,i))
  })
  for(const patch of [
    {id:sample[1].id},{id:'jc_'+'a'.repeat(24)},{id:'jc_00'+'A'.repeat(22)},
    {id:sample[0].id.slice(0,-1)},{listing:{state:'inactive'}},
    ...['unknown','eu'].map(region=>({source:{...sample[0].source,region}}))
  ])await repinned(f,({index},db)=>{
    const changed={...sample[0],...patch},text=line(changed)
    index.shards[0]=fragment(f,'cards',0,body([changed,sample[1]]),2)
    db.prepare('UPDATE postings SET id=?,source_key=?,card=?,card_sha256=? WHERE id=?')
      .run(changed.id,sourceKey(changed.source),text,sha(text),sample[0].id)
  })
  assert.deepEqual(await verifySearchArchive(f),f.expected)
})

test('verify the complete join, both sets of 256 files and the hashes of empty fragments',async t=>{
  const f=fixture(t)
  for(const change of [
    ({index})=>{index.contracts.index='1.0'},({index})=>{index.contracts.job_card='2.0'},
    ({index})=>{index.totals.other_states=1},({index})=>{index.totals.cards=5},
    ({index})=>{index.source_prefix_length=1},({index})=>{index.shard_prefix_length=1},
    ({summary})=>{summary.joined.cards++},({summary})=>{summary.joined.sources++},
    ({index},db)=>{
      index.built_at='2026-02-30T00:00:00Z'
      db.prepare('UPDATE store_state SET built_at=?').run(index.built_at)
    }
  ])await repinned(f,change)
  for(const [kind,name] of [['sources','source_files'],['cards','shards']]){
    const file0=file(f,kind,f.index[name][0]),original=readFileSync(file0)
    writeFileSync(file0,original.toString().replace(marker,'X'.repeat(marker.length)))
    await rejects(f)
    writeFileSync(file0,original)
    for(const change of [
      parts=>parts.pop(),parts=>{parts[1].prefix='02'},parts=>{parts[1].bytes=1},
      parts=>{parts[1].sha256='0'.repeat(64);writeFileSync(file(f,kind,parts[1]),'')},
      parts=>{parts[0][kind]--;parts[1][kind]++},
      parts=>{parts[1]=fragment(f,kind,1,'\n',0)},
      parts=>{parts[0]=fragment(f,kind,0,Buffer.from([0xff,10,0x7b,0x7d,10]),2)}
    ])await repinned(f,({index})=>change(index[name]))
  }
  assert.deepEqual(await verifySearchArchive(f),f.expected)
})

test('invalid UTF-8 cannot impersonate a genuine replacement character in a withdrawn card',async t=>{
  const row={...sample[2],title:marker+'\uFFFD'},f=fixture(t,[row])
  const corrupt=Buffer.from(line(row).replace('\uFFFD','!'))
  corrupt[corrupt.indexOf('!')]=0xff
  assert.equal(corrupt.toString(),line(row))
  assert.deepEqual(await verifySearchArchive(f),f.expected)
  await repinned(f,({index})=>{
    index.shards[255]=fragment(f,'cards',255,Buffer.concat([corrupt,Buffer.from('\n')]),1)
  })
  await mutations(f,[db=>db.prepare('UPDATE postings SET card=CAST(? AS TEXT)').run(corrupt)])
})

test('one read-only snapshot closes on success, bad header and interrupted iteration',async t=>{
  const good=fixture(t),early=fixture(t),late=fixture(t)
  edit(early,"UPDATE store_state SET phase='loading'")
  edit(late,"UPDATE postings SET card='changed' WHERE listed=0")
  const {close}=DatabaseSync.prototype,closed=[]
  t.mock.method(DatabaseSync.prototype,'close',function(){
    try{
      assert.equal(this.isTransaction,true)
      assert.equal(this.prepare('PRAGMA query_only').get().query_only,1)
      this.exec('PRAGMA query_only=OFF')
      assert.throws(()=>this.exec('DELETE FROM postings WHERE 0'),/readonly/i)
      closed.push(this)
    }finally{close.call(this)}
  })
  await rejects(early)
  await rejects(late)
  assert.deepEqual(await verifySearchArchive(good),good.expected)
  assert.equal(closed.length,3)
  for(const db of closed)assert.equal(db.isOpen,false)
})

test('import is silent, CLI returns only totals and errors disclose no paths, keys or content',async t=>{
  const f=fixture(t),{directory,database,digest,registryRoot}=f
  const missing=database+'-missing',args=[directory,database,digest]
  for(const input of [null,{}, {get directory(){throw Error(marker)}},
    {...f,directory:missing},{...f,database:missing},{...f,registryRoot:missing}])await rejects(input)
  assert.equal(existsSync(missing),false)
  const scriptReads=[script,reader,directory,database,registryRoot]
  const run=(argv,env={MAP_REGISTRY_ROOT:registryRoot})=>spawnSync(process.execPath,[
    '--permission',...scriptReads.map(file=>'--allow-fs-read='+file),...argv
  ],{env,encoding:'utf8',cwd:directory})
  const url=new URL('../intake/verify-search-archive.mjs',import.meta.url)
  const imported=run(['--input-type=module','-e','await import('+JSON.stringify(url.href)+')'],{})
  assert.equal(imported.status,0,imported.stderr)
  assert.equal(imported.stdout+imported.stderr,'')
  const result=run([script,...args])
  assert.equal(result.status,0,result.stderr)
  assert.equal(result.stderr,'')
  assert.equal(result.stdout,JSON.stringify(f.expected)+'\n')
  function fails(argv,env){
    const result=run([script,...argv],env)
    assert.equal(result.status,1)
    assert.equal(result.stdout,'')
    assert.equal(result.stderr,failure+'\n')
  }
  fails([])
  fails([...args,marker])
  fails(args,{})
  fails([directory,missing,digest])
  fails([directory,database,'0'.repeat(64)])
  edit(f,"UPDATE postings SET card='PRIVATE_SYNTHETIC' WHERE listed=0")
  fails(args)
  writeFileSync(join(directory,'index.json'),marker)
  fails(args)
  assert.equal(existsSync(missing),false)
})

test('indexed shard scans stay bounded across all prefixes, including withdrawals',async t=>{
  const n=8192,rows=Array.from({length:n},(_,i)=>
    card(i%3,(i%256).toString(16).padStart(2,'0')+i.toString(16).padStart(22,'0'),i%4!==0))
  const f=fixture(t,rows)
  const {prepare,close}=DatabaseSync.prototype,statements=[],stats=[]
  t.mock.method(DatabaseSync.prototype,'prepare',function(sql){
    const stmt=prepare.call(this,sql)
    if(/\bpostings\b/i.test(sql))statements.push(stmt)
    return stmt
  })
  t.mock.method(DatabaseSync.prototype,'close',function(){
    try{
      for(const stmt of statements)stats.push({
        runs:stmt.stat('run'),scans:stmt.stat('fullscanStep'),sorts:stmt.stat('sort')
      })
    }finally{close.call(this)}
  })
  assert.deepEqual(await verifySearchArchive(f),f.expected)
  assert.deepEqual(stats,[{runs:1,scans:0,sorts:0},{runs:256,scans:0,sorts:0}])
})
