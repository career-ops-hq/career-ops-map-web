import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {destinationReceipts} from '../intake/destination-receipts.mjs'

const hash=value=>createHash('sha256').update(value).digest('hex')
const key='board\nlever\neu\nfictional'
const other='board\nlever\n\nfictional'
const binding={key,identity:hash('verified owner')}
const owner={...binding,decision:'approved'}
const version=id=>Date.parse('2026-12-19T00:00:00Z').toString(36)+'-r'+hash(id).slice(0,24)
const versions={map:version('supplement'),mcp:hash('catalog')}

// Synthetic text-tasks.json rows. Only the revision changes on a title edit.
function task(posting_id,title,city){
  return {source:key,posting_id,card_id:'jc_'+hash(key+'\n'+posting_id).slice(0,24),
    revision:hash(JSON.stringify({posting_id,title,city}))}
}
const old=task('one','A','North'),a=task('one','A2','North')
const b=task('two','B','South'),c=task('three','C','South')
const reading={...binding,complete:true,n:2,batch:hash('replacement'),tasks:[a,c],removed:[b.card_id]}

function target(destination,changes={}){
  const version=versions[destination]
  return {version,receipt:{...binding,destination,version,batch:reading.batch,scope:'published',
    complete:true,verified:[c,a],absent:[b.card_id],...changes}}
}
function fixture(){
  return structuredClone({owner,reading,map:target('map'),mcp:target('mcp')})
}
const restart=data=>JSON.parse(JSON.stringify(data))
const states=data=>{
  const {map,mcp}=destinationReceipts(data)
  return [map.status,mcp.status]
}

test('a saved entry, consent, a private handoff and a local projection are separate facts',()=>{
  const entry={status:'saved'}
  assert.deepEqual(destinationReceipts({entry}),{reading:'saved',permission:'review',
    map:{status:'blocked'},mcp:{status:'blocked'}})
  assert.equal(destinationReceipts({}).reading,'invalid')
  const failed={...fixture(),entry,reading:null}
  assert.equal(destinationReceipts(failed).reading,'partial')
  assert.deepEqual(states(failed),['blocked','blocked'])
  assert.deepEqual(states({owner,reading}),['pending','pending'])
  const marker={edition:hash('part').slice(0,24),base:hash('base').slice(0,24),
    batch:reading.batch,sources:1,postings:2}
  assert.deepEqual(states({owner,reading,map:{receipt:marker},mcp:{receipt:marker}}),['invalid','invalid'])
  const local={scope:'local'}
  assert.deepEqual(states({owner,reading,map:target('map',local),mcp:target('mcp',local)}),
    ['projected','projected'])
})

test('only the current owner can permit publication, even after both receipts arrived',()=>{
  for(const decision of [undefined,{...owner,decision:'review'},{...owner,decision:'candidate'},
    {...owner,key:other},{...owner,identity:hash('former owner')},{...owner,error:true},
    {...owner,decision:'rejected'}]){
    const data={...fixture(),owner:decision,approved:true}
    assert.equal(destinationReceipts(data).permission,decision?.decision==='rejected'?'rejected':'review')
    assert.deepEqual(states(data),['blocked','blocked'])
  }
})

test('a partial or empty source cannot prove withdrawals or release an old confirmation',()=>{
  for(const [changes,state] of [
    [{complete:false},'partial'],[{complete:undefined},'partial'],[{tasks:[a]},'partial'],
    [{tasks:[],n:0},'empty'],[{tasks:[a,a]},'invalid'],[{removed:[a.card_id]},'invalid'],
    [{tasks:[a,{...c,source:other}]},'invalid'],[{removed:undefined},'invalid'],
    [{batch:'saved'},'invalid'],[{tasks:[a,{...c,posting_id:a.posting_id}]},'invalid'],
    [{error:'read failed'},'invalid'],[{n:501},'invalid']
  ]){
    const data={...fixture(),reading:{...reading,...changes}}
    assert.equal(destinationReceipts(data).reading,state)
    assert.deepEqual(states(data),['blocked','blocked'])
  }
})

test('either destination can arrive first and replay after a restart without side effects',()=>{
  for(const delayed of ['map','mcp']){
    const data=fixture()
    const receipt=data[delayed].receipt
    delete data[delayed].receipt
    assert.deepEqual(states(data),delayed==='map'?['pending','confirmed']:['confirmed','pending'])
    const resumed=restart(data)
    resumed[delayed].receipt=restart(receipt)
    const before=structuredClone(resumed)
    const result=destinationReceipts(resumed)
    assert.deepEqual(states(resumed),['confirmed','confirmed'])
    assert.deepEqual(destinationReceipts(restart(resumed)),result)
    assert.deepEqual(resumed,before)
    assert.equal(result.permission,'approved')
    assert.deepEqual(result.map,{status:'confirmed',version:versions.map,verified:2,missing:0,
      changed:0,absent:1,stale:0,extra:0,unchecked:0})
    assert.deepEqual(result.mcp,{...result.map,version:versions.mcp})
  }
})

