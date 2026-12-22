// No network. Use the same card identifiers, importer, index and app as
// the private reader. Standalone contributors need no registry checkout.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,readFile,rm,writeFile,readdir} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {pathToFileURL} from 'node:url'
import {prepareHandoff,verifyHandoff} from '../intake/handoff.mjs'
import {unseenBoards} from '../intake/consumer.mjs'

const registryRoot=process.env.MAP_TEST_REGISTRY_ROOT
const integration={skip:!registryRoot&&'Set MAP_TEST_REGISTRY_ROOT to run with the canonical importer'}
async function fixture(t){
  const root=await mkdtemp(join(tmpdir(),'handoff-test-'))
  t.after(()=>rm(root,{recursive:true,force:true}))
  const {jobCardId}=await import(pathToFileURL(join(registryRoot,'contracts/01-job-card/rules.mjs')))
  function board(slug,name){
    const url='https://jobs.ashbyhq.com/'+slug
    const source={kind:'employer_board',ats:'ashby',board:slug,posting_id:'synthetic-1'}
    const card={
      id:jobCardId(source),title:'Engineer',employer:{name},url:url+'/synthetic-1',source,
      locations:['New York City · United States'],listing:{state:'listed',first_seen_at:'2026-12-18T15:24:26Z'}
    }
    return {key:'board\nashby\n\n'+slug,url,profile:{name,secret:'private marker'},linked:'private marker',cards:[card]}
  }
  return {root,registryRoot,readings:[board('testworks','Testworks'),board('examplelabs','Example Labs')]}
}

test('reopening an offline delivery verifies every card and deduplicates replayed boards',integration,async t=>{
  const args=await fixture(t)
  const [a,b]=args.readings
  const one=await prepareHandoff({...args,readings:[b,a,a]})
  const two=await prepareHandoff(args)
  assert.deepEqual(one,two)
  assert.equal(one.sources,2)
  assert.equal(one.postings,2)
  assert.equal(await verifyHandoff({...args,dir:one.dir}),2)
  assert.deepEqual(await readdir(args.root),[one.id])
  const file=path=>readFile(join(one.dir,path),'utf8')
  const manifest=JSON.parse(await file('manifest.json'))
  for(const name of ['manifest.json',...Object.keys(manifest.hashes)])
    assert.doesNotMatch(await file(name),/private marker/)
  const tasks=JSON.parse(await file('text-tasks.json'))
  assert.deepEqual(tasks.map(x=>x.card_id).sort(),[a.cards[0].id,b.cards[0].id].sort())
  for(const task of tasks){
    assert.deepEqual(Object.keys(task).sort(),['card_id','posting_id','revision','source'])
    assert.match(task.revision,/^[0-9a-f]{64}$/)
  }
  const lines=(await file('suggestions.ndjson')).trim().split('\n').map(line=>JSON.parse(line))
  assert.deepEqual(lines.map(x=>x.board).sort(),['examplelabs','testworks'])
  // A retry can never silently repair a corrupt folder or grant it a new receipt.
  await writeFile(join(one.dir,'text-tasks.json'),'[]\n')
  await assert.rejects(verifyHandoff({...args,dir:one.dir}),/checksum/)
  await assert.rejects(prepareHandoff(args),/differs/)
})

test('inconsistent, misdirected and cancelled readings leave no handoff',integration,async t=>{
  const args=await fixture(t)
  const [a]=args.readings
  for(const readings of [
    [a,{...a,profile:{name:'Different'}}],
    [{...a,url:'https://jobs.ashbyhq.com/other'}],
    [{...a,key:'board\nashby\n\nother'}],
    [{...a,cards:[]}]
  ])await assert.rejects(prepareHandoff({...args,readings}))
  await assert.rejects(prepareHandoff({...args,signal:AbortSignal.abort()}),{name:'AbortError'})
  assert.deepEqual(await readdir(args.root),[])
})

test('a joint batch can span several MCP search and detail pages',integration,async t=>{
  const args=await fixture(t)
  const {jobCardId}=await import(pathToFileURL(join(registryRoot,'contracts/01-job-card/rules.mjs')))
  const [a]=args.readings
  const [example]=a.cards
  a.cards=Array.from({length:101},(_,index)=>{
    const source={...example.source,posting_id:'synthetic-'+(index+1)}
    return {...example,source,id:jobCardId(source),url:a.url+'/'+source.posting_id}
  })
  const {dir}=await prepareHandoff(args)
  assert.equal(await verifyHandoff({...args,dir}),102)
})

test('each consumer can resume independently and a rollback cannot silently skip a change',()=>{
  const a={key:'tenant-a',cards:[{id:'one'}]},b={key:'tenant-b',cards:[{id:'two'}]}
  const current=[a,b]
  assert.deepEqual(unseenBoards(current,[]),current)
  assert.deepEqual(unseenBoards(current,[structuredClone(a)]),[b])
  assert.deepEqual(unseenBoards(current,[a,b]),[])
  assert.throws(()=>unseenBoards([a,a],[]),/Duplicate/)
  assert.throws(()=>unseenBoards(current,[{...a,cards:[]}]),/reconciliation/)
  assert.throws(()=>unseenBoards([a],current),/reconciliation/)
})

test('a board with no jobs must take the proposal path before any delivery is written',async t=>{
  const root=await mkdtemp(join(tmpdir(),'handoff-empty-'))
  t.after(()=>rm(root,{recursive:true,force:true}))
  const readings=[{url:'https://jobs.ashbyhq.com/empty',profile:{name:'Empty'},cards:[]}]
  await assert.rejects(prepareHandoff({root,registryRoot:root,readings}),/Empty board/)
  assert.deepEqual(await readdir(root),[])
})
