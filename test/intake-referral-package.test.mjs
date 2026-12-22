import {test} from 'node:test'
import assert from 'node:assert/strict'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {chmodSync,existsSync,linkSync,mkdtempSync,readFileSync,readdirSync,rmSync,statSync,symlinkSync,writeFileSync} from 'node:fs'
import {openRegistryLedger,registryDeliveryDigest} from '../intake/registry-ledger.mjs'
import {referralPackages} from '../intake/referral-package.mjs'

function setup(t){
  const directory=mkdtempSync(join(tmpdir(),'map-referral-'))
  const path=join(directory,'ledger.sqlite')
  writeFileSync(path,'',{mode:0o600})
  const day=new Date().toISOString().slice(0,10)
  const entries=[
    {key:'board\nashby\n\none',url:'https://jobs.example/one',name:'',origin:'inbox'},
    {key:'board\nworkday\n\ntwo/wd5/site',url:'https://careers.example/two',name:'Dos',
      origin:'public',evidence:'https://two.example/careers'}
  ]
  const batch={count:2,day,inbox:entries[0].url+'\t\tbuzón web o CLI de career-ops\n',
    public:entries[1].url+'\tDos\t'+entries[1].evidence+'\n'}
  const data={entries,batch,policy:'4'.repeat(64)}
  const digest=registryDeliveryDigest(data)
  let db=openRegistryLedger(path,{initialize:true})
  const adapter=()=>referralPackages({directory,ledger:db})
  const reopen=()=>{
    db.close()
    db=openRegistryLedger(path)
    return adapter()
  }
  t.after(()=>{db.close();rmSync(directory,{force:true,recursive:true})})
  return {directory,folder:join(directory,digest),day,digest,data,db,adapter,reopen}
}

test('the delivery matches its reservation and never copies the rest of the operator record',t=>{
  const {adapter,folder,day,digest,data,db,reopen}=setup(t)
  const pkg=adapter()
  assert.equal(pkg.status(day),null)
  Object.assign(data.entries[0],{ticket:'private-ticket'})
  assert.equal(pkg.reserve({...data,customer:'never'},digest),digest)
  assert.equal(pkg.status(day).state,'reserved')
  assert(data.entries.every(e=>pkg.known(e)))
  const expected=['inbox.tsv','public.tsv','review.json']
  assert.deepEqual(readdirSync(folder).sort(),expected)
  for(const name of expected){
    const path=join(folder,name)
    assert.equal(statSync(path).mode&0o077,0)
    const text=readFileSync(path,'utf8')
    assert.doesNotMatch(text,/private-ticket|never/)
    if(name.endsWith('.tsv'))assert.equal(text,data.batch[name.split('.')[0]])
  }
  assert.throws(()=>pkg.reserve(data,digest))
  db.acknowledge(digest,'f'.repeat(64))
  const prior=reopen()
  assert.equal(prior.status(day).state,'acknowledged')
  assert.throws(()=>prior.recover(day,digest))
  assert.throws(()=>prior.reserve(data,digest))
})

test('a process interrupted after committing can restore the same bytes without taking another slot',t=>{
  const {directory,digest,folder,db,data,day,reopen}=setup(t)
  const broken=referralPackages({directory,ledger:{...db,reserve(...args){
    db.reserve(...args)
    throw Error('private crash details')
  }}})
  assert.throws(()=>broken.reserve(data,digest),/Inspect the ledger/)
  assert.deepEqual(readdirSync(folder),['review.json'])
  const reader=reopen()
  assert.equal(reader.status(day).state,'reserved')
  assert.throws(()=>reader.recover(day,'b'.repeat(64)))
  assert.deepEqual(reader.recover(day,digest),['inbox.tsv','public.tsv'])
  assert.deepEqual(reader.recover(day,digest),['inbox.tsv','public.tsv'])
  assert.equal(readFileSync(join(folder,'inbox.tsv'),'utf8'),data.batch.inbox)
  assert.equal(readFileSync(join(folder,'public.tsv'),'utf8'),data.batch.public)
  assert.throws(()=>reader.reserve(data,digest))
})

