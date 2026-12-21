import {test} from 'node:test'
import assert from 'node:assert/strict'
import {chmodSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {DatabaseSync} from 'node:sqlite'
import {openRegistryLedger,registryDeliveryDigest as digest} from '../intake/registry-ledger.mjs'

const dir=t=>{
  const root=mkdtempSync(join(tmpdir(),'registry-review-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  return join(root,'referrals.sqlite')
}
const file=t=>{
  const path=dir(t)
  writeFileSync(path,'',{flag:'wx',mode:0o600})
  openRegistryLedger(path,{initialize:true}).close()
  return path
}
const day='2026-03-08',second='2026-03-09'
const noon=day=>Date.parse(day+'T12:00:00Z')
const clock=t=>t.mock.timers.enable({apis:['Date'],now:noon(day)})
const inbox='buzón web o CLI de career-ops'
const row=(name,origin='inbox')=>({
  key:'board\nashby\n\n'+name,url:'https://boards.example/'+name,
  name:name==='unverified'?'':name,origin,
  ...(origin==='public'?{evidence:'https://company.example/jobs/'}:{})
})
function delivery(day,entries=[row('one'),row('two','public')]){
  const batch={day,count:entries.length,inbox:'',public:''}
  for(const entry of entries.toSorted((a,b)=>a.key<b.key?-1:1)){
    batch[entry.origin]+=[entry.url,entry.name,entry.evidence??inbox].join('\t')+'\n'
  }
  return {batch,entries,policy:'a'.repeat(64)}
}

test('one claim covers both files and survives interruption between reserving and sending',t=>{
  clock(t)
  const path=file(t)
  const first=openRegistryLedger(path),other=openRegistryLedger(path)
  try{
    const original=delivery(day)
    const id=digest(original)
    assert.equal(first.status(day),null)
    assert.equal(other.known(row('one')),false)
    assert.equal(first.reserve(original,id),id)
    assert.throws(()=>other.reserve(original,id))
    const changed=delivery(day,[row('three')])
    assert.throws(()=>other.reserve(changed,digest(changed)))
    assert.equal(other.known(row('three')),false)
    assert.deepEqual(other.status(day),{day,digest:id,inbox:1,discovery:1,acknowledgement:null,state:'reserved'})
  }finally{first.close();other.close()}
  const reopened=openRegistryLedger(path)
  try{
    const batch=delivery(day)
    assert.throws(()=>reopened.reserve(batch,digest(batch)))
    assert.equal(reopened.known(row('two')),true)
    const proof='b'.repeat(64)
    reopened.acknowledge(digest(batch),proof)
    reopened.acknowledge(digest(batch),proof)
    assert.throws(()=>reopened.acknowledge(digest(batch),'c'.repeat(64)))
    assert.throws(()=>reopened.acknowledge('c'.repeat(64),proof))
    assert.equal(reopened.status(day).state,'acknowledged')
    assert.equal(reopened.status(day).acknowledgement,proof)
  }finally{reopened.close()}
  const bytes=readFileSync(path)
  for(const privateText of ['https://','board\nashby',inbox,'company.example'])
    assert.equal(bytes.includes(privateText),false)
})

test('old boards and address aliases block a later claim without losing the free slot',t=>{
  clock(t)
  const ledger=openRegistryLedger(file(t))
  try{
    const first=delivery(day,[row('z')])
    ledger.reserve(first,digest(first))
    t.mock.timers.setTime(noon(second))
    for(const entry of [{...row('z'),url:row('new').url},{...row('new'),url:row('Z').url}]){
      assert.equal(ledger.known(entry),true)
      const collision=delivery(second,[row('a'),entry])
      assert.throws(()=>ledger.reserve(collision,digest(collision)))
      assert.equal(ledger.known(row('a')),false)
      assert.equal(ledger.status(second),null)
    }
    const next=delivery(second,[row('unverified'),row('a')])
    ledger.reserve(next,digest(next))
    assert.equal(ledger.status(second).inbox,2)
  }finally{ledger.close()}
})

test('approval binds the date, current policy, key, company, exact bytes and attribution',t=>{
  clock(t)
  const ledger=openRegistryLedger(file(t))
  try{
    const original=delivery(day),approval=digest(original)
    for(const change of [
      d=>{d.policy='b'.repeat(64)},
      d=>{d.entries[0].key+='x'},
      d=>{d.entries[1].evidence+='careers'},
      d=>{d.batch.inbox+='injected\n'},
      d=>{d.entries[0].name='Changed'},
      d=>{d.batch.public=''},
      d=>{d.batch.count=3},
      d=>{d.batch.day=second}
    ]){
      const mutated=structuredClone(original)
      change(mutated)
      assert.throws(()=>ledger.reserve(mutated,approval))
    }
    const future=delivery(second)
    assert.throws(()=>ledger.reserve(future,digest(future)))
    assert.equal(ledger.status(day),null)
    assert.equal(ledger.status(second),null)
    const reversed={...original,entries:original.entries.toReversed()}
    assert.equal(digest(reversed),approval)
    ledger.reserve(reversed,approval)
  }finally{ledger.close()}
})

test('do not repurpose arbitrary databases, silently recreate a lost ledger, or ignore lost rows',t=>{
  clock(t)
  const absent=dir(t)
  assert.throws(()=>openRegistryLedger(absent))
  writeFileSync(absent,'',{mode:0o600})
  assert.throws(()=>openRegistryLedger(absent))
  chmodSync(absent,0o644)
  assert.throws(()=>openRegistryLedger(absent,{initialize:true}))
  chmodSync(absent,0o600)
  const foreign=new DatabaseSync(absent)
  foreign.exec('CREATE TABLE other(data)')
  foreign.close()
  assert.throws(()=>openRegistryLedger(absent,{initialize:true}))
  const path=file(t),ledger=openRegistryLedger(path),d=delivery(day)
  ledger.reserve(d,digest(d))
  ledger.close()
  assert.throws(()=>openRegistryLedger(path,{initialize:true}))
  const broken=new DatabaseSync(path)
  broken.exec('DELETE FROM sent')
  broken.close()
  assert.throws(()=>openRegistryLedger(path))
})