test('a new base without a community layer and a new MCP digest each require fresh reads',()=>{
  const data=restart(fixture())
  data.map={...data.map,version:version('consolidated'),community:null}
  assert.deepEqual(states(data),['stale','confirmed'])
  data.map.receipt=target('map',{version:data.map.version,verified:[old,c]}).receipt
  assert.deepEqual(states(data),['mismatch','confirmed'])
  data.map.receipt=target('map',{version:data.map.version}).receipt
  data.mcp.version=hash('next catalog')
  assert.deepEqual(states(restart(data)),['confirmed','stale'])
  data.mcp.receipt=target('mcp',{version:data.mcp.version}).receipt
  assert.deepEqual(states(data),['confirmed','confirmed'])
  data.mcp.receipt.batch=hash('earlier delivery')
  assert.deepEqual(states(data),['confirmed','stale'])
  delete data.map.version
  assert.deepEqual(states(data),['stale','stale'])
})

test('a correction and a withdrawal must both land, independently of stable IDs and totals',()=>{
  const data=fixture()
  data.reading={...reading,n:3,batch:hash('initial'),tasks:[old,b,c],removed:[]}
  const first={batch:data.reading.batch,verified:[b,c,old],absent:[]}
  data.map=target('map',first)
  data.mcp=target('mcp',first)
  assert.deepEqual(states(data),['confirmed','confirmed'])
  data.reading=reading
  assert.deepEqual(states(data),['stale','stale'])
  data.map=target('map',{verified:[old,b,c],absent:[]})
  data.mcp=target('mcp',{verified:[a,b],absent:[c.card_id]})
  const {map,mcp}=destinationReceipts(data)
  assert.deepEqual([map.status,map.verified,map.changed,map.stale],['mismatch',1,1,1])
  assert.deepEqual([mcp.status,mcp.verified,mcp.missing,mcp.stale],['mismatch',1,1,1])
  data.map=target('map')
  assert.deepEqual(states(data),['confirmed','mismatch'])
  data.mcp=target('mcp')
  assert.deepEqual(states(data),['confirmed','confirmed'])
})

test('an unchecked reference is distinct from a verified absence or an extra posting',()=>{
  const inspect=changes=>destinationReceipts({owner,reading,map:target('map',changes)}).map
  for(const changes of [{complete:false},{complete:undefined},{verified:[a]},{absent:[]}]){
    const result=inspect(changes)
    assert.equal(result.status,'partial')
    assert.ok(!result.missing)
  }
  assert.equal(inspect({absent:[]}).unchecked,1)
  const empty=inspect({verified:[],absent:[a.card_id,b.card_id,c.card_id]})
  assert.deepEqual([empty.status,empty.missing,empty.absent],['mismatch',2,1])
  const extra=inspect({verified:[a,c,task('four','D','North')]})
  assert.deepEqual([extra.status,extra.extra],['mismatch',1])
})

test('foreign, duplicated or contradictory evidence only blocks its own destination',()=>{
  for(const changes of [{destination:'mcp'},{key:other},{identity:hash('other')},{scope:'ready'},{error:true},
    {verified:[a,a,c]},{verified:[a,{...c,source:other}]},{verified:[a,{...c,posting_id:'another'}]},
    {verified:[a,{...c,revision:''}]},{verified:[a,{...c,card_id:'invalid'}]},
    {verified:[a,null]},{verified:[a,{...c,error:true}]},{absent:[a.card_id,b.card_id]},
    {absent:[b.card_id,b.card_id]},
    {absent:[b.card_id,task('four','D','North').card_id]},{absent:undefined}]){
    assert.deepEqual(states({...fixture(),map:target('map',changes)}),['invalid','confirmed'])
  }
  const data=fixture()
  assert.deepEqual(states({...data,mcp:{...data.mcp,error:true}}),['confirmed','invalid'])
  data.map.version=data.map.receipt.version='r'+hash('incomplete').slice(0,24)
  data.mcp.version=data.mcp.receipt.version='2.0'
  assert.deepEqual(states(data),['invalid','invalid'])
})

test('only two current revisions and one proven withdrawal pass in either destination',()=>{
  const outcomes=['current','older','absent','unchecked']
  for(const name of ['map','mcp']){
    const other=name==='map'?'mcp':'map'
    for(const one of outcomes)for(const two of outcomes)for(const three of outcomes){
      const verified=[],absent=[]
      for(const [row,state] of [[a,one],[b,two],[c,three]]){
        if(state==='current')verified.push(row)
        if(state==='older')verified.push({...row,revision:hash('older')})
        if(state==='absent')absent.push(row.card_id)
      }
      const result=destinationReceipts({...fixture(),[name]:target(name,{verified,absent})})
      assert.equal(result[name].status==='confirmed',one==='current'&&two==='absent'&&three==='current')
      assert.equal(result[other].status,'confirmed')
    }
  }
})