test('a failed transaction before the reservation exposes no TSV and allows an identical fresh check',t=>{
  const {directory,digest,folder,db,data,day,reopen}=setup(t)
  const packageWithFailure=referralPackages({directory,ledger:{...db,reserve(){throw Error()}}})
  assert.throws(()=>packageWithFailure.reserve(data,digest))
  assert.deepEqual(readdirSync(folder),['review.json'])
  const next=reopen()
  assert.equal(next.status(day),null)
  assert.throws(()=>next.recover(day,digest))
  assert.equal(next.reserve(data,digest),digest)
  assert.equal(next.status(day).state,'reserved')
  assert.equal(readFileSync(join(folder,'inbox.tsv'),'utf8'),data.batch.inbox)
})

test('unapproved bytes and partial files cannot replace an operator decision',t=>{
  const {adapter,directory,folder,digest,day,data}=setup(t)
  const pkg=adapter()
  assert.throws(()=>pkg.reserve(data,'f'.repeat(64)))
  assert.equal(existsSync(folder),false)
  chmodSync(directory,0o755)
  assert.throws(()=>pkg.reserve(data,digest))
  assert.equal(pkg.status(day),null)
  chmodSync(directory,0o700)
  pkg.reserve(data,digest)
  const path=join(folder,'public.tsv')
  writeFileSync(path,'incomplete')
  assert.throws(()=>pkg.recover(day,digest))
  assert.equal(readFileSync(path,'utf8'),'incomplete')
  rmSync(path)
  writeFileSync(join(folder,'review.json'),JSON.stringify({...data,policy:'f'.repeat(64)}))
  assert.throws(()=>pkg.recover(day,digest))
  assert.equal(existsSync(path),false)
  assert.equal(pkg.status(day).digest,digest)
})

const receipt='f'.repeat(64)
function confirmedPackage(t){
  const fixture=setup(t)
  const pkg=fixture.adapter()
  pkg.reserve(fixture.data,fixture.digest)
  fixture.db.acknowledge(fixture.digest,receipt)
  return {...fixture,pkg}
}

function unavailable(read){
  assert.throws(read,error=>{
    assert.equal(error.message,'Cannot read acknowledged referral')
    assert.equal(error.stack,error.toString())
    assert.equal(error.cause,undefined)
    assert.deepEqual(Object.keys(error),[])
    return true
  })
}

test('the next day a reopened ledger can read both origins without the ephemeral exports',t=>{
  t.mock.timers.enable({apis:['Date'],now:Date.parse('2026-03-08T23:59:59Z')})
  const {directory,folder,day,digest,data,adapter,db,reopen}=setup(t)
  const expected=structuredClone(data.entries.toReversed())
  Object.assign(data.entries[0],{ticket:'private',evidence:'inbox metadata'})
  Object.assign(data.entries[1],{rank:8,account:'private'})
  const pkg=adapter()
  pkg.reserve({...data,entries:data.entries.toReversed()},digest)
  db.acknowledge(digest,receipt)
  for(const name of ['inbox.tsv','public.tsv'])rmSync(join(folder,name))
  t.mock.timers.tick(2000)
  const reader=reopen()
  const status=reader.status(day)
  assert.equal(status.acknowledgement,receipt)
  const files=()=>readdirSync(directory,{recursive:true}).sort()
  const before=files()
  const snapshot=()=>['ledger.sqlite',join(digest,'review.json')].map(name=>{
    const file=join(directory,name)
    const {ino,mtimeNs,ctimeNs}=statSync(file,{bigint:true})
    return {ino,mtimeNs,ctimeNs,bytes:readFileSync(file)}
  })
  const original=snapshot()
  const rows=reader.acknowledged(day,digest)
  assert.deepEqual(rows,expected)
  const second=reader.acknowledged(day,digest)
  assert.notEqual(rows,second)
  for(const [index,row] of rows.entries())assert.notEqual(row,second[index])
  rows[0].name='Changed'
  rows.pop()
  assert.deepEqual(second,expected)
  assert.deepEqual(reader.acknowledged(day,digest),expected)
  assert.throws(()=>reader.recover(day,digest),/Cannot recover referral/)
  assert.deepEqual(reader.status(day),status)
  assert.equal(reader.status('2026-03-09'),null)
  assert.deepEqual(files(),before)
  assert.deepEqual(snapshot(),original)
})

