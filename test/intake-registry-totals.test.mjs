import {test} from 'node:test'
import assert from 'node:assert/strict'
import {hash} from 'node:crypto'
import {chmodSync,copyFileSync,linkSync,lstatSync,mkdtempSync,readdirSync,readFileSync,
  realpathSync,renameSync,rmSync,symlinkSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {dirname,join} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {openRegistryLedger,registryDeliveryDigest} from '../intake/registry-ledger.mjs'
import {registryTotals} from '../intake/registry-totals.mjs'

const first='2024-02-29',second='2025-03-01',third='2026-12-20',last='2026-12-21'
const receipt='b'.repeat(64)
function fixture(t){
  t.mock.timers.enable({apis:['Date'],now:0})
  const dir=mkdtempSync(join(realpathSync.native(tmpdir()),'private-totals-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const file=join(dir,'synthetic #?%.sqlite')
  writeFileSync(file,'',{flag:'wx',mode:0o600})
  openRegistryLedger(file,{initialize:true}).close()
  return file
}

function reserve(t,file,day,inbox,discovery){
  t.mock.timers.setTime(Date.parse(day+'T23:59:59Z'))
  const batch={day,count:inbox+discovery,inbox:'',public:''}
  const entries=Array.from({length:batch.count},(_,i)=>{
    const name='Synthetic'+day+'-'+String(i).padStart(3,'0')
    const url='https://boards.example/'+name,origin=i<inbox?'inbox':'public'
    const evidence='https://synthetic.example/careers'
    const source=origin==='inbox'?'buzón web o CLI de career-ops':evidence
    batch[origin]+=[url,name,source].join('\t')+'\n'
    return {key:'board\nashby\n\n'+name,url,name,origin,...(origin==='public'?{evidence}:{})}
  })
  const input={batch,entries,policy:'a'.repeat(64)}
  const ledger=openRegistryLedger(file)
  try{return ledger.reserve(input,registryDeliveryDigest(input))}finally{ledger.close()}
}
function acknowledge(file,id,proof=receipt){
  const ledger=openRegistryLedger(file)
  try{ledger.acknowledge(id,proof)}finally{ledger.close()}
}

// Include directory changes to catch a sidecar created and removed in one read.
function inventory(dir){
  const stat=path=>lstatSync(path,{bigint:true})
  return [stat(dir).ctimeNs,...readdirSync(dir).sort().map(name=>{
    const path=join(dir,name),s=stat(path)
    return [name,s.ino,s.mode,s.ctimeNs,s.isFile()?hash('sha256',readFileSync(path)):null]
  })]
}
function read(file,through=last){
  const dir=dirname(file),before=inventory(dir)
  try{return registryTotals(file,through)}finally{assert.deepEqual(inventory(dir),before)}
}
function unavailable(run){
  assert.throws(run,error=>{
    assert.equal(error.message,'Registry totals unavailable')
    assert.equal(error.stack,error.toString())
    assert.equal(error.cause,undefined)
    assert.deepEqual(Object.keys(error),[])
    return true
  })
}
function edit(file,run){
  const db=new DatabaseSync(file,{timeout:0})
  try{run(db)}finally{db.close()}
}
function damaged(file,changes){
  const copy=join(dirname(file),'broken.sqlite')
  for(const change of changes){
    copyFileSync(file,copy)
    edit(copy,db=>{
      db.exec('PRAGMA foreign_keys=OFF; PRAGMA ignore_check_constraints=ON; PRAGMA temp_store=MEMORY')
      if(typeof change==='string')db.exec(change)
      else change(db)
    })
    unavailable(()=>read(copy))
  }
}

test('only an initialized empty ledger is omitted and the UTC limit is mandatory',t=>{
  const file=fixture(t)
  assert.equal(read(file,first),undefined)
  for(const day of [undefined,null,0,'','2025-02-29','2024-04-31','2024-13-01','2024-2-29',
    '2024-02-29T00:00:00Z',first+'\n',first+'\0']){
    unavailable(()=>registryTotals(file,day))
  }
  const empty=join(dirname(file),'empty.sqlite')
  unavailable(()=>read(empty))
  writeFileSync(empty,'',{mode:0o600,flag:'wx'})
  unavailable(()=>read(empty))
})

test('a single interrupted reservation survives reopening and an idempotent acknowledgement',t=>{
  const file=fixture(t),id=reserve(t,file,first,0,1)
  const pending={days:0,inbox:0,public:0,pendingDays:1,pending:1,
    latest:{day:first,state:'reserved',inbox:0,public:1}}
  assert.deepEqual(read(file,first),pending)
  assert.deepEqual(read(file,last),pending)
  acknowledge(file,id)
  acknowledge(file,id)
  const confirmed={days:1,inbox:0,public:1,pendingDays:0,pending:0,
    latest:{day:first,state:'acknowledged',inbox:0,public:1}}
  const result=read(file)
  assert.deepEqual(result,confirmed)
  result.latest.inbox=99
  assert.deepEqual(read(file),confirmed)
  unavailable(()=>read(file,'2024-02-28'))
})

test('nonconsecutive days and late receipts count the newest batch exactly once',t=>{
  const file=fixture(t)
  const a=reserve(t,file,first,4,1),b=reserve(t,file,second,200,0)
  acknowledge(file,a)
  assert.deepEqual(read(file,second),{days:1,inbox:4,public:1,pendingDays:1,pending:200,
    latest:{day:second,state:'reserved',inbox:200,public:0}})
  const c=reserve(t,file,third,0,200),d=reserve(t,file,last,1,2)
  acknowledge(file,c,'c'.repeat(64))
  unavailable(()=>read(file,third))
  const latest={day:last,state:'reserved',inbox:1,public:2}
  assert.deepEqual(read(file),{days:2,inbox:4,public:201,pendingDays:2,pending:203,latest})
  acknowledge(file,d,'d'.repeat(64))
  latest.state='acknowledged'
  assert.deepEqual(read(file),{days:3,inbox:5,public:203,pendingDays:1,pending:200,latest})
  acknowledge(file,b,'e'.repeat(64))
  assert.deepEqual(read(file),{days:4,inbox:205,public:203,pendingDays:0,pending:0,latest})
})

test('one query-only transaction projects no private columns and holds the lock until the totals',t=>{
  const file=fixture(t)
  acknowledge(file,reserve(t,file,first,1,0))
  edit(file,writer=>{
    const prepare=DatabaseSync.prototype.prepare
    const connections=new Set(),columns=new Set()
    let observed
    t.mock.method(DatabaseSync.prototype,'prepare',function(sql){
      const statement=prepare.call(this,sql),projection=statement.columns()
      connections.add(this)
      for(const {column} of projection)if(column)columns.add(column)
      if(!observed&&projection.some(c=>c.name==='pendingDays')){
        observed={transaction:this.isTransaction,queryOnly:prepare.call(this,'PRAGMA query_only').get().query_only}
        try{writer.exec('BEGIN EXCLUSIVE; ROLLBACK')}catch(error){observed.busy=error.errcode}
      }
      return statement
    })
    assert.equal(read(file).days,1)
    assert.deepEqual(observed,{transaction:true,queryOnly:1,busy:5})
    assert.deepEqual(columns,new Set(['day','inbox','discovery']))
    assert.equal(connections.size,1)
    assert.equal([...connections][0].isOpen,false)
    writer.exec('BEGIN EXCLUSIVE; ROLLBACK')
  })
})

test('exclusive locks and interrupted updates fail closed until the writer rolls back',t=>{
  const file=fixture(t),id=reserve(t,file,first,1,0)
  edit(file,db=>{
    db.exec('BEGIN EXCLUSIVE')
    unavailable(()=>read(file))
    db.exec('ROLLBACK; BEGIN IMMEDIATE')
    db.prepare('UPDATE delivery SET acknowledgement=?').run(receipt)
    unavailable(()=>read(file))
    db.exec('ROLLBACK')
  })
  assert.equal(read(file).pending,1)
  acknowledge(file,id)
  assert.equal(read(file).days,1)
})

test('a live WAL cannot hide a committed receipt and a closed WAL stays free of sidecars',t=>{
  const file=fixture(t)
  reserve(t,file,first,1,0)
  edit(file,db=>{
    assert.equal(db.prepare('PRAGMA journal_mode=WAL').get().journal_mode,'wal')
    db.prepare('UPDATE delivery SET acknowledgement=?').run(receipt)
    assert.ok(lstatSync(file+'-wal').size>0)
    unavailable(()=>read(file))
  })
  assert.equal(readdirSync(dirname(file)).length,1)
  chmodSync(file,0o400)
  assert.deepEqual(read(file),{days:1,inbox:1,public:0,pendingDays:0,pending:0,
    latest:{day:first,state:'acknowledged',inbox:1,public:0}})
})

test('discard an unlocked snapshot when the file is replaced during projection',t=>{
  const file=fixture(t),replacement=join(dirname(file),'replacement.sqlite')
  const id=reserve(t,file,first,1,0)
  edit(file,db=>db.exec('PRAGMA journal_mode=WAL'))
  copyFileSync(file,replacement)
  acknowledge(replacement,id)
  let replaced=false
  const {prepare}=DatabaseSync.prototype
  t.mock.method(DatabaseSync.prototype,'prepare',function(sql){
    const statement=prepare.call(this,sql)
    if(!replaced&&statement.columns().some(c=>c.name==='pendingDays')){
      renameSync(replacement,file)
      replaced=true
    }
    return statement
  })
  unavailable(()=>registryTotals(file,last))
  assert.equal(replaced,true)
  assert.equal(read(file).days,1)
})

test('only absolute private single-link files without recovery artifacts are accepted',t=>{
  const file=fixture(t),dir=dirname(file),alias=join(dir,'alias')
  for(const path of [null,undefined,{},'',':memory:','relative.sqlite','file://'+file,dir,file+'\0']){
    unavailable(()=>registryTotals(path,first))
  }
  linkSync(file,alias)
  for(const path of [file,alias])unavailable(()=>read(path))
  rmSync(alias)
  for(const mode of [0o640,0o604]){
    chmodSync(file,mode)
    unavailable(()=>read(file))
  }
  chmodSync(file,0o400)
  for(const suffix of ['-journal','-wal','-shm']){
    writeFileSync(file+suffix,'synthetic',{flag:'wx'})
    unavailable(()=>read(file))
    rmSync(file+suffix)
  }
  assert.equal(read(file),undefined)
})

test('reject a symbolic ledger and dangling sidecars',t=>{
  if(process.permission&&(!process.permission.has('fs.read')||!process.permission.has('fs.write')))
    return t.skip('Node requires unrestricted file permissions to create symbolic links')
  const file=fixture(t),alias=join(dirname(file),'alias')
  symlinkSync(file,alias)
  unavailable(()=>read(alias))
  rmSync(alias)
  for(const suffix of ['-journal','-wal','-shm']){
    symlinkSync(alias,file+suffix)
    unavailable(()=>read(file))
    rmSync(file+suffix)
  }
})

test('foreign, truncated, extended and incomplete ledgers never look like an empty history',t=>{
  const file=fixture(t),bytes=readFileSync(file)
  damaged(file,['PRAGMA application_id=0','PRAGMA user_version=2','DROP TABLE sent',
    'DROP INDEX sent_day','DROP TABLE delivery; CREATE VIEW delivery AS SELECT 1'])
  for(const content of [Buffer.alloc(500),bytes.subarray(0,-1),Buffer.concat([bytes,Buffer.from([1])])]){
    writeFileSync(file,content)
    unavailable(()=>read(file))
  }
})

test('check every date, seal, receipt, board and address, including embedded NULs',t=>{
  const file=fixture(t)
  acknowledge(file,reserve(t,file,first,1,0))
  reserve(t,file,second,1,0)
  const changes=['2025-02-29','2024-04-31','not-a-date','2024-2-29',first+'\0hidden'].map(day=>db=>{
    for(const table of ['delivery','sent'])db.prepare('UPDATE '+table+' SET day=? WHERE day=?').run(day,first)
  })
  for(const [table,column] of [['delivery','digest'],['delivery','acknowledgement'],['sent','board'],['sent','address']]){
    for(const value of ['','A'.repeat(64),'x'.repeat(64),'a'.repeat(63),receipt+'\0extra','a'.repeat(63)+'\0']){
      changes.push(db=>db.prepare('UPDATE '+table+' SET '+column+'=? WHERE day=?').run(value,first))
    }
  }
  damaged(file,changes)
})

test('daily limits and per-day counts reject orphans and offsetting mismatches',t=>{
  const file=fixture(t)
  reserve(t,file,first,1,0)
  reserve(t,file,second,100,100)
  const extra=day=>db=>db.prepare('INSERT INTO sent VALUES (?,?,?)').run('1'.repeat(64),'2'.repeat(64),day)
  damaged(file,[
    extra(last),
    "DELETE FROM sent WHERE day='2024-02-29'",
    "UPDATE sent SET day='2025-03-01' WHERE day='2024-02-29'",
    "UPDATE delivery SET inbox=-1,discovery=2 WHERE day='2024-02-29'",
    "UPDATE delivery SET inbox=2,discovery=-1 WHERE day='2024-02-29'",
    "UPDATE delivery SET inbox=0 WHERE day='2024-02-29'; DELETE FROM sent WHERE day='2024-02-29'",
    db=>{
      extra(second)(db)
      db.prepare('UPDATE delivery SET discovery=101 WHERE day=?').run(second)
    }
  ])
})

test('a copied application id cannot replace unique constraints or the day reference',t=>{
  const file=fixture(t)
  reserve(t,file,first,1,0)
  reserve(t,file,second,1,0)
  const changes=[]
  for(const [table,column,clause] of [['delivery','day','PRIMARY KEY'],['delivery','digest','UNIQUE'],
    ['sent','board','PRIMARY KEY'],['sent','address','UNIQUE'],['sent','day','REFERENCES delivery(day)']]){
    changes.push(db=>{
      const {sql}=db.prepare('SELECT sql FROM sqlite_schema WHERE name=?').get(table)
      db.exec('CREATE TEMP TABLE saved AS SELECT * FROM '+table+'; DROP TABLE '+table)
      db.exec(sql.replace(clause,'')+'; INSERT INTO '+table+' SELECT * FROM saved')
      if(table==='sent')db.exec('CREATE INDEX sent_day ON sent(day)')
      if(column!=='day')db.exec('UPDATE '+table+' SET '+column+'=(SELECT '+column+' FROM '+table+' LIMIT 1)')
      else if(table==='delivery'){
        // Both claims would individually match the single remaining row.
        db.prepare('DELETE FROM sent WHERE day=?').run(second)
        db.prepare('UPDATE delivery SET day=?').run(first)
      }
    })
  }
  damaged(file,changes)
})
