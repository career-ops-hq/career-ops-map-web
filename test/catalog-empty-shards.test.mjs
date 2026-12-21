import {test} from 'node:test'
import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {existsSync,mkdirSync,mkdtempSync,readFileSync,realpathSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {fileURLToPath} from 'node:url'
import {listedCards,publication,sha} from '../catalog-source.mjs'
import {buildDirectory} from '../intake/registry.mjs'
import {readPresent} from '../intake/operator-turn.mjs'

const built='2026-03-01T10:00:00Z'
const app=fileURLToPath(new URL('../',import.meta.url))
const source=n=>({ats:'synthetic',board:'board-'+n})
const card=(n,state='listed')=>({
  id:'jc_'+n.toString(16).padStart(24,'0'),source:source(n),title:'Role '+n,
  employer:{name:'Café '+n,website:'company'+n+'.example'},url:'https://boards.example/'+n,
  listing:{state,first_seen_at:built},locations:[],posted_on:null
})

function scratch(t){
  const dir=mkdtempSync(join(realpathSync(tmpdir()),'map-shards-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  mkdirSync(join(dir,'cards'))
  return dir
}

const filename=(dir,{prefix,sha256},kind='cards')=>join(dir,kind,prefix+'.'+sha256+'.ndjson')
function shard(dir,body,count,prefix='00',kind='cards'){
  const part={prefix,sha256:sha(body),bytes:Buffer.byteLength(body),[kind]:count}
  writeFileSync(filename(dir,part,kind),body)
  return part
}

test('zero cards require an existing zero-byte file with its own matching digest',t=>{
  const dir=scratch(t),empty=shard(dir,'',0)
  assert.deepEqual([...listedCards(dir,empty)],[])
  const wrong={...empty,sha256:'0'.repeat(64)}
  writeFileSync(filename(dir,wrong),'')
  assert.throws(()=>[...listedCards(dir,wrong)],/Invalid card shard/)
  for(const patch of [{bytes:1},{bytes:'0'},{cards:1}])
    assert.throws(()=>[...listedCards(dir,{...empty,...patch})],/(Invalid card|Partial) shard/)
  for(const patch of [{cards:-1},{cards:'0'},{cards:null},{cards:0.1},
    {sha256:'bad'},{sha256:empty.sha256.toUpperCase()},{prefix:null}])
    assert.throws(()=>[...listedCards(dir,{...empty,...patch})],/Invalid card shard metadata/)
  rmSync(filename(dir,empty))
  assert.throws(()=>[...listedCards(dir,empty)],{code:'ENOENT'})
})

test('whitespace and blank records never become an empty shard or disappear between cards',t=>{
  const dir=scratch(t),line=JSON.stringify(card(1))
  for(const body of [' ','\n','\r\n','\t \n','\n\n','\ufeff']){
    for(const count of [0,1])assert.throws(()=>[...listedCards(dir,shard(dir,body,count))])
  }
  for(const [body,count] of [[line+'\n\n',1],[line+'\n \n',1],['\n'+line,2],[line+'\n\n'+line,3]])
    assert.throws(()=>[...listedCards(dir,shard(dir,body,count))])
})

test('each physical record counts before filtering, including a shard with only delisted cards',t=>{
  const dir=scratch(t),hidden=card(2,'not_listed')
  assert.throws(()=>[...listedCards(dir,shard(dir,JSON.stringify(card(1,'unknown')),1))],/Invalid card state/)
  assert.deepEqual([...listedCards(dir,shard(dir,JSON.stringify(hidden),1))],[])
  for(const suffix of ['','\n','\r\n']){
    const body=[card(3),hidden,card(1)].map(c=>JSON.stringify(c)).join('\r\n')+suffix
    const part=shard(dir,body,3)
    assert.deepEqual([...listedCards(dir,part)],[card(3),card(1)])
    for(const cards of [0,2,4])assert.throws(()=>listedCards(dir,{...part,cards}).next(),/Partial shard/)
    assert.throws(()=>listedCards(dir,{...part,bytes:body.length}).next(),/Invalid card shard/)
    writeFileSync(filename(dir,part),body.replace('Role','Rule'))
    assert.throws(()=>listedCards(dir,part).next(),/Invalid card shard/)
  }
})

test('reject invalid UTF-8, broken JSON and missing listing states without buffering parsed cards',t=>{
  const dir=scratch(t),line=JSON.stringify(card(1))
  const invalid=Buffer.from(line)
  invalid[invalid.indexOf('Role')]=0xff
  for(const body of [invalid,'{','null','{}','{"listing":{}}','{"listing":{"state":" "}}'])
    assert.throws(()=>[...listedCards(dir,shard(dir,body,1))])
  const rows=listedCards(dir,shard(dir,line+'\nprivate record',2))
  assert.deepEqual(rows.next().value,card(1))
  assert.throws(()=>rows.next(),{name:'SyntaxError',message:'Invalid JSON in card shard 00'})
})

function query(file,sql){
  const db=new DatabaseSync(file,{readOnly:true})
  try{
    const statement=db.prepare(sql)
    statement.setReturnArrays(true)
    return statement.all()
  }finally{db.close()}
}

test('a joined build keeps catalog, posting and logo IDs aligned across empty shards',t=>{
  const dir=scratch(t),data=join(dir,'data')
  mkdirSync(data)
  mkdirSync(join(dir,'sources'))
  const index={contracts:{index:'2.0',job_card:'1.0'},built_at:built,shard_prefix_length:2,source_prefix_length:2,
    totals:{sources:4,listed:3,not_listed:1,other_states:0},source_files:[],shards:[]}
  // A small joined publication still has all 256 source and card files.
  for(let n=0;n<256;n++){
    const prefix=n.toString(16).padStart(2,'0')
    const row={...source(n),kind:'employer_board',listed:Number([3,1,5].includes(n))}
    const present=[1,2,3,5].includes(n)
    index.source_files.push(shard(dir,present?JSON.stringify(row)+'\n':'',+present,prefix,'sources'))
    const rows=n===1?[card(3),card(2,'not_listed'),card(1)]:n===41?[card(5)]:[]
    index.shards.push(shard(dir,rows.map(c=>JSON.stringify(c)+'\n').join(''),rows.length,prefix))
  }
  writeFileSync(join(dir,'join-summary.json'),JSON.stringify({joined:{sources:4,cards:4}}))
  const run=(script,...args)=>{
    writeFileSync(join(dir,'index.json'),JSON.stringify(index))
    return spawnSync(process.execPath,['--permission','--allow-fs-read='+app,'--allow-fs-read='+dir,
      '--allow-fs-write='+data,join(app,script),dir,...args],{cwd:dir,env:{},encoding:'utf8'})
  }
  const catalog=join(data,'catalog.sqlite'),logos=join(data,'logos',Date.parse(built)+'.sqlite')
  const empty=index.shards[0]
  index.shards[0]={...empty,sha256:'0'.repeat(64)}
  writeFileSync(filename(dir,index.shards[0]),'')
  const bad=run('build.mjs','--joined')
  assert.notEqual(bad.status,0)
  assert.match(bad.stderr,/Invalid card shard/)
  assert.equal(existsSync(catalog),false)

  index.shards[0]=empty
  const build=run('build.mjs','--joined')
  assert.equal(build.status,0,build.stderr)
  const directory=join(data,'source.sqlite')
  const core={boardURL:s=>'https://jobs.lever.co/'+s.board}
  const parsed=publication(dir)
  assert.equal(parsed.boards.size,4)
  assert.equal(buildDirectory(directory,{dir,...parsed},core).listed,3)
  // Missing URL and no active cards are not permission to re-add a board.
  const second=join(dir,'private-directory.sqlite')
  const missing={...core,boardURL:s=>s.board==='board-2'?null:core.boardURL(s)}
  buildDirectory(second,{dir,...parsed},missing)
  const hidden='board\nsynthetic\n\nboard-2'
  assert.deepEqual(readPresent(second,parsed.hash,[{key:hidden}]),[hidden])
  assert.deepEqual(query(second,'SELECT key FROM source_exclusion'),[[JSON.stringify(['synthetic','board-2',null])]])
  assert.equal(query(second,'SELECT count(*) FROM source')[0][0],3)
  const digest=sha(readFileSync(directory))
  // A whitespace-only shard with correct length, digest and declared
  // zero records must not replace the previously valid source directory.
  for(const [kind,parts] of [['sources',index.source_files],['cards',index.shards]]){
    const first=parts[0]
    parts[0]=shard(dir,' \t\n',0,'00',kind)
    const source={index,dir,hash:parsed.hash}
    assert.throws(()=>buildDirectory(directory,source,core),/Partial shard/)
    if(kind==='sources'){
      writeFileSync(join(dir,'index.json'),JSON.stringify(index))
      assert.throws(()=>publication(dir),/Partial shard/)
    }
    assert.equal(sha(readFileSync(directory)),digest)
    parts[0]=first
  }
  writeFileSync(join(dir,'index.json'),JSON.stringify(index))
  const order=[3,1,5]
  assert.deepEqual(query(catalog,'select rowid,title from card order by rowid'),order.map((n,i)=>[i+1,card(n).title]))
  assert.deepEqual(query(catalog,'select lower(hex(ref)) from posting order by rowid'),order.map(n=>[card(n).id.slice(3)]))
  const brands=()=>query(logos,'select card,domain,label from logos order by card')
  const expected=order.map((n,i)=>[i+1,card(n).employer.website,card(n).employer.name])
  assert.deepEqual(brands(),expected)

  // Standalone backfills cannot rely on build's earlier count check. Even
  // when the listed total matches, a bad physical count must stop replacement.
  const before=sha(readFileSync(logos))
  index.shards[1].cards--
  const failed=run('index-brands.mjs')
  assert.notEqual(failed.status,0)
  assert.match(failed.stderr,/Partial shard/)
  assert.equal(sha(readFileSync(logos)),before)

  // A different edition must still match by exact employer and URL even
  // when its listed cards are in a different order.
  index.built_at='2026-03-02T10:00:00Z'
  const reordered=[card(1),card(2,'not_listed'),card(3)]
  index.shards[1]=shard(dir,reordered.map(c=>JSON.stringify(c)).join('\n'),3,'01')
  const backfill=run('index-brands.mjs')
  assert.equal(backfill.status,0,backfill.stderr)
  assert.deepEqual(brands(),expected)
})