test('unused and pending days cannot authorize a read or repair a missing export',t=>{
  const {folder,day,digest,data,adapter,db}=setup(t)
  const pkg=adapter()
  const read=()=>pkg.acknowledged(day,digest)
  unavailable(read)
  assert.equal(existsSync(folder),false)
  pkg.reserve(data,digest)
  const tsv=join(folder,'inbox.tsv')
  rmSync(tsv)
  unavailable(read)
  assert.equal(existsSync(tsv),false)
  assert.equal(pkg.status(day).state,'reserved')
  assert.deepEqual(pkg.recover(day,digest),['inbox.tsv','public.tsv'])
  db.acknowledge(digest,receipt)
  rmSync(tsv)
  assert.deepEqual(read(),data.entries)
  assert.equal(existsSync(tsv),false)
  assert.throws(()=>pkg.recover(day,digest),/Cannot recover referral/)
  assert.equal(existsSync(tsv),false)
  unavailable(()=>pkg.acknowledged(day,'b'.repeat(64)))
  unavailable(()=>pkg.acknowledged('2000-01-01',digest))
})

test('a confirmed ledger row alone cannot reconstruct a missing private archive',t=>{
  const {folder,day,digest,data,adapter,db}=setup(t)
  db.reserve(data,digest)
  db.acknowledge(digest,receipt)
  const pkg=adapter()
  unavailable(()=>pkg.acknowledged(day,digest))
  assert.equal(existsSync(folder),false)
  assert.equal(pkg.status(day).state,'acknowledged')
})

test('either channel can be the only nonempty export',t=>{
  for(const origin of ['inbox','public']){
    const {day,data,adapter,db,reopen}=setup(t)
    const entries=data.entries.filter(row=>row.origin===origin)
    const other=origin==='inbox'?'public':'inbox'
    const batch={...data.batch,count:1,[other]:''}
    const input={...data,batch,entries},digest=registryDeliveryDigest(input)
    adapter().reserve(input,digest)
    db.acknowledge(digest,receipt)
    const reader=reopen()
    assert.deepEqual(reader.acknowledged(day,digest),entries)
    const {inbox,discovery}=reader.status(day)
    assert.deepEqual([inbox,discovery],origin==='inbox'?[1,0]:[0,1])
  }
})

test('the day, approval, receipt and individual channel counts must agree with the confirmed package',t=>{
  const {directory,day,digest,data,db}=confirmedPackage(t)
  const status=db.status(day)
  const read=(row,requested=day)=>referralPackages({directory,ledger:{status:()=>row,known:db.known}})
    .acknowledged(requested,digest)
  const anotherDay=day==='2026-03-08'?'2026-03-09':'2026-03-08'
  for(const patch of [
    {day:anotherDay},{digest:'1'.repeat(64)},{state:'reserved'},{state:undefined},
    {inbox:2,discovery:0},{inbox:0,discovery:2},{inbox:'1'},{discovery:null},
    ...[undefined,null,'','private receipt','D'.repeat(64),'a'.repeat(63),[receipt]].map(acknowledgement=>({acknowledgement}))
  ])unavailable(()=>read({...status,...patch}))
  unavailable(()=>read({...status,day:anotherDay},anotherDay))
  assert.deepEqual(read(status),data.entries)
})

