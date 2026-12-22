import {test,after} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,mkdirSync,writeFileSync,rmSync,realpathSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {sha} from '../catalog-source.mjs'
import {publishedCompanies} from '../intake/company-rollover.mjs'

const dir=mkdtempSync(join(realpathSync(tmpdir()),'map-rollover-'))
after(()=>rmSync(dir,{recursive:true,force:true}))
const sourceKey=s=>['board',s.ats,s.region,s.board.toLowerCase()].join('\n')
const source={kind:'employer_board',ats:'lever',region:'eu',board:'Orchid'}
const company={board:'lever:Orchid',id:'a'.repeat(20),domain:'orchid.example',
  name:'Orchid',slug:'orchid',oldSlug:'orchid-aaaaaaaa'}
const reviewed=[{key:sourceKey(source),...company,privateNote:'must not cross the boundary'}]
const other={...source,board:'Another'}
const card=(source,i,state='listed')=>({source,employer:{name:'Orchid'},listing:{state},id:'jc_'+i.toString(16).padStart(24,'0')})
const first=card(source,1)
const sources=[{...source,listed:1,not_listed:1},{...other,listed:1}]
const cards=[card(source,0,'not_listed'),first,card(other,2)]

function fragment(kind,n,rows){
  const body=rows.map(row=>JSON.stringify(row)+'\n').join('')
  const part={prefix:n.toString(16).padStart(2,'0'),bytes:Buffer.byteLength(body),sha256:sha(body),[kind]:rows.length}
  writeFileSync(join(dir,kind,part.prefix+'.'+part.sha256+'.ndjson'),body)
  return part
}
function blanks(kind){
  mkdirSync(join(dir,kind))
  return Array.from({length:256},(_,i)=>fragment(kind,i,[]))
}
const emptySources=blanks('sources'),emptyCards=blanks('cards')
function publish(rows=sources,postings=cards){
  const files=emptySources.slice(),shards=emptyCards.slice()
  files[1]=fragment('sources',1,rows)
  shards[128]=fragment('cards',128,postings)
  const listed=postings.filter(p=>p.listing.state==='listed').length
  const totals={sources:rows.length,cards:postings.length,listed,not_listed:postings.length-listed,other_states:0}
  const index={contracts:{index:'2.0',job_card:'1.0'},shard_prefix_length:2,source_prefix_length:2,
    built_at:'2026-03-08T12:00:00Z',totals,source_files:files,shards}
  writeFileSync(join(dir,'index.json'),JSON.stringify(index))
  writeFileSync(join(dir,'join-summary.json'),JSON.stringify({joined:{sources:rows.length,cards:postings.length}}))
  return {dir,hash:sha(JSON.stringify(index)),reviewed,sourceKey}
}
const rejects=options=>assert.throws(()=>publishedCompanies(options),
  {message:'Cannot reconcile reviewed company pages with this publication'})

test('retain just the reviewed identity with active official references, excluding namesakes and withdrawals',()=>{
  const options=publish()
  const result=publishedCompanies(options)
  assert.deepEqual(result,{selected:[company],expected:[{...company,refs:[first.id]}],
    totals:{tracked:1,missing:0,empty:0,active:1,listed:1}})
  assert.deepEqual(publishedCompanies(options),result)
})

test('an absent board or a board without any active posting cannot promote a page',()=>{
  const opts=publish()
  const missing=publishedCompanies({...opts,reviewed:[{...reviewed[0],key:sourceKey({...source,region:'us'})}]})
  assert.equal(missing.totals.missing,1)
  assert.deepEqual(missing.selected,[])
  const inactive=publishedCompanies(publish([{...source,listed:0,not_listed:1},sources[1]],[cards[0],cards[2]]))
  assert.equal(inactive.totals.empty,1)
  assert.deepEqual(inactive.expected,[])
})

test('hold conflicting regions and spelling before the brand index can lose that distinction',()=>{
  const us={...source,region:'us'}
  rejects(publish([...sources,{...us,listed:1}],[...cards,card(us,4)]))
  rejects({...publish(),reviewed:[{...reviewed[0],board:'lever:orchid'}]})
  rejects(publish(sources,[cards[0],card(us,1),cards[2]]))
})

test('reject changed employers, source totals and duplicate identifiers',()=>{
  rejects(publish(sources,[cards[0],{...first,employer:{name:'Other'}},cards[2]]))
  rejects(publish(sources,[cards[0],card(other,1),cards[2]]))
  rejects(publish([{...sources[0],listed:2},sources[1]],[...cards,first]))
})

test('an untrusted projection cannot claim an account twice or invoke a getter',()=>{
  const options=publish()
  rejects({...options,hash:'0'.repeat(64)})
  rejects({...options,reviewed:[...reviewed,...reviewed]})
  rejects({...options,reviewed:[]})
  let invoked=false
  rejects({...options,reviewed:[{...reviewed[0],get name(){invoked=true;return company.name}}]})
  assert.equal(invoked,false)
})

test('check the content hash of a shard even when its size is unchanged',()=>{
  const options=publish()
  // Keep the index pinned while changing a same-length employer field.
  const body=cards.map(row=>JSON.stringify(row)+'\n').join('')
  writeFileSync(join(dir,'cards','80.'+sha(body)+'.ndjson'),body.replaceAll('Orchid','Violet'))
  rejects(options)
})