test('membership includes the last entry and the receipt stays fixed throughout the read',t=>{
  const {directory,day,digest,data,db}=confirmedPackage(t)
  const status=db.status(day)
  const read=ledger=>referralPackages({directory,ledger}).acknowledged(day,digest)
  const fail=()=>{throw Error('private ledger details '+directory+digest+data.entries[0].url)}
  const seen=[]
  const membership=entry=>{
    seen.push(entry)
    return db.known(entry)
  }
  assert.deepEqual(read({status:db.status,known:membership}),data.entries)
  assert.deepEqual(seen,data.entries.map(({key,url})=>({key,url})))
  for(const result of [false,null,undefined,1,'true',Promise.resolve(false)]){
    let checked=0
    unavailable(()=>read({status:db.status,known(){return ++checked===1?true:result}}))
    assert.equal(checked,2)
  }
  unavailable(()=>read({status:fail,known:membership}))
  unavailable(()=>read({status:db.status,known:fail}))
  for(const patch of [{acknowledgement:'b'.repeat(64)},{state:'reserved'},{inbox:0},{discovery:0}]){
    const changed={...status}
    unavailable(()=>read({status:()=>changed,known(){Object.assign(changed,patch);return true}}))
  }
  assert.deepEqual(db.status(day),status)
})

test('the archive format check leaves pending recovery of identical TSV bytes unchanged',t=>{
  const {folder,day,digest,data,adapter,db}=setup(t)
  const pkg=adapter()
  pkg.reserve(data,digest)
  const path=join(folder,'review.json'),tsv=join(folder,'inbox.tsv')
  const reformatted=readFileSync(path,'utf8').trimEnd()
  writeFileSync(path,reformatted)
  rmSync(tsv)
  assert.deepEqual(pkg.recover(day,digest),['inbox.tsv','public.tsv'])
  assert.equal(readFileSync(tsv,'utf8'),data.batch.inbox)
  db.acknowledge(digest,receipt)
  unavailable(()=>pkg.acknowledged(day,digest))
  assert.equal(readFileSync(path,'utf8'),reformatted)
})

test('a damaged private review never gets rewritten or replaced from the exported TSVs',t=>{
  const {folder,day,digest,pkg}=confirmedPackage(t)
  const read=()=>pkg.acknowledged(day,digest)
  const path=join(folder,'review.json')
  const original=readFileSync(path)
  const changed=edit=>{
    const saved=JSON.parse(original)
    edit(saved)
    return Buffer.from(JSON.stringify(saved)+'\n')
  }
  for(const bytes of [
    Buffer.from('{"private":"incomplete'),original.subarray(0,-2),
    changed(saved=>saved.policy='e'.repeat(64)),
    changed(saved=>saved.entries[0].key+='/other'),
    changed(saved=>saved.entries[1].evidence+='/other'),
    changed(saved=>saved.batch.count--),
    changed(saved=>saved.batch.inbox=''),
    changed(saved=>{
      saved.entries[1].name='Changed'
      saved.batch.public=saved.batch.public.replace('Dos','Changed')
    }),
    changed(saved=>saved.entries[0].ticket='private receipt'),
    changed(saved=>saved.extra='unexpected metadata')
  ]){
    writeFileSync(path,bytes)
    unavailable(read)
    assert.deepEqual(readFileSync(path),bytes)
  }
  rmSync(path)
  unavailable(read)
  assert.equal(existsSync(path),false)
  assert.equal(pkg.status(day).state,'acknowledged')
  assert.deepEqual(readdirSync(folder).sort(),['inbox.tsv','public.tsv'])
})

test('only the single private review file in its original private directories can be read',t=>{
  const {directory,folder,day,digest,data,pkg,db}=confirmedPackage(t)
  const read=()=>pkg.acknowledged(day,digest)
  const path=join(folder,'review.json'),copy=join(directory,'copy')
  for(const target of [directory,folder,path]){
    const mode=statSync(target).mode&0o777
    chmodSync(target,mode|0o044)
    unavailable(read)
    chmodSync(target,mode)
  }
  chmodSync(path,0o400)
  assert.deepEqual(read(),data.entries)
  linkSync(path,copy)
  unavailable(read)
  rmSync(path)
  symlinkSync(copy,path)
  unavailable(read)
  assert.equal(db.status(day).acknowledgement,receipt)
})
